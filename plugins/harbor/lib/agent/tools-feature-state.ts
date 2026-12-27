/**
 * Live feature-state tools: notes, structured questions, suggested plans and
 * the cross-feature inbox. Kept separate from `tools-features.ts` so the core
 * feature tools stay under the source-shape ceiling.
 */

import { z } from "zod";
import {
  NOTE_KINDS,
  readNoteInput,
  readPlanInput,
  readQuestionInput,
  type FeatureEvent,
  type FeatureInboxEntry,
  type FeatureNote,
  type FeatureQuestion,
  type FeatureTask,
  type FeatureThreadIntent,
} from "../domain/feature-state.ts";
import { quoteName } from "./instructions.ts";
import { resolveFeatureTarget, type FeatureAgentPort } from "./tools-features.ts";
import type { AgentToolRegistry } from "./toolkit.ts";

/** The live half of a feature's context, behind one optional port. */
export interface FeatureStatePort {
  notes(featureId: string, limit?: number): readonly FeatureNote[];
  addNote(input: {
    readonly featureId: string;
    readonly threadId: string | null;
    readonly directory: string | null;
    readonly note: { readonly kind?: unknown; readonly body?: unknown };
  }): FeatureNote | null;
  questions(featureId: string): readonly FeatureQuestion[];
  askQuestion(input: {
    readonly featureId: string;
    readonly threadId: string | null;
    readonly directory: string | null;
    readonly question: { readonly question?: unknown; readonly context?: unknown };
  }): FeatureQuestion | null;
  tasks(featureId: string): readonly FeatureTask[];
  proposePlan(featureId: string, tasks: unknown): readonly FeatureTask[] | null;
  stateVersion(featureId: string): number;
  eventsSince(featureId: string, sinceVersion: number): readonly FeatureEvent[];
  intentOf(threadId: string): FeatureThreadIntent | null;
  recordIntent?(input: {
    readonly threadId: string;
    readonly featureId: string;
    readonly taskId?: string | null;
    readonly title?: string | null;
    readonly prompt?: string;
    readonly directory?: string | null;
  }): void;
  inbox(): Promise<readonly FeatureInboxEntry[]>;
}

