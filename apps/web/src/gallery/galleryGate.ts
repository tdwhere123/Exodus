export const GALLERY_ROUTE_PATH = "/_gallery";

export function isGalleryBuildEnabled(): boolean {
  return import.meta.env.EXODUS_ENABLE_GALLERY === "true" && !import.meta.env.PROD;
}

export function isGalleryPathname(pathname: string): boolean {
  return (
    isGalleryBuildEnabled() &&
    (pathname === GALLERY_ROUTE_PATH || pathname.startsWith(`${GALLERY_ROUTE_PATH}/`))
  );
}
