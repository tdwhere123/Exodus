import { createFileRoute, notFound } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const isGalleryEnabled = import.meta.env.DEV || import.meta.env.MODE === "test";

const LazyGalleryPage = isGalleryEnabled
  ? lazy(() =>
      import("../../gallery/GalleryPage").then((module) => ({
        default: module.GalleryPage,
      })),
    )
  : null;

export const Route = createFileRoute("/_gallery")({
  beforeLoad: () => {
    if (!(import.meta.env.DEV || import.meta.env.MODE === "test")) {
      throw notFound();
    }
  },
  component: GalleryRouteView,
});

function GalleryRouteView() {
  if (!LazyGalleryPage) {
    return null;
  }
  return (
    <Suspense fallback={null}>
      <LazyGalleryPage />
    </Suspense>
  );
}
