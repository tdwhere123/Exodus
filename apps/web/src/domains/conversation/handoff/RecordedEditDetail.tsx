import type { ExecutionTurnItem } from "@exodus/contracts/execution";
import { T } from "gt-react";

type FileChangeItem = Extract<ExecutionTurnItem, { type: "file_change" }>;

export function RecordedEditDetail({ item }: { readonly item: FileChangeItem }) {
  if (item.diffStr?.trim()) return <pre>{item.diffStr}</pre>;
  if (item.oldStr !== undefined && item.newStr !== undefined) {
    return (
      <>
        <p>
          <T>Before</T>
        </p>
        <pre>{item.oldStr}</pre>
        <p>
          <T>After</T>
        </p>
        <pre>{item.newStr}</pre>
      </>
    );
  }
  return (
    <p>
      <T>No saved diff</T>
    </p>
  );
}
