import {
  ProviderTurnId,
  NodeId,
  RunId,
  RunAttemptId,
  MessageId,
  EventId,
  TurnItemId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2Run,
  OrchestrationV2AppThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  delegatedTaskProgress,
  subagentResultForRun,
  makeSubagentChildThread,
  makeSubagentConversationArtifacts,
  PROVIDER_STOP_REASON_SIGNAL,
  SUBAGENT_RESULT_ITEMS,
  subagentThreadTitle,
} from "@t3tools/provider-core/server/subagentProjection";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProjectionStore from "./ProjectionStore.ts";

const parentThreadId = ThreadId.make("thread:subagent-snoozed-parent");
const parentProviderInstanceId = ProviderInstanceId.make("codex");
const parentModelSelection = {
  instanceId: parentProviderInstanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;
const parentCreatedAt = DateTime.makeUnsafe("2026-07-24T09:00:00.000Z");
const snoozedAt = DateTime.makeUnsafe("2026-07-24T09:05:00.000Z");
const snoozedUntil = DateTime.makeUnsafe("2026-07-25T09:00:00.000Z");
const childCreatedAt = DateTime.makeUnsafe("2026-07-24T09:10:00.000Z");

function makeParentThread(): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: parentThreadId,
    projectId: ProjectId.make("project:subagent-snooze"),
    title: "Snoozed parent",
    providerInstanceId: parentProviderInstanceId,
    modelSelection: parentModelSelection,
    runtimeMode: "full-access",
    interactionMode: "plan",
    branch: "feature/source",
    worktreePath: "/tmp/source-worktree",
    activeProviderThreadId: ProviderThreadId.make("provider-thread:subagent-snoozed-parent"),
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: parentThreadId,
    },
    forkedFrom: null,
    createdAt: parentCreatedAt,
    updatedAt: snoozedAt,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    snoozedUntil,
    snoozedAt,
    deletedAt: null,
    historyOrigin: "v1_import",
  };
}

function taskFixture() {
  const projection = ProjectionStore.emptyProjection({
    type: "thread.created",
    id: EventId.make("task-fixture"),
    threadId: parentThreadId,
    occurredAt: parentCreatedAt,
    payload: makeParentThread(),
  });
  const run: OrchestrationV2Run = {
    id: RunId.make("initial"),
    threadId: parentThreadId,
    ordinal: 1,
    providerInstanceId: parentProviderInstanceId,
    modelSelection: parentModelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make("prompt"),
    rootNodeId: NodeId.make("root"),
    activeAttemptId: RunAttemptId.make("attempt"),
    status: "completed",
    requestedAt: parentCreatedAt,
    startedAt: parentCreatedAt,
    completedAt: childCreatedAt,
    checkpointId: null,
    contextHandoffId: null,
  };
  return { projection: { ...projection, runs: [run] }, run };
}

it("starts a subagent child with none of the parent's issue links", () => {
  const parent: OrchestrationV2AppThread = {
    ...makeParentThread(),
    issues: [
      {
        tracker: IssueTrackerKind.make("github"),
        host: "github.com",
        scope: "acme/widgets",
        key: "42",
        projectId: ProjectId.make("project:subagent-snooze"),
        url: "https://github.com/acme/widgets/issues/42",
        source: "agent",
        linkedAt: "2026-07-24T09:01:00.000Z",
        displayKey: "#42",
        title: "Parent's issue",
      },
    ],
  };
  const child = makeSubagentChildThread({
    parentThread: parent,
    childThreadId: ThreadId.make("thread:subagent-child"),
    parentNodeId: NodeId.make("node:delegated-task"),
    activeProviderThreadId: null,
    providerInstanceId: parentProviderInstanceId,
    modelSelection: parentModelSelection,
    title: "Child",
    now: childCreatedAt,
    createdBy: "agent",
    creationSource: "mcp",
  });
  assert.deepStrictEqual(child.issues ?? [], []);
});

