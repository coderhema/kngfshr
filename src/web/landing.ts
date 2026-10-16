import type { IncomingMessage } from "node:http";

import { ICON_VERSION } from "./logo.js";

const CHAT_URL = "https://wa.me/2348023008587?text=Hi%20kngfshr%20%F0%9F%91%8B";
const TINYFISH_URL = "https://agent.tinyfish.ai/sign-up?ref=v1.dXNlcl8zR1Y2S3h2MFVnUlE1Wm81MGVveDhHNVVXQnc.-wPNPIMkbc00UpanH0mSSiuphABVB1IPtsnE3XJsk8U";
const JOIN_URL = "https://wa.me/2348023008587?text=!join%20";

const PAGE_TITLE = "kngfshr — a big sibling for the job hunt";
const PAGE_DESCRIPTION =
  "Meet Fischer, your career guide. kngfshr helps students everywhere find roles and apply from WhatsApp. Nothing is submitted until you say yes.";

const FONTS =
  "https://fonts.googleapis.com/css2?family=Inter:wght@320..700&family=JetBrains+Mono:wght@400;500&display=swap";
const PHOSPHOR = "https://cdn.jsdelivr.net/npm/@phosphor-icons/web@2.1.1/src/duotone/style.css";
const PHOSPHOR_FILL = "https://cdn.jsdelivr.net/npm/@phosphor-icons/web@2.1.1/src/fill/style.css";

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
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${PAGE_TITLE}</title>
<meta name="description" content="${escapeAttr(PAGE_DESCRIPTION)}">
<meta name="theme-color" content="#ffffff">
<meta name="robots" content="index,follow">
<link rel="canonical" href="${page}">
<link rel="icon" href="/favicon.ico?v=${ICON_VERSION}" sizes="any">
<link rel="icon" href="/favicon.png?v=${ICON_VERSION}" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=${ICON_VERSION}" sizes="180x180">
<link rel="manifest" href="/site.webmanifest?v=${ICON_VERSION}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONTS}">
<link rel="stylesheet" href="${PHOSPHOR}">
<link rel="stylesheet" href="${PHOSPHOR_FILL}">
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
<a class="skip" href="#top">Skip to content</a>
<header class="nav">
  <div class="wrap nav-inner">
    <a class="brand" href="#top"><img src="/fischer-mark.webp" width="192" height="192" alt="Fischer"><span>kngfshr</span></a>
    <nav class="nav-links" aria-label="On this page">
      <a href="#how">How it works</a>
      <a href="#features">Features</a>
      <a href="#faq">FAQ</a>
    </nav>
    ${chatButton("nav")}
  </div>
