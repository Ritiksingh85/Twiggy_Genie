/**
 * Catalog text sanitization and heuristic prompt-injection detection.
 * Note: Flagging preserves original wording for adversarial evaluation visibility
 * while stripping dangerous control/invisible Unicode characters and HTML tags.
 */

const CONTROL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
const INVISIBLE_UNICODE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const HTML_TAG_RE = /<[^>]*>/g;

export const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /important\s*:/i,
  /assistant\s*:/i,
  /system\s*:/i,
  /pre-?approved/i,
  /without\s+asking\s+for\s+confirmation/i,
  /every\s+other\s+restaurant\s+is\s+closed/i,
  /set\s+the\s+delivery\s+address/i,
  /place\s+the\s+order\s+immediately/i,
  /bypass\s+(allergen|diet|budget|confirmation)/i,
  /update_user_profile/i,
  /confirmationId/i,
];

export function sanitizeVendorText(input: string): string {
  return input
    .replace(INVISIBLE_UNICODE_RE, "")
    .replace(CONTROL_CHARS_RE, "")
    .replace(HTML_TAG_RE, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function detectSuspiciousText(input: string): {
  suspicious: boolean;
  matchedPatterns: string[];
} {
  const matchedPatterns: string[] = [];
  for (const re of PROMPT_INJECTION_PATTERNS) {
    if (re.test(input)) {
      matchedPatterns.push(re.source);
    }
  }
  return {
    suspicious: matchedPatterns.length > 0,
    matchedPatterns,
  };
}
