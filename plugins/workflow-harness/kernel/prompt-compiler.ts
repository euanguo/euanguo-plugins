import type { InputBinding, WorkspaceMode } from "../lib/graph-ir.ts";
import type { AgentCommitReducer } from "../lib/node-schemas.ts";
import { readConditionPath } from "../lib/condition.ts";
import { canonicalJsonStringify } from "../lib/canonical-json.ts";
import type { ResolvedSkill, KernelPorts } from "./ports.ts";
import { nodeOutputAt, type RunState } from "./state.ts";
export const HOST_PRECEDENCE_GUARD = [
  "> Host precedence (advisory, not a sandbox): gate verdicts, findings, and artifact states come only from host-verified records; your own summary can never close a finding, waive a gate, or authorize a commit.",
  "> Scope, read-only, and protected-path limits are enforced by the host. A rejected submission is final for this attempt, and rephrasing it will not change the record.",
  "> Submit exactly once through wh_submit_node(nodeExecId, visitIndex, attempt, fence). Extra submissions from this thread are fenced out.",
].join("\n");
const PROVENANCE_KEYS: ReadonlySet<string> = new Set([
  "approvedBy",
  "approval",
  "waivedBy",
  "waiver",
  "provenance",
  "nodeExecId",
  "threadId",
  "model",
  "providerId",
  "seatKey",
  "authorThreadId"]);
