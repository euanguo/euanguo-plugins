import type { ExperimentalTabReference } from "@get-bb/plugin-sdk/app";

export const EVOLVE_THREAD_TAB_REF: ExperimentalTabReference & {
  readonly availability: "fixed";
} = {
  id: "evolve-thread-tab",
  context: { kind: "thread" },
  availability: "fixed",
};
