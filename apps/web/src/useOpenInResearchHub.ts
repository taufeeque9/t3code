import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";

import { useOpenInSystemBrowser } from "./browser/useOpenInSystemBrowser";
import { stackedThreadToast, toastManager } from "./components/ui/toast";
import { orchestrationEnvironment } from "./state/orchestration";
import { useEnvironmentScope } from "./state/session";
import { useAtomCommand } from "./state/use-atom-command";

/**
 * Opens a host file's research hub page in the system browser, or reports that the hub has none.
 * Undefined when this connection cannot ask about the environment's files.
 */
export function useOpenInResearchHub(
  environmentId: EnvironmentId | null,
): ((path: string | Promise<string>) => Promise<void>) | undefined {
  const gt = useGT();
  const m = useMessages();
  const findFileLink = useAtomCommand(orchestrationEnvironment.findResearchHubFileLink, {
    reportFailure: false,
  });
  const openInSystemBrowser = useOpenInSystemBrowser(environmentId);
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  if (environmentId === null || !canReadFiles) return undefined;

  const open = async (path: string | Promise<string>) => {
    const filePath = await path;
    const result = await findFileLink({ environmentId, input: { path: filePath } });
    if (isAtomCommandInterrupted(result)) return;
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    if (result.value.status === "found") {
      await openInSystemBrowser(result.value.url);
      return;
    }
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Not in the research hub`,
        description: result.value.reason ?? filePath,
      }),
    );
  };
  return (path) =>
    open(path).catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Unable to open in research hub`,
          description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
        }),
      );
    });
}
