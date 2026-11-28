import { PierreEntryIcon } from "~/ui/file-tree/PierreEntryIcon";

export function WorkspaceEntryIcon({
  path,
  metadata,
  theme,
}: {
  readonly path: string;
  readonly metadata?:
    | { readonly kind: string; readonly mimeType?: string | undefined }
    | null
    | undefined;
  readonly theme: "light" | "dark";
}) {
  return (
    <PierreEntryIcon
      pathValue={path}
      kind={metadata?.kind === "directory" ? "directory" : "file"}
      mimeType={metadata?.mimeType}
      theme={theme}
    />
  );
}
