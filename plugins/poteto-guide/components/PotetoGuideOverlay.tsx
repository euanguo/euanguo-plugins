import { useEffect, useState } from "react";
import {
  experimental_copyToClipboard,
  useComposers,
  type ComposerMention,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import {
  closePotetoGuide,
  getPotetoGuideState,
  subscribePotetoGuide,
  type ComposerInsertTarget,
  type PotetoGuideState,
} from "../lib/drawer-bus.ts";
import { PotetoGuideDrawer } from "./PotetoGuideDrawer.tsx";

export function PotetoGuideOverlay() {
  const [guideState, setGuideState] = useState<PotetoGuideState>(() =>
    getPotetoGuideState(),
  );
  const [hasOpened, setHasOpened] = useState(guideState.open);
  const composers = useComposers();

  useEffect(() => {
    const sync = (next: PotetoGuideState) => {
      setGuideState(next);
      if (next.open) setHasOpened(true);
    };
    sync(getPotetoGuideState());
    return subscribePotetoGuide(sync);
  }, []);

  if (!hasOpened) return null;

  const targetComposer: ComposerInsertTarget | null =
    guideState.openerComposer ?? composers[0] ?? null;

  const handleInsertText = async (
    text: string,
    options?: { closeAfter?: boolean; label?: string; skillId?: string },
  ): Promise<void> => {
    const displayLabel = options?.label ?? text.trim();
    if (targetComposer) {
      try {
        if (options?.skillId) {
          const mention: ComposerMention = {
            from: 0,
            to: 0,
            kind: "command",
            trigger: "/",
            name: options.skillId,
            label: `/${options.skillId}`,
            source: "skill",
            origin: "user",
            argumentHint: null,
          };
          const prefix = `/${options.skillId}`;
          const rest = text.startsWith(prefix)
            ? text.slice(prefix.length)
            : ` ${text}`;
          targetComposer.insert(
            rest ? [mention, rest] : [mention, " "],
            { at: "end" },
          );
        } else {
          targetComposer.insert(text, { at: "end" });
        }
        if (options?.closeAfter !== false) {
          closePotetoGuide();
        }
        targetComposer.focus();
        toast.success(`已插入：${displayLabel}`);
        return;
      } catch {
        // Closed queued/sent editor or detached handle; fall back to clipboard.
      }
    }

    const copied = await experimental_copyToClipboard({ text: text.trim() });
    if (copied) {
      toast.success(`已复制（当前无可用输入框）：${displayLabel}`);
    } else {
      toast.error("复制失败，请手动选中复制。");
    }
  };

  return (
    <PotetoGuideDrawer
      open={guideState.open}
      onOpenChange={(next) => {
        if (!next) closePotetoGuide();
      }}
      focusSkillId={guideState.focusSkillId}
      focusNonce={guideState.nonce}
      hasComposer={targetComposer !== null}
      onInsertText={handleInsertText}
    />
  );
}
