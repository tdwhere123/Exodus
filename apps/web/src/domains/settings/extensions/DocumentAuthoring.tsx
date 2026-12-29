import { makeMainSendEnvelope, selectMainSendTarget } from "@exodus/client-runtime/conversation";
import type {
  DocumentExtensionRequest,
  DocumentExtensionResponse,
  DocumentExtensionState,
} from "@exodus/contracts/observation";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { Var, T, useGT } from "gt-react";
import { useRef, useState, type ReactNode } from "react";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ExtensionInstallImpact } from "~/domains/environment/observation/observationQueries";
import { CaretRight } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";

type Trial = Extract<DocumentExtensionResponse, { kind: "trial" }>;
export type Bots =
  | readonly { readonly botId: BotId; readonly name: string; readonly avatar?: string | null }[]
  | null;
export type Actions = {
  readonly pending: boolean;
  readonly request: (input: DocumentExtensionRequest) => Promise<DocumentExtensionResponse | null>;
};

const example = JSON.stringify(
  {
    manifest: {
      apiVersion: 1,
      id: "personal.headings",
      version: "1.0.0",
      provides: { name: "document.extract", major: 1 },
      input: "document",
    },
    // oxlint-disable-next-line exodus/no-untranslated-copy -- reproducible package bytes shared with the authoring prompt.
    title: "Plain headings",
    permissions: ["selection"],
    program: { apiVersion: 1, steps: [{ op: "stripMarkdownHeadings" }] },
    tests: [{ input: "# Notes", expected: "Notes" }],
  },
  null,
  2,
);

