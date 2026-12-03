import type { BbPluginApi } from "@get-bb/plugin-sdk";

/**
 * Defers startup priming until after plugin factory registration finishes so
 * host plugin calls execute from a registered BB background service rather than
 * inside the factory AsyncLocalStorage context.
 */
export function registerStartupPrimeService(
  bb: BbPluginApi,
  name: string,
  runPrime: (signal?: AbortSignal) => Promise<void>,
): void {
  const registerService = (
    bb as unknown as {
      background?: {
        service?: (
          serviceName: string,
          service: { start(signal: AbortSignal): void | Promise<void> },
        ) => void;
      };
    }
  ).background?.service;

  if (typeof registerService === "function") {
    registerService(name, {
      async start(signal) {
        await runPrime(signal);
        if (!signal.aborted) {
          await new Promise<void>((resolve) => {
            signal.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      },
    });
    return;
  }

  void runPrime();
}
