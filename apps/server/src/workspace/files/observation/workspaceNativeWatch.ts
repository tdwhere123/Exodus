// @effect-diagnostics nodeBuiltinImport:off -- native watcher sessions own their handle lifecycle.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { pathWithinRoot } from "./workspaceFileSource.ts";

export interface NativeWatchEvent {
  readonly path: string;
  readonly kind: "modified" | "rescan";
}

export interface WatchMount {
  readonly close: () => void;
  readonly isOpen: () => boolean;
}

const toPosix = (relative: string) => relative.split(NodePath.sep).join("/");

export const mountFsWatch = (
  root: string,
  recursive: boolean,
  onEvents: (events: ReadonlyArray<NativeWatchEvent>) => void,
  onLoss: () => void,
): WatchMount | undefined => {
  try {
    if (!NodeFS.statSync(root).isDirectory()) return undefined;
    let open = true;
    const watcher = NodeFS.watch(root, { recursive }, (_event, filename) => {
      if (!open) return;
      if (filename === null) return onEvents([{ kind: "rescan", path: root }]);
      const relative = toPosix(filename.toString());
      if (!pathWithinRoot(relative)) return;
      onEvents([{ kind: "modified", path: NodePath.join(root, relative) }]);
    });
    const fail = () => {
      if (!open) return;
      open = false;
      onLoss();
    };
    watcher.on("error", fail);
    watcher.on("close", fail);
    return {
      close: () => {
        open = false;
        watcher.close();
      },
      isOpen: () => open,
    };
  } catch {
    return undefined;
  }
};