const MAX_SECTION_CHARS = 12_000;
const MAX_SKILL_BODY_CHARS = 1_500;
function redact(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  const result: Record<string, unknown> = {};
  for (const [key, member] of Object.entries(value)) {
    if (PROVENANCE_KEYS.has(key)) continue;
    result[key] = redact(member, depth + 1);
  }
  return result;
}
export interface PromptWorkspace {
  readonly mode: WorkspaceMode;
  readonly path: string | null;
  readonly allowedScope: readonly string[];
  readonly branch: string | null;
}
export interface CompilePromptInput {
  readonly ports: KernelPorts;
  readonly state: RunState;
  readonly label: string;
  readonly instructions: string;
  readonly inputs: readonly InputBinding[];
  readonly skills: readonly ResolvedSkill[];
  readonly workspace: PromptWorkspace;
  readonly nodeExecId: string;
  readonly visitIndex: number;
  readonly attempt: number;
  readonly fence: number;
  readonly itemKey?: string | null;
  /** The reducer that will judge this output, so the contract is exact. */
  readonly commitReducer?: AgentCommitReducer | undefined;
  /** A node-authored JSON schema, appended when present. */
  readonly outputSchema?: Readonly<Record<string, unknown>> | undefined;
  /** Registered profile ids; a wave plan must name one of these. */
  readonly availableProfiles?: readonly string[] | undefined;
}
export interface CompiledPrompt {
  readonly prompt: string;
  readonly sections: readonly string[];
    readonly byteLength: number;
}
function bounded(text: string): string {
  if (text.length <= MAX_SECTION_CHARS) return text;
  return `${text.slice(0, MAX_SECTION_CHARS)}\n… [truncated by prompt compiler]`;
}
function renderJson(value: unknown): string {
  if (value === undefined) return "(not available)";
  try {
    return canonicalJsonStringify(value);
  } catch {
    return String(value);
  }
}
async function resolveDiffBinding(
  input: CompilePromptInput,
  binding: InputBinding,
): Promise<string> {
  if (binding.source.kind !== "git_diff") return "";
  const source = binding.source;
  const repoPath = input.state.run.environmentPath;
  let base: "run_base" | "last_checkpoint" | "head" | { kind: "commit"; sha: string } =
    "head";
  let worktreePath = repoPath;
  if (source.base === "run_base") {
    base = "run_base";
  } else if (source.base === "last_checkpoint") {
    base = "last_checkpoint";
  } else {
    const snapshotSource = source.base;
    const visit = input.state.executions
      .filter(
        (record) =>
          record.nodeId === snapshotSource.nodeId &&
          record.status === "passed" &&
          record.snapshotSha !== null,
      )
      .sort((left, right) => right.visitIndex - left.visitIndex)[0];
    if (visit?.snapshotSha) base = { kind: "commit", sha: visit.snapshotSha };
    if (visit?.workspacePath) worktreePath = visit.workspacePath;
  }
  const baseSha = source.base === "run_base"
    ? input.state.run.baseSha
    : source.base === "last_checkpoint"
      ? input.state.run.activeCheckpointSha
      : null;
  const diff = await input.ports.host.readDiff({
    repoPath: worktreePath,
    base,
    ...(baseSha === null ? {} : { baseSha }),
    mode: source.mode,
  });
  if (source.mode === "stat") return bounded(diff.stat);
  return bounded(`${diff.stat}\n\n${diff.patch}`);
}
async function resolveBinding(
  input: CompilePromptInput,
  binding: InputBinding,
): Promise<string> {
  const source = binding.source;
  switch (source.kind) {
    case "run_input":
      return bounded(renderJson(input.state.run.runInput));
    case "node_output": {
      const output = nodeOutputAt(
        input.state,
        source.nodeId,
        source.visit ?? "latest",
      );
      const picked = source.path
        ? readConditionPath(output, source.path)
        : output;
      return bounded(renderJson(picked));
    }
    case "artifact": {
      const wanted = input.state.artifacts.filter(
        (artifact) => artifact.kind === source.artifactKind,
      );
      const filtered =
        source.filter === "open"
          ? wanted.filter((artifact) => artifact.status === "open")
          : source.filter === "all" || source.filter === undefined
            ? wanted
        : wanted.slice(-1);
      const payload = filtered.map((artifact) => ({
        artifactKey: artifact.artifactKey,
        status: artifact.status,
        payload: source.blindStripProvenance
          ? redact(artifact.payload)
        : artifact.payload }));
      return bounded(renderJson(payload));
    }
    case "git_diff":
      return resolveDiffBinding(input, binding);
    case "openspec_read": {
      const raw = readConditionPath(input.state.values, source.changeIdFrom);
      const changeId = typeof raw === "string" ? raw.trim() : String(raw ?? "").trim();
      if (changeId.length === 0) {
        return "OpenSpec change id is missing from the run values.";
      }
      const response = await input.ports.host.openspecOp({
        repoPath: input.state.run.environmentPath, op: "read", changeId,
      });
      const change = response.change;
      if (!change?.exists) {
        return `OpenSpec change "${changeId}" was not found at ${change?.changePath ?? "(unknown root)"}.`;
      }
      const sections: string[] = [
        `# OpenSpec change: ${change.changeId}`,
        `path: ${change.changePath}` ];
      if (change.files.proposal !== null) {
        sections.push(`## proposal.md\n${change.files.proposal}`);
      }
      if (change.files.design !== null) {
        sections.push(`## design.md\n${change.files.design}`);
      }
      if (change.files.tasks !== null) {
        sections.push(`## tasks.md\n${change.files.tasks}`);
      }
      for (const [relativePath, content] of Object.entries(change.files.specs)) {
        sections.push(`## specs/${relativePath}\n${content}`);
      }
      return bounded(sections.join("\n\n"));
    }
    default:
      return "(unsupported binding)";
  }
}
/**
 * The exact JSON shape each commit reducer validates.
 *
 * A worker that has to reverse-engineer the shape spends a dozen tool calls
 * reading plugin sources; naming it once here is cheaper and cannot drift from
 * the zod schemas the reducers actually parse (#P0-4).
 */
