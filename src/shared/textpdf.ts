/**
 * Builds a readable PDF from CV text. Resdex shows the attached CV as text inside a frame, not as a
 * file, and the Uhire API reads PDF CVs only, so when no original file can be had the panel lays
 * that text out as a PDF. It is labelled on every page as generated, so nobody takes it for the
 * candidate's own file.
 *
 * Layout, from the text alone (nothing is added that the text does not say):
 *  - the candidate's name line moves to the top in large bold, with the lines that hold an email
 *    or phone number under it;
 *  - section headings ("EXPERIENCE", "Education:") are bold;
 *  - a bullet left alone on its line joins the text after it, and a line that carries on a
 *    sentence (it starts in lower case) joins the line before;
 *  - lines wrap by their printed width (Helvetica metrics), not by character count.
 *
 * Helvetica's built-in WinAnsi encoding covers Latin-1, so other characters are replaced with
 * plain equivalents (₹ becomes "Rs.") or "?".
 */

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 50;
const BODY = 10;
const HEAD = 11;
const NAME = 16;
const FOOT = 7.5;
const TEXT_W = PAGE_W - 2 * MARGIN;
const TOP = PAGE_H - MARGIN;
const BOTTOM = MARGIN + 14; // room for the footer
const LINE_CHARS = 95;

export const GENERATED_LABEL = "Generated from Resdex profile";
const FOOTER = `${GENERATED_LABEL} by Uhire Capture. Not the candidate's original file.`;

const REPLACE: Record<string, string> = {
  "₹": "Rs.", "•": "-", "●": "-", "▪": "-", "◦": "-", "■": "-", "–": "-", "—": "-", "‒": "-", "−": "-",
  "‘": "'", "’": "'", "‚": "'", "“": '"', "”": '"', "„": '"', "…": "...", " ": " ", "​": "", "\t": "    ",
};

/** One character in Latin-1, or a plain replacement. */
function plain(ch: string): string {
  if (ch in REPLACE) return REPLACE[ch]!;
  const code = ch.codePointAt(0)!;
  if (code >= 32 && code <= 126) return ch;
  if (code >= 160 && code <= 255) return ch;
  return "?";
}
const plainLine = (s: string) => [...s].map(plain).join("").replace(/\s+$/, "");

// Helvetica advance widths (1/1000 em) for characters 32 to 126, from the standard AFM.
const W = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
/** Printed width in points. Bold is a little wider; the factor errs on the safe side. */
export function textWidth(s: string, size: number, bold = false): number {
  let u = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    u += c >= 32 && c <= 126 ? W[c - 32]! : 556;
  }
  return (u * size * (bold ? 1.1 : 1)) / 1000;
}

/** Splits one line so each piece fits `maxW` points, breaking at spaces where it can. */
function wrapByWidth(line: string, size: number, bold: boolean, maxW: number): string[] {
  const out: string[] = [];
  let rest = line;
  while (textWidth(rest, size, bold) > maxW) {
    // The longest prefix that fits, then back off to the last space in it.
    let fit = 0;
    let w = 0;
    for (const ch of rest) {
      w += textWidth(ch, size, bold);
      if (w > maxW) break;
      fit++;
    }
    let cut = rest.lastIndexOf(" ", fit);
    if (cut <= 0) cut = Math.max(fit, 1);
    out.push(rest.slice(0, cut).replace(/\s+$/, ""));
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  out.push(rest);
  return out;
}

/** Splits text into lines of at most `width` characters, breaking at spaces where it can. */
export function wrapLines(text: string, width: number = LINE_CHARS): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    let line = plainLine(raw);
    if (!line) { out.push(""); continue; }
    while (line.length > width) {
      let cut = line.lastIndexOf(" ", width);
      if (cut <= 0) cut = width;
      out.push(line.slice(0, cut).replace(/\s+$/, ""));
      line = line.slice(cut).replace(/^\s+/, "");
    }
    out.push(line);
  }
  return out.filter((l, i) => l !== "" || (i > 0 && out[i - 1] !== ""));
}

const SECTION_WORDS = new Set([
  "summary", "profile summary", "professional summary", "career summary", "profile", "objective", "career objective",
  "experience", "work experience", "professional experience", "employment", "employment history", "work history",
  "education", "academic qualifications", "academics", "qualifications", "educational qualifications",
  "skills", "key skills", "technical skills", "core skills", "core competencies", "skill set", "tools",
  "certifications", "certification", "certificates", "licenses and certifications",
  "projects", "key projects", "achievements", "awards", "accomplishments", "internships", "internship",
  "languages", "personal details", "personal information", "contact", "contact details", "interests", "hobbies",
  "publications", "volunteering", "extra curricular activities", "positions of responsibility", "declaration",
]);

const BULLET_ONLY = /^[•●▪◦■·*\-–—o]$/;
const BULLET_LEAD = /^[•●▪◦■·*–—]\s*/;
const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
const PHONE = /\+?\d[\d\s-]{8,}\d/g;
/** A short line holding a run of 10 or more digits (a phone number, not "2019 - 2023"). */
const isPhoneLine = (l: string) => l.length < 80 && (l.match(PHONE) ?? []).some((m) => m.replace(/\D/g, "").length >= 10);

