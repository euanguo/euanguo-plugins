import { Component, Suspense, lazy, type ReactNode } from "react";
import { deriveAvatarInitials } from "../../lib/ui/avatar-spec.ts";
import type { DotcraftAvatarInnerProps } from "./dotcraft-avatar-inner.tsx";

const LazyDotcraftAvatarInner = lazy(() =>
  import("./dotcraft-avatar-inner.tsx").then((mod) => ({
    default: mod.DotcraftAvatarInner,
  })),
);

export type DotcraftAvatarLazyProps = DotcraftAvatarInnerProps;

class DotcraftAvatarErrorBoundary extends Component<
  { readonly fallback: ReactNode; readonly resetKey: string; readonly children?: ReactNode },
  { readonly hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: { readonly resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  render() {
    return this.state.hasError ? this.props.fallback : this.props.children;
  }
}

function DotcraftMonogramFallback({
  seed,
  label,
  size,
}: {
  readonly seed: string;
  readonly label?: string;
  readonly size: number;
}) {
  return (
    <span
      role="img"
      aria-label={label ?? seed}
      className="inline-flex shrink-0 items-center justify-center font-semibold tracking-tight text-foreground"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(6, Math.round(size * 0.38)),
      }}
    >
      {deriveAvatarInitials(label || seed)}
    </span>
  );
}

export function DotcraftAvatarLazy(props: DotcraftAvatarLazyProps) {
  const { seed, label, size, className, appearance, pose } = props;
  const resetKey = `${seed}:${size}:${pose}:${appearance ? "custom" : "derived"}`;
  return (
    <DotcraftAvatarErrorBoundary
      resetKey={resetKey}
      fallback={
        <DotcraftMonogramFallback
          seed={seed}
          label={label}
          size={size}
        />
      }
    >
      <Suspense
        fallback={
          <span
            role="img"
            aria-label={label ?? seed}
            className={`inline-block shrink-0 rounded-lg bg-muted/50 ${className ?? ""}`}
            style={{ width: size, height: size }}
          />
        }
      >
        <LazyDotcraftAvatarInner {...props} />
      </Suspense>
    </DotcraftAvatarErrorBoundary>
  );
}
