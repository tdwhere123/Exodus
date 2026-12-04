import { createFileRoute, redirect } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { isHostedStaticApp } from "../host/hostedPairing";

const ApproveAgentSurface = lazy(() =>
  import("./-auth/ApproveAgentSurface").then((module) => ({
    default: module.ApproveAgentSurface,
  })),
);

function ApproveAgentRoute() {
  return (
    <Suspense fallback={null}>
      <ApproveAgentSurface />
    </Suspense>
  );
}

export const Route = createFileRoute("/approve-agent")({
  beforeLoad: () => {
    if (!isHostedStaticApp() || !hasCloudPublicConfig()) {
      throw redirect({ to: "/", replace: true });
    }
  },
  component: ApproveAgentRoute,
});
