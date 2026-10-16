import { assertNever } from "../assert-never.js";
import type { FillFirst } from "../store.js";
import type { BrowserApplyClient } from "./apply-browsers.js";
import type { ProxyCountry } from "../config.js";
import { cvDelivery, type CvVault } from "../cv/files.js";
import type { Store } from "../store.js";
import { quotaZoneFor, zonePlace } from "../time/zone.js";
import type { Profile } from "../types.js";
import type { TinyFish } from "../tinyfish/client.js";
import { TinyFishError } from "../tinyfish/client.js";
import { applicationGoal, skipsSignIn } from "./apply.js";
import {
  busyApplyMessage,
  chooseProvider,
  fallbackProvider,
  etaMinutes,
  queueNotice,
  quotaMessage,
  startOfUtcDay,
  startOfZonedDay,
  fillingText,
  submittingText,
  type ApplyProviderName,
} from "./apply-queue.js";
import { browserFallbackMessage, browserRunId, isBrowserRun, storedBrowserRun } from "./browser-apply.js";

export interface ApplySessionSettings {
  sessionMinutes: number;
  dailyPerUser: number;
  concurrency: number;
  proxyCountry: ProxyCountry | null;
  publicBase: string;
  ownerJid: string;
  ownerPhone: string;
}

export type ApplyStart =
  | { kind: "started"; applicationId: string; userJid: string; title: string; text: string; provider: ApplyProviderName; held: boolean }
  | { kind: "queued"; text: string; position: number }
  | { kind: "busy"; text: string }
  | { kind: "quota"; text: string }
  | { kind: "failed"; text: string };

export async function beginQueuedApplication(input: {
  store: Store;
  now: number;
  settings: ApplySessionSettings;
  application: { id: string; userJid: string; title: string; url: string };
  profile: Profile;
  extras?: Readonly<Record<string, string>>;
  uploadField?: boolean;
  /** Fill without submitting and wait for the student's ok on a screenshot. */
  fillFirst?: FillFirst;
  vault?: CvVault | null;
  tinyfish: TinyFish | null;
  browser: BrowserApplyClient | null;
}): Promise<ApplyStart> {
  const active = input.store.activeApply(input.application.userJid, input.now);
  if (active && active.applicationId !== input.application.id) {
    input.store.markApplication(input.application.id, "cancelled", "One application at a time.", input.now);
    const current = input.store.getApplication(active.applicationId);
    return { kind: "busy", text: busyApplyMessage(current?.title || "another role") };
  }
  const zone = quotaZoneFor({
    userJid: input.application.userJid,
    country: input.profile.basedCountry,
    phone: input.profile.phone,
    ownerJid: input.settings.ownerJid,
    ownerPhone: input.settings.ownerPhone,
  });
  const used = input.store.applyUsesSince(input.application.userJid, startOfZonedDay(input.now, zone));
  if (used >= input.settings.dailyPerUser && !input.store.applyUseExists(input.application.id)) {
    input.store.markApplication(input.application.id, "cancelled", "Daily application limit.", input.now);
    return { kind: "quota", text: quotaMessage(input.settings.dailyPerUser, zonePlace(zone)) };
  }
  input.store.enqueueApply(
    input.application.id,
    input.application.userJid,
    input.now,
    input.extras ?? {},
    Boolean(input.uploadField),
    input.fillFirst ?? "off",
  );
  input.store.markApplication(input.application.id, "running", "Queued.", input.now);
  const started = await pumpApplyQueue(input);
  const mine = started.find((item) => item.applicationId === input.application.id);
  if (mine) return mine;
  const position = input.store.applyQueuePosition(input.application.id);
  return {
    kind: "queued",
    position,
    text: queueNotice(input.application.title, position, etaMinutes(position, input.settings.concurrency, input.settings.sessionMinutes)),
  };
}

