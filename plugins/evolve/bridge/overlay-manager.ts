import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RuleOverlayDto, SkillItemDto } from "../lib/schemas/evolve.ts";
import { commitExternalRootChanges, getExternalRepoHead } from "./external-root.ts";
import type { UpstreamCoreBundle } from "./upstream-loader.ts";

function overlaysJsonPath(evolveRoot: string): string {
  return path.join(evolveRoot, "overlays", "rules.json");
}

function overlaysMarkdownPath(evolveRoot: string): string {
  return path.join(evolveRoot, "overlays", "RULES_OVERLAY.md");
}

export function readRuleOverlays(evolveRoot: string): RuleOverlayDto[] {
  const filePath = overlaysJsonPath(evolveRoot);
  if (!existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return (parsed as RuleOverlayDto[]).sort(
      (a, b) => b.priority - a.priority || b.updatedAt - a.updatedAt,
    );
  } catch {
    return [];
  }
}

function renderOverlaysMarkdown(overlays: readonly RuleOverlayDto[]): string {
  const enabled = overlays.filter((item) => item.enabled);
  if (enabled.length === 0) {
    return "# Project Rule Overlays\n\nNo active rule overlays.\n";
  }
  const sections = enabled.map((item, idx) => {
    const scopeLine =
      item.scopePaths.length > 0 ? `\nScope: \`${item.scopePaths.join("`, `")}\`\n` : "\n";
    return `## ${idx + 1}. ${item.title} (priority ${item.priority})${scopeLine}\n${item.content.trim()}\n`;
  });
  return `# Project Rule Overlays\n\n${sections.join("\n")}`;
}

export function writeRuleOverlays(
  evolveRoot: string,
  overlays: readonly RuleOverlayDto[],
  commitMessage: string,
): { readonly overlays: RuleOverlayDto[]; readonly commit: string } {
  mkdirSync(path.join(evolveRoot, "overlays"), { recursive: true });
  const sorted = [...overlays].sort(
    (a, b) => b.priority - a.priority || b.updatedAt - a.updatedAt,
  );
  writeFileSync(overlaysJsonPath(evolveRoot), `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
  writeFileSync(overlaysMarkdownPath(evolveRoot), renderOverlaysMarkdown(sorted), "utf8");
  const commit = commitExternalRootChanges(evolveRoot, commitMessage);
  return { overlays: sorted, commit };
}

export function upsertRuleOverlay(
  evolveRoot: string,
  input: {
    readonly id?: string;
    readonly title: string;
    readonly content: string;
    readonly enabled?: boolean;
    readonly priority?: number;
    readonly scopePaths?: string[];
    readonly sourceCandidateId?: string | null;
  },
): { readonly overlays: RuleOverlayDto[]; readonly item: RuleOverlayDto; readonly commit: string } {
  const current = readRuleOverlays(evolveRoot);
  const now = Date.now();
  const id = input.id?.trim() || `ovl_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const existing = current.find((item) => item.id === id);

  const item: RuleOverlayDto = {
    id,
    title: input.title.trim(),
    content: input.content.trim(),
    enabled: input.enabled ?? existing?.enabled ?? true,
    priority: input.priority ?? existing?.priority ?? 50,
    scopePaths: input.scopePaths ?? existing?.scopePaths ?? [],
    sourceCandidateId: input.sourceCandidateId ?? existing?.sourceCandidateId ?? null,
    updatedAt: now,
  };

  const next = existing
    ? current.map((row) => (row.id === id ? item : row))
    : [...current, item];
  const saved = writeRuleOverlays(
    evolveRoot,
    next,
    `${existing ? "update" : "add"} rule overlay: ${item.title}`,
  );
  return { overlays: saved.overlays, item, commit: saved.commit };
}

export function removeRuleOverlay(
  evolveRoot: string,
  id: string,
): { readonly overlays: RuleOverlayDto[]; readonly deleted: boolean; readonly commit: string | null } {
  const current = readRuleOverlays(evolveRoot);
  const next = current.filter((item) => item.id !== id);
  if (next.length === current.length) {
    return { overlays: current, deleted: false, commit: null };
  }
  const saved = writeRuleOverlays(evolveRoot, next, `remove rule overlay: ${id}`);
  return { overlays: saved.overlays, deleted: true, commit: saved.commit };
}

function parseFrontmatterField(markdown: string, key: string): string | null {
  const header = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(markdown);
  if (!header?.[1]) return null;
  const line = new RegExp(`^${key}:\\s*(.+)$`, "mu").exec(header[1]);
  if (!line?.[1]) return null;
  const raw = line[1].trim();
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed === "string") {
        return parsed;
      }
    } catch {
      // Fall back to outer-quote trimming if value is not JSON string syntax.
    }
  }
  return raw.replace(/^["']|["']$/gu, "");
}

export function listSkillsFromDirectories(args: {
  readonly pluginRoot: string;
  readonly evolveRoot: string | null;
  readonly upstream: UpstreamCoreBundle;
}): SkillItemDto[] {
  const items: SkillItemDto[] = [];
  const headCommit = args.evolveRoot ? getExternalRepoHead(args.evolveRoot) : null;

  const readSkillDir = (
    dirPath: string,
    source: SkillItemDto["source"],
  ) => {
    if (!existsSync(dirPath)) return;
    const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(dirPath, entry.name, "SKILL.md");
      if (!existsSync(skillFile)) continue;
      const md = readFileSync(skillFile, "utf8");
      const name = parseFrontmatterField(md, "name") ?? entry.name;
      const description = parseFrontmatterField(md, "description") ?? "";
      const disableModelInvocation =
        parseFrontmatterField(md, "disable-model-invocation") === "true";

      let boundCommit = headCommit;
      if (
        args.evolveRoot &&
        source === "upstream-bundled" &&
        args.upstream.workflowSkills
      ) {
        try {
          const bound = args.upstream.workflowSkills.bindWorkflowSkill(
            args.evolveRoot,
            name,
          );
          boundCommit = bound.commit;
        } catch {
          // Some skills (e.g., non-orchestrate steps or custom skills) may not map directly to bindWorkflowSkill commands.
        }
      }

      items.push({
        id: name,
        name,
        description,
        source,
        packagePath: skillFile,
        boundCommit,
        disableModelInvocation,
      });
    }
  };

  readSkillDir(path.join(args.pluginRoot, "skills"), "plugin-native");
  readSkillDir(path.join(args.upstream.activeVendorRoot, "skills"), "upstream-bundled");
  return items;
}
