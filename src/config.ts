import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { extractInviteCode } from "./whatsapp/invites.js";
import { normalizePairingPhone } from "./whatsapp/pairing.js";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export const PROXY_COUNTRIES = ["US", "GB", "CA", "DE", "FR", "JP", "AU"] as const;
export type ProxyCountry = (typeof PROXY_COUNTRIES)[number];

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface AppConfig {
  tinyFishApiKey: string;
  /** Exa API key: search, page reads, and extraction. Empty keeps the old TinyFish reader. */
  exaApiKey: string;
  /**
   * TINYFISH_AGENT=on lets TinyFish spend credits on agent runs and fill browsers when Exa is on.
   * Off by default: Exa reads pages and Steel fills forms.
   */
  tinyFishAgent: boolean;
  /** treg team token: fallback for TinyFish Search/Fetch only. Empty turns it off. */
  tregToken: string;
  authDir: string;
  databasePath: string;
  authMode: "qr" | "pairing";
  pairingPhone: string;
  ownerPhone: string;
  prefix: string;
  logLevel: LogLevel;
  /** Parsed for older env files. The WhatsApp list sends every match and does not use this cap. */
  maxResults: number;
  commandsPerWindow: number;
  commandWindowMs: number;
  searchesPerWindow: number;
  searchWindowMs: number;
  appliesPerWindow: number;
  applyWindowMs: number;
  outboundMinGapMs: number;
  outboundMaxPerWindow: number;
  outboundWindowMs: number;
  confirmTtlMs: number;
  maxMessageAgeMs: number;
  duplicateWindowMs: number;
  /** How long a group question must still be waiting before the bot sends a queue acknowledgement. */
  groupAckAfterMs: number;
  /** auto tries buttons, lists, or a group poll, then numbered text. on keeps trying after a failure. off is text only. */
  interactiveMode: "auto" | "on" | "off";
  /** When false, menus are numbered text even if interactiveMode is auto or on. */
  interactiveMessages: boolean;
  /** Native WhatsApp polls beside numbered menus. Off is numbers only, including when a chat asked for polls. */
  polls: boolean;
  /** Blue ticks for messages the bot answers. Unaddressed group chatter stays unread. */
  readReceipts: boolean;
  /** Typing indicator while a handled message is in progress. */
  typingIndicator: boolean;
  pollMs: number;
  reconnectBaseMs: number;
  reconnectMaxMs: number;
  inviteDelayMs: number;
  inviteCodes: string[];
  inviteWarnings: string[];
  proxyCountry: ProxyCountry | null;
  refreshMs: number;
  sourcesFile: string;
  cvDir: string;
  cvHost: string;
  cvPort: number;
  cvPublicBase: string;
  /** True when PORT is set. The process must bind that port or exit, so a host can health-check it. */
  listenRequired: boolean;
  /** Secret for GET /pair. Empty hides the page. */
  pairToken: string;
  /** Secret for GET /dashboard. Empty hides the page. */
  dashboardToken: string;
  /** Secret for /admin/profiles. Falls back to PAIR_TOKEN when empty. */
  adminToken: string;
  maxCvBytes: number;
  decision: DecisionSettings;
  chat: ChatSettings;
  /** Empty leaves LlamaParse off. Local PDF, DOCX, and OCR readers still run. */
  llamaApiKey: string;
  /** Empty leaves Steel off, and a login wall gets the guided handoff. */
  steelApiKey: string;
  /** Google OAuth for the student's own Gmail. Empty offers copy and mailto. */
  googleOauthClientId: string;
  googleOauthClientSecret: string;
  /** Empty uses {CV_PUBLIC_BASE}/oauth/google/callback when that base is set. */
  googleOauthRedirect: string;
  /** Empty leaves voice notes off. */
  deepgramApiKey: string;
  /** Deepgram language: empty detects among en/fr/es/pt; "en" or "multi" pins it. */
  deepgramLanguage: string;
  applySessionMinutes: number;
  applyDailyPerUser: number;
  /** Confirmation screenshots. Defaults to DATA_DIR/proofs. */
  proofDir: string;
  applyConcurrency: number;
  /** Full WhatsApp jid, or empty. OWNER_PHONE still counts as the owner. */
  ownerJid: string;
  /** False requires !announce send. True sends a new changelog entry once WhatsApp is up. */
  announceOnDeploy: boolean;
  changelogPath: string;
  dataDir: string;
  /** Empty skips the official X API. Hiring posts still come from TinyFish Search. */
  xBearerToken: string;
  /** Context.dev people search, used only when a student asks who to reach out to. Blank turns it off. */
  contextDevApiKey: string;
  /** MORNING_PICKS=off stops the daily picks. On by default; still needs EXA_API_KEY. */
  morningPicks: boolean;
  /** Exa searches Morning picks may run per day across all students. Two per shared group. */
  morningPicksMaxQueries: number;
}

