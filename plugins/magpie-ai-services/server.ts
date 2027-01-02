import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  DEFAULT_BASE_URL,
  DEFAULT_MAX_TOKENS,
  DEFAULT_MODEL,
  DEFAULT_REASONING_EFFORT,
  DEFAULT_STATUS_TIMEOUT_MS,
  DEFAULT_TEMPERATURE,
  checkMagpieStatus,
  completeWithMagpie,
} from "./client.ts";

export default function plugin(bb: BbPluginApi): void {
  const settings = bb.settings.define({
    baseUrl: {
      type: "string",
      label: "Base URL",
      description:
        "OpenAI-compatible API base URL (must end before /chat/completions, e.g. http://127.0.0.1:3425/v1).",
      default: DEFAULT_BASE_URL,
    },
    model: {
      type: "string",
      label: "Model",
      description:
        "Model ID used for BB thread titles and commit messages. Prefer a fast low-reasoning model to stay under BB's 5s timeout.",
      default: DEFAULT_MODEL,
    },
    apiKey: {
      type: "string",
      label: "API key (optional)",
      description:
        "Optional Bearer token stored in a 0600 secret file. Leave empty for unauthenticated local gateways.",
      secret: true,
    },
    reasoningEffort: {
      type: "select",
      label: "Reasoning effort",
      description:
        "Send reasoning_effort on requests. Choose 'default' to omit the field for gateways that reject it.",
      options: ["none", "default", "low"],
      experimental_optionLabels: {
        none: "None (fastest)",
        default: "Default (omit field)",
        low: "Low",
      },
      default: DEFAULT_REASONING_EFFORT,
    },
    maxTokens: {
      type: "number",
      label: "Max tokens",
      description: "Upper token bound for each completion (16 to 4096).",
      default: DEFAULT_MAX_TOKENS,
    },
    temperature: {
      type: "number",
      label: "Temperature",
      description: "Sampling temperature (0 to 2).",
      default: DEFAULT_TEMPERATURE,
    },
    statusTimeoutMs: {
      type: "number",
      label: "Status check timeout (ms)",
      description: "Timeout for GET <baseUrl>/models health checks (300 to 10000).",
      default: DEFAULT_STATUS_TIMEOUT_MS,
    },
  });

  bb.experimental_aiServices.register({
    id: "magpie",
    displayName: "Magpie (local)",
    complete: async (prompt, { signal }) => {
      const current = await settings.get();
      return completeWithMagpie(current, prompt, { signal });
    },
    status: async () => {
      const current = await settings.get();
      return checkMagpieStatus(current);
    },
  });
}
