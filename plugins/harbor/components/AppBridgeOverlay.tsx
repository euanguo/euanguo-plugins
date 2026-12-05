import { useEffect } from "react";
import { useBbNavigate, useSdk } from "@get-bb/plugin-sdk/app";

import { setAppBridge } from "@/app/bridge";
import { useHarborRealtimeBridge } from "@/hooks/use-harbor-store";

/** Publishes the SDK/navigate handles and mounts the global realtime bridge. */
export function AppBridgeOverlay() {
  useHarborRealtimeBridge();
  const sdk = useSdk();
  const navigate = useBbNavigate();
  useEffect(() => {
    setAppBridge({ sdk, navigate });
    return () => setAppBridge(null);
  }, [navigate, sdk]);
  return null;
}
