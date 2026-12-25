export const PREFERRED_PROVIDER_ORDER = [
  "claude-code",
  "codex",
  "pi",
  "acp-hermes-agent",
  "antigravity-pro",
] as const;

export function buildCandidateProviderOrder(
  providers: readonly { readonly id: string; readonly available: boolean }[],
): string[] {
  const availableIds = providers
    .filter((provider) => provider.available)
    .map((provider) => provider.id);
  const ordered: string[] = [];
  for (const preferred of PREFERRED_PROVIDER_ORDER) {
    if (availableIds.includes(preferred) && !ordered.includes(preferred)) {
      ordered.push(preferred);
    }
  }
  for (const id of availableIds) {
    if (!ordered.includes(id)) {
      ordered.push(id);
    }
  }
  return ordered;
}
