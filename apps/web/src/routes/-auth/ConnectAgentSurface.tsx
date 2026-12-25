import {
  AuthMcpApprovalError,
  AuthMcpClientAccess,
  AuthMcpAuthorizationRequest,
  parseMcpApprovalCode,
  type AuthMcpApprovalDecision,
  type AuthMcpApprovalDetails,
} from "@exodus/contracts/access";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import type { RuntimeMode } from "@exodus/contracts/execution";
import { isLoopbackHost } from "@exodus/shared/preview";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";

import { PrimaryEnvironmentHttpClient } from "~/environments/primary/httpClient";
import { m } from "~/i18n/messages";
import { runPrimaryHttp } from "~/connection/effectRuntime";
import { cn } from "~/ui/cn";
import { Eye, type Icon, Lock, LockOpen, PencilSimple, ShieldCheck } from "~/ui/icons";
import { Alert, AlertDescription } from "~/ui/layout/alert";
import { Spinner } from "~/ui/layout/spinner";
import { StandalonePage, StandalonePageHeader } from "~/ui/layout/standalone-page";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { RadioGroup } from "~/ui/primitives/radio-group";
import {
  agentRedirectUrl,
  resolveApprovalDecision,
  resolveMcpAccess,
} from "./ConnectAgentSurface.logic";

const runtimeModeConfig: Record<
  RuntimeMode,
  { readonly label: string; readonly description: string; readonly icon: Icon }
> = {
  "approval-required": {
    label: msg("Supervised", { $context: "permission mode, agent asks before acting" }),
    description: msg("Ask before commands and file changes."),
    icon: Lock,
  },
  "auto-accept-edits": {
    label: msg("Auto-accept edits"),
    description: msg("Auto-approve edits, ask before other actions."),
    icon: PencilSimple,
  },
  auto: {
    label: msg("Auto", { $context: "permission mode, provider approves routine actions" }),
    description: msg("Supported providers approve routine actions; others still ask."),
    icon: ShieldCheck,
  },
  "full-access": {
    label: msg("Full access"),
    description: msg("Allow commands and edits without prompts."),
    icon: LockOpen,
  },
};

const accessConfig: Record<
  AuthMcpClientAccess,
  { readonly label: string; readonly description: string; readonly icon: Icon }
> = {
  "read-only": {
    label: msg("Read only"),
    description: msg("Read projects and threads. Cannot start, message or change anything."),
    icon: Eye,
  },
  ...runtimeModeConfig,
};

const ARM_DELAY_MS = 700;
const UNSAFE_REDIRECT = msg("The environment returned an address this page will not open.");

function followRedirect(url: string): boolean {
  const safe = agentRedirectUrl(url);
  if (safe !== null) window.location.replace(safe);
  return safe !== null;
}

function redirectsToThisComputer(redirectHost: string): boolean {
  return isLoopbackHost(new URL(`http://${redirectHost}`).hostname);
}

type Loaded =
  | { readonly status: "loading" }
  | { readonly status: "invalid"; readonly message: string }
  | { readonly status: "ready"; readonly details: AuthMcpApprovalDetails };

const UNREACHABLE = msg("Could not reach this environment. Try again.");
const isApprovalError = Schema.is(AuthMcpApprovalError);

export type McpApprovalAnswer<A> =
  | { readonly kind: "ok"; readonly value: A }
  | { readonly kind: "redirect"; readonly url: string }
  | { readonly kind: "error"; readonly message: string };

/** Where the consent page reads the sign-in request and sends the decision. */
export interface McpApprovalTransport {
  readonly load: (
    authorization: AuthMcpAuthorizationRequest,
  ) => Promise<McpApprovalAnswer<AuthMcpApprovalDetails>>;
  readonly decide: (
    authorization: AuthMcpAuthorizationRequest,
    decision: AuthMcpApprovalDecision,
  ) => Promise<McpApprovalAnswer<unknown>>;
}

