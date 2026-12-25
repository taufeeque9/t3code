import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ResearchHubLink } from "@t3tools/contracts/orchestrationV2";
import { useThrottledCallback } from "@tanstack/react-pacer";
import { useGT, useMessages } from "gt-react";
import { FlaskConicalIcon, NotebookTextIcon } from "lucide-react";
import { useEffect, useId, useRef } from "react";

import { useOpenLink } from "../../browser/useOpenLink";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";
import { useQuietThreadShell, useQuietThreadVisibleTurnItems } from "../../state/entities";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { textDirection } from "../../textDirection";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";

/** An agent can settle messages in quick succession, and every refresh makes the hub read its notes. */
const REFRESH_INTERVAL_MS = 5_000;

/** A note lives at `<folder>/note.md`, so its folder names it. */
function pageName(link: OrchestrationV2ResearchHubLink) {
  if (link.title !== undefined) return link.title;
  const segments = link.path.split("/");
  const last = segments.at(-1) ?? link.path;
  return link.project === "notes" && last === "note.md" && segments.length > 1
    ? (segments.at(-2) ?? last)
    : last.replace(/\.md$/u, "");
}

export function ThreadResearchHubPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const m = useMessages();
  const threadRef = { environmentId: props.environmentId, threadId: props.threadId };
  const shell = useQuietThreadShell(threadRef);
  const latestSettledMessage = useQuietThreadVisibleTurnItems(threadRef).findLast(
    ({ item }) =>
      item.type === "user_message" || (item.type === "assistant_message" && !item.streaming),
  );
  const settledRevision = `${latestSettledMessage?.item.id ?? ""}:${shell?.latestRun?.completedAt ?? ""}`;
  const openLink = useOpenLink(threadRef);
  const query = useEnvironmentQuery(
    orchestrationEnvironment.researchHubLinks({
      environmentId: props.environmentId,
      input: { threadId: props.threadId },
    }),
    m,
  );
  const refresh = useThrottledCallback(query.refresh, { wait: REFRESH_INTERVAL_MS });
  const askedAt = useRef(settledRevision);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-asks the server once the thread settles a message, keeping the shown links meanwhile
  useEffect(() => {
    if (askedAt.current === settledRevision) return;
    askedAt.current = settledRevision;
    refresh();
  }, [refresh, settledRevision]);
  const links = query.data?.links ?? [];
  const shown = links.length > 0;
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focus listener on this block's own window, which may be a pop-out useLiveRefresh does not hear; reading a page in the hub sends no event here
  useEffect(() => {
    if (!shown) return;
    const onFocus = () => refresh();
    view.addEventListener("focus", onFocus);
    return () => view.removeEventListener("focus", onFocus);
  }, [refresh, shown, view]);
  const factsId = useId();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  if (!shown) return null;

  return (
    <ThreadDetailsSection
      headingId="thread-details-research-hub-heading"
      title={gt`Research hub`}
      data-thread-research-hub-panel
    >
      <div className="flex max-h-[13.5rem] flex-col overflow-y-auto">
        {links.map((link, index) => {
          const Icon = link.project === "notes" ? NotebookTextIcon : FlaskConicalIcon;
          const name = pageName(link);
          const unseenLabel = link.unseen ? gt`Changed since you last opened it` : undefined;
          const hasFacts = link.updatedAt !== undefined || unseenLabel !== undefined;
          return (
            <ThreadDetailsControl
              key={`${link.project}:${link.path}`}
              part="row"
              render={<a href={link.url} target="_blank" rel="noopener noreferrer" />}
              title={[link.title, link.path, unseenLabel].filter(Boolean).join("\n")}
              aria-label={link.project === "notes" ? gt`Note ${{ name }}` : gt`Study ${{ name }}`}
              aria-describedby={hasFacts ? `${factsId}-${index}` : undefined}
              onClick={(event) => {
                event.preventDefault();
                openLink(link.url, { event }).catch((error: unknown) =>
                  toastManager.add(
                    stackedThreadToast({
                      type: "error",
                      title: gt`Unable to open link`,
                      description: error instanceof Error ? error.message : String(error),
                    }),
                  ),
                );
              }}
            >
              <Icon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
              <span
                className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}
                dir={link.title === undefined ? "ltr" : textDirection(link.title)}
              >
                {name}
              </span>
              {hasFacts ? (
                <span
                  id={`${factsId}-${index}`}
                  className="flex shrink-0 items-center gap-1.5 text-2xs font-normal text-muted-foreground tabular-nums"
                >
                  {unseenLabel ? (
                    <span className="size-1.5 shrink-0 rounded-full bg-success">
                      <span className="sr-only">{unseenLabel}</span>
                    </span>
                  ) : null}
                  <span className="min-w-6 text-end">
                    {link.updatedAt && formatCompactRelativeTime(link.updatedAt, m, nowMs)}
                  </span>
                </span>
              ) : null}
            </ThreadDetailsControl>
          );
        })}
      </div>
    </ThreadDetailsSection>
  );
}
