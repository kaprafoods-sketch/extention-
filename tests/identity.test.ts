import { describe, expect, it } from "vitest";
import { candidateIdentity, sameCandidate } from "../src/shared/identity";

const ananya = candidateIdentity({ firstName: "Ananya", lastName: "Kulkarni", email: "ananya.k@example.com", dob: "1997-03-14" });
const meera = candidateIdentity({ firstName: "Meera", lastName: "Iyer", email: "meera.iyer@example.com", dob: "1999-09-09" });

describe("candidate identity", () => {
  it("tells two candidates apart and matches the same one", () => {
    expect(sameCandidate(ananya, meera)).toBe(false);
    expect(sameCandidate(ananya, candidateIdentity({ firstName: " ananya ", lastName: "KULKARNI", email: "Ananya.K@example.com" }))).toBe(true);
  });

  it("uses the name, then the date of birth, when an email is missing", () => {
    expect(sameCandidate(candidateIdentity({ firstName: "Ananya", lastName: "Kulkarni" }), ananya)).toBe(true);
    expect(sameCandidate(candidateIdentity({ firstName: "Meera", lastName: "Iyer" }), ananya)).toBe(false);
    expect(sameCandidate(candidateIdentity({ firstName: "Ananya", lastName: "Kulkarni", dob: "2001-01-01" }), ananya)).toBe(false);
  });

  it("never calls an unknown read a different candidate", () => {
    expect(candidateIdentity({ skills: ["sql"] })).toBeNull();
    expect(sameCandidate(null, ananya)).toBe(true);
  });
});
