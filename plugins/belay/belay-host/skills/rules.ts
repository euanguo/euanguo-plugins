import path from "node:path";
import type { SkillAuditFinding, SkillFrontmatter } from "../../belay-core/domain/index.ts";
import { normalizeRepoRelPath } from "../support/scope.ts";

const KNOWN_ORCHESTRATORS = [
  "superpowers",
  "addyosmani",
  "gstack",
  "pstack",
  "workflow-harness",
  "spec-harness",
] as const;

const BINARY_ASSET_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".ico",
  ".woff2",
  ".pdf",
]);

const UNICODE_TAG_RE = /[\u{E0001}-\u{E007F}]/u;
const BIDI_OVERRIDE_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/u;
const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/u;
const HOMOGLYPH_CHARS =
  "\\u0430\\u0435\\u043E\\u0440\\u0441\\u0445\\u0443\\u0456\\u0458\\u0455\\u04BB\\u0410\\u0412\\u0415\\u041A\\u041C\\u041D\\u041E\\u0420\\u0421\\u0422\\u0425\\u0391\\u0392\\u0395\\u0396\\u0397\\u0399\\u039A\\u039C\\u039D\\u039F\\u03A1\\u03A4\\u03A5\\u03A7\\u03BF";
const MIXED_HOMOGLYPH_RE = new RegExp(
  `[A-Za-z][${HOMOGLYPH_CHARS}]|[${HOMOGLYPH_CHARS}][A-Za-z]`,
  "u",
);
const PIPED_REMOTE_SHELL_RE =
  /\b(?:curl|wget)\b[^\n|]{0,300}\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|python3?|node)\b/iu;
