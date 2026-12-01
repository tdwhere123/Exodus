import { RouterProvider } from "@tanstack/react-router";
import { MotionConfig } from "motion/react";

import { QuitHoldOverlay } from "./host/overlays/QuitHoldOverlay";
import { I18nProvider } from "./i18n/I18nProvider";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry";
import type { AppRouter } from "./router";

export function AppRoot({ router }: { readonly router: AppRouter }) {
  return (
    <MotionConfig reducedMotion="user">
      <I18nProvider>
        <AppAtomRegistryProvider>
          <RouterProvider router={router} />
          <QuitHoldOverlay />
        </AppAtomRegistryProvider>
      </I18nProvider>
    </MotionConfig>
  );
}