function runApproval<A>(
  call: (
    client: Context.Service.Shape<typeof PrimaryEnvironmentHttpClient>,
  ) => Effect.Effect<A | { readonly redirectTo: string }, unknown>,
): Promise<McpApprovalAnswer<A>> {
  return runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap(call),
      Effect.map((value): McpApprovalAnswer<A> =>
        typeof value === "object" && value !== null && "redirectTo" in value
          ? { kind: "redirect", url: value.redirectTo }
          : { kind: "ok", value: value as A },
      ),
      Effect.catch((error) =>
        Effect.succeed<McpApprovalAnswer<A>>({
          kind: "error",
          message: isApprovalError(error) ? error.message : m(UNREACHABLE),
        }),
      ),
    ),
  ).catch((): McpApprovalAnswer<A> => ({ kind: "error", message: m(UNREACHABLE) }));
}

/** This environment's own page, approving with a code or this browser's session. */
const primaryTransport: McpApprovalTransport = {
  load: (authorization) =>
    runApproval((client) => client.mcpOAuth.approval({ headers: {}, payload: authorization })),
  decide: (authorization, decision) =>
    runApproval((client) =>
      client.mcpOAuth.decision({ headers: {}, payload: { authorization, decision } }),
    ),
};

const decodeAuthorizationRequest = Schema.decodeSync(AuthMcpAuthorizationRequest);

/** The agent's OAuth request from this page's query; other parameters are ignored. */
function readAuthorizationRequest(): AuthMcpAuthorizationRequest {
  return decodeAuthorizationRequest(Object.fromEntries(new URL(window.location.href).searchParams));
}

export function ConnectAgentSurface() {
  const [authorization] = useState(readAuthorizationRequest);
  return <McpConsent authorization={authorization} transport={primaryTransport} acceptsCode />;
}

/**
 * The consent screen for one agent sign-in. `acceptsCode` shows the sign-in code field;
 * `requireLevelChoice` starts with no level picked; `footer` sits under the actions.
 */