export interface ChatSettings {
  nvidiaApiKey: string;
  nvidiaModel: string;
  /** Primary chat model (LLM_MODEL), tried before the NVIDIA model. Blank turns it off. */
  llmModel: string;
  nimFallbackModels: string[];
  /** OpenAI-compatible base for LLM_MODEL (LLM_BASE_URL). Defaults to NVIDIA NIM. */
  llmBaseUrl: string;
  /** LLM_API_KEY; blank uses NVIDIA_API_KEY on NIM or OPENROUTER_API_KEY on OpenRouter. */
  llmApiKey: string;
  /** True only when NVIDIA_ENABLE_THINKING is explicitly on. */
  nvidiaEnableThinking: boolean;
  cerebrasApiKey: string;
  openRouterApiKey: string;
  model: string;
  fallbackModel: string;
  openRouterModel: string;
  personaPath: string;
}

export interface DecisionSettings {
  provider: "off" | "jev" | "openrouter" | "foundry";
  jevApiKey: string;
  jevModel: string;
  jevBaseUrl: string;
  openRouterApiKey: string;
  foundryEndpoint: string;
  foundryApiKey: string;
  foundryDeployment: string;
  model: string;
  recommendAt: number;
  askAt: number;
  candidates: number;
  cacheMs: number;
}

export function loadEnvFile(filePath: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!existsSync(filePath)) return;
  const text = readFileSync(filePath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (env[key] === undefined) env[key] = value;
  }
}

