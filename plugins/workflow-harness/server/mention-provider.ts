import type { BbPluginApi, PluginMentionProviderRegistration } from "@get-bb/plugin-sdk";
import { nodeSkills } from "../lib/graph-ir.ts";
import { WORKFLOW_MARK_ICON, WORKFLOW_NODE_ICON } from "../lib/icon-names.ts";
import {
  encodeWorkflowMentionId,
  mentionExecutionMode,
  parseWorkflowMentionId,
  type NodePackNode,
  type NodePackScope,
  type WorkflowMentionRef,
} from "../lib/node-pack.ts";
import type { ResolvedSkill, WorkflowSkillPort } from "../kernel/ports.ts";
import type { NodePackRecord, NodePackStore } from "./node-pack-store.ts";
import type { PresetRecord, PresetStore } from "./preset-store.ts";

/**
 * The `@` mention provider: one pill for a single-node skill pack, a whole
 * workflow preset, or one node lifted out of a preset.
 *
 * Inline mentions resolve to a bounded instruction block carrying every bundled
 * skill, so the agent follows the whole pack in one shot. Engine mentions
 * resolve to one exact `wh_call` invocation, never to a paraphrase.
 */

const TOTAL_CONTEXT_LIMIT = 16_000;
const SKILL_BODY_LIMIT = 3_500;
const MAX_SEARCH_ITEMS = 20;
const TASK_PLACEHOLDER = "<把用户这条消息里的完整需求原样放进来>";

const SCOPE_LABELS: Record<NodePackScope, string> = {
  builtin: "内置", global: "全局", project_external: "项目外置", project_repo: "项目仓内",
};

const WORKSPACE_NOTICE: Record<string, string> = {
  repo_tree_readonly: "仓库树只读：不得修改任何仓库文件、不得执行写入命令，只做只读调研与结论输出。",
  worktree: "在独立工作区执行：只在被分配的 worktree 内改动。",
  scoped_inplace: "在原位受限执行：只可改动节点 allowedScope 覆盖的路径。",
  shared_checkout: "共享检出：写入会被串行化，改动范围必须最小。",
};

interface ResolvedTarget {
  readonly repoPath?: string; readonly environmentId?: string; readonly projectKey?: string;
}

type EnvLike = { readonly id: string; readonly path?: string | null; readonly status?: string | null };
type EnvList = { list?: (args: { projectId: string; limit: number }) => Promise<readonly EnvLike[]> };
type ProjectGet = { get?: (args: { projectId: string }) => Promise<{
  sources?: readonly { readonly path: string; readonly isDefault?: boolean }[];
}> };

/** Best-effort workspace lookup; without an SDK only builtin/global tiers load. */
async function resolveTarget(bb: BbPluginApi, projectKey: string | undefined): Promise<ResolvedTarget> {
  if (!projectKey) return {};
  const sdk = (bb as unknown as { sdk?: { environments?: EnvList; projects?: ProjectGet } }).sdk;
  try {
    const listed = await sdk?.environments?.list?.({ projectId: projectKey, limit: 50 });
    const match = (listed ?? []).find((env) =>
      (env.status === undefined || env.status === null || env.status === "ready") && Boolean(env.path));
    if (match?.path) return { projectKey, repoPath: match.path, environmentId: match.id };
  } catch { /* fall through to the project's default source */ }
  try {
    const project = await sdk?.projects?.get?.({ projectId: projectKey });
    const source = project?.sources?.find((entry) => entry.isDefault) ?? project?.sources?.[0];
    if (source) return { projectKey, repoPath: source.path };
  } catch { /* no repository tier then */ }
  return { projectKey };
}