/** Start as many waiting applications as the concurrency cap allows. Oldest first. */
export async function pumpApplyQueue(input: {
  store: Store;
  now: number;
  settings: ApplySessionSettings;
  vault?: CvVault | null;
  tinyfish: TinyFish | null;
  browser: BrowserApplyClient | null;
}): Promise<Array<Extract<ApplyStart, { kind: "started" }>>> {
  const started: Array<Extract<ApplyStart, { kind: "started" }>> = [];
  const available = availableProviders(input.tinyfish, input.browser);
  while (input.store.runningApplyCount() < input.settings.concurrency) {
    const next = input.store.nextWaitingApply();
    if (!next) break;
    const application = input.store.getApplication(next.applicationId);
    const profile = application ? input.store.getProfile(application.userJid) : null;
    if (!application || !profile) {
      input.store.finishApply(next.applicationId);
      if (application) input.store.markApplication(application.id, "failed", "Profile was missing.", input.now);
      continue;
    }
    const ticket = input.store.applyTicket(application.id);
    const delivery = cvDelivery(profile, input.settings.publicBase);
    const localCv = delivery?.mode === "local" && Boolean(profile.cvToken && input.vault?.bytesFor(profile.cvToken));
    const run = await startFill({
      // A fill-first run must never reach a filler that submits on its own.
      providers:
        ticket && ticket.fillFirst !== "off"
          ? holdingProviders(available, input.browser)
          : orderedProviders(input.store, input.now, available, input.browser, {
              url: application.url,
              localCv,
            }),
      application,
      profile,
      extras: ticket?.extras ?? {},
      uploadField: ticket?.uploadField ?? false,
      publicBase: input.settings.publicBase,
      proxyCountry: input.settings.proxyCountry,
      vault: input.vault ?? null,
      tinyfish: input.tinyfish,
      browser: input.browser,
      store: input.store,
      now: input.now,
    });
    if (!run) {
      input.store.finishApply(application.id);
      input.store.forgetApplyUse(application.id);
      input.store.markApplication(application.id, "failed", "No filler could start that application.", input.now);
      started.push({
        kind: "started",
        applicationId: application.id,
        userJid: application.userJid,
        title: application.title,
        provider: available[0] ?? "tinyfish",
        held: false,
        text: `I couldn't start the application for ${application.title}. Apply again when you're ready.`,
      });
      continue;
    }
    input.store.markApplyStarted(application.id, run.provider, input.now, run.fallbackUsed);
    input.store.markApplication(application.id, "running", "Submitting.", input.now, run.runId);
    input.store.clearIntake(application.userJid);
    started.push({
      kind: "started",
      applicationId: application.id,
      userJid: application.userJid,
      title: application.title,
      provider: run.provider,
      held: run.held,
      text: run.held ? fillingText(application.title) : run.fallbackUsed ? browserFallbackMessage(application.title) : submittingText(application.title),
    });
  }
  return started;
}

export async function switchApplyProvider(input: {
  store: Store;
  now: number;
  settings: ApplySessionSettings;
  application: { id: string; userJid: string; title: string; url: string };
  vault?: CvVault | null;
  tinyfish: TinyFish | null;
  browser: BrowserApplyClient | null;
}): Promise<{ runId: string; provider: ApplyProviderName } | null> {
  const ticket = input.store.applyTicket(input.application.id);
  if (!ticket || ticket.fallbackUsed) return null;
  // The TinyFish agent submits by itself, so it is never the backup for a fill-first run.
  if (ticket.fillFirst !== "off") return null;
  const current: ApplyProviderName = ticket.provider === "browser" || isBrowserRun(input.store.getApplication(input.application.id)?.runId) ? "browser" : "tinyfish";
  const next = fallbackProvider(current, availableProviders(input.tinyfish, input.browser));
  if (!next) return null;
  const profile = input.store.getProfile(input.application.userJid);
  if (!profile) return null;
  const storedRun = input.store.getApplication(input.application.id)?.runId;
    if (current === "tinyfish" && storedRun && !isBrowserRun(storedRun)) {
      try {
        await input.tinyfish?.cancelRun(storedRun);
      } catch {
        // The backup filler still starts.
      }
    } else if (current === "browser" && storedRun && isBrowserRun(storedRun)) {
      try {
        await input.browser?.cancelApplication(browserRunId(storedRun));
      } catch {
        // The backup filler still starts.
      }
    }
  const queued = input.store.applyTicket(input.application.id);
  const run = await startFill({
    providers: [next],
    application: input.application,
    profile,
    extras: queued?.extras ?? {},
    uploadField: queued?.uploadField ?? false,
    publicBase: input.settings.publicBase,
    proxyCountry: input.settings.proxyCountry,
    vault: input.vault ?? null,
    tinyfish: input.tinyfish,
    browser: input.browser,
    store: input.store,
    now: input.now,
  });
  if (!run) return null;
  input.store.markApplyStarted(input.application.id, run.provider, input.now, true);
  input.store.markApplication(input.application.id, "running", "Filling the form another way.", input.now, run.runId);
  return { runId: run.runId, provider: run.provider };
}

