import { useAtomValue } from "@effect/atom-react";
import { environmentSessionGenerationAtom } from "@exodus/client-runtime/transport/rpc";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentAuthorizationError,
} from "@exodus/contracts/access";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { MatterText, MatterCard } from "@exodus/contracts/work";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { Activity, useContext, useLayoutEffect, useRef, useState } from "react";
import { connectionAtomRuntime } from "~/connection/runtime";
import { MarkdownHostContext } from "~/domains/conversation/markdown/pipeline/markdownHostContext";
import { useEnvironmentScope } from "~/environments/access";
import { usePrimaryEnvironmentId } from "~/environments/environments";
import { newExodusRequestId } from "~/environments/exodus";
import { projectEnvironment } from "~/environments/workspace/projects";
import { useAtomCommand } from "~/rpc/atomHooks";
import { SpaceStoreContext } from "~/space/spaceStore";
import type { ViewProps } from "~/space/viewRegistry";
import { ArrowClockwise, ChatCircle, File, PencilSimple, Check } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Textarea } from "~/ui/primitives/textarea";
import { MatterWash } from "./MatterWash";
import { MatterSourcePicker } from "./MatterSourcePicker";
import { MatterPartners, type PartnerSelection } from "./MatterPartners";
import { MatterEvidence } from "./MatterEvidence";
import { MatterDelegation, type Delegation } from "./MatterDelegation";
import { MatterWorkControl, useMatterStop } from "./MatterWorkControl";
import { MatterWorkResults, type ReviewFailure } from "./MatterWorkResults";
import { type OpenMatter, useMatterChange, useMatterRead } from "./matterQueries";
import "./matter.css";

const inactiveGeneration = Atom.make(0);
const isAuthorizationError = Schema.is(EnvironmentAuthorizationError);

export default function MatterResourceView({ resource, visible }: ViewProps<"matter">) {
  const environmentId = usePrimaryEnvironmentId();
  const generation = useAtomValue(
    environmentId === null
      ? inactiveGeneration
      : environmentSessionGenerationAtom(connectionAtomRuntime, environmentId),
  );
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const edit = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  if (!environmentId || !read)
    return (
      <div data-slot="matter-sheet">
        <p role="alert" className="p-4 text-xs text-(--ex-text-muted)">
          <T>Matter unavailable.</T>
        </p>
      </div>
    );
  return (
    <div data-slot="matter-sheet">
      <Activity mode={visible ? "visible" : "hidden"}>
        <MatterAccess
          key={JSON.stringify([environmentId, generation, resource.matterId, edit])}
          environmentId={environmentId}
          id={resource.matterId}
          canEdit={edit && visible}
        />
      </Activity>
    </div>
  );
}

interface ReaderProps {
  environmentId: EnvironmentId;
  id: string | undefined;
  canEdit: boolean;
}

function MatterAccess(props: ReaderProps) {
  const { environmentId, id } = props;
  const gt = useGT();
  const [history, setHistory] = useState(false);
  const [undone, setUndone] = useState(false);
  const query = useMatterRead(
    environmentId,
    id ? { action: "open", matterId: id } : { action: "list", history },
  );
  // A successful undo removes the matter, so its receipt outlives the detail.
  if (undone)
    return (
      <p role="status">
        <T>Organization undone. The original message is unchanged.</T>
      </p>
    );
  // A confirmed denial ends the lifetime of all drafts and outstanding callbacks.
  // Keep the same Reader through transient errors and refreshes.
  if (query.data?.kind === "unavailable" || isAuthorizationError(query.failure))
    return (
      <p role="alert">
        <T>Matter unavailable.</T>
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={gt("Refresh")}
          onClick={query.refresh}
        >
          <ArrowClockwise size={15} />
        </Button>
      </p>
    );
  return (
    <Reader
      {...props}
      query={query}
      history={history}
      setHistory={setHistory}
      onUndo={() => setUndone(true)}
    />
  );
}

