import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  type AssistantCitation,
} from "@t3tools/contracts/assistantCitations";

import {
  captureAssistantTextSelection,
  findAssistantCitationSourceAnchor,
  type AssistantCitationSourceAnchor,
} from "./assistantTextSelection";

const BLOCK_SELECTOR = [
  "p:not([data-markdown-alert-label])",
  "h1, h2, h3, h4, h5, h6",
  "li",
  "tr",
  "pre",
].join(", ");
const NESTED_SELECTOR = `${BLOCK_SELECTOR}, ul, ol, table, blockquote`;
const INTERACTIVE_SELECTOR =
  "a, button, input, textarea, select, label, summary, img, video, audio, iframe, [role=button], [role=link], [contenteditable]";

export type AssistantBlock = NonNullable<ReturnType<typeof captureAssistantTextSelection>>;

/** A block's own text: a list item stops where a list, paragraph or code block inside it starts, a table row is whole. */
function ownRange(block: Element): Range {
  const range = block.ownerDocument.createRange();
  range.selectNodeContents(block);
  const nested = block.matches("li") ? block.querySelector(NESTED_SELECTOR) : null;
  if (nested) {
    const before = nested.previousSibling;
    // By node type, since a pop-out window has its own Text class.
    if (before?.nodeType === Node.TEXT_NODE) {
      range.setEnd(before, before.textContent!.trimEnd().length);
    } else range.setEndBefore(nested);
  }
  return range;
}

function captureBlock(viewport: HTMLElement, range: Range): AssistantBlock | null {
  const captured = captureAssistantTextSelection(viewport, {
    isCollapsed: range.collapsed,
    rangeCount: 1,
    getRangeAt: () => range,
  });
  // Collapsed details and screen reader headings hold text that nobody can point at.
  const rect = captured?.range.getBoundingClientRect();
  return rect && rect.width > 1 && rect.height > 1 ? captured : null;
}

export function isCitableLength({ selector }: AssistantBlock): boolean {
  return selector.text.length <= ASSISTANT_CITATION_MAX_TEXT_LENGTH;
}

/** The innermost reply block under a click, or null on a control or outside a reply's text. */
export function assistantBlockAt(viewport: HTMLElement, target: Element): AssistantBlock | null {
  const source = target.closest("[data-assistant-citation-source]");
  if (!source || !viewport.contains(source)) return null;
  const control = target.closest(INTERACTIVE_SELECTOR);
  if (control && source.contains(control)) return null;
  const block = target.closest(BLOCK_SELECTOR);
  return block && source.contains(block) ? captureBlock(viewport, ownRange(block)) : null;
}

/**
 * The first citable block after `citation` in its reply, or null at the end or once unmounted.
 * `anchor` is the quote's own place, which its text alone cannot tell in a reply that repeats itself.
 */
export function nextAssistantBlock(
  document: Document,
  citation: AssistantCitation,
  anchor?: AssistantCitationSourceAnchor | null,
): { viewport: HTMLElement; block: AssistantBlock } | null {
  const live =
    anchor?.source.isConnected &&
    "endContainer" in anchor.range &&
    !anchor.range.collapsed &&
    anchor.source.contains(anchor.range.endContainer);
  const cited = live ? anchor : findAssistantCitationSourceAnchor(document, citation);
  // A quote in an HTML preview's frame has no place among the reply's blocks.
  if (!cited || "frame" in cited.range) return null;
  const { source, viewport, range: quote } = cited;
  for (const element of source.querySelectorAll(BLOCK_SELECTOR)) {
    const range = ownRange(element);
    // Citations fold whitespace, so the cited range can end in the space that starts the next block.
    const citedPart = range.cloneRange();
    citedPart.setEnd(quote.endContainer, quote.endOffset);
    if (citedPart.toString().trim()) continue;
    const block = captureBlock(viewport, range);
    if (block && isCitableLength(block)) return { viewport, block };
  }
  return null;
}
