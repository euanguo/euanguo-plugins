import { Suspense, lazy, type ComponentType } from "react";

/**
 * Defers loading non-initial-paint routes, tabs, and modals into `dist/chunks/`
 * via `React.lazy`, keeping `dist/app.js` minimal on sidebar cold start.
 */
export function lazySlot<P extends object = object>(
  loader: () => Promise<{ readonly default: ComponentType<P> }>,
  fallback: null | React.ReactNode = null,
): ComponentType<P> {
  const LazyComponent = lazy(loader as () => Promise<{ default: ComponentType<P> }>);
  return function LazySlotWrapper(props: P) {
    return (
      <Suspense fallback={fallback}>
        <LazyComponent {...props} />
      </Suspense>
    );
  };
}
