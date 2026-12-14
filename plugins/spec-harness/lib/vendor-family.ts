/**
 * Infers the underlying model vendor family for true heterogeneous anti-collision.
 * Shared across Server model routing and App UI collision warnings as a single source of truth.
 */
export function inferVendorFamily(providerId: string, model: string): string {
  const combined = `${providerId} ${model}`.toLowerCase();
  if (/(claude|anthropic|sonnet|opus|haiku)/.test(combined)) return "anthropic";
  if (/(gemini|google|antigravity|hydrogen|neon|helium|gemma)/.test(combined)) return "google";
  if (/(gpt-|o1|o3|o4|codex|openai)/.test(combined)) return "openai";
  if (/deepseek/.test(combined)) return "deepseek";
  if (/(grok|xai)/.test(combined)) return "xai";
  if (/qwen/.test(combined)) return "qwen";
  if (/(kimi|moonshot)/.test(combined)) return "moonshot";
  if (/(glm|zhipu)/.test(combined)) return "zhipu";
  if (/minimax/.test(combined)) return "minimax";
  if (/(mistral|devstral|codestral)/.test(combined)) return "mistral";
  if (/llama/.test(combined)) return "meta";
  return providerId.trim().toLowerCase() || "unknown";
}
