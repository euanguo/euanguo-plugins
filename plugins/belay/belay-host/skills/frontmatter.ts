import { parse as parseYaml } from "yaml";
import {
  type SkillAuditFinding,
  type SkillFrontmatter,
  SkillFrontmatterSchema,
} from "../../belay-core/domain/index.ts";

const MAX_FRONTMATTER_SCAN_BYTES = 64 * 1024;
const OVERSIZED_BODY_BYTES = 12 * 1024;

export interface ParsedSkillFrontmatter {
  readonly frontmatter: SkillFrontmatter | null;
  readonly frontmatterText: string;
  readonly body: string;
  readonly bodyStartLine: number;
  readonly findings: readonly SkillAuditFinding[];
}

function truncateText(value: string, maxLen = 400): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLen) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxLen - 3)}...`;
}

function makeFrontmatterError(
  fileLabel: string,
  evidence: string,
  suggestion: string,
  line = 1,
): SkillAuditFinding {
  return {
    ruleId: "missing_frontmatter",
    severity: "error",
    file: truncateText(fileLabel, 512),
    line,
    evidence: truncateText(evidence),
    suggestion: truncateText(suggestion),
  };
}

function coerceAllowedTools(
  rawValue: unknown,
  fileLabel: string,
  findings: SkillAuditFinding[],
): string[] | undefined {
  if (rawValue === undefined) {
    return undefined;
  }
  if (typeof rawValue === "string") {
    return rawValue
      .split(/\s+/u)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  if (Array.isArray(rawValue)) {
    const out: string[] = [];
    for (const item of rawValue) {
      if (typeof item !== "string" || item.trim().length === 0) {
        findings.push(
          makeFrontmatterError(
            fileLabel,
            "allowed-tools array contains a non-string or empty entry",
            "Use a space-separated string or array of non-empty tool names.",
          ),
        );
        return undefined;
      }
      out.push(item.trim());
    }
    return out;
  }
  findings.push(
    makeFrontmatterError(
      fileLabel,
      "allowed-tools must be a string or string array",
      "Set allowed-tools to a space-separated string or list of strings.",
    ),
  );
  return undefined;
}

function coerceMetadata(
  rawValue: unknown,
  fileLabel: string,
  findings: SkillAuditFinding[],
): Record<string, string> | undefined {
  if (rawValue === undefined) {
    return undefined;
  }
  if (typeof rawValue !== "object" || rawValue === null || Array.isArray(rawValue)) {
    findings.push(
      makeFrontmatterError(
        fileLabel,
        "metadata must be a flat scalar mapping",
        "Use a key/value map with string, number, or boolean values.",
      ),
    );
    return undefined;
  }
  const coerced: Record<string, string> = {};
  for (const [key, val] of Object.entries(rawValue as Record<string, unknown>)) {
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      coerced[key] = String(val);
    } else if (val === null) {
      coerced[key] = "";
    } else {
      findings.push(
        makeFrontmatterError(
          fileLabel,
          `metadata.${key} must be a scalar value`,
          "Flatten nested metadata entries into strings, numbers, or booleans.",
        ),
      );
    }
  }
  return coerced;
}

function extractFrontmatterBlock(normalized: string):
  | {
      readonly status: "found";
      readonly yamlText: string;
      readonly frontmatterText: string;
      readonly body: string;
      readonly bodyStartLine: number;
    }
  | { readonly status: "missing" }
  | { readonly status: "unclosed" } {
  if (!normalized.startsWith("---\n")) {
    return { status: "missing" };
  }
  const scanPrefix = normalized.slice(0, MAX_FRONTMATTER_SCAN_BYTES);
  const scanLimit = scanPrefix.length;
  let searchFrom = 4;
  while (searchFrom < scanLimit) {
    const idx = scanPrefix.indexOf("\n---", searchFrom);
    if (idx === -1) {
      return { status: "unclosed" };
    }
    const afterDelim = idx + 4;
    if (Buffer.byteLength(scanPrefix.slice(0, afterDelim), "utf8") > MAX_FRONTMATTER_SCAN_BYTES) {
      return { status: "unclosed" };
    }
    const nextChar = normalized[afterDelim];
    if (nextChar === "\n" || nextChar === undefined) {
      const yamlText = normalized.slice(4, idx);
      const bodyStart = nextChar === "\n" ? afterDelim + 1 : afterDelim;
      const frontmatterText = normalized.slice(0, bodyStart);
      return {
        status: "found",
        yamlText,
        frontmatterText,
        body: normalized.slice(bodyStart),
        bodyStartLine: frontmatterText.split("\n").length,
      };
    }
    searchFrom = afterDelim;
  }
  return { status: "unclosed" };
}

/**
 * Parses agentskills.io YAML frontmatter within the first 64 KB safely.
 * Disables YAML aliases, enforces unique keys, maps `allowed-tools` -> `allowedTools`,
 * coerces scalar `metadata`, and never throws `ZodError` on hostile input.
 */
export function parseSkillFrontmatter(
  rawContent: string,
  fileLabel = "SKILL.md",
): ParsedSkillFrontmatter {
  const findings: SkillAuditFinding[] = [];
  const stripped = rawContent.startsWith("\uFEFF") ? rawContent.slice(1) : rawContent;
  const normalized = stripped.replaceAll("\r\n", "\n").replaceAll("\r", "\n");

  const block = extractFrontmatterBlock(normalized);
  if (block.status === "missing") {
    findings.push({
      ruleId: "missing_frontmatter",
      severity: "warn",
      file: truncateText(fileLabel, 512),
      line: 1,
      evidence: "SKILL.md is missing leading YAML frontmatter delimiters ('---')",
      suggestion: "Add agentskills.io frontmatter with name and description fields.",
    });
    if (Buffer.byteLength(normalized, "utf8") > OVERSIZED_BODY_BYTES) {
      findings.push({
        ruleId: "oversized_body",
        severity: "warn",
        file: truncateText(fileLabel, 512),
        evidence: `SKILL.md body is ${Buffer.byteLength(normalized, "utf8")} bytes (exceeds ${OVERSIZED_BODY_BYTES})`,
        suggestion: "Move detailed documentation into references/ to keep SKILL.md concise.",
      });
    }
    return { frontmatter: null, frontmatterText: "", body: normalized, bodyStartLine: 1, findings };
  }
  if (block.status === "unclosed") {
    findings.push(
      makeFrontmatterError(
        fileLabel,
        "Frontmatter delimiter '---' is unclosed or exceeds 64 KB scan cap",
        "Close YAML frontmatter with '---' within the first 64 KB of SKILL.md.",
      ),
    );
    return { frontmatter: null, frontmatterText: "", body: normalized, bodyStartLine: 1, findings };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = parseYaml(block.yamlText, {
      maxAliasCount: 0,
      uniqueKeys: true,
      strict: true,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    findings.push(
      makeFrontmatterError(
        fileLabel,
        `Invalid YAML frontmatter: ${message}`,
        "Fix YAML syntax and remove aliases, duplicate keys, or unsafe constructs.",
      ),
    );
    return {
      frontmatter: null,
      frontmatterText: block.frontmatterText,
      body: block.body,
      bodyStartLine: block.bodyStartLine,
      findings,
    };
  }

  if (typeof parsedRaw !== "object" || parsedRaw === null || Array.isArray(parsedRaw)) {
    findings.push(
      makeFrontmatterError(
        fileLabel,
        "Frontmatter must be a YAML mapping object",
        "Define key/value fields such as name and description in frontmatter.",
      ),
    );
    return {
      frontmatter: null,
      frontmatterText: block.frontmatterText,
      body: block.body,
      bodyStartLine: block.bodyStartLine,
      findings,
    };
  }

  const record = parsedRaw as Record<string, unknown>;
  const hasKebabTools = Object.hasOwn(record, "allowed-tools");
  const hasCamelTools = Object.hasOwn(record, "allowedTools");
  if (hasKebabTools && hasCamelTools) {
    findings.push(
      makeFrontmatterError(
        fileLabel,
        "Conflicting frontmatter keys: both 'allowed-tools' and 'allowedTools' are present",
        "Use only 'allowed-tools' (agentskills.io kebab-case format).",
      ),
    );
    return {
      frontmatter: null,
      frontmatterText: block.frontmatterText,
      body: block.body,
      bodyStartLine: block.bodyStartLine,
      findings,
    };
  }

  const {
    "allowed-tools": kebabTools,
    allowedTools: camelTools,
    metadata: rawMetadata,
    ...rest
  } = record;
  const findingsBeforeCoercion = findings.length;
  const candidate: Record<string, unknown> = { ...rest };
  if (hasKebabTools) {
    const mappedTools = coerceAllowedTools(kebabTools, fileLabel, findings);
    if (mappedTools !== undefined) {
      candidate.allowedTools = mappedTools;
    }
  } else if (hasCamelTools) {
    const mappedTools = coerceAllowedTools(camelTools, fileLabel, findings);
    if (mappedTools !== undefined) {
      candidate.allowedTools = mappedTools;
    }
  }

  if (Object.hasOwn(record, "metadata")) {
    const coercedMeta = coerceMetadata(rawMetadata, fileLabel, findings);
    if (coercedMeta !== undefined) {
      candidate.metadata = coercedMeta;
    }
  }
  const coercionFailed = findings.length > findingsBeforeCoercion;

  const bodyBytes = Buffer.byteLength(block.body, "utf8");
  if (bodyBytes > OVERSIZED_BODY_BYTES) {
    findings.push({
      ruleId: "oversized_body",
      severity: "warn",
      file: truncateText(fileLabel, 512),
      evidence: `SKILL.md body is ${bodyBytes} bytes (exceeds ${OVERSIZED_BODY_BYTES})`,
      suggestion: "Move detailed documentation into references/ to keep SKILL.md concise.",
    });
  }

  if (coercionFailed) {
    return {
      frontmatter: null,
      frontmatterText: block.frontmatterText,
      body: block.body,
      bodyStartLine: block.bodyStartLine,
      findings,
    };
  }

  const validated = SkillFrontmatterSchema.safeParse(candidate);
  if (!validated.success) {
    const summary = validated.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    findings.push(
      makeFrontmatterError(
        fileLabel,
        `Invalid frontmatter fields: ${summary}`,
        "Match the agentskills.io frontmatter schema (lowercase name, description, valid fields).",
      ),
    );
    return {
      frontmatter: null,
      frontmatterText: block.frontmatterText,
      body: block.body,
      bodyStartLine: block.bodyStartLine,
      findings,
    };
  }

  return {
    frontmatter: validated.data,
    frontmatterText: block.frontmatterText,
    body: block.body,
    bodyStartLine: block.bodyStartLine,
    findings,
  };
}
