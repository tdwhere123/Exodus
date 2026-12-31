import { squashAtomCommandFailure } from "@exodus/client-runtime/transport/rpc";
import {
  decodeExodusPairingKey,
  generateHostChallengeNonce,
  isExodusPairingKey,
  verifyHostChallengeSignature,
} from "@exodus/shared/remote";
import type { AuthSessionState } from "@exodus/contracts/access";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import React, { startTransition, useEffect, useEffectEvent, useRef, useState } from "react";

import { connectPairing } from "~/connection/onboarding";
import {
  peekPairingTokenFromUrl,
  stripPairingTokenFromUrl,
  submitServerAuthCredential,
} from "~/environments/primary/auth";
import { readHostedPairingRequest } from "~/host/hostedPairing";
import { m, type MessageResolver } from "~/i18n/messages";
import { useAtomCommand } from "~/rpc/atomHooks";
import { Alert, AlertDescription } from "~/ui/layout/alert";
import { StandalonePage, StandalonePageHeader } from "~/ui/layout/standalone-page";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";

export function PairingPendingSurface() {
  const gt = useGT();
  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt("Pairing with this environment")}
        description={gt("Validating the pairing link and preparing your session.")}
      />
    </StandalonePage>
  );
}

export function PairingRouteSurface({
  auth,
  initialErrorMessage,
  onAuthenticated,
}: {
  auth: AuthSessionState["auth"];
  initialErrorMessage?: string;
  onAuthenticated: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [autoPairToken] = useState(peekPairingTokenFromUrl);
  const [credential, setCredential] = useState(autoPairToken ?? "");
  const [errorMessage, setErrorMessage] = useState(initialErrorMessage ?? "");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const autoSubmitAttemptedRef = useRef(false);

  const submitCredential = async (nextCredential: string) => {
    setIsSubmitting(true);
    setErrorMessage("");

    const trimmed = nextCredential.trim();
    let credentialToRedeem = trimmed;

    if (isExodusPairingKey(trimmed)) {
      const decoded = decodeExodusPairingKey(trimmed);
      if (!decoded) {
        setIsSubmitting(false);
        setErrorMessage(gt("配对密钥无效，请重新复制后再试。"));
        return;
      }
      try {
        const descRes = await fetch("/.well-known/t3/environment", {
          headers: { accept: "application/json" },
        });
        if (!descRes.ok) {
          setIsSubmitting(false);
          setErrorMessage(gt("无法连接主机进行身份校验，请稍后重试。"));
          return;
        }
        const desc = (await descRes.json()) as {
          environmentId?: string;
          hostKeyFingerprint?: string;
        };
        if (
          desc.environmentId !== decoded.envId ||
          desc.hostKeyFingerprint?.toLowerCase() !== decoded.fp.toLowerCase()
        ) {
          setIsSubmitting(false);
          setErrorMessage(gt("主机身份校验失败，已阻止配对。"));
          return;
        }
        const nonce = generateHostChallengeNonce();
        const chRes = await fetch("/.well-known/t3/host-challenge", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ nonce }),
        });
        if (!chRes.ok) {
          setIsSubmitting(false);
          setErrorMessage(gt("主机签名校验失败，已阻止配对。"));
          return;
        }
        const ch = (await chRes.json()) as {
          environmentId: string;
          publicKey: string;
          fingerprint: string;
          nonce: string;
          signature: string;
        };
        const verified = await verifyHostChallengeSignature({
          expectedEnvironmentId: decoded.envId,
          expectedFingerprint: decoded.fp,
          expectedNonce: nonce,
          ...ch,
        });
        if (!verified.ok) {
          setIsSubmitting(false);
          setErrorMessage(gt("主机 Ed25519 签名校验未通过，已阻止配对。"));
          return;
        }
        credentialToRedeem = decoded.code;
      } catch {
        setIsSubmitting(false);
        setErrorMessage(gt("主机身份核对失败，请检查网络后重试。"));
        return;
      }
    }

    const submitError = await submitServerAuthCredential(credentialToRedeem).then(
      () => null,
      (error) => errorMessageFromUnknown(error),
    );

    setIsSubmitting(false);

    if (submitError) {
      setErrorMessage(submitError);
      return;
    }

    startTransition(() => {
      onAuthenticated();
    });
  };

  const handleSubmit = async (event?: React.SubmitEvent<HTMLFormElement>) => {
    event?.preventDefault();
    await submitCredential(credential);
  };

  const autoSubmit = useEffectEvent((token: string) => {
    void submitCredential(token);
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- strips the pairing token from the URL and submits it once when the route carries one
  useEffect(() => {
    if (!autoPairToken || autoSubmitAttemptedRef.current) {
      return;
    }

    autoSubmitAttemptedRef.current = true;
    stripPairingTokenFromUrl();
    autoSubmit(autoPairToken);
  }, [autoPairToken]);

  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt("Pair with this environment")}
        description={describeAuthGate(auth.bootstrapMethods, messages)}
      />

      <form className="mt-6 space-y-4" onSubmit={(event) => void handleSubmit(event)}>
        <div className="space-y-2">
          <label className="text-sm font-medium" htmlFor="pairing-token">
            <T>Pairing token</T>
          </label>
          <Input
            id="pairing-token"
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            disabled={isSubmitting}
            nativeInput
            onChange={(event) => setCredential(event.currentTarget.value)}
            placeholder={gt("Paste a one-time token or pairing secret")}
            spellCheck={false}
            value={credential}
          />
        </div>

        {errorMessage ? (
          <Alert variant="error">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button disabled={isSubmitting} size="sm" type="submit">
            {isSubmitting ? gt("Pairing...") : gt("Continue")}
          </Button>
          <Button
            disabled={isSubmitting}
            onClick={() => window.location.reload()}
            size="sm"
            variant="outline"
          >
            <T>Reload app</T>
          </Button>
        </div>
      </form>

      <div className="mt-6 rounded-lg border border-(--ex-border)/70 bg-(--ex-canvas)/55 px-3 py-3 text-xs leading-relaxed text-(color:--ex-text-muted)">
        {describeSupportedMethods(auth.bootstrapMethods, messages)}
      </div>
    </StandalonePage>
  );
}

export function HostedPairingRouteSurface() {
  const connectPairingEnvironment = useAtomCommand(connectPairing, {
    reportFailure: false,
  });
  const [request] = useState(readHostedPairingRequest);
  const gt = useGT();
  const [status, setStatus] = useState<"pairing" | "paired" | "error">(
    request ? "pairing" : "error",
  );
  const [message, setMessage] = useState(() =>
    request
      ? m(msg("Connecting to this backend."))
      : m(msg("This pairing link is missing its backend host or token.")),
  );
  const [canRetry, setCanRetry] = useState(false);
  const submitAttemptedRef = useRef(false);
  const tokenSubmittedRef = useRef(false);

  const submitHostedPairingRequest = async () => {
    if (!request) {
      setStatus("error");
      setMessage(gt("This pairing link is missing its backend host or token."));
      setCanRetry(false);
      return;
    }

    if (tokenSubmittedRef.current) {
      setStatus("error");
      setMessage(
        gt("This one-time pairing token was already submitted. Request a new pairing link."),
      );
      setCanRetry(false);
      return;
    }

    setStatus("pairing");
    setMessage(gt("Connecting to this backend."));
    setCanRetry(false);
    tokenSubmittedRef.current = true;

    const result = await connectPairingEnvironment({
      host: request.host,
      pairingCode: request.token,
    });
    if (result._tag === "Success") {
      setStatus("paired");
      setMessage(
        request.label
          ? gt("{environment} is saved in this browser.", { environment: request.label })
          : gt("The environment is saved in this browser."),
      );
      return;
    }

    tokenSubmittedRef.current = false;
    setStatus("error");
    setCanRetry(true);
    setMessage(
      gt(
        "{error} If the backend accepted this one-time token, request a new pairing link before retrying.",
        { error: errorMessageFromUnknown(squashAtomCommandFailure(result)) },
      ),
    );
  };

  const submitOnMount = useEffectEvent(() => {
    void submitHostedPairingRequest();
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- strips the pairing token from the URL and submits the hosted pairing request once on mount
  useEffect(() => {
    if (submitAttemptedRef.current) {
      return;
    }
    submitAttemptedRef.current = true;

    stripPairingTokenFromUrl();
    submitOnMount();
  }, []);

  return (
    <StandalonePage>
      <StandalonePageHeader
        title={
          status === "paired"
            ? gt("Backend paired")
            : status === "error"
              ? gt("Pairing failed")
              : gt("Pairing backend")
        }
        description={message}
      />

      {request ? (
        <div className="mt-5 rounded-lg border border-(--ex-border)/70 bg-(--ex-canvas)/55 px-3 py-3 text-xs leading-relaxed text-(color:--ex-text-muted)">
          <T>
            Host:{" "}
            <span className="font-mono text-(color:--ex-text)/80">
              <Var>{request.host}</Var>
            </span>
          </T>
        </div>
      ) : null}

      {status === "error" ? (
        <Alert variant="error" className="mt-5">
          <AlertDescription>
            <T>
              Verify the backend is reachable from this browser, supports CORS for hosted clients,
              and is served over HTTPS when opening this page from HTTPS.
            </T>
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="mt-6 flex flex-wrap gap-2">
        {status === "pairing" ? (
          <Button disabled size="sm">
            <T>Pairing...</T>
          </Button>
        ) : canRetry ? (
          <Button size="sm" onClick={() => void submitHostedPairingRequest()}>
            <T>Try again</T>
          </Button>
        ) : null}
        {status === "paired" ? (
          <Button size="sm" variant="outline" onClick={() => (window.location.href = "/")}>
            <T>Open app</T>
          </Button>
        ) : null}
      </div>
    </StandalonePage>
  );
}

function errorMessageFromUnknown(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return m(msg("Authentication failed."));
}

function describeAuthGate(
  bootstrapMethods: ReadonlyArray<string>,
  resolve: MessageResolver,
): string {
  if (bootstrapMethods.includes("desktop-bootstrap")) {
    return resolve(
      msg("This environment expects a trusted pairing credential before the app can connect."),
    );
  }

  return resolve(msg("Enter a pairing token to start a session with this environment."));
}

function describeSupportedMethods(
  bootstrapMethods: ReadonlyArray<string>,
  resolve: MessageResolver,
): string {
  if (
    bootstrapMethods.includes("desktop-bootstrap") &&
    bootstrapMethods.includes("one-time-token")
  ) {
    return resolve(
      msg(
        "Desktop-managed pairing and one-time pairing tokens are both accepted for this environment.",
      ),
    );
  }

  if (bootstrapMethods.includes("desktop-bootstrap")) {
    return resolve(
      msg(
        "This environment is desktop-managed. Open it from the desktop app or paste a bootstrap credential if one was issued explicitly.",
      ),
    );
  }

  return resolve(
    msg(
      "This environment accepts one-time pairing tokens. Pairing links can open this page directly, or you can paste the token here.",
    ),
  );
}
