import type { ComponentProps, MouseEvent, ReactNode } from "react";

import type { DiffCodeViewProps } from "./diff/DiffCodeView";
import type { DiffFileTree } from "./diff/navigation/DiffFileTree";

export type DiffPanelContent =
  | { kind: "loading"; message: string }
  | { kind: "empty"; message: string }
  | { kind: "error"; message: string }
  | { kind: "raw"; text: string; reason: string; wordWrap: boolean }
  | { kind: "recorded"; files: ReadonlyArray<{ label: string; text: string }>; wordWrap: boolean }
  | {
      kind: "diff";
      codeView: DiffCodeViewProps;
      fileTree?: ComponentProps<typeof DiffFileTree>;
      onOpenFile?: (path: string) => void;
      onToggleFile?: (key: string) => void;
      onFileContextMenu?: (path: string, event: MouseEvent<HTMLDivElement>) => void;
      renderCodeView?: (props: DiffCodeViewProps) => ReactNode;
      renderFileTree?: (children: ReactNode) => ReactNode;
    };

export interface DiffPanelProps {
  scope: ReactNode;
  displayControls?: ReactNode;
  content: DiffPanelContent;
  notices?: ReadonlyArray<string>;
  renderShell?: (header: ReactNode, body: ReactNode) => ReactNode;
}