export function readConfig(env: NodeJS.ProcessEnv): AppConfig {
  const authMode = envValue(env, "AUTH_MODE") || "qr";
  if (authMode !== "qr" && authMode !== "pairing") {
    throw new ConfigError("AUTH_MODE must be qr or pairing");
  }
  const pairingPhone = normalizePairingPhone(envValue(env, "PAIRING_PHONE") || envValue(env, "WHATSAPP_PHONE"));
  const prefix = envValue(env, "COMMAND_PREFIX") || "!";
  if (prefix.length < 1 || prefix.length > 3 || /\s/.test(prefix)) {
    throw new ConfigError("COMMAND_PREFIX must be 1–3 characters with no spaces");
  }
  const logLevel = envValue(env, "LOG_LEVEL") || "info";
  if (!isLogLevel(logLevel)) {
    throw new ConfigError("LOG_LEVEL must be debug, info, warn, or error");
  }
  const proxyRaw = envValue(env, "PROXY_COUNTRY").toUpperCase();
  let proxyCountry: ProxyCountry | null = null;
  if (proxyRaw) {
    if (!isProxyCountry(proxyRaw)) {
      throw new ConfigError(`PROXY_COUNTRY must be one of ${PROXY_COUNTRIES.join(", ")}`);
    }
    proxyCountry = proxyRaw;
  }
  const invites = parseInviteEnv(envValue(env, "GROUP_INVITES"));
  const dataDir = dataDirEnv(env);
  const renderPort = envValue(env, "PORT");
  return {
    tinyFishApiKey: envValue(env, "TINYFISH_API_KEY"),
    exaApiKey: envValue(env, "EXA_API_KEY"),
    tinyFishAgent: envValue(env, "TINYFISH_AGENT").toLowerCase() === "on",
    tregToken: envValue(env, "TREG_TOKEN"),
    authDir: storedPath(env, "AUTH_DIR", dataDir, "auth", "./data/auth"),
    databasePath: storedPath(env, "DATABASE_PATH", dataDir, "kngfshr.sqlite", "./data/kngfshr.sqlite"),
    authMode,
    pairingPhone,
    ownerPhone: digits(envValue(env, "OWNER_PHONE")),
    prefix,
    logLevel,
    maxResults: intEnv(env, "MAX_SEARCH_RESULTS", 5, 1, 10),
    commandsPerWindow: intEnv(env, "COMMANDS_PER_WINDOW", 6, 1, 100),
    commandWindowMs: intEnv(env, "COMMAND_WINDOW_MS", 60_000, 1000, 3_600_000),
    searchesPerWindow: intEnv(env, "SEARCHES_PER_WINDOW", 8, 1, 50),
    searchWindowMs: intEnv(env, "SEARCH_WINDOW_MS", 600_000, 1000, 86_400_000),
    appliesPerWindow: intEnv(env, "APPLIES_PER_WINDOW", 3, 1, 50),
    applyWindowMs: intEnv(env, "APPLY_WINDOW_MS", 3_600_000, 1000, 86_400_000),
    outboundMinGapMs: intEnv(env, "OUTBOUND_MIN_GAP_MS", 1500, 0, 60_000),
    outboundMaxPerWindow: intEnv(env, "OUTBOUND_MAX_PER_WINDOW", 20, 1, 200),
    outboundWindowMs: intEnv(env, "OUTBOUND_WINDOW_MS", 60_000, 1000, 3_600_000),
    confirmTtlMs: intEnv(env, "CONFIRM_TTL_MS", 600_000, 10_000, 3_600_000),
    maxMessageAgeMs: intEnv(env, "MAX_MESSAGE_AGE_MS", 120_000, 1000, 86_400_000),
    duplicateWindowMs: intEnv(env, "DUPLICATE_WINDOW_MS", 8000, 0, 60_000),
    groupAckAfterMs: intEnv(env, "GROUP_ACK_AFTER_MS", 4_000, 0, 60_000),
    interactiveMode: interactiveModeEnv(envValue(env, "INTERACTIVE_MODE")),
    interactiveMessages: boolEnv(env, "INTERACTIVE_MESSAGES", false),
    polls: pollsEnv(env),
    readReceipts: boolEnv(env, "READ_RECEIPTS", true),
    typingIndicator: boolEnv(env, "TYPING_INDICATOR", true),
    pollMs: intEnv(env, "POLL_MS", 15_000, 0, 600_000),
    reconnectBaseMs: intEnv(env, "RECONNECT_BASE_MS", 2000, 200, 60_000),
    reconnectMaxMs: intEnv(env, "RECONNECT_MAX_MS", 60_000, 1000, 600_000),
    inviteDelayMs: intEnv(env, "INVITE_DELAY_MS", 3000, 0, 60_000),
    inviteCodes: invites.codes,
    inviteWarnings: invites.warnings,
    proxyCountry,
    refreshMs: intEnv(env, "REFRESH_MS", 21_600_000, 0, 604_800_000),
    sourcesFile: envValue(env, "SOURCES_FILE") || "./sources.json",
    cvDir: storedPath(env, "CV_DIR", dataDir, "cvs", "./data/cvs"),
    cvHost: hostEnv(envValue(env, "CV_HOST") || (renderPort ? "0.0.0.0" : "127.0.0.1")),
    cvPort: renderPort ? intEnv(env, "PORT", 10000, 1, 65535) : intEnv(env, "CV_PORT", 43117, 0, 65535),
    cvPublicBase: publicBaseEnv(envValue(env, "CV_PUBLIC_BASE") || envValue(env, "RENDER_EXTERNAL_URL")),
    listenRequired: Boolean(renderPort),
    pairToken: envValue(env, "PAIR_TOKEN"),
    dashboardToken: envValue(env, "DASHBOARD_TOKEN"),
    adminToken: envValue(env, "ADMIN_TOKEN") || envValue(env, "PAIR_TOKEN"),
    maxCvBytes: intEnv(env, "MAX_CV_BYTES", 8_000_000, 100_000, 20_000_000),
    decision: decisionSettings(env),
    chat: chatSettings(env),
    llamaApiKey: envValue(env, "LLAMA_CLOUD_API_KEY"),
    steelApiKey: envValue(env, "STEEL_API_KEY"),
    googleOauthClientId: envValue(env, "GOOGLE_OAUTH_CLIENT_ID"),
    googleOauthClientSecret: envValue(env, "GOOGLE_OAUTH_CLIENT_SECRET"),
    googleOauthRedirect: envValue(env, "GOOGLE_OAUTH_REDIRECT"),
    deepgramApiKey: envValue(env, "DEEPGRAM_API_KEY") || envValue(env, "DEEPGRAM_KEY") || envValue(env, "DEEPGRAM_TOKEN"),
    deepgramLanguage: envValue(env, "DEEPGRAM_LANGUAGE"),
    applySessionMinutes: intEnv(env, "APPLY_SESSION_MINUTES", 10, 1, 60),
    applyDailyPerUser: intEnv(env, "APPLY_DAILY_PER_USER", 2, 1, 50),
    proofDir: storedPath(env, "PROOF_DIR", dataDir, "proofs", "./data/proofs"),
    applyConcurrency: intEnv(env, "APPLY_CONCURRENCY", 2, 1, 8),
    ownerJid: envValue(env, "OWNER_JID"),
    announceOnDeploy: boolEnv(env, "ANNOUNCE_ON_DEPLOY", false),
    changelogPath: envValue(env, "CHANGELOG_PATH") || "./CHANGELOG.md",
    dataDir: dataDirEnv(env),
    xBearerToken: envValue(env, "X_BEARER_TOKEN"),
    contextDevApiKey: envValue(env, "CONTEXT_DEV_API_KEY"),
    morningPicks: boolEnv(env, "MORNING_PICKS", true),
    morningPicksMaxQueries: intEnv(env, "MORNING_PICKS_MAX_QUERIES", 10, 0, 60),
  };
}

