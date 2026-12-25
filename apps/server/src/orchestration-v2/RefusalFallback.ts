import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  MODEL_REFUSAL_ERROR_CODE,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderFailure,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";

import * as ServerSettings from "../serverSettings.ts";
import { isNativeMaintenanceCommand } from "./CommandPolicy.ts";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";
import { restartStopRequested } from "./RestartContinuation.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

/**
 * The effect a refused run commits with its failure. It shares the restart continuation's id, so
 * everything that waits for or follows one treats the fallback run the same way.
 */
export function refusalFallbackEffects(input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly failure: OrchestrationV2ProviderFailure | null | undefined;
}): ReadonlyArray<PendingOrchestrationEffectV2> {
  if (input.failure?.code !== MODEL_REFUSAL_ERROR_CODE) return [];
  return [
    {
      id: `effect:restart-continuation:${input.runId}`,
      commandId: CommandId.make(`command:refusal-fallback:${input.runId}`),
      threadId: input.threadId,
      request: {
        type: "provider-runtime.continue",
        sourceRunId: input.runId,
        refusalFallback: true,
      },
    },
  ];
}

/** The handoff leaves notifications out, so a refused wake's content travels in the prompt. */
function wakeContent(message: OrchestrationV2ConversationMessage | undefined): string | undefined {
  if (message?.notification === undefined && message?.delegatedCompletion === undefined) return;
  return message.text.trim() || message.notification?.detail || message.notification?.summary;
}

export const continueRefusedRun = Effect.fn("RefusalFallback.continueRefusedRun")(
  function* (input: { readonly threadId: ThreadId; readonly sourceRunId: RunId }) {
    const skip = (reason: string) =>
      Effect.logInfo("orchestration-v2.refusal-fallback.skipped", { ...input, reason });
    const { getSettings } = yield* ServerSettings.ServerSettingsService;
    const modelSelection = (yield* getSettings).refusalFallbackModelSelection;
    if (modelSelection === null) return yield* skip("disabled");
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const projection = yield* threads.getThreadRecords(input.threadId, ["runs"], {
      runIds: [input.sourceRunId],
    });
    const source = projection.runs.find((run) => run.id === input.sourceRunId);
    if (source === undefined) return yield* skip("source-not-found");
    const refused = source.modelSelection;
    if (refused.instanceId === modelSelection.instanceId && refused.model === modelSelection.model)
      return yield* skip("refused-by-fallback");
    // Its conversation is separate from the thread's, which is what a handoff would carry.
    if (source.freshContext === true) return yield* skip("fresh-context");
    if (yield* restartStopRequested(threads.getThreadRecords, projection.thread, source))
      return yield* skip("stop-requested");
    const message = (yield* threads.getThreadRecords(input.threadId, ["messages"], {
      messageIds: [source.userMessageId],
    })).messages.find((candidate) => candidate.id === source.userMessageId);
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
          sourceRunId: source.id,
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
