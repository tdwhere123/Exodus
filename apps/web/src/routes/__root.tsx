import {
  Outlet,
  Link,
  createRootRoute,
  type ErrorComponentProps,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { msg, T, useGT, Var } from "gt-react";
import { lazy, Suspense, useState } from "react";

import { APP_DISPLAY_NAME, APP_VERSION } from "../host/branding";
import { isExodusDebugBarEnabled } from "../observability/debug/debugGate";
import { ConfirmDialogHost } from "../host/overlays/ConfirmDialogHost";
import { SshPasswordPromptDialog } from "../host/overlays/SshPasswordPromptDialog";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { ConnectDeviceApprovalCoordinator } from "./-coordinators/ConnectDeviceApprovalCoordinator";
import { DesktopAppActivationCoordinator } from "./-coordinators/DesktopAppActivationCoordinator";
import { DesktopWebLinkCoordinator } from "./-coordinators/DesktopWebLinkCoordinator";
import { ProjectCloneToastCoordinator } from "./-coordinators/ProjectCloneToastCoordinator";
import { RelayClientInstallDialog } from "./-coordinators/RelayClientInstallDialog";
import { RunningThreadKeepAlive } from "./-coordinators/RunningThreadKeepAlive";
import { SnapShotCoordinator } from "./-coordinators/SnapShotCoordinator";
import { useCopyToClipboard } from "~/ui/hooks/useCopyToClipboard";
import { Check, Copy } from "~/ui/icons";
import { StandalonePage, StandalonePageHeader } from "~/ui/layout/standalone-page";
import { AnchoredToastProvider, ToastProvider } from "~/ui/layout/toast";
import { Button } from "~/ui/primitives/button";
import { isElectron } from "../env";
import { configureClientTracing } from "../observability/clientTracing";
import { resolveInitialServerAuthGateState } from "../environments/primary";
import { hasHostedPairingRequest, isHostedStaticApp } from "../host/hostedPairing";
import { isLocalEnvironmentDisabled } from "../host/localEnvironment";
import { isChunkLoadError } from "~/host/boot/chunkReloadGuard";
import { isGalleryPathname } from "../gallery/galleryGate";
import { EnvironmentMarkdownProvider } from "~/shell/markdown/EnvironmentMarkdownProvider";

const ConnectOnboardingDialog = lazy(() =>
  import("./-connect/ConnectOnboardingDialog").then((module) => ({
    default: module.ConnectOnboardingDialog,
  })),
);

export const Route = createRootRoute({
  beforeLoad: async ({ location }) => {
    if (import.meta.env.EXODUS_ENABLE_GALLERY === "true" && isGalleryPathname(location.pathname)) {
      return {
        authGateState: {
          status: "hosted-static",
        } as const,
      };
    }

    if (location.pathname === "/pair" && hasHostedPairingRequest(new URL(window.location.href))) {
      return {
        authGateState: {
          status: "hosted-pairing",
        } as const,
      };
    }

    if (isLocalEnvironmentDisabled() || isHostedStaticApp(new URL(window.location.href))) {
      return {
        authGateState: {
          status: "hosted-static",
        } as const,
      };
    }

    const authGateState = await resolveInitialServerAuthGateState();
    if (authGateState.status === "authenticated") {
      // Idempotent, so every navigation can ask for it.
      void configureClientTracing();
    }
    return {
      authGateState,
    };
  },
  component: RootRouteView,
  errorComponent: RootRouteErrorView,
  notFoundComponent: RootRouteNotFoundView,
  head: () => ({
    meta: [{ name: "title", content: APP_DISPLAY_NAME }],
  }),
});

const ExodusDebugBarHost = lazy(() =>
  import("../observability/debug/ExodusDebugBarHost").then((module) => ({
    default: module.ExodusDebugBarHost,
  })),
);

function RootRouteNotFoundView() {
  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-medium text-foreground">
          <T>Page not found</T>
        </h1>
        <p className="text-sm text-muted-foreground">
          <T>
            This link doesn't point to a page in <Var>{APP_DISPLAY_NAME}</Var>. Go home to return to
            your workspace.
          </T>
        </p>
        <Button render={<Link to="/" replace />}>
          <T>Go home</T>
        </Button>
      </div>
    </main>
  );
}

function RootRouteView() {
  // Above every branch: app services raise toasts for the whole page, so the surface they write to
  // must not unmount when the root switches branches (for example /pair to the app shell).
  return (
    <ToastProvider>
      <AnchoredToastProvider>
        <RootRouteGate />
      </AnchoredToastProvider>
    </ToastProvider>
  );
}