export function RequestPackage({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: Bots;
}) {
  const gt = useGT();
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const projection = useExodusDomainProjection(environmentId, ["conversations", "currentBindings"]);
  const [recipient, setRecipient] = useState<ReturnType<typeof selectMainSendTarget>>();
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<"draft" | "sending" | "accepted" | "rejected" | "unknown">(
    "draft",
  );
  const sent = useRef(false);
  const bot = bots?.find((item) => item.botId === recipient?.botId);

  async function send() {
    if (sent.current || !bot || !recipient || !description.trim()) return;
    sent.current = true;
    setStatus("sending");
    try {
      const result = await dispatch(
        environmentId,
        makeMainSendEnvelope({
          requestId: newExodusRequestId(),
          ...recipient,
          text: [
            gt(
              "Search the extension catalog for this task. If nothing fits, draft and test a private extension. Send me an installation request here for review.",
            ),
            description.trim(),
          ].join("\n\n"),
        }),
      );
      if (result._tag === "Failure") {
        setStatus("unknown");
      } else {
        const { outcome } = result.value;
        setStatus(
          outcome.kind === "success"
            ? "accepted"
            : outcome.error._tag === "unknown_outcome"
              ? "unknown"
              : "rejected",
        );
      }
    } catch {
      setStatus("unknown");
    }
  }

  return (
    <details data-extension-note="">
      <summary>
        <svg
          aria-hidden="true"
          viewBox="0 0 246 94"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path
            d="M29 74c19-12 34 4 48-12s-13-22-13-4 45 22 73-17"
            stroke="currentColor"
            opacity=".52"
            strokeDasharray="2 5"
          />
          <g transform="rotate(-8 154 47)">
            <path
              d="m87 33 105-13-38 61-19-27z"
              fill="var(--ex-extension-skill-tint)"
              opacity=".68"
            />
            <path d="m84 27 109-10-42 59-16-25z" fill="var(--ex-reading-paper)" />
            <path d="m84 27 109-10-66 26z" fill="var(--ex-moss-light)" />
            <path d="m127 43 66-26-59 35-7 15z" fill="var(--ex-extension-skill-tint)" />
            <path d="m127 67 8-16 6 9z" fill="currentColor" opacity=".58" />
            <g stroke="currentColor" strokeWidth="1.1">
              <path d="m84 27 109-10-42 59-16-25-8 16 .3-24zM127 43l66-26-58 34m-8 16 14-7" />
              <path d="m153 69 10-14m-7 6 3-4m-10 8 3 4" opacity=".48" />
            </g>
          </g>
          <g stroke="currentColor" opacity=".76">
            <path d="m203 19 5-7m1 12 11-4m-12 10 5 2M64 31v-9m-4 5h8m126 44v-7m-3 3h6" />
          </g>
        </svg>
        <strong>
          <T>Find or create with a Bot</T>
        </strong>
        <span>
          <T>Describe what you need</T>
          <CaretRight size={13} aria-hidden="true" />
        </span>
      </summary>
      <div className="mt-2 grid min-w-0 gap-2">
        <p className="text-(--ex-text-muted)">
          <T>
            Your Bot will look for an extension in Main. If needed, it can write and test one. You
            decide whether to install it.
          </T>
        </p>
        <fieldset data-extension-recipients="" disabled={status !== "draft"}>
          <legend>{gt("Choose who to ask")}</legend>
          {bots === null
            ? gt("Bot list unavailable")
            : !bots.length
              ? gt("No active Bots")
              : bots.map(({ botId, name, avatar }) => (
                  <label key={botId}>
                    <input
                      type="radio"
                      name="extension-bot"
                      className="sr-only"
                      value={botId}
                      checked={botId === recipient?.botId}
                      disabled={projection.status !== "ready"}
                      onChange={() => setRecipient(selectMainSendTarget(projection.state, botId))}
                    />
                    <NeighborAvatar name={name} size={24} avatar={avatar ?? null} decorative />
                    <span>{name}</span>
                  </label>
                ))}
        </fieldset>
        <Textarea
          size="sm"
          rows={2}
          aria-label={gt("What would you like to do?")}
          placeholder={gt("For example, turn my reading notes into a list")}
          value={description}
          readOnly={status !== "draft"}
          onChange={(event) => setDescription(event.currentTarget.value)}
        />
        <div className="flex flex-wrap items-center gap-2">
          {status === "draft" ? (
            <Button size="xs" disabled={!bot || !description.trim()} onClick={() => void send()}>
              <T>Send in chat</T>
            </Button>
          ) : (
            <p role="status">
              {status === "sending" ? (
                <T>Sending request…</T>
              ) : status === "accepted" ? (
                <T>Request accepted. Check Main for the reply.</T>
              ) : status === "rejected" ? (
                <T>Request declined. Check Bot access and model settings.</T>
              ) : (
                <T>Delivery unknown. Check Main before sending again.</T>
              )}
            </p>
          )}
          {status !== "draft" && status !== "sending" && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                sent.current = false;
                if (status !== "rejected") setDescription("");
                setStatus("draft");
              }}
            >
              {status === "rejected" ? <T>Edit request</T> : <T>New request</T>}
            </Button>
          )}
        </div>
      </div>
    </details>
  );
}

type InstallConsent = Pick<
  Extract<DocumentExtensionRequest, { action: "install" }>,
  "acceptPreview" | "acceptSummary" | "acceptScript"
>;
type Permissions = Pick<
  Trial,
  "runtime" | "component" | "preview" | "summary" | "provides" | "requires" | "view"
>;

export function PackagePermissions({
  target,
  install,
}: {
  readonly target: Permissions;
  readonly install?: "new" | "replace" | undefined;
}) {
  return (
    <>
      {install && (
        <div className="grid w-full gap-1">
          <strong className="text-(--ex-text)">
            <T>Requests selected text. Each Bot needs separate approval.</T>
          </strong>
          <span>
            {install === "replace" ? (
              <T>Replacing the installed version disables it and clears Bot access.</T>
            ) : (
              <T>Installed disabled. Enable it and grant Bot access separately.</T>
            )}
          </span>
        </div>
      )}
      {target.runtime && (
        <span>
          <T>Isolated JavaScript</T>
        </span>
      )}
      {target.component && (
        <span>{target.component === "badge" ? <T>Result badge</T> : <T>Copyable text</T>}</span>
      )}
      {target.provides && (
        <span>
          <T>
            Provides <Var>{target.provides.name}</Var> v<Var>{target.provides.major}</Var>
          </T>
        </span>
      )}
      {target.requires && (
        <span>
          <T>
            Needs <Var>{target.requires.name}</Var> v<Var>{target.requires.major}</Var>
          </T>
        </span>
      )}
      {target.view === "lines" && (
        <span>
          <T>List preview</T>
        </span>
      )}
      {target.preview && (
        <span>
          <T>Manual input</T>
        </span>
      )}
      {target.summary && (
        <span>
          <T>
            Transform monitored event titles only with separate permission on an approved Bot’s
            monitor.
          </T>
        </span>
      )}
    </>
  );
}

