import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { startCvHost } from "../cv/host.js";
import { adminId } from "../admin/profiles.js";
import { parseCommand } from "../commands/parse.js";
import { BOT, NOW, USER, message, saveProfile, setup } from "../testing/bot-harness.js";
import { Store } from "../store.js";
import { applyProfileUpdates } from "./edit.js";
import { answerTarget, prefillExtras, reusableAnswers } from "./facts.js";
import { looksLikeProfileStatement, ruleUpdates, validateProfileUpdates } from "./statements.js";

const text = (replies: Array<{ text?: string }>) => replies.map((reply) => reply.text ?? "").join("\n");

describe("student profile record", () => {
  it("migrates old rows once: links split, form answers kept, sources marked", () => {
    const dir = mkdtempSync(join(tmpdir(), "kngfshr-profile-"));
    const path = join(dir, "db.sqlite");
    const first = Store.open(path);
    first.saveProfile({
      userJid: USER,
      name: "Ada",
      email: "ada@uni.edu",
      phone: "+2348012345678",
      cvUrl: "",
      skills: "python",
      education: "bsc",
      studyYear: null,
      field: "Computer Science",
      basedCountry: "NG",
      nationality: "",
      workAuth: "unknown",
      wantsRemote: null,
      experience: "",
      cvToken: "",
      cvFileName: "",
      cvMime: "",
      links: "https://linkedin.com/in/ada https://github.com/ada https://ada.dev",
      updatedAt: NOW,
    });
    // Pretend this was saved by the previous version: drop the marker and the new values.
    const raw = (first as unknown as { db: { exec(sql: string): void } }).db;
    raw.exec("DELETE FROM app_meta; DELETE FROM profile_meta; UPDATE profiles SET linkedin = '', github = '', portfolio = ''");
    first.close?.();
    const second = Store.open(path);
    const profile = second.getProfile(USER)!;
    expect(profile.linkedin).toBe("https://linkedin.com/in/ada");
    expect(profile.github).toBe("https://github.com/ada");
    expect(profile.portfolio).toBe("https://ada.dev");
    expect(second.profileMeta(USER).name?.source).toBe("earlier");
    second.close?.();
    const third = Store.open(path);
    expect(third.getProfile(USER)?.linkedin).toBe("https://linkedin.com/in/ada");
    third.close?.();
  });

  it("records where each field came from and when", () => {
    const store = Store.open(":memory:");
    const applied = applyProfileUpdates({ store, userJid: USER, updates: [{ kind: "field", key: "city", value: "Abuja" }], source: "chat", now: NOW });
    expect(applied.saved.join(" ")).toMatch(/location Abuja/i);
    expect(store.getProfile(USER)?.city).toBe("Abuja");
    expect(store.getProfile(USER)?.basedCountry).toBe("NG");
    expect(store.profileMeta(USER).city).toEqual({ source: "chat", updatedAt: NOW });
  });

  it("never saves passwords or sensitive answers", () => {
    const store = Store.open(":memory:");
    const applied = applyProfileUpdates({ store, userJid: USER, updates: [{ kind: "fact", label: "Portal password", value: "hunter2" }], source: "form", now: NOW });
    expect(applied.saved).toEqual([]);
    expect(store.facts(USER)).toEqual([]);
    expect(store.saveFact(USER, { key: "otp", label: "OTP", value: "1234" }, "form", NOW)).toBe(false);
    expect(answerTarget("What is your ethnicity?")).toBeNull();
    expect(answerTarget("Do you have a disability?")).toBeNull();
    expect(answerTarget("Why do you want to work at Acme?")).toBeNull();
    expect(reusableAnswers({ "Password": "x", "Date of birth": "1/1/2000" })).toEqual([]);
  });

  it("keeps reusable form answers and prefills only matching choices", () => {
    const kept = reusableAnswers({ "How did you hear about us?": "LinkedIn", "LinkedIn profile": "https://linkedin.com/in/ada" });
    expect(kept.map((item) => item.target.kind)).toEqual(["fact", "field"]);
    const filled = prefillExtras(
      [
        { key: "other", label: "How did you hear about this job?", options: ["LinkedIn", "Friend"] },
        { key: "other", label: "Where did you hear about us?", options: ["Twitter", "Friend"] },
        { key: "name", label: "Name" },
      ],
      null,
      [{ key: "heard_about", value: "LinkedIn" }],
    );
    expect(filled).toEqual({ "How did you hear about this job?": "LinkedIn" });
  });

  it("reads plain statements with rules, and keeps only grounded model values", () => {
    expect(looksLikeProfileStatement("I'm now in Abuja")).toBe(true);
    expect(looksLikeProfileStatement("Can you find jobs in Abuja?")).toBe(false);
    expect(ruleUpdates("I'm now in Abuja")).toEqual([{ kind: "field", key: "city", value: "Abuja" }]);
    expect(ruleUpdates("I prefer remote")).toEqual([{ kind: "field", key: "remote", value: "remote" }]);
    expect(ruleUpdates("I graduate 2027")).toEqual([{ kind: "field", key: "grad_year", value: "2027" }]);
    const kept = validateProfileUpdates(
      JSON.stringify({ updates: [{ field: "roles", label: "", value: "product design" }, { field: "city", label: "", value: "Lagos" }] }),
      "I want product design roles",
    );
    expect(kept).toEqual([{ kind: "field", key: "roles", value: "product design" }]);
  });

  it("parses profile commands without breaking delete", () => {
    expect(parseCommand("my profile")).toEqual({ type: "profile_show" });
    expect(parseCommand("update city Abuja")).toEqual({ type: "profile_update", text: "city Abuja" });
    expect(parseCommand("change my city to Abuja")).toEqual({ type: "profile_update", text: "city Abuja" });
    expect(parseCommand("forget pay")).toEqual({ type: "profile_forget", field: "pay" });
    expect(parseCommand("forget")).toEqual({ type: "delete", confirm: false });
    expect(parseCommand("forget me")).toEqual({ type: "delete", confirm: false });
    expect(parseCommand("updates off")).not.toEqual(expect.objectContaining({ type: "profile_update" }));
  });
});

