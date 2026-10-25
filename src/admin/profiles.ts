import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { applyProfileUpdates, maskPhone } from "../profile/edit.js";
import { profileFieldText } from "../profile/facts.js";
import { findField, PROFILE_FIELDS, type ProfileFieldSpec } from "../profile/fields.js";
import type { Store } from "../store.js";
import type { Profile } from "../types.js";

/** Only what the admin pages need from the store. */
export type AdminStore = Pick<Store, "listProfiles" | "getProfile" | "profileMeta" | "facts" | "forgetFact" | "forgetProfileField" | "saveFact" | "setProfileField">;

const MAX_BODY = 16_000;

/** Opaque id for URLs, so a WhatsApp number never sits in a link or a log line. */
export function adminId(userJid: string): string {
  return createHash("sha256").update(`kngfshr-admin:${userJid}`).digest("hex").slice(0, 16);
}

export function maskedContact(profile: Profile): string {
  const digits = profile.phone || profile.userJid.split("@")[0]?.split(":")[0] || "";
  return digits ? maskPhone(digits) : "—";
}

function findProfile(store: AdminStore, id: string): Profile | null {
  if (!/^[a-f0-9]{16}$/.test(id)) return null;
  return store.listProfiles(5_000).find((profile) => adminId(profile.userJid) === id) ?? null;
}

/** Field text for the admin view. The CV shows only that one is on file, never its private link. */
function shownValue(profile: Profile, spec: ProfileFieldSpec): string {
  if (spec.key === "cv") {
    if (profile.cvFileName) return `on file (${profile.cvFileName})`;
    return profile.cvUrl || profile.cvToken ? "on file" : "";
  }
  return profileFieldText(profile, spec.key);
}

export function adminList(store: AdminStore): Array<Record<string, string | number>> {
  return store.listProfiles().map((profile) => ({
    id: adminId(profile.userJid),
    phone: maskedContact(profile),
    name: profile.name,
    location: [profile.city, profile.basedCountry].filter(Boolean).join(", "),
    roles: profile.targetRoles || profile.field,
    level: profile.careerLevel ?? "",
    filled: PROFILE_FIELDS.filter((spec) => shownValue(profile, spec)).length,
    facts: store.facts(profile.userJid).length,
    updatedAt: new Date(profile.updatedAt).toISOString(),
  }));
}

export function adminDetail(store: AdminStore, profile: Profile): Record<string, unknown> {
  const meta = store.profileMeta(profile.userJid);
  return {
    id: adminId(profile.userJid),
    phone: profile.phone || maskedContact(profile),
    fields: PROFILE_FIELDS.map((spec) => ({
      key: spec.key,
      label: spec.label,
      value: shownValue(profile, spec),
      source: meta[spec.key]?.source ?? "",
      updatedAt: meta[spec.key] ? new Date(meta[spec.key]!.updatedAt).toISOString() : "",
    })),
    facts: store.facts(profile.userJid).map((fact) => ({
      key: fact.key,
      label: fact.label,
      value: fact.value,
      source: fact.source,
      updatedAt: new Date(fact.updatedAt).toISOString(),
    })),
    updatedAt: new Date(profile.updatedAt).toISOString(),
  };
}

/** GET/POST /admin/profiles[/<id>][.json]. Returns false when the path isn't an admin page. */
export function handleAdmin(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  token: string,
  store: (() => AdminStore | null) | undefined,
  matches: (expected: string, given: string) => boolean,
  bearer: (header: string | undefined) => string,
  now: () => number = Date.now,
): boolean {
  const match = /^\/admin\/profiles(?:\/([a-f0-9]{16}))?(\.json)?\/?$/.exec(url.pathname);
  if (!match) return false;
  const reject = (status: number) => {
    response.writeHead(status, { "Cache-Control": "no-store" }).end();
  };
  if (!token || !store) {
    reject(404);
    return true;
  }
  if (request.method !== "GET" && request.method !== "POST") {
    reject(405);
    return true;
  }
  const id = match[1] ?? "";
  const json = Boolean(match[2]);
  const finish = (form: URLSearchParams) => {
    const given = url.searchParams.get("token") ?? form.get("token") ?? "";
    if (!matches(token, given) && !matches(token, bearer(request.headers.authorization))) {
      reject(401);
      return;
    }
    const db = store();
    if (!db) {
      reject(503);
      return;
    }
    const headers = {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex",
      "Referrer-Policy": "no-referrer",
    };
    if (!id) {
      const rows = adminList(db);
      if (json) {
        response.writeHead(200, { ...headers, "Content-Type": "application/json; charset=utf-8" });
        response.end(`${JSON.stringify({ profiles: rows })}\n`);
        return;
      }
      response.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" });
      response.end(listHtml(rows, given));
      return;
    }
    const profile = findProfile(db, id);
    if (!profile) {
      reject(404);
      return;
    }
    let notice = "";
    if (request.method === "POST") notice = applyAdminEdit(db, profile.userJid, form, now());
    const fresh = db.getProfile(profile.userJid) ?? profile;
    const detail = adminDetail(db, fresh);
    if (json) {
      response.writeHead(200, { ...headers, "Content-Type": "application/json; charset=utf-8" });
      response.end(`${JSON.stringify({ ...detail, notice })}\n`);
      return;
    }
    response.writeHead(200, { ...headers, "Content-Type": "text/html; charset=utf-8" });
    response.end(detailHtml(detail, given, notice));
  };
  if (request.method === "GET") {
    finish(new URLSearchParams());
    return true;
  }
  let body = "";
  let tooBig = false;
  request.setEncoding("utf8");
  request.on("data", (chunk: string) => {
    if (tooBig) return;
    body += chunk;
    if (body.length > MAX_BODY) {
      tooBig = true;
      reject(413);
    }
  });
  request.on("end", () => {
    if (!tooBig) finish(new URLSearchParams(body));
  });
  request.on("error", () => {
    if (!response.headersSent) reject(400);
  });
  return true;
}