/** Callback URL. An explicit redirect wins. Otherwise the public CV host, when one is set. */
export function googleRedirectUri(config: AppConfig): string {
  if (config.googleOauthRedirect) return config.googleOauthRedirect;
  const base = config.cvPublicBase.replace(/\/$/, "");
  return base ? `${base}/oauth/google/callback` : "";
}

/** Startup line. The token itself is never included. */
export function xSourceLine(enabled: boolean): string {
  return enabled
    ? "X API is on. Hiring posts also use web search (Exa, includeDomains x.com/twitter.com), and those queries share the search limit."
    : "X hiring posts use web search (Exa, includeDomains x.com/twitter.com). X_BEARER_TOKEN is empty.";
}

/**
 * Pairing without a usable phone is optional. The HTTP process still starts;
 * WhatsApp login stays off until PAIRING_PHONE is a country code plus the number.
 */
export function whatsAppLoginIssue(config: AppConfig): string | null {
  if (config.authMode !== "pairing") return null;
  const phone = config.pairingPhone;
  if (phone.length >= 8 && phone.length <= 15 && !phone.startsWith("0")) return null;
  return "PAIRING_PHONE must be 8–15 digits with country code, and no leading 0, when AUTH_MODE=pairing. WhatsApp login is off.";
}

/** Numbered text unless INTERACTIVE_MESSAGES is on. The mode flag only applies then. */
export function interactiveSendMode(config: AppConfig): "auto" | "on" | "off" {
  return config.interactiveMessages ? config.interactiveMode : "off";
}