function McpConsent({
  authorization,
  transport,
  acceptsCode = false,
  requireLevelChoice = false,
  environmentLabel,
  footer,
}: {
  readonly authorization: AuthMcpAuthorizationRequest;
  readonly transport: McpApprovalTransport;
  readonly acceptsCode?: boolean;
  readonly requireLevelChoice?: boolean;
  readonly environmentLabel?: string | undefined;
  readonly footer?: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });
  const [requestedAccess, setAccess] = useState<AuthMcpClientAccess | null>(null);
  const [pairingCode, setPairingCode] = useState("");
  const [armed, setArmed] = useState(false);
  const access =
    requireLevelChoice && requestedAccess === null
      ? null
      : resolveMcpAccess(requestedAccess, pairingCode.trim().length > 0);
  const [errorMessage, setErrorMessage] = useState("");
  const [pending, setPending] = useState<"approve" | "deny" | null>(null);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- fetches the MCP OAuth approval and redirects the window or stores details, ignoring stale answers
  useEffect(() => {
    let cancelled = false;
    void transport.load(authorization).then((answer) => {
      if (cancelled) return;
      if (answer.kind === "redirect") {
        if (!followRedirect(answer.url)) {
          setLoaded({ status: "invalid", message: m(UNSAFE_REDIRECT) });
        }
        return;
      }
      setLoaded(
        answer.kind === "error"
          ? { status: "invalid", message: answer.message }
          : { status: "ready", details: answer.value },
      );
    });
    return () => {
      cancelled = true;
    };
  }, [authorization, transport]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- keeps Approve off briefly after the page shows or regains focus, so a click aimed at another window cannot land on it
  useEffect(() => {
    if (loaded.status !== "ready") return;
    let timer = window.setTimeout(() => setArmed(true), ARM_DELAY_MS);
    const rearm = () => {
      setArmed(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setArmed(true), ARM_DELAY_MS);
    };
    window.addEventListener("focus", rearm);
    document.addEventListener("visibilitychange", rearm);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", rearm);
      document.removeEventListener("visibilitychange", rearm);
    };
  }, [loaded.status]);

  const decide = async (choice: "approve" | "deny", details: AuthMcpApprovalDetails) => {
    const decision: AuthMcpApprovalDecision | null =
      choice === "deny"
        ? { _tag: "deny" }
        : access === null
          ? null
          : resolveApprovalDecision({ code: pairingCode, access, details });
    if (decision === null) return;
    setPending(choice);
    setErrorMessage("");
    const answer = await transport.decide(authorization, decision);
    if (answer.kind === "redirect" && followRedirect(answer.url)) return;
    setPending(null);
    setErrorMessage(
      answer.kind === "error"
        ? answer.message
        : answer.kind === "redirect"
          ? messages(UNSAFE_REDIRECT)
          : gt("The sign-in could not continue."),
    );
  };

  if (loaded.status === "loading") {
    return (
      <StandalonePage>
        <ConnectAgentHeading
          title={gt("Checking the sign-in request")}
          description={gt("One moment while this environment verifies the agent's request.")}
        />
        <Spinner className="mt-6" size="lg" tone="muted" />
      </StandalonePage>
    );
  }

  if (loaded.status === "invalid") {
    return (
      <StandalonePage>
        <ConnectAgentHeading
          title={gt("This sign-in cannot continue")}
          description={loaded.message}
        />
        <p className="mt-4 text-sm text-(color:--ex-text-muted)">
          <T>Close this page and start the sign-in again from your agent.</T>
        </p>
        {footer}
      </StandalonePage>
    );
  }

  const { details } = loaded;
  const canApprove =
    armed &&
    pending === null &&
    access !== null &&
    resolveApprovalDecision({ code: pairingCode, access, details }) !== null;
  // A code from "Use Exodus in another app" names its level, so the page does not ask again.
  const codeAccess = parseMcpApprovalCode(pairingCode)?.access;
  const approveLevel = codeAccess ?? access;

  return (
    <StandalonePage>
      <ConnectAgentHeading
        title={gt("Connect {app}", { app: details.clientName })}
        description={
          environmentLabel ? (
            <T>
              This agent wants to use the threads in every project on{" "}
              <span className="font-medium text-(color:--ex-text)">
                <Var>{environmentLabel}</Var>
              </span>{" "}
              (<Var>{details.environmentHost}</Var>).
            </T>
          ) : (
            <T>
              This agent wants to use the threads in every project on{" "}
              <span className="font-medium text-(color:--ex-text)">
                <Var>{environmentLabel ?? details.environmentHost}</Var>
              </span>
              .
            </T>
          )
        }
      />
      <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="text-(color:--ex-text-muted)">
          <T context="the app requesting access">App</T>
        </dt>
        <dd className="min-w-0 break-words">
          <T>
            <Var>{details.clientName}</Var>{" "}
            <span className="text-(color:--ex-text-muted)">· name set by the app</span>
          </T>
        </dd>
        <dt className="text-(color:--ex-text-muted)">
          <T>Access goes to</T>
        </dt>
        <dd className="min-w-0 break-words font-medium">
          {redirectsToThisComputer(details.redirectHost) ? (
            <T>
              <Var>{details.redirectHost}</Var>
              <span className="font-normal text-(color:--ex-text-muted)">
                {" "}
                on the computer that opened this page
              </span>
            </T>
          ) : (
            <T>
              <Var>{details.redirectHost}</Var>
              <span className="font-normal text-(color:--ex-text-muted)">
                {" "}
                · whoever runs it gets this access
              </span>
            </T>
          )}
        </dd>
      </dl>
      <p className="mt-2 text-xs text-(color:--ex-text-muted)">
        <T>Only approve a sign-in you just started.</T>
      </p>

      <form
        className="mt-6 space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (canApprove) void decide("approve", details);
        }}
      >
        {acceptsCode ? (
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="connect-agent-pairing-code">
              <T>Sign-in code</T>
            </label>
            <Input
              id="connect-agent-pairing-code"
              autoCapitalize="none"
              autoComplete="one-time-code"
              autoCorrect="off"
              disabled={pending !== null}
              nativeInput
              onChange={(event) => setPairingCode(event.currentTarget.value)}
              placeholder={gt("Paste a code")}
              spellCheck={false}
              value={pairingCode}
            />
            <p className="text-xs text-(color:--ex-text-muted)">
              <T>
                Get one from Settings → Sharing & access, or <code>t3 auth pairing create</code> on
                this machine.
              </T>
            </p>
          </div>
        ) : null}

        {codeAccess ? (
          <p className="text-sm">
            <span className="text-(color:--ex-text-muted)">
              <T context="access level">Access</T>
            </span>{" "}
            <span className="font-medium">{messages(accessConfig[codeAccess].label)}</span>
          </p>
        ) : (
          <div className="space-y-2">
            <span id="connect-agent-access-label" className="text-sm font-medium">
              <T>What it may do</T>
            </span>
            <RadioGroup
              aria-labelledby="connect-agent-access-label"
              value={access}
              onValueChange={(value) => setAccess(value as AuthMcpClientAccess)}
            >
              {AuthMcpClientAccess.literals.map((option) => (
                <AccessOption
                  key={option}
                  access={option}
                  selected={option === access}
                  disabledReason={undefined}
                />
              ))}
            </RadioGroup>
            <p className="text-xs text-(color:--ex-text-muted)">
              <T>
                Beyond read only, it can start, message and stop threads, and none of them can run
                with more than the mode you pick.
              </T>
            </p>
          </div>
        )}

        {errorMessage ? (
          <Alert variant="error">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button disabled={!canApprove} type="submit">
            {pending === "approve"
              ? gt("Approving…")
              : approveLevel === null
                ? gt("Choose what it may do")
                : gt("Approve {level}", { level: messages(accessConfig[approveLevel].label) })}
          </Button>
          <Button
            disabled={pending !== null}
            onClick={() => void decide("deny", details)}
            type="button"
            variant="outline"
          >
            {pending === "deny" ? gt("Denying…") : gt("Deny")}
          </Button>
        </div>
      </form>
      {footer}
    </StandalonePage>
  );
}

