import type { CodeViewDiffItem, FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import type { CodeViewHandle, CodeViewProps } from "@pierre/diffs/react";
import type { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { ReactNode, Ref } from "react";
import { StyledDiffCodeView, type StyledDiffCodeViewOptions } from "./StyledDiffCodeView";

export interface DiffCommentAnnotationEntry {
  id: string;
  kind: "draft" | "comment";
  range: SelectedLineRange;
  rangeLabel: string;
  text: string;
}

export interface DiffCommentAnnotationGroup {
  entries: DiffCommentAnnotationEntry[];
}

export type DiffCodeViewHandle = CodeViewHandle<DiffCommentAnnotationGroup, undefined>;
export interface DiffCodeViewProps {
  environmentId?: EnvironmentId | undefined;
  projectId?: ProjectId | null | undefined;
  codeViewKey: string;
  files: ReadonlyArray<{
    fileDiff: FileDiffMetadata;
    filePath: string;
    fileKey: string;
    fileVersion: number;
    collapsed: boolean;
  }>;
  pendingFiles: ReadonlyArray<FileDiffMetadata>;
  sectionId: string;
  sectionTitle: string;
  options: StyledDiffCodeViewOptions<DiffCommentAnnotationGroup>;
  viewerRef?: Ref<DiffCodeViewHandle>;
  onScroll?: CodeViewProps<DiffCommentAnnotationGroup, undefined>["onScroll"];
  className?: string;
  renderCodeViewFooter?: () => ReactNode;
  unsafeCSSExtra?: string;
  renderHeaderMetadata?: (fileDiff: FileDiffMetadata) => ReactNode;
  renderHeaderFilenameSuffix: (fileDiff: FileDiffMetadata) => ReactNode;
  renderHeaderPrefix: (
    fileDiff: FileDiffMetadata,
    fileKey: string,
    collapsed: boolean,
  ) => ReactNode;
  onFileCollapsedChange: (fileKey: string, collapsed: boolean) => void;
}

export function DiffCodeView(props: DiffCodeViewProps) {
  const items: CodeViewDiffItem<DiffCommentAnnotationGroup>[] = props.files.map((file) => ({
    id: file.fileKey,
    type: "diff",
    fileDiff: file.fileDiff,
    version: file.fileVersion,
    collapsed: file.collapsed,
  }));
  return (
    <StyledDiffCodeView<DiffCommentAnnotationGroup>
      items={items}
      options={{
        ...props.options,
        onItemCollapsedChange: (_item, nextItem) =>
          props.onFileCollapsedChange(nextItem.id, nextItem.collapsed === true),
      }}
      {...(props.viewerRef === undefined ? {} : { viewerRef: props.viewerRef })}
      {...(props.className === undefined ? {} : { className: props.className })}
      {...(props.onScroll === undefined ? {} : { onScroll: props.onScroll })}
      {...(props.renderCodeViewFooter === undefined
        ? {}
        : { renderCodeViewFooter: props.renderCodeViewFooter })}
      renderHeaderMetadata={(item) =>
        item.type === "diff" ? props.renderHeaderMetadata?.(item.fileDiff) : null
      }
      renderHeaderFilenameSuffix={(item) =>
        item.type === "diff" ? props.renderHeaderFilenameSuffix(item.fileDiff) : null
      }
      renderHeaderPrefix={(item) =>
        item.type === "diff"
          ? props.renderHeaderPrefix(item.fileDiff, item.id, item.collapsed === true)
          : null
      }
    />
  );
}
