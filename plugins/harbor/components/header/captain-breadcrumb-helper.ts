/**
 * Pure helper computing whether an active/paused Captain spans multiple
 * projects across its active crew. Kept free of React/SDK imports for direct
 * Node unit testing.
 */
import type { CaptainMemberRecord } from "../../lib/domain/captain.ts";

export function resolveCaptainCrossProjectCount(input: {
  readonly enabled: boolean;
  readonly captainThreadId: string;
  readonly captainProjectId: string | null | undefined;
  readonly isCaptain: boolean;
  readonly members: readonly Pick<
    CaptainMemberRecord,
    "captainThreadId" | "crewThreadId" | "state"
  >[];
  readonly threadProjectIds: ReadonlyMap<string, string>;
}): number | null {
  if (!input.enabled || !input.isCaptain) return null;
  const projects = new Set<string>();
  let hasDifferentProject = false;
  for (const member of input.members) {
    if (member.captainThreadId !== input.captainThreadId || member.state !== "active") {
      continue;
    }
    const projectId = input.threadProjectIds.get(member.crewThreadId);
    if (!projectId) continue;
    projects.add(projectId);
    if (input.captainProjectId && projectId !== input.captainProjectId) {
      hasDifferentProject = true;
    }
  }
  if (!hasDifferentProject && projects.size < 2) return null;
  if (input.captainProjectId && hasDifferentProject) {
    projects.add(input.captainProjectId);
  }
  return projects.size;
}
