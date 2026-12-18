import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { workflowHarnessHostContract } from "./lib/host-contract.ts";

/**
 * The machine side of Workflow Harness.
 *
 * Everything that touches a checkout — git hardening, worktree lifecycle,
 * project gates — lands here in later milestones. M0 ships the contract and the
 * one capability the server cannot answer for itself: where plugin data lives.
 */
export default experimental_defineHostEntry({
  contract: workflowHarnessHostContract,
  handlers: {
    readDataDirectory: (_input, context) => ({
      dataDir: context.experimental_paths.dataDir,
    }),
  },
});