it("truncates long subagent titles at a grapheme boundary", () => {
  const title = subagentThreadTitle({
    parentTitle: "Parent",
    prompt: `${"a".repeat(67)}\u{1F1FA}\u{1F1F8} and more prompt text`,
    ordinal: 1,
  });
  assert.strictEqual(title, `${"a".repeat(67)}...`);
});

it("waits for nested work and retains the report across monitor acknowledgements", () => {
  const { projection, run } = taskFixture();
  assert.equal(
    delegatedTaskProgress({ ...projection, subagents: [{ status: "running" }] }).state,
    "waiting_for_children",
  );
  assert.equal(
    delegatedTaskProgress({ ...projection, subagents: [{ status: "completed" }] }).state,
    "result_available",
  );
  assert.equal(
    delegatedTaskProgress({ ...projection, subagents: [{ status: "idle" }] }).state,
    "result_available",
  );
  for (const state of ["pending", "claimed"] as const) {
    assert.equal(
      delegatedTaskProgress({
        ...projection,
        subagents: [{ status: "idle", completionDelivery: { state, observedByRunId: null } }],
      }).state,
      "result_available",
    );
    assert.equal(
      delegatedTaskProgress({
        ...projection,
        subagents: [{ status: "completed", completionDelivery: { state, observedByRunId: null } }],
      }).state,
      "waiting_for_children",
    );
  }
  for (const state of ["acknowledged", "delivered", "disposed"] as const) {
    assert.equal(
      delegatedTaskProgress({
        ...projection,
        subagents: [{ status: "completed", completionDelivery: { state, observedByRunId: null } }],
      }).state,
      "result_available",
    );
  }
  for (const [awaited, state] of [
    [true, "waiting_for_children"],
    [false, "result_available"],
  ] as const) {
    assert.equal(
      delegatedTaskProgress({
        ...projection,
        providerThreads: [
          {
            pendingBackgroundTasks: [
              { taskId: "background-audit", kind: "command", ...(awaited ? { awaited } : {}) },
              { taskId: "log-watcher", kind: "monitor" },
            ],
          },
        ],
      }).state,
      state,
    );
  }
  const pending = {
    ...run,
    id: RunId.make("followup"),
    ordinal: 2,
    status: "queued" as const,
    startedAt: null,
  };
  assert.equal(delegatedTaskProgress({ ...projection, runs: [run, pending] }).state, "working");
  const cancelled = { ...run, status: "cancelled" as const };
  const held = delegatedTaskProgress({
    ...projection,
    runs: [cancelled, { ...pending, queueHeld: true }],
  });
  assert.equal(held.state, "result_available");
  assert.equal(held.resultRun?.id, cancelled.id);
  const report = { ...pending, status: "completed" as const, startedAt: parentCreatedAt };
  const monitor = { ...report, id: RunId.make("monitor"), ordinal: 3 };
  const artifacts = makeSubagentConversationArtifacts({
    messageId: MessageId.make("monitor-message"),
    turnItemId: TurnItemId.make("monitor-item"),
    threadId: parentThreadId,
    rootNodeId: NodeId.make("root"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    role: "user",
    text: "Monitor update",
    ordinal: 3,
    now: childCreatedAt,
  });
  const update = {
    ...artifacts.message,
    runId: monitor.id,
    notification: {
      source: { kind: "monitor" as const },
      outcome: "updated" as const,
      summary: "Monitor update",
    },
  };
  const progress = delegatedTaskProgress({
    ...projection,
    runs: [run, report, monitor],
    messages: [update],
  });
  assert.equal(progress.state, "result_available");
  assert.equal(progress.resultRun?.id, report.id);
  // A task still waiting when the wake ran gets that run's outcome, not its earlier report.
  assert.equal(
    delegatedTaskProgress(
      { ...projection, runs: [run, report, monitor], messages: [update] },
      { unsettled: true },
    ).resultRun?.id,
    monitor.id,
  );
  // A monitor-woken run can stop the awaited work itself, so it holds the task until it ends.
  const executing = { ...monitor, status: "running" as const, completedAt: null };
  assert.equal(
    delegatedTaskProgress({ ...projection, runs: [run, report, executing], messages: [update] })
      .state,
    "working",
  );
  const failed = delegatedTaskProgress({
    ...projection,
    runs: [run, report, { ...monitor, status: "failed" }],
    messages: [update],
  });
  assert.equal(failed.state, "result_available");
  assert.equal(failed.resultRun?.id, monitor.id);
  // A usage limit leaves later wakes queued without a hold, so a queued update holds nothing.
  const queuedUpdate = {
    ...monitor,
    status: "queued" as const,
    startedAt: null,
    completedAt: null,
  };
  assert.equal(
    delegatedTaskProgress({
      ...projection,
      runs: [run, { ...report, status: "failed" }, queuedUpdate],
      messages: [update],
    }).state,
    "result_available",
  );
  const ended = { ...report, id: RunId.make("monitor-ended"), ordinal: 4 };
  const afterMonitorEnded = delegatedTaskProgress({
    ...projection,
    runs: [run, report, monitor, ended],
    messages: [
      update,
      {
        ...artifacts.message,
        runId: ended.id,
        notification: {
          source: { kind: "monitor" },
          outcome: "completed",
          summary: 'Monitor "ticks" finished',
        },
      },
    ],
  });
  assert.equal(afterMonitorEnded.resultRun?.id, ended.id);
});

it("keeps the report when a run queued behind it ends without assistant text", () => {
  const { projection, run } = taskFixture();
  const report = makeSubagentConversationArtifacts({
    messageId: MessageId.make("report"),
    turnItemId: TurnItemId.make("report"),
    threadId: parentThreadId,
    rootNodeId: NodeId.make("root"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    role: "assistant",
    text: "REPORT-OK",
    ordinal: 1,
    now: childCreatedAt,
  });
  const queued: OrchestrationV2Run = {
    ...run,
    id: RunId.make("queued-after-report"),
    ordinal: 2,
    userMessageId: MessageId.make("queued-message"),
    startedAt: DateTime.makeUnsafe("2026-07-24T10:00:00.000Z"),
    completedAt: DateTime.makeUnsafe("2026-07-24T10:00:01.000Z"),
  };
  for (const notification of [
    undefined,
    {
      source: { kind: "command" as const },
      outcome: "completed" as const,
      summary: "1 command finished",
    },
  ]) {
    const child = {
      ...projection,
      runs: [run, queued],
      messages: [
        { ...report.message, runId: run.id },
        {
          ...report.message,
          id: MessageId.make("queued-message"),
          runId: queued.id,
          role: "user" as const,
          text: "ACK-SILENT",
          ...(notification ? { notification } : {}),
        },
      ],
      turnItems: [{ ...report.turnItem, runId: run.id }],
    };
    const progress = delegatedTaskProgress(child);
    assert.equal(progress.state, "result_available");
    assert.equal(subagentResultForRun(child, progress.resultRun!).text, "REPORT-OK");
    // Another task's run, or one that did not complete, keeps its own outcome.
    for (const other of [
      { ...queued, delegatedTaskId: NodeId.make("follow-up") },
      { ...queued, status: "interrupted" as const },
    ]) {
      assert.notInclude(
        subagentResultForRun({ ...child, runs: [run, other] }, other).text,
        "REPORT-OK",
      );
    }
  }
});

it("exposes the provider failure rather than a progress message from the failed run", () => {
  const { projection, run } = taskFixture();
  const failedRun = { ...run, status: "failed" as const };
  const artifacts = makeSubagentConversationArtifacts({
    messageId: MessageId.make("progress"),
    turnItemId: TurnItemId.make("error"),
    threadId: parentThreadId,
    rootNodeId: NodeId.make("root"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    role: "assistant",
    text: "Starting the audit.",
    ordinal: 1,
    now: childCreatedAt,
  });
  if (artifacts.turnItem.type !== "assistant_message") throw new Error("Expected assistant item");
  const failure = {
    class: "unknown" as const,
    message: "You've hit your usage limit. Try again Sep 14 at 7:20 PM.",
    code: null,
    retryable: false,
  };
  const result = subagentResultForRun(
    {
      ...projection,
      messages: [{ ...artifacts.message, runId: run.id }],
      turnItems: [{ ...artifacts.turnItem, type: "error", runId: run.id, failure }],
    },
    failedRun,
  );
  assert.equal(result.text, failure.message);
  assert.equal(result.turnItemId, artifacts.turnItem.id);
  assert.isNull(result.messageId);
});

it("orders a task's assistant messages by turn item, not by timestamps", () => {
  const { projection, run } = taskFixture();
  const at = DateTime.makeUnsafe("2026-07-24T10:05:00.000Z");
  const message = (id: string, text: string, ordinal: number) => {
    const artifacts = makeSubagentConversationArtifacts({
      messageId: MessageId.make(id),
      turnItemId: TurnItemId.make(id),
      threadId: parentThreadId,
      rootNodeId: NodeId.make("root"),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      role: "assistant",
      text,
      ordinal,
      now: at,
    });
    if (artifacts.turnItem.type !== "assistant_message") throw new Error("Expected assistant item");
    return {
      message: { ...artifacts.message, runId: run.id },
      turnItem: { ...artifacts.turnItem, runId: run.id },
    };
  };
  const progress = message("progress", "Starting step 0.", 1);
  const report = message("report", "All steps passed.", 2);
  const result = subagentResultForRun(
    {
      ...projection,
      messages: [progress.message, report.message],
      turnItems: [report.turnItem, progress.turnItem],
    },
    run,
  );
  assert.equal(result.text, "All steps passed.");
  assert.equal(result.messageId, report.message.id);
  assert.equal(result.turnItemId, report.turnItem.id);
  const hook = (ordinal: number) => ({
    ...report.turnItem,
    id: TurnItemId.make(`hook-${ordinal}`),
    ordinal,
    type: "system_notice" as const,
    title: "Stop hook feedback",
    message: "Stop hook feedback",
    continuation: { kind: "stop_hook" as const },
  });
  const firstCheck = message("first-check", "The browser was not checked.", 4);
  const secondCheck = message("second-check", "The layout still regresses on mobile.", 6);
  const withHooks = {
    ...projection,
    messages: [progress.message, report.message, firstCheck.message, secondCheck.message],
    turnItems: [
      secondCheck.turnItem,
      hook(7),
      firstCheck.turnItem,
      hook(5),
      report.turnItem,
      hook(3),
    ],
  };
  const hookedResult = subagentResultForRun(withHooks, run);
  assert.equal(hookedResult.messageId, report.message.id);
  // Claude marks the hook with a notification; the records a result read loads must include it.
  const claudeHook = (ordinal: number) => ({
    ...report.turnItem,
    id: TurnItemId.make(`claude-hook-${ordinal}`),
    ordinal,
    type: "notification" as const,
    title: "Stop hook asked Claude to continue",
    source: { kind: "system" as const },
    outcome: "updated" as const,
    summary: "Stop hook asked Claude to continue",
    continuation: { kind: "stop_hook" as const },
  });
  const claudeItems = withHooks.turnItems.map((item) =>
    item.type === "system_notice" ? claudeHook(item.ordinal) : item,
  );
  const loadedTypes: ReadonlyArray<string> = SUBAGENT_RESULT_ITEMS.turnItemTypes;
  assert.equal(
    subagentResultForRun(
      { ...withHooks, turnItems: claudeItems.filter((item) => loadedTypes.includes(item.type)) },
      run,
    ).text,
    hookedResult.text,
  );
  assert.equal(hookedResult.turnItemId, report.turnItem.id);
  assert.equal(
    hookedResult.text,
    "All steps passed.\n\n## Stop hook follow-up\n\nThe layout still regresses on mobile.\n\nThe browser was not checked.",
  );
  const { continuation: _continuation, ...stopReasonBase } = hook(99);
  const stopReason = {
    ...stopReasonBase,
    id: IdAllocator.derive.runSignalTurnItem({
      runId: run.id,
      signal: PROVIDER_STOP_REASON_SIGNAL,
    }),
    message: "Stop hook: review limit reached.",
  };
  assert.equal(
    subagentResultForRun({ ...withHooks, turnItems: [...withHooks.turnItems, stopReason] }, run)
      .text,
    `${hookedResult.text}\n\n${stopReason.message}`,
  );
  assert.equal(
    subagentResultForRun(
      {
        ...withHooks,
        turnItems: withHooks.turnItems.filter((item) => item.ordinal !== 3 && item.ordinal !== 5),
      },
      run,
    ).text,
    "The layout still regresses on mobile.",
  );
  const steer = {
    ...message("steer", "Check mobile too.", 4).turnItem,
    type: "user_message" as const,
    inputIntent: "steer" as const,
    attachments: [],
    createdBy: "agent" as const,
    creationSource: "mcp" as const,
    startedAt: DateTime.makeUnsafe("2026-07-24T10:05:01.000Z"),
  };
  assert.equal(
    subagentResultForRun(
      {
        ...withHooks,
        turnItems: [
          steer,
          ...withHooks.turnItems.map((item) =>
            item.ordinal >= 4 ? { ...item, startedAt: steer.startedAt } : item,
          ),
        ],
      },
      run,
    ).text,
    `${firstCheck.message.text}\n\n## Stop hook follow-up\n\n${secondCheck.message.text}`,
  );
  const beforeReport = DateTime.makeUnsafe("2026-07-24T10:04:59.000Z");
  const tiedSteer = { ...steer, ordinal: 3, startedAt: at };
  const revised = message("revised", "The revised report fixes the layout.", 3);
  const revisedCheck = message("revised-check", "The narrow-screen replay passed.", 5);
  const afterSteer = (item: typeof revised.turnItem) => ({ ...item, startedAt: steer.startedAt });
  const tiedResult = subagentResultForRun(
    {
      ...projection,
      turnItems: [
        report.turnItem,
        hook(2),
        tiedSteer,
        afterSteer(revised.turnItem),
        { ...hook(4), startedAt: steer.startedAt },
        afterSteer(revisedCheck.turnItem),
      ],
    },
    run,
  );
  assert.equal(
    tiedResult.text,
    `${revised.message.text}\n\n## Stop hook follow-up\n\n${revisedCheck.message.text}`,
  );
  const interrupted = { ...run, status: "interrupted" as const };
  const unread = subagentResultForRun(
    { ...withHooks, turnItems: [...withHooks.turnItems, { ...steer, status: "cancelled" }] },
    interrupted,
  );
  assert.include(unread.text, report.message.text);
  assert.include(unread.text, secondCheck.message.text);
  const rapidSteers = [2, 3].map((ordinal) => ({
    ...steer,
    id: TurnItemId.make(`steer-${ordinal}`),
    ordinal,
    startedAt: beforeReport,
  }));
  assert.include(
    subagentResultForRun({ ...withHooks, turnItems: [...rapidSteers, ...withHooks.turnItems] }, run)
      .text,
    report.message.text,
  );
  for (const status of ["failed", "interrupted"] as const) {
    const partial = subagentResultForRun(withHooks, { ...run, status }).text;
    assert.include(partial, `Child task ended with status ${status}.`);
    assert.include(partial, report.message.text);
    assert.include(partial, secondCheck.message.text);
  }
  const nextTurn = message("next-turn", "The later turn fixed the regression.", 8);
  assert.equal(
    subagentResultForRun(
      {
        ...withHooks,
        messages: [...withHooks.messages, nextTurn.message],
        turnItems: [
          ...withHooks.turnItems,
          { ...nextTurn.turnItem, providerTurnId: ProviderTurnId.make("next-turn") },
        ],
      },
      run,
    ).text,
    nextTurn.message.text,
  );
  const firstTurnId = ProviderTurnId.make("long-turn");
  const laterTurnId = ProviderTurnId.make("later-turn");
  const laterCheck = message("later-check", "Verified the fix.", 10);
  const providerTurn = (id: ProviderTurnId, ordinal: number) => ({
    id,
    ordinal,
    runAttemptId: run.activeAttemptId,
    nodeId: NodeId.make("root"),
    providerThreadId: ProviderThreadId.make("provider-thread:overlap"),
    nativeTurnRef: null,
    status: "completed" as const,
    startedAt: at,
    completedAt: at,
  });
  const overlap = [
    ...withHooks.turnItems.map((item) => ({
      ...item,
      providerTurnId: firstTurnId,
      ordinal: item.ordinal + 100,
    })),
    ...[nextTurn.turnItem, hook(9), laterCheck.turnItem].map((item) => ({
      ...item,
      providerTurnId: laterTurnId,
    })),
  ];
  assert.include(
    subagentResultForRun(
      {
        ...withHooks,
        turnItems: overlap,
        providerTurns: [providerTurn(firstTurnId, 1), providerTurn(laterTurnId, 2)],
      },
      run,
    ).text,
    nextTurn.message.text,
  );
  const { continuation: _typedBoundary, ...legacy } = hook(3);
  assert.include(
    subagentResultForRun(
      { ...withHooks, turnItems: [report.turnItem, legacy, firstCheck.turnItem] },
      run,
    ).text,
    report.message.text,
  );
  const unanswered = {
    ...hook(3),
    continuation: { kind: "stop_hook" as const, lastToolOrdinal: 5 },
  };
  assert.notInclude(
    subagentResultForRun(
      { ...withHooks, turnItems: [report.turnItem, unanswered, firstCheck.turnItem] },
      interrupted,
    ).text,
    firstCheck.message.text,
  );
  const question = {
    ...hook(3),
    continuation: { kind: "stop_hook" as const, question: "Was mobile checked?" },
  };
  assert.include(
    subagentResultForRun(
      { ...withHooks, turnItems: [report.turnItem, question, firstCheck.turnItem] },
      run,
    ).resultItemIds ?? [],
    question.id,
  );
  const longReport = message("long-report", "大".repeat(6_000), 2);
  const longCheck = message("long-check", "🔎".repeat(6_000), 6);
  const bounded = subagentResultForRun(
    {
      ...projection,
      messages: [longCheck.message],
      turnItems: [longReport.turnItem, hook(3), firstCheck.turnItem, hook(5), longCheck.turnItem],
    },
    run,
  );
  assert.equal(bounded.text.slice(0, bounded.reportLength), longReport.message.text);
  const appendix = bounded.text.slice(bounded.reportLength);
  assert.isAtMost(Buffer.byteLength(appendix), 4_096);
  assert.notInclude(appendix, "\uFFFD");
  assert.notInclude(appendix, firstCheck.message.text);
  assert.include(appendix, "[More Stop hook follow-up in the child thread.]");
  const reported = { runAttemptId: run.activeAttemptId, ordinal: 1, model: "gpt-5.4-mini" };
  assert.equal(
    subagentResultForRun(
      { ...projection, messages: [report.message], providerTurns: [reported as never] },
      run,
    ).text,
    "Requested model gpt-5.4; the provider reported running gpt-5.4-mini.\n\nAll steps passed.",
  );
});

it("adds no model note when Antigravity reports the requested model with its thinking level", () => {
  const { projection, run } = taskFixture();
  const antigravityRun: OrchestrationV2Run = {
    ...run,
    providerInstanceId: ProviderInstanceId.make("antigravity"),
    modelSelection: { instanceId: ProviderInstanceId.make("antigravity"), model: "gemini-4-neon" },
  };
  const report = makeSubagentConversationArtifacts({
    messageId: MessageId.make("report"),
    turnItemId: TurnItemId.make("report"),
    threadId: parentThreadId,
    rootNodeId: NodeId.make("root"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    role: "assistant",
    text: "PONG",
    ordinal: 1,
    now: childCreatedAt,
  });
  // agy's transcript names the model with its thinking level appended.
  const reported = {
    runAttemptId: antigravityRun.activeAttemptId,
    ordinal: 1,
    model: "gemini-4-neon-high",
  };
  assert.equal(
    subagentResultForRun(
      {
        ...projection,
        runs: [antigravityRun],
        messages: [{ ...report.message, runId: antigravityRun.id }],
        turnItems: [{ ...report.turnItem, runId: antigravityRun.id }],
        providerTurns: [reported as never],
      },
      antigravityRun,
    ).text,
    "PONG",
  );
});
