import type { PluginRpcContract } from "@get-bb/plugin-sdk";

export function defineRpcContract<const Contract extends PluginRpcContract>(
  contract: Contract,
): Contract {
  return contract;
}