export function chatStartupLine(config: AppConfig): string {
  const key = config.chat.nvidiaApiKey ? "NVIDIA API key is set" : "NVIDIA API key is missing";
  const steps: string[] = [];
  if (config.chat.llmModel && (config.chat.llmApiKey || config.chat.nvidiaApiKey || config.chat.openRouterApiKey)) {
    steps.push(`POST ${config.chat.llmBaseUrl}/chat/completions model ${config.chat.llmModel}`);
  }
  if (config.chat.nvidiaApiKey) {
    steps.push(`POST https://integrate.api.nvidia.com/v1/chat/completions model ${config.chat.nvidiaModel}`);
  }
  if (config.chat.openRouterApiKey) steps.push(`OpenRouter ${config.chat.openRouterModel}`);
  if (config.chat.cerebrasApiKey) {
    steps.push(`POST https://api.cerebras.ai/v1/chat/completions model ${config.chat.model}, then ${config.chat.fallbackModel}`);
  }
  if (steps.length === 0) {
    return `${key}. Chat is off. Exact commands still work, and a clear request can run without a chat model.`;
  }
  return `${key}. Chat is on. ${steps.join(", then ")}.`;
}

export function configForTests(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    ...readConfig({}),
    tinyFishApiKey: "test-key",
    exaApiKey: "",
    tinyFishAgent: false,
    tregToken: "",
    commandsPerWindow: 30,
    searchesPerWindow: 10,
    appliesPerWindow: 10,
    duplicateWindowMs: 0,
    ...overrides,
  };
}

function parseInviteEnv(raw: string): { codes: string[]; warnings: string[] } {
  if (!raw.trim()) return { codes: [], warnings: [] };
  const codes: string[] = [];
  const warnings: string[] = [];
  for (const part of raw.split(/[,\s]+/)) {
    if (!part) continue;
    const code = extractInviteCode(part);
    if (!code) {
      warnings.push(part);
      continue;
    }
    codes.push(code);
  }
  return { codes, warnings };
}

function pollsEnv(env: NodeJS.ProcessEnv): boolean {
  const raw = envValue(env, "POLLS").toLowerCase();
  if (!raw || raw === "1" || raw === "true" || raw === "yes" || raw === "on") return true;
  if (raw === "0" || raw === "false" || raw === "no" || raw === "off") return false;
  throw new ConfigError("POLLS must be on or off");
}

function boolEnv(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const raw = envValue(env, key).toLowerCase();
  if (!raw) return fallback;
  if (raw === "1" || raw === "true" || raw === "yes" || raw === "on") return true;
  if (raw === "0" || raw === "false" || raw === "no" || raw === "off") return false;
  throw new ConfigError(`${key} must be true or false`);
}

function interactiveModeEnv(value: string): "auto" | "on" | "off" {
  const raw = value.toLowerCase();
  if (!raw || raw === "auto") return "auto";
  if (raw === "on" || raw === "off") return raw;
  throw new ConfigError("INTERACTIVE_MODE must be auto, on, or off");
}

function dataDirEnv(env: NodeJS.ProcessEnv): string {
  const value = envValue(env, "DATA_DIR");
  if (!value) return "";
  if (value.includes("\0")) throw new ConfigError("DATA_DIR is not a usable path");
  return value;
}

function storedPath(env: NodeJS.ProcessEnv, key: string, dataDir: string, name: string, fallback: string): string {
  const explicit = envValue(env, key);
  if (explicit) return explicit;
  if (dataDir) return join(dataDir, name);
  return fallback;
}

function envValue(env: NodeJS.ProcessEnv, key: string): string {
  return (env[key] ?? "").trim();
}

