import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import type * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";

const RECHECK_MS = 5 * 60_000;

/**
 * Reads the usage of an account that holds delegates, when a read is due, and returns when the
 * next one is. A redeemed reset credit opens an account before the reset its failure named, and
 * the interval check that would report it runs only for a client in the foreground.
 */
export const recheckHold = Effect.fnUntraced(function* (
  recheck: { checkedAt: number },
  // Instances can share the login, and one of them may be removed or unable to read.
  held: { readonly at: number; readonly instanceIds: ReadonlySet<ProviderInstanceId> },
  instances: ProviderInstanceRegistry.ProviderInstanceRegistry["Service"],
  now: number,
) {
  const dueAt = Math.max(held.at, recheck.checkedAt) + RECHECK_MS;
  if (dueAt > now) return dueAt;
  recheck.checkedAt = now;
  for (const id of held.instanceIds) {
    const instance = yield* instances.getInstance(id);
    yield* (instance?.snapshot.refreshUsage?.() ?? Effect.void).pipe(
      Effect.ignoreCause({ log: true }),
      Effect.forkScoped,
    );
  }
  return now + RECHECK_MS;
});
