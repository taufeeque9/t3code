import type { CommandStopTarget } from "@t3tools/client-runtime/work-log/item-detail";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";
import { InlineButton } from "../ui/button";
import { toastManager } from "../ui/toast";

/** Ends one command. The agent's turn and queued messages go on. */
export function StopCommandButton({
  environmentId,
  target,
}: {
  readonly environmentId: EnvironmentId;
  readonly target: CommandStopTarget;
}) {
  const gt = useGT();
  const allowed = useAtomValue(orchestrationEnvironment.stopCommand.permissionAtom(environmentId));
  const stopCommand = useAtomCommand(orchestrationEnvironment.stopCommand);
  const [stopping, setStopping] = useState(false);
  if (!allowed) return null;
  return (
    <InlineButton
      className="shrink-0"
      aria-label={gt`Stop command`}
      disabled={stopping}
      onClick={(event) => {
        event.stopPropagation();
        setStopping(true);
        void stopCommand({ environmentId, input: target }).then((result) => {
          setStopping(false);
          if (result._tag === "Failure") {
            toastManager.add({ type: "error", title: gt`Could not stop command` });
          }
        });
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {stopping ? <T>Stopping...</T> : <T context="verb, stops one running command">Stop</T>}
    </InlineButton>
  );
}
