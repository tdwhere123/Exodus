import { createFileRoute, redirect } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { connectCliAuthRoutesEnabled } from "../cloud/connectCliAuth";

const ConnectCliAuthorizeSurface = lazy(() =>
  import("./-auth/ConnectCliAuthSurface").then((module) => ({
    default: module.ConnectCliAuthorizeSurface,
  })),
);

function ConnectCliAuthorizeRoute() {
  return (
    <Suspense fallback={null}>
      <ConnectCliAuthorizeSurface />
    </Suspense>
  );
}

export const Route = createFileRoute("/connect")({
  beforeLoad: () => {
    if (!connectCliAuthRoutesEnabled()) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: ConnectCliAuthorizeRoute,
});
