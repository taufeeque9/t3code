import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type { ProviderEventBuilder } from "../testkit/story/ProviderEvents.ts";
import { StepFailed } from "../testkit/story/Report.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import type { CommandBuilder } from "../testkit/story/ThreadCommands.ts";

const NATIVE_SESSION = "a1b2c3-native-claude-session";
const accountA = { instanceId: ProviderInstanceId.make("claude_a"), model: "claude-sonnet-4-6" };
const accountB = { instanceId: ProviderInstanceId.make("claude_b"), model: "claude-sonnet-4-6" };

const claudeAccount = (projects: string) => ({
  driver: "claudeAgent",
  capabilities: { sessions: { supportsMultipleProviderThreadsPerSession: false } },
  scriptResumeThread: true,
  continuationKey: `claude:projects:${projects}`,
});

/** Two Claude accounts, each with its own `CLAUDE_CONFIG_DIR/projects` transcript tree. */
const accounts = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-claude-accounts-" });
  const account = (name: string) => {
    const projects = path.join(root, name, "projects");
    return {
      projects,
      transcript: path.join(projects, "-story-project", `${NATIVE_SESSION}.jsonl`),
    };
  };
  const a = account("a");
  const b = account("b");
  yield* fs.makeDirectory(path.dirname(a.transcript), { recursive: true });
  yield* fs.makeDirectory(b.projects, { recursive: true });
  const story = Story.make({
    name: "claude-account-switch",
    defaultModel: accountA,
    providers: { claude_a: claudeAccount(a.projects), claude_b: claudeAccount(b.projects) },
  });
  return { fs, a, b, story };
});

/** Imports an existing native Claude session, so the thread's native id is a real session id. */
const importClaudeSession = (threadId: ThreadId): CommandBuilder => ({
  _tag: "CommandBuilder",
  label: `import Claude session ${NATIVE_SESSION}`,
  threadId,
  build: (ctx, tid) =>
    Effect.succeed({
      type: "thread.create",
      commandId: ctx.nextCommandId("import"),
      threadId: tid,
      projectId: ctx.defaultProjectId,
      title: "Imported Claude session",
      modelSelection: ctx.defaultModel,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
      importedNativeThread: {
        ref: {
          driver: ProviderDriverKind.make("claudeAgent"),
          nativeId: NATIVE_SESSION,
          strength: "strong",
        },
      },
    }),
});

/** Claude appends its reply to the session transcript in the running account's own tree. */
const claudeReply = (
  fs: FileSystem.FileSystem,
  threadId: ThreadId,
  transcript: string,
  text: string,
): ProviderEventBuilder => {
  const reply = Provider.assistantMessage(threadId, text);
  return {
    ...reply,
    build: Effect.fn("Story.claudeReply")(function* (turn, ctx) {
      if (!(yield* fs.exists(transcript).pipe(Effect.orDie))) {
        return yield* new StepFailed({
          message: `Claude resumed ${NATIVE_SESSION} with no transcript at ${transcript}`,
        });
      }
      const history = yield* fs.readFileString(transcript).pipe(Effect.orDie);
      yield* fs.writeFileString(transcript, `${history}${text}\n`).pipe(Effect.orDie);
      return yield* reply.build(turn, ctx);
    }),
  };
};

describe("Spec: Claude multi-account switch", () => {
  it.effect(
    "resumes the same native session on another account's transcript tree and copies it back",
    () =>
      Effect.gen(function* () {
        const { fs, a, b, story } = yield* accounts;
        const { claude_a: providerA, claude_b: providerB } = story.providers;
        yield* fs.writeFileString(a.transcript, "imported history\n");
        const t1 = Thread.ref("claude-account-round-trip");

        yield* story(
          Story.when(importClaudeSession(t1)),
          Story.when(Thread.send(t1, "first")),
          Story.call(providerA.resumeThread, { threadId: t1, nativeThreadId: NATIVE_SESSION }),
          Story.succeed(providerA.resumeThread),
          Story.turnStarts(t1, "first", { provider: providerA }),
          Story.emit(claudeReply(fs, t1, a.transcript, "reply on A")),

          // A switch made mid-run reaches the server only on the queued message's selection.
          Story.when(Thread.queue(t1, "second", { modelSelection: accountB })),
          Story.emit(Provider.turnCompleted(t1)),
          Story.call(providerB.resumeThread, { threadId: t1, nativeThreadId: NATIVE_SESSION }),
          Story.succeed(providerB.resumeThread),
          Story.turnStarts(t1, "second", { provider: providerB }),
          Story.emit(claudeReply(fs, t1, b.transcript, "reply on B")),
          Story.emit(Provider.turnCompleted(t1)),

          // Switching back resumes from B's continued transcript, not A's stale copy.
          Story.when(Thread.send(t1, "third", { modelSelection: accountA })),
          Story.call(providerA.resumeThread, { threadId: t1, nativeThreadId: NATIVE_SESSION }),
          Story.succeed(providerA.resumeThread),
          Story.turnStarts(t1, "third", { provider: providerA }),
          Story.emit(claudeReply(fs, t1, a.transcript, "reply on A again")),
          Story.emit(Provider.turnCompleted(t1)),

          Story.runs(t1, ["completed", "completed", "completed"]),
          Story.projection(t1, (p) => {
            assert.isEmpty(p.contextHandoffs);
          }),
        );

        assert.equal(
          yield* fs.readFileString(a.transcript),
          "imported history\nreply on A\nreply on B\nreply on A again\n",
        );
        assert.equal(
          yield* fs.readFileString(b.transcript),
          "imported history\nreply on A\nreply on B\n",
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "fails the switch without a portable hand-off when the source transcript is missing",
    () =>
      Effect.gen(function* () {
        const { fs, b, story } = yield* accounts;
        const { claude_a: providerA } = story.providers;
        const t1 = Thread.ref("claude-account-missing-source");

        yield* story(
          Story.when(importClaudeSession(t1)),
          Story.when(Thread.send(t1, "first")),
          Story.call(providerA.resumeThread, { threadId: t1, nativeThreadId: NATIVE_SESSION }),
          Story.succeed(providerA.resumeThread),
          Story.turnStarts(t1, "first", { provider: providerA }),
          Story.emit(Provider.turnCompleted(t1)),

          // Account A has no transcript for the session, so every start attempt fails before B resumes.
          Story.when(Thread.send(t1, "second", { modelSelection: accountB })),
          ...[100, 200, 400, 800].map((millis) => Story.advance(Duration.millis(millis))),
          Story.runs(t1, ["completed", "failed"]),
          Story.projection(t1, (p) => {
            assert.isEmpty(p.contextHandoffs);
          }),
        );

        assert.isFalse(yield* fs.exists(b.transcript));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
