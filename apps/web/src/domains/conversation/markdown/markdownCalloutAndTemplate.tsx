import {
  type CodexArtifactTemplate,
  type CodexArtifactTemplateKind,
} from "@exodus/shared/codexArtifactTemplates";
import { codexArtifactTemplatePresentationLabel } from "@exodus/shared/codexArtifactTemplatesCopy";
import { msg, T, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { textDirection } from "~/domains/conversation/markdown/syntax/textDirection";
import { cn } from "~/ui/cn";
import {
  ChatCircle,
  ChatCircleDots,
  Envelope,
  FileText,
  FileXls,
  Globe,
  Image as ImageGlyph,
  Info,
  Lightbulb,
  Presentation,
  Star,
  Warning,
  WarningOctagon,
  type Icon as ExodusIconComponent,
} from "~/ui/icons";
import { Button } from "~/ui/primitives/button";

const ARTIFACT_TEMPLATE_ICON_BY_KIND = {
  document: FileText,
  presentation: Presentation,
  spreadsheet: FileXls,
  site: Globe,
  "google-docs": FileText,
  "google-slides": Presentation,
  "google-sheets": FileXls,
  image: ImageGlyph,
  email: Envelope,
  slack: ChatCircle,
} satisfies Record<CodexArtifactTemplateKind, ExodusIconComponent>;

export function CodexArtifactTemplateCard(props: {
  readonly template: CodexArtifactTemplate;
  readonly onUse?: ((template: CodexArtifactTemplate) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const Icon = ARTIFACT_TEMPLATE_ICON_BY_KIND[props.template.artifactKind];
  const presentationLabel = codexArtifactTemplatePresentationLabel(
    props.template.artifactKind,
    messages,
  );

  return (
    <div
      role="group"
      aria-label={gt("{name} template", { name: props.template.displayName })}
      dir={textDirection(props.template.displayName)}
      data-chat-markdown-artifact-template
      className="my-[0.65rem] flex w-full min-w-0 items-center gap-3 rounded-(--ex-radius-card) border border-(--ex-border) bg-(--ex-surface) px-3 py-2.5 text-(color:--ex-text) shadow-(--ex-shadow-subtle)"
      data-artifact-kind={props.template.artifactKind}
      data-markdown-copy={`${props.template.displayName} (${presentationLabel})\n\n`}
      data-skill-name={props.template.skillName}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-(--ex-radius-row) border border-(--ex-border) bg-(--ex-canvas) text-(color:--ex-text-muted) shadow-(--ex-shadow-subtle)">
          <Icon aria-hidden className="size-5" />
        </span>
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-(color:--ex-text)">
            {props.template.displayName}
          </div>
          <div className="text-xs text-(color:--ex-text-muted)">{presentationLabel}</div>
        </div>
      </div>
      {props.onUse ? (
        <Button
          data-thread-find-ignore
          type="button"
          size="sm"
          variant="outline"
          className="shrink-0"
          onClick={() => props.onUse?.(props.template)}
        >
          <T>Use template</T>
        </Button>
      ) : null}
    </div>
  );
}

const GITHUB_ALERT_PRESENTATIONS: Record<
  string,
  {
    label: string;
    Icon: ExodusIconComponent;
    borderClassName: string;
    titleClassName: string;
  }
> = {
  insight: {
    label: msg("Insight"),
    Icon: Star,
    borderClassName: "border-(--ex-accent)/70",
    titleClassName: "text-(color:--ex-accent)",
  },
  note: {
    label: msg("Note"),
    Icon: Info,
    borderClassName: "border-(--ex-accent)/70",
    titleClassName: "text-(color:--ex-accent)",
  },
  tip: {
    label: msg("Tip"),
    Icon: Lightbulb,
    borderClassName: "border-(--ex-diff-add)/70",
    titleClassName: "text-(color:--ex-diff-add)",
  },
  important: {
    label: msg("Important"),
    Icon: ChatCircleDots,
    borderClassName: "border-(--ex-accent)/70",
    titleClassName: "text-(color:--ex-accent)",
  },
  warning: {
    label: msg("Warning"),
    Icon: Warning,
    borderClassName: "border-(--ex-warning)/70",
    titleClassName: "text-(color:--ex-warning)",
  },
  caution: {
    label: msg("Caution"),
    Icon: WarningOctagon,
    borderClassName: "border-(--ex-error)/70",
    titleClassName: "text-(color:--ex-error)",
  },
};

export function isMarkdownAlertKind(kind: string): boolean {
  return GITHUB_ALERT_PRESENTATIONS[kind] !== undefined;
}

export function MarkdownAlertCallout({
  alertKind,
  dir,
  children,
}: {
  readonly alertKind: string;
  readonly dir?: string | undefined;
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const alert = GITHUB_ALERT_PRESENTATIONS[alertKind];
  if (!alert) return null;
  return (
    <div
      role="note"
      data-markdown-alert={alertKind}
      dir={dir}
      className={cn("my-1 border-s-2 ps-3", alert.borderClassName)}
    >
      <p
        data-thread-find-ignore="true"
        data-markdown-alert-label=""
        className={cn("flex items-center gap-1.5 font-medium", alert.titleClassName)}
      >
        <alert.Icon aria-hidden className="size-3.5 shrink-0" />
        {m(alert.label)}
      </p>
      {children}
    </div>
  );
}