function inlineBlock(input: {
  readonly title: string;
  readonly origin: string;
  readonly scope: NodePackScope;
  readonly node: NodePackNode;
  readonly resolved: readonly ResolvedSkill[];
  readonly unresolved: readonly string[];
}): string {
  const { node } = input;
  const seat = node.kind === "agent" ? node : node.child;
  const parts: string[] = [
    `# 单节点技能包：${input.title}`,
    "",
    `- 来源：${input.origin}（${SCOPE_LABELS[input.scope]}，轻量直驱）`,
    `- 节点：${node.id} · ${node.label}`,
    `- Profile：${seat.profile}`,
    `- 工作区：${node.workspaceMode} —— ${WORKSPACE_NOTICE[node.workspaceMode] ?? "按最小改动执行。"}`,
    "- 任务：把用户这条消息里的需求当作本节点的唯一 task。",
    "",
    "## 节点指令",
    seat.instructions,
    "",
  ];
  for (const [index, skill] of input.resolved.entries()) {
    if (parts.join("\n").length > TOTAL_CONTEXT_LIMIT - 1_200) break;
    const body = skill.body.trim();
    const bounded = body.length <= SKILL_BODY_LIMIT ? body : `${body.slice(0, SKILL_BODY_LIMIT - 24)}\n… [技能正文已截断]`;
    parts.push(`## 随包技能 ${index + 1}/${input.resolved.length}：${skill.name}`, `路径：${skill.path}`, "", bounded, "");
  }
  if (input.unresolved.length > 0) {
    parts.push(
      "## 未能解析的技能",
      `以下技能在本机这个项目里没有解析到；按节点指令完成，不要编造它们的内容：${input.unresolved.join("、")}`,
      "",
    );
  }
  const block = parts.join("\n");
  return block.length <= TOTAL_CONTEXT_LIMIT
    ? block
    : `${block.slice(0, TOTAL_CONTEXT_LIMIT - 40)}\n\n… [技能包上下文已截断，其余技能未随附]`;
}

function engineBlock(mention: WorkflowMentionRef, title: string): string {
  const projected = mention.projectKey !== undefined && mention.scope !== "builtin" && mention.scope !== "global";
  const location = projected ? `, "projectKey": ${JSON.stringify(mention.projectKey)}` : "";
  const task = `"task": "${TASK_PLACEHOLDER}"`;
  const params = mention.nodeId === undefined
    ? `{ "id": ${JSON.stringify(mention.id)}, "scope": ${JSON.stringify(mention.scope)}${location}, ${task} }`
    : `{ "fromPreset": { "presetId": ${JSON.stringify(mention.id)}, "presetScope": ${JSON.stringify(mention.scope)}, "nodeId": ${JSON.stringify(mention.nodeId)} }${location}, ${task} }`;
  return [
    `# 单节点技能包：${title}（引擎托管）`,
    "",
    "这一项不内联执行。请用 `wh_call` 调起一次 1 节点工作流运行：",
    "",
    `wh_call("node_pack.run", ${params})`,
    "",
    "要求：",
    "1. 参数照抄上面的键值，`task` 用用户这条消息的完整需求，不要改写或摘要。",
    "2. 运行先进入 `awaiting_graph_approval`，随后由人在 BB 的图审批抽屉里批准；不要代替人批准。",
    "3. 拿到 runId 后用 `wh_call(\"run.status\", { \"runId\": ... })` 汇报，不要自己模拟节点结果。",
  ].join("\n");
}

function presetBlock(mention: WorkflowMentionRef, title: string): string {
  return [
    `# 工作流预设：${title}`,
    "",
    "这一项是整套工作流。请用 `wh_call` 从该预设创建运行：",
    "",
    `wh_call("run.create", { "presetId": ${JSON.stringify(mention.id)}, "presetScope": ${JSON.stringify(mention.scope)}, "runInput": { "task": "${TASK_PLACEHOLDER}" } })`,
    "",
    "要求：",
    "1. 只从上面这一层预设取图，不要改写成固定阶段流水线。",
    "2. 运行先进入 `awaiting_graph_approval`，由人在 UI 审批后再 `run.start`。",
    "3. 之后用 `run.status` 汇报，不要编造节点结果。",
  ].join("\n");
}

export interface WorkflowMentionProviderOptions {
  readonly bb: BbPluginApi;
  readonly nodePackStore: NodePackStore;
  readonly presetStore: PresetStore;
  readonly skills: WorkflowSkillPort;
  readonly getDefaultProjectKey?: () => string | null;
}

