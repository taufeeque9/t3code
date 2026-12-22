import {
  isProviderAvailable,
  type ModelSelection,
  type OrchestrationV2ProviderFailure,
  type ProjectId,
  type ProviderInstanceId,
  ScheduledTaskError,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import {
  accountOutOfLimits,
  pickProviderAccountByLimits,
} from "@t3tools/shared/providerAccountPick";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

type AccountProblem = "signed out" | "out of usage limits";

function accountProblem(
  failure: Pick<OrchestrationV2ProviderFailure, "class" | "code">,
): AccountProblem | null {
  if (failure.class === "usage_limit") return "out of usage limits";
  return failure.code === "authentication_failed" || failure.code === "api_error_401"
    ? "signed out"
    : null;
}

/**
 * Moves a scheduled run off an account that is signed out or out of usage limits, to the
 * same-driver account with the best usable limits.
 */
export const make = Effect.gen(function* () {
  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  // A sign-in revoked before its token expires still probes as signed in, only without a limits
  // reading. So a run's failure counts until a newer reading shows the account works again.
  const failures = yield* Ref.make<
    ReadonlyMap<ProviderInstanceId, { readonly at: number; readonly problem: AccountProblem }>
  >(new Map());

  const noteFailure = (
    instanceId: ProviderInstanceId,
    failure: Pick<OrchestrationV2ProviderFailure, "class" | "code">,
  ) => {
    const problem = accountProblem(failure);
    if (problem === null) return Effect.void;
    return Clock.currentTimeMillis.pipe(
      Effect.flatMap((at) =>
        Ref.update(failures, (current) => new Map(current).set(instanceId, { at, problem })),
      ),
    );
  };

  const pick = Effect.fn("ScheduledTaskRunAccount.pick")(function* (
    projectId: ProjectId,
    selection: ModelSelection,
  ) {
    if (registry === undefined) return selection;
    const providers = yield* registry.refreshInstance(selection.instanceId);
    const now = yield* Clock.currentTimeMillis;
    const failed = yield* Ref.get(failures);
    const problemOf = (provider: ServerProvider): AccountProblem | null => {
      if (provider.auth.status === "unauthenticated") return "signed out";
      if (accountOutOfLimits(provider, selection.model, now)) return "out of usage limits";
      const failure = failed.get(provider.instanceId);
      const limits = provider.usageLimits;
      // An account that never reports limits could not clear its failure, so it is tried again.
      if (failure === undefined || limits === undefined) return null;
      const held = limits.unavailable
        ? limits.unavailable.reason === "probeFailed"
        : Date.parse(limits.checkedAt) <= failure.at;
      return held ? failure.problem : null;
    };
    const current = providers.find((provider) => provider.instanceId === selection.instanceId);
    const problem = current === undefined ? null : problemOf(current);
    if (current === undefined || problem === null) return selection;
    const candidates = yield* Effect.filter(
      providers.filter(
        (provider) =>
          provider.driver === current.driver &&
          provider.instanceId !== current.instanceId &&
          provider.enabled &&
          provider.installed &&
          isProviderAvailable(provider) &&
          provider.models.some((model) => model.slug === selection.model) &&
          problemOf(provider) === null,
      ),
      (provider) =>
        threadManagement.isProviderInstanceEnabledForProject({
          projectId,
          instanceId: provider.instanceId,
        }),
    );
    const instanceId = pickProviderAccountByLimits(candidates, selection.model, now);
    if (instanceId !== null) return { ...selection, instanceId };
    const name = current.displayName ?? current.instanceId;
    return yield* new ScheduledTaskError({
      message: `${name} is ${problem}, and no other account of this provider can run ${selection.model}.`,
    });
  });

  /** The selection that moves a thread's next run to another account; undefined to stay on its own. */
  const pickForThread = Effect.fn("ScheduledTaskRunAccount.pickForThread")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    if (registry === undefined) return undefined;
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null) return undefined;
    const selection = yield* pick(projectId, shell.modelSelection);
    return selection.instanceId === shell.modelSelection.instanceId ? undefined : selection;
  });

  return { pick, pickForThread, noteFailure };
});
