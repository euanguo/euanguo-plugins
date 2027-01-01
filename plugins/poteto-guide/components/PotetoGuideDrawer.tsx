import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@bb-ui/drawer";
import { useIsCompactViewport } from "@bb-ui/hooks/use-compact-viewport";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@bb-ui/sheet";
import { GuideBody } from "./GuideBody.tsx";

export interface PotetoGuideDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  focusSkillId: string | null;
  focusNonce: number;
  hasComposer: boolean;
  onInsertText: (
    text: string,
    options?: { closeAfter?: boolean; label?: string; skillId?: string },
  ) => Promise<void>;
}

export function PotetoGuideDrawer({
  open,
  onOpenChange,
  focusSkillId,
  focusNonce,
  hasComposer,
  onInsertText,
}: PotetoGuideDrawerProps) {
  const isCompact = useIsCompactViewport();

  if (isCompact) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent
          onOpenAutoFocus={(event) => event.preventDefault()}
          className="flex max-h-[88dvh] flex-col gap-0 p-0 pb-[env(safe-area-inset-bottom)]"
        >
          <DrawerTitle className="sr-only">Poteto 速查</DrawerTitle>
          <DrawerDescription className="sr-only">
            分类浏览 poteto-help 与 pstack 技能用途、场景、动作与关系，并校验本机安装状态。
          </DrawerDescription>
          <GuideBody
            open={open}
            compact
            focusSkillId={focusSkillId}
            focusNonce={focusNonce}
            hasComposer={hasComposer}
            onInsertText={onInsertText}
          />
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        onOpenAutoFocus={(event) => event.preventDefault()}
        className="flex h-full w-[90vw] flex-col gap-0 p-0 sm:max-w-[640px]"
      >
        <SheetTitle className="sr-only">Poteto 速查</SheetTitle>
        <SheetDescription className="sr-only">
          分类浏览 poteto-help 与 pstack 技能用途、场景、动作与关系，并校验本机安装状态。
        </SheetDescription>
        <GuideBody
          open={open}
          compact={false}
          focusSkillId={focusSkillId}
          focusNonce={focusNonce}
          hasComposer={hasComposer}
          onInsertText={onInsertText}
        />
      </SheetContent>
    </Sheet>
  );
}
