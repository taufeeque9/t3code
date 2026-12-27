import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { useGT } from "gt-react";

import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor } from "../../providerInstances";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
} from "../../state/environments";
import { EMPTY_SERVER_PROVIDERS } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { TraitsPicker } from "../chat/TraitsPicker";
import { toastManager } from "../ui/toast";
import {
  SETTINGS_PICKER_TRIGGER_CLASSNAME,
  SettingResetButton,
  SettingsRow,
} from "./settingsLayout";
import { useOptionalSettingsScope, useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedModelDisabledReason } from "./useScopedModelAvailability";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/** The Providers panel can render without a settings scope, as its tests do; this row needs one. */
export function RefusalFallbackRow() {
  return useOptionalSettingsScope() === null ? null : <ScopedRefusalFallbackRow />;
}

function ScopedRefusalFallbackRow() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const { target } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["refusalFallbackModelSelection"]);
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const environmentId = target?.environmentId ?? environments[0]?.environmentId ?? null;
  const providers =
    (environmentId === null ? undefined : providersByEnvironment.get(environmentId)) ??
    EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const modelDisabledReason = useScopedModelDisabledReason(
    "refusalFallbackModelSelection",
    settings,
    entries,
  );

  const saved = mixed ? null : settings.refusalFallbackModelSelection;
  const firstEntry = entries.find((entry) => entry.models.length > 0);
  // The picker needs a selection to open on; with nothing saved its label still reads "None".
  const shown =
    saved ??
    (firstEntry?.models[0]
      ? createModelSelection(firstEntry.instanceId, firstEntry.models[0].slug)
      : null);
  const savedEntry = entries.find((entry) => entry.instanceId === saved?.instanceId);

  const save = (refusalFallbackModelSelection: ModelSelection | null) =>
    updateSettings({ refusalFallbackModelSelection });

  return (
    <SettingsRow
      serverScoped
      settingKeys={["refusalFallbackModelSelection"]}
      mixed={mixed}
      {...setting("refusal-fallback-model")}
      description={gt`Continues a thread on this model when Claude's safeguards stop a turn. Claude Code's own model switch runs first unless switchModelsOnFlag is false in its settings.`}
      resetAction={
        mixed || saved !== null ? (
          <SettingResetButton
            ariaLabel={gt`Reset safeguard fallback model to default`}
            onClick={() => save(null)}
          />
        ) : null
      }
      control={
        shown === null ? null : (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={environmentId}
              activeInstanceId={shown.instanceId}
              model={shown.model}
              lockedProvider={null}
              instanceEntries={entries}
              modelOptionsByInstance={getCustomModelOptionsByInstance(
                settings,
                providers,
                shown.instanceId,
                shown.model,
              )}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              triggerAriaLabel={gt`Safeguard fallback model`}
              {...(mixed
                ? { triggerLabel: gt({ context: "values differ across targets" })`Mixed` }
                : saved === null
                  ? { triggerLabel: gt({ context: "no fallback model" })`None` }
                  : {})}
              getModelDisabledReason={modelDisabledReason}
              onInstanceModelChange={(instanceId, model) => {
                const reason = modelDisabledReason(instanceId, model);
                if (reason) {
                  toastManager.add({
                    type: "error",
                    title: gt`Fallback model not saved`,
                    description: reason,
                  });
                  return;
                }
                save(pickModelSelection(saved, instanceId, model));
              }}
            />
            {saved !== null && savedEntry ? (
              <TraitsPicker
                provider={savedEntry.driverKind}
                models={savedEntry.models}
                model={saved.model}
                modelOptions={saved.options ?? []}
                allowPromptInjectedEffort={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  save(createModelSelection(saved.instanceId, saved.model, options))
                }
              />
            ) : null}
          </div>
        )
      }
    />
  );
}
