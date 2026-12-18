import type { BbPluginApi } from "@get-bb/plugin-sdk";

/**
 * Workflow Harness server entry.
 *
 * M0 is deliberately inert: the plugin must load, surface its panel and settings
 * section, and pass the repository gates without a graph engine yet. The kernel,
 * store and action router arrive in later milestones.
 */
export default function register(bb: BbPluginApi): void {
  bb.log.info(
    "Workflow Harness loaded (M0 scaffold: structural and boundary gates only)",
  );
}
