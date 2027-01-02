import { assert, it } from "@effect/vitest";
import { MessageId, ProviderThreadId, RunAttemptId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { runPromptDelivered, sessionBackgroundWork } from "./RestartBackgroundNote.ts";

const claudeThread = ProviderThreadId.make("provider-thread:claude");
const codexThread = ProviderThreadId.make("provider-thread:codex");

function run(
  ordinal: number,
  providerThreadId: ProviderThreadId,
  extra: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run {
  return {
    id: RunId.make(`run:${ordinal}`),
    ordinal,
    providerThreadId,
    userMessageId: MessageId.make(`message:${ordinal}`),
    activeAttemptId: RunAttemptId.make(`attempt:${ordinal}`),
    status: "completed",
    ...extra,
  } as OrchestrationV2Run;
}

it("lists only the stopped session's work, once per native task", () => {
  const session = "provider-session:first";
  const item = (id: string, providerThreadId: ProviderThreadId, nativeId: string) =>
    ({
      id,
      runId: null,
      providerThreadId,
      type: "command_execution",
      status: "running",
      input: `run ${id}`,
      nativeItemRef: { driver: "claudeAgent", nativeId, strength: "strong" },
    }) as never;
  const work = sessionBackgroundWork({
    providerSessionIds: new Set([session]),
    providerThreads: [
      {
        id: claudeThread,
        providerSessionId: session as never,
        pendingBackgroundTasks: [
          { kind: "command", taskId: "shell-1", description: "run item-1" },
          { kind: "monitor", taskId: "watch-1", description: "tail log" },
        ],
      },
      {
        id: codexThread,
        providerSessionId: "provider-session:other" as never,
        pendingBackgroundTasks: [{ kind: "command", taskId: "shell-9" }],
      },
    ],
    turnItems: [item("item-1", claudeThread, "shell-1"), item("item-9", codexThread, "shell-9")],
    runs: [],
  });
  assert.deepEqual(
    work.map((entry) => [entry.kind, entry.label]),
    [
      ["shell", "run item-1"],
      ["monitor", "tail log (id watch-1)"],
    ],
  );
});

it.each([
  { promptDropped: undefined, delivered: true },
  { promptDropped: true as const, delivered: false },
])(
  "an earlier attempt's turn delivers the run's prompt unless it was dropped ($promptDropped)",
  ({ promptDropped, delivered }) => {
    const switched = run(2, claudeThread, { activeAttemptId: RunAttemptId.make("attempt:2b") });
    const firstAttempt = RunAttemptId.make("attempt:2a");
    assert.equal(
      runPromptDelivered(
        switched,
        [
          {
            runAttemptId: firstAttempt,
            ...(promptDropped === undefined ? {} : { promptDropped }),
          },
        ],
        [
          { id: firstAttempt, runId: switched.id },
          { id: RunAttemptId.make("attempt:2b"), runId: switched.id },
        ],
      ),
      delivered,
    );
  },
);