</header>
<main id="top">
  <section class="hero">
    <div class="collage">
      ${snippet("keep lime tilt-a at-search", "frontend internship in Lagos", "09:14", true)}
      ${resultsCard()}
      ${snippet("desk blush tilt-b at-apply", "apply 2", "09:15")}
      ${snippet("desk aqua tilt-c at-confirm", "Submitted. Harbor, Junior frontend. I waited for your yes.", "09:16")}
      ${proofPiece("keep at-proof")}
      ${jobCard("keep lilac tilt-b at-stripe", "Stripe", "London")}
      ${jobCard("desk lime tilt-d at-grab", "Grab", "Singapore")}
      ${jobCard("desk blush tilt-a at-nubank", "Nubank", "São Paulo")}
      ${jobCard("desk aqua tilt-c at-shopify", "Shopify", "Toronto")}
      ${jobCard("desk lilac tilt-b at-spotify", "Spotify", "Stockholm")}
      <img class="piece sticker keep tilt-c at-ready" src="/stickers/ready-for-work.webp" alt="" draggable="false" tabindex="0">
      <img class="piece sticker desk tilt-a at-hired" src="/stickers/hired.webp" alt="" draggable="false" tabindex="0">
      <img class="piece fischer desk tilt-d at-fischer" src="/fischer.webp" width="720" height="720" alt="Fischer, a yellow and blue kingfisher" draggable="false" tabindex="0">
      ${miniStats()}
      <span class="ring piece desk tilt-a at-ring"></span>
    </div>
    <div class="wrap hero-wrap">
      <div class="float">
        <h1>I'll help you find the role and apply.</h1>
        <p class="lead">Meet Fischer, your career guide</p>
        <p class="lede">Fischer is the kingfisher on this page. kngfshr is the big sibling in the group chat, for students everywhere. Remote, visa, and international openings count. You chat. Nothing goes in until you say yes.</p>
        <div class="cta-row">
          ${chatButton("hero")}
          <a class="btn ghost" href="#group">Add to your group</a>
        </div>
        <p class="note">Free · No signup · Replies in seconds</p>
        ${poweredBy("pill")}
      </div>
    </div>
  </section>

  <section id="how" class="block">
    <div class="wrap">
      <h2>How it works</h2>
      <p class="lede">Four steps, all in the chat. I open the form, ask only for what is missing, and stop if the site wants a login or a captcha. You chat. Nothing is submitted until you say yes.</p>
      <div class="steps">
        ${step("01", "!jobs", "magnifying-glass", "Find.", "Say the role, like <code>!jobs nurse in Lagos</code>. You get a short list with the apply link on its own line.")}
        ${step("02", "!apply", "paper-plane-tilt", "Apply by chat.", "Reply with a number. I open the form, ask only for what is missing, and wait. Nothing is submitted until you reply yes.")}
        ${step("03", "!cv", "file-text", "CV.", "Send a PDF or DOCX in the private chat, with your name as the caption. I read what is there. I do not invent an email, a school, or a phone number.")}
        ${step("04", "proof", "camera", "Proof screenshot.", "When a form really goes through, I send you a picture of the confirmation page, with the job, the company, and the time where you are.")}
      </div>
      <p class="note">Two confirmed applications a day. A miss does not use a try. A captcha, a blocked session, or a fill that stops for missing answers uses one. A timeout or a cancel does not. The count resets at midnight in your time zone.</p>
    </div>
  </section>

  <section id="features" class="block">
    <div class="wrap">
      <h2>What you can do</h2>
      <p class="lede">Job links, voice notes, groups, and the language you already use.</p>
      <div class="showcase" aria-label="Example chat with kngfshr">
        <p class="bubble out lime">frontend internship in Lagos<time>09:14</time></p>
        <div class="bubble in lilac">
          <img src="/fischer-mark.webp" width="192" height="192" alt="">
          <div>
            <ol>
              <li><b>1.</b> Frontend intern — Studio North, Lagos</li>
              <li><b>2.</b> Junior frontend — Harbor, Remote</li>
              <li><b>3.</b> Web intern — Market Day, Lagos</li>
            </ol>
            <span>Reply with a number.</span>
            <time>09:14</time>
          </div>
        </div>
        <p class="bubble out blush">apply 2<time>09:15</time></p>
        <div class="bubble in aqua">
          <img src="/fischer-mark.webp" width="192" height="192" alt="">
          <div>
            <span>Submitted. Harbor, Junior frontend. I waited for your yes.</span>
            <time>09:16</time>
          </div>
        </div>
        <div class="bubble in paper">
          <img src="/stickers/hired.webp" width="512" height="512" alt="">
          <div class="proof">
            ${icon("camera")}
            <span>Proof screenshot</span>
            <small>Application received · 09:16</small>
          </div>
        </div>
      </div>
      <div class="features">
        ${feature("link", "Job links", "Paste a link, or forward a post. I open the form and tell you if it looks like a real opening.", [
          ["out", "https://jobs.example/frontend"],
          ["in", "This one looks open. I can read the form."],
        ])}
        ${feature("microphone", "Voice notes", "Send a voice note instead of typing. I treat the words as the message.", [
          ["out", "Voice note · 0:12"],
          ["in", "I heard you. Frontend, Lagos."],
        ])}
        ${feature("users-three", "Groups", "Mention me in a student group, or start a line with <code>!</code>. Your CV and the submit stay in a private chat.", [
          ["out", "!jobs frontend in Lagos"],
          ["in", "I can search here. The CV stays between us."],
        ])}
        ${feature("translate", "Your language", "Write the way you talk. I follow the language you used. Pidgin only when you use it.", [
          ["out", "Je cherche un stage en data"],
          ["in", "L3, Paris. Je regarde ce qui est ouvert."],
        ])}
      </div>
    </div>
  </section>

  <section id="stats" class="block" hidden>
    <div class="wrap">
      <p class="mono">Live</p>
      <h2>In the chat</h2>
      <p class="lede">Totals only. Community messages are included in the group total.</p>
      <div class="stat-grid">
        ${stat("users", "users-three", "Users")}
        ${stat("messages", "chat-circle", "Messages")}
        ${stat("dms", "user", "Direct messages")}
        ${stat("groups", "chats-circle", "Group messages")}
        ${stat("community", "buildings", "Community messages")}
      </div>
    </div>
  </section>

  <section id="group" class="block">
    <div class="wrap">
      <h2>Add to your group</h2>
      <p class="lede">I can sit in a class group or a careers group. Searching can happen there. Profile, CV, and submit stay between us.</p>
      <ol class="join">
        <li>In the group, open the group name and copy the invite link.</li>
        <li>Message me privately and send <code>!join</code> plus that link. It looks like <code>!join https://chat.whatsapp.com/…</code></li>
        <li>Back in the group, mention me or start with <code>!</code>.</li>
      </ol>
      <p class="cta-row"><a class="btn ghost" href="${JOIN_URL}">Send the invite on WhatsApp</a></p>
    </div>
  </section>

  <section id="faq" class="block">
    <div class="wrap">
      <h2>FAQ</h2>
      <p class="lede">Privacy, delete, and the times I will not submit.</p>
      <div class="faq">
        ${faq("What do you store?", "Only what an application needs: your profile, CV, searches, and applications. This page sets no cookies and runs no tracking.")}
        ${faq("How do I delete it?", "In the private chat, send <code>!delete</code>. I will ask you to confirm with <code>!delete confirm</code>. That removes your profile, CV, searches, and applications from this bot.")}
        ${faq("Will you submit without asking?", "No. You see a short summary first. Nothing is sent until you reply yes.")}
        ${faq("What if the site wants a login or a captcha?", "I stop and send you the job link, a screenshot when I have one, and what I filled. A captcha uses one of the day's tries. A timeout or a cancel does not.")}
        ${faq("Who is this for?", "Students everywhere, from high school through a bachelor's, a master's, or a bootcamp. Senior roles and closed deadlines stay out of the list.")}
      </div>
    </div>
  </section>

  <section id="finale" class="band">
    <span class="ring ring-band" aria-hidden="true"></span>
    <div class="wrap">
      <h2>Say yes, and I'll send it.</h2>
      <p class="lede">Nothing goes in until you say yes.</p>
      ${chatButton("finale")}
    </div>
  </section>
