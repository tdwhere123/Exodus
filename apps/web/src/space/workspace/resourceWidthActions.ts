import {
  clampResourcesWidth,
  createViewRef,
  getActivePaneView,
  type ResourcesSlotLayout,
} from "../spaceLayout";
import type { SpaceStore, SpaceStoreSnapshot } from "./spaceStoreTypes";
import {
  resourcesWidthKey,
  resolvePreferredResourcesWidth,
  type ViewRegistry,
} from "../viewRegistry";

export function createResourceWidthActions(
  registry: ViewRegistry,
  read: () => SpaceStoreSnapshot,
  updateResources: (update: (resources: ResourcesSlotLayout) => ResourcesSlotLayout) => void,
  request: (width: number | undefined) => void,
): Pick<SpaceStore, "commitResourcesWidth" | "requestResourcesWidth" | "resetResourcesWidth"> {
  return {
    commitResourcesWidth: (expectedRevision, widthPx) => {
      if (expectedRevision !== read().revision || !Number.isFinite(widthPx) || widthPx <= 0)
        return false;
      const preferredWidthPx = clampResourcesWidth(widthPx, 0);
      updateResources((res) => {
        const key = resourcesWidthKey(res, registry);
        if (
          res.manualWidthsPx?.[key] === preferredWidthPx &&
          read().requestedResourcesWidthPx === undefined
        )
          return res;
        return {
          ...res,
          preferredWidthPx,
          manualWidthsPx: { ...res.manualWidthsPx, [key]: preferredWidthPx },
        };
      });
      return true;
    },
    resetResourcesWidth: (expectedRevision) => {
      if (expectedRevision !== read().revision) return false;
      const res = read().effectiveLayout.resources;
      const key = resourcesWidthKey(res, registry);
      const { manualWidthsPx, ...base } = res;
      const preferredWidthPx = resolvePreferredResourcesWidth(base, registry);
      if (manualWidthsPx?.[key] === undefined && preferredWidthPx === res.preferredWidthPx) {
        request(undefined);
        return true;
      }
      const widths = { ...manualWidthsPx };
      delete widths[key];
      updateResources(() => ({
        ...base,
        preferredWidthPx,
        ...(Object.keys(widths).length && { manualWidthsPx: widths }),
      }));
      return true;
    },
    requestResourcesWidth: (expectedRevision, resource, minWidthPx) => {
      const { resources } = read().effectiveLayout;
      if (
        expectedRevision !== read().revision ||
        resources.collapsed ||
        read().effectivePresentation !== "dock" ||
        resources.root.kind !== "pane" ||
        getActivePaneView(resources.root)?.identityKey !== createViewRef(resource).identityKey ||
        (minWidthPx !== null && (!Number.isFinite(minWidthPx) || minWidthPx <= 0))
      )
        return false;
      const next =
        minWidthPx !== null && minWidthPx > resources.preferredWidthPx
          ? Math.round(minWidthPx)
          : undefined;
      request(next);
      return true;
    },
  };
}
