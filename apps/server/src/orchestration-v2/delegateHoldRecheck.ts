import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";

const RECHECK_MS = 5 * 60_000;
const SERVED_RECHECK_MS = 60_000;

export interface HoldRecheck {
  checkedAt: number;
  /** When a turn last succeeded on the account, although it holds delegates. */
  servedAt: number;
}

/**
 * Reads the usage of an account that holds delegates, when a read is due, and returns when the
 * next one is. A redeemed reset credit opens an account before the reset its failure named, and
 * the interval check that would report it runs only for a client in the foreground.
 */
export const recheckHold = Effect.fnUntraced(function* (
  recheck: HoldRecheck,
  heldAt: number,
  instance: ProviderInstance | undefined,
  now: number,
) {
  const since = Math.max(heldAt, recheck.checkedAt);
  const dueAt = since + (recheck.servedAt > since ? SERVED_RECHECK_MS : RECHECK_MS);
  if (dueAt > now) return dueAt;
  recheck.checkedAt = now;
  yield* (instance?.snapshot.refreshUsage?.() ?? Effect.void).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );
  return now + RECHECK_MS;
});
