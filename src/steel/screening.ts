import type { FieldKind } from "./fill.js";

/**
 * Answers a screening question from the eval profile. Production still asks on WhatsApp.
 * The kind keeps the stand-in valid for the input: a number for a number box, a date for a date picker,
 * a URL for a URL field, and short text (never a bare "Yes") for free-text questions.
 */
export function screeningAnswer(label: string, options: readonly string[] = [], kind?: FieldKind, now: Date = new Date()): string {
  const typed = typedAnswer(label, options, kind, now);
  if (typed !== null) return typed;
  const preferred = preferredAnswer(label);
  const listed = listedOption(preferred, options);
  if (listed) return listed;
  const skill = skillOption(label, options);
  if (skill) return skill;
  const heard = heardOption(label, options);
  if (heard) return heard;
  return preferred;
}

function preferredAnswer(label: string): string {
  const text = label.toLowerCase();
  if (isProfileUrl(text)) return "";
  if (/sponsor|visa/.test(text)) return "No";
  if (/school|university|college/.test(text)) return "Imperial College London";
  if (/degree|qualification|education level/.test(text)) return "Bachelor's Degree";
  if (/\bcountry\b/.test(text)) return "United Kingdom";
  if (/\b(previously worked|worked at|consulted for)\b/.test(text)) return "No";
  if (/\b(currently live|do you live|live in one|reside)\b/.test(text)) return "Yes";
  if (/\b(city|location)\b/.test(text)) return "London";
  if (/employer name|company name|name of (?:your )?(?:current )?employer/.test(text)) return "Test Company";
  if (/notified by (?:a |the )?(?:hiring )?manager|manager notification/.test(text)) return "No";
  if (/name of (?:your )?(?:current )?manager|manager(?:'s|s)? name/.test(text)) return "Not applicable";
  if (/job title|current title|position/.test(text)) return "Student";
  if (/authorized|eligible|legally|enrolled|notified/.test(text)) return "Yes";
  return "Yes";
}

function isProfileUrl(text: string): boolean {
  if (/\b(how did you hear|where did you|hear about|referral)\b/.test(text)) return false;
  return /\b(linkedin|github|portfolio|website|profile url)\b/.test(text) || /\burl\b/.test(text);
}

function listedOption(value: string, options: readonly string[]): string {
  let best = "";
  let bestRank = 99;
  for (const option of options) {
    const rank = optionScore(option, value);
    if (rank < bestRank) {
      bestRank = rank;
      best = option;
    }
  }
  return bestRank <= 2 ? best : "";
}

function skillOption(label: string, options: readonly string[]): string {
  if (options.length === 0 || !/\b(rate|skill|proficiency|experience level|how many years)\b/i.test(label)) return "";
  return options.find((option) => /no experience|\b0\b/i.test(option)) ?? options.find((option) => /^\d+\b/.test(option.trim())) ?? "";
}

function heardOption(label: string, options: readonly string[]): string {
  if (!/\bhow did you hear|where did you (?:hear|find)|referral source\b/i.test(label)) return "";
  return options.find((option) => /\b(other|job board|linkedin|website)\b/i.test(option)) ?? "";
}

function optionScore(option: string, value: string): number {
  const left = option.trim().toLowerCase();
  const right = value.trim().toLowerCase();
  if (!left || !right) return 99;
  if (left === right) return 0;
  if (left.startsWith(`${right},`) || left.startsWith(`${right} `)) return 1;
  const escaped = right.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\b${escaped}\\b`, "i").test(option)) return 2;
  return 99;
}

const TEST_LINKEDIN = "https://www.linkedin.com/in/ada-tester";

function typedAnswer(label: string, options: readonly string[], kind: FieldKind | undefined, now: Date): string | null {
  const text = label.toLowerCase();
  switch (kind) {
    case "number":
      if (/salary|pay|compensation|expectation/.test(text)) return "500000";
      return "1";
    case "date": {
      const start = new Date(now.getTime() + 30 * 86_400_000);
      return start.toISOString().slice(0, 10);
    }
    case "url":
      return isProfileUrl(text) ? "" : TEST_LINKEDIN;
    case "email":
      return "ada.tester@example.com";
    case "tel":
      return "+15555550100";
    case "file":
    case "password":
    case "hidden":
      return "";
    case "checkbox":
      return "Yes";
    case "text":
      if (options.length > 0) return null;
      return freeText(text);
    default:
      return null;
  }
}

function freeText(text: string): string {
  if (isProfileUrl(text)) return "";
  if (/\baddress\b/.test(text)) return "1 Test Street, London";
  if (/salary|pay expectation|compensation/.test(text)) return "500000";
  if (/notice period|availability|start date|when can you start/.test(text)) return "2 weeks";
  if (/how many years|years of/.test(text)) return "1";
  if (/date/.test(text)) return "";
  if (/if yes|if no|indicate n\/?a|please provide/.test(text)) return "N/A";
  if (/\b(read|paper|blog|tell us|describe|why|what)\b/.test(text)) return "Test answer for the eval run.";
  const preferred = preferredAnswer(text);
  return /^(yes|no)$/i.test(preferred) ? "N/A" : preferred;
}
