declare module 'bplist-parser' {
  export function parseBuffer(buffer: Buffer): unknown[];
  export function parseFile(fileName: string): Promise<unknown[]>;
}
