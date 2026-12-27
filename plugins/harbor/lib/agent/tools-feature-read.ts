/**
 * The read side of a feature's context: `harbor_feature_brief` serves the
 * static requirement/decisions AND the live state (questions, notes, tasks,
 * delta since a version). Split out of `tools-features.ts` for source shape.
 */

import { z } from "zod";
import { renderFeatureStateDelta } from "../domain/feature-context-card.ts";
import {
  BRIEF_SECTIONS,
  describeFeatureState,
  describeMeta,
} from "./feature-formatters.ts";
import { resolveFeatureTarget, type FeatureAgentPort } from "./tools-features.ts";
import type { AgentToolRegistry } from "./toolkit.ts";

export function registerFeatureReadTools(
  registry: AgentToolRegistry,
  port: FeatureAgentPort,
): void {
  registry.register({
    name: "harbor_feature_brief",
    description:
      "Read a feature's full context: requirement brief, links, decision log, open/answered questions, recent notes, planned tasks, dispatch defaults, active threads, and (with since_version) what changed since then. Accepts feature_id as id, slug, or name (omit for this thread's feature). Select sections or verbosity to keep output focused.",
    parameters: z.object({
      feature_id: z
        .string()
        .min(1)
        .optional()
        .describe("Feature id, slug, or name from harbor_feature_list. Omit for this thread's feature."),
      sections: z
        .array(z.enum(BRIEF_SECTIONS))
        .min(1)
        .max(8)
        .optional()
        .describe("Include only requested sections; omit 'threads' to avoid scanning live threads."),
      decision_status: z
        .enum(["all", "confirmed", "draft"])
        .default("all")
        .describe("Filter decision log entries by status."),
      decision_limit: z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .describe("Return at most the N most recent matching decisions."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(50)
        .optional()
        .describe("Return at most the N most recent notes."),
      since_version: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe(
          "State version you last saw; adds the events that happened after it. The response ends with the current State version.",
        ),
      verbosity: z
        .enum(["detailed", "concise"])
        .default("detailed")
        .describe("Concise omits threads (unless requested in sections), notes, and full decision rationales."),
    }),
    async execute(params, context) {
      const target = await resolveFeatureTarget(port, params.feature_id, context.threadId);
      if ("error" in target) return target.error;

      const wantedSections = new Set<(typeof BRIEF_SECTIONS)[number]>(
        params.sections && params.sections.length > 0 ? params.sections : BRIEF_SECTIONS,
      );
      const concise = params.verbosity === "concise";
      const shouldFetchThreads =
        wantedSections.has("threads") &&
        (params.sections?.includes("threads") === true || !concise);

      const fleet =
        shouldFetchThreads && port.listFeatureThreads
          ? await port.listFeatureThreads(target.featureId).catch(() => [])
          : [];
      const policy = wantedSections.has("dispatch")
        ? (port.dispatchPolicy?.(target.featureId) ?? null)
        : null;
      const meta = port.meta(target.featureId);
      const parts = [
        describeMeta(meta, fleet, policy, {
          sections: wantedSections,
          decisionStatus: params.decision_status,
          decisionLimit: params.decision_limit,
          concise,
        }),
      ];

      if (port.state !== undefined) {
        const state = port.state;
        const notes =
          wantedSections.has("notes") && !concise
            ? state.notes(target.featureId, params.limit ?? 10)
            : [];
        const delta =
          params.since_version === undefined
            ? undefined
            : renderFeatureStateDelta(
                state.eventsSince(target.featureId, params.since_version),
                params.since_version,
              );
        parts.push(
          describeFeatureState(
            {
              meta,
              notes,
              questions: state.questions(target.featureId),
              tasks: state.tasks(target.featureId),
              intent: null,
              stateVersion: state.stateVersion(target.featureId),
              directory: null,
            },
            {
              sections: wantedSections,
              concise,
              limit: params.limit,
              ...(delta === undefined || delta.length === 0 ? {} : { delta }),
            },
          ),
        );
      }

      return parts.filter((part) => part.length > 0).join("\n\n");
    },
  });
}