function digits(value: string): string {
  return value.replace(/\D/g, "");
}

function intEnv(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = envValue(env, key);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${key} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function isLogLevel(value: string): value is LogLevel {
  return value === "debug" || value === "info" || value === "warn" || value === "error";
}

function hostEnv(value: string): string {
  if (!/^[A-Za-z0-9.:-]{1,80}$/.test(value)) throw new ConfigError("CV_HOST must be a hostname or IP address");
  return value;
}

function publicBaseEnv(value: string): string {
  if (!value) return "";
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError("CV_PUBLIC_BASE must be an http(s) origin");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError("CV_PUBLIC_BASE must be an http(s) origin");
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    throw new ConfigError("CV_PUBLIC_BASE must be an origin, without a path");
  }
  return url.origin;
}

function llmBaseUrl(env: NodeJS.ProcessEnv): string {
  const raw = envValue(env, "LLM_BASE_URL").replace(/\/+$/, "");
  if (!raw) return "https://integrate.api.nvidia.com/v1";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("LLM_BASE_URL must be an https URL");
  }
  if (url.protocol !== "https:") throw new ConfigError("LLM_BASE_URL must be an https URL");
  return raw;
}

function chatSettings(env: NodeJS.ProcessEnv): ChatSettings {
  const personaPath = envValue(env, "CHAT_PERSONA") || "./persona.md";
  if (personaPath.length > 200 || personaPath.includes("\0")) {
    throw new ConfigError("CHAT_PERSONA is not a usable path");
  }
  return {
    nvidiaApiKey: envValue(env, "NVIDIA_API_KEY"),
    nvidiaModel: tokenEnv(env, "NVIDIA_MODEL", "nvidia/nemotron-3.5-super-vl-120b-a12b"),
    llmModel: env.LLM_MODEL !== undefined && env.LLM_MODEL.trim() === "off" ? "" : tokenEnv(env, "LLM_MODEL", "nvidia/nemotron-3.5-bolt-e4b"),
    nimFallbackModels: (env.LLM_FALLBACK_MODEL?.trim() || "nvidia/nemotron-3-ultra-550b-a55b").split(",").map((m) => m.trim()).filter((m) => m && m !== "off"),
    llmBaseUrl: llmBaseUrl(env),
    llmApiKey: envValue(env, "LLM_API_KEY"),
    nvidiaEnableThinking: thinkingEnabled(env, "NVIDIA_ENABLE_THINKING"),
    cerebrasApiKey: envValue(env, "CEREBRAS_API_KEY"),
    openRouterApiKey: envValue(env, "OPENROUTER_API_KEY"),
    model: primaryChatModel(env),
    fallbackModel: tokenEnv(env, "CHAT_FALLBACK_MODEL", "gpt-oss-120b"),
    openRouterModel: tokenEnv(env, "OPENROUTER_CHAT_MODEL", "openai/gpt-4o-mini"),
    personaPath,
  };
}

