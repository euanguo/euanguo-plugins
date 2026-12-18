import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CapabilityProfileSchema, type CapabilityProfile, type ModelCandidate } from "../lib/domain-types.ts";
import { ProjectPolicySchema, type GateCommands, type ProjectPolicy } from "../lib/policy.ts";
import type { WorkflowSqliteStore } from "./store-sqlite.ts";

/**
 * Read-only asset migration from the legacy `spec-harness` plugin (M3). The
 * source DB opens `readOnly: true` and is never written. Stage cascades become
 * capability profiles; project gates and anti-goodhart globs become a project
 * policy overlay merged monotonically with what the project already carries.
 * `dryRun` (the default) computes the same result and writes nothing. Holdouts
 * are JSON files under `<hostDataDir>/spec-harness/holdouts/<projectKey>/`, so
 * the sidecar directories next to the DB are probed; inline-script slots that
 * need the legacy `$HOLDOUT_SCRIPT` runner are reported, not imported.
 */
export interface SpecHarnessProfilePreview { readonly id: string; readonly label: string; readonly candidates: readonly string[] }
export interface SpecHarnessPolicyPreview {
  readonly projectId: string; readonly fast: readonly string[]; readonly milestone: readonly string[];
  readonly holdout: readonly string[]; readonly protectedGlobs: readonly string[];
}
export interface SpecHarnessMigrationResult {
  readonly dryRun: boolean; readonly sourceFound: boolean;
  readonly importedProfiles: readonly SpecHarnessProfilePreview[];
  readonly importedPolicies: readonly SpecHarnessPolicyPreview[];
  readonly importedHoldoutsCount: number; readonly warnings: readonly string[];
}
export interface SpecHarnessMigrationOptions {
  readonly specHarnessDbPath?: string | undefined; readonly projectKey?: string | undefined;
  readonly dryRun?: boolean | undefined;
}
export interface SpecHarnessMigrationDeps { readonly store: WorkflowSqliteStore }