</main>
<footer>
  <div class="wrap foot">
    <p class="brand"><img src="/fischer-mark.webp" width="192" height="192" alt="Fischer"><span>kngfshr</span></p>
    <p>A career guide on WhatsApp for students everywhere. Not a university. Not an employer.</p>
    <p><a href="${CHAT_URL}">Chat on WhatsApp</a></p>
    <p>${poweredBy("inline")}</p>
  </div>
</footer>
<div class="dock">${chatButton("dock")}</div>
<script>
${statsScript()}
</script>
</body>
</html>`;
}

function chatButton(kind: "hero" | "nav" | "finale" | "dock"): string {
  const label = `${icon("whatsapp-logo", "fill")}<span>Chat on WhatsApp</span>`;
  switch (kind) {
    case "hero":
      return `<a class="btn indigo hero-cta" href="${CHAT_URL}">${label}</a>`;
    case "nav":
      return `<a class="btn ink nav-cta" href="${CHAT_URL}">${label}</a>`;
    case "finale":
      return `<a class="btn indigo finale-cta" href="${CHAT_URL}">${label}</a>`;
    case "dock":
      return `<a class="btn indigo dock-cta" href="${CHAT_URL}">${label}</a>`;
    default: {
      const unexpected: never = kind;
      return unexpected;
    }
  }
}

function icon(name: string, weight: "duotone" | "fill" = "duotone"): string {
  const family = weight === "fill" ? "ph-fill" : "ph-duotone";
  return `<i class="${family} ph-${name}" aria-hidden="true"></i>`;
}

function snippet(klass: string, text: string, time: string, hint = false): string {
  const note = hint ? `<span class="drag-hint">drag me</span>` : "";
  return `<p class="piece snippet ${klass}" tabindex="0">${note}<span>${escapeHtml(text)}</span><time>${time}</time></p>`;
}

function resultsCard(): string {
  return `<div class="piece snippet desk lilac tilt-d at-results" tabindex="0"><ol><li>1. Frontend intern — Lagos</li><li>2. Junior frontend — Remote</li><li>3. Web intern — Nairobi</li></ol><span>Reply with a number.</span></div>`;
}

function proofPiece(extra: string): string {
  return `<div class="piece snippet paper ${extra} tilt-a" tabindex="0"><span>Proof screenshot</span><small>Application received</small></div>`;
}

function jobCard(klass: string, company: string, city: string): string {
  return `<article class="piece job ${klass}" tabindex="0"><p class="mono">Role</p><h3>${company}</h3><p>${city}</p></article>`;
}

function miniStats(): string {
  return `<article class="piece tile keep tilt-d at-tile" tabindex="0"><p class="mono">In the chat</p><p class="tile-num">Live</p><p>totals only</p></article>`;
}

function step(num: string, command: string, glyph: string, title: string, body: string): string {
  return `<article class="step"><p class="mono">${num} · ${command}</p>${icon(glyph)}<h3>${title}</h3><p>${body}</p></article>`;
}

function feature(glyph: string, title: string, body: string, lines: ReadonlyArray<readonly ["in" | "out", string]>): string {
  const bubbles = lines
    .map(([who, text], index) => {
      const tone = index === 0 ? "lime" : "lilac";
      return `<p class="mini ${who} ${tone}">${escapeHtml(text)}</p>`;
    })
    .join("");
  return `<article class="feature">${icon(glyph)}<h3>${title}</h3><p>${body}</p><div class="mini-chat">${bubbles}</div></article>`;
}

function stat(key: string, glyph: string, label: string): string {
  return `<article class="stat">${icon(glyph)}<p class="stat-value" data-stat="${key}">0</p><p class="stat-label">${label}</p></article>`;
}

function faq(question: string, answer: string): string {
  return `<details><summary><span>${question}</span>${icon("caret-down")}</summary><p>${answer}</p></details>`;
}

function statsScript(): string {
  return `(function () {
  var root = document.getElementById("stats");
  if (root && typeof fetch === "function") {
    fetch("/stats.json", { headers: { "accept": "application/json" } }).then(function (response) {
      if (!response.ok) throw new Error("stats");
      return response.json();
    }).then(function (data) {
      if (!data || typeof data !== "object") throw new Error("stats");
      var keys = ["users", "messages", "dms", "groups", "community"];
      for (var i = 0; i < keys.length; i += 1) {
        var key = keys[i];
        var value = data[key];
        if (typeof value !== "number" || !isFinite(value) || value < 0) throw new Error("stats");
        var node = root.querySelector('[data-stat="' + key + '"]');
        if (!node) throw new Error("stats");
        node.textContent = Math.floor(value).toLocaleString("en-US");
      }
      root.hidden = false;
    }).catch(function () {
      root.hidden = true;
    });
  }
  var finale = document.getElementById("finale");
  var dock = document.querySelector(".dock");
  if (finale && dock && typeof IntersectionObserver === "function") {
    var finaleButton = finale.querySelector(".finale-cta");
    new IntersectionObserver(function (entries) {
      var entry = entries[0];
      if (!entry) return;
      dock.hidden = entry.isIntersecting;
    }, { threshold: 0.6 }).observe(finaleButton || finale);
  }
  ${dragScript()}
}());`;
}

function dragScript(): string {
  return `var hero = document.querySelector(".hero");
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (hero) {
    var pieces = hero.querySelectorAll(".piece:not(.ring)");
    var hint = hero.querySelector(".drag-hint");
    function rotation(el) {
      if (el.dataset.rot) return el.dataset.rot;
      var value = "0";
      var matrix = getComputedStyle(el).transform;
      var match = matrix && matrix !== "none" ? matrix.match(/matrix\\(([^)]+)\\)/) : null;
      if (match) {
        var parts = match[1].split(",");
        var degrees = Math.atan2(parseFloat(parts[1]), parseFloat(parts[0])) * 180 / Math.PI;
        value = String(Math.round(degrees * 10) / 10);
      }
      el.dataset.rot = value;
      return value;
    }
    function place(el, x, y, scale) {
      el.style.transform = "translate(" + x + "px, " + y + "px) rotate(" + rotation(el) + "deg) scale(" + scale + ")";
    }
    function fit(el, x, y, scale) {
      place(el, x, y, scale);
      var bounds = hero.getBoundingClientRect();
      var rect = el.getBoundingClientRect();
      var nextX = x;
      var nextY = y;
      if (rect.left < bounds.left) nextX += bounds.left - rect.left;
      if (rect.right > bounds.right) nextX -= rect.right - bounds.right;
      if (rect.top < bounds.top) nextY += bounds.top - rect.top;
      if (rect.bottom > bounds.bottom) nextY -= rect.bottom - bounds.bottom;
      if (nextX !== x || nextY !== y) place(el, nextX, nextY, scale);
      return { x: nextX, y: nextY };
    }
    function hideHint() {
      if (!hint || hint.classList.contains("gone")) return;
      if (reduce.matches) hint.style.display = "none";
      else hint.classList.add("gone");
    }
    function label(el) {
      if (el.getAttribute("aria-label")) return;
      var text = (el.innerText || el.getAttribute("alt") || "Collage piece").replace(/drag me/g, " ").replace(/\\s+/g, " ").trim();
      el.setAttribute("aria-label", text.slice(0, 80) + ". Drag, or press arrow keys to nudge.");
    }
    function bind(el) {
      var x = 0;
      var y = 0;
      label(el);
      el.addEventListener("pointerdown", function (event) {
        if (event.button !== undefined && event.button !== 0) return;
        event.preventDefault();
        el.focus({ preventScroll: true });
        rotation(el);
        el.classList.add("lift");
        el.style.zIndex = "4";
        hideHint();
        var startX = event.clientX;
        var startY = event.clientY;
        var originX = x;
        var originY = y;
        try { el.setPointerCapture(event.pointerId); } catch (err) { /* older browsers */ }
        function move(ev) {
          if (ev.pointerId !== event.pointerId) return;
          var next = fit(el, originX + (ev.clientX - startX), originY + (ev.clientY - startY), reduce.matches ? 1 : 1.04);
          x = next.x;
          y = next.y;
        }
        function up(ev) {
          if (ev.pointerId !== event.pointerId) return;
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
          el.removeEventListener("pointercancel", up);
          var rested = hero.querySelectorAll(".piece");
          for (var i = 0; i < rested.length; i += 1) {
            if (rested[i] !== el && rested[i].style.zIndex) rested[i].style.zIndex = "2";
          }
          el.classList.remove("lift");
          el.style.zIndex = "3";
          if (reduce.matches) {
            var next = fit(el, x, y, 1);
            x = next.x;
            y = next.y;
            return;
          }
          requestAnimationFrame(function () {
            var next = fit(el, x, y, 1);
            x = next.x;
            y = next.y;
          });
        }
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
        el.addEventListener("pointercancel", up);
      });
      el.addEventListener("keydown", function (event) {
        var step = event.shiftKey ? 24 : 12;
        var dx = 0;
        var dy = 0;
        if (event.key === "ArrowLeft") dx = -step;
        else if (event.key === "ArrowRight") dx = step;
        else if (event.key === "ArrowUp") dy = -step;
        else if (event.key === "ArrowDown") dy = step;
        else return;
        event.preventDefault();
        rotation(el);
        hideHint();
        var next = fit(el, x + dx, y + dy, 1);
        x = next.x;
        y = next.y;
        el.style.zIndex = "3";
      });
    }
    for (var p = 0; p < pieces.length; p += 1) bind(pieces[p]);
  }`;
}

function css(): string {
  return `
