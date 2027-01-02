/** Model-aware warnings for the account selected in the composer. */
import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/shell";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderUsageWindow,
  UsageLimitsReport,
} from "@t3tools/contracts/providerUsageLimits";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { isPullRequestWatchTask } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import {
  LIMIT_WARNING_PERCENT,
  usageWindowAppliesToModel,
  usageWindowModelScope,
} from "@t3tools/shared/providerAccountPick";

import { getAppModelOptionsForInstance } from "../../modelSelection";
import { isProviderInstancePickerReady, type ProviderInstanceEntry } from "../../providerInstances";

type LimitAccount = UsageLimitsReport["accounts"][number];

export interface LimitWarning {
  readonly accountLabel: string;
  readonly windowLabel: string;
  readonly usedPercent: number;
  readonly availability: string;
  /** The best-ranked account the thread can move to that has more left than the current one. */
  readonly switchTarget: {
    readonly instanceId: ProviderInstanceId;
    readonly label: string;
  } | null;
  /** Dismissals expire on reset or escalation from nearly spent to exhausted. */
  readonly key: string;
}

function hasReset(window: ServerProviderUsageWindow, now: number) {
  return window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now;
}

function accountLabel(account: LimitAccount) {
  return account.displayName?.trim() || account.label;
}

function accountKey(account: LimitAccount) {
  return account.email?.trim().toLowerCase() || account.id;
}

/** The instances whose model picker rows offer this model. */
export function instancesOfferingModel(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  settings: UnifiedSettings,
  model: string,
): ReadonlySet<ProviderInstanceId> {
  return new Set(
    entries
      .filter(
        (entry) =>
          isProviderInstancePickerReady(entry) &&
          entry.installed &&
          entry.snapshot.auth.status !== "unauthenticated" &&
          getAppModelOptionsForInstance(settings, entry).some(
            (option) => option.slug === model && !option.isUnavailable,
          ),
      )
      .map((entry) => entry.instanceId),
  );
}

/**
 * Whether the next message on `target` stops background work of the session on `running`.
 * It does when the server resumes the same native conversation there; a portable handoff
 * leaves the old session up. T3 Code runs pull request watches and delegated threads itself.
 */
export function switchStopsBackgroundWork(input: {
  readonly running: ProviderInstanceEntry | undefined;
  readonly target: ProviderInstanceEntry | undefined;
  readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly turnItems: ReadonlyArray<ThreadStructureTurnItem>;
}): boolean {
  const { running, target } = input;
  if (!running || !target || running.instanceId === target.instanceId) return false;
  const resumes =
    running.driverKind === target.driverKind &&
    (running.driverKind === "claudeAgent" ||
      (running.continuationGroupKey !== undefined &&
        running.continuationGroupKey === target.continuationGroupKey));
  const delegatedIds = new Set<string>(
    input.turnItems.flatMap((item) =>
      item.type === "subagent" && item.origin === "app_owned" ? [item.subagentId] : [],
    ),
  );
  return (
    resumes &&
    input.tasks.some((task) => !isPullRequestWatchTask(task) && !delegatedIds.has(task.taskId))
  );
}

