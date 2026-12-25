function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface MentionCandidate {
  readonly slug?: string | null;
  readonly name?: string | null;
  readonly stewardSlug?: string | null;
  readonly stewardName?: string | null;
}

function candidateHandles(candidate: MentionCandidate): string[] {
  const handles = new Set<string>();
  for (const raw of [
    candidate.slug,
    candidate.name,
    candidate.stewardSlug,
    candidate.stewardName,
  ]) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim().replace(/^@+/, "");
    if (trimmed) handles.add(trimmed);
  }
  return [...handles];
}

/**
 * Boundary-aware `@handle` matching: prevents `@ai` from matching `@aiden`,
 * and ignores email-like `user@devops.com` occurrences.
 */
export function textMentionsCandidate(
  text: string,
  candidate: MentionCandidate,
): boolean {
  if (!text) return false;
  for (const handle of candidateHandles(candidate)) {
    const pattern = new RegExp(
      `(^|[^A-Za-z0-9_.-])@${escapeRegExp(handle)}(?![A-Za-z0-9_-])`,
      "i",
    );
    if (pattern.test(text)) return true;
  }
  return false;
}

export function findMentionedMemberIds<T extends MentionCandidate & { readonly stewardId: string }>(
  members: readonly T[],
  text: string,
): string[] {
  const ids: string[] = [];
  for (const member of members) {
    if (textMentionsCandidate(text, member)) ids.push(member.stewardId);
  }
  return ids;
}
