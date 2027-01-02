import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useEffectEvent } from "react";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import {
  assistantBlockAt,
  isCitableLength,
  nextAssistantBlock,
  type AssistantBlock,
} from "~/lib/citeBlock";
import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { isInSideChatPane } from "~/lib/sideChatPane";

type Point = { x: number; y: number };

const COMMENT_BOX_SELECTOR = "[data-citation-comment-editor]";
const DRAG_THRESHOLD_PX = 4;
const REVEAL_MARGIN_PX = 16;
/** How far down the timeline a cited block may end, so the comment box fits above the composer. */
const REVEAL_END = 0.6;

/** The comment box opens from the composer's chip, which reaches its timeline's onCite through this. */
const blockCiters = new WeakMap<HTMLElement, (block: AssistantBlock) => boolean>();

const lastLine = (range: Range) => [...range.getClientRects()].at(-1);

function endIsVisible({ source, range }: AssistantBlock): boolean {
  const line = lastLine(range);
  return (
    line !== undefined &&
    source.contains(source.ownerDocument.elementFromPoint(line.left + 1, line.bottom - 1))
  );
}

function revealBlock({ source, range }: AssistantBlock, viewport: HTMLElement) {
  const line = lastLine(range);
  if (!line) return;
  const bounds = viewport.getBoundingClientRect();
  const aboveTop = range.getBoundingClientRect().top - bounds.top - REVEAL_MARGIN_PX;
  const belowEnd = line.bottom - bounds.top - bounds.height * REVEAL_END;
  const delta = aboveTop < 0 ? aboveTop : Math.min(aboveTop, Math.max(0, belowEnd));
  if (Math.abs(delta) < 1) return;
  for (let element = source.parentElement; element; element = element.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(element).overflowY)) {
      element.scrollBy({ top: delta, behavior: "instant" });
      return;
    }
    if (element === viewport) return;
  }
}

/** How to open the comment box on the block after `citation`, or null when there is none to show. */
export function nextBlockCiter(
  document: Document,
  citation: AssistantCitation,
  anchor: AssistantCitationSourceAnchor | null | undefined,
  chip: Element | null,
): (() => boolean) | null {
  const next = nextAssistantBlock(document, citation, anchor);
  const cite = next && blockCiters.get(next.viewport);
  if (!cite) return null;
  // A side chat's chip can cite the main chat, whose onCite would write into the wrong draft.
  if (isInSideChatPane(chip) !== isInSideChatPane(next.viewport)) return null;
  return () => {
    revealBlock(next.block, next.viewport);
    return cite(next.block);
  };
}

/** Option/Alt-click on a block of a reply cites all of it, as selecting it and clicking Cite does. */
export function useCiteBlock({
  viewport,
  threadRef,
  onCite,
}: {
  viewport: HTMLElement | null;
  threadRef: ScopedThreadRef;
  onCite:
    | ((citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean)
    | undefined;
}) {
  const cite = useEffectEvent(({ source, range, selector }: AssistantBlock, clicked?: Point) => {
    const messageId = source.dataset.assistantCitationSource;
    if (!viewport || !messageId || !onCite) return false;
    const bounds = source.getBoundingClientRect();
    return onCite(
      { version: 1, ...threadRef, messageId: MessageId.make(messageId), ...selector },
      {
        source,
        range,
        viewport,
        wholeBlock: true,
        ...(clicked
          ? { clickedAt: { x: clicked.x - bounds.left, y: clicked.y - bounds.top } }
          : {}),
      },
    );
  });
  const enabled = onCite !== undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native clicks on the timeline's virtualized replies
  useEffect(() => {
    if (!viewport || !enabled) return;
    const hasSelection = () => {
      const selection = viewport.ownerDocument.getSelection();
      return !!selection && !selection.isCollapsed && viewport.contains(selection.anchorNode);
    };
    // The press itself clears a selection, so by the click it is gone.
    let press: (Point & { hadSelection: boolean; hadCommentBox: boolean }) | null = null;
    const onPointerDown = (event: PointerEvent) => {
      press = {
        x: event.clientX,
        y: event.clientY,
        hadSelection: hasSelection(),
        hadCommentBox: viewport.ownerDocument.querySelector(COMMENT_BOX_SELECTOR) !== null,
      };
    };
    const onClick = (event: MouseEvent) => {
      if (
        !event.altKey ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.defaultPrevented ||
        !isElementOfAnyWindow(event.target) ||
        !press ||
        press.hadSelection ||
        hasSelection() ||
        Math.hypot(event.clientX - press.x, event.clientY - press.y) > DRAG_THRESHOLD_PX
      ) {
        return;
      }
      const block = assistantBlockAt(viewport, event.target);
      if (!block) return;
      event.preventDefault();
      if (!isCitableLength(block)) {
        // The selection toolbar then asks for a shorter selection.
        const { startContainer, startOffset, endContainer, endOffset } = block.range;
        viewport.ownerDocument
          .getSelection()
          ?.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
        return;
      }
      const clicked = endIsVisible(block) ? undefined : { x: event.clientX, y: event.clientY };
      if (!press.hadCommentBox) {
        cite(block, clicked);
        return;
      }
      // The click closes the open box, whose save returns focus to the composer in the next frame.
      // It stays open when it cannot save yet, and citing would then drop its comment.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (!viewport.ownerDocument.querySelector(COMMENT_BOX_SELECTOR)) cite(block, clicked);
        }),
      );
    };
    viewport.addEventListener("pointerdown", onPointerDown, true);
    viewport.addEventListener("click", onClick);
    blockCiters.set(viewport, (block) => cite(block));
    return () => {
      viewport.removeEventListener("pointerdown", onPointerDown, true);
      viewport.removeEventListener("click", onClick);
      blockCiters.delete(viewport);
    };
  }, [enabled, viewport]);
}
