import { describe, expect, it } from "vitest";

import { handleMe, jidFromCookie, sessionCookie, type MeAccount, type MeHooks } from "./me.js";

const ACCOUNT: MeAccount = {
  name: "Ada Lovelace",
  phone: "2348012345678",
  email: "ada@example.com",
  school: "Unilag",
  course: "nursing",
  level: "bsc",
  graduation: "2026",
  city: "Lagos",
  skills: "python",
  cvFileName: "ada.pdf",
  applications: 3,
};

function hooks(overrides: Partial<MeHooks> = {}): MeHooks {
  return {
    consumeToken: (token) => (token === "good" ? "2348012345678@s.whatsapp.net" : null),
    read: (jid) => (jid === "2348012345678@s.whatsapp.net" ? ACCOUNT : null),
    secret: "test-secret",
    ...overrides,
  };
}

function call(url: string, cookie = "") {
  const captured = { status: 0, headers: {} as Record<string, string>, body: "" };
  const request = { method: "GET", headers: cookie ? { cookie } : {} } as never;
  const response = {
    headersSent: false,
    writeHead(status: number, headers?: Record<string, string>) {
      captured.status = status;
      captured.headers = headers ?? {};
      return this;
    },
    end(body?: string) {
      captured.body = body ?? "";
      return this;
    },
  } as never;
  handleMe(request, response, new URL(url, "https://bot.example"), hooks());
  return captured;
}

describe("/me", () => {
  it("round-trips a signed session and rejects tampering and expiry", () => {
    const cookie = sessionCookie("2348012345678@s.whatsapp.net", "test-secret", 1_000).split(";")[0] ?? "";
    expect(jidFromCookie(cookie, "test-secret", 2_000)).toBe("2348012345678@s.whatsapp.net");
    expect(jidFromCookie(cookie, "other-secret", 2_000)).toBe("");
    expect(jidFromCookie(cookie, "test-secret", 1_000 + 13 * 60 * 60 * 1000)).toBe("");
  });

  it("turns a one-time token into a session and then shows the account", () => {
    const login = call("/me?token=good");
    expect(login.status).toBe(303);
    expect(login.headers.Location).toBe("/me");
    const cookie = (login.headers["Set-Cookie"] ?? "").split(";")[0] ?? "";
    const page = call("/me", cookie);
    expect(page.status).toBe(200);
    expect(page.body).toContain("Ada Lovelace");
    expect(page.body).toContain("ada@example.com");
    expect(page.body).toContain("ada.pdf");
  });

  it("asks for !login when there is no session, and a bad token is not a session", () => {
    const anonymous = call("/me");
    expect(anonymous.status).toBe(401);
    expect(anonymous.body).toContain("!login");
    expect(call("/me?token=bad").status).toBe(401);
  });
});
