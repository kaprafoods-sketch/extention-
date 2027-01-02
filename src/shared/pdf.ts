import { PDF_MAX_BYTES, PDF_MIN_BYTES } from "./config";
import { formatBytes } from "./util";
import { textToPdf } from "./textpdf";
import { wordToText } from "./word";

export interface PdfFile {
  name: string; bytes: number; base64: string;
  /** Set once the file is in Uhire's storage (see sendCv in api.ts). Memory only. */
  upload?: { fileId: string; at: number };
  /** The server refused a request that used the upload: send the file itself from now on. */
  noUpload?: boolean;
}

/** Same checks the API makes, done first so a bad file never leaves the browser. */
export function pdfProblem(bytes: number, head: Uint8Array): string | null {
  if (bytes < PDF_MIN_BYTES) return "This file is too small to be a CV.";
  if (bytes > PDF_MAX_BYTES) return `This CV is ${formatBytes(bytes)}. The limit is ${formatBytes(PDF_MAX_BYTES)}.`;
  if (String.fromCharCode(...head.slice(0, 5)) !== "%PDF-") return "This file is not a PDF.";
  return null;
}

/**
 * Word CVs (.doc, .docx). The Uhire API reads and stores PDF CVs only, so a Word file cannot be
 * sent as it is; the recruiter is told how to turn it into a PDF.
 */
export const WORD_CV_MESSAGE = "This is a Word CV. Uhire takes PDF CVs only for now. Open it in Word and use File > Save As > PDF, then attach the PDF.";

export function isWordFile(name: string, type: string): boolean {
  return /\.docx?$/i.test(name) || /msword|officedocument\.wordprocessingml/i.test(type);
}

/**
 * A Word CV becomes a PDF, because Uhire stores and reads PDF CVs only. The text is laid out the
 * same way as a generated Resdex CV, and every page says it was converted from the Word file.
 * `name` (the candidate's name from the form) only picks which line goes first.
 */
export async function wordToPdfFile(file: File, name = ""): Promise<{ file: File } | { error: string }> {
  const res = await wordToText(new Uint8Array(await file.arrayBuffer()));
  if ("error" in res) return res;
  const base = file.name.replace(/\.(docx?|rtf)$/i, "") || "cv";
  const pdf = textToPdf(res.text, `Converted from Word CV - ${file.name}`, name,
    `Converted from the candidate's Word CV (${file.name}) by Uhire Capture. Text only, original layout not kept.`);
  return { file: new File([pdf], `${base}.pdf`, { type: "application/pdf" }) };
}

export async function readPdf(file: File): Promise<{ pdf: PdfFile } | { error: string }> {
  if (isWordFile(file.name, file.type)) return { error: WORD_CV_MESSAGE };
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  const error = pdfProblem(file.size, head);
  if (error) return { error };
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  }).catch(() => "");
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  if (!base64) return { error: "Could not read this file." };
  return { pdf: { name: file.name.slice(0, 150), bytes: file.size, base64 } };
}
