import { z } from "zod";

/**
 * Layer 0 contract shared by the plugin server and the host entry.
 *
 * `lib/` may not reach for Node builtins, the BB plugin SDK, SQLite, or React:
 * this module is the only description of the machine side that both layers can
 * agree on without either importing the other.
 */

/** One host method: what it accepts and what it answers. */
export interface HostMethodContract {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  readonly experimental_description?: string;
  readonly experimental_retryable?: boolean;
}

export const readDataDirectoryInputSchema = z.object({});

export const readDataDirectoryOutputSchema = z.object({
  dataDir: z.string().min(1),
});

/**
 * Where the machine keeps plugin data: presets, run snapshots and worktree
 * registries all live under it. The server cannot read a filesystem, so it asks
 * the host that owns the workspace.
 */
export const workflowHarnessHostContract = {
  readDataDirectory: {
    input: readDataDirectoryInputSchema,
    output: readDataDirectoryOutputSchema,
    experimental_retryable: true,
    experimental_description:
      "Return the BB data directory owned by the host that runs this workspace.",
  },
} as const satisfies Readonly<Record<string, HostMethodContract>>;

export type WorkflowHarnessHostContract = typeof workflowHarnessHostContract;

export type ReadDataDirectoryInput = z.infer<typeof readDataDirectoryInputSchema>;
export type ReadDataDirectoryOutput = z.infer<typeof readDataDirectoryOutputSchema>;
