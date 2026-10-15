import type { IncomingMessage } from "node:http";

const CHAT_URL = "https://wa.me/2348023008587?text=Hi%20kngfshr";
const JOIN_URL = "https://wa.me/2348023008587?text=!join%20";

const PAGE_TITLE = "kngfshr — a big sibling for the job hunt";
const PAGE_DESCRIPTION =
  "Meet Fischer, your career guide. kngfshr helps OND to BSc students in EMEA find roles and apply from WhatsApp. Nothing is submitted until you say yes.";

/** Public origin from the request, so WhatsApp can fetch an absolute preview image. */
export function requestOrigin(request: IncomingMessage): string {
  const host = headerToken(request.headers["x-forwarded-host"]) || headerToken(request.headers.host);
  if (!isSafeHost(host)) return "";
  const forwarded = headerToken(request.headers["x-forwarded-proto"]);
  const proto = forwarded === "http" || forwarded === "https" ? forwarded : defaultProto(host);
  return `${proto}://${host}`;
}

export function landingHtml(origin: string): string {
  const base = origin.replace(/\/$/, "");
  const page = escapeAttr(base ? `${base}/` : "/");
  const image = escapeAttr(base ? `${base}/og.png` : "/og.png");
  const icon = `<img src="/fischer-mark.webp" width="192" height="192" alt="Fischer">`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${PAGE_TITLE}</title>
<meta name="description" content="${escapeAttr(PAGE_DESCRIPTION)}">
<meta name="theme-color" content="#FFD94A">
<meta name="robots" content="index,follow">
<link rel="canonical" href="${page}">
<link rel="icon" href="/favicon.png" type="image/png" sizes="64x64">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<meta property="og:type" content="website">
<meta property="og:site_name" content="kngfshr">
<meta property="og:title" content="${escapeAttr(PAGE_TITLE)}">
<meta property="og:description" content="${escapeAttr(PAGE_DESCRIPTION)}">
<meta property="og:url" content="${page}">
<meta property="og:image" content="${image}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Fischer, the kngfshr mascot, a yellow and blue kingfisher">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeAttr(PAGE_TITLE)}">
<meta name="twitter:description" content="${escapeAttr(PAGE_DESCRIPTION)}">
<meta name="twitter:image" content="${image}">
<style>
${css()}
</style>
</head>
<body>
<header class="bar">
  <a class="mark" href="#top">${icon}<span>kngfshr</span></a>
  <nav>
    <a href="#how">How it works</a>
    <a href="#features">Features</a>
    <a href="#faq">FAQ</a>
  </nav>
</header>
<main id="top">
  <section class="hero">
    <img class="portrait" src="/fischer.webp" width="720" height="720" alt="Fischer, a yellow and blue kingfisher">
    <div class="hero-copy">
      <p class="eyebrow">Meet Fischer, your career guide</p>
      <h1>I'll help you find the role and apply.</h1>
      <p class="lede">Fischer is the kingfisher on this page. kngfshr is the big sibling in the group chat. Nigeria is home. Remote, visa, and international openings count. You chat. Nothing goes in until you say yes.</p>
      <div class="actions">
        <a class="button primary" href="${CHAT_URL}">Chat on WhatsApp</a>
        <a class="button secondary" href="#group">Add to your group</a>
      </div>
      <p class="note">Two confirmed applications a day. A miss does not use a try.</p>
    </div>
  </section>

  <section id="how">
    <h2>How it works</h2>
    <ol class="steps">
      <li><strong>Find.</strong> Say the role, like <code>!jobs nurse in Lagos</code>. You get a short list with the apply link on its own line.</li>
      <li><strong>Apply by chat.</strong> Reply with a number. I open the form, ask only for what is missing, and wait. Nothing is submitted until you reply yes.</li>
      <li><strong>CV.</strong> Send a PDF or DOCX in the private chat, with your name as the caption. I read what is there. I do not invent an email, a school, or a phone number.</li>
      <li><strong>Proof screenshot.</strong> When a form really goes through, I send you a picture of the confirmation page, with the job, the company, and the time in Lagos.</li>
      <li><strong>Two applications a day.</strong> Only a confirmed submit uses a try. A failure, a timeout, a login or captcha, or a cancel does not. The count resets at midnight in Lagos.</li>
    </ol>
  </section>

  <section id="features">
    <h2>What you can do</h2>
    <div class="cards">
      <article>
        <h3>Job links</h3>
        <p>Paste a link, or forward a post. I open the form and tell you if it looks like a real opening.</p>
      </article>
      <article>
        <h3>Voice notes</h3>
        <p>Send a voice note instead of typing. I treat the words as the message.</p>
      </article>
      <article>
        <h3>Groups</h3>
        <p>Mention me in a student group, or start a line with <code>!</code>. Your CV and the submit stay in a private chat.</p>
      </article>
      <article>
        <h3>Pidgin and French</h3>
        <p>Write the way you talk. Pidgin, French, or English. I follow the language you used.</p>
      </article>
    </div>
  </section>

  <section id="group">
    <h2>Add to your group</h2>
    <p>I can sit in a class group or a careers group. Searching can happen there. Profile, CV, and submit stay between us.</p>
    <ol class="steps">
      <li>In the group, open the group name and copy the invite link.</li>
      <li>Message me privately and send <code>!join</code> plus that link. It looks like <code>!join https://chat.whatsapp.com/…</code></li>
      <li>Back in the group, mention me or start with <code>!</code>.</li>
    </ol>
    <p><a class="button primary" href="${JOIN_URL}">Send the invite on WhatsApp</a></p>
  </section>

  <section id="faq">
    <h2>FAQ</h2>
    <details>
      <summary>What do you store?</summary>
      <p>Only what an application needs: your profile, CV, searches, and applications. This page sets no cookies and runs no tracking.</p>
    </details>
    <details>
      <summary>How do I delete it?</summary>
      <p>In the private chat, send <code>!delete</code>. I will ask you to confirm with <code>!delete confirm</code>. That removes your profile, CV, searches, and applications from this bot.</p>
    </details>
    <details>
      <summary>Will you submit without asking?</summary>
      <p>No. You see a short summary first. Nothing is sent until you reply yes.</p>
    </details>
    <details>
      <summary>What if the site wants a login or a captcha?</summary>
      <p>I stop and send you the job link so you can finish it. That does not use one of the day's tries.</p>
    </details>
    <details>
      <summary>Who is this for?</summary>
      <p>Students from OND to BSc who can apply from EMEA, with Nigeria as home. Senior roles and closed deadlines stay out of the list.</p>
    </details>
  </section>
