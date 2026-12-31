import type { RunSnapshot } from "../types.js";

export interface CvFile {
  bytes: Uint8Array;
  fileName: string;
  mime: string;
}

/** Fills a confirmed form in a fresh cloud browser and keeps the confirmation screenshot. */
export interface ApplyFiller {
  /** Why the last startApplication returned null. */
  startFailure?(): string;
  startApplication(input: {
    task: string;
    startUrl: string;
    cv?: CvFile | null;
    countryCode?: string | null;
  }): Promise<{ taskId: string } | null>;
  applicationRun(taskId: string): Promise<RunSnapshot | null>;
  cancelApplication(taskId: string): Promise<void>;
  /** Confirmation screenshot captured in the session, when the submit was real. */
  confirmationImage(taskId: string): Promise<Uint8Array | null>;
  /** Open a slow job page when the fast read misses. */
  readPage(url: string): Promise<string | null>;
  /** Click Apply on a public page and return the employer URL the click opens. */
  captureApplyUrl?(url: string): Promise<string | null>;
  /** A live noVNC page on the exact session the bot filled, or "" when live view is off. */
  livePageUrl?(sessionId: string): string;
  /** True when a fill stops before submit and keeps the session open. */
  holdsBeforeSubmit?(): boolean;
  /** Submit a form that was filled and held. */
  submitFilled?(taskId: string): Promise<RunSnapshot | null>;
  /** Write one answer the student just sent and continue the held form. */
  answerHeld?(input: { sessionId: string; label: string; value: string }): Promise<"filled" | "ask" | "blocked" | "captcha" | "closed" | "failed">;
  /** The question currently waiting on a held session. */
  pendingAsk?(sessionId: string): { label: string; options: string[]; multi?: boolean } | null;
}

/** A live page the student signs in on. Filling and submit stay on that same session. */
export interface SignInBrowser {
  openSignIn(input: { startUrl: string }): Promise<{ sessionId: string; liveUrl: string } | null>;
  /** Whether the login wall is still up. Never reads password values. */
  signInState(sessionId: string): Promise<"waiting" | "ready" | "closed">;
  /** Write saved details on the same session and stop before submit. */
  fillHeld(input: { sessionId: string; task: string; cv?: CvFile | null }): Promise<"filled" | "question" | "blocked" | "captcha" | "closed" | "failed">;
  /** Write one answer the student just sent and continue the held form. */
  answerHeld?(input: { sessionId: string; label: string; value: string }): Promise<"filled" | "ask" | "blocked" | "captcha" | "closed" | "failed">;
  /** Fill a page and leave it up when a captcha still blocks submit. */
  openFilledHandoff?(input: {
    startUrl: string;
    task: string;
    cv?: CvFile | null;
  }): Promise<{ kind: "captcha" | "ready"; sessionId: string; liveUrl: string; fields: Array<{ label: string; value: string }>; image: Uint8Array | null } | null>;
  liveUrl?(sessionId: string): string;
  /** The question currently waiting on a held session. */
  pendingAsk?(sessionId: string): { label: string; options: string[]; multi?: boolean } | null;
  /** Submit the form the student just confirmed on that same session. */
  submitHeld(sessionId: string): Promise<RunSnapshot | null>;
  closeSignIn(sessionId: string): Promise<void>;
  /** HTTP status when the sign-in browser refused to open the session, such as "HTTP 403". */
  signInBlockReason?(): string;
  /** Run kept after a held submit. */
  applicationRun(sessionId: string): Promise<RunSnapshot | null>;
  confirmationImage(sessionId: string): Promise<Uint8Array | null>;
}

export interface BrowserApplyClient {
  startApplication(input: {
    task: string;
    startUrl: string;
    cv?: CvFile | null;
    countryCode?: string | null;
  }): Promise<{ taskId: string } | null>;
  applicationRun(taskId: string): Promise<RunSnapshot | null>;
  cancelApplication(taskId: string): Promise<void>;
  /** False when nothing can fill a form. Absent means it can. */
  fillsApplications?(): boolean;
  /** Why the last startApplication returned null, e.g. "busy (HTTP 429)". Empty when unknown. */
  startFailure?(): string;
  confirmationImage?(taskId: string): Promise<Uint8Array | null>;
  readPage?(url: string): Promise<string | null>;
  /** Click Apply on a public page and return the employer URL the click opens. */
  captureApplyUrl?(url: string): Promise<string | null>;
  /** A live noVNC page on the exact session the bot filled, or "" when live view is off. */
  livePageUrl?(sessionId: string): string;
  /** True when a fill stops before submit and keeps the session open. */
  holdsBeforeSubmit?(): boolean;
  /** Submit a form that was filled and held in the browser. */
  submitFilled?(taskId: string): Promise<RunSnapshot | null>;
  /** Write one answer the student just sent and continue the held form. */
  answerHeld?(input: { sessionId: string; label: string; value: string }): Promise<"filled" | "ask" | "blocked" | "captcha" | "closed" | "failed">;
  /** The question currently waiting on a held session. */
  pendingAsk?(sessionId: string): { label: string; options: string[]; multi?: boolean } | null;
  /** Interactive live view on a login wall. Null sends the guided handoff instead. */
  openSignIn?(input: { startUrl: string }): Promise<{ sessionId: string; liveUrl: string } | null>;
  signInState?(sessionId: string): Promise<"waiting" | "ready" | "closed">;
  fillHeld?(input: { sessionId: string; task: string; cv?: CvFile | null }): Promise<"filled" | "question" | "blocked" | "captcha" | "closed" | "failed">;
  openFilledHandoff?(input: {
    startUrl: string;
    task: string;
    cv?: CvFile | null;
  }): Promise<{ kind: "captcha" | "ready"; sessionId: string; liveUrl: string; fields: Array<{ label: string; value: string }>; image: Uint8Array | null } | null>;
  liveUrl?(sessionId: string): string;
  submitHeld?(sessionId: string): Promise<RunSnapshot | null>;
  closeSignIn?(sessionId: string): Promise<void>;
  /** HTTP status when the sign-in browser refused to open the session, such as "HTTP 403". */
  signInBlockReason?(): string;
}