/** Shared windows still apply when a model has its own additional allowance. */
export function resolveLimitWarning(
  report: UsageLimitsReport | null,
  instanceId: string | null,
  model: string,
  hasUnreportedAccounts = false,
  login?: { readonly driver: string; readonly email: string | undefined },
  switchableInstanceIds?: ReadonlySet<ProviderInstanceId>,
): LimitWarning | null {
  if (!report || instanceId === null) return null;
  // A report keeps one instance per login, so another instance of this login may stand in.
  const sameLogin = login?.email
    ? report.accounts.filter(
        (candidate) =>
          candidate.instanceId &&
          candidate.driver === login.driver &&
          candidate.email?.trim().toLowerCase() === login.email?.trim().toLowerCase(),
      )
    : [];
  const account =
    report.accounts.find((candidate) => candidate.instanceId === instanceId) ??
    (sameLogin.length === 1 ? sameLogin[0] : undefined);
  if (!account || account.limits.unavailable) return null;
  const now = Date.parse(report.createdAt);
  const relevantWindows = account.limits.windows.filter((window) =>
    usageWindowAppliesToModel(window, account.driver, model),
  );
  const warningWindow = relevantWindows
    .filter((window) => window.usedPercent >= LIMIT_WARNING_PERCENT && !hasReset(window, now))
    .toSorted((a, b) => b.usedPercent - a.usedPercent)[0];
  if (!warningWindow) return null;

  const scopedWindow = report.accounts
    .filter((candidate) => candidate.driver === account.driver)
    .flatMap((candidate) => candidate.limits.windows)
    .find(
      (window) =>
        usageWindowModelScope(window, account.driver) &&
        usageWindowAppliesToModel(window, account.driver, model),
    );
  const scopeLabel = scopedWindow?.label.split("·").at(-1)?.trim();
  const allowance = scopeLabel || "quota";
  const requiredIds = new Set(relevantWindows.map((window) => window.id));
  if (scopedWindow) requiredIds.add(scopedWindow.id);
  let unknown = hasUnreportedAccounts || report.notices.length > 0;
  const selectedExhausted = relevantWindows.some(
    (window) => window.usedPercent >= 100 && !hasReset(window, now),
  );
  const alternatives: Array<{
    label: string;
    remaining: number;
    instanceId: ProviderInstanceId | undefined;
  }> = [];
  const seen = new Set([accountKey(account)]);
  const nativeLabels = new Map(
    report.accounts
      .filter((candidate) => candidate.instanceId)
      .map((candidate) => [accountKey(candidate), accountLabel(candidate)]),
  );
  // Duplicate native/hub readings share quota. Prefer usable reads, then freshness.
  const candidates = report.accounts.toSorted((a, b) => {
    const aUsable = !a.limits.unavailable && a.limits.windows.length > 0;
    const bUsable = !b.limits.unavailable && b.limits.windows.length > 0;
    return (
      Number(bUsable) - Number(aUsable) ||
      Date.parse(b.limits.checkedAt) - Date.parse(a.limits.checkedAt)
    );
  });
  for (const candidate of candidates) {
    const key = accountKey(candidate);
    if (candidate.driver !== account.driver || seen.has(key)) continue;
    seen.add(key);
    const windows = candidate.limits.windows.filter((window) =>
      usageWindowAppliesToModel(window, candidate.driver, model),
    );
    if (candidate.limits.unavailable || windows.length === 0) {
      unknown = true;
      continue;
    }
    if (windows.some((window) => window.usedPercent >= 100 && !hasReset(window, now))) continue;
    // A passed reset needs a fresh probe; it is not evidence of a full allowance.
    if (
      windows.some((window) => hasReset(window, now)) ||
      [...requiredIds].some((id) => !windows.some((window) => window.id === id))
    ) {
      unknown = true;
      continue;
    }
    // A hub reading stands for the account's local login, unless two logins share its email.
    const logins = report.accounts.filter(
      (reported) =>
        reported.instanceId && reported.driver === candidate.driver && accountKey(reported) === key,
    );
    // The hub can read another workspace of that email, so the login's own spent window still counts.
    const login =
      logins.length === 1 &&
      !logins[0]!.limits.windows.some(
        (window) =>
          window.usedPercent >= 100 &&
          !hasReset(window, now) &&
          usageWindowAppliesToModel(window, candidate.driver, model),
      )
        ? logins[0]
        : undefined;
    alternatives.push({
      instanceId: candidate.instanceId ?? login?.instanceId,
      label: nativeLabels.get(key) ?? accountLabel(candidate),
      remaining:
        Math.floor((100 - Math.max(...windows.map((window) => window.usedPercent))) * 10) / 10,
    });
  }
  alternatives.sort((a, b) => b.remaining - a.remaining || a.label.localeCompare(b.label));
  const switchTarget = alternatives.find(
    ({ instanceId, remaining }) =>
      instanceId !== undefined &&
      switchableInstanceIds?.has(instanceId) &&
      remaining > 100 - warningWindow.usedPercent,
  );
  let availability: string;
  if (alternatives.length > 0) {
    const names = alternatives
      .slice(0, 3)
      .map(
        (candidate) =>
          `${candidate.label} (${candidate.remaining < 1 ? "<1" : candidate.remaining}% left)`,
      )
      .join(", ");
    const more = alternatives.length > 3 ? ` +${alternatives.length - 3} more` : "";
    availability = `${scopeLabel ? `${scopeLabel} available` : "Quota available"}: ${names}${more}`;
  } else if (unknown) {
    availability = `${scopeLabel ? `${scopeLabel} availability` : "Availability"} on other accounts is unknown`;
  } else if (selectedExhausted) {
    availability = `No ${allowance} left on any account`;
  } else {
    availability = `No ${allowance} left on other accounts`;
  }
  return {
    accountLabel: accountLabel(account),
    windowLabel: warningWindow.label,
    usedPercent: warningWindow.usedPercent,
    availability,
    switchTarget: switchTarget?.instanceId
      ? { instanceId: switchTarget.instanceId, label: switchTarget.label }
      : null,
    key: `${account.id}:${warningWindow.id}:${warningWindow.resetsAt ?? ""}:${warningWindow.usedPercent >= 100 ? "exhausted" : "near"}`,
  };
}

const dismissedKeys = new Set<string>();

export function dismissLimitWarning(key: string): void {
  dismissedKeys.add(key);
}

export function isLimitWarningDismissed(key: string | null): boolean {
  return key !== null && dismissedKeys.has(key);
}
