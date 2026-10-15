import { describe, expect, it } from "vitest";

import { llamaParseText, markdownFrom } from "./llamaparse.js";

describe("LlamaParse", () => {
  it("returns markdown and does not invent fields", async () => {
    const calls: string[] = [];
    const text = await llamaParseText({
      apiKey: "llx-test",
      bytes: new Uint8Array([1, 2, 3]),
      fileName: "Ada.pdf",
      mime: "application/pdf",
      sleep: async () => {},
      fetchImpl: async (url) => {
        calls.push(String(url));
        if (String(url).endsWith("/upload")) {
          return Response.json({ id: "job-1", status: "PENDING" });
        }
        return Response.json({
          job: { status: "COMPLETED" },
          markdown: "Ada Lovelace\nada@university.edu\nNurse",
        });
      },
    });
    expect(text).toContain("Ada Lovelace");
    expect(text).not.toContain("school:");
    expect(calls[0]).toBe("https://api.cloud.llamaindex.ai/api/v2/parse/upload");
    expect(calls[1]).toContain("/api/v2/parse/job-1?expand=markdown");
  });

  it("stays off when the key is empty", async () => {
    let called = 0;
    const text = await llamaParseText({
      apiKey: "",
      bytes: new Uint8Array([1]),
      fileName: "cv.pdf",
      mime: "application/pdf",
      fetchImpl: async () => {
        called += 1;
        return Response.json({});
      },
    });
    expect(text).toBeNull();
    expect(called).toBe(0);
  });

  it("reads markdown from pages", () => {
    expect(markdownFrom({ pages: [{ markdown: "Ward nurse at City Hospital" }] })).toContain("Ward nurse");
  });
});
