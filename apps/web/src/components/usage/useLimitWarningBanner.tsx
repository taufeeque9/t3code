import type { ModelSelection } from "@t3tools/contracts/modelSelection";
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
import { NO_PROVIDER_MODEL_SELECTION } from "../../providerInstances";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { dismissLimitWarning, isLimitWarningDismissed, resolveLimitWarning } from "./limitWarning";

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
}): ComposerBannerStackItem | null {
  const gt = useGT();
  const draftModelState = useComposerDraftModelState(input.composerDraftTarget);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const { selectedModel } = deriveEffectiveComposerModelState({
    draft: draftModelState,
    providers: input.providers,
    selectedProvider: input.selectedProvider,
    selectedInstanceId: input.instanceId ?? NO_PROVIDER_MODEL_SELECTION.instanceId,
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
    input.instanceId === null
      ? null
      : collectProviderUsageLimits(
          input.instanceId,
          input.providers,
          input.usageLimitSources,
          now,
          selectedModel,
        ),
    input.instanceId,
    selectedModel,
    input.providers.some(
      (provider) =>
        provider.driver === input.selectedProvider &&
        provider.enabled &&
        provider.installed &&
        provider.usageLimits === undefined,
    ),
    {
      driver: input.selectedProvider,
      email: input.providers.find((provider) => provider.instanceId === input.instanceId)?.auth
        .email,
    },
  );
  if (!warning || warning.key === dismissedKey || isLimitWarningDismissed(warning.key)) {
    return null;
  }
  return {
    id: `limit-warning:${warning.key}`,
    variant: "warning",
    icon: <TriangleAlertIcon />,
    title: gt`${{ account: warning.accountLabel }}: ${{ percent: warning.usedPercent }}% of ${{ window: warning.windowLabel }} used`,
    children: <p className="text-xs text-muted-foreground">{warning.availability}</p>,
    dismissLabel: gt`Dismiss limit warning`,
    onDismiss: () => {
      dismissLimitWarning(warning.key);
      setDismissedKey(warning.key);
    },
  };
}
