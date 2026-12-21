import type {
  GateService,
  ReviewService,
  WorkspaceService,
} from "../belay-core/core/index.ts";

/** Services whose mutating entrypoints the interactive CircuitBreaker will guard. */
export interface MutatingRuntimeServices {
  readonly workspace: WorkspaceService;
  readonly reviews: ReviewService;
  readonly gates: GateService;
}

/**
 * Service-layer circuit-breaker seam. Wave E0 keeps this a strict pass-through
 * so behavior is unchanged; Wave E1b installs TRIPPED interception here so agent
 * tools and direct runtime callers cannot bypass the breaker.
 */
export function wrapMutatingRuntimeServices<T extends MutatingRuntimeServices>(services: T): T {
  return services;
}
