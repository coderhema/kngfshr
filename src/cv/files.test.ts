import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { CvVault, cvDelivery, publicCvUrl } from "./files.js";
import { PairBoard, startCvHost } from "./host.js";

describe("CvVault and host", () => {
  it("stores one file per token, serves it, and deletes the previous file on replace", async () => {
    const vault = new CvVault(mkdtempSync(join(tmpdir(), "kngfshr-cv-")));
    const first = vault.save({
      previousToken: "",
      bytes: new TextEncoder().encode("%PDF-ada"),
      fileName: "Ada.pdf",
      kind: "pdf",
    });
    const second = vault.save({
      previousToken: first.token,
      bytes: new TextEncoder().encode("docx-bytes"),
      fileName: "Ada.docx",
      kind: "docx",
    });
    expect(first.token).toMatch(/^[a-f0-9]{32}$/);
    expect(vault.fileFor(first.token)).toBeNull();
    expect(vault.fileFor(second.token)?.mime).toContain("wordprocessingml");

    const hosted = await startCvHost({
      host: "127.0.0.1",
      port: 0,
      resolve: (token) => {
        const file = vault.fileFor(token);
        if (!file) return null;
        return { ...file, fileName: token === second.token ? "Ada.docx" : "Ada.pdf" };
      },
    });
    try {
      const ok = await fetch(`http://127.0.0.1:${hosted.port}/cv/${second.token}`);
      expect(ok.status).toBe(200);
      expect(ok.headers.get("content-type")).toContain("wordprocessingml");
      expect(ok.headers.get("cache-control")).toContain("no-store");
      expect(await ok.text()).toBe("docx-bytes");
      const home = await fetch(`http://127.0.0.1:${hosted.port}/`);
      expect(home.status).toBe(200);
      expect(home.headers.get("content-type")).toContain("text/html");
      expect((await fetch(`http://127.0.0.1:${hosted.port}/cv/${"ab".repeat(16)}`)).status).toBe(404);
    } finally {
      await new Promise<void>((resolve, reject) => {
        hosted.server.close((error) => (error ? reject(error) : resolve()));
      });
    }

    expect(publicCvUrl("https://cv.example.com/", second.token)).toBe(
      `https://cv.example.com/cv/${second.token}`,
    );
    expect(cvDelivery({ cvToken: second.token, cvUrl: "" }, "https://cv.example.com")).toEqual({
      mode: "upload",
      url: `https://cv.example.com/cv/${second.token}`,
    });
    expect(cvDelivery({ cvToken: "", cvUrl: "https://example.com/ada.pdf" }, "")).toEqual({
      mode: "link",
      url: "https://example.com/ada.pdf",
    });
    expect(cvDelivery({ cvToken: second.token, cvUrl: "" }, "")).toEqual({ mode: "local" });
    expect(cvDelivery({ cvToken: "", cvUrl: "" }, "")).toBeNull();
  });

  it("retries when the CV port is still taken, and does not retry other bind errors", async () => {
    const blocker = createServer();
    const occupied = await new Promise<number>((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(0, "127.0.0.1", () => {
        const address = blocker.address();
        if (!address || typeof address === "string") {
          reject(new Error("missing port"));
          return;
        }
        resolve(address.port);
      });
    });
    let sleeps = 0;
    const hosted = await startCvHost({
      host: "127.0.0.1",
      port: occupied,
      attempts: 3,
      resolve: () => null,
      sleep: () =>
        new Promise((resolve) => {
          sleeps += 1;
          blocker.close(() => resolve());
        }),
    });
    expect(sleeps).toBe(1);
    expect(hosted.port).toBe(occupied);
    await closeServer(hosted.server);

    sleeps = 0;
    await expect(
      startCvHost({
        host: "127.0.0.1",
        port: -1,
        attempts: 3,
        resolve: () => null,
        sleep: async () => {
          sleeps += 1;
        },
      }),
    ).rejects.toThrow();
    expect(sleeps).toBe(0);
  });

  it("serves healthz and a pairing code only when the token matches", async () => {
    const board = new PairBoard();
    const hosted = await startCvHost({
      host: "127.0.0.1",
      port: 0,
      pairToken: "pair-secret",
      pair: board,
      resolve: () => null,
    });
    try {
      const health = await fetch(`http://127.0.0.1:${hosted.port}/healthz`);
      expect(health.status).toBe(200);
      expect(await health.text()).toBe("ok\n");
      const version = await fetch(`http://127.0.0.1:${hosted.port}/healthz/version`);
      expect(version.status).toBe(200);
      const info = (await version.json()) as { commit: string; bootedAt: string };
      expect(typeof info.commit).toBe("string");
      expect(info.bootedAt).toMatch(/^\d{4}-/);

      board.set("ABCD-EFGH");
      const hidden = await fetch(`http://127.0.0.1:${hosted.port}/pair`);
      expect(hidden.status).toBe(401);
      expect(await hidden.text()).not.toContain("ABCD-EFGH");

      const wrong = await fetch(`http://127.0.0.1:${hosted.port}/pair?token=nope`);
      expect(wrong.status).toBe(401);
      expect(await wrong.text()).not.toContain("ABCD-EFGH");

      const page = await fetch(`http://127.0.0.1:${hosted.port}/pair?token=pair-secret`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("ABCD-EFGH");

      const header = await fetch(`http://127.0.0.1:${hosted.port}/pair`, {
        headers: { authorization: "Bearer pair-secret" },
      });
      expect(header.status).toBe(200);
      board.clear();
      const waiting = await fetch(`http://127.0.0.1:${hosted.port}/pair?token=pair-secret`);
      expect(await waiting.text()).toContain("No pairing code yet");
    } finally {
      await closeServer(hosted.server);
    }

    const closed = await startCvHost({
      host: "127.0.0.1",
      port: 0,
      resolve: () => null,
    });
    try {
      expect((await fetch(`http://127.0.0.1:${closed.port}/pair`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${closed.port}/healthz`)).status).toBe(200);
    } finally {
      await closeServer(closed.server);
    }
  });
});

function closeServer(server: { close: (callback: (error?: Error) => void) => void }): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

describe("version info", () => {
  it("shows only a hex commit from RENDER_GIT_COMMIT", async () => {
    const { versionInfo } = await import("./host.js");
    expect(versionInfo({ RENDER_GIT_COMMIT: "59c3025997ffdad7fafa387589b21514c0b8eb6a" }).commit).toBe("59c3025997ff");
    expect(versionInfo({ RENDER_GIT_COMMIT: "not a commit; secret=x" }).commit).toBe("");
    expect(versionInfo({}).commit).toBe("");
  });
});
