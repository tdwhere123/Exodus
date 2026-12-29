import { makeMainSendEnvelope, selectMainSendTarget } from "@exodus/client-runtime/conversation";
import { useAtomValue } from "@effect/atom-react";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import type { CurrentFileRequest } from "@exodus/contracts/observation";
import { MainSendResult } from "@exodus/contracts/conversation";
import type { EditorMaterialSummaryInput } from "@exodus/contracts/execution";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import { connectionAtomRuntime } from "~/connection/runtime";
import { documentNavigationQuery } from "~/domains/environment/observation/observationQueries";
import { useEnvironmentQuery } from "~/rpc/environmentQuery";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { Var, T, useGT } from "gt-react";
import { useRef, useState } from "react";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";
import { Checkbox } from "~/ui/primitives/checkbox";
import type { CodeEditorSelection } from "../editingTypes";
import { EditorMaterialSummary } from "./EditorMaterialSummary";

const decodeSendResult = Schema.decodeUnknownOption(MainSendResult);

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
  const projection = useExodusDomainProjection(environmentId, [
    "bots",
    "grants",
    "conversations",
    "currentBindings",
  ]);
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const [recipient, setRecipient] = useState<ReturnType<typeof selectMainSendTarget>>();
  const [name, setName] = useState(false);
  const [excerpt, setExcerpt] = useState(false);
  const [translate, setTranslate] = useState(false);
  // An empty or stale tool choice must never fall back to sharing the original selection.
  const [toolKey, setToolKey] = useState<string | null>(null);
  const [providerKey, setProviderKey] = useState("");
  function chooseTool(key: string | null) {
    setToolKey(key);
    setProviderKey("");
    setTranslate(false);
  }
  const [check, setCheck] = useState(false);
  const busy = useRef(false);
  const [accepted, setAccepted] = useState<EditorMaterialSummaryInput | null>(null);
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
  const bot = bots.find((item) => item.botId === recipient?.botId);
  const generation = useAtomValue(
    environmentSessionGenerationAtom(connectionAtomRuntime, environmentId),
  );
  const query = useEnvironmentQuery(
    toolKey !== null && bot && generation && projection.status === "ready" && status === "ready"
      ? documentNavigationQuery({ environmentId, input: { environmentId, generation } })
      : null,
  );
  const catalog = query.isSuccess && query.data?.kind === "catalog" ? query.data.extensions : null;
  const tools =
    catalog?.flatMap((entry) => {
      if (!bot || !entry.enabled || !entry.botIds.includes(bot.botId)) return [];
      const release = entry.releases.find(
        (item) => !item.withdrawn && item.digest === entry.installedDigest,
      );
      if (!release) return [];
      const pin = { id: entry.id, revision: entry.revision, digest: release.digest };
      return [
        {
          pin,
          release,
          key: JSON.stringify([environmentId, generation, pin]),
          label: `${release.title} · ${entry.id} · ${release.version}`,
        },
      ];
    }) ?? [];
  const tool = tools.find((item) => item.key === toolKey);
  const requires = tool?.release.requires;
  const providers = requires
    ? tools.filter(
        ({ release }) =>
          !release.requires &&
          release.provides.name === requires.name &&
          release.provides.major === requires.major,
      )
    : [];
  const provider = providers.find((item) => item.key === providerKey);
  const service = tool?.release.provides;
  const canTranslate =
    toolKey === null ||
    (service?.name === "document.extract" &&
      service.major === 1 &&
      !(requires?.name === "document.translate" && requires.major === 1));
  const canAsk =
    bot &&
    (excerpt
      ? size > 0 &&
        size <= 4096 &&
        (!translate || canTranslate) &&
        (toolKey === null || (tool && (!requires || provider)))
      : name || (check && diagnostics));
  async function ask() {
    if (!canAsk || !recipient || busy.current) return;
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
          ...recipient,
          text: gt(
            "Help me understand why this file has an error. Use only the material shared with this question.",
          ),
          editorDisclosure: {
            ...target,
            revision,
            includeName: name,
            diagnostics: check && diagnostics,
            ...(excerpt && translate ? { translateSelection: true as const } : {}),
            ...(excerpt && tool ? { extractor: tool.pin } : {}),
            ...(excerpt && provider ? { provider: provider.pin } : {}),
            ...(excerpt && range ? { selection: { from: range.start, to: range.end } } : {}),
          },
        }),
      );
      if (result._tag === "Success" && result.value.outcome.kind === "success") {
        const decoded = decodeSendResult(result.value.outcome.value);
        if (Option.isSome(decoded))
          setAccepted({ threadId: decoded.value.threadId, messageId: decoded.value.messageId });
      }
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
      <div className="mt-3 text-xs">
        <p role="status">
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
        {accepted && <EditorMaterialSummary environmentId={environmentId} input={accepted} />}
      </div>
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
        value={recipient?.botId ?? ""}
        onChange={(event) => {
          const selected = bots.find((item) => item.botId === event.currentTarget.value);
          setRecipient(
            selected ? selectMainSendTarget(projection.state, selected.botId) : undefined,
          );
          chooseTool(null);
          setName(false);
          setCheck(false);
          setExcerpt(false);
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
        <T>Share once. This request gives the Bot no file tools or monitoring access.</T>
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
              chooseTool(null);
            }}
          />
          <T>
            Selected text (<Var>{size}</Var>)
          </T>
        </label>
      ) : (
        <p className="text-(--ex-text-muted)">
          <T>Select up to 4,096 characters in source view to share an excerpt.</T>
        </p>
      )}
      {excerpt && bot && (
        <label className="flex items-center gap-2">
          <Checkbox
            checked={toolKey !== null}
            onCheckedChange={(checked) => chooseTool(checked ? "" : null)}
          />
          <T>Use an installed selection tool</T>
        </label>
      )}
      {excerpt && bot && toolKey !== null && (
        <>
          <label className="grid min-w-0 gap-1">
            <T>Selection tool</T>
            <select
              className="min-w-0 max-w-full"
              value={tool?.key ?? ""}
              onChange={(event) => chooseTool(event.currentTarget.value)}
            >
              <option value="">{gt("Choose an authorized tool")}</option>
              {tools.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          {!catalog ? (
            <p role="status">
              {query.isPending ? <T>Loading tools…</T> : <T>Installed extensions unavailable</T>}
            </p>
          ) : toolKey && !tool ? (
            <p role="status">
              <T>The chosen tool changed or lost access. Choose again.</T>
            </p>
          ) : !tools.length ? (
            <p role="status">
              <T>No enabled tools authorized for this Bot.</T>
            </p>
          ) : null}
          {requires && (
            <>
              <label className="grid min-w-0 gap-1">
                <T>Input provider</T>
                <select
                  className="min-w-0 max-w-full"
                  value={provider?.key ?? ""}
                  onChange={(event) => setProviderKey(event.currentTarget.value)}
                >
                  <option value="">{gt("Choose a provider")}</option>
                  {providers.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </label>
              {!providers.length ? (
                <p role="status">
                  <T>
                    This Bot needs an authorized direct provider for <Var>{requires.name}</Var> v
                    <Var>{requires.major}</Var>.
                  </T>
                </p>
              ) : providerKey && !provider ? (
                <p role="status">
                  <T>The provider changed or lost access. Choose again.</T>
                </p>
              ) : null}
            </>
          )}
          {tool && (
            <p className="text-(--ex-text-muted)">
              {requires ? (
                <T>
                  The provider reads your selection and passes its output to the tool. Only the
                  result goes to the Bot.
                </T>
              ) : (
                <T>The tool reads your selection. Only the result goes to the Bot.</T>
              )}
            </p>
          )}
        </>
      )}
      {excerpt && canTranslate && (
        <label className="flex items-center gap-2">
          <Checkbox checked={translate} onCheckedChange={setTranslate} />
          {tool ? (
            <T>Translate known error terms in the result into Chinese locally.</T>
          ) : (
            <T>
              Extract Markdown headings and translate known error terms into Chinese locally. Other
              words stay unchanged.
            </T>
          )}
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
