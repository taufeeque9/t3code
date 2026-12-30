import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import {
  resolveProjectProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { isModelHidden } from "@t3tools/shared/listedModels";
import { pickProviderAccountByLimits } from "@t3tools/shared/providerAccountPick";

type ModelVisibility = Pick<ServerSettings, "providerModelPreferences">;

/** The model the composer shows for a selection: a hidden one gives way to the account's default. */
function shownModel(settings: ModelVisibility, provider: ServerProvider, model: string): string {
  if (!isModelHidden(settings, provider, model)) return model;
  const listed = provider.models.filter(
    (candidate) => !candidate.isLegacy && !isModelHidden(settings, provider, candidate.slug),
  );
  return (listed.find((candidate) => candidate.isDefault) ?? listed[0])?.slug ?? model;
}

/**
 * Moves a new thread's default selection to the same-driver account with the best usable
 * limits, keeping its shown model and options. Returns null when the selection should stay as is.
 */
export function resolveNewThreadAccountSelection(input: {
  readonly settings: Pick<
    ServerSettings,
    "autoPickProviderAccount" | "providerInstances" | "projectSettingsOverrides"
  > &
    ModelVisibility;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projectId: ProjectId | null;
  readonly selection: ModelSelection | null;
  readonly now: number;
}): ModelSelection | null {
  const { selection } = input;
  if (!input.settings.autoPickProviderAccount || !selection) return null;
  const current = input.providers.find((provider) => provider.instanceId === selection.instanceId);
  if (current === undefined) return null;
  const model = shownModel(input.settings, current, selection.model);
  const candidates = input.providers.filter(
    (provider) =>
      provider.driver === current.driver &&
      resolveProjectProviderInstanceEnabled(input.settings, input.projectId, provider.instanceId) &&
      isProviderAvailable(provider) &&
      provider.installed &&
      provider.auth.status !== "unauthenticated" &&
      (provider.instanceId === selection.instanceId ||
        (provider.models.some((candidate) => candidate.slug === model) &&
          !isModelHidden(input.settings, provider, model))),
  );
  const instanceId = pickProviderAccountByLimits(candidates, model, input.now);
  return instanceId === null || instanceId === selection.instanceId
    ? null
    : { ...selection, instanceId, model };
}
