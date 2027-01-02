import type { ChatHighlightRule } from "@t3tools/contracts/chatHighlights";
import { use } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { HiddenThreadContext } from "./backgroundThread";
import { chatHighlighter } from "./markdownHighlights";

const NO_HIGHLIGHT_RULES: ReadonlyArray<ChatHighlightRule> = [];

/** The user's highlighter, or undefined when it is off here or no rule applies. */
export function useChatHighlighter(enabled: boolean) {
  // A thread hidden under Settings stays mounted; skipping its highlights keeps Settings
  // responsive while a slow rule is being fixed there.
  const hiddenThread = use(HiddenThreadContext);
  const rules = useClientSettings((settings) =>
    enabled && !hiddenThread ? settings.chatHighlightRules : NO_HIGHLIGHT_RULES,
  );
  return chatHighlighter(rules);
}
