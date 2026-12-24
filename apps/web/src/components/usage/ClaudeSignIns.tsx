import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { ProviderAuthenticationSection } from "../settings/ProviderAuthenticationSection";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { collectClaudeSignIns, type ClaudeSignInCandidate } from "./claudeSignIn";

type Presentations = Parameters<typeof collectClaudeSignIns>[0];

/** One account's row. The grant belongs to the account's environment, so each row reads its own. */
function ClaudeSignInRow({
  candidate,
  onSignIn,
}: {
  readonly candidate: ClaudeSignInCandidate;
  readonly onSignIn: (candidate: ClaudeSignInCandidate) => void;
}) {
  const canManageProviders = useEnvironmentScope(candidate.environmentId, AuthProvidersManageScope);
  return (
    <div className="flex items-center gap-3 text-xs">
      <span className="min-w-0 truncate text-muted-foreground">
        {candidate.listedInNotices
          ? candidate.displayName
          : `${candidate.displayName}: ${candidate.notice}`}
      </span>
      <Button
        size="xs"
        variant="outline"
        className="ms-auto shrink-0"
        disabled={!canManageProviders}
        onClick={() => onSignIn(candidate)}
      >
        <T>Sign in</T>
      </Button>
    </div>
  );
}

/** The account's sign-in from Settings, opened where its broken credential is reported. */
function ClaudeSignInDialog({
  target,
  presentations,
  onClose,
}: {
  readonly target: ClaudeSignInCandidate;
  readonly presentations: Presentations;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const canManageProviders = useEnvironmentScope(target.environmentId, AuthProvidersManageScope);
  const provider = presentations
    .get(target.environmentId)
    ?.serverConfig?.providers?.find((entry) => entry.instanceId === target.instanceId);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{gt`Sign in to ${{ provider: target.displayName }}`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {provider ? (
            <ProviderAuthenticationSection
              environmentId={target.environmentId}
              environmentLabel={target.environmentLabel}
              instanceId={target.instanceId}
              provider={provider}
              readOnly={!canManageProviders}
            />
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/**
 * The way back in for a Claude account whose credential stopped working, next
 * to the notice that says so. Renders nothing when every account reports.
 */
export function ClaudeSignIns({ presentations }: { readonly presentations: Presentations }) {
  const [target, setTarget] = useState<ClaudeSignInCandidate | null>(null);
  const m = useMessages();
  const candidates = collectClaudeSignIns(presentations, m);
  if (candidates.length === 0 && target === null) return null;
  return (
    <div className="flex flex-col gap-2">
      {candidates.map((candidate) => (
        <ClaudeSignInRow key={candidate.key} candidate={candidate} onSignIn={setTarget} />
      ))}
      {target ? (
        <ClaudeSignInDialog
          key={target.key}
          target={target}
          presentations={presentations}
          onClose={() => setTarget(null)}
        />
      ) : null}
    </div>
  );
}