function Reader({
  environmentId,
  id,
  canEdit,
  history,
  setHistory,
  onUndo,
  query,
}: ReaderProps & {
  history: boolean;
  setHistory: (history: boolean) => void;
  onUndo: () => void;
  query: ReturnType<typeof useMatterRead>;
}) {
  const store = useContext(SpaceStoreContext);
  const gt = useGT();
  const active = useRef(false);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- track Reader visibility and unmount synchronously so late Main replies cannot refresh the shared query after access loss or parking
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [reviewFailure, setReviewFailure] = useState<ReviewFailure | null>(null);
  const [draft, setDraft] = useState<{ version: number; text: MatterText } | null>(null);
  const [partner, setPartner] = useState<PartnerSelection | null>(null);
  const [delegation, setDelegation] = useState<Delegation | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revoked, setRevoked] = useState<{ botId: BotId; version: number } | null>(null);
  const change = useMatterChange(environmentId);
  const refresh = () => {
    if (active.current) query.refresh();
  };
  const stop = useMatterStop(environmentId, refresh);
  const latest =
    !query.isPending &&
    !query.error &&
    query.data?.kind === "open" &&
    query.data.card.matterId === id
      ? query.data
      : null;
  const text = draft?.text ?? latest?.text;
  const conflict = draft && latest && draft.version !== latest.card.version;
  async function save(action: "editText" | "paused" | "active" | "completed" | "undo") {
    if (!latest || !text || busy || !canEdit || conflict) return;
    const target = {
      matterId: latest.card.matterId,
      expectedVersion: latest.card.version,
      requestId: newExodusRequestId(),
    };
    setBusy(true);
    const result = await change(
      action === "editText"
        ? {
            ...target,
            action,
            text: {
              ...text,
              title: text.title.trim(),
              questions: text.questions.map((q) => q.trim()).filter(Boolean),
            },
          }
        : action === "undo"
          ? { ...target, action }
          : { ...target, action: "status", status: action },
    );
    setBusy(false);
    setFailed(!result);
    if (result) {
      setDraft(null);
      if (action === "undo") onUndo();
    }
  }
  const retry = (
    <Button
      size="icon-sm"
      variant="ghost-muted"
      aria-label={gt("Refresh")}
      disabled={busy || query.isPending}
      onClick={query.refresh}
    >
      <ArrowClockwise size={15} />
    </Button>
  );
  if (
    partner?.botId &&
    (!partner.draft || partner.draft.shared) &&
    latest &&
    !latest.shares.some((share) => share.botId === partner.botId)
  ) {
    setPartner(null);
  }
  const unavailable = (
    <p role="alert">
      <T>Matter unavailable.</T> {retry}
    </p>
  );
  const loading = (
    <p role="status">
      <T>Loading…</T>
    </p>
  );
  if (id === undefined) {
    const list =
      !query.error && !query.isPending && query.data?.kind === "list" ? query.data : null;
    const listStatus = query.error ? unavailable : loading;
    // A failed write refreshes this list. Keep the draft and its retry identity through that read.
    return (
      <>
        {list ? (
          <header>
            <strong>{history ? gt("Completed") : gt("Matters")}</strong>
            <Button variant="ghost-muted" size="compact" onClick={() => setHistory(!history)}>
              {history ? gt("Active") : gt("Completed")}
            </Button>
            {retry}
          </header>
        ) : (
          listStatus
        )}
        {list?.items.length === 0 && (
          <p>
            {history
              ? gt("No completed matters.")
              : gt("Choose a message in a conversation to start a matter.")}
          </p>
        )}
        {canEdit && !history && (
          <MatterSourcePicker environmentId={environmentId} listReady={list !== null} />
        )}
        {list?.items.map((card) => (
          <button
            type="button"
            data-slot="matter-entry"
            key={card.matterId}
            onClick={() => store.addViewToResources({ kind: "matter", matterId: card.matterId })}
          >
            <span>
              <MatterWash id={card.matterId} />
            </span>
            <strong>{card.title}</strong>
            {card.pendingSuggestions ? (
              <small>{gt("Suggestions · {count}", { count: card.pendingSuggestions })}</small>
            ) : (
              card.questions[0] && <small>{card.questions[0]}</small>
            )}
          </button>
        ))}
      </>
    );
  }
  if (query.error) return unavailable;
  if (!latest || !text) return loading;
  const { card } = latest;
  const fields = [
    ["goal", gt("Goal")],
    ["decisions", gt("Decisions")],
    ["progress", gt("Progress")],
    ["next", gt("Next step")],
  ] as const;
  const update = (patch: Partial<MatterText>) =>
    setDraft({ version: draft?.version ?? card.version, text: { ...text, ...patch } });
  const questionsValid =
    text.questions.length <= 32 && text.questions.every((q) => q.trim().length <= 512);
  return (
    <>
      <header>
        <span>
          {card.status === "completed"
            ? gt("Completed")
            : card.status === "paused"
              ? gt("Paused")
              : card.status === "ongoing"
                ? gt("Ongoing")
                : gt("Active")}
        </span>
        {draft ? (
          <>
            <Button
              variant="ghost-muted"
              size="compact"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setFailed(false);
              }}
            >
              <T>Cancel</T>
            </Button>
            <Button
              size="compact"
              disabled={busy || !canEdit || !text.title.trim() || !questionsValid || !!conflict}
              onClick={() => void save("editText")}
            >
              <T>Save</T>
            </Button>
          </>
        ) : (
          <>
            {retry}
            {canEdit && (
              <Button
                size="compact"
                variant="ghost-muted"
                disabled={busy}
                onClick={() => setDraft({ version: card.version, text })}
              >
                <PencilSimple size={14} />
                <T>Edit</T>
              </Button>
            )}
          </>
        )}
      </header>
      {(failed || conflict) && (
        <p role="alert">
          <T>Could not confirm the update. Check the latest version.</T> {draft && retry}
        </p>
      )}
      <article>
        <div data-slot="matter-intro">
          <MatterWash id={card.matterId} />
          {draft ? (
            <Input
              aria-label={gt("Matter title")}
              disabled={!canEdit || busy}
              maxLength={512}
              value={text.title}
              onChange={(e) => update({ title: e.target.value })}
            />
          ) : (
            <h1>{text.title}</h1>
          )}
        </div>
        {latest.workControl && (
          <MatterWorkControl control={latest.workControl} canEdit={canEdit} {...stop} />
        )}
        {draft && draft.text.decisions !== latest.text.decisions && (
          <small>
            <T>
              Changing decisions can block new actions. Use Stop work for work already in
              progress.
            </T>
          </small>
        )}
        {fields.map(([key, label]) =>
          draft ? (
            <label key={key}>
              {label}
              <Textarea
                rows={2}
                disabled={!canEdit || busy}
                maxLength={8192}
                value={text[key]}
                onChange={(e) => update({ [key]: e.target.value })}
              />
            </label>
          ) : (
            text[key].trim() && (
              <section key={key}>
                {key !== "goal" && <h2>{label}</h2>}
                <p>{text[key]}</p>
              </section>
            )
          ),
        )}
        {draft ? (
          <label>
            {gt("Open questions · one per line")}
            <Textarea
              rows={2}
              disabled={!canEdit || busy}
              value={text.questions.join("\n")}
              onChange={(e) => update({ questions: e.target.value.split("\n") })}
            />
          </label>
        ) : (
          text.questions.length > 0 && (
            <section>
              <h2>
                <T>Open questions</T>
              </h2>
              <p>{text.questions.join("\n")}</p>
            </section>
          )
        )}
        {!questionsValid && (
          <p role="alert">
            <T>Use up to 32 questions, 512 characters each.</T>
          </p>
        )}
        {!draft && (
          <MatterPartners
            selection={partner}
            onSelect={setPartner}
            environmentId={environmentId}
            matter={latest}
            revokedBotId={revoked?.version === latest.card.version ? revoked.botId : null}
            canEdit={canEdit}
            busy={busy}
            onChange={async (input) => {
              if (busy || !canEdit) return;
              setBusy(true);
              const result = await change({
                ...input,
                matterId: card.matterId,
                expectedVersion: card.version,
                requestId: newExodusRequestId(),
              });
              setBusy(false);
              setFailed(!result);
              if (result && (input.action !== "review" || !partner?.draft)) setPartner(null);
              if (input.action === "revoke" && result?.matterId === card.matterId) {
                setRevoked({ botId: input.botId, version: result.version });
              }
            }}
          />
        )}
        {!draft && canEdit && (delegation || latest.canRequestWork) && (
          <MatterDelegation
            environmentId={environmentId}
            matter={latest}
            state={delegation}
            onChange={setDelegation}
            busy={busy}
            onBusy={setBusy}
            refresh={refresh}
          />
        )}
        {!draft && (
          <MatterWorkResults
            failure={reviewFailure}
            onFailure={setReviewFailure}
            environmentId={environmentId}
            card={card}
            canEdit={canEdit}
            busy={busy}
            onBusy={setBusy}
          />
        )}
        {latest.evidence.length > 0 && (
          <MatterEvidence
            key={JSON.stringify(latest.evidence)}
            environmentId={environmentId}
            evidence={latest.evidence}
            canUnlink={canEdit && !draft}
            busy={busy}
            onUnlink={async (item) => {
              if (busy || !canEdit || draft) return;
              setBusy(true);
              const result = await change({
                action: "unlinkEvidence",
                matterId: latest.card.matterId,
                expectedVersion: latest.card.version,
                requestId: newExodusRequestId(),
                ...("source" in item
                  ? { source: item.source }
                  : { unavailableIndex: item.unavailableIndex }),
              });
              setBusy(false);
              setFailed(!result);
            }}
          />
        )}
        <References environmentId={environmentId} current={latest} />
        {!draft && canEdit && (
          <small>
            {card.status === "completed" || card.status === "paused"
              ? gt("Resuming does not restore previous collaboration or work requests.")
              : gt(
                  "Pausing or completing ends collaboration and blocks new actions. Work already dispatched may still finish.",
                )}
          </small>
        )}
      </article>
      {!draft && canEdit && (
        <footer>
          {card.version === 1 && (
            <Button
              size="compact"
              variant="ghost-muted"
              disabled={busy}
              onClick={() => void save("undo")}
            >
              <T>Undo organization</T>
            </Button>
          )}
          {card.status !== "completed" && (
            <Button
              variant="ghost-muted"
              size="compact"
              disabled={busy}
              onClick={() => void save(card.status === "paused" ? "active" : "paused")}
            >
              {card.status === "paused" ? gt("Resume matter") : gt("Pause matter")}
            </Button>
          )}
          <Button
            variant="ghost-muted"
            size="compact"
            disabled={busy}
            onClick={() => void save(card.status === "completed" ? "active" : "completed")}
          >
            <Check size={14} />
            {card.status === "completed" ? gt("Reopen") : gt("Mark complete")}
          </Button>
        </footer>
      )}
    </>
  );
}

