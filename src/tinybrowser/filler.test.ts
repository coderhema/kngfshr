import { describe, expect, it } from "vitest";

import { silentLogger } from "../types.js";
import { TinyBrowserFiller, agentGoal, jobTitleFromTask } from "./filler.js";

function heldPage(text = "Please sign in to continue", url = "https://jobs.example/login") {
  return {
    goto: async () => undefined,
    click: async () => false,
    fields: async () => [],
    text: async () => text,
    url: () => url,
    wait: async () => undefined,
  };
}

function fillerFor(page: Record<string, unknown>, closed: string[] = []) {
  const live = { ...page, close: async () => closed.push("page") };
  return new TinyBrowserFiller({
    log: silentLogger,
    connect: async () =>
      ({
        isConnected: () => true,
        contexts: () => [{ newPage: async () => live }],
      }) as never,
    openPage: () => page as never,
  });
}

describe("agentGoal", () => {
  it("carries the student's details so the model can fill fields without guessing", () => {
    const goal = agentGoal(
      {
        name: "Ada Obi",
        email: "ada@example.com",
        phone: "",
        school: "UNILAG",
        field: "Computer Science",
        level: "BSc",
        graduationYear: "2027",
        city: "Lagos",
        links: "https://ada.example",
        skills: "TypeScript",
        extras: { "Visa sponsorship": "Yes" },
      },
      "https://jobs.example/apply",
    );
    expect(goal).toContain("https://jobs.example/apply");
    expect(goal).toContain("- Full name: Ada Obi");
    expect(goal).toContain("- Email: ada@example.com");
    expect(goal).toContain("- Visa sponsorship: Yes");
    expect(goal).not.toContain("Phone:");
    expect(goal).toContain("Never submit");
  });
});

describe("jobTitleFromTask", () => {
  it("reads the role from an application goal", () => {
    expect(jobTitleFromTask("Apply to this job.\nJob title: Software Engineer Intern\nPage: https://jobs.example/1")).toBe("Software Engineer Intern");
    expect(jobTitleFromTask("Apply")).toBe("");
  });
});

describe("TinyBrowserFiller", () => {
  it("holds on a login wall, reports the run, and releases the page on cancel", async () => {
    const closed: string[] = [];
    const filler = fillerFor(heldPage(), closed);
    const started = await filler.startApplication({ task: "Apply", startUrl: "https://jobs.example/login" });
    expect(started?.taskId).toBe("tinybrowser:1");
    await filler.settle();
    const run = await filler.applicationRun(started?.taskId ?? "");
    expect(run?.status).toBe("COMPLETED");
    expect(run?.result).toMatchObject({ blocker: "login" });
    await filler.cancelApplication(started?.taskId ?? "");
    expect(closed).toEqual(["page"]);
  });

  it("reads a page in a fresh page and closes it afterwards", async () => {
    const closed: string[] = [];
    const page = { goto: async () => undefined, content: async () => "<html>hello</html>", close: async () => closed.push("page") };
    const filler = new TinyBrowserFiller({
      log: silentLogger,
      connect: async () =>
        ({
          isConnected: () => true,
          contexts: () => [{ newPage: async () => page }],
        }) as never,
    });
    expect(await filler.readPage("https://jobs.example/1")).toBe("<html>hello</html>");
    expect(closed).toEqual(["page"]);
  });

  it("warms the daemon connection once", async () => {
    let connects = 0;
    const filler = new TinyBrowserFiller({
      log: silentLogger,
      daemon: { ensure: async () => "http://127.0.0.1:1" } as never,
      connect: async () => {
        connects += 1;
        return { isConnected: () => true } as never;
      },
    });
    await filler.warm();
    await filler.warm();
    expect(connects).toBe(1);
  });

  it("routes reads through the read daemon when one is configured", async () => {
    const seen: string[] = [];
    const page = { goto: async () => undefined, content: async () => "<html>blood</html>", close: async () => undefined };
    const filler = new TinyBrowserFiller({
      log: silentLogger,
      daemon: { ensure: async () => "http://127.0.0.1:9222" } as never,
      readDaemon: { ensure: async () => "http://127.0.0.1:9333" } as never,
      connect: async (url: string) => {
        seen.push(url);
        return { isConnected: () => true, contexts: () => [{ newPage: async () => page }] } as never;
      },
    });
    expect(await filler.readPage("https://jobs.example/1")).toBe("<html>blood</html>");
    expect(seen).toEqual(["http://127.0.0.1:9333"]);
  });

  it("falls back to the fill browser when the read daemon does not start", async () => {
    const seen: string[] = [];
    const page = { goto: async () => undefined, content: async () => "<html>fill</html>", close: async () => undefined };
    const filler = new TinyBrowserFiller({
      log: silentLogger,
      daemon: { ensure: async () => "http://127.0.0.1:9222" } as never,
      readDaemon: { ensure: async () => Promise.reject(new Error("blood-browser did not start")) } as never,
      connect: async (url: string) => {
        seen.push(url);
        return { isConnected: () => true, contexts: () => [{ newPage: async () => page }] } as never;
      },
    });
    expect(await filler.readPage("https://jobs.example/1")).toBe("<html>fill</html>");
    expect(seen).toEqual(["http://127.0.0.1:9222"]);
  });

  it("reports a failure when the daemon cannot be reached", async () => {
    const filler = new TinyBrowserFiller({
      log: silentLogger,
      daemon: { ensure: async () => "http://127.0.0.1:1" } as never,
      connect: async () => {
        throw new Error("connect refused");
      },
    });
    expect(await filler.startApplication({ task: "Apply", startUrl: "https://jobs.example/1" })).toBeNull();
    expect(filler.startFailure()).toContain("tinybrowser failed to open a page");
  });
});