/** Browser sessions fill forms, read slow pages, and take proof screenshots. */
export class ApplyBrowsers implements BrowserApplyClient {
  constructor(
    private readonly fill: ApplyFiller | null,
    private readonly signIn: SignInBrowser | null,
  ) {}

  fillsApplications(): boolean {
    return this.fill !== null;
  }

  startFailure(): string {
    if (!this.fill) return "no form filler is configured";
    return this.fill.startFailure?.() ?? "";
  }

  async startApplication(input: Parameters<ApplyFiller["startApplication"]>[0]): Promise<{ taskId: string } | null> {
    return (await this.fill?.startApplication(input)) ?? null;
  }

  async applicationRun(taskId: string): Promise<RunSnapshot | null> {
    const filled = await this.fill?.applicationRun(taskId);
    if (filled) return filled;
    return (await this.signIn?.applicationRun(taskId)) ?? null;
  }

  async cancelApplication(taskId: string): Promise<void> {
    if (await this.fill?.applicationRun(taskId)) {
      await this.fill?.cancelApplication(taskId);
      return;
    }
    await this.signIn?.closeSignIn(taskId);
  }

  async confirmationImage(taskId: string): Promise<Uint8Array | null> {
    const filled = await this.fill?.confirmationImage(taskId);
    if (filled) return filled;
    return (await this.signIn?.confirmationImage(taskId)) ?? null;
  }

  async readPage(url: string): Promise<string | null> {
    return (await this.fill?.readPage(url)) ?? null;
  }

  async captureApplyUrl(url: string): Promise<string | null> {
    return (await this.fill?.captureApplyUrl?.(url)) ?? null;
  }

  livePageUrl(sessionId: string): string {
    return this.fill?.livePageUrl?.(sessionId) || this.signIn?.liveUrl?.(sessionId) || "";
  }

  holdsBeforeSubmit(): boolean {
    return this.fill?.holdsBeforeSubmit?.() === true;
  }

  async submitFilled(taskId: string): Promise<RunSnapshot | null> {
    return (await this.fill?.submitFilled?.(taskId)) ?? null;
  }

  async answerHeld(input: { sessionId: string; label: string; value: string }): Promise<"filled" | "ask" | "blocked" | "captcha" | "closed" | "failed"> {
    if (this.fill?.answerHeld) {
      const filled = await this.fill.answerHeld(input);
      if (filled !== "closed") return filled;
    }
    return (await this.signIn?.answerHeld?.(input)) ?? "closed";
  }

  pendingAsk(sessionId: string): { label: string; options: string[]; multi?: boolean } | null {
    return this.fill?.pendingAsk?.(sessionId) ?? this.signIn?.pendingAsk?.(sessionId) ?? null;
  }

  async openSignIn(input: { startUrl: string }): Promise<{ sessionId: string; liveUrl: string } | null> {
    return (await this.signIn?.openSignIn(input)) ?? null;
  }

  async signInState(sessionId: string): Promise<"waiting" | "ready" | "closed"> {
    return (await this.signIn?.signInState(sessionId)) ?? "closed";
  }

  async fillHeld(input: { sessionId: string; task: string; cv?: CvFile | null }): Promise<"filled" | "question" | "blocked" | "captcha" | "closed" | "failed"> {
    return (await this.signIn?.fillHeld(input)) ?? "closed";
  }

  async openFilledHandoff(input: {
    startUrl: string;
    task: string;
    cv?: CvFile | null;
  }): Promise<{ kind: "captcha" | "ready"; sessionId: string; liveUrl: string; fields: Array<{ label: string; value: string }>; image: Uint8Array | null } | null> {
    return (await this.signIn?.openFilledHandoff?.(input)) ?? null;
  }

  liveUrl(sessionId: string): string {
    return this.signIn?.liveUrl?.(sessionId) ?? "";
  }

  async submitHeld(sessionId: string): Promise<RunSnapshot | null> {
    return (await this.signIn?.submitHeld(sessionId)) ?? null;
  }

  async closeSignIn(sessionId: string): Promise<void> {
    await this.signIn?.closeSignIn(sessionId);
  }

  signInBlockReason(): string {
    return this.signIn?.signInBlockReason?.() ?? "";
  }
}
