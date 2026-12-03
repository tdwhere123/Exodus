interface HandoffItem {
  readonly id: string;
  readonly kind: "summary" | "recent" | "citation" | "omitted";
  readonly label: string;
  readonly preview?: string;
  readonly onJumpToSource?: () => void;
}

interface HandoffDetails {
  readonly handoffItems?: readonly HandoffItem[];
  readonly summary?: string;
}

export type TimelineHandoff =
  | (HandoffDetails &
      (
        | {
            readonly kind: "model-switch";
            readonly modelLabel: string;
            readonly fromModelLabel?: string | undefined;
          }
        | {
            readonly kind: "segment-switch";
            readonly projectName?: string;
            readonly reasonLabel?: string;
          }
        | {
            readonly kind: "compaction";
            readonly coveredRange?: string;
            readonly compacting?: boolean | undefined;
          }
      ))
  | {
      readonly kind: "chapter";
      readonly title: string;
      readonly timeLabel?: string;
    };
