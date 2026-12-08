import { createBackupCommands } from "@exodus/client-runtime/host";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useAtomCommand } from "~/state/use-atom-command";
import type { BackupSettingsActions } from "../sections/BackupSettingsSection";

const backup = createBackupCommands(connectionAtomRuntime);

// These requests can include a passphrase. Never report their failure or payload to diagnostics.
const privateCommand = { reportFailure: false, reportDefect: false };

export function useBackupSettingsActions(
  environmentId: EnvironmentId | null,
  canMaintain: boolean,
): BackupSettingsActions | undefined {
  const create = useAtomCommand(backup.createBackup, privateCommand);
  const verify = useAtomCommand(backup.verifyBackup, privateCommand);
  if (environmentId === null || !canMaintain) return undefined;

  return {
    async create(input) {
      const result = await create({ environmentId, input });
      if (result._tag === "Success") return result.value;
      throw new Error("Backup create failed.");
    },
    async verify(input) {
      const result = await verify({ environmentId, input });
      if (result._tag === "Success") return result.value;
      throw new Error("Backup verify failed.");
    },
  };
}
