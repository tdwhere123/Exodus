import { T } from "gt-react";
import type { ExternalSignInState } from "../externalAccountModel";

export function GmailSignInHint({
  signIn,
  desktop,
  renewing,
  waiting,
  manualRedirect,
}: {
  readonly signIn: ExternalSignInState;
  readonly desktop: boolean;
  readonly renewing: boolean;
  readonly waiting: boolean;
  readonly manualRedirect: boolean;
}) {
  if (waiting) {
    return (
      <>
        {renewing ? (
          <T>Finish Google sign-in for the original mailbox, or cancel in your browser.</T>
        ) : (
          <T>
            Finish Google sign-in on the host computer. Disconnect the pending account to cancel.
          </T>
        )}{" "}
        <T>
          If the browser cannot reach 127.0.0.1, check Windows-to-WSL localhost forwarding. The
          callback expires in 10 minutes.
        </T>
      </>
    );
  }
  if (signIn === "desktop")
    return <T>Sign in on the host computer. Gmail will connect automatically when you return.</T>;
  if (signIn === "invalid-desktop-client")
    return <T>Enter a Google Desktop client ID, or set your own redirect URI.</T>;
  if (signIn === "needs-redirect")
    return <T>Add a redirect URI in advanced settings before sign-in.</T>;
  if (signIn === "ready")
    return <T>A client ID from advanced settings will be used for this sign-in.</T>;
  if (manualRedirect) return <T>Enter your own client ID for a custom redirect URI.</T>;
  if (!desktop)
    return (
      <T>Update this host for automatic Gmail sign-in, or use a custom client and redirect URI.</T>
    );
  return (
    <T>
      This host has no Gmail client. Use a build with Gmail enabled or configure a desktop client
      below.
    </T>
  );
}
