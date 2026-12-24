import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  isDeliveredProviderTurn,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { modelSelectionsEqual } from "@t3tools/shared/model";

import type { ProviderContinuationIdentity } from "@t3tools/provider-core/server/driver";
import type { ProviderSelectionTransitionPlan } from "@t3tools/provider-core/server/selectionTransition";

export type ProviderSessionTransition =
  | { readonly type: "reuse" }
  | { readonly type: "switch_model_in_session" }
  | { readonly type: "restart_and_resume" }
  | { readonly type: "create_with_handoff" }
  | { readonly type: "reject"; readonly reason: string };

export interface ProviderSessionTransitionState {
  readonly driver: ProviderDriverKind;
  readonly continuationIdentity: ProviderContinuationIdentity;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly workspace: string;
}

export interface ProviderSessionTransitionTarget extends ProviderSessionTransitionState {
  readonly available: boolean;
}

export function decideProviderSessionTransition(input: {
  readonly current: ProviderSessionTransitionState | null;
  readonly target: ProviderSessionTransitionTarget;
  readonly selectionTransition?: ProviderSelectionTransitionPlan;
}): ProviderSessionTransition {
  if (!input.target.available) {
    return { type: "reject", reason: "The target provider instance is unavailable." };
  }
  if (input.current === null) {
    return { type: "create_with_handoff" };
  }

  const current = input.current;
  const target = input.target;
  const transferableClaudeHistory =
    current.driver === "claudeAgent" &&
    target.driver === "claudeAgent" &&
    current.continuationIdentity.continuationKey.startsWith("claude:projects:") &&
    target.continuationIdentity.continuationKey.startsWith("claude:projects:");
  const continuationCompatible =
    current.continuationIdentity.driverKind === target.continuationIdentity.driverKind &&
    (current.continuationIdentity.continuationKey === target.continuationIdentity.continuationKey ||
      transferableClaudeHistory);
  if (!continuationCompatible || current.driver !== target.driver) {
    return { type: "create_with_handoff" };
  }

  const instanceChanged = current.modelSelection.instanceId !== target.modelSelection.instanceId;
  const runtimeChanged = current.runtimeMode !== target.runtimeMode;
  const workspaceChanged = current.workspace !== target.workspace;
  const selectionChanged = !modelSelectionsEqual(current.modelSelection, target.modelSelection);
  if (selectionChanged && !instanceChanged) {
    switch (input.selectionTransition?.type) {
      case "create_with_handoff":
        return { type: "create_with_handoff" };
      case "reject":
        return { type: "reject", reason: input.selectionTransition.reason };
      case undefined:
        return {
          type: "reject",
          reason: "The provider adapter did not classify the selection change.",
        };
      case "apply_on_next_turn":
      case "restart_session":
        break;
    }
  }
  if (instanceChanged || runtimeChanged || workspaceChanged) {
    return { type: "restart_and_resume" };
  }

  if (selectionChanged) {
    switch (input.selectionTransition?.type) {
      case "apply_on_next_turn":
        return { type: "switch_model_in_session" };
      case "restart_session":
        return { type: "restart_and_resume" };
    }
  }

  // Apply interaction mode on the next turn.
  return { type: "reuse" };
}

const settledAttemptStatuses = new Set<OrchestrationV2RunAttempt["status"]>([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "superseded",
]);

/** The account that last ran a native conversation before the attempt now starting, including an earlier attempt of its run. */
export function lastNativeHistoryInstance(input: {
  readonly nativeThreadId: string;
  readonly run: Pick<OrchestrationV2Run, "ordinal" | "activeAttemptId">;
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal">>;
  readonly attempts: ReadonlyArray<
    Pick<
      OrchestrationV2RunAttempt,
      "id" | "runId" | "attemptOrdinal" | "providerInstanceId" | "providerThreadId" | "status"
    > &
      Partial<Pick<OrchestrationV2RunAttempt, "nativeThreadId">>
  >;
  readonly providerThreads: ReadonlyArray<
    Pick<OrchestrationV2ProviderThread, "id"> & {
      readonly nativeThreadRef: { readonly nativeId: string | null } | null;
    }
  >;
  readonly providerTurns: ReadonlyArray<
    Pick<OrchestrationV2ProviderTurn, "runAttemptId" | "promptDropped">
  >;
}): ProviderInstanceId | undefined {
  const ranAttemptIds = new Set(
    input.providerTurns.filter(isDeliveredProviderTurn).map((turn) => turn.runAttemptId),
  );
  const runOrdinals = new Map(input.runs.map((run) => [run.id, run.ordinal]));
  let latest:
    | { readonly order: readonly [number, number]; readonly instance: ProviderInstanceId }
    | undefined;
  for (const attempt of input.attempts) {
    const runOrdinal = runOrdinals.get(attempt.runId);
    if (
      runOrdinal === undefined ||
      runOrdinal > input.run.ordinal ||
      attempt.id === input.run.activeAttemptId ||
      !settledAttemptStatuses.has(attempt.status) ||
      !ranAttemptIds.has(attempt.id)
    )
      continue;
    const nativeId =
      attempt.nativeThreadId ??
      input.providerThreads.find((thread) => thread.id === attempt.providerThreadId)
        ?.nativeThreadRef?.nativeId;
    if (nativeId !== input.nativeThreadId) continue;
    const order = [runOrdinal, attempt.attemptOrdinal] as const;
    if (
      latest === undefined ||
      order[0] > latest.order[0] ||
      (order[0] === latest.order[0] && order[1] > latest.order[1])
    )
      latest = { order, instance: attempt.providerInstanceId };
  }
  return latest?.instance;
}
