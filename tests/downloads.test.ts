import { describe, expect, it } from "vitest";
import { baseName, cvDownload, fileUrl, fromNaukri } from "../src/shared/downloads";
import { wordToPdfFile } from "../src/shared/pdf";
import { readFileSync } from "node:fs";

describe("downloaded CVs", () => {
  it("turns saved paths into file addresses on Windows and elsewhere", () => {
    expect(fileUrl("C:\\Users\\A B\\Downloads\\Ananya CV.pdf")).toBe("file:///C:/Users/A%20B/Downloads/Ananya%20CV.pdf");
    expect(fileUrl("/home/a/Downloads/cv#1.pdf")).toBe("file:///home/a/Downloads/cv%231.pdf");
    expect(baseName("C:\\x\\y.docx")).toBe("y.docx");
  });
  it("only takes downloads from Naukri or Resdex", () => {
    expect(fromNaukri({ referrer: "https://resdex.naukri.com/v3/preview?x=1" })).toBe(true);
    expect(fromNaukri({ url: "blob:https://resdex.naukri.com/1234-abcd" })).toBe(true);
    expect(fromNaukri({ url: "https://example.com/cv.pdf", referrer: "https://mail.example.com/" })).toBe(false);
  });
  it("recognises CVs by name or by type, and names them", () => {
    expect(cvDownload({ filename: "/d/Ananya_CV.pdf" })).toEqual({ name: "Ananya_CV.pdf" });
    expect(cvDownload({ filename: "/d/photo.jpg", mime: "image/jpeg" })).toBeNull();
    expect(cvDownload({ filename: "/tmp/0162-guid", mime: "application/pdf", finalUrl: "https://resdex.naukri.com/cvfile/Ananya%20CV.pdf" })).toEqual({ name: "Ananya CV.pdf" });
    expect(cvDownload({ filename: "/tmp/guid", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", finalUrl: "https://resdex.naukri.com/dl" })).toEqual({ name: "dl.docx" });
  });
  it("makes a labelled PDF from a Word CV", async () => {
    const res = await wordToPdfFile(new File([readFileSync("tests/fixtures/word/rohan.docx") as Uint8Array<ArrayBuffer>], "Rohan Mehta.docx"));
    if (!("file" in res)) throw new Error(res.error);
    expect(res.file.name).toBe("Rohan Mehta.pdf");
    const s = Array.from(new Uint8Array(await res.file.arrayBuffer()), (c) => String.fromCharCode(c)).join("");
    expect(s.startsWith("%PDF-")).toBe(true);
    expect(s).toContain("Converted from the candidate's Word CV \\(Rohan Mehta.docx\\)");
  });
});