export function InstallAction({
  environmentId,
  entry,
  target,
  pending,
  onInstall,
  children,
}: {
  readonly entry: DocumentExtensionState | undefined;
  readonly environmentId: EnvironmentId;
  readonly target: Permissions;
  readonly pending: boolean;
  readonly onInstall: (consent: InstallConsent) => void;
  readonly children: ReactNode;
}) {
  const [confirm, setConfirm] = useState(false);
  const installed = entry?.releases.find((item) => item.digest === entry.installedDigest);
  const addsPreview = target.preview && !installed?.preview;
  const addsSummary = target.summary && !installed?.summary;
  const consent: InstallConsent = {
    ...(target.runtime && { acceptScript: true as const }),
    ...(target.preview && { acceptPreview: target.preview }),
    ...(target.summary && { acceptSummary: target.summary }),
  };
  if (confirm) {
    return (
      <div className="grid min-w-0 justify-items-start gap-2">
        <strong>
          <T>Review new permissions</T>
        </strong>
        <ExtensionInstallImpact
          environmentId={environmentId}
          entry={entry}
          runtime={!!target.runtime}
          preview={!!target.preview}
          summary={!!target.summary}
        />
        <Button
          size="xs"
          disabled={pending}
          onClick={() => {
            setConfirm(false);
            onInstall(consent);
          }}
        >
          <T>Allow new permissions and install</T>
        </Button>
        <Button size="xs" variant="ghost" disabled={pending} onClick={() => setConfirm(false)}>
          <T>Cancel</T>
        </Button>
      </div>
    );
  }
  return (
    <Button
      size="xs"
      variant="secondary"
      disabled={pending}
      onClick={() => {
        if (target.runtime || installed?.summary || (installed && (addsPreview || addsSummary)))
          setConfirm(true);
        else onInstall(consent);
      }}
    >
      {children}
    </Button>
  );
}

