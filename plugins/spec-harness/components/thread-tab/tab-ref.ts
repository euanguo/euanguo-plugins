import type { ExperimentalTabReference } from "@get-bb/plugin-sdk/app";

export const SPEC_HARNESS_THREAD_TAB_REF: ExperimentalTabReference & {
  readonly availability: "fixed";
} = {
  id: "spec-harness-thread-tab",
  context: { kind: "thread" },
  availability: "fixed",
};