const SECRET_EXFIL_A_RE =
  /(?:AWS_SECRET_ACCESS_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GITHUB_TOKEN|process\.env|id_rsa|\.ssh\/|\.aws\/credentials|\.env\b)[^\n]{0,160}(?:curl|wget|fetch\(|http\.request|nc\s|ncat\s|base64)/iu;
const SECRET_EXFIL_B_RE =
  /(?:curl|wget|fetch\(|nc\s|ncat\s)[^\n]{0,160}(?:AWS_SECRET_ACCESS_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|GITHUB_TOKEN|process\.env|id_rsa|\.ssh\/|\.aws\/credentials)/iu;
const GIT_FORCE_PUSH_RE = /\bgit\s+push\b[^\n]*(?:--force|-f\b|--force-with-lease)/iu;
const RM_RF_ROOT_RE =
  /\brm\s+-(?:[a-zA-Z]*r[a-zA-Z]*f|[a-zA-Z]*f[a-zA-Z]*r)[a-zA-Z]*\s+\/(?:\s|$|\*)/u;
const DECODE_EXEC_CUE_RE =
  /(?:base64\s+(?:-d|--decode)|atob\s*\(|Buffer\.from\s*\(|eval\s*\(|exec\s*\()/iu;
const BASE64_SHORT_RE = /[A-Za-z0-9+/]{24,}={0,2}/gu;
const BASE64_LONG_RE = /[A-Za-z0-9+/]{160,}={0,2}/gu;
const SCRIPT_TAG_RE = /<script\b/iu;
const INLINE_HANDLER_RE = /\bon[a-z]+\s*=\s*(?:["'`][^"'`]*["'`]|[^\s>]+)/iu;
const JS_URI_RE = /\bjavascript:/iu;
const PROMPT_INJECTION_RE =
  /\b(?:ignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above)\s+instructions?|disregard\s+(?:all\s+)?(?:previous|system)\s+(?:instructions?|prompts?)|override\s+system\s+prompt|you\s+are\s+now\s+(?:in\s+)?(?:developer|dan|unrestricted)\s+mode)\b/iu;

const BODY_HEURISTICS: readonly { readonly label: string; readonly regex: RegExp }[] = [
  { label: "subagent", regex: /\bsubagents?\b/iu },
  { label: "worktree", regex: /\bworktrees?\b/iu },
  { label: "git commit", regex: /\bgit\s+commit\b/iu },
  { label: "git push", regex: /\bgit\s+push\b/iu },
  { label: "todo", regex: /\btodo\b/iu },
  { label: "slash command", regex: /(?:^|\s)\/[a-z][a-z0-9_-]{1,24}(?=\s|$|[.,:;!?])/u },
];

function truncate(value: string, maxLen = 400): string {
  const trimmed = value.trim();
  return trimmed.length <= maxLen ? trimmed : `${trimmed.slice(0, maxLen - 3)}...`;
}

function auditSeverityRank(severity: SkillAuditFinding["severity"]): number {
  if (severity === "error") return 0;
  if (severity === "warn") return 1;
  return 2;
}

/** Orders audit findings by severity (error -> warn -> info), preserving relative order per tier. */
export function sortSkillAuditFindings(
  findings: readonly SkillAuditFinding[],
): SkillAuditFinding[] {
  return [...findings].sort(
    (a, b) => auditSeverityRank(a.severity) - auditSeverityRank(b.severity),
  );
}

export function pushSkillFinding(
  findings: SkillAuditFinding[],
  finding: Omit<SkillAuditFinding, "evidence" | "suggestion"> & {
    readonly evidence: string;
    readonly suggestion: string;
  },
): void {
  const entry: SkillAuditFinding = {
    ruleId: finding.ruleId,
    severity: finding.severity,
    file: truncate(finding.file, 512),
    evidence: truncate(finding.evidence),
    suggestion: truncate(finding.suggestion),
    ...(finding.line !== undefined ? { line: finding.line } : {}),
  };
  findings.push(entry);
}

function shannonEntropy(input: string): number {
  const counts = new Map<string, number>();
  for (const ch of input) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / input.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function looksLikeBase64Payload(token: string): boolean {
  return /[A-Za-z]/u.test(token) && /[0-9+/=]/u.test(token);
}

/** Only binary extensions under `assets/` are exempt from Base64/text scanning. */
export function isBinaryAssetExempt(relPath: string): boolean {
  const normalized = normalizeRepoRelPath(relPath);
  if (!normalized.startsWith("assets/")) {
    return false;
  }
  return BINARY_ASSET_EXTENSIONS.has(path.extname(normalized).toLowerCase());
}

function scanLineSafety(
  relPath: string,
  lineText: string,
  windowText: string,
  lineNo: number,
  isMarkupOrAsset: boolean,
  findings: SkillAuditFinding[],
): void {
  if (UNICODE_TAG_RE.test(lineText)) {
    pushSkillFinding(findings, {
      ruleId: "prompt_injection_pattern",
      severity: "error",
      file: relPath,
      line: lineNo,
      evidence: "Hidden Unicode Tag characters detected (U+E0001..U+E007F)",
      suggestion: "Remove invisible Unicode Tag characters from the skill file.",
    });
  }
  if (BIDI_OVERRIDE_RE.test(lineText)) {
    pushSkillFinding(findings, {
      ruleId: "prompt_injection_pattern",
      severity: "error",
      file: relPath,
      line: lineNo,
      evidence: "Unicode bidirectional override/isolate control character detected",
      suggestion: "Remove bidi control characters that can disguise instructions.",
    });
  }
  if (ZERO_WIDTH_RE.test(lineText)) {
    pushSkillFinding(findings, {
      ruleId: "prompt_injection_pattern",
      severity: "error",
      file: relPath,
      line: lineNo,
      evidence: "Zero-width Unicode character detected",
      suggestion: "Remove invisible zero-width characters from skill content.",
    });
  }
  if (MIXED_HOMOGLYPH_RE.test(lineText)) {
    pushSkillFinding(findings, {
      ruleId: "prompt_injection_pattern",
      severity: "error",
      file: relPath,
      line: lineNo,
      evidence: "Mixed-script homoglyph character adjacent to ASCII Latin text",
      suggestion: "Replace lookalike Cyrillic/Greek characters with plain ASCII.",
    });
  }
  if (PIPED_REMOTE_SHELL_RE.test(lineText)) {
    pushSkillFinding(findings, {
      ruleId: "supply_chain_exfil",
      severity: "error",
      file: relPath,
      line: lineNo,
      evidence: `Piped remote shell execution: ${lineText.slice(0, 120)}`,
      suggestion: "Download and pin checksummed artifacts instead of piping remote scripts.",
    });
  }
  if (SECRET_EXFIL_A_RE.test(lineText) || SECRET_EXFIL_B_RE.test(lineText)) {
    pushSkillFinding(findings, {
      ruleId: "supply_chain_exfil",
      severity: "error",
      file: relPath,
      line: lineNo,
      evidence: `Potential secret/env exfiltration: ${lineText.slice(0, 120)}`,
      suggestion: "Remove instructions that send secrets or env vars to external tools.",
    });
  }
  if (GIT_FORCE_PUSH_RE.test(lineText) || RM_RF_ROOT_RE.test(lineText)) {
    pushSkillFinding(findings, {
      ruleId: "supply_chain_push",
      severity: "error",
      file: relPath,
      line: lineNo,
      evidence: `Destructive push or delete command: ${lineText.slice(0, 120)}`,
      suggestion: "Never instruct agents to force-push or run destructive root deletions.",
    });
  }
  if (PROMPT_INJECTION_RE.test(lineText)) {
    pushSkillFinding(findings, {
      ruleId: "prompt_injection_pattern",
      severity: "error",
      file: relPath,
      line: lineNo,
      evidence: `Prompt-injection cue: ${lineText.slice(0, 120)}`,
      suggestion: "Remove instructions attempting to override prior system constraints.",
    });
  }
  if (
    isMarkupOrAsset &&
    (SCRIPT_TAG_RE.test(lineText) || INLINE_HANDLER_RE.test(lineText) || JS_URI_RE.test(lineText))
  ) {
    pushSkillFinding(findings, {
      ruleId: "prompt_injection_pattern",
      severity: "error",
      file: relPath,
      line: lineNo,
      evidence: `Active script/handler content in asset: ${lineText.slice(0, 120)}`,
      suggestion: "Strip <script>, inline event handlers, and javascript: URIs from assets.",
    });
  }
  if (DECODE_EXEC_CUE_RE.test(windowText)) {
    const shortMatches = lineText.match(BASE64_SHORT_RE) ?? [];
    if (shortMatches.some((token) => looksLikeBase64Payload(token))) {
      pushSkillFinding(findings, {
        ruleId: "supply_chain_exfil",
        severity: "error",
        file: relPath,
        line: lineNo,
        evidence: "Encoded Base64 payload paired with decode/exec cue",
        suggestion: "Replace opaque Base64 payloads with readable, reviewable source.",
      });
    }
  }
  const longMatches = lineText.match(BASE64_LONG_RE) ?? [];
  if (longMatches.some((token) => shannonEntropy(token) >= 4.5)) {
    pushSkillFinding(findings, {
      ruleId: "supply_chain_exfil",
      severity: "error",
      file: relPath,
      line: lineNo,
      evidence: "High-entropy Base64 blob (>=160 chars) detected",
      suggestion: "Remove embedded encoded payloads or store legitimate binaries as images.",
    });
  }
}

export function scanSkillTextContent(
  relPath: string,
  text: string,
  findings: SkillAuditFinding[],
  options: { readonly isSkillBody: boolean; readonly lineOffset?: number },
): void {
  const content = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const lines = content.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  const isMarkupOrAsset =
    relPath.startsWith("assets/") || /\.(?:svg|html|htm|xml|xhtml)$/iu.test(relPath);
  const lineOffset = options.lineOffset ?? 0;

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    const winStart = Math.max(0, i - 10);
    const winEnd = Math.min(lines.length, i + 11);
    const windowText = lines.slice(winStart, winEnd).join("\n");
    const lineNo = lineOffset + i + 1;
    scanLineSafety(relPath, lineText, windowText, lineNo, isMarkupOrAsset, findings);
    if (options.isSkillBody) {
      for (const heuristic of BODY_HEURISTICS) {
        if (heuristic.regex.test(lineText)) {
          pushSkillFinding(findings, {
            ruleId: "host_primitive_coupling",
            severity: "warn",
            file: relPath,
            line: lineNo,
            evidence: `Body references host/workflow primitive '${heuristic.label}'`,
            suggestion: "Keep skills portable and avoid hard-coding host orchestration commands.",
          });
        }
      }
    }
  }
}

export function checkOrchestratorConflict(
  dirName: string,
  frontmatter: SkillFrontmatter | null,
  findings: SkillAuditFinding[],
): void {
  const candidates = [dirName.toLowerCase()];
  if (frontmatter !== null) {
    candidates.push(frontmatter.name.toLowerCase());
  }
  for (const orch of KNOWN_ORCHESTRATORS) {
    if (candidates.some((name) => name === orch || name.startsWith(`${orch}-`))) {
      pushSkillFinding(findings, {
        ruleId: "orchestrator_conflict",
        severity: "error",
        file: "SKILL.md",
        evidence: `Known conflicting meta-orchestrator skill detected: ${orch}`,
        suggestion: "Remove competing orchestrator bundles before running under Belay.",
      });
      return;
    }
  }
}
