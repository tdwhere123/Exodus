export const BRAND_ASSET_PATHS = {
  developmentIconComposerProject: "assets/dev/app-icon.icon",
  developmentIconSvg: "assets/dev/exodus-dev-icon.svg",
  developmentIosIconPng: "assets/dev/exodus-dev-ios-1024.png",
  developmentDesktopIconPng: "assets/dev/exodus-dev-macos-1024.png",
  developmentUniversalIconPng: "assets/dev/exodus-dev-universal-1024.png",
  developmentWindowsIconIco: "assets/dev/exodus-dev-windows.ico",
  developmentWebFaviconSvg: "assets/dev/exodus-dev-web-favicon.svg",
  developmentWebFaviconIco: "assets/dev/exodus-dev-web-favicon.ico",
  developmentWebFavicon16Png: "assets/dev/exodus-dev-web-favicon-16x16.png",
  developmentWebFavicon32Png: "assets/dev/exodus-dev-web-favicon-32x32.png",
  developmentWebAppleTouchIconPng: "assets/dev/exodus-dev-web-apple-touch-180.png",
  developmentWebIcon192Png: "assets/dev/exodus-dev-web-icon-192x192.png",
  developmentWebIcon512Png: "assets/dev/exodus-dev-web-icon-512x512.png",

  productionIconComposerProject: "assets/prod/app-icon.icon",
  productionIconSvg: "assets/prod/exodus-prod-icon.svg",
  productionIosIconPng: "assets/prod/exodus-prod-ios-1024.png",
  productionMacIconPng: "assets/prod/exodus-prod-macos-1024.png",
  productionLinuxIconPng: "assets/prod/exodus-prod-universal-1024.png",
  productionWindowsIconIco: "assets/prod/exodus-prod-windows.ico",
  productionWebFaviconSvg: "assets/prod/exodus-prod-web-favicon.svg",
  productionWebFaviconIco: "assets/prod/exodus-prod-web-favicon.ico",
  productionWebFavicon16Png: "assets/prod/exodus-prod-web-favicon-16x16.png",
  productionWebFavicon32Png: "assets/prod/exodus-prod-web-favicon-32x32.png",
  productionWebAppleTouchIconPng: "assets/prod/exodus-prod-web-apple-touch-180.png",
  productionWebIcon192Png: "assets/prod/exodus-prod-web-icon-192x192.png",
  productionWebIcon512Png: "assets/prod/exodus-prod-web-icon-512x512.png",
} as const;

export type WebAssetBrand = "development" | "production";

export const WEB_ASSET_CHANNELS = ["latest", "nightly"] as const;

export type WebAssetChannel = (typeof WEB_ASSET_CHANNELS)[number];

export function resolveWebAssetBrandForChannel(_channel: WebAssetChannel): WebAssetBrand {
  return "production";
}

export interface IconOverride {
  readonly sourceRelativePath: string;
  readonly targetRelativePath: string;
}

const WEB_ICON_TARGET_FILENAMES = {
  faviconSvg: "favicon.svg",
  faviconIco: "favicon.ico",
  favicon16Png: "favicon-16x16.png",
  favicon32Png: "favicon-32x32.png",
  appleTouchIconPng: "apple-touch-icon.png",
  icon192Png: "icon-192x192.png",
  icon512Png: "icon-512x512.png",
} as const;

const WEB_ICON_SOURCE_PATHS_BY_BRAND = {
  development: {
    faviconSvg: BRAND_ASSET_PATHS.developmentWebFaviconSvg,
    faviconIco: BRAND_ASSET_PATHS.developmentWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.developmentWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.developmentWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.developmentWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.developmentWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.developmentWebIcon512Png,
  },
  production: {
    faviconSvg: BRAND_ASSET_PATHS.productionWebFaviconSvg,
    faviconIco: BRAND_ASSET_PATHS.productionWebFaviconIco,
    favicon16Png: BRAND_ASSET_PATHS.productionWebFavicon16Png,
    favicon32Png: BRAND_ASSET_PATHS.productionWebFavicon32Png,
    appleTouchIconPng: BRAND_ASSET_PATHS.productionWebAppleTouchIconPng,
    icon192Png: BRAND_ASSET_PATHS.productionWebIcon192Png,
    icon512Png: BRAND_ASSET_PATHS.productionWebIcon512Png,
  },
} as const satisfies Record<WebAssetBrand, Record<keyof typeof WEB_ICON_TARGET_FILENAMES, string>>;

export function resolveWebIconOverrides(
  brand: WebAssetBrand,
  targetDirectory: string,
): ReadonlyArray<IconOverride> {
  const sourcePaths = WEB_ICON_SOURCE_PATHS_BY_BRAND[brand];
  return [
    {
      sourceRelativePath: sourcePaths.faviconSvg,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.faviconSvg}`,
    },
    {
      sourceRelativePath: sourcePaths.faviconIco,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.faviconIco}`,
    },
    {
      sourceRelativePath: sourcePaths.favicon16Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.favicon16Png}`,
    },
    {
      sourceRelativePath: sourcePaths.favicon32Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.favicon32Png}`,
    },
    {
      sourceRelativePath: sourcePaths.appleTouchIconPng,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.appleTouchIconPng}`,
    },
    {
      sourceRelativePath: sourcePaths.icon192Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.icon192Png}`,
    },
    {
      sourceRelativePath: sourcePaths.icon512Png,
      targetRelativePath: `${targetDirectory}/${WEB_ICON_TARGET_FILENAMES.icon512Png}`,
    },
  ];
}

export const DEVELOPMENT_ICON_OVERRIDES = resolveWebIconOverrides("development", "dist/client");

export const DEVELOPMENT_PUBLIC_ICON_OVERRIDES = resolveWebIconOverrides(
  "development",
  "apps/web/public",
);