function ConnectAgentHeading({
  title,
  description,
}: {
  readonly title: string;
  readonly description: ReactNode;
}) {
  const gt = useGT();
  return (
    <StandalonePageHeader context={gt("Agent sign-in")} title={title} description={description} />
  );
}

/** One access level in a radio group; `description` replaces the level's own, null hides it. */
function AccessOption({
  access,
  selected,
  disabledReason,
  description,
}: {
  readonly access: AuthMcpClientAccess;
  readonly selected: boolean;
  readonly disabledReason: string | undefined;
  readonly description?: string | null;
}) {
  const messages = useMessages();
  const { label, icon: Icon } = accessConfig[access];
  const detail =
    disabledReason ??
    (description === undefined ? messages(accessConfig[access].description) : description);
  return (
    <RadioPrimitive.Root
      value={access}
      disabled={disabledReason !== undefined}
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 text-left outline-none transition-[background-color,border-color,box-shadow]",
        "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ex-focus-ring) focus-visible:ring-offset-1 focus-visible:ring-offset-(--ex-canvas)",
        selected
          ? "border-(--ex-accent) bg-(--ex-canvas) ring-2 ring-inset ring-(--ex-accent)/25 dark:border-transparent dark:bg-(--ex-accent)/10 dark:ring-1 dark:ring-(--ex-accent)/30"
          : "border-(--ex-border) bg-(--ex-canvas) hover:bg-(--ex-surface-subtle)/50 dark:border-transparent dark:bg-white/[0.035] dark:hover:bg-(--ex-hover-fill)",
      )}
    >
      <span
        className={cn(
          "mt-0.5 inline-flex shrink-0",
          selected ? "text-(color:--ex-accent)" : "text-(color:--ex-text-muted)",
        )}
      >
        <Icon aria-hidden className="size-4" />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-(color:--ex-text)">{messages(label)}</span>
        {detail === null ? null : (
          <span className="block text-xs text-(color:--ex-text-muted)">{detail}</span>
        )}
      </span>
    </RadioPrimitive.Root>
  );
}
