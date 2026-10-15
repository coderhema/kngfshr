import { describe, expect, it } from "vitest";

import { cvFieldStatus, cvKind, extractCvFields, kindFromMagic, mimeFromName, nameFromCaption, textIsReadable } from "./extract.js";

const ADA = [
  "Ada Lovelace",
  "ada@university.edu",
  "+234 801 234 5678",
  "Education",
  "BSc Computer Science",
  "Skills",
  "Python, SQL",
  "Experience",
  "Intern, City Hospital",
  "Supported the ward team with patient records for a semester.",
].join("\n");

describe("extractCvFields", () => {
  it("reads contact, education, skills, and experience from a text CV", () => {
    const fields = extractCvFields(ADA);
    expect(fields.name).toBe("Ada Lovelace");
    expect(fields.email).toBe("ada@university.edu");
    expect(fields.phone).toBe("+2348012345678");
    expect(fields.education).toBe("bsc");
    expect(fields.field).toBe("Computer Science");
    expect(fields.skills).toEqual(expect.arrayContaining(["python", "sql"]));
    expect(fields.experience).toContain("Intern, City Hospital");
  });

  it("rewrites a local Nigerian number and reads an HND", () => {
    const fields = extractCvFields(
      ["Chinedu Okonkwo", "chinedu@school.edu", "0803 123 4567", "Education", "HND Accounting", "Skills", "Excel"].join(
        "\n",
      ),
    );
    expect(fields.name).toBe("Chinedu Okonkwo");
    expect(fields.phone).toBe("+2348031234567");
    expect(fields.education).toBe("hnd");
    expect(fields.field).toBe("Accounting");
    expect(fields.skills).toContain("excel");
  });

  it("treats a fresh graduate or NYSC line as a fresh graduate", () => {
    expect(extractCvFields("Amaka Bello\nfresh graduate, NYSC\nBSc Nursing\n").education).toBe("fresh_grad");
  });

  it("rejects a caption that is another command and accepts a name on the file", () => {
    expect(textIsReadable("12345")).toBe(false);
    expect(textIsReadable(ADA)).toBe(true);
    expect(nameFromCaption("Ada Lovelace", "!")).toBe("Ada Lovelace");
    expect(nameFromCaption("!cv Ada Lovelace", "!")).toBe("Ada Lovelace");
    expect(nameFromCaption("!jobs nurse", "!")).toBeNull();
    expect(cvKind("Ada.PDF", "application/octet-stream")).toBe("pdf");
    expect(cvKind("Ada.docx", "")).toBe("docx");
    expect(cvKind("photo.png", "image/png")).toBe("image");
    expect(cvKind("cv.jpg", "image/jpeg")).toBe("image");
    expect(cvKind("old.doc", "application/msword")).toBeNull();
    expect(cvKind("resume.DOCX", "application/octet-stream")).toBe("docx");
    expect(mimeFromName("Ada.PDF")).toBe("application/pdf");
    expect(kindFromMagic(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]))).toBe("pdf");
    expect(kindFromMagic(new Uint8Array([0xff, 0xd8, 0xff, 0x00]))).toBe("image");
    expect(kindFromMagic(new TextEncoder().encode("hello"))).toBeNull();
  });

  it("reads a bare LinkedIn or GitHub link and reports which fields are present", () => {
    const fields = extractCvFields("Ada Lovelace\nada@university.edu\ngithub.com/ada\nlinkedin.com/in/ada\n");
    expect(fields.links).toEqual(expect.arrayContaining(["https://github.com/ada", "https://linkedin.com/in/ada"]));
    expect(cvFieldStatus(fields).found).toEqual(expect.arrayContaining(["name", "email", "links"]));
    expect(cvFieldStatus(fields).missing).toEqual(expect.arrayContaining(["phone", "school"]));
    expect(cvFieldStatus(fields).found.join(" ")).not.toContain("ada@");
  });
});
