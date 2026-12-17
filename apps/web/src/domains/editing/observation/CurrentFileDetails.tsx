import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { AskAboutFile } from "./AskAboutFile";
import type { CurrentFileRequest, CurrentFileResponse } from "@exodus/contracts/observation";
import { Var, T, useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";
import { HardDrives } from "~/ui/icons";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/ui/overlays/popover";
import { Button } from "~/ui/primitives/button";
import type {
  ProjectFileEditorIo,
  FileBaselineRevision,
  CodeEditorSelection,
} from "../editingTypes";

export function CurrentFileDetails({
  target,
  environmentId,
  revision,
  diagnostics,
  selection,
  read,
}: {
  readonly target: CurrentFileRequest;
  readonly environmentId: EnvironmentId;
  readonly revision: FileBaselineRevision | null;
  readonly diagnostics: boolean;
  readonly selection: () => CodeEditorSelection | null;
  readonly read: NonNullable<ProjectFileEditorIo["currentFile"]>;
}) {
  const gt = useGT();
  const [range, setRange] = useState<CodeEditorSelection | null>(null);
  const [snapshot, setSnapshot] = useState<CurrentFileResponse | null>(null);
  const request = useRef<AbortController | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- changing file or losing Host access unmounts the editor's scoped read.
  useLayoutEffect(() => () => request.current?.abort(), []);

  function refresh(open: boolean) {
    request.current?.abort();
    setSnapshot(null);
    setRange(open ? selection() : null);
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
                <T>
                  <Var>{snapshot.byteSize.toLocaleString()}</Var> bytes
                </T>
              </p>
              <p>
                <T>
                  Modified <Var>{new Date(snapshot.modifiedAt).toLocaleString()}</Var>
                </T>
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
        {snapshot?.state === "available" &&
          (revision?.exists && revision.digest && revision.mtimeNs ? (
            <AskAboutFile
              environmentId={environmentId}
              target={target}
              revision={{
                digest: revision.digest,
                mtimeNs: revision.mtimeNs,
                byteSize: snapshot.byteSize,
              }}
              range={range}
              selection={selection}
              diagnostics={diagnostics}
            />
          ) : (
            <p className="mt-2 text-xs text-(--ex-text-muted)">
              <T>Save or reload the file to ask about this revision.</T>
            </p>
          ))}
      </PopoverPopup>
    </Popover>
  );
}
