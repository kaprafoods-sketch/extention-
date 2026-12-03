/**
 * Builds a plain text PDF from CV text. Resdex shows the attached CV as text inside a frame,
 * not as a file, and the Uhire API reads PDF CVs only, so the panel wraps that text in a PDF.
 *
 * Deliberately small: A4 pages, Helvetica 10 pt, lines wrapped by character count, no images.
 * Helvetica's built-in WinAnsi encoding covers Latin-1, so other characters are replaced with
 * plain equivalents (₹ becomes "Rs.") or "?". The text is what matters: Uhire reads it with AI.
 */

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 50;
const FONT_SIZE = 10;
const LEADING = 13;
const LINE_CHARS = 95;
const LINES_PER_PAGE = Math.floor((PAGE_H - 2 * MARGIN) / LEADING);

const REPLACE: Record<string, string> = {
  "₹": "Rs.", "•": "-", "●": "-", "▪": "-", "◦": "-", "■": "-", "–": "-", "—": "-", "‒": "-", "−": "-",
  "‘": "'", "’": "'", "‚": "'", "“": '"', "”": '"', "„": '"', "…": "...", " ": " ", "​": "", "\t": "    ",
};

/** One character in Latin-1, or a plain replacement. */
function plain(ch: string): string {
  if (ch in REPLACE) return REPLACE[ch]!;
  const code = ch.codePointAt(0)!;
  if (code >= 32 && code <= 126) return ch;
  if (code >= 160 && code <= 255) return ch;
  return "?";
}

/** Splits text into lines of at most `width` characters, breaking at spaces where it can. */
export function wrapLines(text: string, width: number = LINE_CHARS): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    let line = [...raw].map(plain).join("").replace(/\s+$/, "");
    if (!line) { out.push(""); continue; }
    while (line.length > width) {
      let cut = line.lastIndexOf(" ", width);
      if (cut <= 0) cut = width;
      out.push(line.slice(0, cut).replace(/\s+$/, ""));
      line = line.slice(cut).replace(/^\s+/, "");
    }
    out.push(line);
  }
  // Collapse runs of blank lines to one.
  return out.filter((l, i) => l !== "" || (i > 0 && out[i - 1] !== ""));
}

const escape = (s: string) => s.replace(/[\\()]/g, (c) => "\\" + c);

/** Latin-1 bytes of a string that is already plain (every char is 0 to 255). */
function bytes(s: string): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}

export function textToPdf(text: string, title = "CV"): Uint8Array<ArrayBuffer> {
  const lines = wrapLines(text);
  const pages: string[][] = [];
  for (let i = 0; i < lines.length; i += LINES_PER_PAGE) pages.push(lines.slice(i, i + LINES_PER_PAGE));
  if (!pages.length) pages.push([""]);

  // Objects: 1 catalog, 2 pages, 3 font, 4 info, then a page and its content per page.
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 5 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = `<< /Title (${escape(wrapLines(title, 200)[0] ?? "CV")}) /Producer (Uhire Capture) >>`;
  pages.forEach((pageLines, i) => {
    const body = [
      "BT", `/F1 ${FONT_SIZE} Tf`, `${LEADING} TL`, `${MARGIN} ${PAGE_H - MARGIN - FONT_SIZE} Td`,
      ...pageLines.map((l, j) => (j === 0 ? `(${escape(l)}) Tj` : `T* (${escape(l)}) Tj`)),
      "ET",
    ].join("\n");
    objects[pageIds[i]!] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[i]! + 1} 0 R >>`;
    objects[pageIds[i]! + 1] = `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  });

  let out = "%PDF-1.4\n%âãÏÓ\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return bytes(out);
}

/** Base64 of bytes, in chunks so long CVs do not overflow the argument limit. */
export function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
