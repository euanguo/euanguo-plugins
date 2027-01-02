import { Fragment, useEffect, useId, type MouseEventHandler, type ReactNode } from "react";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuPortal,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@bb-ui/context-menu";
import { Icon, type IconName } from "@bb-ui/icon";
import {
  MENU_CONTENT_CLASS,
  MENU_ITEM_CLASS,
  MENU_SUBMENU_CLASS,
  MENU_SUBTRIGGER_CLASS,
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuItemBody,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
} from "@/components/ui/menu";
import { overlayCoordinator, useIsMenuActive } from "@/lib/ui/overlay-coordinator";
import { cn } from "@/lib/ui/utils";

interface RowMenuEntry {
  readonly key: string;
  readonly label: string;
  readonly icon: IconName;
  readonly separatorBefore?: boolean;
  readonly hint?: string;
}

export interface RowMenuAction extends RowMenuEntry {
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly checked?: boolean;
  readonly onSelect: () => void;
  readonly choices?: never;
}

export interface RowMenuChoice {
  readonly key: string;
  readonly label: string;
  readonly checked?: boolean;
  readonly keepOpen?: boolean;
  readonly icon?: IconName;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}

export interface RowMenuSubmenu extends RowMenuEntry {
  readonly choices: readonly RowMenuChoice[];
  readonly selectionMode?: "radio" | "multiple";
  readonly onSelect?: never;
}

export type RowMenuItem = RowMenuAction | RowMenuSubmenu;

const isRadioSubmenu = (choices: readonly RowMenuChoice[]) =>
  choices.some((c) => c.checked !== undefined);

function renderDropdownItems(items: readonly RowMenuItem[]) {
  return items.map((item) => (
    <Fragment key={item.key}>
      {item.separatorBefore ? <MenuSeparator /> : null}
      {item.choices === undefined && item.checked !== undefined ? (
        <MenuCheckboxItem
          icon={item.icon}
          label={item.label}
          checked={item.checked}
          disabled={item.disabled ?? false}
          onSelect={item.onSelect}
        />
      ) : item.choices === undefined ? (
        <MenuItem
          icon={item.icon}
          label={item.label}
          destructive={item.destructive ?? false}
          disabled={item.disabled ?? false}
          onSelect={item.onSelect}
        />
      ) : (
        <MenuSub label={item.label} icon={item.icon} hint={item.hint}>
          {item.selectionMode === "multiple" ? (
            item.choices.map((c) => (
              <MenuCheckboxItem
                key={c.key}
                icon={c.icon}
                label={c.label}
                checked={c.checked === true}
                disabled={c.disabled ?? false}
                keepOpen={c.keepOpen}
                onSelect={c.onSelect}
              />
            ))
          ) : isRadioSubmenu(item.choices) ? (
            <MenuRadioGroup
              value={item.choices.find((c) => c.checked === true)?.key ?? ""}
              onValueChange={(nextKey) => item.choices.find((c) => c.key === nextKey)?.onSelect()}
            >
              {item.choices.map((c) => (
                <MenuRadioItem key={c.key} value={c.key} label={c.label} />
              ))}
            </MenuRadioGroup>
          ) : (
            item.choices.map((c) => (
              <MenuItem
                key={c.key}
                icon={c.icon}
                label={c.label}
                disabled={c.disabled ?? false}
                onSelect={c.onSelect}
              />
            ))
          )}
        </MenuSub>
      )}
    </Fragment>
  ));
}