export function isHeading(line: string): boolean {
  const t = line.trim().replace(/:$/, "");
  if (!t || t.length > 40 || /[.,;]$/.test(t)) return false;
  if (SECTION_WORDS.has(t.toLowerCase())) return true;
  const letters = t.replace(/[^A-Za-z]/g, "");
  return letters.length >= 4 && letters === letters.toUpperCase() && t.split(/\s+/).length <= 5;
}

export interface StyledLine { text: string; size: number; bold: boolean; gapBefore: number }

const squash = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

/** Cleans and orders the CV text into styled lines (before wrapping). */
export function layoutCv(text: string, name = ""): StyledLine[] {
  // 1. Plain characters, bullets joined to their text, carried-on sentences joined.
  const src = text.replace(/\r\n?/g, "\n").split("\n").map((l) => plainLine(l).trim());
  const lines: string[] = [];
  let pendingBullet = false;
  for (const raw of src) {
    if (!raw) { if (lines.length && lines[lines.length - 1] !== "") lines.push(""); continue; }
    if (BULLET_ONLY.test(raw)) { pendingBullet = true; continue; }
    let line = raw.replace(BULLET_LEAD, "- ");
    if (pendingBullet) { line = `- ${line.replace(/^-\s*/, "")}`; pendingBullet = false; }
    const prev = lines[lines.length - 1];
    if (prev && !line.startsWith("- ") && /^[a-z]/.test(line) && !isHeading(prev) && !/[.:;!?]$/.test(prev)) {
      lines[lines.length - 1] = `${prev} ${line}`;
      continue;
    }
    lines.push(line);
  }
  while (lines[lines.length - 1] === "") lines.pop();

  // 2. Name first, with the contact lines from the top of the CV under it.
  const head: StyledLine[] = [];
  const want = squash(name);
  const nameAt = want ? lines.slice(0, 20).findIndex((l) => squash(l) === want) : -1;
  if (nameAt >= 0) {
    head.push({ text: lines[nameAt]!, size: NAME, bold: true, gapBefore: 0 });
    lines.splice(nameAt, 1);
    for (let i = 0; i < Math.min(lines.length, 20); i++) {
      if (EMAIL.test(lines[i]!) || isPhoneLine(lines[i]!)) {
        head.push({ text: lines[i]!, size: BODY, bold: false, gapBefore: 0 });
        lines.splice(i--, 1);
      }
    }
    while (lines[0] === "") lines.shift();
  }

  // 3. Headings bold, with a little room above.
  const body = lines.map((l, i): StyledLine => (isHeading(l)
    ? { text: l, size: HEAD, bold: true, gapBefore: i === 0 ? 0 : 6 }
    : { text: l, size: BODY, bold: false, gapBefore: 0 }));
  if (head.length && body.length) body[0]!.gapBefore = 10;
  return [...head, ...body];
}

const escape = (s: string) => s.replace(/[\\()]/g, (c) => "\\" + c);

/** Latin-1 bytes of a string that is already plain (every char is 0 to 255). */
function bytes(s: string): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}

/**
 * The CV text as a PDF. `name` (from the page) only picks which line of the text is the name, so it
 * can go first; it is never added to the text.
 */
export function textToPdf(text: string, title = "CV", name = "", footer = FOOTER): Uint8Array<ArrayBuffer> {
  // Wrap, then place lines on pages.
  type Placed = { text: string; size: number; bold: boolean; y: number };
  const pages: Placed[][] = [[]];
  let y = TOP;
  for (const l of layoutCv(text, name)) {
    const leading = l.size * 1.3;
    const pieces = l.text ? wrapByWidth(l.text, l.size, l.bold, TEXT_W) : [""];
    pieces.forEach((piece, i) => {
      const step = leading + (i === 0 ? l.gapBefore : 0);
      if (y - step < BOTTOM && pages[pages.length - 1]!.length) { pages.push([]); y = TOP; }
      y -= pages[pages.length - 1]!.length ? step : l.size; // first line on a page sits at the top
      if (piece) pages[pages.length - 1]!.push({ text: piece, size: l.size, bold: l.bold, y });
    });
  }

  // Objects: 1 catalog, 2 pages, 3 font, 4 bold font, 5 info, then a page and its content per page.
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 6 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  objects[5] = `<< /Title (${escape(plainLine(title).slice(0, 200) || "CV")}) /Producer (Uhire Capture) /Subject (${escape(plainLine(footer).slice(0, 200))}) >>`;
  pages.forEach((placed, i) => {
    const foot = `${plainLine(footer)}  Page ${i + 1} of ${pages.length}`;
    const body = [
      ...placed.map((p) => `BT /${p.bold ? "F2" : "F1"} ${p.size} Tf ${MARGIN} ${p.y.toFixed(1)} Td (${escape(p.text)}) Tj ET`),
      `0.45 g BT /F1 ${FOOT} Tf ${MARGIN} ${MARGIN - 10} Td (${escape(foot)}) Tj ET 0 g`,
    ].join("\n");
    objects[pageIds[i]!] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageIds[i]! + 1} 0 R >>`;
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
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return bytes(out);
}

/** Base64 of bytes, in chunks so long CVs do not overflow the argument limit. */
export function toBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
