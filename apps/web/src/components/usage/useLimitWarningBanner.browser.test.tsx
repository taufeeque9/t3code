import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { ComposerBannerStack } from "../chat/ComposerBannerStack";
import { useComposerSelection } from "../chat/useComposerSelection";
import { useLimitWarningBanner } from "./useLimitWarningBanner";

const environmentId = EnvironmentId.make("environment-local");
const claudeAgent = ProviderDriverKind.make("claudeAgent");
const model = "claude-fable-5";

function claude(instanceId: string, displayName: string, usedPercent: number): ServerProvider {
  const effort = {
    id: "effort",
    label: "Effort",
    type: "select" as const,
    options: [
      { id: "low", label: "Low" },
      { id: "high", label: "High" },
    ],
  };
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: claudeAgent,
    displayName,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      {
        slug: model,
        name: "Fable",
        isCustom: false,
        capabilities: { optionDescriptors: [effort] },
      },
    ],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt: "2026-01-01T00:00:00.000Z",
      windows: [{ id: "five_hour", kind: "session", label: "Session", usedPercent }],
    },
  };
}

function LimitWarning(props: {
  thread: EnvironmentThreadShell;
  providers: ReadonlyArray<ServerProvider>;
}) {
  const composerDraftTarget = scopeThreadRef(environmentId, props.thread.id);
  const { onProviderModelSelectStable } = useComposerSelection({
    environmentId,
    composerDraftTarget,
    draftThread: null,
    activeThread: props.thread,
    activeRuntime: null,
    activeProjectSettings: { settings: { newWorktreesStartFromOrigin: false } },
    settings: DEFAULT_UNIFIED_SETTINGS,
    providerStatuses: props.providers,
    lockedProvider: null,
    supportsProviderSwitchingViaHandoff: true,
    multipleModelSelections: null,
    runtimeMode: "full-access",
    isLocalDraftThread: false,
    canOverrideServerThreadEnvMode: false,
    setPendingServerThreadEnvModeEntry: () => {},
    setPendingServerThreadStartFromOriginByThreadId: () => {},
    scheduleComposerFocus: () => {},
  });
  // ChatView's value: it holds a started thread to accounts that share its history folder.
  const { instanceId } = props.thread.modelSelection;
  const banner = useLimitWarningBanner({
    composerDraftTarget,
    providers: props.providers,
    selectedProvider: claudeAgent,
    instanceId,
    requestedInstanceId: instanceId,
    threadModelSelection: props.thread.modelSelection,
    projectModelSelection: null,
    threadStarted: true,
    settings: DEFAULT_UNIFIED_SETTINGS,
    usageLimitSources: [],
    providerInstanceEntries: deriveProviderInstanceEntries(props.providers),
    canSwitchAccount: true,
    switchDisabled: false,
    runningInstanceId: instanceId,
    backgroundTasks: [],
    backgroundTurnItems: [],
    onSwitchAccount: onProviderModelSelectStable,
  });
  return <ComposerBannerStack items={banner ? [banner] : []} />;
}

it("switches a nearly spent account in the composer, keeping the model and its options", async () => {
  const spent = claude("claude-alpha", "Claude Alpha", 97);
  const fresh = claude("claude-beta", "Claude Beta", 12);
  const high = [{ id: "effort", value: "high" }];
  const thread = {
    environmentId,
    id: ThreadId.make("thread-nearly-spent"),
    modelSelection: createModelSelection(spent.instanceId, model, high),
  } as EnvironmentThreadShell;
  // The other account was last used at another effort.
  useComposerDraftStore
    .getState()
    .setStickyModelSelection(
      createModelSelection(fresh.instanceId, model, [{ id: "effort", value: "low" }]),
    );
  await using screen = await render(
    <AppAtomRegistryProvider>
      <LimitWarning thread={thread} providers={[spent, fresh]} />
    </AppAtomRegistryProvider>,
  );
  await screen.getByRole("button", { name: "Switch to Claude Beta" }).click();

  const draft = useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(environmentId, thread.id));
  expect(draft?.activeProvider).toBe(fresh.instanceId);
  expect(draft?.modelSelectionByProvider[fresh.instanceId]).toEqual(
    createModelSelection(fresh.instanceId, model, high),
  );
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});
