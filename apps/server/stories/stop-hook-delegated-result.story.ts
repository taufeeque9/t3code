import { assert, describe, it } from "@effect/vitest";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";

describe("Spec: Stop hook delegated results", () => {
  const story = Story.make({ name: "stop-hook-delegated-result" });

  it.effect(
    "wakes the parent with the child's report cut to the inline budget, not the Stop hook appendix",
    () => {
      const parent = Thread.ref("stop-hook-parent");
      const child = Thread.ref("stop-hook-child");
      // 18,000 UTF-8 bytes: over the wake's 16,000-byte allowance on its own.
      const report = "界".repeat(6_000);
      return story(
        Story.runningTurn(parent, "delegate a review"),
        Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /review diff/),
        Story.emit(Provider.turnCompleted(parent)),

        // The child reports, a Stop hook asks it to continue, and it answers the hook.
        Story.emit(Provider.assistantMessage(child, report)),
        Story.emit(
          Provider.turnItem(child, {
            id: "stop-hook",
            type: "notification",
            status: "completed",
            source: { kind: "system" },
            outcome: "updated",
            summary: "Stop hook asked the agent to continue",
            continuation: { kind: "stop_hook" },
          }),
        ),
        Story.emit(Provider.assistantMessage(child, "HOOK_ANSWER")),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /Report truncated/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.result, `${report}\n\n## Stop hook follow-up\n\nHOOK_ANSWER`);
          assert.equal(task.resultReportLength, report.length);

          const wake = p.messages.find((m) => m.delegatedCompletion !== undefined);
          assert.isDefined(wake);
          const heading = `Delegated task ${task.id}`;
          const start = wake.text.indexOf(":\n", wake.text.indexOf(heading)) + 2;
          const kept = wake.text.slice(start, wake.text.indexOf("\n… Report truncated."));
          assert.isAbove(kept.length, 0);
          assert.isTrue(report.startsWith(kept));
          assert.notInclude(wake.text, "�");
          assert.notInclude(wake.text, "HOOK_ANSWER");
          assert.include(wake.text, `Use task_status with taskId ${task.id}`);
          assert.isAtMost(Buffer.byteLength(wake.text), 16_000);
        }),
      );
    },
  );

  it.effect(
    "wakes the parent with the whole report when only the Stop hook appendix overflows",
    () => {
      const parent = Thread.ref("stop-hook-appendix-parent");
      const child = Thread.ref("stop-hook-appendix-child");
      const report = "a".repeat(14_000);
      const answer = "b".repeat(3_000);
      return story(
        Story.runningTurn(parent, "delegate a review"),
        Story.when(Thread.delegate(parent, "review diff", { as: child, completionWake: "always" })),
        Story.turnStarts(child, /review diff/),
        Story.emit(Provider.turnCompleted(parent)),

        Story.emit(Provider.assistantMessage(child, report)),
        Story.emit(
          Provider.turnItem(child, {
            id: "stop-hook",
            type: "notification",
            status: "completed",
            source: { kind: "system" },
            outcome: "updated",
            summary: "Stop hook asked the agent to continue",
            continuation: { kind: "stop_hook" },
          }),
        ),
        Story.emit(Provider.assistantMessage(child, answer)),
        Story.emit(Provider.turnCompleted(child)),

        Story.turnStarts(parent, /task_status/),
        Story.emit(Provider.turnCompleted(parent)),
        Story.projection(parent, (p) => {
          const task = p.subagents[0];
          assert.isDefined(task);
          assert.equal(task.resultReportLength, report.length);
          const wake = p.messages.find((m) => m.delegatedCompletion !== undefined);
          assert.isDefined(wake);
          assert.include(wake.text, report);
          assert.notInclude(wake.text, "## Stop hook follow-up");
          assert.notInclude(wake.text, "Report truncated");
          assert.include(wake.text, `Use task_status with taskId ${task.id}`);
        }),
      );
    },
  );
});
