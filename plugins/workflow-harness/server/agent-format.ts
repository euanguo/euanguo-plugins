import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { z } from "zod";
import type { WORKFLOW_ACTIONS } from "../lib/contracts.ts";
import { nodeSkills, nodeWorkspaceMode } from "../lib/graph-ir.ts";

/** Compact TOON/plain-text tool formatters plus spill-to-file handles. */
export const MAX_INLINE_CHARS = 4_000;
export const HARD_CAP = 8_000;
const MAX_SPILL_FILES = 40;
let spillSeq = 0;
type Out<A extends keyof typeof WORKFLOW_ACTIONS> = z.infer<(typeof WORKFLOW_ACTIONS)[A]["output"]>;
export type CatalogSection = "projects" | "providers" | "skills" | "openspec";
export type OutputFormat = "concise" | "detailed";
type RunSummary = Out<"run.list">["runs"][number];
type NodeRow = { readonly nodeId: string; readonly itemKey?: string | null; readonly status: string;
  readonly providerId?: string | null; readonly model?: string | null; readonly error?: string | null; readonly threadId?: string | null };

export function capText(text: string, limit = HARD_CAP): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 32)}\n… [truncated]`;
}
const oneLine = (value: unknown, max = 200): string => {
  const flat = (typeof value === "string" ? value : value == null ? "" : String(value)).replace(/\s+/gu, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};
const cell = (value: unknown, max = 100): string => oneLine(value, max) || "-";
const shortSha = (sha: string | null | undefined): string => (sha ? sha.slice(0, 8) : "-");
function payloadText(value: unknown): string {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value, null, 2) ?? String(value); } catch { return String(value); }
}
function pruneSpills(directory: string): void {
  try {
    const names = readdirSync(directory).filter((name) => name.endsWith(".json") || name.endsWith(".txt"));
    if (names.length <= MAX_SPILL_FILES) return;
    const rows = names.map((name) => {
      const file = path.join(directory, name);
      let mtime = 0;
      try { mtime = statSync(file).mtimeMs; } catch { /* raced away */ }
      return { file, mtime };
    }).sort((left, right) => right.mtime - left.mtime || right.file.localeCompare(left.file));
    for (const row of rows.slice(MAX_SPILL_FILES)) { try { unlinkSync(row.file); } catch { /* best effort */ } }
  } catch { /* best effort */ }
}
/** Return inline text up to 4 KB, otherwise write a spill file and return its handle line. */
export function spillPayload(value: unknown, dataDir: string | undefined, label = "payload"): string {
  const raw = payloadText(value);
  if (raw.length <= MAX_INLINE_CHARS) return capText(raw);
  const directory = path.join(dataDir ?? path.join(os.tmpdir(), "workflow-harness"), "spills");
  mkdirSync(directory, { recursive: true });
  spillSeq += 1;
  const safe = label.replace(/[^a-z0-9_-]+/giu, "-").slice(0, 40) || "payload";
  const file = path.join(directory, `${Date.now()}-${String(spillSeq).padStart(6, "0")}-${safe}.${typeof value === "string" ? "txt" : "json"}`);
  writeFileSync(file, raw, "utf8");
  pruneSpills(directory);
  const kb = (Buffer.byteLength(raw, "utf8") / 1024).toFixed(1);
  return `full_payload: ${file} (${kb} KB) — inspect selectively with read_file(StartLine, EndLine)`;
}
function runHeader(run: Out<"run.status">["run"]): string[] {
  const rawTask = run.runInput["task"] ?? run.runInput["request"];
  const task = oneLine(typeof rawTask === "string" ? rawTask : rawTask === undefined ? "" : payloadText(rawTask), 200) || "-";
  const extras: string[] = [];
  const changeId = run.runInput["changeId"];
  if (typeof changeId === "string" && changeId.length > 0) extras.push(`changeId=${changeId}`);
  const diffBase = run.runInput["diffBaseRef"];
  if (typeof diffBase === "string" && diffBase.length > 0) extras.push(`diffBase=${diffBase}`);
  const suffix = extras.join(", ");
  return [
    `run: ${run.runId} [${run.status}] ${cell(run.title, 120)}`,
    `git: ${run.baseBranch ?? "-"} @ ${shortSha(run.baseSha)} | graph: v${run.graphVersion} (${run.graph.nodes.length} nodes: ${run.graph.nodes.map((node) => node.id).join(" -> ") || "-"})`,
    `task: ${task}${suffix ? ` (${suffix})` : ""}`,
  ];
}
function nodesTable(rows: readonly NodeRow[]): string[] {
  return [
    `nodes[${rows.length}]{nodeId,item,status,model,error,thread}:`,
    ...rows.map((row) => `  ${row.nodeId} | ${cell(row.itemKey)} | ${row.status} | ${cell(row.providerId && row.model ? `${row.providerId}/${row.model}` : row.providerId ?? row.model)} | ${cell(row.error)} | ${cell(row.threadId)}`),
  ];
}
export function formatRun(detail: Out<"run.status">, format: OutputFormat = "concise", dataDir?: string): string {
  const header = runHeader(detail.run);
  if (format === "detailed") return `${header.join("\n")}\n${spillPayload({ run: detail.run, nodes: detail.nodes }, dataDir, "run")}`;
  const rows: readonly NodeRow[] = detail.nodes.length > 0 ? detail.nodes.slice(-64)
    : detail.run.graph.nodes.map((node) => ({ nodeId: node.id, itemKey: null, status: "pending", providerId: null, model: null, error: null, threadId: null }));
  return [...header, ...nodesTable(rows), 'next: format="detailed" for full graph/input'].join("\n");
}
export function formatRuns(runs: readonly RunSummary[], total: number, format: OutputFormat = "concise", dataDir?: string): string {
  const text = [
    `runs[${runs.length}/${total}]{runId,status,preset,ver,baseSha,title}:`,
    ...runs.map((run) => `  ${run.runId} | ${run.status} | ${run.presetId ?? "dynamic"} | v${run.graphVersion} | ${shortSha(run.baseSha)} | ${cell(run.title, 80)}`),
  ].join("\n");
  return format === "detailed" ? `${text}\n${spillPayload(runs, dataDir, "runs")}` : text;
}
export function formatPresets(presets: readonly Out<"preset.list">["presets"][number][], format: OutputFormat = "concise", dataDir?: string): string {
  const text = [
    `presets[${presets.length}]{id,scope,nodes,title,note}:`,
    ...presets.map((preset) => `  ${preset.id} | ${preset.scope} | ${preset.nodeCount} | ${cell(preset.title, 80)} | ${cell(preset.description, 80)}`),
  ].join("\n");
  return format === "detailed" ? `${text}\n${spillPayload(presets, dataDir, "presets")}` : text;
}
export function formatPreset(preset: Out<"preset.get">["preset"], format: OutputFormat = "concise", dataDir?: string): string {
  const meta = [`preset: ${preset.id} [${preset.scope}] ${preset.title}`, ...(preset.description ? [`desc: ${oneLine(preset.description, 160)}`] : [])];
  const nodes = [
    `nodes[${preset.graph.nodes.length}]{id,kind,profile,workspace,skills,label}:`,
    ...preset.graph.nodes.map((node) => {
      const profile = node.kind === "agent" ? node.profile : node.kind === "fanout" ? node.child.profile : null;
      return `  ${node.id} | ${node.kind} | ${cell(profile)} | ${cell(nodeWorkspaceMode(node))} | ${cell(nodeSkills(node).join(","))} | ${cell(node.label, 80)}`;
    }),
  ];
  return (format === "detailed" ? [...meta, ...nodes, spillPayload(preset.spec, dataDir, `preset-${preset.id}`)] : [...meta, ...nodes]).join("\n");
}
export function formatPacks(packs: readonly Out<"node_pack.list">["packs"][number][], format: OutputFormat = "concise", dataDir?: string): string {
  const text = [
    `packs[${packs.length}]{id,scope,mode,profile,workspace,skills,title}:`,
    ...packs.map((pack) => `  ${pack.id} | ${pack.scope} | ${pack.executionMode} | ${cell(pack.profile)} | ${cell(pack.workspaceMode)} | ${cell(pack.skills.join(","))} | ${cell(pack.title, 80)}`),
  ].join("\n");
  return format === "detailed" ? `${text}\n${spillPayload(packs, dataDir, "packs")}` : text;
}
export function formatPack(pack: Out<"node_pack.get">["pack"], format: OutputFormat = "concise", dataDir?: string): string {
  const profile = pack.node.kind === "agent" ? pack.node.profile : pack.node.child.profile;
  const meta = [
    `pack: ${pack.id} [${pack.scope}] ${pack.title} (mode=${pack.executionMode})`,
    ...(pack.description ? [`desc: ${oneLine(pack.description, 160)}`] : []),
    `node: ${pack.node.id} (${pack.node.kind}) | profile=${profile} | workspace=${nodeWorkspaceMode(pack.node) ?? "-"} | skills=${nodeSkills(pack.node).join(",") || "-"}`,
  ];
  if (format === "detailed") return [...meta, spillPayload(pack, dataDir, `pack-${pack.id}`)].join("\n");
  const instructions = pack.node.kind === "agent" ? pack.node.instructions : pack.node.child.instructions;
  return [...meta, spillPayload(instructions, dataDir, `pack-${pack.id}-instructions`)].join("\n");
}
export function formatCatalog(catalog: Out<"catalog.list">, options: { readonly sections?: readonly CatalogSection[]; readonly format?: OutputFormat; readonly projectId?: string; readonly dataDir?: string } = {}): string {
  const detailed = options.format === "detailed";
  const sections = options.sections ?? ["projects", "providers", "skills", "openspec"];
  const lines: string[] = [];
  for (const section of sections) {
    if (section === "openspec") {
      lines.push(`openspec_root: ${catalog.openspecRoot ?? "-"}`, `openspec_changes(${catalog.openspecChanges.length}): ${catalog.openspecChanges.join(", ") || "-"}`);
    } else if (section === "projects") {
      const projects = options.projectId ? catalog.projects.filter((project) => project.id === options.projectId) : catalog.projects;
      lines.push(`projects[${projects.length}]{id,name,defaultPath}:`, ...projects.map((project) => `  ${project.id} | ${cell(project.name, 60)} | ${cell(project.defaultPath, 120)}`));
    } else if (section === "providers") {
      lines.push(`providers[${catalog.providers.length}]{id,available,models}:`, ...catalog.providers.map((provider) => {
        const names = provider.models.map((model) => model.model);
        const shown = detailed ? names : names.slice(0, 5);
        return `  ${provider.id} | ${provider.available} | ${names.length}: ${shown.join(", ") || "-"}${!detailed && names.length > 5 ? ` (+${names.length - 5} more)` : ""}`;
      }));
    } else {
      const atomic = catalog.skills.filter((skill) => !skill.isClassB);
      const orchestrator = catalog.skills.filter((skill) => skill.isClassB);
      const shown = detailed ? atomic : atomic.slice(0, 60);
      lines.push(`skills_atomic(${shown.length}/${atomic.length}): ${shown.map((skill) => skill.name).join(", ") || "-"}`);
      if (!detailed && atomic.length > 60) lines.push(`hint: pass query="<keyword>" to filter`);
      if (orchestrator.length > 0) lines.push(`skills_orchestrator(${orchestrator.length}): ${orchestrator.map((skill) => skill.name).join(", ")}`);
    }
  }
  const text = lines.join("\n");
  if (detailed && text.length > MAX_INLINE_CHARS) return `catalog: sections=[${sections.join(",")}] (detailed payload spilled)\n${spillPayload(catalog, options.dataDir, "catalog")}`;
  return capText(text);
}
export function formatArtifacts(artifacts: readonly Out<"artifact.list">["artifacts"][number][], format: OutputFormat = "concise", dataDir?: string): string {
  const text = [
    `artifacts[${artifacts.length}]{id,kind,key,status}:`,
    ...artifacts.map((artifact) => `  ${artifact.artifactId} | ${artifact.kind} | ${cell(artifact.artifactKey)} | ${artifact.status}`),
  ].join("\n");
  return format === "detailed" ? `${text}\n${spillPayload(artifacts, dataDir, "artifacts")}` : text;
}
export function formatArtifact(artifact: Out<"artifact.read">["artifact"], dataDir?: string): string {
  const header = `artifact: ${artifact.artifactId} [${artifact.kind}/${artifact.status}] ${artifact.artifactKey}\nrun: ${artifact.runId} | node: ${artifact.nodeExecId ?? "-"}`;
  const raw = payloadText(artifact.payload);
  if (raw.length <= MAX_INLINE_CHARS) return `${header}\n${raw}`;
  return `${header}\nsummary: ${raw.length} chars (${artifact.kind})\n${spillPayload(artifact.payload, dataDir, `artifact-${artifact.artifactId}`)}`;
}
export function formatPolicy(bundle: Out<"policy.get">, projectId?: string): string {
  const effective = bundle.effective;
  const gates = (tier: "fast" | "milestone" | "holdout") => (effective.gates[tier] ?? []).join(", ") || "-";
  const warnings = effective.relaxationWarnings.length;
  return [
    `policy: project=${projectId ?? "default"} | caps: nodes=${effective.maxTotalNodes} fanout=${effective.maxFanoutWidth} loops=${effective.maxLoopVisits} usd=${effective.maxCostUsd} min=${effective.maxActiveDurationMin}${warnings > 0 ? ` | warnings=${warnings}` : ""}`,
    `gates: fast=[${gates("fast")}] | milestone=[${gates("milestone")}] | holdout=[${gates("holdout")}]`,
    `protected: ${effective.protectedGlobs.join(", ") || "-"}`,
    `ui_only: ${effective.uiOnlyGateKinds.join(", ") || "-"}`,
  ].join("\n");
}
export function formatProfiles(response: Out<"profile.list">): string {
  return [
    `profiles[${response.profiles.length}]{id,label,cascade}:`,
    ...response.profiles.map((profile) => `  ${profile.id} | ${cell(profile.label, 60)} | ${cell(profile.modelCascade.map((candidate) => `${candidate.providerId}/${candidate.model}${candidate.reasoningLevel ? `(${candidate.reasoningLevel})` : ""}`).join(" > "), 240)}`),
  ].join("\n");
}
