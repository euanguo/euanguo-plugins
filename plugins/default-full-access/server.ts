import type { BbPluginApi } from "@get-bb/plugin-sdk";

export default function defaultFullAccess(bb: BbPluginApi): void {
  bb.settings.define({
    enabled: {
      type: "boolean",
      label: "Default New Thread composers to Full Access",
      description:
        "When a New Thread composer defaults to Approve for me (auto), automatically select Full Access while keeping Accept Edits and Approve for me available.",
      default: true,
    },
  });
}