export function registerFeatureStateTools(
  registry: AgentToolRegistry,
  port: FeatureAgentPort,
): void {
  registry.register({
    name: "harbor_feature_note",
    description:
      "Record a short note on a feature for other threads and the person: progress, handoff, blocker, or finding. Appends to the feature's shared note log (visible in Feature Hub and in the next thread's context).",
    parameters: z.object({
      feature_id: z
        .string()
        .min(1)
        .optional()
        .describe("Feature id, slug, or name from harbor_feature_list. Omit for this thread's feature."),
      kind: z
        .enum(NOTE_KINDS)
        .default("progress")
        .describe("progress (what got done), handoff (what the next thread should know), blocker, finding."),
      body: z.string().min(1).max(600).describe("The note itself, up to 600 characters."),
    }),
    async execute(params, context) {
      const target = await resolveFeatureTarget(port, params.feature_id, context.threadId);
      if ("error" in target) return target.error;
      if (port.state === undefined) return "Feature state is not available in this build.";
      const parsed = readNoteInput({ kind: params.kind, body: params.body });
      if (parsed === null) return "A note needs a non-empty body.";
      const directory = await threadDirectoryInFeature(port, context.threadId, target.featureId);
      const note = port.state.addNote({
        featureId: target.featureId,
        threadId: context.threadId ?? null,
        directory,
        note: parsed,
      });
      if (note === null) return "Could not record the note: the feature's note log is full.";
      return `Recorded note #${note.seq} (${note.kind}) on ${quoteName(target.name)}. State version: v${port.state.stateVersion(target.featureId)}.`;
    },
  });

  registry.register({
    name: "harbor_feature_ask",
    description:
      "Ask the person a structured question about a feature. The question opens as Q<n> in Feature Hub, is visible to sibling threads in their context, and waits for a person's answer. Use this instead of guessing when a decision needs a human.",
    parameters: z.object({
      feature_id: z
        .string()
        .min(1)
        .optional()
        .describe("Feature id, slug, or name from harbor_feature_list. Omit for this thread's feature."),
      question: z.string().min(1).max(300).describe("The question, one line."),
      context: z
        .string()
        .max(600)
        .optional()
        .describe("Why it matters or what you already checked."),
    }),
    async execute(params, context) {
      const target = await resolveFeatureTarget(port, params.feature_id, context.threadId);
      if ("error" in target) return target.error;
      if (port.state === undefined) return "Feature state is not available in this build.";
      const parsed = readQuestionInput({ question: params.question, context: params.context });
      if (parsed === null) return "A question needs non-empty text.";
      const directory = await threadDirectoryInFeature(port, context.threadId, target.featureId);
      const asked = port.state.askQuestion({
        featureId: target.featureId,
        threadId: context.threadId ?? null,
        directory,
        question: parsed,
      });
      if (asked === null) return "Could not record the question: the feature's question list is full.";
      return `Asked Q${asked.seq}: ${quoteName(asked.question)}. A person answers it in Feature Hub; sibling threads see it as open. State version: v${port.state.stateVersion(target.featureId)}.`;
    },
  });

  registry.register({
    name: "harbor_feature_plan",
    description:
      "Propose a plan of parallel tasks for a feature (replaces any previous un-dispatched suggestion). Each task names a title, the prompt an agent should run, and optionally a repository folder. A person reviews and dispatches them from Feature Hub.",
    parameters: z.object({
      feature_id: z
        .string()
        .min(1)
        .optional()
        .describe("Feature id, slug, or name from harbor_feature_list. Omit for this thread's feature."),
      tasks: z
        .array(
          z.object({
            title: z.string().min(1).max(120),
            prompt: z.string().min(1).max(4_000),
            directory: z
              .string()
              .min(1)
              .optional()
              .describe("Repository folder inside the feature; omit for the feature root."),
            provider_id: z.string().min(1).max(120).optional(),
            model: z.string().min(1).max(200).optional(),
            reasoning_level: z.string().min(1).max(60).optional(),
          }),
        )
        .min(1)
        .max(12),
    }),
    async execute(params, context) {
      const target = await resolveFeatureTarget(port, params.feature_id, context.threadId);
      if ("error" in target) return target.error;
      if (port.state === undefined) return "Feature state is not available in this build.";
      const parsed = readPlanInput(
        params.tasks.map((task) => ({
          title: task.title,
          prompt: task.prompt,
          directory: task.directory,
          providerId: task.provider_id,
          model: task.model,
          reasoningLevel: task.reasoning_level,
        })),
      );
      if (parsed.length === 0) return "A plan needs at least one task with a title and prompt.";
      const saved = port.state.proposePlan(target.featureId, parsed);
      if (saved === null) return "Could not save the plan: the feature already holds the maximum number of tasks.";
      return [
        `Proposed ${saved.length} task${saved.length === 1 ? "" : "s"} for ${quoteName(target.name)} (waiting for a person's go-ahead in Feature Hub):`,
        ...saved.map(
          (task) =>
            `- ${task.id} ${quoteName(task.title)}${task.directory === null ? "" : ` in ${task.directory}/`}`,
        ),
        `State version: v${port.state.stateVersion(target.featureId)}.`,
      ].join("\n");
    },
  });

  registry.register({
    name: "harbor_inbox",
    description:
      "List what needs a person across Harbor features: threads waiting or failed, draft decisions, open questions, proposed plans, blockers, and parked features due to wake. Use when asked what needs attention or what to work on next.",
    parameters: z.object({
      limit: z.number().int().min(1).max(50).optional().describe("Return at most N features (default 10)."),
    }),
    async execute(params) {
      if (port.state === undefined) return "Feature state is not available in this build.";
      const entries = await port.state.inbox();
      const attention = entries
        .filter(
          (entry) =>
            entry.needsYou > 0 ||
            entry.failed > 0 ||
            entry.draftDecisions > 0 ||
            entry.openQuestions > 0 ||
            entry.suggestedTasks > 0 ||
            entry.blockers > 0 ||
            entry.wakeAt !== null,
        )
        .slice(0, params.limit ?? 10);
      if (attention.length === 0) return "Nothing needs you right now.";
      const lines = attention.map((entry) => {
        const bits = [
          entry.needsYou > 0 ? `${entry.needsYou} needs you` : null,
          entry.failed > 0 ? `${entry.failed} failed` : null,
          entry.working > 0 ? `${entry.working} working` : null,
          entry.draftDecisions > 0 ? `${entry.draftDecisions} draft decision${entry.draftDecisions === 1 ? "" : "s"}` : null,
          entry.openQuestions > 0 ? `${entry.openQuestions} open question${entry.openQuestions === 1 ? "" : "s"}` : null,
          entry.suggestedTasks > 0 ? `${entry.suggestedTasks} suggested task${entry.suggestedTasks === 1 ? "" : "s"}` : null,
          entry.blockers > 0 ? `${entry.blockers} blocker${entry.blockers === 1 ? "" : "s"}` : null,
          entry.wakeAt !== null ? `wakes ${new Date(entry.wakeAt).toISOString()}` : null,
        ].filter((bit): bit is string => bit !== null);
        return `- ${quoteName(entry.name)} (${entry.featureId}) [${entry.state}] ${bits.join(", ")}`;
      });
      return `Needs attention (${attention.length})\n${lines.join("\n")}`;
    },
  });
}

async function threadDirectoryInFeature(
  port: FeatureAgentPort,
  threadId: string | null | undefined,
  featureId: string,
): Promise<string | null> {
  if (threadId === undefined || threadId === null) return null;
  const location = await port.threadLocation(threadId).catch(() => ({
    path: null,
    environmentId: null,
  }));
  const path = location.path;
  if (path === null) return null;
  const member = port
    .membersOf(featureId)
    .find((candidate) => path === candidate.path || path.startsWith(`${candidate.path}/`));
  return member?.directory ?? null;
}
