import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { ScopedThreadRef } from "@exodus/contracts/host";
import type { ThreadLink } from "@exodus/shared/threadLinks";
import { useGT } from "gt-react";
import { use, type ReactNode } from "react";

import { ChatCircleDots } from "~/ui/icons";

import { MarkdownHostContext } from "../pipeline/markdownHostContext";

/** `label` is the link's written text; an autolink has none. */
export function MarkdownThreadLink(props: {
  readonly environmentId: EnvironmentId;
  /** The thread the link is written in; a linked environment's thread can open in its right panel. */
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly link: ThreadLink;
  readonly label: string | null;
  readonly renderLink?:
    | ((props: {
        readonly environmentId: EnvironmentId;
        readonly threadRef?: ScopedThreadRef | undefined;
        readonly link: ThreadLink;
        readonly label: string | null;
      }) => ReactNode)
    | undefined;
}) {
  const gt = useGT();
  const host = use(MarkdownHostContext);
  const renderer = props.renderLink ?? host?.renderThreadLink;
  if (renderer) {
    return renderer({
      environmentId: props.environmentId,
      threadRef: props.threadRef,
      link: props.link,
      label: props.label,
    });
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-(--ex-radius-control) border border-(--ex-border) bg-(--ex-surface-subtle) px-1.5 py-0.5 text-xs text-(color:--ex-text)">
      <ChatCircleDots className="size-3 shrink-0 text-(color:--ex-text-muted)" aria-hidden />
      <span>{props.label ?? gt("Thread")}</span>
    </span>
  );
}