function RootRouteGate() {
  const pathname = useLocation({ select: (location) => location.pathname });
  if (import.meta.env.EXODUS_ENABLE_GALLERY === "true" && isGalleryPathname(pathname)) {
    return <Outlet />;
  }
  return <RootRouteBranch />;
}

function RootRouteBranch() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { authGateState } = Route.useRouteContext();
  const primaryEnvironmentAuthenticated = authGateState.status === "authenticated";
  // A sync IPC read; the setting only changes across a relaunch.
  const [localEnvironmentDisabled] = useState(isLocalEnvironmentDisabled);

  if (
    pathname === "/pair" ||
    pathname === "/connect" ||
    pathname === "/connect-agent" ||
    pathname === "/approve-agent"
  ) {
    return <Outlet />;
  }

  if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
    return <Outlet />;
  }

  const appHosts = (
    <>
      {primaryEnvironmentAuthenticated || localEnvironmentDisabled ? (
        <>
          <DesktopAppActivationCoordinator />
          <DesktopWebLinkCoordinator />
        </>
      ) : null}
      {isElectron ? <RunningThreadKeepAlive /> : null}
      <RelayClientInstallDialog />
      {hasCloudPublicConfig() ? (
        <Suspense fallback={null}>
          <ConnectOnboardingDialog />
        </Suspense>
      ) : null}
      <SshPasswordPromptDialog />
      <SnapShotCoordinator />
      <ProjectCloneToastCoordinator />
      <ConnectDeviceApprovalCoordinator />
      <ConfirmDialogHost />
      {isExodusDebugBarEnabled() && primaryEnvironmentAuthenticated ? (
        <Suspense fallback={null}>
          <ExodusDebugBarHost />
        </Suspense>
      ) : null}
    </>
  );

  return (
    <EnvironmentMarkdownProvider>
      {appHosts}
      <Outlet />
    </EnvironmentMarkdownProvider>
  );
}

function RootRouteErrorView({ error }: ErrorComponentProps) {
  const router = useRouter();
  const gt = useGT();
  const message = errorMessage(error) ?? gt("An unexpected router error occurred.");
  // Router pathname rather than window.location: desktop uses hash history, where the window path is always "/".
  const pathname = useLocation({ select: (location) => location.pathname });
  const report = errorReport(error, pathname);

  return (
    <StandalonePage>
      <StandalonePageHeader title={gt("Something went wrong.")} description={message} />

      <div className="mt-5 flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() =>
            isChunkLoadError(error) ? window.location.reload() : void router.invalidate()
          }
        >
          <T>Try again</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          <T>Reload app</T>
        </Button>
        <CopyErrorButton report={report} />
      </div>

      <div className="mt-5 overflow-hidden rounded-lg border border-border/70 bg-background/55">
        <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
          <T>Error report</T>
        </p>
        <pre className="max-h-64 overflow-auto border-t border-border/70 bg-background/80 px-3 py-2 text-xs whitespace-pre-wrap text-foreground/85">
          {report}
        </pre>
      </div>
    </StandalonePage>
  );
}

function CopyErrorButton({ report }: { report: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "error-report",
      unavailableMessage: msg("Clipboard API is unavailable while copying error-report."),
      failureMessage: msg("Failed to copy error-report to the clipboard."),
    },
  });
  const gt = useGT();

  return (
    <Button size="sm" variant="outline" onClick={() => copyToClipboard(report)}>
      {isCopied ? <Check className="text-(color:--ex-diff-add)" /> : <Copy />}
      {isCopied ? gt("Copied") : gt("Copy error")}
    </Button>
  );
}

function errorMessage(error: unknown): string | null {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return null;
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    // oxlint-disable-next-line exodus/no-untranslated-copy -- error report pasted into bug reports
    return "No additional error details are available.";
  }
}

const MAX_ERROR_CAUSE_DEPTH = 5;

// Use only pathname to keep query tokens off the clipboard.
function errorReport(error: unknown, pathname: string): string {
  const lines = [
    `${APP_DISPLAY_NAME} ${APP_VERSION}`,
    `Path: ${pathname}`,
    `Time: ${new Date().toISOString()}`,
    "",
    errorDetails(error),
  ];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    lines.push("", "Caused by:", errorDetails(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return lines.join("\n");
}
