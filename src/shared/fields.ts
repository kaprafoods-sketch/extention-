/**
 * Single source of truth for the capture form (API 5, section 5.2).
 * The form renderer, the validator and the CV normaliser all read from here,
 * so an enum or a limit is only ever written once.
 */

export const PLATFORMS = ["naukri", "naukri-public", "resdex", "linkedin", "github", "other"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const GENDERS = ["Male", "Female", "Transgender", "Other", "Prefer not to say"] as const;
export const EMPLOYMENT_TYPES = ["Permanent", "Contract", "Third-party payroll"] as const;
export const INDUSTRIES = [
  "BFSI", "Insurance", "Fintech", "Healthcare", "Retail", "Telecom", "Manufacturing", "IT Services",
  "Consulting", "E-commerce", "Education", "Logistics", "Energy", "SaaS", "FMCG", "Automotive",
  "Media & Entertainment",
] as const;
export const RELOCATE = ["Yes", "No", "Depends"] as const;
export const SHIFTS = ["Day", "Rotational", "US night"] as const;
export const WORK_MODES = ["Onsite", "Hybrid", "Remote"] as const;
export const UG_DEGREES = [
  "B.Tech / B.E.", "BCA", "BBA", "B.Sc", "B.Com", "BA", "Diploma", "B.Pharm", "B.Des", "B.Arch", "LLB",
  "B.Voc", "BHM", "BJMC", "BPT", "No formal degree", "Other",
] as const;
export const PG_DEGREES = [
  "M.Tech / M.E.", "MBA / PGDM", "MCA", "M.Sc", "M.Com", "MA", "PhD", "PG Diploma / PGP", "M.Phil", "MSW",
  "M.Pharm", "M.Des", "M.Arch", "LLM", "Other",
] as const;
export const STUDY_MODES = ["Full-time", "Part-time", "Distance"] as const;
export const CERTIFICATIONS = ["CA", "CFA", "FRM", "CS", "ICWA (CMA)", "CPA", "Actuarial (IAI/SOA)", "Other"] as const;

export const NO_FORMAL_DEGREE = "No formal degree";

export type FieldKind =
  | "text" | "textarea" | "email" | "tel" | "url" | "date"
  | "number"      // decimal, e.g. LPA
  | "int"         // whole number
  | "duration"    // stored as whole months, edited as years + months
  | "bool"        // optional boolean: "" | "true" | "false"
  | "select"      // one of options
  | "multi"       // several of options
  | "tags";       // free text list

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  section: SectionId;
  options?: readonly string[];
  maxLen?: number;          // string length, or per item length for tags
  minLen?: number;          // per item min length for tags
  min?: number;
  max?: number;
  minItems?: number;
  maxItems?: number;
  hint?: string;
  placeholder?: string;
  half?: boolean;           // render two to a row
  /** Only shown (and only sent) when this returns true. */
  showIf?: (v: FormValues) => boolean;
}

export type FormValue = string | string[];
export type FormValues = Record<string, FormValue>;

export const SECTIONS = [
  { id: "personal", title: "Personal" },
  { id: "work", title: "Work & experience" },
  { id: "salary", title: "Salary, notice & offer" },
  { id: "education", title: "Education" },
  { id: "location", title: "Location & preferences" },
  { id: "other", title: "Other" },
] as const;
export type SectionId = (typeof SECTIONS)[number]["id"];

const serving = (v: FormValues) => v.noticePeriodServing === "true";
const hasOffer = (v: FormValues) => v.offerInHand === "true";

