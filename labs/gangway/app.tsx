import { definePluginApp, useComposer } from "@get-bb/plugin-sdk/app";
import { Button } from "@bb-ui/button";

const GANGWAY_ICON_NAME = "gangway-mark";
const GANGWAY_POPUP_ID = "gangway-peer-picker";

function GangwayMarkIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
      aria-hidden="true"
    >
      <rect x="2.5" y="13.5" width="4.5" height="5" rx="1" />
      <rect x="17" y="5.5" width="4.5" height="5" rx="1" />
      <path d="M7 15.25 17 8.75" />
      <path d="M7 18.25 17 11.75" />
      <path d="M9.75 13.45v2.9" />
      <path d="M12 12v2.9" />
      <path d="M14.25 10.55v2.9" />
    </svg>
  );
}

function GangwayComposerAction() {
  const composer = useComposer();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label="Attach Gangway peer context"
      onClick={() => composer.experimental_openPopup(GANGWAY_POPUP_ID)}
    >
      <GangwayMarkIcon />
    </Button>
  );
}

function GangwayPopupPlaceholder() {
  return (
    <div className="p-3 text-sm text-muted-foreground">
      Gangway peer picker placeholder (M0 skeleton).
    </div>
  );
}

function GangwayThreadTabPlaceholder() {
  return (
    <div className="p-4 text-sm text-muted-foreground">
      Gangway peer sync tab placeholder (M0 skeleton).
    </div>
  );
}

function GangwayMeshPanelPlaceholder() {
  return (
    <div className="p-6 text-sm text-muted-foreground">
      Gangway repository mesh &amp; migration workspace placeholder (M0 skeleton).
    </div>
  );
}

function GangwaySettingsPlaceholder() {
  return (
    <div className="text-sm text-muted-foreground">
      Machine role, allowed clone roots, and traffic ledger matrix (M0 skeleton).
    </div>
  );
}

export default definePluginApp((app) => {
  app.experimental_icons.register({
    name: GANGWAY_ICON_NAME,
    component: GangwayMarkIcon,
  });

  app.composer.customize({
    id: "gangway-composer",
    scopes: ["thread", "new-thread"],
    actions: [
      {
        id: "gangway-peer-action",
        component: GangwayComposerAction,
      },
    ],
    experimental_popups: [
      {
        id: GANGWAY_POPUP_ID,
        label: "Gangway Peer",
        component: GangwayPopupPlaceholder,
      },
    ],
  });

  app.slots.experimental_tab({
    id: "gangway-peer-sync",
    context: { kind: "thread" },
    availability: "action",
    title: "Gangway",
    icon: GANGWAY_ICON_NAME,
    component: GangwayThreadTabPlaceholder,
  });

  app.slots.navPanel({
    id: "gangway-mesh",
    title: "Gangway",
    icon: GANGWAY_ICON_NAME,
    path: "mesh",
    component: GangwayMeshPanelPlaceholder,
  });

  app.slots.settingsSection({
    id: "gangway-settings",
    title: "Gangway",
    description: "Per-machine roles, allowed clone roots, and 30-day traffic ledger.",
    component: GangwaySettingsPlaceholder,
  });
});
