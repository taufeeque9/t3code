import { assert, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
} from "@t3tools/contracts";

import {
  decideProviderSessionTransition,
  lastNativeHistoryInstance,
} from "./ProviderSessionTransitionPolicy.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const base = {
  driver,
  continuationIdentity: { driverKind: driver, continuationKey: "codex:account:one" },
  modelSelection: { instanceId, model: "gpt-5.1-codex" },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  workspace: "/repo",
};

it("resumes Claude accounts with separate native transcript stores", () => {
  const claude = ProviderDriverKind.make("claudeAgent");
  const current = {
    ...base,
    driver: claude,
    continuationIdentity: {
      driverKind: claude,
      continuationKey: "claude:projects:/accounts/sokobans/projects",
    },
    modelSelection: { instanceId: ProviderInstanceId.make("claude-sokobans"), model: "opus" },
  };
  assert.deepEqual(
    decideProviderSessionTransition({
      current,
      target: {
        ...current,
        continuationIdentity: {
          driverKind: claude,
          continuationKey: "claude:projects:/accounts/proton/projects",
        },
        modelSelection: {
          ...current.modelSelection,
          instanceId: ProviderInstanceId.make("claude-max"),
        },
        available: true,
      },
    }),
    { type: "restart_and_resume" },
  );
});

it("reuses compatible sessions and treats interaction mode as turn-scoped", () => {
  assert.deepEqual(
    decideProviderSessionTransition({
      current: base,
      target: { ...base, interactionMode: "plan", available: true },
    }),
    { type: "reuse" },
  );
});

it("uses the adapter's selection transition classification", () => {
  assert.deepEqual(
    decideProviderSessionTransition({
      current: base,
      target: {
        ...base,
        modelSelection: { ...base.modelSelection, model: "gpt-5.2-codex" },
        available: true,
      },
      selectionTransition: { type: "apply_on_next_turn" },
    }),
    { type: "switch_model_in_session" },
  );
  assert.deepEqual(
    decideProviderSessionTransition({
      current: {
        ...base,
      },
      target: {
        ...base,
        modelSelection: { ...base.modelSelection, model: "gpt-5.2-codex" },
        available: true,
      },
      selectionTransition: { type: "restart_session" },
    }),
    { type: "restart_and_resume" },
  );
});

it("restarts compatible instances for workspace or runtime changes", () => {
  assert.deepEqual(
    decideProviderSessionTransition({
      current: base,
      target: { ...base, workspace: "/other", available: true },
    }),
    { type: "restart_and_resume" },
  );
});

it("preserves handoff and missing-classification outcomes across workspace changes", () => {
  const target = {
    ...base,
    modelSelection: { ...base.modelSelection, model: "gpt-5.2-codex" },
    workspace: "/other",
    available: true,
  };
  assert.deepEqual(
    decideProviderSessionTransition({
      current: base,
      target,
      selectionTransition: { type: "create_with_handoff" },
    }),
    { type: "create_with_handoff" },
  );
  assert.deepEqual(decideProviderSessionTransition({ current: base, target }), {
    type: "reject",
    reason: "The provider adapter did not classify the selection change.",
  });
});

it("uses portable handoff for incompatible continuation identities", () => {
  assert.deepEqual(
    decideProviderSessionTransition({
      current: base,
      target: {
        ...base,
        modelSelection: {
          ...base.modelSelection,
          instanceId: ProviderInstanceId.make("codex_other"),
        },
        continuationIdentity: { driverKind: driver, continuationKey: "codex:account:other" },
        available: true,
      },
    }),
    { type: "create_with_handoff" },
  );
});

it.each([
  {
    name: "the previous run's account",
    attempts: [["run:1", "attempt:1", 1, "claude-a", "completed"]],
    source: "claude-a",
  },
  {
    name: "this run's earlier attempt when it restarts after a switch",
    attempts: [
      ["run:1", "attempt:1", 1, "claude-a", "completed"],
      ["run:2", "attempt:2a", 1, "claude-b", "interrupted"],
    ],
    source: "claude-b",
  },
  {
    name: "nothing when the earlier attempt dropped its prompt",
    attempts: [["run:1", "attempt:1", 1, "claude-a", "completed"]],
    dropped: true,
    source: undefined,
  },
  {
    name: "nothing while the earlier attempt still runs",
    attempts: [["run:1", "attempt:1", 1, "claude-a", "running"]],
    source: undefined,
  },
] as const)("Claude history comes from $name", ({ attempts, source, ...rest }) => {
  const nativeThreadId = "native-session";
  const providerThreadId = ProviderThreadId.make("provider-thread:claude");
  assert.equal(
    lastNativeHistoryInstance({
      nativeThreadId,
      run: { ordinal: 2, activeAttemptId: RunAttemptId.make("attempt:2b") },
      runs: [
        { id: RunId.make("run:1"), ordinal: 1 },
        { id: RunId.make("run:2"), ordinal: 2 },
      ],
      attempts: [
        ...attempts.map(([runId, id, attemptOrdinal, instance, status]) => ({
          id: RunAttemptId.make(id),
          runId: RunId.make(runId),
          attemptOrdinal,
          providerInstanceId: ProviderInstanceId.make(instance),
          providerThreadId,
          status,
        })),
        {
          id: RunAttemptId.make("attempt:2b"),
          runId: RunId.make("run:2"),
          attemptOrdinal: 2,
          providerInstanceId: ProviderInstanceId.make("claude-b"),
          providerThreadId,
          status: "pending" as const,
        },
      ],
      providerThreads: [
        {
          id: providerThreadId,
          nativeThreadRef: { nativeId: nativeThreadId },
        },
      ],
      providerTurns: [
        ...attempts.map(([, id]) => ({
          runAttemptId: RunAttemptId.make(id),
          ...("dropped" in rest && rest.dropped ? { promptDropped: true as const } : {}),
        })),
        { runAttemptId: RunAttemptId.make("attempt:2b") },
      ],
    }),
    source === undefined ? undefined : ProviderInstanceId.make(source),
  );
});
