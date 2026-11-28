import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { formatAttachmentSize } from "@exodus/client-runtime/content";
import { useMessages } from "gt-react";

import { useFileMetadata } from "../../hooks/useFileMetadata";
import { WorkspaceEntryIcon as EntryIcon } from "~/domains/files/preview-core/WorkspaceEntryIcon";

export function WorkspaceEntryIcon(props: {
  path: string;
  environmentId?: EnvironmentId | null | undefined;
  cwd?: string | undefined;
  theme: "light" | "dark";
}) {
  const metadata = useFileMetadata(props.environmentId, props.path, props.cwd);
  return <EntryIcon path={props.path} metadata={metadata} theme={props.theme} />;
}

export function WorkspaceEntryTooltip(props: {
  path: string;
  label?: string;
  environmentId?: EnvironmentId | null | undefined;
  cwd?: string | undefined;
}) {
  const metadata = useFileMetadata(props.environmentId, props.path, props.cwd);
  const messages = useMessages();
  return (
    <>
      {props.label ?? props.path}
      {metadata?.byteLength === undefined
        ? null
        : ` · ${formatAttachmentSize(metadata.byteLength, messages)}`}
    </>
  );
}