function renderContextItems(items: readonly RowMenuItem[]) {
  return items.map((item) => (
    <Fragment key={item.key}>
      {item.separatorBefore ? <ContextMenuSeparator className="my-1 h-px bg-border" /> : null}
      {item.choices === undefined && item.checked !== undefined ? (
        <ContextMenuCheckboxItem
          checked={item.checked}
          disabled={item.disabled ?? false}
          onSelect={item.onSelect}
          className={cn(MENU_ITEM_CLASS, "pr-7")}
        >
          <Icon name={item.icon} className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
        </ContextMenuCheckboxItem>
      ) : item.choices === undefined ? (
        <ContextMenuItem
          disabled={item.disabled ?? false}
          onSelect={item.onSelect}
          className={cn(
            MENU_ITEM_CLASS,
            item.destructive && "text-destructive focus:text-destructive",
          )}
        >
          <MenuItemBody
            icon={item.icon}
            label={item.label}
            destructive={item.destructive ?? false}
          />
        </ContextMenuItem>
      ) : (
        <ContextMenuSub>
          <ContextMenuSubTrigger className={MENU_SUBTRIGGER_CLASS}>
            <MenuItemBody icon={item.icon} label={item.label} />
            {item.hint !== undefined ? (
              <span className="max-w-24 shrink-0 truncate text-2xs text-muted-foreground">
                {item.hint}
              </span>
            ) : null}
          </ContextMenuSubTrigger>
          <ContextMenuPortal>
            <ContextMenuSubContent
              data-harbor-overlay="submenu"
              data-radix-menu-content=""
              data-radix-context-menu-content=""
              aria-label={item.label}
              sideOffset={2}
              collisionPadding={8}
              className={MENU_SUBMENU_CLASS}
            >
              {item.selectionMode === "multiple" ? (
                item.choices.map((c) => (
                  <ContextMenuCheckboxItem
                    key={c.key}
                    checked={c.checked === true}
                    disabled={c.disabled ?? false}
                    onSelect={(e) => {
                      if (c.keepOpen) e.preventDefault();
                      c.onSelect();
                    }}
                    className={cn(MENU_ITEM_CLASS, "pr-7")}
                  >
                    <MenuItemBody icon={c.icon} label={c.label} />
                  </ContextMenuCheckboxItem>
                ))
              ) : isRadioSubmenu(item.choices) ? (
                <ContextMenuRadioGroup
                  value={item.choices.find((c) => c.checked === true)?.key ?? ""}
                >
                  {item.choices.map((c) => (
                    <ContextMenuRadioItem
                      key={c.key}
                      value={c.key}
                      disabled={c.disabled ?? false}
                      onSelect={c.onSelect}
                      className={cn(MENU_ITEM_CLASS, "pl-2")}
                    >
                      <span aria-hidden className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 truncate">{c.label}</span>
                    </ContextMenuRadioItem>
                  ))}
                </ContextMenuRadioGroup>
              ) : (
                item.choices.map((c) => (
                  <ContextMenuItem
                    key={c.key}
                    disabled={c.disabled ?? false}
                    onSelect={c.onSelect}
                    className={MENU_ITEM_CLASS}
                  >
                    <MenuItemBody icon={c.icon} label={c.label} />
                  </ContextMenuItem>
                ))
              )}
            </ContextMenuSubContent>
          </ContextMenuPortal>
        </ContextMenuSub>
      )}
    </Fragment>
  ));
}

/** Context menu attached to every sidebar row, backed by `@bb-ui/context-menu`. */
export function RowMenu({
  label,
  items,
  dialog,
  children,
}: {
  label: string;
  items: readonly RowMenuItem[];
  dialog?: ReactNode;
  children: ReactNode;
}) {
  const menuId = useId();
  const isOpen = useIsMenuActive(menuId);
  useEffect(() => () => overlayCoordinator.closeMenu(menuId), [menuId]);

  return (
    <>
      <ContextMenu
        modal={false}
        onOpenChange={(next) =>
          next ? overlayCoordinator.openMenu(menuId) : overlayCoordinator.closeMenu(menuId)
        }
      >
        <ContextMenuTrigger asChild onContextMenu={() => overlayCoordinator.dismissHover()}>
          {children}
        </ContextMenuTrigger>
        {isOpen ? (
          <ContextMenuContent
            data-harbor-overlay="menu"
            data-radix-menu-content=""
            data-radix-context-menu-content=""
            aria-label={label}
            className={MENU_CONTENT_CLASS}
          >
            {renderContextItems(items)}
          </ContextMenuContent>
        ) : null}
      </ContextMenu>
      {dialog}
    </>
  );
}

/** Hover/focus `⋯` trigger button rendering `RowMenuItem[]` through `Menu`. */
export function RowMenuButton({
  label,
  items,
  dialog,
  align = "end",
  side = "bottom",
  className,
  onClick,
}: {
  label: string;
  items: readonly RowMenuItem[];
  dialog?: ReactNode;
  align?: "start" | "center" | "end";
  side?: "top" | "right" | "bottom" | "left";
  className?: string;
  onClick?: MouseEventHandler<HTMLButtonElement>;
}) {
  return (
    <>
      <Menu
        label={label}
        align={align}
        side={side}
        trigger={
          <button
            type="button"
            aria-label={label}
            title={label}
            data-bb-icon-button=""
            data-harbor-row-menu-trigger=""
            onPointerDown={(e) => {
              e.stopPropagation();
              overlayCoordinator.dismissHover();
            }}
            onClick={(e) => {
              e.stopPropagation();
              onClick?.(e);
            }}
            className={cn(
              "relative z-10 flex size-5 shrink-0 items-center justify-center rounded-md",
              "[@media(pointer:coarse)]:size-6 [@media(pointer:coarse)]:[&_[data-icon-root]]:size-3.5",
              "text-muted-foreground transition-colors duration-150 ease-out hover:bg-sidebar-accent hover:text-foreground",
              "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              "data-[state=open]:bg-sidebar-accent data-[state=open]:text-foreground",
              "[@media(hover:hover)]:hidden [@media(hover:hover)]:data-[state=open]:flex motion-reduce:transition-none",
              className,
            )}
          >
            <Icon name="MoreHorizontal" className="size-3.5" aria-hidden />
          </button>
        }
      >
        {renderDropdownItems(items)}
      </Menu>
      {dialog}
    </>
  );
}
