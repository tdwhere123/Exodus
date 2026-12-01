import { parseHistoryLinkHref, type HistoryLinkTarget } from "@exodus/shared/historyLinks";
import { T } from "gt-react";

import { BookOpen } from "~/ui/icons";

const chipClass =
  "inline-flex max-w-full items-center gap-1 rounded-(--ex-radius-control) border border-(--ex-border) bg-(--ex-surface-subtle) px-1.5 py-0.5 text-xs text-(color:--ex-text)";

export function MarkdownHistoryLink({
  link,
  label,
  onOpenHistoryLink,
}: {
  readonly link: HistoryLinkTarget;
  readonly label: string;
  readonly onOpenHistoryLink?: ((target: HistoryLinkTarget) => void) | undefined;
}) {
  const content = (
    <>
      <BookOpen className="size-3 shrink-0 text-(color:--ex-text-muted)" aria-hidden />
      <span>{label && !parseHistoryLinkHref(label) ? label : <T>Referenced history</T>}</span>
    </>
  );
  return onOpenHistoryLink ? (
    <button
      type="button"
      className={`${chipClass} cursor-pointer hover:bg-(--ex-hover-fill) focus-visible:outline-(--ex-focus-ring)`}
      onClick={() => onOpenHistoryLink(link)}
    >
      {content}
    </button>
  ) : (
    <span className={chipClass}>{content}</span>
  );
}
