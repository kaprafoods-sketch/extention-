import { PDF_MAX_BYTES, PDF_MIN_BYTES } from "./config";
import { formatBytes } from "./util";

export interface PdfFile { name: string; bytes: number; base64: string }

/** Same checks the API makes, done first so a bad file never leaves the browser. */
export function pdfProblem(bytes: number, head: Uint8Array): string | null {
  if (bytes < PDF_MIN_BYTES) return "This file is too small to be a CV.";
  if (bytes > PDF_MAX_BYTES) return `This CV is ${formatBytes(bytes)}. The limit is ${formatBytes(PDF_MAX_BYTES)}.`;
  if (String.fromCharCode(...head.slice(0, 5)) !== "%PDF-") return "This file is not a PDF.";
  return null;
}

export async function readPdf(file: File): Promise<{ pdf: PdfFile } | { error: string }> {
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