/** Blank and every other value keep thinking off. Only an explicit on turns it on. */
function thinkingEnabled(env: NodeJS.ProcessEnv, key: string): boolean {
  const raw = envValue(env, key).toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function decisionSettings(env: NodeJS.ProcessEnv): DecisionSettings {
  const provider = decisionProvider(env);
  const recommendAt = floatEnv(env, "DECISION_RECOMMEND_AT", 0.8, 0.5, 0.99);
  const askAt = floatEnv(env, "DECISION_ASK_AT", 0.55, 0.05, 0.9);
  if (askAt >= recommendAt) throw new ConfigError("DECISION_ASK_AT must be lower than DECISION_RECOMMEND_AT");
  const foundryEndpoint = provider === "foundry" ? foundryEndpointEnv(envValue(env, "FOUNDRY_ENDPOINT")) : stripSlash(envValue(env, "FOUNDRY_ENDPOINT"));
  return {
    provider,
    jevApiKey: envValue(env, "JEV_API_KEY"),
    jevModel: tokenEnv(env, "JEV_MODEL", "jev-latest"),
    jevBaseUrl: httpBaseEnv(env, "JEV_BASE_URL", "https://api.typesafe.ai"),
    openRouterApiKey: envValue(env, "OPENROUTER_API_KEY"),
    foundryEndpoint,
    foundryApiKey: envValue(env, "FOUNDRY_API_KEY"),
    foundryDeployment: tokenEnv(env, "FOUNDRY_DEPLOYMENT", "Microsoft-Decision-1"),
    model: tokenEnv(env, "DECISION_MODEL", "microsoft/microsoft-decision-1"),
    recommendAt,
    askAt,
    candidates: intEnv(env, "DECISION_CANDIDATES", 8, 1, 20),
    cacheMs: intEnv(env, "DECISION_CACHE_MS", 7 * 24 * 60 * 60 * 1000, 0, 30 * 24 * 60 * 60 * 1000),
  };
}

function decisionProvider(env: NodeJS.ProcessEnv): DecisionSettings["provider"] {
  const raw = envValue(env, "DECISION_PROVIDER").toLowerCase();
  const jev = envValue(env, "JEV_API_KEY");
  const openRouter = envValue(env, "OPENROUTER_API_KEY");
  const endpoint = envValue(env, "FOUNDRY_ENDPOINT");
  const foundryKey = envValue(env, "FOUNDRY_API_KEY");
  if (!raw) {
    if (jev) return "jev";
    if (openRouter) return "openrouter";
    if (endpoint && foundryKey) return "foundry";
    return "off";
  }
  switch (raw) {
    case "off":
      return "off";
    case "jev":
      if (!jev) throw new ConfigError("JEV_API_KEY is required when DECISION_PROVIDER=jev");
      return "jev";
    case "openrouter":
      if (!openRouter) throw new ConfigError("OPENROUTER_API_KEY is required when DECISION_PROVIDER=openrouter");
      return "openrouter";
    case "foundry":
      if (!endpoint || !foundryKey) {
        throw new ConfigError("FOUNDRY_ENDPOINT and FOUNDRY_API_KEY are required when DECISION_PROVIDER=foundry");
      }
      return "foundry";
    default:
      throw new ConfigError("DECISION_PROVIDER must be jev, openrouter, foundry, or off");
  }
}

function httpBaseEnv(env: NodeJS.ProcessEnv, key: string, fallback: string): string {
  const value = stripSlash(envValue(env, key) || fallback);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${key} must be an http(s) URL`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError(`${key} must be an http(s) URL`);
  }
  return stripSlash(url.toString());
}

function foundryEndpointEnv(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError("FOUNDRY_ENDPOINT must be an http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError("FOUNDRY_ENDPOINT must be an http(s) URL");
  }
  return stripSlash(url.toString());
}

function stripSlash(value: string): string {
  return value.replace(/\/$/, "");
}

/** CEREBRAS_MODEL wins when it is set. Otherwise CHAT_MODEL. Both stay on Cerebras. */
function primaryChatModel(env: NodeJS.ProcessEnv): string {
  if (envValue(env, "CEREBRAS_MODEL")) return tokenEnv(env, "CEREBRAS_MODEL", "qwen-3.8-27b");
  return tokenEnv(env, "CHAT_MODEL", "qwen-3.8-27b");
}

function tokenEnv(env: NodeJS.ProcessEnv, key: string, fallback: string): string {
  const value = envValue(env, key) || fallback;
  if (!/^[A-Za-z0-9._:/-]{1,80}$/.test(value)) throw new ConfigError(`${key} has unsupported characters`);
  return value;
}

function floatEnv(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = envValue(env, key);
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new ConfigError(`${key} must be a number from ${min} to ${max}`);
  }
  return value;
}

function isProxyCountry(value: string): value is ProxyCountry {
  return (PROXY_COUNTRIES as readonly string[]).includes(value);
}
