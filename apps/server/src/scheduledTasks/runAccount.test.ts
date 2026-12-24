import { assert, it } from "@effect/vitest";
import { ProjectId, ScheduledTaskId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as RunAccount from "./runAccount.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const NOW = Date.parse("2026-12-20T03:28:59.000Z");
const at = (offsetMs: number) => DateTime.formatIso(DateTime.makeUnsafe(NOW + offsetMs));
const projectId = ProjectId.make("project:accounts");
const pinned: ModelSelection = {
  instanceId: ProviderInstanceId.make("pinned"),
  model: "claude-opus-5-5",
};

const limits = (usedPercent: number, checkedOffsetMs = -60_000): ServerProviderUsageLimits => ({
  checkedAt: at(checkedOffsetMs),
  windows: [
    {
      id: "seven_day",
      kind: "weekly",
      label: "Weekly",
      usedPercent,
      resetsAt: at(86_400_000),
    },
  ],
});
const noReading: ServerProviderUsageLimits = {
  checkedAt: at(60_000),
  windows: [],
  unavailable: { reason: "probeFailed" },
};

const account = (id: string, overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId: ProviderInstanceId.make(id),
  driver: ProviderDriverKind.make("claudeAgent"),
  displayName: `Claude ${id}`,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: at(0),
  models: [{ slug: pinned.model, name: "Opus", isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
  usageLimits: limits(10),
  ...overrides,
});
const REFUSED =
  "Claude pinned is signed out, and no other account of this provider can run claude-opus-5-5.";
const signedOut = { auth: { status: "unauthenticated" } } as const;

const decorateThreadManagement = (
  real: ThreadManagementService.ThreadManagementService["Service"],
): ThreadManagementService.ThreadManagementService["Service"] => ({
  ...real,
  isProviderInstanceEnabledForProject: ({ instanceId }) =>
    Effect.succeed(instanceId !== "disabled"),
});

const withAccounts =
  (...providers: ReadonlyArray<ServerProvider>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return yield* effect.pipe(
        Effect.provide(
          Layer.merge(
            makeScheduledTaskServiceLayer({
              sql,
              scheduler: { register: () => Effect.void },
              decorateThreadManagement,
            }),
            ProviderRegistryMock.layer(providers),
          ),
        ),
      );
    }).pipe(Effect.provide(SqlitePersistence.layerMemory));

it.effect.each([
  { name: "stays on a working account", own: {}, other: {}, expected: "pinned" },
  { name: "leaves a signed-out account", own: signedOut, other: {}, expected: "other" },
  {
    name: "leaves an account out of limits",
    own: { usageLimits: limits(100) },
    other: {},
    expected: "other",
  },
  {
    name: "takes a nearly spent account over failing",
    own: signedOut,
    other: { usageLimits: limits(97) },
    expected: "other",
  },
  {
    name: "leaves an account whose run failed sign-in while its probe still reads signed in",
    own: { usageLimits: noReading },
    other: {},
    failedRun: { class: "provider_error", code: "authentication_failed" } as const,
    expected: "other",
  },
  {
    name: "returns once a newer reading follows the failed run",
    own: { usageLimits: limits(10, 60_000) },
    other: {},
    failedRun: { class: "usage_limit", code: "api_error_429" } as const,
    expected: "pinned",
  },
  {
    name: "ignores a failure another account would share",
    own: { usageLimits: noReading },
    other: {},
    failedRun: { class: "provider_error", code: "api_error" } as const,
    expected: "pinned",
  },
])("$name", ({ own, other, expected, ...row }) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const accounts = yield* RunAccount.make;
    if ("failedRun" in row && row.failedRun !== undefined)
      yield* accounts.noteFailure(pinned.instanceId, row.failedRun);
    const selection = yield* accounts.pick(projectId, pinned);
    assert.deepEqual(selection, { ...pinned, instanceId: ProviderInstanceId.make(expected) });
  }).pipe(withAccounts(account("pinned", own), account("other", other))),
);

it.effect("refuses the run when every other account is unusable", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const accounts = yield* RunAccount.make;
    const error = yield* accounts.pick(projectId, pinned).pipe(Effect.flip);
    assert.equal(error.message, REFUSED);
  }).pipe(
    withAccounts(
      account("pinned", signedOut),
      account("spent", { usageLimits: limits(100) }),
      account("signed-out", signedOut),
      account("disabled"),
      account("no-model", { models: [] }),
      account("codex", { driver: ProviderDriverKind.make("codex") }),
    ),
  ),
);

it.effect.each([
  { name: "launches on the other account", other: {}, launched: ["other"], error: null },
  { name: "opens no thread without one", other: signedOut, launched: [], error: REFUSED },
])("a task on a signed-out account $name", ({ other, launched, error }) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    const sql = yield* SqlClient.SqlClient;
    const launches = yield* Ref.make<ReadonlyArray<string>>([]);
    const layer = makeScheduledTaskServiceLayer({
      sql,
      scheduler: { register: () => Effect.void },
      decorateThreadManagement,
      decorateLaunch: (real) => ({
        ...real,
        launch: (request) =>
          Ref.update(launches, (all) => [...all, request.modelSelection.instanceId]).pipe(
            Effect.as(makeStubLaunchResult(ThreadId.make("thread:launched"), request)),
          ),
        isNonGitProject: () => Effect.succeed(false),
      }),
    }).pipe(
      Layer.provide(
        ProviderRegistryMock.layer([account("pinned", signedOut), account("other", other)]),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const id = ScheduledTaskId.make("task:signed-out");
      yield* service.upsert({
        id,
        title: "Write feed cards",
        prompt: "Write the cards",
        enabled: true,
        schedule: { type: "interval", everyMs: 60_000 },
        projectId,
        workspaceStrategy: { type: "root" },
        modelSelection: pinned,
        runtimeMode: "full-access",
        interactionMode: "default",
        threadMode: "new_thread",
      });
      const { task } = yield* service.runNow({ id });
      assert.equal(task.lastRunError, error);
      assert.deepEqual(yield* Ref.get(launches), launched);
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
