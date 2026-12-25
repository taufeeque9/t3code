import { assert, describe, it } from "@effect/vitest";
import { MODEL_REFUSAL_ERROR_CODE } from "@t3tools/contracts/orchestrationV2";
import { ScheduledTaskId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Safeguard refusal fallback", () => {
  const claudeModel = { instanceId: ProviderInstanceId.make("claude"), model: "claude-opus-5-6" };
  const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" };
  const makeStory = (refusalFallbackModelSelection: typeof codexModel | null) =>
    Story.make({
      name: "refusal-fallback",
      defaultModel: claudeModel,
      providers: {
        claude: { driver: "claudeAgent" },
        codex: { driver: "codex" },
        codex_alt: { driver: "codex" },
      },
      settings: { refusalFallbackModelSelection },
    });
  const story = makeStory(codexModel);
  const { claude, codex, codex_alt: otherAccount } = story.providers;

  const refused = (t: ThreadId) =>
    Story.emit(
      Provider.turnFailed(t, {
        message: "API Error: Opus 5.6's safeguards flagged this message.",
        code: MODEL_REFUSAL_ERROR_CODE,
      }),
    );
  const continuesOnCodex = (t: ThreadId, text: RegExp) => [
    Story.call(claude.unloadThread, { threadId: t }),
    Story.succeed(claude.unloadThread),
    Story.turnStarts(t, text, { provider: codex, model: codexModel.model }),
  ];

  it.effect("a refused turn continues on the fallback model with the conversation", () => {
    const t = Thread.ref("refused");
    return story(
      Story.runningTurn(t, "audit the parser"),
      Story.emit(Provider.assistantMessage(t, "PARSER_NOTES")),
      refused(t),
      ...continuesOnCodex(t, /audit the parser[\s\S]*PARSER_NOTES[\s\S]*claude-opus-5-6/),
      Story.emit(Provider.turnCompleted(t)),
      Story.runs(t, ["failed", "completed"]),
      // Waiters and scheduled task outcomes follow this link.
      Story.projection(t, ({ runs }) => {
        assert.equal(runs[1]?.restartContinuationOfRunId, runs[0]?.id);
      }),
      // The thread stays on the fallback model.
      Story.when(Thread.send(t, "and the lexer")),
      Story.turnStarts(t, "and the lexer", { provider: codex, model: codexModel.model }),
      Story.emit(Provider.turnCompleted(t)),
    );
  });

  it.effect("a message queued behind the refused turn waits for the fallback run", () => {
    const t = Thread.ref("refused-queue");
    return story(
      Story.runningTurn(t, "audit the parser"),
      Story.when(Thread.queue(t, "then the lexer", { modelSelection: claudeModel })),
      refused(t),
      ...continuesOnCodex(t, /audit the parser/),
      Story.projection(t, ({ runs }) => {
        assert.deepEqual(
          runs.map((run) => [run.status, run.queueHeld === true]),
          [
            ["failed", false],
            ["queued", false],
            ["running", false],
          ],
        );
      }),
      Story.emit(Provider.turnCompleted(t)),
      Story.turnStarts(t, /then the lexer/, { provider: codex, model: codexModel.model }),
      Story.emit(Provider.turnCompleted(t)),
    );
  });

  it.effect("a delegated child reports only the fallback run's result to its parent", () => {
    const parent = Thread.ref("refused-parent");
    const child = Thread.ref("refused-child");
    return story(
      Story.runningTurn(parent, "delegate an audit"),
      Story.when(Thread.delegate(parent, "audit the parser", { as: child })),
      Story.turnStarts(child),
      Story.emit(Provider.turnCompleted(parent)),
      refused(child),
      ...continuesOnCodex(child, /audit the parser/),
      Story.projection(parent, ({ subagents, runs }) => {
        assert.lengthOf(runs, 1);
        assert.isNull(subagents[0]?.result);
      }),
      Story.emit(Provider.assistantMessage(child, "PARSER_AUDITED")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /PARSER_AUDITED/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, ({ subagents }) => {
        assert.lengthOf(subagents, 1);
        assert.equal(subagents[0]?.status, "completed");
      }),
    );
  });

  it.effect("only a refusal falls back, and never from the fallback model itself", () => {
    const t = Thread.ref("no-fallback");
    return story(
      Story.runningTurn(t, "audit the parser"),
      Story.emit(Provider.turnFailed(t, { message: "HTTP 502", code: "api_error_502" })),
      Story.runs(t, ["failed"]),
      Story.when(Thread.send(t, "try again")),
      Story.turnStarts(t, /try again/),
      refused(t),
      ...continuesOnCodex(t, /try again/),
      refused(t),
      Story.runs(t, ["failed", "failed", "failed"]),
    );
  });

  it.effect("without a fallback model a refused turn stays failed", () => {
    const t = Thread.ref("fallback-off");
    return makeStory(null)(
      Story.runningTurn(t, "audit the parser"),
      refused(t),
      Story.runs(t, ["failed"]),
    );
  });

  it.effect("Stop pressed before the refusal lands wins over the fallback", () => {
    const t = Thread.ref("refused-stopped");
    return story(
      Story.runningTurn(t, "audit the parser"),
      Story.when(Thread.stop(t)),
      Story.call(claude.interruptTurn, { threadId: t }),
      refused(t),
      Story.succeed(claude.interruptTurn),
      Story.projection(t, ({ runs, thread }) => {
        assert.lengthOf(runs, 1);
        assert.equal(thread.modelSelection.model, claudeModel.model);
      }),
    );
  });

  it.effect("a model picked while the refused turn ran wins over the fallback", () => {
    const t = Thread.ref("refused-repicked");
    const picked = { ...claudeModel, model: "claude-opus-4-8" };
    return story(
      Story.runningTurn(t, "audit the parser"),
      Story.when(Thread.setModel(t, picked)),
      Story.call(claude.applyModelSelection, { threadId: t }),
      Story.succeed(claude.applyModelSelection),
      refused(t),
      Story.projection(t, ({ runs, thread }) => {
        assert.lengthOf(runs, 1);
        assert.equal(thread.modelSelection.model, picked.model);
      }),
    );
  });

  it.effect("a refused wake hands its result over and settles its own task once", () => {
    const parent = Thread.ref("wake-parent");
    const child = Thread.ref("wake-child");
    const grandchild = Thread.ref("wake-grandchild");
    return story(
      Story.runningTurn(parent, "coordinate"),
      Story.when(Thread.delegate(parent, "FIRST", { as: child })),
      Story.turnStarts(child),
      Story.emit(Provider.turnCompleted(parent)),
      Story.when(Thread.delegate(child, "INNER", { as: grandchild })),
      Story.turnStarts(grandchild),
      Story.emit(Provider.turnCompleted(child)),
      Story.emit(Provider.assistantMessage(grandchild, "INNER_RESULT")),
      Story.emit(Provider.turnCompleted(grandchild)),
      Story.turnStarts(child, /INNER_RESULT/),
      refused(child),
      ...continuesOnCodex(child, /responding to this update:[\s\S]*INNER_RESULT/),
      Story.emit(Provider.assistantMessage(child, "OUTER_RESULT")),
      Story.emit(Provider.turnCompleted(child)),
      Story.turnStarts(parent, /OUTER_RESULT/),
      Story.emit(Provider.turnCompleted(parent)),
      Story.projection(parent, ({ subagents, runs }) => {
        assert.deepEqual(
          subagents.map((task) => task.status),
          ["completed"],
        );
        assert.lengthOf(runs, 2);
      }),
    );
  });

  it.effect("a refused scheduled run with its own context does not move the thread", () => {
    const t = Thread.ref("refused-scheduled");
    return story(
      Story.runningTurn(t, "OTHER_HISTORY"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(
        Thread.send(t, "DAILY_CHECK", {
          freshContext: true,
          scheduledTaskId: ScheduledTaskId.make("task:daily"),
        }),
      ),
      Story.turnStarts(t, /DAILY_CHECK/),
      refused(t),
      Story.runs(t, ["completed", "failed"]),
    );
  });

  it.effect("a refused /compact starts no work", () => {
    const t = Thread.ref("refused-compact");
    return story(
      Story.runningTurn(t, "audit the parser"),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(Thread.send(t, "/compact")),
      Story.call(claude.compactThread, { threadId: t }),
      Story.succeed(claude.compactThread),
      Story.emit(Provider.turnRunning(t)),
      refused(t),
      Story.runs(t, ["completed", "failed"]),
    );
  });

  it.effect("a steer the refused turn never read runs on the fallback model", () => {
    const t = Thread.ref("refused-steer");
    return story(
      Story.runningTurn(t, "audit the parser"),
      Story.when(Thread.steer(t, "skip the tests")),
      Story.call(claude.steerTurn, { threadId: t }),
      Story.succeed(claude.steerTurn),
      Story.emit(Provider.steerUpdated(t, { status: "pending" })),
      refused(t),
      ...continuesOnCodex(t, /audit the parser/),
      Story.emit(Provider.turnCompleted(t)),
      Story.turnStarts(t, /skip the tests/, { provider: codex, model: codexModel.model }),
    );
  });

  it.effect("a refused wake of an earlier follow-up settles that follow-up", () => {
    const parent = Thread.ref("followup-parent");
    const child = Thread.ref("followup-child");
    const grandchild = Thread.ref("followup-grandchild");
    const parentHears = (text: RegExp) => [
      Story.turnStarts(parent, text),
      Story.emit(Provider.turnCompleted(parent)),
    ];
    return story(
      Story.runningTurn(parent, "coordinate"),
      Story.when(Thread.delegate(parent, "FIRST", { as: child })),
      Story.turnStarts(child),
      Story.emit(Provider.turnCompleted(parent)),
      Story.emit(Provider.assistantMessage(child, "READY")),
      Story.emit(Provider.turnCompleted(child)),
      ...parentHears(/READY/),
      Story.when(Thread.send(child, "SECOND")),
      Story.turnStarts(child, /SECOND/),
      Story.when(Thread.delegate(child, "INNER", { as: grandchild })),
      Story.turnStarts(grandchild),
      Story.emit(Provider.turnCompleted(child)),
      Story.when(Thread.send(child, "THIRD")),
      Story.turnStarts(child, /THIRD/),
      Story.emit(Provider.assistantMessage(child, "NOTED")),
      Story.emit(Provider.turnCompleted(child)),
      ...parentHears(/NOTED/),
      Story.emit(Provider.assistantMessage(grandchild, "INNER_RESULT")),
      Story.emit(Provider.turnCompleted(grandchild)),
      Story.turnStarts(child, /INNER_RESULT/),
      refused(child),
      ...continuesOnCodex(child, /INNER_RESULT/),
      Story.emit(Provider.assistantMessage(child, "OUTER_RESULT")),
      Story.emit(Provider.turnCompleted(child)),
      ...parentHears(/OUTER_RESULT/),
      Story.projection(parent, ({ subagents }) => {
        assert.deepEqual(
          subagents.map((task) => task.status),
          ["completed", "completed", "completed"],
        );
      }),
    );
  });

  const refusedStart = (t: ThreadId) => [
    Story.call(claude.unloadThread, { threadId: t }),
    Story.succeed(claude.unloadThread),
    Story.call(codex.startTurn, { threadId: t }),
    Story.fail(
      codex.startTurn,
      Provider.startError("codex is starting", { refusedBeforePrompt: true }),
    ),
  ];

  it.effect(
    "a fallback that failed to start retries with the same prompt, ahead of the queue",
    () => {
      const t = Thread.ref("retried");
      const child = Thread.ref("retried-child");
      return story(
        Story.runningTurn(t, "coordinate"),
        Story.when(Thread.delegate(t, "INNER", { as: child })),
        Story.turnStarts(child),
        Story.emit(Provider.turnCompleted(t)),
        Story.emit(Provider.assistantMessage(child, "INNER_RESULT")),
        Story.emit(Provider.turnCompleted(child)),
        Story.turnStarts(t, /INNER_RESULT/),
        Story.when(Thread.queue(t, "NEXT", { modelSelection: claudeModel })),
        refused(t),
        ...refusedStart(t),
        Story.when(Thread.send(t, "LAST")),
        Story.advance("1 minute"),
        Story.turnStarts(t, /claude-opus-5-6[\s\S]*responding to this update:[\s\S]*INNER_RESULT/, {
          provider: codex,
        }),
        Story.emit(Provider.turnCompleted(t)),
        Story.turnStarts(t, /NEXT/, { provider: codex, model: codexModel.model }),
        Story.emit(Provider.turnCompleted(t)),
        Story.turnStarts(t, /LAST/, { provider: codex, model: codexModel.model }),
        Story.emit(Provider.turnCompleted(t)),
      );
    },
  );

  it.effect("a model picked before the retry wins over it", () => {
    const t = Thread.ref("retry-repicked");
    const picked = { ...codexModel, model: "gpt-6.2-astra" };
    return story(
      Story.runningTurn(t, "audit the parser"),
      refused(t),
      ...refusedStart(t),
      Story.when(Thread.setModel(t, picked)),
      Story.advance("1 minute"),
      Story.projection(t, ({ runs, thread }) => {
        assert.lengthOf(runs, 2);
        assert.equal(thread.modelSelection.model, picked.model);
      }),
    );
  });

  it.effect(
    "a server that stops during the handoff continues on the fallback when it returns",
    () => {
      const t = Thread.ref("restarted");
      return story(
        Story.runningTurn(t, "audit the parser"),
        refused(t),
        Story.call(claude.unloadThread, { threadId: t }),
        Story.reconcile("startup", { abortInFlightCalls: true }),
        Story.turnStarts(t, /audit the parser[\s\S]*safeguards of the previous model/, {
          provider: codex,
        }),
        Story.emit(Provider.turnCompleted(t)),
        Story.runs(t, ["failed", "cancelled", "completed"]),
      );
    },
  );

  it.effect("a message for another model starts at once instead of a waiting retry", () => {
    const t = Thread.ref("retry-overtaken");
    const picked = { ...codexModel, model: "gpt-6.2-astra" };
    return story(
      Story.runningTurn(t, "audit the parser"),
      refused(t),
      ...refusedStart(t),
      Story.when(Thread.send(t, "summarize instead", { modelSelection: picked })),
      Story.turnStarts(t, /summarize instead/, { provider: codex, model: picked.model }),
      Story.emit(Provider.turnCompleted(t)),
      Story.advance("5 minutes"),
      Story.runs(t, ["failed", "failed", "completed"]),
    );
  });

  it.effect.each([
    { ruledOut: "Stop", model: codexModel.model },
    { ruledOut: "a model pick", model: "gpt-6.2-astra" },
  ])("a message sent after $ruledOut ruled the retry out starts at once", ({ model }) => {
    const t = Thread.ref(`ruled-out-${model}`);
    const picked = { ...codexModel, model };
    return story(
      Story.runningTurn(t, "audit the parser"),
      refused(t),
      ...refusedStart(t),
      Story.when(model === codexModel.model ? Thread.stop(t) : Thread.setModel(t, picked)),
      Story.when(Thread.send(t, "LATE")),
      Story.turnStarts(t, /LATE/, { provider: codex, model }),
      Story.emit(Provider.turnCompleted(t)),
      Story.advance("5 minutes"),
      Story.runs(t, ["failed", "failed", "completed"]),
    );
  });

  it.effect("moving to another account of the same model rules a waiting retry out", () => {
    const t = Thread.ref("retry-other-account");
    const other = { ...codexModel, instanceId: ProviderInstanceId.make("codex_alt") };
    return story(
      Story.runningTurn(t, "audit the parser"),
      refused(t),
      ...refusedStart(t),
      Story.when(Thread.send(t, "MIDDLE")),
      Story.when(Thread.setModel(t, other)),
      Story.when(Thread.send(t, "LATE")),
      Story.call(codex.unloadThread, { threadId: t }),
      Story.succeed(codex.unloadThread),
      ...["MIDDLE", "LATE"].flatMap((text) => [
        ...Story.turnStarts(t, new RegExp(text), {
          provider: otherAccount,
          model: codexModel.model,
        }),
        Story.emit(Provider.turnCompleted(t)),
      ]),
      Story.advance("5 minutes"),
      Story.runs(t, ["failed", "failed", "completed", "completed"]),
    );
  });

  it.effect("a rejected message leaves a waiting retry in place", () => {
    const t = Thread.ref("retry-rejected-send");
    return story(
      Story.runningTurn(t, "audit the parser"),
      refused(t),
      ...refusedStart(t),
      Story.when(Thread.setModel(t, claudeModel)),
      Story.when(Thread.send(t, "/goal pause")),
      Story.rejected("OrchestratorDispatchError", /goal/i),
      Story.when(Thread.setModel(t, codexModel)),
      Story.advance("1 minute"),
      Story.call(codex.unloadThread, { threadId: t }),
      Story.succeed(codex.unloadThread),
      Story.turnStarts(t, /audit the parser/, { provider: codex, model: codexModel.model }),
      Story.emit(Provider.turnCompleted(t)),
    );
  });
});