/** spec-harness stage → workflow-harness profile id. `preflight` has no peer. */
const STAGE_PROFILES: Readonly<Record<string, string>> = {
  worker: "coder_fast", worker_strong: "coder_strong",
  diff_review: "reviewer_strong", spec_review: "reviewer_strong", plan: "planner",
};
const STAGE_LABELS: Readonly<Record<string, string>> = {
  coder_fast: "Fast coder (imported)", coder_strong: "Strong coder (imported)",
  reviewer_strong: "Strong reviewer (imported)", planner: "Wave planner (imported)",
};
const REASONING = new Set(["none", "low", "medium", "high", "xhigh", "max"]);
const MAX_CANDIDATES = 12, MAX_COMMANDS = 32, MAX_GLOBS = 256, MAX_WARNING = 2_000;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}
function readJson(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try { return asRecord(JSON.parse(raw)); } catch { return null; }
}
function dedupe(values: readonly string[]): string[] { return [...new Set(values)]; }
function sanitizeId(raw: string): string { return raw.replace(/[^a-zA-Z0-9._-]/gu, "_").slice(0, 64) || "slot"; }
function candidateOf(raw: unknown): ModelCandidate | null {
  const record = asRecord(raw);
  if (!record || record["enabled"] === false) return null;
  const providerId = typeof record["providerId"] === "string" ? record["providerId"].trim() : "";
  const model = typeof record["model"] === "string" ? record["model"].trim() : "";
  if (!providerId || !model) return null;
  const level = typeof record["reasoningLevel"] === "string" ? record["reasoningLevel"].trim() : "";
  return {
    providerId: providerId.slice(0, 120), model: model.slice(0, 200),
    ...(REASONING.has(level) ? { reasoningLevel: level as ModelCandidate["reasoningLevel"] } : {}),
  };
}
function dedupeCandidates(candidates: readonly ModelCandidate[]): ModelCandidate[] {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = `${candidate.providerId}\u0000${candidate.model}\u0000${candidate.reasoningLevel ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}
function cascadeOf(raw: unknown): ModelCandidate[] {
  if (!Array.isArray(raw)) return [];
  return dedupeCandidates(raw.map(candidateOf).filter((entry): entry is ModelCandidate => entry !== null));
}
/** Enabled commands from a spec-harness `gateCommand[]`, with honest caveats. */
function gateCommandsOf(raw: unknown, label: string, warnings: string[]): string[] {
  if (!Array.isArray(raw)) return [];
  const commands: string[] = [];
  for (const entry of raw) {
    const record = asRecord(entry);
    if (!record || record["enabled"] === false) continue;
    const command = typeof record["command"] === "string" ? record["command"].trim() : "";
    if (!command) continue;
    const name = String(record["name"] ?? record["id"] ?? "gate");
    if (record["required"] === false) warnings.push(`${label}: gate "${name}" was optional in spec-harness and is imported as required.`);
    if (typeof record["cwdRelative"] === "string" && record["cwdRelative"].trim() !== "") {
      warnings.push(`${label}: gate "${name}" ran in "${record["cwdRelative"]}"; its command is imported as-is and workflow gates run at the repository root.`);
    }
    commands.push(command.slice(0, 1_000));
  }
  return dedupe(commands).slice(0, MAX_COMMANDS);
}
function globsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
    .map((entry) => entry.trim().slice(0, 512)).slice(0, MAX_GLOBS);
}
function holdoutCommandsOf(dbDir: string, projectKey: string, warnings: string[]): string[] {
  const key = sanitizeId(projectKey);
  const dir = [path.join(dbDir, "holdouts", key), path.join(dbDir, "spec-harness", "holdouts", key),
    path.join(dbDir, "host-data", "spec-harness", "holdouts", key)].find((entry) => existsSync(entry));
  if (dir === undefined) return [];
  const commands: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith(".json")) continue;
    try {
      const slot = asRecord(JSON.parse(readFileSync(path.join(dir, name), "utf8")));
      if (!slot || slot["enabled"] === false) continue;
      const command = typeof slot["command"] === "string" ? slot["command"].trim() : "";
      const script = typeof slot["scriptContent"] === "string" ? slot["scriptContent"].trim() : "";
      if (script !== "") warnings.push(`holdout "${String(slot["id"] ?? name)}" carries an inline script the legacy runner injected as $HOLDOUT_SCRIPT; it is not imported.`);
      else if (command) commands.push(command.slice(0, 1_000));
    } catch { warnings.push(`holdout file ${name} is not readable JSON and was skipped.`); }
  }
  return dedupe(commands).slice(0, MAX_COMMANDS);
}
function warningsOf(warnings: readonly string[]): string[] {
  return dedupe(warnings.map((warning) => warning.slice(0, MAX_WARNING))).slice(0, 64);
}
/** Read the source, resolve the diff, and write only when `dryRun === false`. */
export function importSpecHarnessAssets(
  deps: SpecHarnessMigrationDeps,
  options: SpecHarnessMigrationOptions = {},
): SpecHarnessMigrationResult {
  const dryRun = options.dryRun !== false;
  const warnings: string[] = [];
  const dbPath = options.specHarnessDbPath?.trim() ?? "";
  if (!dbPath || !existsSync(dbPath)) {
    return { dryRun, sourceFound: false, importedProfiles: [], importedPolicies: [], importedHoldoutsCount: 0,
      warnings: [dbPath ? `spec-harness database not found at ${dbPath}.` : "spec-harness database path is required for a real migration."] };
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let settings: Record<string, unknown> | null = null;
  let projects: readonly Record<string, unknown>[] = [];
  try {
    const rows = db.prepare("SELECT settings_json FROM sh_settings WHERE id = 1").all() as { settings_json?: unknown }[];
    settings = readJson(rows[0]?.settings_json);
    if (settings === null) warnings.push("sh_settings has no parsable settings row; cascades are not imported.");
    projects = db.prepare("SELECT project_key, bb_project_id, config_json FROM sh_projects").all() as Record<string, unknown>[];
  } catch (error) { warnings.push(`spec-harness schema could not be read (${error instanceof Error ? error.message : String(error)}).`); }
  finally { db.close(); }
  const filtered = projects.filter((row) => options.projectKey === undefined
    || row["bb_project_id"] === options.projectKey || row["project_key"] === options.projectKey);
  if (options.projectKey !== undefined && filtered.length === 0) warnings.push(`project "${options.projectKey}" is not registered in the spec-harness database.`);
  const externalSpecsBaseDir = typeof settings?.["externalSpecsBaseDir"] === "string"
    ? settings["externalSpecsBaseDir"].trim() : "";
  if (externalSpecsBaseDir !== "") warnings.push(`spec-harness externalSpecsBaseDir "${externalSpecsBaseDir}" is host-owned in workflow-harness (the external root stays under the host data directory), so it is not copied into a project policy.`);
  const globalGlobs = globsOf(asRecord(settings?.["antiGoodhart"])?.["protectedGlobs"]);
  const cascades = asRecord(settings?.["cascades"]) ?? {};
  const importedProfiles: { id: string; label: string; candidates: string[] }[] = [];
  const profileWrite: CapabilityProfile[] = [];
  for (const [stage, profileId] of Object.entries(STAGE_PROFILES)) {
    const imported = cascadeOf(cascades[stage]);
    if (imported.length === 0 || importedProfiles.some((preview) => preview.id === profileId)) continue;
    const existing = CapabilityProfileSchema.safeParse(deps.store.getConfigSync(`profile:${profileId}`));
    const prior = existing.success ? existing.data : null;
    const profile = CapabilityProfileSchema.parse({
      ...(prior ?? { label: STAGE_LABELS[profileId] ?? profileId, skills: [] }), id: profileId,
      modelCascade: dedupeCandidates([...imported, ...(prior?.modelCascade ?? [])]).slice(0, MAX_CANDIDATES),
    });
    profileWrite.push(profile);
    importedProfiles.push({ id: profile.id, label: profile.label,
      candidates: profile.modelCascade.map((entry) => `${entry.providerId}:${entry.model}`) });
  }
  const unmapped = Object.keys(cascades).filter((stage) =>
    STAGE_PROFILES[stage] === undefined && cascadeOf(cascades[stage]).length > 0);
  if (unmapped.length > 0) warnings.push(`stages ${unmapped.join(", ")} have no workflow-harness profile peer and were skipped.`);
  const importedPolicies: SpecHarnessPolicyPreview[] = [];
  const policyWrite: { projectId: string; policy: ProjectPolicy }[] = [];
  let importedHoldoutsCount = 0;
  for (const row of filtered) {
    const projectKey = typeof row["project_key"] === "string" ? row["project_key"] : "";
    if (!projectKey) continue;
    const bbProjectId = typeof row["bb_project_id"] === "string" ? row["bb_project_id"].trim() : "";
    const projectId = (bbProjectId || projectKey).slice(0, 120);
    const config = readJson(row["config_json"]) ?? {};
    const label = `project ${projectKey}`;
    const protectedGlobs = dedupe([...globalGlobs, ...globsOf(asRecord(config["antiGoodhartOverride"])?.["protectedGlobs"])]).slice(0, MAX_GLOBS);
    const holdout = holdoutCommandsOf(path.dirname(dbPath), projectKey, warnings);
    importedHoldoutsCount += holdout.length;
    const existing = ProjectPolicySchema.safeParse(deps.store.getConfigSync(`policy:project:${projectId}`));
    const base: ProjectPolicy = existing.success ? existing.data : {};
    const gates: GateCommands = { ...(base.gates ?? {}) };
    const tiers = [["fast", gateCommandsOf(config["fastGates"], `${label} fast`, warnings)],
      ["milestone", gateCommandsOf(config["milestoneGates"], `${label} milestone`, warnings)], ["holdout", holdout]] as const;
    for (const [tier, list] of tiers) if (list.length > 0) gates[tier] = dedupe([...(gates[tier] ?? []), ...list]).slice(0, MAX_COMMANDS);
    const globs = dedupe([...(base.protectedGlobs ?? []), ...protectedGlobs]).slice(0, MAX_GLOBS);
    const policy = ProjectPolicySchema.parse({ ...base, ...(Object.keys(gates).length > 0 ? { gates } : {}),
      ...(globs.length > 0 ? { protectedGlobs: globs } : {}) });
    policyWrite.push({ projectId, policy });
    importedPolicies.push({ projectId, fast: policy.gates?.fast ?? [], milestone: policy.gates?.milestone ?? [],
      holdout: policy.gates?.holdout ?? [], protectedGlobs: policy.protectedGlobs ?? [] });
  }
  if (!dryRun) {
    const raw = deps.store.getConfigSync("broker.profile_ids");
    const ids = Array.isArray(raw) ? raw.filter((entry): entry is string => typeof entry === "string") : [];
    for (const profile of profileWrite) deps.store.setConfigSync(`profile:${profile.id}`, profile);
    const added = profileWrite.map((profile) => profile.id).filter((id) => !ids.includes(id));
    if (added.length > 0) deps.store.setConfigSync("broker.profile_ids", [...ids, ...added].slice(0, 64));
    for (const entry of policyWrite) deps.store.setConfigSync(`policy:project:${entry.projectId}`, entry.policy);
  }
  return { dryRun, sourceFound: true, importedProfiles, importedPolicies, importedHoldoutsCount, warnings: warningsOf(warnings) };
}
