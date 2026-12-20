import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createBelayServerRuntime } from "./server/runtime.ts";

export { createBelayServerRuntime } from "./server/runtime.ts";
export type { BelayServerRuntime, CreateBelayServerRuntimeOptions } from "./server/runtime.ts";

export default function register(bb: BbPluginApi): void {
  createBelayServerRuntime({ bb });
  bb.log.info("Belay loaded: pure core wired with 4+1 ACI tools, CLI, and @belay mentions");
}