async function startFill(input: {
  providers: readonly ApplyProviderName[];
  application: { id: string; userJid: string; title: string; url: string };
  profile: Profile;
  extras: Readonly<Record<string, string>>;
  uploadField: boolean;
  publicBase: string;
  proxyCountry: ProxyCountry | null;
  vault: CvVault | null;
  tinyfish: TinyFish | null;
  browser: BrowserApplyClient | null;
  store: Store;
  now: number;
}): Promise<{ runId: string; provider: ApplyProviderName; fallbackUsed: boolean; held: boolean } | null> {
  let fallbackUsed = false;
  for (const provider of input.providers) {
    const run = await runProvider(provider, input);
    if (run) return { ...run, fallbackUsed, held: provider === "browser" && input.browser?.holdsBeforeSubmit?.() === true };
    if (provider === "tinyfish" ? input.tinyfish : input.browser) {
      input.store.recordApplyOutcome(provider, false, input.now);
    }
    fallbackUsed = true;
  }
  return null;
}

async function runProvider(
  provider: ApplyProviderName,
  input: {
    application: { userJid: string; title: string; url: string };
    profile: Profile;
    extras: Readonly<Record<string, string>>;
    uploadField: boolean;
    publicBase: string;
    proxyCountry: ProxyCountry | null;
    vault: CvVault | null;
    tinyfish: TinyFish | null;
    browser: BrowserApplyClient | null;
  },
): Promise<{ runId: string; provider: ApplyProviderName } | null> {
  const delivery = cvDelivery(input.profile, input.publicBase);
  const task = applicationGoal(input.profile, input.application, delivery, input.extras, {
    uploadField: input.uploadField,
  });
  if (provider === "tinyfish") {
    if (!input.tinyfish) return null;
    try {
      const started = await input.tinyfish.startApplication({
        url: input.application.url,
        goal: task,
        proxyCountry: input.proxyCountry,
      });
      return { runId: started.runId, provider };
    } catch (error) {
      if (error instanceof TinyFishError && error.runId) {
        try {
          await input.tinyfish.cancelRun(error.runId);
        } catch {
          // A timed-out start should not keep running beside the backup.
        }
      }
      return null;
    }
  }
  if (provider === "browser") {
    if (!input.browser) return null;
    const stored = input.profile.cvToken && input.vault ? input.vault.bytesFor(input.profile.cvToken) : null;
    const cv = stored
      ? { bytes: stored.bytes, fileName: input.profile.cvFileName || "cv", mime: stored.mime }
      : null;
    const started = await input.browser.startApplication({
      task,
      startUrl: input.application.url,
      cv,
      countryCode: input.proxyCountry,
    });
    return started ? { runId: storedBrowserRun(started.taskId), provider } : null;
  }
  return assertNever(provider);
}

function orderedProviders(
  store: Store,
  now: number,
  available: readonly ApplyProviderName[],
  browser: BrowserApplyClient | null,
  options: { url: string; localCv: boolean } = { url: "", localCv: false },
): ApplyProviderName[] {
  const browserFirst =
    available.includes("browser") &&
    (browser?.holdsBeforeSubmit?.() === true || options.localCv || skipsSignIn(options.url));
  if (browserFirst) {
    const rest = available.filter((name) => name !== "browser");
    return ["browser", ...rest];
  }
  const primary = chooseProvider(store.applyScores(startOfUtcDay(now) - 30 * 86_400_000), available);
  if (!primary) return [];
  const next = fallbackProvider(primary, available);
  return next ? [primary, next] : [primary];
}

/** Fillers that stop before submit, for fill-first runs. */
function holdingProviders(available: readonly ApplyProviderName[], browser: BrowserApplyClient | null): ApplyProviderName[] {
  return available.includes("browser") && browser?.holdsBeforeSubmit?.() === true ? ["browser"] : [];
}

/** True when this deployment can fill a form and hold it for a screenshot check. */
export function canFillFirst(tinyfish: TinyFish | null, browser: BrowserApplyClient | null): boolean {
  return holdingProviders(availableProviders(tinyfish, browser), browser).length > 0;
}

function availableProviders(tinyfish: TinyFish | null, browser: BrowserApplyClient | null): ApplyProviderName[] {
  const names: ApplyProviderName[] = [];
  if (tinyfish) names.push("tinyfish");
  if (browser && (browser.fillsApplications?.() ?? true)) names.push("browser");
  return names;
}
