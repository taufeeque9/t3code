import { assert, describe, it } from "@effect/vitest";
import { MODEL_REFUSAL_ERROR_CODE } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Safeguard refusal fallback", () => {
  const claudeModel = { instanceId: ProviderInstanceId.make("claude"), model: "claude-opus-5-6" };
  const codexModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.3-astra" };
  const makeStory = (refusalFallbackModelSelection: typeof codexModel | null) =>
    Story.make({
      name: "refusal-fallback",
      defaultModel: claudeModel,
      providers: { claude: { driver: "claudeAgent" }, codex: { driver: "codex" } },
      settings: { refusalFallbackModelSelection },
    });
  const story = makeStory(codexModel);
  const { claude, codex } = story.providers;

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
      Story.when(Thread.queue(t, "then the lexer")),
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
});
