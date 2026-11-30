import { createFileRoute, redirect } from "@tanstack/react-router";

import { ExodusAppWorkspace } from "~/shell/ExodusAppWorkspace";

export const Route = createFileRoute("/")({
  beforeLoad: ({ context }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
  },
  component: ExodusAppWorkspace,
});
