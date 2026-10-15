import { describe, expect, it } from "vitest";

import type { ChatClient, ChatCompletion } from "../chat/types.js";
import { interpretCvText, mergeCvModel } from "./interpret.js";
import { extractCvFields } from "./extract.js";

const CV = [
  "Ada Lovelace",
  "ada@university.edu",
  "+234 801 234 5678",
  "University of Lagos",
  "BSc Computer Science",
  "Graduation: 2026",
  "Location: Lagos",
  "https://linkedin.com/in/ada",
  "https://github.com/ada",
  "Skills",
  "Python, SQL",
  "Experience",
  "Intern, City Hospital",
].join("\n");

describe("interpretCvText", () => {
  it("keeps model fields that appear in the CV and drops anything invented", async () => {
    const chat: ChatClient = {
      async complete(): Promise<ChatCompletion> {
        return {
          content: JSON.stringify({
            name: "Ada Lovelace",
            email: "fake@example.com",
            phone: "+2348012345678",
            location: "Lagos",
            school: "University of Lagos",
            course: "Computer Science",
            level: "bsc",
            graduationYear: "2026",
            skills: "python, invented-skill",
            experience: "Intern, City Hospital",
            links: "https://linkedin.com/in/ada https://github.com/ada https://evil.example/cv",
          }),
          toolCalls: [],
        };
      },
    };
    const fields = await interpretCvText(CV, chat);
    expect(fields.name).toBe("Ada Lovelace");
    expect(fields.email).toBe("ada@university.edu");
    expect(fields.phone).toBe("+2348012345678");
    expect(fields.school).toBe("University of Lagos");
    expect(fields.city).toBe("Lagos");
    expect(fields.field).toBe("Computer Science");
    expect(fields.education).toBe("bsc");
    expect(fields.graduationYear).toBe(2026);
    expect(fields.skills).toContain("python");
    expect(fields.skills).not.toContain("invented-skill");
    expect(fields.links).toEqual(["https://linkedin.com/in/ada", "https://github.com/ada"]);
    expect(fields.links.join(" ")).not.toContain("evil.example");
  });

  it("uses the local read when the model is off or returns nothing usable", async () => {
    const local = extractCvFields(CV);
    expect(await interpretCvText(CV, null)).toEqual(local);
    expect(mergeCvModel(local, "not json", CV)).toEqual(local);
    const broken: ChatClient = {
      async complete(): Promise<ChatCompletion> {
        throw new Error("down");
      },
    };
    expect(await interpretCvText(CV, broken)).toEqual(local);
  });

  it("sends a strict schema and fills a blank email, phone, and GitHub from the CV text", async () => {
    let seenTools = -1;
    let strict = false;
    let required: unknown;
    const chat: ChatClient = {
      async complete(input): Promise<ChatCompletion> {
        seenTools = input.tools.length;
        strict = input.responseFormat?.json_schema.strict === true;
        required = input.responseFormat?.json_schema.schema.required;
        return {
          content: JSON.stringify({
            name: "Ada Lovelace",
            email: "",
            phone: "",
            location: "Lagos",
            school: "University of Lagos",
            course: "Computer Science",
            level: "bsc",
            gradYear: "2026",
            skills: ["python"],
            experience: "Intern, City Hospital",
            links: [],
          }),
          toolCalls: [],
        };
      },
    };
    const source = `${CV}\ngithub.com/ada`;
    const fields = await interpretCvText(source, chat);
    expect(seenTools).toBe(0);
    expect(strict).toBe(true);
    expect(required).toEqual(expect.arrayContaining(["name", "email", "phone", "location", "school", "course", "level", "gradYear", "skills", "experience", "links"]));
    expect(fields.email).toBe("ada@university.edu");
    expect(fields.phone).toBe("+2348012345678");
    expect(fields.graduationYear).toBe(2026);
    expect(fields.links).toEqual(expect.arrayContaining(["https://linkedin.com/in/ada", "https://github.com/ada"]));
    expect(fields.skills).not.toContain("invented-skill");
  });
});
