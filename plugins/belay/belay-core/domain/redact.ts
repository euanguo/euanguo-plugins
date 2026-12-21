/**
 * Pure secret redaction and prompt-data escaping helpers.
 * Zero Node.js builtins so domain/kernel/core can share them.
 */

const PEM_PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gu;
const PEM_PRIVATE_KEY_UNCLOSED_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/gu;
const SEAT_TOKEN_ASSIGN_RE =
  /\b(BELAY_(?:SEAT_)?[A-Z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD)(?:_FILE)?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;"']+)/giu;
const BELAY_TOKEN_LITERAL_RE = /\bBELAY_[A-Z0-9_]*TOKEN[A-Z0-9_-]{8,}\b/gu;
const URL_BASIC_AUTH_RE = /(\bhttps?:\/\/)([^/\s:@]+):([^/\s@]+)@/giu;
const BEARER_TOKEN_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/giu;
const STRIPE_KEY_RE = /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/gu;
const SK_API_KEY_RE = /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/gu;
const GITHUB_TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/gu;
const GITLAB_TOKEN_RE = /\bglpat-[A-Za-z0-9_-]{16,}\b/gu;
const AWS_ACCESS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/gu;
const SLACK_TOKEN_RE = /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gu;
const NPM_TOKEN_RE = /\bnpm_[A-Za-z0-9]{16,}\b/gu;

/** Masks common secrets (PEM private keys, Bearer tokens, provider tokens, basic-auth URLs). */
export function redactSecrets(text: string): string {
  return text
    .replace(PEM_PRIVATE_KEY_BLOCK_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(PEM_PRIVATE_KEY_UNCLOSED_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(SEAT_TOKEN_ASSIGN_RE, "$1[REDACTED]")
    .replace(BELAY_TOKEN_LITERAL_RE, "[REDACTED_TOKEN]")
    .replace(URL_BASIC_AUTH_RE, "$1[REDACTED]@")
    .replace(BEARER_TOKEN_RE, "$1[REDACTED]")
    .replace(STRIPE_KEY_RE, "[REDACTED_API_KEY]")
    .replace(SK_API_KEY_RE, "[REDACTED_API_KEY]")
    .replace(GITHUB_TOKEN_RE, "[REDACTED_TOKEN]")
    .replace(GITLAB_TOKEN_RE, "[REDACTED_TOKEN]")
    .replace(AWS_ACCESS_KEY_RE, "[REDACTED_TOKEN]")
    .replace(SLACK_TOKEN_RE, "[REDACTED_TOKEN]")
    .replace(NPM_TOKEN_RE, "[REDACTED_TOKEN]");
}

/**
 * Escapes XML closing tags (`</` -> `<\/`) and folds unsafe ASCII control
 * characters (preserving `\n` and `\t`) so untrusted data cannot break prompt tags.
 */
function foldControlChars(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const ch = text.charAt(index);
    if (code === 9 || code === 10) {
      out += ch;
      continue;
    }
    if (code < 32 || code === 127) {
      if (!out.endsWith(" ")) out += " ";
      continue;
    }
    out += ch;
  }
  return out;
}

export function escapePromptData(text: string): string {
  const normalized = text.replace(/\r\n?/gu, "\n");
  return foldControlChars(normalized).replace(/<\//gu, "<\\/");
}