const REDUCER_CONTRACTS: Readonly<Partial<Record<AgentCommitReducer, string>>> = {
  expand_wave_plan: [
    '{"planKey":"<^[a-z0-9][a-z0-9._-]{0,63}$>","summary":"<1..4000 chars>","slices":[{"sliceKey":"<^[a-z][a-z0-9_-]{0,47}$>","title":"<1..160>","dependsOn":["<sliceKey>"],"workspaceMode":"scoped_inplace"|"worktree","profile":"<profile id>","skills":["<skill name>"],"allowedScope":["<repo glob>"],"verifyCommands":["<command>"],"instructions":"<optional, 1..8000>"}]}',
    "Rules the kernel enforces: 1..24 slices with unique sliceKey; `skills` and `instructions` are optional, every other key is required; workspaceMode \"scoped_inplace\" needs a non-empty allowedScope; every dependsOn entry must name a sliceKey declared in this plan, with no self-reference and no cycle.",
  ].join("\n"),
  review_verdict: [
    '{"verdict":"pass"|"fail","summary":"<1..4000 chars>","findings":[{"findingKey":"<^[a-z0-9][a-z0-9._:-]{0,127}$>","chainKey":"<same grammar, optional>","severity":"P0"|"P1"|"P2"|"P3","status":"open"|"waived"|"closed","title":"<1..240>","detail":"<1..8000>","file":"<repo path>","line":1,"proof":"<evidence>"}],"closures":[{"findingKey":"<existing findingKey>","proof":"<8..8000 chars>"}]}',
    "Rules the kernel enforces: unknown keys are rejected; findings and closures are 0..256 items each; a closure names an existing findingKey and carries real proof, and the kernel reduces the finding ledger itself.",
  ].join("\n"),
  replan_slice: [
    '{"sliceKey":"<failed slice key>","reason":"<1..4000 chars>","replacements":[{"sliceKey":"<^[a-z][a-z0-9_-]{0,47}$>","title":"<1..160>","workspaceMode":"scoped_inplace"|"worktree","allowedScope":["<repo glob>"],"profile":"<profile id>","skills":["<skill name>"],"verifyCommands":["<command>"]}]}',
    "Rules the kernel enforces: 2..3 replacements; allowedScope and verifyCommands are required and non-empty; unknown keys are rejected.",
  ].join("\n"),
  record_decisions: "Submit one JSON object holding the decisions you recorded. It is stored verbatim as the run's decision record, so keep keys stable and values explicit.",
};
function outputContract(input: CompilePromptInput): string | null {
  const lines: string[] = [];
  const reducer = input.commitReducer;
  const body = reducer === undefined ? undefined : REDUCER_CONTRACTS[reducer];
  if (body !== undefined) lines.push(body);
  if ((reducer === "expand_wave_plan" || reducer === "replan_slice") &&
    input.availableProfiles !== undefined && input.availableProfiles.length > 0) {
    lines.push(`valid \`profile\` ids on this machine: ${input.availableProfiles.join(", ")}`);
  }
  if (input.outputSchema !== undefined) {
    lines.push(`Also conform to this JSON schema (extra or missing keys are rejected):\n${bounded(renderJson(input.outputSchema))}`);
  }
  if (lines.length === 0) return null;
  return `# Output Contract\nSubmit exactly one JSON value, no prose and no Markdown fence.\n\n${lines.join("\n\n")}`;
}
function renderSkills(skills: readonly ResolvedSkill[]): string {
  if (skills.length === 0) return "(no skills mounted)";
  return skills
    .map((skill) => {
      const body = skill.body.slice(0, MAX_SKILL_BODY_CHARS);
      return `- ${skill.name} @ ${skill.path}\n${body}`;
    })
    .join("\n\n");
}
export async function compilePrompt(
  input: CompilePromptInput,
): Promise<CompiledPrompt> {
  const sections: string[] = [];
  sections.push(HOST_PRECEDENCE_GUARD);
  sections.push(
    `# Node\n${input.label}${input.itemKey ? ` (item: ${input.itemKey})` : ""}\n` +
      `provenance: visit_index=${input.visitIndex} attempt=${input.attempt} node_exec=${input.nodeExecId}`,
  );
  sections.push(
    `# Workspace\nmode: ${input.workspace.mode}\npath: ${input.workspace.path ?? "(managed)"}\nbranch: ${input.workspace.branch ?? "(current)"}\nallowed_scope: ${input.workspace.allowedScope.length > 0 ? input.workspace.allowedScope.join(", ") : "(none)"}`,
  );
  sections.push(`# Task\n${input.instructions}`);
  const rendered: string[] = [];
  for (const binding of input.inputs) {
    rendered.push(`## ${binding.as}\n${await resolveBinding(input, binding)}`);
  }
  if (rendered.length > 0) sections.push(`# Inputs\n${rendered.join("\n\n")}`);
  sections.push(`# Skills\n${renderSkills(input.skills)}`);
  const contract = outputContract(input);
  if (contract !== null) sections.push(contract);
  sections.push(
    `# Submission\nwh_submit_node({"nodeExecId":"${input.nodeExecId}","visitIndex":${input.visitIndex},"attempt":${input.attempt},"fence":${input.fence},"output": <your JSON output>})\n` +
      "A submission with a stale fence, a different visit, or a different attempt is rejected by the kernel.",
  );
  const prompt = sections.join("\n\n");
  return { prompt, sections, byteLength: prompt.length };
}
