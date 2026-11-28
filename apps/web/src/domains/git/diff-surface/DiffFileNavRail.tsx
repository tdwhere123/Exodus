import type { Ref } from "react";
import { T, useGT } from "gt-react";

import { SidebarSimple } from "~/ui/icons";
import { Select, SelectItem, SelectPopup, SelectTrigger } from "~/ui/primitives/select";
import { DiffFileList } from "./DiffFileList";
import type { DiffSurfaceFile } from "./diffSurfaceTypes";

export interface DiffFileNavRailProps {
  readonly toggleRef?: Ref<HTMLButtonElement>;
  readonly files: ReadonlyArray<DiffSurfaceFile>;
  readonly selectedFileId: string | null;
  readonly onSelectFile: (fileId: string) => void;
  readonly onCollapseRail?: (() => void) | undefined;
}

export function DiffFileSwitcher({
  files,
  selectedFileId,
  onSelectFile,
}: Pick<DiffFileNavRailProps, "files" | "selectedFileId" | "onSelectFile">) {
  const gt = useGT();
  return (
    <Select value={selectedFileId} onValueChange={(id) => id !== null && onSelectFile(id)}>
      <SelectTrigger
        data-slot="diff-file-switcher"
        variant="ghost"
        size="compact"
        aria-label={gt("Changed files")}
      >
        <SidebarSimple size={13} aria-hidden="true" />
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {files.map((file) => (
          <SelectItem key={file.id} value={file.id}>
            {file.path}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function DiffFileNavRail({
  files,
  selectedFileId,
  onSelectFile,
  onCollapseRail,
  toggleRef,
}: DiffFileNavRailProps) {
  const gt = useGT();
  return (
    <aside data-slot="diff-nav-rail" aria-label={gt("Changed files")}>
      <div data-slot="diff-nav-rail-header">
        <span data-slot="diff-nav-rail-title">
          <T>Files</T>
          <span data-slot="diff-nav-rail-count">{files.length}</span>
        </span>
        {onCollapseRail ? (
          <button
            ref={toggleRef}
            type="button"
            data-slot="diff-rail-toggle"
            aria-label={gt("Hide file tree")}
            onClick={onCollapseRail}
          >
            <SidebarSimple size={13} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <DiffFileList
        files={files}
        tree
        selectedId={selectedFileId}
        onSelect={onSelectFile}
        onEscape={onCollapseRail}
      />
    </aside>
  );
}
