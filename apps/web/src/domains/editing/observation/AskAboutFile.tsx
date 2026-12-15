import { makeMainSendEnvelope } from "@exodus/client-runtime/conversation";
import type {
  CurrentFileRequest,
  EditorDisclosure,
  DocumentExtensionState,
} from "@exodus/contracts/observation";
import { useAtomCommand } from "~/rpc/atomHooks";
import { documentExtensionsCommand } from "~/domains/environment/observation/observationQueries";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { T, useGT } from "gt-react";
import { useRef, useState } from "react";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import type { CodeEditorSelection } from "../editingTypes";

export function AskAboutFile({
  environmentId,
  target,
  revision,
  range,
  selection,
  diagnostics,
}: {
  readonly environmentId: EnvironmentId;
  readonly target: CurrentFileRequest;
  readonly revision: {
    readonly digest: string;
    readonly mtimeNs: string;
    readonly byteSize: number;
  };
  readonly range: CodeEditorSelection | null;
  readonly selection: () => CodeEditorSelection | null;
  readonly diagnostics: boolean;
}) {
  const gt = useGT();
  const projection = useExodusDomainProjection(environmentId);
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const [recipient, setRecipient] = useState("");
  const [name, setName] = useState(false);
  const [excerpt, setExcerpt] = useState(false);
  const [translate, setTranslate] = useState(false);
  const [provider, setProvider] = useState<EditorDisclosure["extractor"]>();
  const [catalog, setCatalog] = useState<readonly DocumentExtensionState[] | null>();
  const list = useAtomCommand(documentExtensionsCommand, { reportFailure: false });
  async function loadExtractors() {
    setProvider(undefined);
    setCatalog(undefined);
    try {
      const response = await list({ environmentId, input: { action: "list" } });
      setCatalog(
        response._tag === "Success" && response.value.kind === "catalog"
          ? response.value.extensions
          : null,
      );
    } catch {
      setCatalog(null);
    }
  }
  const [check, setCheck] = useState(false);
  const busy = useRef(false);
  const [status, setStatus] = useState<
    "ready" | "sending" | "accepted" | "changed" | "rejected" | "unknown"
  >("ready");
  const size = range ? range.end - range.start : 0;
  const bots = Object.values(projection.state.grants).flatMap((grant) => {
    const bot = projection.state.bots[grant.botId];
    return grant.projectId === target.projectId &&
      grant.status === "active" &&
      bot?.lifecycle === "active"
      ? [bot]
      : [];
  });
  const bot = bots.find((item) => item.botId === recipient);
  const canAsk = bot && (name || (excerpt && size > 0 && size <= 4096) || (check && diagnostics));
  async function ask() {
    if (!canAsk || busy.current) return;
    const current = selection();
    if (excerpt && (!range || current?.start !== range.start || current.end !== range.end)) {
      setStatus("changed");
      return;
    }
    busy.current = true;
    setStatus("sending");
    try {
      const result = await dispatch(
        environmentId,
        makeMainSendEnvelope({
          requestId: newExodusRequestId(),
          botId: bot.botId,
          text: gt(
            "Help me understand why this file has an error. Use only the material shared with this question.",
          ),
          editorDisclosure: {
            ...target,
            revision,
            includeName: name,
            diagnostics: check && diagnostics,
            ...(excerpt && translate ? { translateSelection: true as const } : {}),
            ...(excerpt && translate && provider ? { extractor: provider } : {}),
            ...(excerpt && range ? { selection: { from: range.start, to: range.end } } : {}),
          },
        }),
      );
      setStatus(
        result._tag === "Failure"
          ? "unknown"
          : result.value.outcome.kind === "success"
            ? "accepted"
            : result.value.outcome.error._tag === "unknown_outcome"
              ? "unknown"
              : "rejected",
      );
    } catch {
      setStatus("unknown");
    }
  }

  if (status !== "ready")
    return (
      <p role="status" className="mt-3 text-xs">
        {status === "sending" ? (
          <T>Sending question…</T>
        ) : status === "accepted" ? (
          <T>Question accepted. Check the Bot’s Main conversation.</T>
        ) : status === "changed" ? (
          <T>Selection changed. Refresh to review it again.</T>
        ) : status === "rejected" ? (
          <T>Question declined. Check access and reload the file.</T>
        ) : (
          <T>Delivery unknown. Check Main before sending again.</T>
        )}
      </p>
    );
  if (projection.status !== "ready")
    return (
      <p className="mt-2 text-xs">
        <T>Bot access unavailable</T>
      </p>
    );
  if (!bots.length)
    return (
      <p className="mt-2 text-xs">
        <T>Grant a Bot access to this project to ask about the file.</T>
      </p>
    );
  if (revision.byteSize > 1024 * 1024)
    return (
      <p className="mt-2 text-xs">
        <T>Only files up to 1 MiB can be shared.</T>
      </p>
    );
  return (
    <section className="mt-3 grid gap-2 text-xs" aria-label={gt("Ask about this file")}>
      <strong>
        <T>Why does this file have an error?</T>
      </strong>
      <select
        aria-label={gt("Ask a Bot")}
        value={recipient}
        onChange={(event) => {
          setRecipient(event.currentTarget.value);
          setProvider(undefined);
          setName(false);
          setCheck(false);
          setExcerpt(false);
          setTranslate(false);
        }}
        className="min-w-0 max-w-full"
      >
        <option value="">{gt("Choose a Bot with project access")}</option>
        {bots.map((item) => (
          <option key={item.botId} value={item.botId}>
            {item.name}
          </option>
        ))}
      </select>
      <p className="text-(--ex-text-muted)">
        <T>Share once with this Bot. No file tools or monitoring.</T>
      </p>
      <label className="flex items-center gap-2">
        <Checkbox checked={name} onCheckedChange={setName} />
        <T>File name</T>
      </label>
      {range && size > 0 && size <= 4096 ? (
        <label className="flex items-center gap-2">
          <Checkbox
            checked={excerpt}
            onCheckedChange={(value) => {
              setExcerpt(value);
              setTranslate(false);
            }}
          />
          <T>Selected text ({size})</T>
        </label>
      ) : (
        <p className="text-(--ex-text-muted)">
          <T>Select up to 4,096 characters in source view to share an excerpt.</T>
        </p>
      )}
      {excerpt && (
        <label className="flex items-center gap-2">
          <Checkbox
            checked={translate}
            onCheckedChange={(value) => {
              setTranslate(value);
              setProvider(undefined);
              if (value) void loadExtractors();
            }}
          />
          <T>
            Extract Markdown headings and translate known error terms into Chinese locally. Other
            words stay unchanged.
          </T>
        </label>
      )}
      {excerpt && translate && bot && (
        <label className="grid gap-1">
          <T>Selection extractor</T>
          <select
            className="min-w-0 max-w-full"
            value={provider?.digest ?? ""}
            onChange={(event) => {
              const item = catalog?.find(
                (entry) => entry.installedDigest === event.currentTarget.value,
              );
              setProvider(
                item?.installedDigest
                  ? { id: item.id, revision: item.revision, digest: item.installedDigest }
                  : undefined,
              );
            }}
          >
            <option value="">{gt("Built-in Markdown")}</option>
            {catalog?.map((entry) => {
              const selected = entry.releases.find(
                (release) => !release.withdrawn && release.digest === entry.installedDigest,
              );
              return selected && entry.enabled && entry.botIds.includes(bot.botId) ? (
                <option key={entry.id} value={selected.digest}>
                  {selected.title} · {entry.id} · {selected.version}
                </option>
              ) : null;
            })}
          </select>
          {catalog === null && <T>Installed extensions unavailable</T>}
        </label>
      )}
      {diagnostics ? (
        <label className="flex items-center gap-2">
          <Checkbox checked={check} onCheckedChange={setCheck} />
          <T>JSON syntax check</T>
        </label>
      ) : (
        <p className="text-(--ex-text-muted)">
          <T>No diagnostic source for this file.</T>
        </p>
      )}
      <Button size="compact" disabled={!canAsk} onClick={() => void ask()}>
        <T>Ask in Main</T>
      </Button>
    </section>
  );
}
