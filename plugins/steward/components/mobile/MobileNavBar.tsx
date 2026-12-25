import { Badge } from "@bb-ui/badge";
import { Button } from "@bb-ui/button";
import { Icon } from "@bb-ui/icon";
import { useStewardNavigate } from "../../hooks/use-steward-navigation.ts";
import type { StewardAppRoute } from "../../lib/ui/route.ts";
import { useStewardI18n } from "../../lib/i18n/index.ts";

export interface MobileNavBarProps {
  readonly route: StewardAppRoute;
  readonly needsYouCount: number;
  readonly unseenChatsCount: number;
  readonly consoleAlert: boolean;
}

export function MobileNavBar({
  route,
  needsYouCount,
  unseenChatsCount,
  consoleAlert,
}: MobileNavBarProps) {
  const { t } = useStewardI18n();
  const navigate = useStewardNavigate();

  const chatsActive = route.view === "chats";
  const inboxActive = route.view === "inbox";
  const routinesActive = route.view === "routines";
  const consoleActive = route.view === "console";

  return (
    <nav
      aria-label={t("mobile.navLabel")}
      className="grid shrink-0 grid-cols-4 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-sm"
    >
      <Button
        type="button"
        variant="ghost"
        aria-current={chatsActive ? "page" : undefined}
        className={`relative h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          chatsActive ? "text-foreground" : "text-muted-foreground"
        }`}
        onClick={() => navigate.toChats()}
      >
        <span className="relative inline-flex items-center justify-center">
          <Icon
            name="MessageSquare"
            className={`size-4 ${chatsActive ? "text-primary" : ""}`}
            aria-hidden="true"
          />
          {unseenChatsCount > 0 ? (
            <Badge
              variant="secondary"
              className="absolute -top-1.5 -right-3 h-4 min-w-4 px-1 text-[10px] leading-none tabular-nums"
            >
              {unseenChatsCount > 99 ? "99+" : unseenChatsCount}
            </Badge>
          ) : null}
        </span>
        <span className="truncate">{t("nav.mobile.chats")}</span>
      </Button>

      <Button
        type="button"
        variant="ghost"
        aria-current={inboxActive ? "page" : undefined}
        className={`relative h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          inboxActive ? "text-foreground" : "text-muted-foreground"
        }`}
        onClick={() => navigate.toInbox("needs_you")}
      >
        <span className="relative inline-flex items-center justify-center">
          <Icon
            name="steward-inbox"
            className={`size-4 ${inboxActive ? "text-amber-500" : ""}`}
            aria-hidden="true"
          />
          {needsYouCount > 0 ? (
            <Badge className="steward-status-pill steward-status-pill-needs_you absolute -top-1.5 -right-3 h-4 min-w-4 justify-center border-transparent px-1 text-[10px] leading-none tabular-nums">
              {needsYouCount > 99 ? "99+" : needsYouCount}
            </Badge>
          ) : null}
        </span>
        <span className="truncate">{t("nav.mobile.inbox")}</span>
      </Button>

      <Button
        type="button"
        variant="ghost"
        aria-current={routinesActive ? "page" : undefined}
        className={`relative h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          routinesActive ? "text-foreground" : "text-muted-foreground"
        }`}
        onClick={() => navigate.toRoutines("list")}
      >
        <Icon
          name="steward-routines"
          className={`size-4 ${routinesActive ? "text-primary" : ""}`}
          aria-hidden="true"
        />
        <span className="truncate">{t("nav.mobile.routines")}</span>
      </Button>

      <Button
        type="button"
        variant="ghost"
        aria-current={consoleActive ? "page" : undefined}
        className={`relative h-12 flex-col gap-0.5 rounded-none px-1 text-[11px] font-medium ${
          consoleActive ? "text-foreground" : "text-muted-foreground"
        }`}
        onClick={() => navigate.toConsole()}
      >
        <span className="relative inline-flex items-center justify-center">
          <Icon
            name="steward-console"
            className={`size-4 ${consoleActive ? "text-primary" : ""}`}
            aria-hidden="true"
          />
          {consoleAlert ? (
            <span
              className="absolute -top-0.5 -right-1.5 size-2 rounded-full bg-amber-500"
              aria-hidden="true"
            />
          ) : null}
        </span>
        <span className="truncate">{t("nav.mobile.console")}</span>
      </Button>
    </nav>
  );
}
