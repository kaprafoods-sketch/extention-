/**
 * The recruiter's own downloads. When they click Download CV on Naukri or Resdex, Chrome saves the
 * file; the panel sees the finished download and reads that file from disk. Nothing is fetched or
 * clicked on Naukri's page: the panel only reads a file the recruiter already saved.
 *
 * Reading a file on disk needs Chrome's "Allow access to file URLs" switch for the extension.
 */

const CV_NAME = /\.(pdf|docx?)$/i;

export function isCvDownloadName(path: string): boolean {
  return CV_NAME.test(path);
}

const CV_MIME = /pdf|msword|officedocument\.wordprocessingml/i;

/**
 * Whether a finished download looks like a CV, and the name to show for it. The saved name is
 * used when it has a CV extension; otherwise the type Chrome recorded decides, and the name comes
 * from the download address.
 */
export function cvDownload(item: { filename?: string; mime?: string; finalUrl?: string; url?: string }): { name: string } | null {
  const saved = baseName(item.filename ?? "");
  if (isCvDownloadName(saved)) return { name: saved };
  if (!CV_MIME.test(item.mime ?? "")) return null;
  let fromUrl = "";
  try { fromUrl = decodeURIComponent(baseName(new URL(item.finalUrl || item.url || "").pathname)); } catch { /* none */ }
  const ext = /pdf/i.test(item.mime!) ? ".pdf" : /officedocument/i.test(item.mime!) ? ".docx" : ".doc";
  const name = fromUrl || saved || "cv";
  return { name: isCvDownloadName(name) ? name : `${name}${ext}` };
}

/** The file name without its folders, on Windows or elsewhere. */
export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** "C:\Users\A B\x.pdf" or "/home/a/x.pdf" as a file:// URL. */
export function fileUrl(path: string): string {
  const win = /^[a-z]:[\\/]/i.test(path);
  const parts = path.replace(/\\/g, "/").split("/").map((p, i) => (win && i === 0 ? p : encodeURIComponent(p)));
  return `file://${win ? "/" : ""}${parts.join("/")}`;
}

/** Host of an address, including the page a blob: address belongs to. */
function hostOf(url: string | undefined): string {
  try {
    const u = new URL(url ?? "");
    return u.protocol === "blob:" ? new URL(u.pathname).hostname : u.hostname;
  } catch { return ""; }
}

/** A download that came from Naukri or Resdex (the page it started on, or the file's address). */
export function fromNaukri(item: { url?: string; finalUrl?: string; referrer?: string }): boolean {
  return [item.referrer, item.finalUrl, item.url].some((u) => /(^|\.)(naukri|resdex)\.com$/i.test(hostOf(u)));
}

/** Reads a downloaded file. XHR, because fetch does not take file:// addresses. */
export function readLocalFile(path: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("GET", fileUrl(path));
    x.responseType = "arraybuffer";
    x.onload = () => (x.response && (x.response as ArrayBuffer).byteLength ? resolve(new Uint8Array(x.response as ArrayBuffer)) : reject(new Error("empty")));
    x.onerror = () => reject(new Error("could not read the file"));
    x.send();
  });
}
