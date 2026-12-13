export interface SensitiveFinding {
  readonly kind: "private_key" | "api_token" | "password" | "payment_card" | "government_id";
  readonly snippet: string;
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (Number.isNaN(digit)) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function detectSensitiveContent(text: string): SensitiveFinding[] {
  const findings: SensitiveFinding[] = [];
  if (/-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/u.test(text)) {
    findings.push({ kind: "private_key", snippet: "PRIVATE KEY" });
  }

  const tokenMatches = text.match(
    /\b(?:sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{12,})\b/gu,
  );
  if (tokenMatches) {
    for (const m of tokenMatches.slice(0, 3)) {
      findings.push({ kind: "api_token", snippet: `${m.slice(0, 6)}…` });
    }
  }

  if (
    /(?:password|passwd|pwd|api[_-]?key|secret[_-]?key|access[_-]?token|密码|口令)\s*[:=]\s*["']?[^\s"']{6,}/iu.test(
      text,
    )
  ) {
    findings.push({ kind: "password", snippet: "credential assignment" });
  }

  const cardCandidates = text.match(/\b(?:\d[ -]?){13,19}\b/gu) ?? [];
  for (const raw of cardCandidates) {
    const digits = raw.replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) {
      findings.push({
        kind: "payment_card",
        snippet: `****${digits.slice(-4)}`,
      });
      break;
    }
  }

  if (/\b\d{3}-\d{2}-\d{4}\b/u.test(text)) {
    findings.push({ kind: "government_id", snippet: "***-**-****" });
  }

  return findings;
}

const LOCAL_ONLY_KEYWORDS = [
  "address",
  "street",
  "apartment",
  "zip code",
  "postal code",
  "home address",
  "hospital",
  "clinic",
  "diagnosis",
  "medication",
  "prescription",
  "allergy",
  "blood type",
  "住址",
  "地址",
  "门牌",
  "小区",
  "医院",
  "诊断",
  "病历",
  "过敏",
  "体检",
  "处方",
];

export function classifyLocalOnlyMemory(text: string): boolean {
  const lower = text.toLowerCase();
  return LOCAL_ONLY_KEYWORDS.some((kw) => lower.includes(kw));
}
