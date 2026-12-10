import { useAtomMount } from "@effect/atom-react";

import { runningThreadKeepAliveAtom } from "~/environments/threads";

export function RunningThreadKeepAlive() {
  useAtomMount(runningThreadKeepAliveAtom);
  return null;
}
