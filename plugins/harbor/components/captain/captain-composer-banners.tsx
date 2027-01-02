/**
 * Synchronous zero-overhead gate wrappers for `app.composer.customize({
 * scopes: ["thread"], banners: [{ chrome: "bare", ... }] })`.
 *
 * Returns `null` immediately when Captain mode is disabled or the thread is
 * neither an active/paused Captain with pending crew requests nor an active
 * crew member, so ordinary threads incur zero network requests and zero lazy
 * chunk fetches.
 */
import { Suspense, lazy } from "react";
import { useComposer } from "@get-bb/plugin-sdk/app";
import { useHarborStore } from "@/hooks/use-harbor-store";

const LazyCaptainRequestsBanner = lazy(() =>
  import("@/components/captain/captain-requests-banner").then((m) => ({
    default: m.CaptainRequestsBanner,
  })),
);

const LazyCaptainWorkerBanner = lazy(() =>
  import("@/components/captain/captain-worker-banner").then((m) => ({
    default: m.CaptainWorkerBanner,
  })),
);

export function CaptainRequestsComposerBanner() {
  const { scope } = useComposer();
  const captain = useHarborStore((s) => s.captain);

  if (!captain.settings.enabled || scope.kind !== "thread") return null;
  const threadId = scope.threadId;
  const isCaptain = captain.captains.some(
    (entry) =>
      entry.threadId === threadId &&
      (entry.state === "active" || entry.state === "paused"),
  );
  if (!isCaptain) return null;
  if ((captain.pendingCounts[threadId] ?? 0) <= 0) return null;

  return (
    <Suspense fallback={null}>
      <LazyCaptainRequestsBanner key={threadId} captainThreadId={threadId} />
    </Suspense>
  );
}

export function CaptainWorkerComposerBanner() {
  const { scope } = useComposer();
  const captain = useHarborStore((s) => s.captain);

  if (!captain.settings.enabled || scope.kind !== "thread") return null;
  const threadId = scope.threadId;
  const isCrew = captain.members.some(
    (member) => member.crewThreadId === threadId && member.state === "active",
  );
  if (!isCrew) return null;

  return (
    <Suspense fallback={null}>
      <LazyCaptainWorkerBanner key={threadId} crewThreadId={threadId} />
    </Suspense>
  );
}