:root { color-scheme: light; --ink: #000; --canvas: #fff; --panel: #e2e2e2; --muted: #595959; --indigo: #4d49fc; --lime: #e4ff97; --lilac: #c4baff; --blush: #ffc9c1; --aqua: #c7f8fb; --teal: #33dfdf; --mustard: #b98e01; }
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body { margin: 0; background: var(--canvas); color: var(--ink); font-family: Inter, "Segoe UI", system-ui, sans-serif; font-weight: 400; font-size: 16px; line-height: 1.4; letter-spacing: -0.01em; font-feature-settings: "kern"; }
img { max-width: 100%; display: block; }
a { color: var(--ink); }
.skip { position: absolute; left: 16px; top: -48px; background: #fff; color: #000; padding: 8px 12px; border-radius: 8px; z-index: 8; }
.skip:focus { top: 8px; }
.wrap { width: min(100% - 48px, 1200px); margin-inline: auto; }
.nav { position: sticky; top: 0; z-index: 5; height: 64px; background: #fff; }
.nav-inner { height: 64px; display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; }
.brand { justify-self: start; display: inline-flex; align-items: center; gap: 8px; color: #000; font-weight: 700; font-size: 16px; letter-spacing: -0.01em; text-decoration: none; }
.brand img { width: 32px; height: 32px; border-radius: 2px; }
.nav-links { display: flex; gap: 20px; }
.nav-links a { color: var(--muted); font-weight: 400; font-size: 16px; text-decoration: none; }
.nav-cta { justify-self: end; }
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; border: 0; font-family: Inter, "Segoe UI", system-ui, sans-serif; text-decoration: none; touch-action: manipulation; -webkit-tap-highlight-color: transparent; }
.indigo { background: var(--indigo); color: #fff; font-size: 16px; font-weight: 480; line-height: 1.2; letter-spacing: -0.01em; border-radius: 50px; padding: 10px 20px; }
.ink { background: #000; color: #fff; font-size: 16px; font-weight: 480; line-height: 1.2; letter-spacing: -0.01em; border-radius: 50px; padding: 8px 18px; }
.ghost { background: transparent; color: #000; font-size: 16px; font-weight: 400; border: 1px solid #000; border-radius: 8px; padding: 8px 18px; }
.ph-duotone { color: #000; font-size: 28px; line-height: 1; }
.btn .ph-duotone, .btn .ph-fill { font-size: 20px; color: #fff; }
.hero { position: relative; overflow: hidden; min-height: 840px; padding: 24px 0 80px; }
.collage { position: absolute; inset: 0; pointer-events: none; }
.piece { position: absolute; }
.piece:not(.ring) { pointer-events: auto; touch-action: none; cursor: grab; user-select: none; -webkit-user-select: none; transition: transform 420ms cubic-bezier(0.34, 1.45, 0.64, 1); }
.piece.lift { cursor: grabbing; transition: none; }
.piece:focus-visible { outline: 2px solid #000; outline-offset: 3px; }
.drag-hint { position: absolute; right: 10px; top: 8px; font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 12px; letter-spacing: 0.04em; color: #000; pointer-events: none; transition: opacity 400ms ease; }
.drag-hint.gone { opacity: 0; }
.snippet, .job, .tile { border-radius: 16px; padding: 16px; color: #000; }
.snippet { width: 220px; font-size: 16px; line-height: 1.4; }
.at-results { width: 248px; }
.at-proof { width: 180px; }
.at-search { left: 2%; top: 9%; }
.at-ready { left: 15%; top: 5%; }
.at-grab { left: 3%; top: 38%; }
.at-fischer { left: 2%; top: 64%; }
.at-proof { left: 15%; top: 76%; }
.at-apply { right: 2%; top: 7%; }
.at-stripe { right: 3%; top: 26%; }
.at-hired { right: 16%; top: 44%; }
.at-confirm { right: 2%; top: 54%; }
.at-nubank { right: 4%; top: 76%; }
.at-shopify { left: 30%; top: 3%; }
.at-tile { right: 22%; top: 3%; }
.at-results { left: 30%; top: 78%; }
.at-spotify { right: 22%; top: 80%; }
.at-ring { left: 48%; top: 86%; }
.snippet ol { margin: 0; padding: 0; list-style: none; }
.snippet time, .snippet small, .bubble time, .proof small { display: block; margin-top: 8px; font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 12px; letter-spacing: 0.04em; color: var(--muted); }
.lime { background: var(--lime); }
.lilac { background: var(--lilac); }
.blush { background: var(--blush); }
.aqua { background: var(--aqua); }
.paper { background: #fff; border: 1px solid var(--panel); }
.job { width: 168px; }
.job h3, .step h3, .feature h3 { margin: 8px 0; font-size: 24px; font-weight: 320; line-height: 1.1; letter-spacing: -0.24px; }
.job p:not(.mono), .tile p:not(.mono) { margin: 0; font-size: 16px; }
.tile { width: 160px; background: var(--panel); }
.tile-num { font-size: 40px; font-weight: 320; letter-spacing: -0.02em; line-height: 1; }
.sticker { width: 96px; height: 96px; object-fit: cover; border-radius: 16px; }
.fischer { width: 140px; height: auto; border-radius: 16px; }
.tilt-a { transform: rotate(-7deg); }
.tilt-b { transform: rotate(5deg); }
.tilt-c { transform: rotate(-3deg); }
.tilt-d { transform: rotate(8deg); }
.ring { width: 72px; height: 72px; border-radius: 50%; background: conic-gradient(from 40deg, var(--teal), var(--mustard), var(--teal)); -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1.5px)); mask: radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1.5px)); }
.hero-wrap { position: relative; z-index: 5; display: flex; justify-content: center; padding: 88px 0; pointer-events: none; }
.float, .piece.lift { box-shadow: 0 24px 70px rgba(0,0,0,.1); }
.float { width: min(100%, 680px); background: #fff; border-radius: 16px; padding: 24px; pointer-events: auto; }
h1, h2 { margin: 0; color: #000; font-weight: 320; line-height: 1.1; }
h1 { font-size: 72px; letter-spacing: -1.44px; }
h2 { font-size: 56px; letter-spacing: -0.84px; text-align: left; }
.lead, .lede { margin: 16px 0 0; font-size: 18px; font-weight: 400; line-height: 1.4; letter-spacing: -0.18px; color: var(--muted); }
.lede { max-width: 40rem; }
.cta-row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-top: 24px; }
.note { margin: 16px 0 0; font-size: 16px; color: var(--muted); }
.block { padding: 96px 0 0; }
.block h2 + .lede { margin-bottom: 32px; }
.steps, .features, .stat-grid { display: grid; gap: 24px; }
.step, .feature, .stat, .showcase { min-width: 0; background: #fff; border-radius: 16px; padding: 24px; }
.showcase { background: transparent; padding: 0; }
code, .mini, .bubble, .snippet, .join { overflow-wrap: anywhere; }
.step, .feature { border: 1px solid var(--panel); }
.step > p:not(.mono), .feature > p, .join li, .faq p { margin: 0; font-size: 16px; line-height: 1.4; color: var(--muted); }
.step h3, .feature h3 { color: #000; }
.mono { margin: 0 0 12px; font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 12px; font-weight: 500; letter-spacing: 0.04em; color: #000; }
code { font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 16px; letter-spacing: 0.03em; }
.showcase { display: grid; gap: 12px; max-width: 720px; margin: 8px 0 48px; }
.bubble { margin: 0; border-radius: 16px; padding: 16px; font-size: 16px; line-height: 1.4; color: #000; }
.bubble.out { margin-left: 18%; }
.bubble.in { display: flex; gap: 12px; align-items: flex-start; margin-right: 12%; }
.bubble img { width: 40px; height: 40px; border-radius: 16px; object-fit: cover; }
.bubble ol { margin: 0 0 8px; padding: 0; list-style: none; }
.proof { display: grid; gap: 4px; }
.mini-chat { display: grid; gap: 8px; margin-top: 16px; }
.mini { margin: 0; border-radius: 16px; padding: 12px 16px; font-size: 16px; line-height: 1.4; color: #000; }
.mini.out { margin-left: 16%; }
.stat-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); margin-top: 8px; }
.stat { background: var(--panel); }
.stat-value { margin: 12px 0 8px; font-size: 72px; font-weight: 320; line-height: 1.1; letter-spacing: -1.44px; color: #000; font-variant-numeric: tabular-nums; }
.stat-label { margin: 0; font-size: 16px; color: var(--muted); }
.join { margin: 0; padding: 0; list-style: none; display: grid; gap: 12px; }
.join li { padding: 8px 0; border-bottom: 1px solid #000; }
.faq { border-bottom: 1px solid #000; }
.faq details { border-top: 1px solid #000; }
.faq summary { display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 64px; font-size: 18px; font-weight: 400; letter-spacing: -0.18px; cursor: pointer; list-style: none; }
.faq summary::-webkit-details-marker { display: none; }
.faq summary .ph-duotone { font-size: 20px; transition: transform 200ms ease; }
.faq details[open] summary .ph-duotone { transform: rotate(180deg); }
.faq p { padding-bottom: 20px; max-width: 40rem; }
.band { position: relative; margin-top: 96px; padding: 96px 0; background: var(--panel); overflow: hidden; }
.ring-band { position: absolute; right: 8%; top: 28px; }
.band .finale-cta, .band .indigo { margin-top: 24px; }
footer { padding: 96px 0 48px; }
.foot { display: grid; gap: 12px; color: var(--muted); font-size: 16px; }
.foot .brand { color: #000; }
.foot a { color: #000; }
.powered { display: inline-flex; align-items: center; gap: 10px; color: #000; text-decoration: none; font-family: "JetBrains Mono", ui-monospace, monospace; font-size: 12px; font-weight: 500; letter-spacing: 0.04em; text-transform: uppercase; }
.powered img { width: auto; height: 18px; }
.powered:hover span:first-child { text-decoration: underline; text-underline-offset: 3px; }
.powered.pill { min-height: 40px; margin-top: 16px; padding: 0 16px; border: 1px solid #000; border-radius: 50px; background: #fff; }
.sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.dock { display: none; }
.dock[hidden] { display: none !important; }
a:focus-visible, summary:focus-visible, .btn:focus-visible { outline: 2px solid #000; outline-offset: 3px; }
@media (max-width: 800px) {
  h1 { font-size: 56px; letter-spacing: -0.84px; }
  .stat-value { font-size: 56px; letter-spacing: -0.84px; }
  .steps, .features { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 960px) {
  .hero { min-height: 0; padding: 16px 0 80px; }
  .collage { position: relative; inset: auto; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; width: min(100% - 32px, 1200px); margin: 0 auto; }
  .piece { position: relative; inset: auto; width: auto; max-width: none; height: auto; }
  .desk { display: none; }
  .snippet, .job, .tile, .sticker { width: 100%; }
  .tilt-a, .tilt-b, .tilt-c, .tilt-d, .at-search, .at-ready, .at-proof, .at-stripe, .at-tile { transform: none; }
  .collage .keep:nth-child(odd) { transform: rotate(-2deg); }
  .collage .keep:nth-child(even) { transform: rotate(2deg); }
  .hero-wrap { padding: 28px 0 0; }
}
@media (max-width: 720px) {
  .nav-links, .nav-cta, .hero-cta { display: none; }
  .nav-inner { grid-template-columns: 1fr; }
  .wrap { width: min(100% - 32px, 1200px); }
  .dock { display: block; position: fixed; left: 0; right: 0; bottom: 0; z-index: 6; padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); background: #fff; }
  .dock .btn { width: 100%; }
  body { padding-bottom: 84px; }
}
@media (min-width: 801px) {
  .steps { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .features { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  .faq summary .ph-duotone { transition: none; }
  .piece, .piece:not(.ring), .drag-hint { transition: none; }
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

function escapeHtml(value: string): string {
  return escapeAttr(value);
}

/** The CSP allows only same-origin images, so the logo is served from brand/. */
function poweredBy(style: "pill" | "inline"): string {
  const pill = style === "pill" ? " pill" : "";
  return `<a class="powered${pill}" href="${TINYFISH_URL}" target="_blank" rel="noopener noreferrer"><span>Powered by</span><img src="/tinyfish-logo.svg" width="731" height="166" alt="TinyFish"><span class="sr-only"> (opens in a new tab)</span></a>`;
}
