import type { BbPluginApi, PluginMentionProviderRegistration } from "@get-bb/plugin-sdk";
import { WORKFLOW_MARK_ICON, WORKFLOW_NODE_ICON } from "../lib/icon-names.ts";
import {
  compilePlaybookToRoutingSkill, encodeWorkflowMentionId, parseWorkflowMentionId,
} from "../lib/playbook.ts";
import { DEFAULT_GLOBAL_POLICY, type GlobalPolicy } from "../lib/policy-schema.ts";
import { compileSkillPackPrompt } from "../lib/skill-pack.ts";
import type { PlaybookRecord, PlaybookStore } from "./playbook-store.ts";
import type { ResolvedSkill, WorkflowSkillPort } from "./ports.ts";
import type { SkillPackRecord, SkillPackStore } from "./skill-pack-store.ts";

/** Composer `@` mention provider for `playbook:*`, `phase:*`, and `pack:*`. */

const MAX_SEARCH_ITEMS = 20;

interface ResolvedTarget {
  readonly repoPath?: string;
  readonly environmentId?: string;
  readonly projectKey?: string;
}

type EnvLike = { readonly id: string; readonly path?: string | null; readonly status?: string | null };
type SdkLike = {
  environments?: { list?: (args: { projectId: string; limit: number }) => Promise<readonly EnvLike[]> };
  projects?: {
    get?: (args: { projectId: string }) => Promise<{ sources?: readonly { readonly path: string; readonly isDefault?: boolean }[] }>;
    list?: (args?: { limit?: number }) => Promise<readonly { readonly id: string }[]>;
  };
};

async function resolveTarget(bb: BbPluginApi, initialProjectKey?: string): Promise<ResolvedTarget> {
  const sdk = (bb as unknown as { sdk?: SdkLike }).sdk;
  let projectKey = initialProjectKey;
  if (!projectKey) {
    try { projectKey = (await sdk?.projects?.list?.({ limit: 1 }))?.[0]?.id; } catch { /* ignore */ }
  }
  if (!projectKey) return {};
  try {
    const listed = await sdk?.environments?.list?.({ projectId: projectKey, limit: 50 });
    const ready = (listed ?? []).find((env) => (env.status == null || env.status === "ready") && Boolean(env.path));
    if (ready?.path) return { projectKey, repoPath: ready.path, environmentId: ready.id };
  } catch { /* fall through */ }
  try {
    const project = await sdk?.projects?.get?.({ projectId: projectKey });
    const source = project?.sources?.find((entry) => entry.isDefault) ?? project?.sources?.[0];
    if (source) return { projectKey, repoPath: source.path };
  } catch { /* ignore */ }
  return { projectKey };
}

export interface WorkflowMentionProviderOptions {
  readonly bb: BbPluginApi;
  readonly playbookStore: PlaybookStore;
  readonly skillPackStore: SkillPackStore;
  readonly skills: WorkflowSkillPort;
  readonly getDefaultProjectKey?: () => string | null;
  readonly getEffectivePolicy?: (projectId?: string | null) => GlobalPolicy;
}

export function createWorkflowMentionProvider(
  options: WorkflowMentionProviderOptions,
): PluginMentionProviderRegistration {
  const { bb, playbookStore, skillPackStore, skills } = options;

  return {
    id: "workflow-harness",
    label: "Workflow Harness",
    async search(ctx) {
      const query = ctx.query.trim().toLowerCase();
      const projectKey = ctx.projectId ?? options.getDefaultProjectKey?.() ?? undefined;
      const target = await resolveTarget(bb, projectKey);
      const playbooks = await playbookStore.list(projectKey, target.repoPath).catch((): readonly PlaybookRecord[] => []);
      const packs = await skillPackStore.list(projectKey, target.repoPath).catch((): readonly SkillPackRecord[] => []);
      const matches = (...texts: readonly string[]) =>
        query.length === 0 || texts.some((text) => text.toLowerCase().includes(query));

      const items = [];
      for (const pb of playbooks) {
        if (items.length >= MAX_SEARCH_ITEMS) break;
        if (matches(pb.id, pb.title, ...pb.spec.phases.map((ph) => ph.title))) {
          items.push({
            id: encodeWorkflowMentionId({ kind: "playbook", scope: pb.scope, id: pb.id }),
            title: pb.title,
            subtitle: `Playbook · ${pb.scope} · ${pb.spec.phases.length} phases`,
            icon: WORKFLOW_MARK_ICON,
          });
        }
      }
      for (const pack of packs) {
        if (items.length >= MAX_SEARCH_ITEMS) break;
        if (matches(pack.id, pack.title, ...pack.spec.skills)) {
          items.push({
            id: encodeWorkflowMentionId({ kind: "pack", scope: pack.scope, id: pack.id }),
            title: pack.title,
            subtitle: `Skill Pack · ${pack.scope} · ${pack.spec.skills.length} skills`,
            icon: WORKFLOW_NODE_ICON,
          });
        }
      }
      return items;
    },
    async resolve(itemId) {
      const ref = parseWorkflowMentionId(itemId);
      if (!ref) return { context: `Workflow Harness: unrecognized mention "${itemId}".` };
      const projectKey = options.getDefaultProjectKey?.() ?? undefined;
      const target = await resolveTarget(bb, projectKey);
      const location = {
        ...(projectKey ? { projectKey } : {}),
        ...(target.repoPath ? { repoPath: target.repoPath } : {}),
      };
      const policy = options.getEffectivePolicy?.(target.projectKey ?? projectKey ?? null) ?? DEFAULT_GLOBAL_POLICY;

      if (ref.kind === "playbook" || ref.kind === "phase") {
        const playbookId = ref.kind === "playbook" ? ref.id : ref.playbookId;
        const found = await playbookStore.get(playbookId, { scope: ref.scope, ...location });
        if (!found) throw new Error(`PLAYBOOK_NOT_FOUND: ${playbookId} (${ref.scope})`);
        const packs = await skillPackStore.list(projectKey, target.repoPath);
        const context = compilePlaybookToRoutingSkill(found.spec, {
          packs: packs.map((p) => p.spec),
          policy,
          ...(ref.kind === "phase"
            ? { phaseId: ref.phaseId, mode: ref.mode === "single" ? "single_phase" : "resume_from" }
            : { mode: "full" }),
        });
        return { context };
      }

      const pack = await skillPackStore.get(ref.id, { scope: ref.scope, ...location });
      if (!pack) throw new Error(`SKILL_PACK_NOT_FOUND: ${ref.id} (${ref.scope})`);
      let resolved: readonly ResolvedSkill[] = [];
      if (pack.spec.skills.length > 0) {
        resolved = await skills.resolveSkills({
          projectId: target.projectKey ?? projectKey ?? "",
          environmentId: target.environmentId ?? null,
          names: pack.spec.skills,
        }).catch(() => []);
      }
      return {
        context: compileSkillPackPrompt(pack.spec, resolved, { scope: ref.scope }),
      };
    },
  };
}