export function createWorkflowMentionProvider(
  options: WorkflowMentionProviderOptions,
): PluginMentionProviderRegistration {
  const { bb, nodePackStore, presetStore, skills } = options;

  async function resolveSkillBundle(
    projectKey: string | undefined,
    target: ResolvedTarget,
    names: readonly string[],
  ): Promise<{ resolved: readonly ResolvedSkill[]; unresolved: readonly string[] }> {
    if (!projectKey || names.length === 0) return { resolved: [], unresolved: [...names] };
    try {
      const resolved = await skills.resolveSkills({ projectId: projectKey, environmentId: target.environmentId ?? "", names });
      const found = new Set(resolved.map((skill) => skill.name));
      return { resolved, unresolved: names.filter((name) => !found.has(name)) };
    } catch {
      return { resolved: [], unresolved: [...names] };
    }
  }

  return {
    id: "workflow-harness",
    label: "Workflow Harness",
    async search(ctx) {
      const query = ctx.query.trim().toLowerCase();
      const projectKey = ctx.projectId ?? options.getDefaultProjectKey?.() ?? undefined;
      const target = await resolveTarget(bb, projectKey);
      const packs = await nodePackStore.listResolvedNodePacks(projectKey, target.repoPath)
        .catch((): readonly NodePackRecord[] => []);
      const presets = await presetStore.listResolvedPresets(projectKey, target.repoPath)
        .catch((): readonly PresetRecord[] => []);
      const matches = (...texts: readonly string[]) =>
        query.length === 0 || texts.some((text) => text.toLowerCase().includes(query));
      const located = (kind: "node" | "preset", id: string, scope: NodePackScope) =>
        encodeWorkflowMentionId({ kind, scope, id, ...(projectKey === undefined ? {} : { projectKey }) });
      const items = packs
        .filter((pack) => matches(pack.id, pack.title))
        .slice(0, MAX_SEARCH_ITEMS)
        .map((pack) => ({
          id: located("node", pack.id, pack.scope),
          title: pack.title,
          subtitle: `单节点 · ${SCOPE_LABELS[pack.scope]} · ${nodeSkills(pack.node).length} 技能`,
          icon: WORKFLOW_NODE_ICON,
        }));
      for (const preset of presets.slice(0, MAX_SEARCH_ITEMS - items.length)) {
        const scope = preset.scope === "dynamic" ? "global" : preset.scope;
        if (!matches(preset.id, preset.title, ...preset.graph.nodes.map((node) => node.label))) continue;
        items.push({
          id: located("preset", preset.id, scope),
          title: preset.title,
          subtitle: `工作流 · ${SCOPE_LABELS[scope]} · ${preset.graph.nodes.length} 节点`,
          icon: WORKFLOW_MARK_ICON,
        });
      }
      return items;
    },
    async resolve(itemId) {
      const mention = parseWorkflowMentionId(itemId);
      if (!mention) return { context: `Workflow Harness：无法识别这个提及（${itemId}）。` };
      const projectKey = mention.projectKey ?? options.getDefaultProjectKey?.() ?? undefined;
      const target = await resolveTarget(bb, projectKey);
      const location = {
        ...(projectKey === undefined ? {} : { projectKey }),
        ...(target.repoPath === undefined ? {} : { repoPath: target.repoPath }) };
      if (mention.kind === "preset") {
        const preset = await presetStore.getPreset(mention.id, { scope: mention.scope, ...location });
        if (!preset) throw new Error(`PRESET_NOT_FOUND: ${mention.id}`);
        return { context: presetBlock(mention, preset.title) };
      }
      if (mention.nodeId !== undefined) {
        const preset = await presetStore.getPreset(mention.id, { scope: mention.scope, ...location });
        if (!preset) throw new Error(`PRESET_NOT_FOUND: ${mention.id} (${mention.scope})`);
        const node = preset.graph.nodes.find((entry) => entry.id === mention.nodeId);
        if (!node) throw new Error(`PRESET_NODE_NOT_FOUND: ${mention.nodeId} in ${mention.id}`);
        if (node.kind !== "agent" && node.kind !== "fanout") {
          throw new Error(`NODE_PACK_NODE_NOT_RUNNABLE: ${mention.nodeId} is a ${node.kind}`);
        }
        const title = `${preset.title} · ${node.label}`;
        if (mentionExecutionMode(mention.kind, "inline") === "harness_run") {
          return { context: engineBlock(mention, title) };
        }
        const bundle = await resolveSkillBundle(projectKey, target, nodeSkills(node));
        return {
          context: inlineBlock({
            title, scope: mention.scope, node,
            origin: `提取自预设 \`${mention.id}\``, ...bundle }) };
      }
      const pack = await nodePackStore.getNodePack(mention.id, { scope: mention.scope, ...location });
      if (!pack) throw new Error(`NODE_PACK_NOT_FOUND: ${mention.id} (${mention.scope})`);
      if (mentionExecutionMode(mention.kind, pack.executionMode) === "harness_run") {
        return { context: engineBlock(mention, pack.title) };
      }
      const bundle = await resolveSkillBundle(projectKey, target, nodeSkills(pack.node));
      return {
        context: inlineBlock({
          title: pack.title, scope: mention.scope, node: pack.node,
          origin: `Node Pack \`${mention.id}\``, ...bundle }) };
    },
  };
}