</main>
<footer>
  <p class="mark">${icon}<span>kngfshr</span></p>
  <p>A career guide on WhatsApp for students in EMEA. Not a university. Not an employer.</p>
  <p><a href="${CHAT_URL}">Chat on WhatsApp</a></p>
</footer>
</body>
</html>`;
}

function css(): string {
  return `
:root { color-scheme: light; --ink:#14233a; --blue:#2856c0; --yellow:#ffd94a; --paper:#fff8dc; --card:#fffdf6; --line:#f0d56e; --muted:#3d4d68; }
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body { margin: 0; background: radial-gradient(900px 420px at 100% -10%, var(--yellow) 0%, transparent 58%), var(--paper); color: var(--ink); font: 1.05rem/1.5 "Avenir Next", "Segoe UI", "Helvetica Neue", sans-serif; }
a { color: var(--blue); }
code { font-family: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace; font-size: .92em; background: #fff3c4; padding: .05em .35em; border-radius: .35em; overflow-wrap: anywhere; }
.bar, main, footer { width: min(100% - 2rem, 56rem); margin-inline: auto; }
.bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .75rem 1rem; padding: 1rem 0; }
.mark { display: inline-flex; align-items: center; gap: .55rem; color: var(--ink); font-family: Georgia, "Iowan Old Style", Palatino, serif; font-weight: 700; font-size: 1.25rem; text-decoration: none; }
.mark img { width: 2.5rem; height: 2.5rem; display: block; border-radius: .6rem; }
nav { display: flex; flex-wrap: wrap; gap: .75rem 1rem; }
nav a { color: var(--ink); text-decoration: none; font-weight: 600; }
.hero { display: grid; gap: 1.25rem; align-items: center; padding: .5rem 0 2rem; }
.portrait { width: min(100%, 16rem); height: auto; justify-self: center; border-radius: 1.75rem; box-shadow: 0 12px 32px rgb(40 86 192 / 14%); }
.eyebrow { margin: 0 0 .75rem; color: var(--blue); font-weight: 700; letter-spacing: .02em; }
h1, h2 { font-family: Georgia, "Iowan Old Style", Palatino, serif; line-height: 1.15; font-weight: 700; }
h1 { margin: 0 0 .75rem; font-size: clamp(2.1rem, 8vw, 3.4rem); }
h2 { margin: 0 0 1rem; font-size: 1.7rem; }
h3 { margin: 0 0 .35rem; font-size: 1.1rem; }
.lede { margin: 0 0 1.25rem; font-size: 1.15rem; }
.actions, .note { margin: 0; }
.actions { display: flex; flex-direction: column; gap: .75rem; }
.button { display: inline-flex; min-height: 3rem; align-items: center; justify-content: center; padding: .75rem 1.15rem; border-radius: 999px; font-weight: 700; text-decoration: none; }
.primary { background: var(--blue); color: #fff; }
.secondary { background: transparent; color: var(--blue); box-shadow: inset 0 0 0 2px var(--blue); }
.note { margin-top: .9rem; color: var(--muted); }
section { padding: 1.25rem 0 1.75rem; }
.steps { margin: 0; padding: 0; list-style: none; display: grid; gap: .85rem; }
.steps li { background: var(--card); border: 1px solid var(--line); border-radius: 1rem; padding: .9rem 1rem; }
.cards { display: grid; gap: .75rem; }
.cards article { background: var(--card); border: 1px solid var(--line); border-radius: 1rem; padding: 1rem; }
.cards p, details p, footer p { margin: 0; }
details { background: var(--card); border: 1px solid var(--line); border-radius: 1rem; padding: .85rem 1rem; margin: 0 0 .65rem; }
summary { font-weight: 700; cursor: pointer; }
details p { margin-top: .6rem; }
footer { padding: 1rem 0 2.5rem; color: var(--muted); display: grid; gap: .6rem; }
a:focus-visible, summary:focus-visible { outline: 3px solid var(--blue); outline-offset: 3px; }
@media (min-width: 40rem) {
  .actions { flex-direction: row; flex-wrap: wrap; }
  .cards { grid-template-columns: 1fr 1fr; }
}
@media (min-width: 48rem) {
  .hero { grid-template-columns: 1.15fr .85fr; }
  .portrait { order: 2; width: 100%; }
}
`.trim();
}

function headerToken(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
  return raw.split(",")[0]?.trim() ?? "";
}

function isSafeHost(host: string): boolean {
  return host.length > 0 && host.length <= 200 && /^[A-Za-z0-9.\-:[\]]+$/.test(host);
}

function defaultProto(host: string): "http" | "https" {
  if (host.startsWith("127.0.0.1") || host.startsWith("localhost") || host.startsWith("[::1]")) return "http";
  return "https";
}

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
