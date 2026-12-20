import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { GateTier } from "../../lib/domain-types.ts";

/**
 * Host-owned gate execution.
 *
 * A gate is only evidence when the host ran it: the command set is hashed, the
 * tree it ran on is fingerprinted, and "no commands configured" is reported as
 * unconfigured — never as a pass. Detection suggests commands from repository
 * metadata; it never invents a green result.
 */

const MAX_DETECTED_GATES = 16;

export interface DetectedGate {
  readonly tier: GateTier;
  readonly commands: string[];
  readonly source: string;
}

export interface DetectedGates {
  readonly gates: DetectedGate[];
}

function readSmallFile(absPath: string, maxBytes = 512 * 1024): string | null {
  try {
    const stats = statSync(absPath);
    if (!stats.isFile() || stats.size > maxBytes) return null;
    return readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

function detectPackageManager(repoPath: string): string {
  if (existsSync(path.join(repoPath, "pnpm-lock.yaml"))) return "pnpm run";
  if (existsSync(path.join(repoPath, "yarn.lock"))) return "yarn";
  if (
    existsSync(path.join(repoPath, "bun.lock")) ||
    existsSync(path.join(repoPath, "bun.lockb"))
  ) {
    return "bun run";
  }
  return "npm run";
}

function detectNodeGates(repoPath: string): DetectedGate[] {
  const raw = readSmallFile(path.join(repoPath, "package.json"));
  if (raw === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const scripts = Reflect.get(parsed as Record<string, unknown>, "scripts");
  if (typeof scripts !== "object" || scripts === null) return [];
  const scriptRecord = scripts as Record<string, unknown>;

  const runner = detectPackageManager(repoPath);
  const hasScript = (name: string): boolean => {
    const value = scriptRecord[name];
    return typeof value === "string" && value.trim().length > 0;
  };
  const commandFor = (name: string): string =>
    name === "test" && runner === "npm run" ? "npm test" : `${runner} ${name}`;

  const gates: DetectedGate[] = [];
  const fast = ["typecheck", "type-check", "lint", "test:unit"].filter(hasScript);
  if (fast.length > 0) {
    gates.push({
      tier: "fast",
      commands: fast.map(commandFor),
      source: "package.json",
    });
  }
  const milestone = ["check", "build", "test:e2e", "test:integration"].filter(
    hasScript,
  );
  if (milestone.length > 0) {
    gates.push({
      tier: "milestone",
      commands: milestone.map(commandFor),
      source: "package.json",
    });
  } else if (hasScript("test")) {
    gates.push({
      tier: "milestone",
      commands: [commandFor("test")],
      source: "package.json",
    });
  }
  return gates;
}

function detectMakeGates(repoPath: string): DetectedGate[] {
  const makefile = readSmallFile(path.join(repoPath, "Makefile"));
  if (makefile === null) return [];
  const targets = new Set(
    makefile
      .split(/\r?\n/u)
      .map((line) => /^([A-Za-z0-9_.-]+)\s*:(?!=)/u.exec(line)?.[1])
      .filter((target): target is string => target !== undefined),
  );
  const fast = ["lint", "check", "typecheck"].filter((name) => targets.has(name));
  const milestone = ["test", "build", "e2e"].filter((name) => targets.has(name));
  const gates: DetectedGate[] = [];
  if (fast.length > 0) {
    gates.push({
      tier: "fast",
      commands: fast.map((name) => `make ${name}`),
      source: "Makefile",
    });
  }
  if (milestone.length > 0) {
    gates.push({
      tier: "milestone",
      commands: milestone.map((name) => `make ${name}`),
      source: "Makefile",
    });
  }
  return gates;
}

function detectCargoGates(repoPath: string): DetectedGate[] {
  if (!existsSync(path.join(repoPath, "Cargo.toml"))) return [];
  return [
    { tier: "fast", commands: ["cargo check"], source: "Cargo.toml" },
    { tier: "milestone", commands: ["cargo test"], source: "Cargo.toml" },
  ];
}

function detectPythonGates(repoPath: string): DetectedGate[] {
  const pyproject = readSmallFile(path.join(repoPath, "pyproject.toml"));
  if (pyproject === null) return [];
  const gates: DetectedGate[] = [];
  if (pyproject.includes("ruff")) {
    gates.push({ tier: "fast", commands: ["ruff check ."], source: "pyproject.toml" });
  }
  if (pyproject.includes("pytest")) {
    gates.push({ tier: "milestone", commands: ["pytest"], source: "pyproject.toml" });
  }
  return gates;
}

export function detectProjectGates(input: {
  readonly repoPath: string;
}): DetectedGates {
  if (!existsSync(input.repoPath)) return { gates: [] };
  const detected = [
    ...detectNodeGates(input.repoPath),
    ...detectMakeGates(input.repoPath),
    ...detectCargoGates(input.repoPath),
    ...detectPythonGates(input.repoPath),
  ];

  const seen = new Set<string>();
  const gates: DetectedGate[] = [];
  for (const gate of detected) {
    const commands = gate.commands
      .map((command) => command.trim())
      .filter((command) => command.length > 0)
      .slice(0, 32);
    if (commands.length === 0) continue;
    const key = `${gate.tier}:${commands.join("&&")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    gates.push({ tier: gate.tier, commands, source: gate.source });
    if (gates.length >= MAX_DETECTED_GATES) break;
  }
  return { gates };
}
