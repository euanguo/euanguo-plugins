export const EVOLVE_PANEL_PATH = "evolve";

export const EVOLVE_SECTIONS = [
  "overview",
  "memory",
  "wiki",
  "rules",
  "health",
  "sessions",
  "codegraph",
] as const;

export type EvolveSection = (typeof EVOLVE_SECTIONS)[number];

export interface ParsedEvolveRoute {
  readonly projectKey: string | null;
  readonly section: EvolveSection;
}

export function isEvolveSection(value: string): value is EvolveSection {
  return (EVOLVE_SECTIONS as readonly string[]).includes(value);
}

export function parseEvolveSubPath(subPath: string): ParsedEvolveRoute {
  const parts = subPath
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });

  if (parts.length === 0) {
    return { projectKey: null, section: "overview" };
  }
  if (parts.length === 1) {
    const first = parts[0] ?? "";
    if (isEvolveSection(first)) {
      return { projectKey: null, section: first };
    }
    return { projectKey: first || null, section: "overview" };
  }
  const projectKey = parts[0] || null;
  const candidateSection = parts[1] ?? "overview";
  return {
    projectKey,
    section: isEvolveSection(candidateSection) ? candidateSection : "overview",
  };
}

export function formatEvolveSubPath(
  projectKey: string | null,
  section: EvolveSection,
): string {
  if (!projectKey) return section === "overview" ? "" : section;
  return `${projectKey}/${section}`;
}
