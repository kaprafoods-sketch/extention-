/**
 * Text from Word CVs, so they can be sent as PDF (the Uhire API stores and reads PDF only).
 *
 *  - .docx is a zip of XML: word/document.xml plus headers (where many CVs keep the name and
 *    contact line). Paragraphs, tabs, line breaks and list bullets are kept; text boxes once.
 *  - .doc (Word 97 to 2003) is an OLE compound file. The text is found through the piece table in
 *    the WordDocument stream's table stream, which is how Word itself stores it.
 *
 * Only the text is kept: fonts, columns and images are not. The PDF made from it says so.
 * The file type is decided by its first bytes, not its name.
 */

export type WordKind = "docx" | "doc";

export function wordKind(b: Uint8Array): WordKind | null {
  if (b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04) return "docx";
  if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return "doc";
  return null;
}

/** The CV's text, or an error a recruiter can act on. */
export async function wordToText(b: Uint8Array): Promise<{ text: string } | { error: string }> {
  const kind = wordKind(b);
  try {
    const text = kind === "docx" ? await docxText(b) : kind === "doc" ? docText(b) : null;
    if (text === null) return { error: "This is not a Word file Uhire Capture can read. Save it as PDF and attach that." };
    const clean = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (clean.length < 40) return { error: "No text found in this Word CV (it may be a scanned image). Save it as PDF and attach that." };
    return { text: clean };
  } catch {
    return { error: "Could not read this Word CV. Open it in Word, save it as PDF and attach that." };
  }
}

// ---- .docx -------------------------------------------------------------------------------

const u16 = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8);
const u32 = (b: Uint8Array, o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;

/** Entries of a zip file: name to a function that returns its bytes. */
export function zipEntries(b: Uint8Array): Map<string, () => Promise<Uint8Array>> {
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip");
  const count = u16(b, eocd + 10);
  let p = u32(b, eocd + 16);
  const out = new Map<string, () => Promise<Uint8Array>>();
  for (let n = 0; n < count; n++) {
    if (u32(b, p) !== 0x02014b50) throw new Error("bad zip directory");
    const method = u16(b, p + 10);
    const size = u32(b, p + 20);
    const nameLen = u16(b, p + 28);
    const extraLen = u16(b, p + 30);
    const commentLen = u16(b, p + 32);
    const local = u32(b, p + 42);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    out.set(name, async () => {
      const start = local + 30 + u16(b, local + 26) + u16(b, local + 28);
      const data = b.subarray(start, start + size);
      if (method === 0) return data;
      if (method !== 8) throw new Error("unsupported zip compression");
      const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    });
  }
  return out;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decodeXml = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENTITIES[e] ?? m);

/** Paragraph text of one WordprocessingML part. */
export function wordXmlText(xml: string): string {
  // Text boxes are stored twice (new and old format): keep one.
  xml = xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, "");
  let out = "";
  let paraStart = 0;
  const tag = /<(\/?)w:(p|t|tab|br|cr|numPr|tc|pStyle)\b([^>]*?)(\/?)>|([^<]+)/g;
  let inText = false;
  for (const m of xml.matchAll(tag)) {
    const [, close, name, attrs, selfClose, text] = m;
    if (text !== undefined) { if (inText) out += decodeXml(text); continue; }
    if (name === "t") { inText = !close && !selfClose; continue; }
    if (name === "p" && !close) { paraStart = out.length; continue; }
    if (name === "p" && close) { out += "\n"; continue; }
    if (name === "tc" && close) { out = out.replace(/\n$/, "") + "\t"; continue; }
    if (close) continue;
    if (name === "tab") out += "\t";
    else if (name === "br" || name === "cr") out += "\n";
    else if (name === "numPr" || (name === "pStyle" && /w:val="List(Bullet|Paragraph|Number)/i.test(attrs ?? ""))) {
      if (!out.slice(paraStart).startsWith("• ")) out = `${out.slice(0, paraStart)}• ${out.slice(paraStart)}`;
    }
  }
  return out.replace(/\t+\n/g, "\n").replace(/\t+/g, "  ");
}

async function docxText(b: Uint8Array): Promise<string> {
  const entries = zipEntries(b);
  const main = entries.get("word/document.xml");
  if (!main) throw new Error("no document.xml");
  const read = async (n: string) => wordXmlText(new TextDecoder().decode(await entries.get(n)!()));
  const headers = [...entries.keys()].filter((n) => /^word\/header\d*\.xml$/.test(n)).sort();
  const headText: string[] = [];
  for (const h of headers) {
    const t = (await read(h)).trim();
    if (t && !headText.includes(t)) headText.push(t);
  }
  return [...headText, await read("word/document.xml")].join("\n");
}

// ---- .doc (OLE compound file) ------------------------------------------------------------

const END = 0xfffffffe;

/** Streams of an OLE compound file, by name. */
export function cfbStreams(b: Uint8Array): Map<string, Uint8Array> {
  const secSize = 1 << u16(b, 30);
  const miniSize = 1 << u16(b, 32);
  const sector = (s: number) => b.subarray((s + 1) * secSize, (s + 2) * secSize);
  // The FAT's own sectors: 109 in the header, then a chain of DIFAT sectors.
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) { const s = u32(b, 76 + i * 4); if (s < END - 1) fatSectors.push(s); }
  let difat = u32(b, 68);
  for (let guard = 0; difat < END - 1 && guard < 1000; guard++) {
    const d = sector(difat);
    for (let i = 0; i < secSize / 4 - 1; i++) { const s = u32(d, i * 4); if (s < END - 1) fatSectors.push(s); }
    difat = u32(d, secSize - 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors) { const d = sector(s); for (let i = 0; i < secSize / 4; i++) fat.push(u32(d, i * 4)); }
  const chain = (start: number, table: number[]) => {
    const out: number[] = [];
    for (let s = start; s < END - 1 && out.length <= table.length; s = table[s] ?? END) out.push(s);
    return out;
  };
  const readChain = (start: number) => {
    const parts = chain(start, fat).map(sector);
    const all = new Uint8Array(parts.length * secSize);
    parts.forEach((p, i) => all.set(p, i * secSize));
    return all;
  };
  const dir = readChain(u32(b, 48));
  const miniFat: number[] = [];
  if (u32(b, 64)) { const m = readChain(u32(b, 60)); for (let i = 0; i < m.length / 4; i++) miniFat.push(u32(m, i * 4)); }
  const cutoff = u32(b, 56);
  let miniStream = new Uint8Array(0);
  const out = new Map<string, Uint8Array>();
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const type = dir[o + 66];
    if (type !== 2 && type !== 5) continue;
    const nameLen = Math.max(0, u16(dir, o + 64) - 2);
    let name = "";
    for (let i = 0; i < nameLen; i += 2) name += String.fromCharCode(u16(dir, o + i));
    const start = u32(dir, o + 116);
    const size = u32(dir, o + 120);
    if (type === 5) { miniStream = readChain(start); continue; }
    if (size < cutoff) {
      const parts = chain(start, miniFat);
      const data = new Uint8Array(parts.length * miniSize);
      parts.forEach((s, i) => data.set(miniStream.subarray(s * miniSize, (s + 1) * miniSize), i * miniSize));
      out.set(name, data.subarray(0, size));
    } else out.set(name, readChain(start).subarray(0, size));
  }
  return out;
}