/** action=set field value | action=forget field | action=forget_fact key | action=set_fact label value. */
export function applyAdminEdit(store: AdminStore, userJid: string, form: URLSearchParams, now: number): string {
  const action = form.get("action") ?? "";
  if (action === "forget") {
    const spec = findField(form.get("field") ?? "");
    if (!spec) return "Unknown field.";
    store.forgetProfileField(userJid, spec, now);
    return `Removed ${spec.label}.`;
  }
  if (action === "forget_fact") {
    return store.forgetFact(userJid, form.get("key") ?? "") ? "Removed answer." : "No such answer.";
  }
  if (action === "set" || action === "set_fact") {
    const value = (form.get("value") ?? "").trim();
    if (!value) return "Value is empty.";
    if (action === "set") {
      const spec = findField(form.get("field") ?? "");
      if (!spec || !spec.editable) return "That field can't be edited here.";
      const applied = applyProfileUpdates({ store, userJid, updates: [{ kind: "field", key: spec.key, value }], source: "admin", now });
      return applied.problems[0] ?? `Saved ${spec.label}.`;
    }
    const label = (form.get("label") ?? "").trim();
    if (!label) return "Label is empty.";
    const applied = applyProfileUpdates({ store, userJid, updates: [{ kind: "fact", label, value }], source: "admin", now });
    return applied.problems[0] ?? (applied.saved.length > 0 ? "Saved answer." : "Not saved.");
  }
  return "Nothing changed.";
}

function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char] ?? char);
}

const STYLE = `<style>body{font:14px system-ui,sans-serif;margin:24px;color:#111}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f6f6f6}small{color:#666}form{display:inline}input[type=text]{width:220px}.notice{background:#eef7ee;padding:8px;margin:8px 0}</style>`;

function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${STYLE}</head><body>${body}</body></html>`;
}

function listHtml(rows: Array<Record<string, string | number>>, token: string): string {
  const q = `?token=${encodeURIComponent(token)}`;
  const body = rows
    .map(
      (row) =>
        `<tr><td><a href="/admin/profiles/${esc(row.id)}${esc(q)}">${esc(row.name || "(no name)")}</a></td><td>${esc(row.phone)}</td><td>${esc(row.location)}</td><td>${esc(row.roles)}</td><td>${esc(row.level)}</td><td>${esc(row.filled)}/${PROFILE_FIELDS.length}</td><td>${esc(row.facts)}</td><td><small>${esc(row.updatedAt)}</small></td></tr>`,
    )
    .join("");
  return page(
    "Student profiles",
    `<h1>Student profiles (${rows.length})</h1><table><tr><th>Name</th><th>Phone</th><th>Location</th><th>Roles</th><th>Level</th><th>Fields</th><th>Saved answers</th><th>Updated (UTC)</th></tr>${body}</table>`,
  );
}

function detailHtml(detail: Record<string, unknown>, token: string, notice: string): string {
  const fields = detail.fields as Array<Record<string, string>>;
  const facts = detail.facts as Array<Record<string, string>>;
  const action = `/admin/profiles/${esc(detail.id)}`;
  const hidden = `<input type="hidden" name="token" value="${esc(token)}">`;
  const fieldRows = fields
    .map((field) => {
      const spec = PROFILE_FIELDS.find((item) => item.key === field.key);
      const edit = spec?.editable
        ? `<form method="post" action="${action}">${hidden}<input type="hidden" name="action" value="set"><input type="hidden" name="field" value="${esc(field.key)}"><input type="text" name="value" placeholder="new value"><button>Save</button></form>`
        : "";
      const forget = field.value
        ? ` <form method="post" action="${action}">${hidden}<input type="hidden" name="action" value="forget"><input type="hidden" name="field" value="${esc(field.key)}"><button>Remove</button></form>`
        : "";
      return `<tr><th>${esc(field.label)}</th><td>${esc(field.value) || "<small>—</small>"}</td><td><small>${esc(field.source)} ${esc(field.updatedAt)}</small></td><td>${edit}${forget}</td></tr>`;
    })
    .join("");
  const factRows = facts
    .map(
      (fact) =>
        `<tr><th>${esc(fact.label)}</th><td>${esc(fact.value)}</td><td><small>${esc(fact.source)} ${esc(fact.updatedAt)}</small></td><td><form method="post" action="${action}">${hidden}<input type="hidden" name="action" value="forget_fact"><input type="hidden" name="key" value="${esc(fact.key)}"><button>Remove</button></form></td></tr>`,
    )
    .join("");
  return page(
    "Student profile",
    `<p><a href="/admin/profiles?token=${esc(encodeURIComponent(token))}">← All profiles</a></p><h1>${esc(fields.find((f) => f.key === "name")?.value || "(no name)")}</h1>${notice ? `<div class="notice">${esc(notice)}</div>` : ""}<p><small>Phone ${esc(detail.phone)} · updated ${esc(detail.updatedAt)} UTC</small></p><table><tr><th>Field</th><th>Value</th><th>Source / updated</th><th>Edit</th></tr>${fieldRows}</table><h2>Saved form answers</h2><table>${factRows || "<tr><td><small>None yet.</small></td></tr>"}</table><h3>Add an answer</h3><form method="post" action="${action}">${hidden}<input type="hidden" name="action" value="set_fact"><input type="text" name="label" placeholder="question"> <input type="text" name="value" placeholder="answer"> <button>Save</button></form>`,
  );
}
