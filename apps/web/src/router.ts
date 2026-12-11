import { createRoute, createRouter, type RouterHistory } from "@tanstack/react-router";

import { isGalleryBuildEnabled } from "./gallery/galleryGate";
import { galleryRouteOptions, labRouteOptions, specimenRouteOptions } from "./gallery/galleryRoute";
import { routeTree } from "./routeTree.gen";

// Fold the guard at the import site before the bundler creates async chunks.
if (import.meta.env.EXODUS_ENABLE_GALLERY === "true" && isGalleryBuildEnabled()) {
  routeTree.addChildren([
    ...Object.values(routeTree.children ?? {}),
    createRoute({
      getParentRoute: () => routeTree,
      ...galleryRouteOptions(),
    }),
    createRoute({
      getParentRoute: () => routeTree,
      ...specimenRouteOptions(),
    }),
    createRoute({
      getParentRoute: () => routeTree,
      ...labRouteOptions(),
    }),
  ]);
}

export function getRouter(history: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    context: {},
    defaultPreload: "intent",
  });
}

export type AppRouter = ReturnType<typeof getRouter>;

declare module "@tanstack/react-router" {
  interface Register {
    router: AppRouter;
  }
}
