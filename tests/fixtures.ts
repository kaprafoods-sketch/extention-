import { emptyValues, type FormValues } from "../src/shared/fields";

/** The `data.parsed` example from the API document, section 4. */
export const PARSED_EXAMPLE = {
  firstName: "Rahul", middleName: null, lastName: "Sharma", primaryMobile: "9876543210", altMobile: null,
  altEmail: null, dob: "1996-04-12", skills: ["SQL", "Power BI", "Python", "Excel"],
  industryExperience: "BFSI, IT Services", domainExperience: ["Credit Risk"], totalExperienceYears: 5.2,
  relevantExperienceYears: 4, seniorityLevel: "Mid", currentCompany: "Infosys",
  currentDesignation: "Senior Data Analyst", employmentType: "Permanent",
  relevantExperience: "4 years of SQL/Power BI reporting for BFSI clients", clientFacingExposure: null,
  teamHandlingExposure: null, ugDegree: "B.Tech / B.E.", ugSpecialization: "Computer Science",
  ugInstitute: "RV College of Engineering", ugYearOfPassing: 2018, pgDegree: null, pgSpecialization: null,
  pgInstitute: null, pgYearOfPassing: null, certifications: ["CFA"], currentLocation: "Bengaluru",
  preferredLocations: ["Bengaluru", "Pune"], openToRelocate: "Yes", shiftPreference: null,
  noticePeriodDays: 60, offerInHand: false, currentCTC: 12.5, currentCTCFixed: 11, currentCTCVariable: 1.5,
  expectedCTC: 16, linkedInUrl: "https://www.linkedin.com/in/rahul-sharma", remarks: null,
  resumeText: "Rahul Sharma rahul.sharma@gmail.com … full CV text …",
};

/** The smallest form the API accepts. */
export function minimalForm(extra: FormValues = {}): FormValues {
  return {
    ...emptyValues(), lastName: "Sharma", email: "rahul.sharma@gmail.com", skills: ["SQL", "Python"],
    currentCTC: "12.5", ugDegree: "B.Tech / B.E.", ugInstitute: "RV College of Engineering", ...extra,
  };
}

export const NOW = new Date(2026, 10, 28);
