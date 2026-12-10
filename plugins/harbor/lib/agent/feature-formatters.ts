/**
 * Formatting helpers and feature instructions for Harbor Feature agent tools.
 */

import type { AgentAccessTier } from "../domain/agent-access.ts";
import type {
  FeatureDecision,
  FeatureDispatchPolicy,
  FeatureMeta,
  FeatureRef,
} from "../domain/feature-meta.ts";
import type { FeatureThreadOrigin } from "../domain/feature-membership.ts";
import {
  isDraftFeature,
  isDraftFeatureName,
  type Feature,
  type FeatureMember,
} from "../domain/features.ts";
import { quoteName } from "./instructions.ts";

export interface FeatureRepositoryOutcome {
  readonly repository: string;
  readonly outcome: "created" | "reused" | "blocked";
  readonly path: string | null;
  readonly branch: string | null;
  readonly role?: "worktree" | "ref";
  readonly setup: readonly string[];
  readonly reason: string | null;
}

export interface FeatureThreadSummaryRow {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly location: string;
  readonly origin: "root" | "member" | "adopted" | "linked";
  readonly parentThreadId: string | null;
}

export interface LocatedFeatureContext {
  readonly feature: Feature;
  readonly members: readonly FeatureMember[];
  readonly inRoot: boolean;
  readonly origin?: FeatureThreadOrigin;
}

export const BRIEF_SECTIONS = ["brief", "refs", "decisions", "threads", "dispatch"] as const;

export function describeFeatureOutcomes(outcomes: readonly FeatureRepositoryOutcome[]): string {
  return outcomes
    .map((outcome) => {
      if (outcome.outcome === "blocked") {
        return `- ${outcome.repository || "?"}: not added. ${outcome.reason ?? ""}`;
      }
      const verb = outcome.outcome === "created" ? "added" : "already there";
      const setup = outcome.setup.length > 0 ? ` ${outcome.setup.join(" ")}` : "";
      return `- ${outcome.repository}: ${verb} at ${outcome.path} on ${outcome.branch}.${setup}`;
    })
    .join("\n");
}

export function describeMeta(
  meta: FeatureMeta,
  fleet: readonly FeatureThreadSummaryRow[] = [],
  dispatchPolicy: FeatureDispatchPolicy | null = null,
  options?: {
    readonly sections?: ReadonlySet<(typeof BRIEF_SECTIONS)[number]>;
    readonly decisionStatus?: "all" | "confirmed" | "draft";
    readonly decisionLimit?: number;
    readonly concise?: boolean;
  },
): string {
  const { brief } = meta;
  const sections = options?.sections ?? new Set(BRIEF_SECTIONS);
  const parts: string[] = [];

  if (sections.has("brief")) {
    const field = (label: string, value: string) =>
      value.trim().length === 0 ? "" : `${label}: ${value.trim()}`;
    const requirement = [
      field("Goal", brief.goal),
      field("Not this work", brief.nonGoals),
      field("Acceptance", brief.acceptance),
      field("Notes", brief.notes),
    ].filter((line) => line.length > 0);
    parts.push(
      requirement.length === 0
        ? "Requirement: nothing written yet."
        : `Requirement\n${requirement.join("\n")}`,
    );
    if (brief.openQuestions.length > 0) {
      parts.push(`Open questions\n${brief.openQuestions.map((item) => `- ${item}`).join("\n")}`);
    }
    if (brief.blockers.length > 0) {
      parts.push(`Blockers\n${brief.blockers.map((item) => `- ${item}`).join("\n")}`);
    }
  }

  if (sections.has("refs")) {
    parts.push(
      meta.refs.length === 0
        ? "References: none."
        : `References\n${meta.refs.map(describeRef).join("\n")}`,
    );
  }

  if (sections.has("decisions")) {
    const statusFilter = options?.decisionStatus ?? "all";
    let decisions = meta.decisions.filter(
      (d) => statusFilter === "all" || d.status === statusFilter,
    );
    if (options?.decisionLimit !== undefined && decisions.length > options.decisionLimit) {
      decisions = decisions.slice(-options.decisionLimit);
    }
    parts.push(
      decisions.length === 0
        ? "Decisions: none."
        : `Decisions\n${decisions.map((d) => describeDecision(d, options?.concise ?? false)).join("\n")}`,
    );
  }

  if (sections.has("dispatch") && dispatchPolicy !== null) {
    const p = dispatchPolicy;
    const settings = [
      p.defaultProvider ? `provider=${p.defaultProvider}` : null,
      p.defaultModel ? `model=${p.defaultModel}` : null,
      p.defaultReasoning ? `reasoning=${p.defaultReasoning}` : null,
      `autoAttachBrief=${p.autoAttachBrief ? "true" : "false"}`,
    ].filter((entry): entry is string => entry !== null);
    if (
      p.defaultProvider !== null ||
      p.defaultModel !== null ||
      p.defaultReasoning !== null ||
      !p.autoAttachBrief
    ) {
      parts.push(`Dispatch defaults: ${settings.join(", ")}`);
    }
  }

  if (sections.has("threads") && fleet.length > 0) {
    const lines = fleet.map((row) => {
      const parent = row.parentThreadId === null ? "" : ` (parent: ${row.parentThreadId})`;
      return `- ${row.id} [${row.status}, ${row.location}] ${quoteName(row.title)}${parent}`;
    });
    parts.push(`Active threads (${fleet.length})\n${lines.join("\n")}`);
  }
  return parts.join("\n\n");
}