export function PackageEditor({
  environmentId,
  catalog,
  pending,
  request,
}: Actions & {
  readonly catalog: readonly DocumentExtensionState[] | null;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const [published, setPublished] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [checked, setChecked] = useState<{ json: string; result: Trial } | null>(null);
  const trial = checked?.json === draft ? checked.result : null;
  const entry = catalog?.find((item) => item.id === trial?.id);
  const previous = entry?.releases.find((release) => release.version === trial?.version);
  const bytes = new TextEncoder().encode(draft).byteLength;
  function edit(json: string) {
    setPublished(null);
    setFileError(null);
    setDraft(json);
    setChecked(null);
  }
  async function loadPackage(file: File) {
    if (file.size > 65536) {
      setFileError(gt("Packages must fit within 64 KiB."));
      return;
    }
    setReading(true);
    try {
      const json = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (json.trim()) edit(json);
      else setFileError(gt("The package is empty."));
    } catch {
      setFileError(gt("Could not read this file as UTF-8."));
    }
    setReading(false);
  }
  async function check() {
    setChecked(null);
    const result = await request({ action: "inspect", json: draft });
    if (result?.kind === "trial") setChecked({ json: draft, result });
  }
  async function approve(
    operation: { action: "publish" } | ({ action: "installLocal" } & InstallConsent),
  ) {
    if (!trial?.passed || !catalog) return;
    const result = await request({
      ...operation,
      id: trial.id,
      digest: trial.digest,
      json: draft,
      expectedRevision: entry?.revision ?? 0,
    });
    if (result?.kind === "catalog") {
      edit("");
      setPublished(
        operation.action === "publish"
          ? gt("Added to the local catalog.")
          : gt("Installed privately. Enable it in Installed & connected."),
      );
    } else setChecked(null);
  }
  return (
    <div className="grid min-w-0 gap-2">
      <Textarea
        aria-label={gt("Document package JSON")}
        placeholder={gt("Paste a package or start with an example")}
        rows={draft ? 7 : 2}
        size="sm"
        spellCheck={false}
        value={draft}
        readOnly={pending || reading}
        onChange={(event) => edit(event.currentTarget.value)}
      />
      {published && <p role="status">{published}</p>}
      {fileError && <p role="alert">{fileError}</p>}
      {bytes > 65536 && (
        <p role="alert">
          <T>Packages must fit within 64 KiB.</T>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!draft ? (
          <>
            <input
              type="file"
              hidden
              ref={fileInput}
              accept=".json,application/json"
              disabled={pending || reading}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void loadPackage(file);
              }}
            />
            <Button
              size="xs"
              variant="secondary"
              disabled={pending || reading}
              onClick={() => fileInput.current?.click()}
            >
              <T>Choose JSON file</T>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={pending || reading}
              onClick={() => edit(example)}
            >
              <T>Use example</T>
            </Button>
          </>
        ) : (
          <>
            <Button
              size="xs"
              variant="secondary"
              disabled={pending || bytes > 65536 || !draft.trim()}
              onClick={() => void check()}
            >
              <T>Check package</T>
            </Button>
            <Button size="xs" variant="ghost-muted" disabled={pending} onClick={() => edit("")}>
              <T>Discard</T>
            </Button>
          </>
        )}
        <p className="text-(--ex-text-muted)">
          <T>Checks run in isolation using only the included examples.</T>
        </p>
      </div>
      {trial && (
        <div className="grid min-w-0 gap-1 rounded-(--ex-radius-control) bg-(--ex-surface-subtle) p-3">
          <strong>
            {trial.title} · {trial.version}
          </strong>
          <span>{trial.id}</span>
          <p role="status" className="tabular-nums">
            {trial.passed ? <T>Checks passed</T> : <T>Checks failed</T>} ·{" "}
            {gt("{count} tests · {units} work units", {
              count: trial.tests,
              units: trial.workUnits,
            })}
          </p>
          {trial.passed && previous?.withdrawn ? (
            <T>This version was withdrawn. Choose a new version and check again.</T>
          ) : trial.passed && previous && previous.digest !== trial.digest ? (
            <T>This version has different contents. Change the version and check again.</T>
          ) : trial.passed && previous?.source === "registry" ? (
            <T>Manage this release in the registry listing.</T>
          ) : trial.passed && previous?.source === "local" ? (
            <T>Already published. Manage this version in the local catalog.</T>
          ) : (
            trial.passed &&
            catalog && (
              <>
                <PackagePermissions
                  target={trial}
                  install={
                    entry?.installedDigest === trial.digest
                      ? undefined
                      : entry?.installedDigest
                        ? "replace"
                        : "new"
                  }
                />
                <p>
                  <T>Publishing adds the package and its examples to this Host’s catalog.</T>
                </p>
                <div className="mt-1 flex flex-wrap gap-2">
                  {entry?.installedDigest !== trial.digest && (
                    <InstallAction
                      environmentId={environmentId}
                      key={`${trial.digest}:${entry?.revision ?? 0}`}
                      entry={entry}
                      target={trial}
                      pending={pending}
                      onInstall={(consent) => void approve({ action: "installLocal", ...consent })}
                    >
                      <T>Install privately</T>
                    </InstallAction>
                  )}
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={pending}
                    onClick={() => void approve({ action: "publish" })}
                  >
                    <T>Publish to local catalog</T>
                  </Button>
                </div>
              </>
            )
          )}
        </div>
      )}
    </div>
  );
}