function References({
  environmentId,
  current,
}: {
  environmentId: EnvironmentId;
  current: OpenMatter;
}) {
  const host = useContext(MarkdownHostContext);
  const gt = useGT();
  return (
    <>
      {current.card.outputs.map((doc) => (
        <LinkedDocument key={doc.documentId} environmentId={environmentId} doc={doc} />
      ))}
      {current.discussions.length > 0 && (
        <details>
          <summary>
            <T>Related conversations</T>
          </summary>
          {current.discussions.map(({ source, ...target }, index) => (
            <Button
              key={source.sourceId}
              disabled={!host?.onOpenHistoryLink}
              size="compact"
              variant="ghost-muted"
              onClick={() => host?.onOpenHistoryLink?.({ ...target, ...source })}
            >
              <ChatCircle size={14} />
              {gt("Original message {number}", { number: index + 1 })}
            </Button>
          ))}
        </details>
      )}
    </>
  );
}

function LinkedDocument({
  environmentId,
  doc,
}: {
  environmentId: EnvironmentId;
  doc: MatterCard["outputs"][number];
}) {
  const read = useAtomCommand(projectEnvironment.workbenchDocuments);
  const [body, setBody] = useState<string | null | undefined>(undefined);
  return (
    <details
      onToggle={async (e) => {
        const details = e.currentTarget;
        setBody(undefined);
        if (!details.open) return;
        const result = await read({
          environmentId,
          input: { action: "read", documentId: doc.documentId },
        });
        if (details.open)
          setBody(
            result._tag === "Success" && result.value.kind === "read"
              ? result.value.contents
              : null,
          );
      }}
    >
      <summary>
        <File size={15} /> {doc.title}
      </summary>
      {body === undefined ? (
        <T>Loading…</T>
      ) : body === null ? (
        <T>Could not read the document.</T>
      ) : (
        <p>{body}</p>
      )}
    </details>
  );
}
