import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTaskError } from "@t3tools/contracts/scheduledTask";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { usageProbeTime } from "@t3tools/provider-core/server/usageLimits";
import { pickProviderAccountByLimits } from "@t3tools/shared/providerAccountPick";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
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

  const problemOf = Effect.fn("ScheduledTaskRunAccount.problemOf")(function* (
    provider: ServerProvider,
    model: string,
  ) {
    if (provider.auth.status === "unauthenticated") return "signed out";
    const now = yield* Clock.currentTimeMillis;
    if (exhaustedUsageWindow(provider, now, model) !== undefined) return "out of usage limits";
    const failure = (yield* Ref.get(failures)).get(provider.instanceId);
    if (failure === undefined) return null;
    const limits = provider.usageLimits;
    const probedAt = usageProbeTime(provider);
    // A healthy account that never reports limits could not clear its failure, so it is retried.
    const recovered =
      limits === undefined || limits.unavailable?.reason === "unsupported"
        ? provider.status === "ready"
        : !limits.unavailable && probedAt !== undefined && Date.parse(probedAt) > failure.at;
    if (!recovered) return failure.problem;
    yield* Ref.update(failures, (current) => {
      const next = new Map(current);
      if (next.get(provider.instanceId) === failure) next.delete(provider.instanceId);
      return next;
    });
    return null;
  });

  const pick = Effect.fn("ScheduledTaskRunAccount.pick")(function* (
    projectId: ProjectId,
    selection: ModelSelection,
  ) {
    if (registry === undefined) return selection;
    const { instanceId, model } = selection;
    const providers = yield* registry.refreshInstance(instanceId);
    const pinned = providers.find((provider) => provider.instanceId === instanceId);
    const problem = pinned === undefined ? null : yield* problemOf(pinned, model);
    if (pinned === undefined || problem === null) return selection;
    let candidates = yield* Effect.filter(
      providers.filter(
        (provider) =>
          provider.driver === pinned.driver &&
          provider.instanceId !== instanceId &&
          provider.enabled &&
          provider.installed &&
          isProviderAvailable(provider) &&
          provider.models.some(({ slug }) => slug === model),
      ),
      (provider) =>
        threadManagement.isProviderInstanceEnabledForProject({
          projectId,
          instanceId: provider.instanceId,
        }),
    );
    const now = yield* Clock.currentTimeMillis;
    while (true) {
      const candidateId =
        pickProviderAccountByLimits(candidates, model, now) ??
        pickProviderAccountByLimits(candidates, model, now, 100);
      if (candidateId === null) break;
      const refreshed = (yield* registry.refreshInstance(candidateId)).find(
        (provider) => provider.instanceId === candidateId,
      );
      if (refreshed !== undefined && (yield* problemOf(refreshed, model)) === null)
        return { ...selection, instanceId: candidateId };
      candidates = candidates.filter((provider) => provider.instanceId !== candidateId);
    }
    return yield* new ScheduledTaskError({
      message: `${pinned.displayName ?? instanceId} is ${problem}, and no other account of this provider can run ${model}.`,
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