export const FIELDS: readonly FieldDef[] = [
  // Personal
  { key: "firstName", label: "First name", kind: "text", section: "personal", maxLen: 60, half: true },
  { key: "lastName", label: "Last name", kind: "text", section: "personal", maxLen: 60, half: true },
  { key: "middleName", label: "Middle name", kind: "text", section: "personal", maxLen: 60 },
  { key: "email", label: "Email", kind: "email", section: "personal", maxLen: 254 },
  { key: "primaryMobile", label: "Mobile", kind: "tel", section: "personal", half: true, placeholder: "9876543210" },
  { key: "altMobile", label: "Alt mobile", kind: "tel", section: "personal", half: true },
  { key: "dob", label: "Date of birth", kind: "date", section: "personal", half: true },
  { key: "gender", label: "Gender", kind: "select", section: "personal", options: GENDERS, half: true },
  { key: "linkedInUrl", label: "LinkedIn URL", kind: "url", section: "personal", placeholder: "https://www.linkedin.com/in/…" },
  { key: "panNumber", label: "PAN", kind: "text", section: "personal", maxLen: 10, placeholder: "ABCDE1234F" },

  // Work & experience
  { key: "currentCompany", label: "Current company", kind: "text", section: "work", maxLen: 150 },
  { key: "currentDesignation", label: "Current designation", kind: "text", section: "work", maxLen: 150 },
  { key: "employmentType", label: "Employment type", kind: "select", section: "work", options: EMPLOYMENT_TYPES },
  { key: "totalExperienceMonths", label: "Total experience", kind: "duration", section: "work", min: 0, max: 600, half: true },
  { key: "relevantExperienceMonths", label: "Relevant experience", kind: "duration", section: "work", min: 0, max: 600, half: true },
  { key: "skills", label: "Skills", kind: "tags", section: "work", minItems: 2, maxItems: 30, maxLen: 40, hint: "Comma separated, at least 2", placeholder: "SQL, Power BI, Python" },
  { key: "industryExperience", label: "Industry experience", kind: "multi", section: "work", options: INDUSTRIES },
  { key: "domainExperience", label: "Domain experience", kind: "tags", section: "work", minLen: 2, maxLen: 80, hint: "Comma separated", placeholder: "Credit Risk, Collections" },
  { key: "relevantExperience", label: "Relevant experience summary", kind: "textarea", section: "work", maxLen: 2000 },
  { key: "clientFacingExposure", label: "Client facing exposure", kind: "text", section: "work", maxLen: 160 },
  { key: "teamHandlingExposure", label: "Team handling exposure", kind: "text", section: "work", maxLen: 160 },
  { key: "reasonForChange", label: "Reason for change", kind: "text", section: "work", maxLen: 60 },

  // Salary, notice & offer
  { key: "currentCTCFixed", label: "Current fixed (LPA)", kind: "number", section: "salary", min: 0, max: 1000, half: true },
  { key: "currentCTCVariable", label: "Current variable (LPA)", kind: "number", section: "salary", min: 0, max: 1000, half: true },
  { key: "currentCTC", label: "Current CTC (LPA)", kind: "number", section: "salary", min: 0, max: 1000, half: true, hint: "Total. Worked out for you if fixed is filled." },
  { key: "expectedCTC", label: "Expected CTC (LPA)", kind: "number", section: "salary", min: 0, max: 1000, half: true },
  { key: "noticePeriodDays", label: "Notice period (days)", kind: "int", section: "salary", min: 0, max: 365, half: true, hint: "0 = immediate" },
  { key: "noticePeriodServing", label: "Serving notice?", kind: "bool", section: "salary", half: true },
  { key: "lastWorkingDay", label: "Last working day", kind: "date", section: "salary", showIf: serving },
  { key: "offerInHand", label: "Offer in hand?", kind: "bool", section: "salary" },
  { key: "offerCompany", label: "Offer company", kind: "text", section: "salary", maxLen: 150, showIf: hasOffer },
  { key: "offerCTC", label: "Offer CTC (LPA)", kind: "number", section: "salary", min: 0, max: 1000, half: true, showIf: hasOffer },
  { key: "offerJoiningDate", label: "Offer joining date", kind: "date", section: "salary", half: true, showIf: hasOffer },

  // Education
  { key: "ugDegree", label: "UG degree", kind: "select", section: "education", options: UG_DEGREES },
  { key: "ugSpecialization", label: "UG specialization", kind: "text", section: "education", maxLen: 100 },
  { key: "ugInstitute", label: "UG institute", kind: "text", section: "education", maxLen: 200 },
  { key: "ugYearOfPassing", label: "UG year of passing", kind: "int", section: "education", half: true },
  { key: "ugMode", label: "UG mode", kind: "select", section: "education", options: STUDY_MODES, half: true },
  { key: "pgDegree", label: "PG degree", kind: "select", section: "education", options: PG_DEGREES },
  { key: "pgSpecialization", label: "PG specialization", kind: "text", section: "education", maxLen: 100 },
  { key: "pgInstitute", label: "PG institute", kind: "text", section: "education", maxLen: 200 },
  { key: "pgYearOfPassing", label: "PG year of passing", kind: "int", section: "education", half: true },
  { key: "pgMode", label: "PG mode", kind: "select", section: "education", options: STUDY_MODES, half: true },
  { key: "certifications", label: "Certifications", kind: "multi", section: "education", options: CERTIFICATIONS },

  // Location & preferences
  { key: "currentLocation", label: "Current location", kind: "text", section: "location", maxLen: 150 },
  { key: "preferredLocations", label: "Preferred locations", kind: "tags", section: "location", maxItems: 10, maxLen: 80, hint: "Comma separated, up to 10" },
  { key: "openToRelocate", label: "Open to relocate", kind: "select", section: "location", options: RELOCATE, half: true },
  { key: "shiftPreference", label: "Shift preference", kind: "select", section: "location", options: SHIFTS, half: true },
  { key: "workModePreference", label: "Work mode", kind: "multi", section: "location", options: WORK_MODES },

  // Other
  { key: "naukriProfileId", label: "Naukri profile ID", kind: "text", section: "other", maxLen: 60 },
  { key: "remarks", label: "Remarks", kind: "textarea", section: "other", maxLen: 2000 },
];

