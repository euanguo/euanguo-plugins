import { lazy, Suspense } from "react";
import type { DotcraftAvatarInnerProps } from "./dotcraft-avatar-inner.tsx";

const LazyDotcraftAvatarInner = lazy(() =>
  import("./dotcraft-avatar-inner.tsx").then((mod) => ({
    default: mod.DotcraftAvatarInner,
  })),
);

export type DotcraftAvatarLazyProps = DotcraftAvatarInnerProps;

export function DotcraftAvatarLazy(props: DotcraftAvatarLazyProps) {
  const { size, className } = props;
  return (
    <Suspense
      fallback={
        <span
          aria-hidden="true"
          className={`inline-block shrink-0 rounded-lg bg-muted/50 ${className ?? ""}`}
          style={{ width: size, height: size }}
        />
      }
    >
      <LazyDotcraftAvatarInner {...props} />
    </Suspense>
  );
}
