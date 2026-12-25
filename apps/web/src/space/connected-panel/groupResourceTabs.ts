import { m, type MessageResolver } from "~/i18n/messages";
import type { Icon } from "~/ui/icons";
import type { ViewRef } from "../spaceLayout";
import {
  describeResourceKind,
  describeResourceTitle,
  FILE_GROUP_TAB_ID,
  resolveViewMetadata,
  type ViewRegistry,
  type ViewTabGroupingPolicy,
} from "../viewRegistry";

type ConversationTitles = {
  readonly projectTitles?: ReadonlyMap<string, string>;
  readonly views: readonly { readonly ref: ViewRef; readonly label: string }[];
};

export { FILE_GROUP_TAB_ID };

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
  const title = describeResourceTitle(viewRef.resource, translate, registry);
  const resource = viewRef.resource;
  if (
    docking?.projectTitles &&
    docking.projectTitles.size > 1 &&
    resolveViewMetadata(resource.kind, registry).requiresProject &&
    "projectId" in resource
  ) {
    const project = docking.projectTitles.get(resource.projectId);
    if (project) return `${title} · ${project}`;
  }
  return title;
}

export function resolveViewIcon(viewRef: ViewRef, registry: Pick<ViewRegistry, "get">): Icon {
  return describeResourceKind(viewRef.resource.kind, registry).icon;
}

/**
 * Folds views whose manifest declares a `tabGroupingPolicy` (`kind: "fold"`) into a single
 * L1 grouped tab once the pane holds at least `minCount` instances.
 */
export function groupResourceTabs(
  views: readonly ViewRef[],
  activeKey: string | null,
  registry: Pick<ViewRegistry, "get">,
  translate: MessageResolver = m,
  foldFiles = true,
  docking?: ConversationTitles,
): readonly ResourceTabItem[] {
  const groupsById = new Map<
    string,
    { readonly policy: ViewTabGroupingPolicy; readonly views: ViewRef[] }
  >();
  if (foldFiles) {
    for (const view of views) {
      const policy = resolveViewMetadata(view.resource.kind, registry).tabGroupingPolicy;
      if (policy?.kind !== "fold") continue;
      const bucket = groupsById.get(policy.groupId);
      if (bucket) bucket.views.push(view);
      else groupsById.set(policy.groupId, { policy, views: [view] });
    }
  }

  const emittedGroupIds = new Set<string>();
  const items: ResourceTabItem[] = [];

  for (const view of views) {
    const policy = foldFiles
      ? resolveViewMetadata(view.resource.kind, registry).tabGroupingPolicy
      : undefined;
    const bucket = policy?.kind === "fold" ? groupsById.get(policy.groupId) : undefined;
    if (bucket && bucket.views.length >= bucket.policy.minCount) {
      if (emittedGroupIds.has(bucket.policy.groupId)) continue;
      emittedGroupIds.add(bucket.policy.groupId);
      const activeGroupKey =
        (activeKey && bucket.views.some((entry) => entry.identityKey === activeKey)
          ? activeKey
          : bucket.views[0]?.identityKey) ?? "";
      items.push({
        id: bucket.policy.groupId,
        kind: "file-group",
        title: bucket.policy.title(bucket.views.length, translate),
        icon: bucket.policy.icon,
        closable: true,
        viewRefs: bucket.views,
        activeViewKey: activeGroupKey,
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
