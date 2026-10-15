import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { chatStartupLine, ConfigError, interactiveSendMode, loadEnvFile, readConfig, whatsAppLoginIssue } from "./config.js";

describe("readConfig", () => {
  it("requires a pairing phone and parses invite links", () => {
    expect(whatsAppLoginIssue(readConfig({ AUTH_MODE: "pairing" }))).toMatch(/PAIRING_PHONE/);
    expect(readConfig({ AUTH_MODE: "pairing" }).pairingPhone).toBe("");
    expect(whatsAppLoginIssue(readConfig({ AUTH_MODE: "pairing", PAIRING_PHONE: "2348023008587" }))).toBeNull();
    expect(readConfig({ AUTH_MODE: "pairing", WHATSAPP_PHONE: "2348023008587" }).pairingPhone).toBe("2348023008587");
    expect(whatsAppLoginIssue(readConfig({ AUTH_MODE: "pairing", WHATSAPP_PHONE: "2348023008587" }))).toBeNull();
    expect(readConfig({ AUTH_MODE: "pairing", PAIRING_PHONE: "2348023008587", WHATSAPP_PHONE: "15550001111" }).pairingPhone).toBe(
      "2348023008587",
    );
    const config = readConfig({
      GROUP_INVITES: "https://chat.whatsapp.com/AbCdEfGh12, not-a-link",
      PROXY_COUNTRY: "gb",
    });
    expect(config.inviteCodes).toEqual(["AbCdEfGh12"]);
    expect(config.inviteWarnings).toEqual(["not-a-link"]);
    expect(config.proxyCountry).toBe("GB");
    expect(readConfig({}).cvPublicBase).toBe("");
    expect(readConfig({}).interactiveMode).toBe("auto");
    expect(readConfig({}).interactiveMessages).toBe(false);
    expect(interactiveSendMode(readConfig({}))).toBe("off");
    expect(interactiveSendMode(readConfig({ INTERACTIVE_MESSAGES: "true" }))).toBe("auto");
    expect(interactiveSendMode(readConfig({ INTERACTIVE_MESSAGES: "true", INTERACTIVE_MODE: "on" }))).toBe("on");
    expect(readConfig({ INTERACTIVE_MODE: "off" }).interactiveMode).toBe("off");
    expect(() => readConfig({ INTERACTIVE_MESSAGES: "sometimes" })).toThrow(ConfigError);
    expect(() => readConfig({ INTERACTIVE_MODE: "sometimes" })).toThrow(ConfigError);
    expect(readConfig({}).readReceipts).toBe(true);
    expect(readConfig({}).typingIndicator).toBe(true);
    expect(readConfig({ READ_RECEIPTS: "off", TYPING_INDICATOR: "false" })).toMatchObject({
      readReceipts: false,
      typingIndicator: false,
    });
    expect(() => readConfig({ READ_RECEIPTS: "maybe" })).toThrow(ConfigError);
    expect(readConfig({ CV_PUBLIC_BASE: "https://cv.example.com/" }).cvPublicBase).toBe("https://cv.example.com");
    expect(() => readConfig({ CV_PUBLIC_BASE: "https://cv.example.com/files" })).toThrow(ConfigError);
    expect(readConfig({}).decision.provider).toBe("off");
    expect(readConfig({ OPENROUTER_API_KEY: "sk-or", FOUNDRY_API_KEY: "foundry", FOUNDRY_ENDPOINT: "https://example.cognitiveservices.azure.com" }).decision.provider).toBe("openrouter");
    expect(readConfig({ FOUNDRY_API_KEY: "foundry", FOUNDRY_ENDPOINT: "https://example.cognitiveservices.azure.com/" }).decision).toMatchObject({
      provider: "foundry",
      foundryEndpoint: "https://example.cognitiveservices.azure.com",
      foundryDeployment: "Microsoft-Decision-1",
      model: "microsoft/microsoft-decision-1",
    });
    expect(() => readConfig({ DECISION_PROVIDER: "foundry" })).toThrow(ConfigError);
    expect(() => readConfig({ DECISION_ASK_AT: "0.9", DECISION_RECOMMEND_AT: "0.8" })).toThrow(ConfigError);
    expect(readConfig({ JEV_API_KEY: "apikey_test" }).decision).toMatchObject({
      provider: "jev",
      jevModel: "jev-latest",
      jevBaseUrl: "https://api.typesafe.ai",
    });
    expect(
      readConfig({
        JEV_API_KEY: "apikey_test",
        OPENROUTER_API_KEY: "sk-or",
        FOUNDRY_API_KEY: "foundry",
        FOUNDRY_ENDPOINT: "https://example.cognitiveservices.azure.com",
      }).decision.provider,
    ).toBe("jev");
    expect(
      readConfig({ JEV_API_KEY: "apikey_test", OPENROUTER_API_KEY: "sk-or", DECISION_PROVIDER: "openrouter" }).decision.provider,
    ).toBe("openrouter");
    expect(() => readConfig({ DECISION_PROVIDER: "jev" })).toThrow(ConfigError);
    expect(readConfig({ JEV_API_KEY: "apikey_test", JEV_MODEL: "jev-1.13.0" }).decision.jevModel).toBe("jev-1.13.0");
    expect(readConfig({ JEV_BASE_URL: "https://example.test/v1/systemone/" }).decision.jevBaseUrl).toBe(
      "https://example.test/v1/systemone",
    );
    expect(() => readConfig({ JEV_BASE_URL: "not-a-url" })).toThrow(ConfigError);
    expect(readConfig({}).chat).toMatchObject({
      model: "gpt-oss-120b",
      fallbackModel: "qwen-3.8-27b",
      openRouterModel: "openai/gpt-4o-mini",
      cerebrasApiKey: "",
      personaPath: "./persona.md",
    });
    const withKey = chatStartupLine(readConfig({ CEREBRAS_API_KEY: "csk-secret-value" }));
    expect(withKey).toContain("Cerebras API key is set");
    expect(withKey).toContain("https://api.cerebras.ai/v1/chat/completions");
    expect(withKey).toContain("gpt-oss-120b");
    expect(withKey).not.toContain("csk-secret-value");
    expect(chatStartupLine(readConfig({}))).toContain("Cerebras API key is missing");
    expect(readConfig({ AUTH_MODE: "pairing", PAIRING_PHONE: "+234 0802 300 8587" }).pairingPhone).toBe("2348023008587");
    expect(readConfig({ DATA_DIR: "/var/data" })).toMatchObject({
      authDir: "/var/data/auth",
      databasePath: "/var/data/kngfshr.sqlite",
      cvDir: "/var/data/cvs",
    });
    expect(readConfig({ DATA_DIR: "/var/data", AUTH_DIR: "/tmp/auth" }).authDir).toBe("/tmp/auth");
    expect(readConfig({ PORT: "10000" })).toMatchObject({ cvHost: "0.0.0.0", cvPort: 10000, listenRequired: true });
    expect(readConfig({ PORT: "10000", CV_PORT: "43117", CV_HOST: "127.0.0.1" })).toMatchObject({
      cvHost: "127.0.0.1",
      cvPort: 10000,
    });
    expect(readConfig({ RENDER_EXTERNAL_URL: "https://kngfshr.onrender.com/" }).cvPublicBase).toBe(
      "https://kngfshr.onrender.com",
    );
    expect(
      readConfig({ RENDER_EXTERNAL_URL: "https://kngfshr.onrender.com", CV_PUBLIC_BASE: "https://cv.example.com" }).cvPublicBase,
    ).toBe("https://cv.example.com");
    expect(readConfig({ PAIR_TOKEN: "pair-secret" }).pairToken).toBe("pair-secret");
    expect(readConfig({ DASHBOARD_TOKEN: "dash-secret" }).dashboardToken).toBe("dash-secret");
    expect(readConfig({}).dashboardToken).toBe("");
    expect(readConfig({})).toMatchObject({
      llamaApiKey: "",
      steelApiKey: "",
      deepgramApiKey: "",
      applySessionMinutes: 10,
      applyDailyPerUser: 2,
      applyConcurrency: 2,
      announceOnDeploy: false,
      ownerJid: "",
    });
    expect(readConfig({ APPLY_SESSION_MINUTES: "15" }).applySessionMinutes).toBe(15);
    expect(readConfig({ ANNOUNCE_ON_DEPLOY: "true" }).announceOnDeploy).toBe(true);
    expect(() => readConfig({ APPLY_CONCURRENCY: "nope" })).toThrow(ConfigError);
    expect(() => readConfig({ APPLY_DAILY_PER_USER: "0" })).toThrow(ConfigError);
    expect(() => readConfig({ DATA_DIR: "bad\0path" })).toThrow(ConfigError);
    expect(whatsAppLoginIssue(readConfig({ AUTH_MODE: "pairing", PAIRING_PHONE: "08023008587" }))).toMatch(/leading 0/);
  });

  it("loads a dotenv file without overriding existing values", () => {
    const dir = mkdtempSync(join(tmpdir(), "kngfshr-"));
    const file = join(dir, ".env");
    writeFileSync(file, "TINYFISH_API_KEY=from-file\nLOG_LEVEL=warn\n");
    const env: NodeJS.ProcessEnv = { TINYFISH_API_KEY: "already" };
    loadEnvFile(file, env);
    expect(env.TINYFISH_API_KEY).toBe("already");
    expect(env.LOG_LEVEL).toBe("warn");
  });
});
