import { useCopyToClipboard } from "~/ui/hooks/useCopyToClipboard";
import type {
  DocumentExtensionResponse,
  DocumentExtensionState,
} from "@exodus/contracts/observation";
import { Var, T, useGT } from "gt-react";
import { useState } from "react";
import { Button } from "~/ui/primitives/button";
import { Textarea } from "~/ui/primitives/textarea";
import type { Actions } from "./DocumentAuthoring";

type Release = DocumentExtensionState["releases"][number];

function PreviewLines({ text }: { readonly text: string }) {
  // Keep DOM size bounded even if every character is a newline.
  const lines = text.split("\n", 9);
  const visible = lines.slice(0, 8).map((line, i) => ({ line, number: i + 1 }));
  return (
    <>
      <ol className="grid max-h-48 gap-1 overflow-auto">
        {visible.map(({ line, number }) => (
          <li key={number} className="flex min-w-0 gap-2">
            <span className="text-(--ex-text-muted) tabular-nums" aria-hidden="true">
              {number}
            </span>
            <span className="min-w-0 whitespace-pre-wrap wrap-anywhere">{line}</span>
          </li>
        ))}
      </ol>
      {lines.length > 8 && (
        <details>
          <summary className="cursor-pointer">
            <T>More lines</T>
          </summary>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere">
            {text.slice(lines.slice(0, 8).join("\n").length + 1)}
          </pre>
        </details>
      )}
    </>
  );
}

export function ManualPreview({
  entry,
  release,
  catalog,
  pending,
  request,
}: Actions & {
  readonly entry: DocumentExtensionState;
  readonly release: Release;
  readonly catalog: readonly DocumentExtensionState[];
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const requirement = release.requires;
  const [choice, setChoice] = useState("");
  const matching = requirement
    ? catalog.flatMap((candidate) => {
        if (candidate.id === entry.id) return [];
        const installed = candidate.releases.find(
          (item) => item.digest === candidate.installedDigest,
        );
        if (!installed?.provides || installed.provides.name !== requirement.name) return [];
        const pin = { id: candidate.id, revision: candidate.revision, digest: installed.digest };
        return [
          {
            pin,
            key: JSON.stringify(pin),
            label: `${installed.title} · ${candidate.id} · ${installed.version}`,
            compatible: installed.provides.major === requirement.major,
            available:
              candidate.enabled && installed.preview && !installed.withdrawn && !installed.requires,
          },
        ];
      })
    : [];
  const options = matching.filter((item) => item.compatible && item.available);
  const provider = options.find((item) => item.key === choice)?.pin;
  const [draft, setDraft] = useState<{
    text: string;
    result?: Extract<DocumentExtensionResponse, { kind: "preview" }>;
  }>({ text: "" });
  const valid = draft.text.length > 0 && draft.text.length <= 4096 && (!requirement || !!provider);
  async function preview() {
    if (!valid || pending) return;
    const submitted = { text: draft.text };
    setDraft(submitted);
    const result = await request({
      action: "preview",
      id: entry.id,
      expectedRevision: entry.revision,
      digest: release.digest,
      ...(provider ? { provider } : {}),
      text: submitted.text,
    });
    if (result?.kind === "preview") {
      // Editing even back to the original text retires the in-flight preview.
      setDraft((current) => (current === submitted ? { ...submitted, result } : current));
    }
  }
  return (
    <div className="grid min-w-0 gap-2">
      {requirement &&
        (options.length ? (
          <>
            <label className="grid min-w-0 gap-1">
              <T>Input provider</T>
              <select
                className="min-w-0 max-w-full"
                value={provider ? choice : ""}
                onChange={(event) => {
                  setChoice(event.currentTarget.value);
                  setDraft({ text: draft.text });
                }}
              >
                <option value="">{gt("Choose a provider")}</option>
                {options.map((option) => (
                  <option key={option.key} value={option.key}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-(--ex-text-muted)">
              <T>
                The provider receives your original input. Only its output goes to{" "}
                <Var>{release.title}</Var>.
              </T>
            </p>
          </>
        ) : (
          <p role="status">
            {!matching.length ? (
              <T>
                Install a provider for <Var>{requirement.name}</Var> v<Var>{requirement.major}</Var>
                .
              </T>
            ) : !matching.some((candidate) => candidate.compatible) ? (
              <T>
                Incompatible provider. This preview requires <Var>{requirement.name}</Var> v
                <Var>{requirement.major}</Var>.
              </T>
            ) : (
              <T>Enable a provider that accepts manual input directly.</T>
            )}
          </p>
        ))}
      <Textarea
        size="sm"
        rows={2}
        aria-label={gt("Manual preview input")}
        placeholder={gt("Enter text to try this version")}
        spellCheck={false}
        value={draft.text}
        onChange={(event) => setDraft({ text: event.currentTarget.value })}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="secondary"
          disabled={pending || !valid}
          onClick={() => void preview()}
        >
          <T>Run preview</T>
        </Button>
        <span className="text-(--ex-text-muted)">
          <T>Runs once on this Host without a Bot.</T>
        </span>
        {draft.text.length > 4096 && (
          <span role="alert">
            <T>Enter up to 4,096 characters.</T>
          </span>
        )}
      </div>
      {valid && draft.result && (
        <div
          role="status"
          className="grid min-w-0 gap-1 rounded-(--ex-radius-control) bg-(--ex-surface-subtle) p-3"
        >
          <span className="text-(--ex-text-muted) tabular-nums">
            {gt("Preview · {units} work units", { units: draft.result.workUnits })}
          </span>
          {draft.result.component?.[0] === "text" && draft.result.component[1].copyable && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                if (draft.result) copyToClipboard(draft.result.text);
              }}
            >
              {isCopied ? gt("Copied") : gt("Copy")}
            </Button>
          )}{" "}
          {draft.result.component?.[0] === "badge" ? (
            <strong data-result-badge="">{draft.result.component[1].label}</strong>
          ) : draft.result.text === "" ? (
            <T>Empty output</T>
          ) : release.view === "lines" ? (
            <PreviewLines text={draft.result.text} />
          ) : (
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere">
              {draft.result.text}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
