import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/shell";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { UsageLimitSourceSnapshots } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import { collectProviderUsageLimits } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import { TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import {
  type ComposerThreadTarget,
  deriveEffectiveComposerModelState,
  useComposerDraftModelState,
} from "../../composerDraftStore";
import { useNowAfterDeadlines } from "../../hooks/useDeadline";
import { draftModelSelectionApplies } from "../../lib/chatThreadActions";
import { NO_PROVIDER_MODEL_SELECTION, type ProviderInstanceEntry } from "../../providerInstances";
import { ComposerBanner } from "../chat/ComposerBanner";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  dismissLimitWarning,
  instancesOfferingModel,
  isLimitWarningDismissed,
  resolveLimitWarning,
  switchStopsBackgroundWork,
} from "./limitWarning";

/**
 * A composer banner when the composer's account is nearly spent. Unlike the
 * on-demand usage panel it is not gated on the user asking: a thread about to
 * be refused should say so before the turn is spent. It reads the live provider
 * statuses, so it costs no extra request.
 */
export function useLimitWarningBanner(input: {
  readonly composerDraftTarget: ComposerThreadTarget;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly selectedProvider: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId | null;
  readonly requestedInstanceId: ProviderInstanceId | null | undefined;
  readonly threadModelSelection: ModelSelection | null | undefined;
  readonly projectModelSelection: ModelSelection | null | undefined;
  readonly threadStarted: boolean;
  readonly settings: UnifiedSettings;
  readonly usageLimitSources: UsageLimitSourceSnapshots;
  readonly providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  readonly canSwitchAccount: boolean;
  readonly switchDisabled: boolean;
  /** The account the thread's session runs on; the composer may already have another selected. */
  readonly runningInstanceId: ProviderInstanceId | null | undefined;
  readonly backgroundTasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly backgroundTurnItems: ReadonlyArray<ThreadStructureTurnItem>;
  readonly onSwitchAccount: (
    instanceId: ProviderInstanceId,
    model: string,
    options: { readonly modelOptions: NonNullable<ModelSelection["options"]> },
  ) => void;
}): ComposerBannerStackItem | null {
  const gt = useGT();
  const draftModelState = useComposerDraftModelState(input.composerDraftTarget);
  // ChatView keeps a started thread on its continuation group, but the composer takes any pick.
  const pickedId = draftModelSelectionApplies(draftModelState, input.threadStarted)
    ? draftModelState?.activeProvider
    : null;
  const picked = input.canSwitchAccount
    ? input.providerInstanceEntries.find(
        (entry) => entry.instanceId === pickedId && entry.enabled && entry.isAvailable,
      )
    : undefined;
  const instanceId = picked?.instanceId ?? input.instanceId;
  const selectedProvider = picked?.driverKind ?? input.selectedProvider;
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const { selectedModel, modelOptions } = deriveEffectiveComposerModelState({
    draft: draftModelState,
    providers: input.providers,
    selectedProvider,
    selectedInstanceId: instanceId ?? NO_PROVIDER_MODEL_SELECTION.instanceId,
    requestedInstanceId: input.requestedInstanceId,
    threadModelSelection: input.threadModelSelection,
    projectModelSelection: input.projectModelSelection,
    threadStarted: input.threadStarted,
    settings: input.settings,
  });
  // A passed reset lifts the warning.
  const now = useNowAfterDeadlines(
    [
      ...input.providers.map((provider) => provider.usageLimits),
      ...input.usageLimitSources.flatMap((source) =>
        source.accounts.map((account) => account.usageLimits),
      ),
    ].flatMap((limits) =>
      (limits?.windows ?? []).flatMap((window) =>
        window.resetsAt === undefined ? [] : [Date.parse(window.resetsAt)],
      ),
    ),
  );
  const warning = resolveLimitWarning(
    instanceId === null
      ? null
      : collectProviderUsageLimits(
          instanceId,
          input.providers,
          input.usageLimitSources,
          now,
          selectedModel,
        ),
    instanceId,
    selectedModel,
    input.providers.some(
      (provider) =>
        provider.driver === selectedProvider &&
        provider.enabled &&
        provider.installed &&
        provider.usageLimits === undefined,
    ),
    {
      driver: selectedProvider,
      email: input.providers.find((provider) => provider.instanceId === instanceId)?.auth.email,
    },
    input.canSwitchAccount
      ? instancesOfferingModel(input.providerInstanceEntries, input.settings, selectedModel)
      : undefined,
  );
  if (!warning || warning.key === dismissedKey || isLimitWarningDismissed(warning.key)) {
    return null;
  }
  const { switchTarget } = warning;
  const currentOptions = instanceId === null ? undefined : modelOptions?.[instanceId];
  const entryFor = (instanceId: ProviderInstanceId | null | undefined) =>
    input.providerInstanceEntries.find((entry) => entry.instanceId === instanceId);
  const stopsBackgroundWork = switchStopsBackgroundWork({
    running: entryFor(input.runningInstanceId),
    target: entryFor(switchTarget?.instanceId),
    tasks: input.backgroundTasks,
    turnItems: input.backgroundTurnItems,
  });
  return {
    id: `limit-warning:${warning.key}`,
    variant: "warning",
    icon: <TriangleAlertIcon />,
    title: gt`${{ account: warning.accountLabel }}: ${{ percent: warning.usedPercent }}% of ${{ window: warning.windowLabel }} used`,
    children: (
      <ComposerBanner.Body className="text-xs text-muted-foreground">
        {warning.availability}
      </ComposerBanner.Body>
    ),
    actions: switchTarget ? (
      <SharedTooltipTrigger
        disabled={!stopsBackgroundWork}
        label={gt`After switching, your next message will stop this thread's background work.`}
        render={
          <InlineButton
            touchTarget="padded"
            disabled={input.switchDisabled}
            onClick={() =>
              input.onSwitchAccount(switchTarget.instanceId, selectedModel, {
                modelOptions: currentOptions ?? [],
              })
            }
          />
        }
      >
        <span className="max-w-56 truncate">{gt`Switch to ${{ label: switchTarget.label }}`}</span>
      </SharedTooltipTrigger>
    ) : null,
    dismissLabel: gt`Dismiss limit warning`,
    onDismiss: () => {
      dismissLimitWarning(warning.key);
      setDismissedKey(warning.key);
    },
  };
}