describe("profile in chat", () => {
  it("saves a chat statement, shows it, updates and forgets fields", async () => {
    const { bot, store } = setup();
    await saveProfile(bot);
    const saved = text(await bot.handle(message({ id: "s1", text: "I'm now in Abuja" }), BOT));
    expect(saved).toContain("Saved: location Abuja");
    expect(store.getProfile(USER)?.city).toBe("Abuja");

    expect(text(await bot.handle(message({ id: "s2", text: "update pay 200k naira monthly" }), BOT))).toContain("Saved: pay");
    expect(store.getProfile(USER)?.payExpectation).toContain("200k");
    expect(text(await bot.handle(message({ id: "s3", text: "update level intern" }), BOT))).toContain("Saved");
    expect(store.getProfile(USER)?.careerLevel).toBe("intern");

    const shown = text(await bot.handle(message({ id: "s4", text: "my profile" }), BOT));
    expect(shown).toContain("Pay expectation: 200k");
    expect(shown).toContain("update city Abuja");

    expect(text(await bot.handle(message({ id: "s5", text: "forget pay" }), BOT))).toContain("Removed");
    expect(store.getProfile(USER)?.payExpectation).toBe("");
    expect(store.profileMeta(USER).pay).toBeUndefined();

    const refused = text(await bot.handle(message({ id: "s6", text: "update password: hunter2" }), BOT));
    expect(refused).toMatch(/never save passwords/i);
    expect(JSON.stringify(store.facts(USER))).not.toContain("hunter2");
  });

  it("uses the model reader for statements the rules miss, and delete clears everything", async () => {
    const { bot, store } = setup({}, { readProfile: async () => [{ kind: "field", key: "roles", value: "product design" }] });
    await saveProfile(bot);
    const reply = text(await bot.handle(message({ id: "m1", text: "I am a final year student" }), BOT));
    expect(reply).toContain("Saved");
    expect(store.getProfile(USER)?.targetRoles).toBe("product design");
    store.saveFact(USER, { key: "heard_about", label: "How did you hear", value: "LinkedIn" }, "form", NOW);
    store.deleteStudent(USER);
    expect(store.facts(USER)).toEqual([]);
    expect(store.profileMeta(USER)).toEqual({});
  });

  it("does not save statements from group chats", async () => {
    const { bot, store } = setup();
    await saveProfile(bot);
    await bot.handle(message({ id: "g1", text: "I'm now in Abuja", chatJid: "120363999@g.us", isGroup: true }), BOT);
    expect(store.getProfile(USER)?.city ?? "").not.toBe("Abuja");
  });
});

describe("admin profile pages", () => {
  async function host(adminToken: string) {
    const store = Store.open(":memory:");
    applyProfileUpdates({
      store,
      userJid: USER,
      updates: [
        { kind: "field", key: "name", value: "Ada Lovelace" },
        { kind: "field", key: "phone", value: "+2348012345678" },
      ],
      source: "chat",
      now: NOW,
    });
    store.setProfileField(USER, (await import("./fields.js")).fieldSpec("cv"), "https://example.com/private-cv.pdf", "cv", NOW);
    const hosted = await startCvHost({ host: "127.0.0.1", port: 0, resolve: () => null, adminToken, admin: () => store });
    return { store, hosted, base: `http://127.0.0.1:${hosted.port}` };
  }
  const close = (server: { close(cb: (error?: Error) => void): void }) =>
    new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));

  it("hides without a token, rejects a wrong one, masks phones in the list, and edits", async () => {
    const hidden = await host("");
    try {
      expect((await fetch(`${hidden.base}/admin/profiles?token=x`)).status).toBe(404);
    } finally {
      await close(hidden.hosted.server);
    }
    const { store, hosted, base } = await host("s3cret-admin");
    try {
      expect((await fetch(`${base}/admin/profiles?token=wrong`)).status).toBe(401);
      const list = await fetch(`${base}/admin/profiles`, { headers: { Authorization: "Bearer s3cret-admin" } });
      expect(list.status).toBe(200);
      expect(list.headers.get("cache-control")).toContain("no-store");
      const html = await list.text();
      expect(html).toContain("Ada Lovelace");
      expect(html).not.toContain("2348012345678");
      expect(html).not.toContain("15550002222");
      const id = adminId(USER);
      const detail = await (await fetch(`${base}/admin/profiles/${id}.json?token=s3cret-admin`)).text();
      expect(detail).not.toContain("private-cv.pdf");
      const edit = await fetch(`${base}/admin/profiles/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: "s3cret-admin", action: "set", field: "city", value: "Ibadan" }).toString(),
      });
      expect(edit.status).toBe(200);
      expect(store.getProfile(USER)?.city).toBe("Ibadan");
      expect(store.profileMeta(USER).city?.source).toBe("admin");
      const noAuthPost = await fetch(`${base}/admin/profiles/${id}`, { method: "POST", body: "action=forget&field=city" });
      expect(noAuthPost.status).toBe(401);
      expect(store.getProfile(USER)?.city).toBe("Ibadan");
    } finally {
      await close(hosted.server);
    }
  });
});
