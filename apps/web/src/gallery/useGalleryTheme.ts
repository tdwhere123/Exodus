import { useLayoutEffect } from "react";
import { resolveExodusThemeAttributes, type ExodusThemeId } from "~/ui/theme";

/** Base UI portals are children of body. Leave the host's html attributes and preferences alone. */
export function useGalleryTheme(theme: ExodusThemeId) {
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- restore inherited portal tokens when leaving a gallery route
  useLayoutEffect(() => {
    const body = document.body;
    const attributes = Object.entries(resolveExodusThemeAttributes(theme));
    const prior = attributes.map(([key]) => [key, body.getAttribute(key)] as const);
    for (const [key, value] of attributes) body.setAttribute(key, value);
    return () => {
      for (const [key, value] of prior) {
        if (value === null) body.removeAttribute(key);
        else body.setAttribute(key, value);
      }
    };
  }, [theme]);
}
