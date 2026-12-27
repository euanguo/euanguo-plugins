/**
 * Consolidated Feature and Feature Hub RPC handlers (6 domain methods).
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";

import {
  featureNameIntent,
  generateDraftFeatureName,
} from "../../lib/domain/features.ts";
import type { FeaturePresetStore } from "../../lib/stores/feature-preset-store.ts";
import type { HarborRpcHandlers } from "../contract.ts";
import type { FeatureService } from "../feature/service.ts";

export function featureHandlers(deps: {
  readonly bb: BbPluginApi;
  readonly service: FeatureService;
  readonly presets: FeaturePresetStore;
}): HarborRpcHandlers<
  | "featureLifecycle"
  | "featureRepos"
  | "featureThreads"
  | "featureMeta"
  | "featurePresets"
  | "featureGit"
> {
  const { bb, service, presets } = deps;

  return {
    async featureLifecycle(input) {
      switch (input.action) {
        case "create": {
          const trimmed = input.name.trim();
          const resolvedName =
            trimmed.length === 0
              ? generateDraftFeatureName(
                  new Set(service.snapshot().features.map((feature) => feature.name)),
                )
              : featureNameIntent(trimmed);
          if (resolvedName === null) {
            throw new Error("A feature needs a name of up to 60 characters.");
          }
          const created = await service.create({
            name: resolvedName,
            slug: input.slug,
            ...(input.draft === undefined ? {} : { draft: input.draft }),
            baseBranch: input.baseBranch ?? null,
            repositories: input.repositories.map((repo) => ({
              projectId: repo.projectId,
              branch: repo.branch,
              ...(repo.role === undefined ? {} : { role: repo.role }),
              baseBranch: repo.baseBranch ?? null,
            })),
          });
          return { feature: created.feature, repositories: created.repositories };
        }
        case "materialize": {
          const resolvedName =
            input.name === undefined ? undefined : featureNameIntent(input.name);
          if (resolvedName === null) {
            throw new Error("A feature needs a name of up to 60 characters.");
          }
          return service.materialize({
            featureId: input.featureId,
            ...(resolvedName === undefined ? {} : { name: resolvedName }),
            ...(input.slug === undefined ? {} : { slug: input.slug }),
          });
        }
        case "rename": {
          const stored = featureNameIntent(input.name);
          if (stored === null) return { ok: false };
          return { ok: await service.rename(input.featureId, stored) };
        }
        case "park":
          return {
            feature: await service.park({
              featureId: input.featureId,
              reason: input.reason ?? null,
              note: input.note ?? null,
              wakeAt: input.wakeAt ?? null,
              wakeOnActivity: input.wakeOnActivity ?? false,
            }),
          };
        case "unpark":
          return { feature: await service.unpark(input.featureId) };
        case "promote": {
          const result = await service.promoteToFeature({
            environmentId: input.environmentId,
            name: input.name,
            slug: input.slug ?? null,
            baseBranch: input.baseBranch ?? null,
            additionalRepositories: input.additionalRepositories?.map((repo) => ({
              projectId: repo.projectId,
              branch: repo.branch ?? null,
              ...(repo.role === undefined ? {} : { role: repo.role }),
              baseBranch: repo.baseBranch ?? null,
            })),
          });
          return {
            feature: result.feature,
            adoptedEnvironmentId: result.adoptedEnvironmentId,
            repositories: result.repositories,
          };
        }
        case "adoptWorkspace":
          return {
            ok: service.adopt({
              environmentId: input.environmentId,
              featureId: input.featureId,
            }),
          };
        case "inspectRemoval": {
          const surveyed = await service.survey(input.featureId, {
            deletesBranches: input.deletesBranches,
          });
          return {
            featureName: surveyed.feature.name,
            rootPath: surveyed.feature.rootPath,
            repositories: surveyed.members.map((member) => member.directory),
            threadCount: surveyed.threadCount,
            createdBranches: service.createdBranchCount(input.featureId),
            warnings: surveyed.warnings,
            requiresConfirmation: surveyed.requiresConfirmation,
          };
        }
        case "finish":
          return service.finish(input.featureId, input.acknowledged);
        case "reopen":
          await service.reopen(input.featureId);
          return { ok: true };
        case "delete":
          return service.remove({
            featureId: input.featureId,
            acknowledged: input.acknowledged,
            deleteBranches: input.deleteBranches,
          });
      }
    },

    async featureRepos(input) {
      switch (input.action) {
        case "plan": {
          const plans = await Promise.all(
            input.repositories.map((repository) =>
              service.plan({ featureId: input.featureId, ...repository }),
            ),
          );
          return {
            plans: plans.map((plan) => ({
              projectId: plan.projectId,
              repository: plan.repository,
              branch: plan.branch,
              path: plan.path,
              outcome: plan.outcome,
              newBranch: plan.newBranch,
              base: plan.base,
              reason: plan.reason,
              ...(plan.role === undefined ? {} : { role: plan.role }),
            })),
          };
        }
        case "add":
          return {
            results: await service.addRepositories({
              featureId: input.featureId,
              baseBranch: input.baseBranch ?? null,
              repositories: input.repositories,
            }),
          };
        case "renameBranch":
          return service.renameMemberBranch({
            featureId: input.featureId,
            directory: input.directory,
            branch: input.branch,
          });
        case "addRefRepo":
          return {
            result: await service.addReferenceRepo({
              featureId: input.featureId,
              projectId: input.projectId,
            }),
          };
        case "removeRefRepo":
          return service.removeReferenceRepo({
            featureId: input.featureId,
            directory: input.directory,
          });
        case "upgradeRefRepo":
          return {
            result: await service.upgradeReferenceRepo({
              featureId: input.featureId,
              directory: input.directory,
              branch: input.branch ?? null,
              baseBranch: input.baseBranch ?? null,
            }),
          };
        case "remove":
          return service.removeRepository({
            featureId: input.featureId,
            directory: input.directory,
            force: input.force,
          });
      }
    },

    async featureThreads(input) {
      switch (input.action) {
        case "link":
          return {
            ok: service.linkThread({
              featureId: input.featureId,
              threadId: input.threadId,
              linkedBy: "user",
            }),
          };
        case "unlink":
          return { ok: service.unlinkThread(input.threadId) };
        case "dispatch": {
          const result = await service.dispatchThread({
            featureId: input.featureId,
            directory: input.directory ?? null,
            prompt: input.prompt,
            title: input.title ?? null,
            parentThreadId: input.parentThreadId ?? null,
            providerId: input.providerId ?? null,
            model: input.model ?? null,
            reasoningLevel: input.reasoningLevel ?? null,
            ...(input.attachBrief === undefined ? {} : { attachBrief: input.attachBrief }),
          });
          return { threadId: result.threadId };
        }
        case "setDispatchPolicy":
          return {
            policy: await service.setDispatchPolicy(input.featureId, input.policy),
          };
      }
    },

    async featureMeta(input) {
      switch (input.action) {
        case "get":
          return service.meta(input.featureId);
        case "updateBrief":
          return { brief: await service.setBrief(input.featureId, input.brief) };
        case "addExternalLink":
          return { ref: await service.addRef(input.featureId, input.ref) };
        case "removeExternalLink":
          return { ok: await service.removeRef(input.featureId, input.refId) };
        case "addDecision": {
          const decision = await service.addDecision({
            ...input,
            status: "confirmed",
            author: "human",
          });
          return { decision };
        }
        case "confirmDecision": {
          const ok = await service.confirmDecision(input.featureId, input.decisionId);
          const decision = service
            .meta(input.featureId)
            .decisions.find((entry) => entry.id === input.decisionId);
          if (!ok || decision === undefined) {
            throw new Error(
              "That draft could not be confirmed; it may no longer be a draft.",
            );
          }
          return { decision };
        }
        case "deleteDecisionDraft":
          return {
            ok: await service.removeDraft(input.featureId, input.decisionId),
          };
        case "getState":
          return {
            state: {
              notes: [...service.notes(input.featureId)],
              questions: [...service.questions(input.featureId)],
              tasks: [...service.tasks(input.featureId)],
              stateVersion: service.stateVersion(input.featureId),
            },
          };
        case "addNote":
          return {
            note: service.addNote({
              featureId: input.featureId,
              threadId: null,
              directory: null,
              note: { kind: input.kind, body: input.body },
              actor: "human",
            }),
          };
        case "askQuestion":
          return {
            question: service.askQuestion({
              featureId: input.featureId,
              threadId: null,
              directory: null,
              question: { question: input.question, context: input.context },
              actor: "human",
            }),
          };
        case "answerQuestion":
          return {
            question: service.answerQuestion({
              featureId: input.featureId,
              questionId: input.questionId,
              answer: input.answer,
              answeredBy: "human",
            }),
          };
        case "setPlan":
          return {
            tasks: [
              ...service.proposePlan(
                input.featureId,
                input.tasks.map((task) => ({
                  title: task.title,
                  prompt: task.prompt,
                  directory: task.directory ?? null,
                  providerId: task.providerId ?? null,
                  model: task.model ?? null,
                  reasoningLevel: task.reasoningLevel ?? null,
                })),
                "human",
              ),
            ],
          };
        case "setTaskStatus":
          return {
            task: service.setTaskStatus({
              featureId: input.featureId,
              taskId: input.taskId,
              status: input.status,
            }),
          };
        case "dispatchTask": {
          const task = service
            .tasks(input.featureId)
            .find((candidate) => candidate.id === input.taskId);
          if (task === undefined) {
            throw new Error("That suggested task no longer exists.");
          }
          if (task.status !== "suggested") {
            throw new Error(`That task is already ${task.status}.`);
          }
          const dispatched = await service.dispatchThread({
            featureId: input.featureId,
            directory: task.directory,
            prompt: task.prompt,
            title: task.title,
            providerId: task.providerId,
            model: task.model,
            reasoningLevel: task.reasoningLevel,
            taskId: task.id,
          });
          return { threadId: dispatched.threadId };
        }
      }
    },

    async featurePresets(input) {
      switch (input.action) {
        case "list":
          return { presets: presets.list() };
        case "save": {
          const saved = presets.save({
            id: input.id ?? null,
            name: input.name,
            baseBranch: input.baseBranch ?? null,
            repos: input.repos,
          });
          if (saved === null) throw new Error("Could not save feature preset.");
          bb.rpc?.experimental_invalidate?.(["feature-presets"]);
          return { preset: saved };
        }
        case "delete": {
          const removed = presets.remove(input.id);
          if (removed) bb.rpc?.experimental_invalidate?.(["feature-presets"]);
          return { removed };
        }
        case "importCodeWorkspace":
          return service.importCodeWorkspace({
            hostId: input.hostId,
            filePath: input.filePath,
          });
      }
    },

    async featureGit(input) {
      switch (input.action) {
        case "status":
          return service.getFeatureGitStatus(input.featureId, input.baseBranch ?? null);
        case "diff":
          return service.readFeatureRepoDiff({
            featureId: input.featureId,
            directory: input.directory,
            filePath: input.filePath ?? null,
            includeUntracked: input.includeUntracked ?? true,
          });
        case "push":
          return service.pushFeatureRepo({
            featureId: input.featureId,
            directory: input.directory,
          });
        case "health":
          return service.inspectFeatureHealth({
            featureId: input.featureId,
            deletesBranches: input.deletesBranches,
          });
      }
    },
  };
}
