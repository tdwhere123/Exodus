import { lazyRouteComponent } from "@tanstack/react-router";

import { GALLERY_ROUTE_PATH } from "./galleryGate";

export function galleryRouteOptions() {
  return {
    path: GALLERY_ROUTE_PATH,
    component: lazyRouteComponent(() => import("./GalleryPage"), "GalleryPage"),
  } as const;
}

export function specimenRouteOptions() {
  return {
    path: `${GALLERY_ROUTE_PATH}/specimen`,
    component: lazyRouteComponent(() => import("./specimen/SpecimenPage"), "SpecimenPage"),
  } as const;
}

export function labRouteOptions() {
  return {
    path: `${GALLERY_ROUTE_PATH}/lab`,
    component: lazyRouteComponent(() => import("./lab/LabPage"), "LabPage"),
  } as const;
}
