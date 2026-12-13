import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import { Files, type Icon } from "~/ui/icons";
import type { ViewRef } from "../spaceLayout";
import { describeResourceKind, describeResourceTitle, type ViewRegistry } from "../viewRegistry";
type ConversationTitles = {
  readonly projectTitles?: ReadonlyMap<string, string>;
  readonly views: readonly { readonly ref: ViewRef; readonly label: string }[];
};

export const FILE_GROUP_TAB_ID = "group:files";

export interface ResourceTabItem {
  readonly id: string;
  readonly kind: "single" | "file-group";
  readonly title: string;
  readonly icon: Icon;
  readonly closable: boolean;
  readonly viewRefs: readonly ViewRef[];
  readonly activeViewKey: string;
}

export function resolveViewTitle(
  viewRef: ViewRef,
  registry: Pick<ViewRegistry, "get">,
  translate: MessageResolver,
  docking?: ConversationTitles,
): string {
  if (viewRef.resource.kind === "conversation") {
    const entry = docking?.views.find(({ ref }) => ref.identityKey === viewRef.identityKey);
    if (entry) return entry.label;
  }
  const manifest = registry.get(viewRef.resource.kind);
  const title = manifest
    ? manifest.title(viewRef.resource as never, translate)
    : describeResourceTitle(viewRef.resource, translate);
  const resource = viewRef.resource;
  if (
    docking?.projectTitles &&
    docking.projectTitles.size > 1 &&
    (resource.kind === "file" ||
      resource.kind === "git" ||
      resource.kind === "diff" ||
      resource.kind === "pr" ||
      resource.kind === "issue")
  ) {
    const project = docking.projectTitles.get(resource.projectId);
    if (project) return `${title} · ${project}`;
  }
  return title;
}

export function resolveViewIcon(viewRef: ViewRef, registry: Pick<ViewRegistry, "get">): Icon {
  return (
    registry.get(viewRef.resource.kind)?.icon ?? describeResourceKind(viewRef.resource.kind).icon
  );
}

/**
 * Folds two or more open `file` views in a resources pane into a single L1
 * `"Files · N"` grouped tab so individual open files render in the L3 file strip.
 */
export function groupResourceTabs(
  views: readonly ViewRef[],
  activeKey: string | null,
  registry: Pick<ViewRegistry, "get">,
  translate: MessageResolver = m,
  foldFiles = true,
  docking?: ConversationTitles,
): readonly ResourceTabItem[] {
  const fileViews = foldFiles ? views.filter((view) => view.resource.kind === "file") : [];
  const shouldFoldFiles = fileViews.length >= 2;
  const activeFileKey =
    (activeKey && fileViews.some((view) => view.identityKey === activeKey)
      ? activeKey
      : fileViews[0]?.identityKey) ?? "";

  const items: ResourceTabItem[] = [];
  let emittedFileGroup = false;

  for (const view of views) {
    if (shouldFoldFiles && view.resource.kind === "file") {
      if (emittedFileGroup) continue;
      emittedFileGroup = true;
      items.push({
        id: FILE_GROUP_TAB_ID,
        kind: "file-group",
        title: translate(msg("Files · {count}", { count: fileViews.length })),
        icon: Files,
        closable: true,
        viewRefs: fileViews,
        activeViewKey: activeFileKey,
      });
      continue;
    }

    items.push({
      id: view.identityKey,
      kind: "single",
      title: resolveViewTitle(view, registry, translate, docking),
      icon: resolveViewIcon(view, registry),
      closable: true,
      viewRefs: [view],
      activeViewKey: view.identityKey,
    });
  }

  return items;
}

export function resolveActiveGroupedTabId(
  items: readonly ResourceTabItem[],
  activeKey: string | null,
): string {
  if (activeKey) {
    const match = items.find((item) =>
      item.viewRefs.some((view) => view.identityKey === activeKey),
    );
    if (match) return match.id;
  }
  return items[0]?.id ?? "";
}