function describeRef(ref: FeatureRef): string {
  const id = ref.refId === null ? "" : ` ${ref.refId}`;
  const link = ref.url === null ? "" : ` ${ref.url}`;
  return `- ${ref.kind}${id}: ${ref.title}${link}`;
}

function describeDecision(decision: FeatureDecision, concise = false): string {
  const headline = `- #${decision.seq} [${decision.status}, ${decision.author}] ${decision.title} — ${decision.choice}`;
  if (concise) return headline;
  const lines = [headline];
  if (decision.supersedes !== null) {
    lines.push(`  Supersedes #${decision.supersedes}.`);
  }
  if (decision.supersededBy !== null) {
    lines.push(`  Superseded by #${decision.supersededBy}.`);
  }
  if (decision.rationale.trim().length > 0) {
    lines.push(`  Why: ${decision.rationale.trim()}`);
  }
  if (decision.alternativesRejected.length > 0) {
    lines.push(`  Rejected: ${decision.alternativesRejected.join(" · ")}`);
  }
  if (decision.impact.trim().length > 0) {
    lines.push(`  Impact: ${decision.impact.trim()}`);
  }
  return lines.join("\n");
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderWorkspaceFoldersXml(located: LocatedFeatureContext): string {
  const { feature, members } = located;
  const lines = ["<workspace_folders>"];
  if (feature.rootPath !== null) {
    lines.push(
      `  <folder role="root" phase="${escapeXmlAttr(feature.phase ?? "materialized")}" path="${escapeXmlAttr(feature.rootPath)}" name="${escapeXmlAttr(feature.name)}" />`,
    );
  }
  for (const member of members) {
    const role = member.role ?? "worktree";
    const readonlyAttr = role === "ref" ? ' readonly="true"' : "";
    const branchAttr = member.branch === null ? "" : ` branch="${escapeXmlAttr(member.branch)}"`;
    const parentAttr = member.parentDirectory
      ? ` parent="${escapeXmlAttr(member.parentDirectory)}"`
      : "";
    lines.push(
      `  <folder role="${role}"${readonlyAttr} directory="${escapeXmlAttr(member.directory)}" path="${escapeXmlAttr(member.path)}" repo="${escapeXmlAttr(member.repository)}"${branchAttr}${parentAttr} />`,
    );
  }
  lines.push("</workspace_folders>");
  return lines.join("\n");
}

/**
 * Short context injected into threads running inside a Harbor feature folder.
 */
export function featureInstructions(
  located: LocatedFeatureContext,
  options?: { readonly tier?: AgentAccessTier },
): string {
  const { feature, members, inRoot, origin } = located;
  const tier = options?.tier ?? "read-only";
  const here =
    origin === "linked"
      ? `This thread is linked to feature ${quoteName(feature.name)} (folder ${feature.rootPath ?? "none"}).`
      : origin === "adopted"
        ? `This thread runs in an external worktree adopted into feature ${quoteName(feature.name)} (folder ${feature.rootPath ?? "none"}).`
        : inRoot
          ? `This thread runs in the feature folder ${feature.rootPath} itself.`
          : `This thread runs inside one repository of the feature; its siblings are next to it under ${feature.rootPath}.`;
  const list =
    members.length === 0
      ? tier === "full"
        ? "It has no repositories yet; harbor_feature_repos brings them in."
        : "It has no repositories yet."
      : `Repositories: ${members.map((member) => `${member.directory}/ (${member.role === "ref" ? "read-only ref" : (member.branch ?? "detached")})`).join(", ")}.`;
  const isDraft = isDraftFeature(feature);
  const isDiscussionDraft =
    isDraft ||
    isDraftFeatureName(feature.name) ||
    (members.length > 0 && members.every((member) => member.role === "ref"));
  const infoHint =
    tier === "full"
      ? [
          ...(isDiscussionDraft
            ? [
                isDraft
                  ? "Draft/discussion mode: this draft is isolated under harbor-drafts; after aligning on requirements with the user, update brief/decisions/links via harbor_feature_meta, then call harbor_feature_lifecycle(action='materialize') once confirmed to promote into harbor-features/<slug> and initialize writable branches."
                  : "Draft/discussion mode: update brief/decisions/links via harbor_feature_meta, and use harbor_feature_lifecycle(action='materialize') + harbor_feature_repos once confirmed.",
              ]
            : []),
          "Use harbor_feature_meta for brief, decisions, and links; use harbor_feature_lifecycle to rename, materialize, finish, park/unpark, or delete features.",
        ]
      : [];
  return [
    `## Harbor feature ${quoteName(feature.name)}`,
    here,
    list,
    `Read ${feature.rootPath}/AGENTS.md before acting: it has the working rules, what this work is for, and the decisions that stand. Call harbor_feature_brief when you need the full reasoning.`,
    "Run git with -C <repository folder>; the feature folder is not a repository. Never modify files inside readonly ref folders.",
    ...infoHint,
    renderWorkspaceFoldersXml(located),
  ].join("\n");
}
