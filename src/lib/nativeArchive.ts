// Bridge to native Android zero-copy ZIP64 reader (window.AndroidArchive).
import type { Zip64Entry } from './zip64Reader.ts';

interface NativeArchiveBridge {
  isAvailable: () => boolean;
  pickLargeArchive: () => void;
  listEntriesJson: (archiveId: string, maxEntries: number) => string;
  readEntryBase64: (archiveId: string, entryPath: string, maxBytes: number) => string;
  buildObbFromArchive: (
    archiveId: string,
    outputFileName: string,
    stripPrefix: string,
    allowedExtsJson: string,
    deflate: boolean,
  ) => void;
}

export interface NativePickedArchive {
  id: string;
  name: string;
  sizeBytes: number;
  isZip64: boolean;
  totalEntries: number;
}

export interface NativeArchiveListing {
  fileSize: number;
  totalEntries: number;
  totalUncompressedBytes: number;
  isZip64: boolean;
  truncated: boolean;
  entries: Zip64Entry[];
}

export interface NativeObbResult {
  ok: boolean;
  fileName?: string;
  entryCount?: number;
  sizeBytes?: number;
  savedPath?: string;
  error?: string;
}

function getBridge(): NativeArchiveBridge | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AndroidArchive?: NativeArchiveBridge };
  if (w.AndroidArchive && typeof w.AndroidArchive.pickLargeArchive === 'function') {
    return w.AndroidArchive;
  }
  return null;
}

export function hasNativeArchiveBridge(): boolean {
  return getBridge() !== null;
}

export function pickNativeLargeArchive(): Promise<NativePickedArchive | null> {
  const bridge = getBridge();
  if (!bridge) return Promise.reject(new Error('Native Android archive bridge unavailable.'));
  return new Promise((resolve, reject) => {
    const w = window as unknown as {
      __onNativeArchivePicked?: (json: string | null) => void;
    };
    w.__onNativeArchivePicked = (raw) => {
      delete w.__onNativeArchivePicked;
      if (!raw) {
        resolve(null);
        return;
      }
      try {
        const parsed = JSON.parse(raw) as NativePickedArchive & { error?: string };
        if (parsed.error) {
          reject(new Error(parsed.error));
          return;
        }
        resolve(parsed);
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Failed to parse native archive response.'));
      }
    };
    bridge.pickLargeArchive();
  });
}

export function listNativeArchiveEntries(archiveId: string, maxEntries = 5000): NativeArchiveListing {
  const bridge = getBridge();
  if (!bridge) throw new Error('Native Android archive bridge unavailable.');
  const raw = bridge.listEntriesJson(archiveId, maxEntries);
  const parsed = JSON.parse(raw) as NativeArchiveListing & { error?: string };
  if (parsed.error) throw new Error(parsed.error);
  return parsed;
}

export function readNativeArchiveEntryBytes(
  archiveId: string,
  entryPath: string,
  maxBytes = 2 * 1024 * 1024,
): Uint8Array | null {
  const bridge = getBridge();
  if (!bridge) return null;
  const b64 = bridge.readEntryBase64(archiveId, entryPath, maxBytes);
  if (!b64) return null;
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function streamBuildNativeObb(params: {
  archiveId: string;
  outputFileName: string;
  stripPrefix: string;
  allowedExtensions: string[];
  deflate: boolean;
}): Promise<NativeObbResult> {
  const bridge = getBridge();
  if (!bridge) return Promise.reject(new Error('Native Android archive bridge unavailable.'));
  return new Promise((resolve, reject) => {
    const w = window as unknown as {
      __onNativeObbDone?: (json: string) => void;
    };
    w.__onNativeObbDone = (raw) => {
      delete w.__onNativeObbDone;
      try {
        const parsed = JSON.parse(raw) as NativeObbResult;
        if (!parsed.ok) {
          reject(new Error(parsed.error || 'Streaming OBB build failed.'));
          return;
        }
        resolve(parsed);
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Invalid OBB response.'));
      }
    };
    bridge.buildObbFromArchive(
      params.archiveId,
      params.outputFileName,
      params.stripPrefix,
      JSON.stringify(params.allowedExtensions),
      params.deflate,
    );
  });
}