/** Sent with the capture but never shown as an input. */
export const HIDDEN_KEYS = ["resumeText"] as const;
export const RESUME_TEXT_MAX = 5000;
/**
 * The candidate's text read from the page (profile block plus attached CV text), kept in the
 * panel's memory only. The screening API takes up to this many characters as `resumeText`.
 */
export const SCREEN_TEXT_MAX = 30000;

// ---- v2: job roles, screening, Copilot (API contract, section 2) ----------------------------

/** GET /ext/job-roles: how many of the recruiter's roles the dropdown asks for (the most the server gives). */
export const ROLE_LIST_LIMIT = 100;

/** What a Quick screen score means. The same bands the portal's AI screening scores by, best first. */
export const SCORE_BANDS = [
  { min: 90, label: "Excellent match" },
  { min: 75, label: "Strong match" },
  { min: 60, label: "Average match" },
  { min: 40, label: "Weak match" },
  { min: 0, label: "Poor match" },
] as const;

/**
 * The only form fields sent to screening as `profile`, exactly as the contract lists them. Last
 * name, email, mobile, date of birth and PAN are not here and never go to screening or Copilot.
 */
export const SCREEN_PROFILE_KEYS = [
  // Only for the HR comment the portal drafts from the result ("She has…").
  "firstName", "gender", "reasonForChange",
  "currentCompany", "currentDesignation", "employmentType", "totalExperienceMonths", "relevantExperienceMonths",
  "relevantExperience", "industryExperience", "domainExperience", "skills", "clientFacingExposure",
  "teamHandlingExposure", "currentLocation", "preferredLocations", "openToRelocate", "shiftPreference",
  "workModePreference", "currentCTC", "expectedCTC", "noticePeriodDays", "noticePeriodServing", "ugDegree",
  "ugSpecialization", "ugInstitute", "pgDegree", "pgSpecialization", "pgInstitute", "certifications",
] as const;

/** Form fields that are personal. Only first name and gender are in the screening `profile`. All are blanked out of Copilot messages. */
export const PERSONAL_KEYS = ["firstName", "middleName", "lastName", "email", "primaryMobile", "altMobile", "dob", "gender", "panNumber"] as const;

export const SCREEN_FILENAME_MAX = 150;
export const SCREEN_SCORE_MAX = 100;

/** POST /ext/copilot/chat: the longest message. */
export const COPILOT_MESSAGE_MAX = 2000;

export const FIELD_BY_KEY: ReadonlyMap<string, FieldDef> = new Map(FIELDS.map((f) => [f.key, f]));

export const UG_ROW = ["ugSpecialization", "ugInstitute", "ugYearOfPassing", "ugMode"] as const;
export const PG_ROW = ["pgSpecialization", "pgInstitute", "pgYearOfPassing", "pgMode"] as const;

export function isListKind(kind: FieldKind): boolean {
  return kind === "multi" || kind === "tags";
}

export function emptyValues(): FormValues {
  const v: FormValues = {};
  for (const f of FIELDS) v[f.key] = isListKind(f.kind) ? [] : "";
  for (const k of HIDDEN_KEYS) v[k] = "";
  return v;
}

export function labelOf(key: string): string {
  return FIELD_BY_KEY.get(key)?.label ?? key;
}
