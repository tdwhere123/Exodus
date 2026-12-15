import { makeMainSendEnvelope } from "@exodus/client-runtime/conversation";
import type {
  DocumentExtensionRequest,
  DocumentExtensionResponse,
  DocumentExtensionState,
} from "@exodus/contracts/observation";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useRef, useState, type ReactNode } from "react";
import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";

type Trial = Extract<DocumentExtensionResponse, { kind: "trial" }>;
export type Bots = readonly { readonly botId: BotId; readonly name: string }[] | null;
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
  const [recipient, setRecipient] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<"draft" | "sending" | "accepted" | "rejected" | "unknown">(
    "draft",
  );
  const sent = useRef(false);
  const bot = bots?.find((item) => item.botId === recipient);

  async function send() {
    if (sent.current || !bot || !description.trim()) return;
    sent.current = true;
    setStatus("sending");
    try {
      const result = await dispatch(
        environmentId,
        makeMainSendEnvelope({
          requestId: newExodusRequestId(),
          botId: bot.botId,
          documentDraft: true,
          text: [
            gt(
              "Draft a document DSL v1 package for review. Reply with one strict JSON object using the exact fields in the example, a new package ID and synthetic tests. No Markdown, tools, private data, installation or publishing.",
            ),
            gt(
              "Choose a lowercase dotted service name and positive integer major version for manifest.provides. Set manifest.input to document for direct input, or to a service reference with name and major to consume another provider’s output.",
            ),
            gt(
              "Start permissions with selection. Only when explicitly requested, append manualInput for a preview or observationSummary for file event titles, in that order. Use only these operations.",
            ),
            "stripMarkdownHeadings, uppercase, lowercase, keepLines (contains), replace (find, with), countLines, jsonField (field)",
            gt(
              "countLines counts occurrences of each nonempty line. jsonField reads a top-level string field. For a list preview, set the optional top-level view to lines.",
            ),
            example,
            gt("Requested transformation"),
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
    <details>
      <summary className="cursor-pointer">
        <T>Ask a Bot to draft a package</T>
      </summary>
      <div className="mt-2 grid min-w-0 gap-2">
        <p className="text-(--ex-text-muted)">
          <T>
            Send your description and a sample to the Bot’s Main conversation. Copy the JSON reply
            here to review and check it yourself.
          </T>
        </p>
        <select
          aria-label={gt("Drafting Bot")}
          className="min-w-0 max-w-full"
          value={recipient}
          disabled={status !== "draft" || !bots?.length}
          onChange={(event) => setRecipient(event.currentTarget.value)}
        >
          <option value="">
            {bots === null
              ? gt("Bot list unavailable")
              : bots.length
                ? gt("Choose a Bot")
                : gt("No active Bots")}
          </option>
          {bots?.map((item) => (
            <option key={item.botId} value={item.botId}>
              {item.name}
            </option>
          ))}
        </select>
        <Textarea
          size="sm"
          rows={2}
          aria-label={gt("What should the package do?")}
          placeholder={gt("For example, keep only lines containing TODO")}
          value={description}
          readOnly={status !== "draft"}
          onChange={(event) => setDescription(event.currentTarget.value)}
        />
        <div className="flex flex-wrap items-center gap-2">
          {status === "draft" ? (
            <Button
              size="xs"
              variant="secondary"
              disabled={!bot || !description.trim()}
              onClick={() => void send()}
            >
              <T>Send request to Main</T>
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
  "acceptPreview" | "acceptSummary"
>;
type Permissions = Pick<Trial, "preview" | "summary" | "provides" | "requires" | "view">;

export function PackagePermissions({ target }: { readonly target: Permissions }) {
  return (
    <>
      {target.provides && (
        <span>
          <T>
            Provides {target.provides.name} v{target.provides.major}
          </T>
        </span>
      )}
      {target.requires && (
        <span>
          <T>
            Needs {target.requires.name} v{target.requires.major}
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
  entry,
  target,
  pending,
  onInstall,
  children,
}: {
  readonly entry: DocumentExtensionState | undefined;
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
    ...(target.preview && { acceptPreview: target.preview }),
    ...(target.summary && { acceptSummary: target.summary }),
  };
  if (confirm) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {addsPreview && (
          <p>
            <T>This version adds access to text you enter for a preview.</T>
          </p>
        )}
        {addsSummary && (
          <p>
            <T>This version adds event title transformations for authorized monitors.</T>
          </p>
        )}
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
        if (installed && (addsPreview || addsSummary)) setConfirm(true);
        else onInstall(consent);
      }}
    >
      {children}
    </Button>
  );
}

export function PackageEditor({
  catalog,
  pending,
  request,
}: Actions & { readonly catalog: readonly DocumentExtensionState[] | null }) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [checked, setChecked] = useState<{ json: string; result: Trial } | null>(null);
  const trial = checked?.json === draft ? checked.result : null;
  const entry = catalog?.find((item) => item.id === trial?.id);
  const previous = entry?.releases.find((release) => release.version === trial?.version);
  const bytes = new TextEncoder().encode(draft).byteLength;
  function edit(json: string) {
    setDraft(json);
    setChecked(null);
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
    if (result?.kind === "catalog") edit("");
    else setChecked(null);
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
        readOnly={pending}
        onChange={(event) => edit(event.currentTarget.value)}
      />
      {bytes > 65536 && (
        <p role="alert">
          <T>Packages must fit within 64 KiB.</T>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!draft ? (
          <Button variant="secondary" size="xs" disabled={pending} onClick={() => edit(example)}>
            <T>Use example</T>
          </Button>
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
                <p>
                  <T>Requests selected text. Each Bot needs separate approval.</T>
                </p>
                <PackagePermissions target={trial} />
                {entry?.installedDigest && entry.installedDigest !== trial.digest && (
                  <p>
                    <T>Replacing the installed version disables it and clears Bot access.</T>
                  </p>
                )}
                <p>
                  <T>Publishing adds the package and its examples to this Host’s catalog.</T>
                </p>
                <div className="mt-1 flex flex-wrap gap-2">
                  {entry?.installedDigest !== trial.digest && (
                    <InstallAction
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
