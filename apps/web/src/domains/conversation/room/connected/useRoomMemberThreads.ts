import { selectActiveRoomMemberBindings } from "@exodus/client-runtime/conversation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";

import { useQuietThreadShells } from "~/environments/entities";

import type { RoomMemberThreadInput } from "./roomManagementTypes";

const RUNNING_THREAD_STATUSES = new Set(["preparing", "starting", "running"]);

export function useRoomMemberThreads(
  environmentId: EnvironmentId | null,
  state: DomainProjectionState | null,
  roomId: RoomId,
  supplied: Readonly<Record<string, RoomMemberThreadInput>> | undefined,
): Readonly<Record<string, RoomMemberThreadInput>> {
  const bindings =
    state && supplied === undefined ? selectActiveRoomMemberBindings(state, roomId) : [];
  const threadShells = useQuietThreadShells(
    environmentId === null
      ? null
      : { environmentId, threadIds: bindings.map((binding) => binding.threadId) },
  );
  if (supplied !== undefined) return supplied;
  const threadById = new Map(threadShells.map((shell) => [shell.id, shell]));
  const result: Record<string, RoomMemberThreadInput> = {};
  for (const binding of bindings) {
    const shell = threadById.get(binding.threadId);
    if (!shell) continue;
    const isRunning =
      shell.source.activeRunId !== null ||
      shell.runtime?.activeRunId != null ||
      RUNNING_THREAD_STATUSES.has(shell.source.status) ||
      (shell.runtime?.status !== undefined && RUNNING_THREAD_STATUSES.has(shell.runtime.status));
    const previous = result[binding.botId];
    if (!previous || isRunning) {
      result[binding.botId] = {
        isRunning,
        latestRunId: shell.source.activeRunId ?? shell.source.latestRunId,
      };
    }
  }

  return result;
}
