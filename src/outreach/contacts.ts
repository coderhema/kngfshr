import { readFileSync } from "node:fs";

import { ycCompanyByName } from "../jobs/yc-catalog.js";
import { contactConfidence, type ContactConfidence, type YcContact } from "../jobs/yc-sheet.js";

export interface FounderContact {
  email: string;
  provenance: string;
  confidence: ContactConfidence;
  founder: string;
}

/** Sourced addresses only. A missing file or a missing row is not a guess. */
export function loadPrivateContacts(path: string): readonly YcContact[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isContact);
  } catch {
    return [];
  }
}

export function contactForCompany(name: string, contacts: readonly YcContact[]): FounderContact | null {
  const company = ycCompanyByName(name) ?? null;
  const slug = company?.slug ?? name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
  const row = contacts.find((item) => item.slug === slug || item.name.toLowerCase() === name.trim().toLowerCase());
  if (!row || !row.email.includes("@")) return null;
  const confidence = contactConfidence(row.email, row.provenance);
  if (confidence === "none") return null;
  return {
    email: row.email,
    provenance: row.provenance,
    confidence,
    founder: company?.founder ?? "",
  };
}

export function confidenceLine(company: string, contact: FounderContact | null): string {
  if (!contact) return `I don't have a founder email for ${company}, and I won't guess one.`;
  if (contact.confidence === "published") {
    return `Published contact: ${contact.email}. Source: ${contact.provenance}.`;
  }
  return `Unconfirmed contact: ${contact.email}. ${contact.provenance}. This is not confirmed as the hiring owner.`;
}

function isContact(value: unknown): value is YcContact {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.slug === "string" &&
    typeof row.name === "string" &&
    typeof row.email === "string" &&
    typeof row.provenance === "string" &&
    (row.confidence === "published" || row.confidence === "unconfirmed")
  );
}