function docText(b: Uint8Array): string {
  const streams = cfbStreams(b);
  const wd = streams.get("WordDocument");
  if (!wd || u16(wd, 0) !== 0xa5ec) throw new Error("not a Word document");
  const table = streams.get(u16(wd, 0x0a) & 0x0200 ? "1Table" : "0Table");
  if (!table) throw new Error("no table stream");
  const fcClx = u32(wd, 0x01a2);
  const lcbClx = u32(wd, 0x01a6);
  // Skip property runs (0x01) to the piece table (0x02).
  let p = fcClx;
  while (p < fcClx + lcbClx && table[p] === 0x01) p += 3 + u16(table, p + 1);
  if (table[p] !== 0x02) throw new Error("no piece table");
  const lcb = u32(table, p + 1);
  const plc = p + 5;
  const n = (lcb - 4) / 12;
  const cp1252 = new TextDecoder("windows-1252");
  const utf16 = new TextDecoder("utf-16le");
  let text = "";
  for (let i = 0; i < n; i++) {
    const cpStart = u32(table, plc + i * 4);
    const cpEnd = u32(table, plc + (i + 1) * 4);
    const pcd = plc + (n + 1) * 4 + i * 8;
    const fc = u32(table, pcd + 2);
    const count = cpEnd - cpStart;
    if (fc & 0x40000000) {
      const at = (fc & 0x3fffffff) / 2;
      text += cp1252.decode(wd.subarray(at, at + count));
    } else text += utf16.decode(wd.subarray(fc, fc + count * 2));
  }
  // The main text comes first, then footnotes, then headers. CVs often keep the name and contact
  // line in the header, so it goes to the top.
  const ccpText = u32(wd, 0x4c);
  const ccpFtn = u32(wd, 0x50);
  const ccpHdd = u32(wd, 0x54);
  const head = text.slice(ccpText + ccpFtn, ccpText + ccpFtn + ccpHdd);
  const headLines = [...new Set(head.split(/[\r\x0b\x0c]/).map((l) => l.replace(/[\x00-\x1f]/g, "").trim()).filter(Boolean))];
  text = `${headLines.join("\r")}\r${text.slice(0, ccpText)}`;
  // Field codes (0x13 code 0x14 result 0x15): keep the result, drop the code.
  text = text.replace(/\x13[^\x13\x14\x15]*\x14/g, "").replace(/\x13[^\x13\x14\x15]*\x15/g, "").replace(/[\x14\x15]/g, "");
  return text.replace(/\r|\x0b|\x0c/g, "\n").replace(/\x07/g, "\t").replace(/[\x00-\x08\x0e-\x1f]/g, "");
}
