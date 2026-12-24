/**
 * Claude accounts the Limits view can offer a sign-in for, collected apart from
 * upstream's notice strings because a sign-in needs the account's identity.
 */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ServerProvider, isProviderAvailable } from "@t3tools/contracts/server";
import { limitsNotice } from "@t3tools/shared/usageLimitsCopy";

export interface ClaudeSignInCandidate {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  readonly environmentLabel: string;
  /** Why the account needs attention, in the same words the notices list uses. */
  readonly notice: string;
  /** Whether upstream's notices already print this one, so it is not said twice. */
  readonly listedInNotices: boolean;
}

/** Everything upstream's notices need, so both read the same presentations. */
type Presentations = ReadonlyMap<
  EnvironmentId,
  {
    readonly entry: { readonly target: { readonly label: string } };
    readonly serverConfig: {
      readonly providers?: readonly ServerProvider[] | undefined;
    } | null;
  }
>;

/**
 * A probe that fails outright leaves `usageLimits` unset, which is exactly how
 * an unusable credential looks and is why an absent report counts here even
 * though upstream's notices skip it. An account that can never report windows
 * is working as configured and is left alone.
 */
export function collectClaudeSignIns(
  presentations: Presentations,
  resolve?: Parameters<typeof limitsNotice>[1],
): readonly ClaudeSignInCandidate[] {
  const candidates: ClaudeSignInCandidate[] = [];
  for (const [environmentId, presentation] of presentations) {
    for (const provider of presentation.serverConfig?.providers ?? []) {
      if (provider.driver !== "claudeAgent") continue;
      if (!provider.enabled || !provider.installed || !isProviderAvailable(provider)) continue;
      const signedOut = provider.auth.status === "unauthenticated";
      if (!signedOut && provider.usageLimits?.unavailable?.reason === "unsupported") continue;

      let notice: string | null;
      if (signedOut) {
        notice = "Sign-in expired.";
      } else if (provider.usageLimits) {
        notice = limitsNotice(provider.usageLimits, resolve);
      } else {
        notice = "Could not read this account's limits.";
      }
      if (notice === null) continue;
      candidates.push({
        key: `${environmentId}:${provider.instanceId}`,
        environmentId,
        instanceId: provider.instanceId,
        displayName: provider.displayName?.trim() || String(provider.driver),
        environmentLabel: presentation.entry.target.label,
        notice,
        listedInNotices: !signedOut && provider.usageLimits !== undefined,
      });
    }
  }
  return candidates;
}
