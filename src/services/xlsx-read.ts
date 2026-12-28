import { inflateRawSync } from 'node:zlib';

/* Minimal dependency-free .xlsx reader: the cell texts of every sheet. Limits are strict because the file comes from outside. */
const MAX_PART = 40 * 1024 * 1024, MAX_CELLS = 400_000;
function parts(file: Buffer) {
  let end = file.length - 22;
  while (end >= 0 && end > file.length - 65_600 && file.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0 || file.readUInt32LE(end) !== 0x06054b50) throw Error('not a zip');
  const found = new Map<string, () => string>();
  let at = file.readUInt32LE(end + 16);
  for (let n = file.readUInt16LE(end + 10); n > 0; n--) {
    if (file.readUInt32LE(at) !== 0x02014b50) throw Error('bad zip');
    const method = file.readUInt16LE(at + 10), size = file.readUInt32LE(at + 20), name = file.toString('utf8', at + 46, at + 46 + file.readUInt16LE(at + 28)), local = file.readUInt32LE(at + 42);
    found.set(name, () => {
      const from = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28), raw = file.subarray(from, from + size);
      return (method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: MAX_PART })).toString('utf8');
    });
    at += 46 + file.readUInt16LE(at + 28) + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  return found;
}
const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (xml: string) => xml.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (all, hex, dec, name) => name ? ENTITY[name] ?? all : String.fromCodePoint(Math.min(0x10ffff, parseInt(hex ?? dec, hex ? 16 : 10))));
const texts = (xml: string) => [...xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map(m => plain(m[1]!)).join('');

/** Rows of each sheet; a cell is addressed by its column letters. */
export function readXlsx(file: Buffer): Map<string, string>[][] {
  const zip = parts(file), shared = [...(zip.get('xl/sharedStrings.xml')?.() ?? '').matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)].map(m => texts(m[1] ?? ''));
  let cells = 0;
  return [...zip.keys()].filter(n => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort().map(name =>
    [...zip.get(name)!().matchAll(/<(?:\w+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g)].map(row => {
      const out = new Map<string, string>();
      let next = 0;
      for (const [, attributes, body = ''] of (row[1] ?? '').matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
        if (++cells > MAX_CELLS) throw Error('too large');
        const column = attributes!.match(/\br="([A-Z]+)\d+"/)?.[1] ?? `#${next}`, type = attributes!.match(/\bt="(\w+)"/)?.[1]; next++;
        const value = plain(body.match(/<(?:\w+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1] ?? '');
        const text = (type === 's' ? shared[Number(value)] ?? '' : type === 'inlineStr' ? texts(body) : value).trim();
        if (text) out.set(column, text);
      }
      return out;
    }));
}
