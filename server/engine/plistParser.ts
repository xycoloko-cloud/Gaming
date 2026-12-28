import * as bplistParser from 'bplist-parser';

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

interface XmlToken {
  type: 'open' | 'close' | 'self' | 'text';
  tag?: string;
  value: string;
}

function tokenizeXml(xml: string): XmlToken[] {
  const cleaned = xml
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  const tokens: XmlToken[] = [];
  let i = 0;
  while (i < cleaned.length) {
    const lt = cleaned.indexOf('<', i);
    if (lt === -1) {
      const txt = cleaned.slice(i).trim();
      if (txt) tokens.push({ type: 'text', value: decodeXmlEntities(txt) });
      break;
    }
    if (lt > i) {
      const txt = cleaned.slice(i, lt).trim();
      if (txt) tokens.push({ type: 'text', value: decodeXmlEntities(txt) });
    }
    const gt = cleaned.indexOf('>', lt);
    if (gt === -1) break;
    const rawTag = cleaned.slice(lt + 1, gt).trim();
    if (rawTag.startsWith('/')) {
      tokens.push({ type: 'close', tag: rawTag.slice(1).trim().split(/\s+/)[0], value: rawTag });
    } else if (rawTag.endsWith('/')) {
      tokens.push({
        type: 'self',
        tag: rawTag.slice(0, -1).trim().split(/\s+/)[0],
        value: rawTag,
      });
    } else {
      tokens.push({ type: 'open', tag: rawTag.split(/\s+/)[0], value: rawTag });
    }
    i = gt + 1;
  }
  return tokens;
}

function parseXmlValue(tokens: XmlToken[], cursor: { pos: number }): unknown {
  const tok = tokens[cursor.pos];
  if (!tok) return null;

  if (tok.type === 'self') {
    cursor.pos += 1;
    if (tok.tag === 'true') return true;
    if (tok.tag === 'false') return false;
    if (tok.tag === 'dict') return {};
    if (tok.tag === 'array') return [];
    if (tok.tag === 'string') return '';
    return null;
  }

  if (tok.type !== 'open') {
    cursor.pos += 1;
    return tok.value;
  }

  const tag = tok.tag;
  cursor.pos += 1;

  if (tag === 'dict') {
    const obj: Record<string, unknown> = {};
    while (cursor.pos < tokens.length) {
      const next = tokens[cursor.pos];
      if (next.type === 'close' && next.tag === 'dict') {
        cursor.pos += 1;
        break;
      }
      if (next.type === 'open' && next.tag === 'key') {
        cursor.pos += 1;
        let keyName = '';
        while (cursor.pos < tokens.length && tokens[cursor.pos].type !== 'close') {
          keyName += tokens[cursor.pos].value;
          cursor.pos += 1;
        }
        if (tokens[cursor.pos]?.type === 'close') cursor.pos += 1;
        obj[keyName] = parseXmlValue(tokens, cursor);
      } else {
        cursor.pos += 1;
      }
    }
    return obj;
  }

  if (tag === 'array') {
    const arr: unknown[] = [];
    while (cursor.pos < tokens.length) {
      const next = tokens[cursor.pos];
      if (next.type === 'close' && next.tag === 'array') {
        cursor.pos += 1;
        break;
      }
      arr.push(parseXmlValue(tokens, cursor));
    }
    return arr;
  }

  let text = '';
  while (cursor.pos < tokens.length) {
    const next = tokens[cursor.pos];
    if (next.type === 'close' && next.tag === tag) {
      cursor.pos += 1;
      break;
    }
    text += next.value;
    cursor.pos += 1;
  }

  if (tag === 'integer') {
    const num = Number.parseInt(text, 10);
    return Number.isNaN(num) ? text : num;
  }
  if (tag === 'real') {
    const num = Number.parseFloat(text);
    return Number.isNaN(num) ? text : num;
  }
  if (tag === 'data') {
    return `[base64:${text.replace(/\s+/g, '').length}chars]`;
  }
  return text;
}

export interface ParsedPlistResult {
  format: 'xml' | 'binary' | 'unknown';
  data: Record<string, unknown>;
}

function normalizePlistObject(val: unknown): Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (Buffer.isBuffer(v)) {
      out[k] = `[binary:${v.length}bytes]`;
    } else if (v instanceof Date) {
      out[k] = v.toISOString();
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        Buffer.isBuffer(item)
          ? `[binary:${item.length}bytes]`
          : typeof item === 'object' && item !== null && !Array.isArray(item)
            ? normalizePlistObject(item)
            : item,
      );
    } else if (typeof v === 'object' && v !== null) {
      out[k] = normalizePlistObject(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function parsePlistBuffer(buffer: Buffer): ParsedPlistResult {
  if (buffer.length >= 6 && buffer.subarray(0, 6).toString('ascii') === 'bplist') {
    const parsed = bplistParser.parseBuffer(buffer);
    const root = Array.isArray(parsed) && parsed.length > 0 ? parsed[0] : {};
    return {
      format: 'binary',
      data: normalizePlistObject(root),
    };
  }

  const text = buffer.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (text.includes('<plist') || text.startsWith('<?xml')) {
    const tokens = tokenizeXml(text);
    const cursor = { pos: 0 };
    while (cursor.pos < tokens.length) {
      const t = tokens[cursor.pos];
      if (t.type === 'open' && t.tag === 'plist') {
        cursor.pos += 1;
        break;
      }
      cursor.pos += 1;
    }
    const root = parseXmlValue(tokens, cursor);
    return {
      format: 'xml',
      data: normalizePlistObject(root),
    };
  }

  return { format: 'unknown', data: {} };
}

/**
 * Decodes Apple .strings localization files (UTF-8, UTF-16LE/BE, or binary plist format).
 */
export function parseStringsFile(buffer: Buffer): Record<string, string> {
  if (buffer.length >= 6 && buffer.subarray(0, 6).toString('ascii') === 'bplist') {
    const res = parsePlistBuffer(buffer);
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.data)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  }

  let text: string;
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    text = buffer.subarray(2).toString('utf16le');
  } else if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.alloc(buffer.length - 2);
    for (let i = 2; i + 1 < buffer.length; i += 2) {
      swapped[i - 2] = buffer[i + 1];
      swapped[i - 1] = buffer[i];
    }
    text = swapped.toString('utf16le');
  } else {
    text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  }

  // Strip block comments safely
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const result: Record<string, string> = {};
  const pairRegex = /"((?:\\.|[^"\\])*)"\s*=\s*"((?:\\.|[^"\\])*)"\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = pairRegex.exec(stripped)) !== null) {
    const key = match[1].replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
    const val = match[2].replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
    result[key] = val;
  }
  return result;
}
