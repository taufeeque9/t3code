import type { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";

export interface UserMessageForkSource {
  readonly sourceThreadId: ThreadId;
  readonly runId: RunId;
}

export type UserMessageForkSources = ReadonlyMap<MessageId, UserMessageForkSource>;

/** Run statuses the server accepts as a fork point. */
const FORKABLE_RUN_STATUSES: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "completed",
  "waiting",
  "failed",
  "interrupted",
  "cancelled",
]);

/**
 * Keyed by the message that started each run; forking it forks after the run before it. A first
 * message and runs after a busy one have no entry. A message after a completed `/compact` run
 * forks where the `/compact` message does, since that run leaves no reply to fork at.
 */
export function resolveUserMessageForkSources(
  runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "threadId" | "ordinal" | "userMessageId" | "status">
  >,
  compactCommandMessageIds: ReadonlySet<string> = new Set(),
): UserMessageForkSources {
  const ordered = runs
    .filter((run) => run.status !== "rolled_back")
    .toSorted((left, right) => left.ordinal - right.ordinal);
  const sources = new Map<MessageId, UserMessageForkSource>();
  let previous: (typeof ordered)[number] | undefined;
  for (const run of ordered) {
    if (previous !== undefined && FORKABLE_RUN_STATUSES.has(previous.status)) {
      sources.set(run.userMessageId, { sourceThreadId: previous.threadId, runId: previous.id });
    }
    if (run.status !== "completed" || !compactCommandMessageIds.has(run.userMessageId)) {
      previous = run;
    }
  }
  return sources;
}

type ForkSourceRuns = Parameters<typeof resolveUserMessageForkSources>[0];

const forkSourcesByRuns = new WeakMap<
  ForkSourceRuns,
  { readonly compactKey: string; readonly sources: UserMessageForkSources }
>();

/**
 * The thread's fork sources, keeping one identity while only message text changes, so streamed
 * replies do not re-render every timeline row.
 */
export function userMessageForkSourcesForThread(
  runs: ForkSourceRuns,
  messages: ReadonlyArray<
    Pick<OrchestrationV2ConversationMessage, "id" | "role" | "text" | "attachments">
  >,
): UserMessageForkSources {
  const compactIds = messages
    .filter(
      (message) =>
        message.role === "user" &&
        message.attachments.length === 0 &&
        message.text.trim().toLowerCase() === "/compact",
    )
    .map((message) => message.id);
  const compactKey = compactIds.join("\n");
  const cached = forkSourcesByRuns.get(runs);
  if (cached?.compactKey === compactKey) return cached.sources;
  const sources = resolveUserMessageForkSources(runs, new Set(compactIds));
  forkSourcesByRuns.set(runs, { compactKey, sources });
  return sources;
}
