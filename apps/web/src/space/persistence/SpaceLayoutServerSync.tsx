import { createEnvironmentSubscriptionAtomFamily } from "@exodus/client-runtime/transport/rpc";
import {
  createWorkspaceCollaborationCommands,
  subscribeSpaceLayout,
} from "@exodus/client-runtime/workspace";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useRef } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { useAtomCommand } from "~/rpc/atomHooks";
import { createSpaceLayoutServerPort } from "./spaceLayoutServerPort";
import { defaultSpaceStore } from "../spaceStore";

const collaboration = createWorkspaceCollaborationCommands(connectionAtomRuntime);
const spaceLayoutSubscription = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:workspace:space-layout",
  subscribe: () => subscribeSpaceLayout(),
});

/** Uploads the local cache when the server document is empty and adopts a newer revision. */
export function SpaceLayoutServerSync() {
  const environmentId = usePrimaryEnvironmentId();
  const readLayout = useAtomCommand(collaboration.readSpaceLayout, { reportFailure: false });
  const putLayout = useAtomCommand(collaboration.putSpaceLayout, { reportFailure: false });
  const commandsRef = useRef({ readLayout, putLayout });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps the latest layout commands for the attached server port
  useEffect(() => {
    commandsRef.current = { readLayout, putLayout };
  });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- attaches the environment layout document to the default Space store
  useEffect(() => {
    if (environmentId === null) return;
    return defaultSpaceStore.attachServer(
      createSpaceLayoutServerPort({
        read: () => commandsRef.current.readLayout({ environmentId, input: {} }),
        put: (input) => commandsRef.current.putLayout({ environmentId, input }),
        subscribe: (onDocument) =>
          appAtomRegistry.subscribe(spaceLayoutSubscription({ environmentId, input: {} }), (r) => {
            if (AsyncResult.isSuccess(r)) onDocument(r.value);
          }),
      }),
    );
  }, [environmentId]);
  return null;
}
