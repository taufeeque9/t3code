import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isDeliveredProviderTurn,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import * as ServerSettings from "../serverSettings.ts";
import { isNativeMaintenanceCommand } from "./CommandPolicy.ts";
import { MAX_CONTINUATION_CHAIN, restartStopRequested } from "./RestartContinuation.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

/** The handoff leaves notifications out, so a refused wake's content travels in the prompt. */
function wakeContent(message: OrchestrationV2ConversationMessage | undefined): string | undefined {
  if (message?.notification === undefined && message?.delegatedCompletion === undefined) return;
  return message.text.trim() || message.notification?.detail || message.notification?.summary;
}

/**
 * `sourceRunId` is the refused run, or a fallback run its provider never took the prompt of, which
 * a retry or a crash recovery starts again.
 */
export const continueRefusedRun = Effect.fn("RefusalFallback.continueRefusedRun")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly sourceRunId: RunId;
    readonly processLossCount: number;
  }) {
    const skip = (reason: string) =>
      Effect.logInfo("orchestration-v2.refusal-fallback.skipped", { ...input, reason });
    const { getSettings } = yield* ServerSettings.ServerSettingsService;
    const modelSelection = (yield* getSettings).refusalFallbackModelSelection;
    if (modelSelection === null) return yield* skip("disabled");
    if (input.processLossCount > MAX_CONTINUATION_CHAIN) return yield* skip("restart-limit");
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const projection = yield* threads.getThreadRecords(input.threadId, ["runs", "providerTurns"]);
    const source = projection.runs.find((run) => run.id === input.sourceRunId);
    let origin = source;
    while (
      origin?.refusalFallback === true &&
      !projection.providerTurns.some(
        (turn) => turn.runAttemptId === origin?.activeAttemptId && isDeliveredProviderTurn(turn),
      )
    )
      origin = projection.runs.find((run) => run.id === origin?.restartContinuationOfRunId);
    if (source === undefined || origin === undefined) return yield* skip("source-not-found");
    const refused = origin.modelSelection;
    if (refused.instanceId === modelSelection.instanceId && refused.model === modelSelection.model)
      return yield* skip("refused-by-fallback");
    // Its conversation is separate from the thread's, which is what a handoff would carry.
    if (origin.freshContext === true) return yield* skip("fresh-context");
    if (yield* restartStopRequested(threads.getThreadRecords, projection.thread, source))
      return yield* skip("stop-requested");
    const message = (yield* threads.getThreadRecords(input.threadId, ["messages"], {
      messageIds: [origin.userMessageId],
    })).messages.find((candidate) => candidate.id === origin.userMessageId);
    if (message !== undefined && isNativeMaintenanceCommand(message))
      return yield* skip("maintenance-command");
    const wake = wakeContent(message);
    const text = [
      `The safeguards of the previous model (${refused.model}) stopped its last turn, so T3 Code moved this thread to you. Continue the work from where it left off.`,
      ...(wake === undefined ? [] : [`That turn was responding to this update:\n\n${wake}`]),
    ].join("\n\n");
    yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`command:refusal-fallback:${source.id}`),
        threadId: input.threadId,
        messageId: MessageId.make(`message:refusal-fallback:${source.id}`),
        text,
        notification: {
          source: { kind: "system" },
          sourceRunId: origin.id,
          outcome: "updated",
          summary: `Safeguards stopped ${refused.model}. Continuing on ${modelSelection.model}.`,
          detail: text,
        },
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "server",
        restartContinuationOfRunId: source.id,
        refusalFallback: true,
      })
      .pipe(
        Effect.catchTags({
          ThreadManagementProviderInstanceDisabledError: () => skip("instance-disabled"),
          OrchestratorRuntimeModeAboveCeilingError: () => skip("above-ceiling"),
          OrchestratorProviderAdapterError: () => skip("adapter-unavailable"),
        }),
      );
  },
  // A declined fallback still owes a delegating parent the refused run's failure.
  (effect, input) =>
    effect.pipe(
      Effect.andThen(
        Effect.gen(function* () {
          const threads = yield* ThreadManagementService.ThreadManagementService;
          yield* threads.recoverDelegatedTask(input.threadId, { sourceRunId: input.sourceRunId });
        }),
      ),
    ),
);
