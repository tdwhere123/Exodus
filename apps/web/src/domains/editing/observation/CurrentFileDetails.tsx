import type { CurrentFileRequest, CurrentFileResponse } from "@exodus/contracts/observation";
import { T, useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";
import { HardDrives } from "~/ui/icons";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/ui/overlays/popover";
import { Button } from "~/ui/primitives/button";
import type { ProjectFileEditorIo } from "../editingTypes";

export function CurrentFileDetails({
  target,
  read,
}: {
  readonly target: CurrentFileRequest;
  readonly read: NonNullable<ProjectFileEditorIo["currentFile"]>;
}) {
  const gt = useGT();
  const [snapshot, setSnapshot] = useState<CurrentFileResponse | null>(null);
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- changing file or losing Host access unmounts the editor's scoped read.
  useLayoutEffect(() => () => request.current?.abort(), []);

  function refresh(open: boolean) {
    request.current?.abort();
    setSnapshot(null);
    if (!open) return;
    const controller = new AbortController();
    request.current = controller;
    void read(target, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setSnapshot(value);
      },
      () => {
        if (!controller.signal.aborted) setSnapshot({ state: "unavailable" });
      },
    );
  }

  return (
    <Popover onOpenChange={refresh}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={gt("File on disk")}
            title={gt("File on disk")}
          />
        }
      >
        <HardDrives size={14} aria-hidden="true" />
      </PopoverTrigger>
      <PopoverPopup align="end" width="sm" padding="compact">
        <PopoverTitle>
          <T>File on disk</T>
        </PopoverTitle>
        <div role="status" className="my-2 text-xs text-(--ex-text-muted)">
          {!snapshot ? (
            <T>Checking the Host…</T>
          ) : snapshot.state === "available" ? (
            <>
              <p>
                <T>{snapshot.byteSize.toLocaleString()} bytes</T>
              </p>
              <p>
                <T>Modified {new Date(snapshot.modifiedAt).toLocaleString()}</T>
              </p>
            </>
          ) : snapshot.state === "not_authorized" ? (
            <T>Access denied</T>
          ) : (
            <T>File details unavailable</T>
          )}
        </div>
        <Button variant="secondary" size="compact" onClick={() => refresh(true)}>
          <T>Refresh</T>
        </Button>
      </PopoverPopup>
    </Popover>
  );
}
