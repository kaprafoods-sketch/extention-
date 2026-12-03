/**
 * Reading a page that may be split over frames. Resdex sometimes renders the profile inside an
 * iframe, and the attached CV preview can sit in a frame of its own. The panel runs
 * `captureFrame` in every frame of the tab and hands the results here. Pure logic, no DOM.
 */
import { looksLikeProfile, profileMarkers, type ProfileMarkers } from "./text";

export interface FrameCapture {
  /** Chrome's frame id: 0 is the top frame. */
  frameId: number;
  url: string;
  html: string;
  /** document.body.innerText, captured in the page. */
  text: string;
  /**
   * Text of the attached CV. Live Resdex renders it inside <iframe id="cv-iframe" srcdoc=…>,
   * which is same-origin, so the frame holding the profile reads it directly.
   */
  cvText?: string;
}

export interface PickedFrame {
  frame: FrameCapture;
  /** Why it was picked: it has <main id="cv-main-content">, or its text reads like a profile. */
  via: "structure" | "text";
  /** Text of another (child) frame that reads like the attached CV, if any. */
  cvFrameText?: string;
}

/**
 * Runs in every frame of the recruiter's tab through chrome.scripting.executeScript, which
 * serialises it: it must not use imports, closures or anything outside its own body.
 */
export function captureFrame(): { url: string; html: string; text: string; cvText: string } {
  // Where the profile container exists, only its text is read: the page around it holds the
  // recruiter's own header and other candidates ("similar profiles"), and the text reader takes
  // everything after the CV label as CV text.
  const main = document.querySelector<HTMLElement>("main#cv-main-content");
  // The attached CV: text injected into a same-origin srcdoc frame. It is lazy loaded, so it can
  // still be empty; the panel tries again. innerText leaves out Naukri's tracking image.
  let cvText = "";
  try {
    const cvFrame = document.querySelector<HTMLIFrameElement>("iframe#cv-iframe");
    cvText = cvFrame?.contentDocument?.body?.innerText ?? "";
  } catch { cvText = ""; }
  return {
    url: location.href,
    html: document.documentElement.outerHTML,
    text: (main ?? document.body)?.innerText ?? "",
    cvText,
  };
}

const STRUCTURE_RE = /<main\b[^>]*\bid\s*=\s*["']?cv-main-content["'\s>]/i;
const CONTACT_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/;
const CV_TEXT_MAX = 30000;
/** Less text than this in the CV frame means it has not loaded (or is not a CV). */
export const CV_TEXT_MIN = 200;

/** True when the HTML holds the profile container the structure reader needs. */
export function hasProfileStructure(html: string): boolean {
  return STRUCTURE_RE.test(html);
}

/** A child frame that is not the profile but reads like a CV (it has an email or a mobile number). */
function looksLikeCvFrame(f: FrameCapture): boolean {
  return f.frameId !== 0 && f.text.length > 300 && CONTACT_RE.test(f.text) && !looksLikeProfile(f.text);
}

const byTextLength = (a: FrameCapture, b: FrameCapture) => b.text.length - a.text.length;

export function pickProfileFrame(frames: readonly FrameCapture[]): PickedFrame | null {
  const structured = frames.filter((f) => hasProfileStructure(f.html)).sort(byTextLength);
  const texty = frames.filter((f) => looksLikeProfile(f.text)).sort(byTextLength);
  const frame = structured[0] ?? texty[0];
  if (!frame) return null;
  // First choice: the CV frame the profile frame read itself. Else a child frame that reads like a CV.
  const own = (frame.cvText ?? "").trim();
  const cv = own.length >= CV_TEXT_MIN ? own : frames.filter((f) => f !== frame && looksLikeCvFrame(f)).sort(byTextLength)[0]?.text;
  return {
    frame,
    via: structured[0] ? "structure" : "text",
    ...(cv ? { cvFrameText: cv.slice(0, CV_TEXT_MAX) } : {}),
  };
}

const MARKER_LABELS: Record<keyof ProfileMarkers, string> = {
  candidateProfile: "Candidate profile",
  keySkills: "Key skills",
  workExperience: "Work experience",
  education: "Education",
  itSkills: "IT skills",
  downloadCv: "Download CV",
  viewPhone: "View phone number",
  addComments: "Add comments",
  personalDetails: "Personal details",
  experienceLine: "experience line (like 4y 6m)",
};

/** Which profile markers the text has and lacks, as "found: …" / "missing: …" lines. */
export function profileDiagnostics(text: string): string[] {
  const m = profileMarkers(text);
  const keys = Object.keys(MARKER_LABELS) as (keyof ProfileMarkers)[];
  const found = keys.filter((k) => m[k]).map((k) => MARKER_LABELS[k]);
  const missing = keys.filter((k) => !m[k]).map((k) => MARKER_LABELS[k]);
  return [
    `found: ${found.length ? found.join(", ") : "none"}`,
    `missing: ${missing.length ? missing.join(", ") : "none"}`,
  ];
}

/** A failure message that says what the page lacked, from the frame with the most text. */
export function notAProfileMessage(frames: readonly FrameCapture[]): { message: string; diagnostics: string[] } {
  const best = [...frames].sort(byTextLength)[0];
  if (!best || !best.text.trim()) {
    return { message: "Could not read any text on this page. Wait for the profile to load and try again.", diagnostics: ["no text in any frame"] };
  }
  const m = profileMarkers(best.text);
  const need: string[] = [];
  if (!m.keySkills) need.push('"Key skills"');
  if (!m.workExperience && !m.education) need.push('"Work experience" or "Education"');
  if (!m.candidateProfile && [m.downloadCv, m.viewPhone, m.addComments, m.personalDetails, m.itSkills].filter(Boolean).length < 2) {
    need.push('two of "Download CV", "View phone number", "Add comments", "Personal details", "IT skills"');
  }
  const diagnostics = [`checked ${frames.length} frame${frames.length === 1 ? "" : "s"}`, ...profileDiagnostics(best.text)];
  if (!need.length) {
    return { message: "Could not read a candidate profile on this page. Scroll through the profile so it loads, then try again.", diagnostics };
  }
  return {
    message: `This does not look like a Resdex candidate profile: no profile container and the page has no ${need.join(", no ")}. Open one candidate's profile and try again.`,
    diagnostics,
  };
}
