import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import type { MatterCard, MatterText } from "@exodus/contracts/work";
import { T, useGT } from "gt-react";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useEnvironmentScope } from "~/environments/access";
import { newExodusRequestId } from "~/environments/exodus";
import { SpaceStoreContext } from "~/space/spaceStore";
import { useStableCallback } from "~/ui/hooks/useStableCallback";
import { BookOpen, Check, SidebarSimple } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Textarea } from "~/ui/primitives/textarea";
import {
  type MatterChangeFailure,
  type Receipt,
  type OpenMatter,
  useMatterChange,
  useMatterRead,
} from "./matterQueries";
import { MatterWash } from "./MatterWash";
import "./matter.css";

export { useMatterRead };

interface Timeline {
  environmentId: EnvironmentId;
  canEdit: boolean;
  bySource: Map<string, Receipt[]>;
}
const Matters = createContext<Timeline | null>(null);

const EMPTY_RECEIPTS_BY_SOURCE = new Map<string, Receipt[]>();

function buildReceiptsBySource(items: readonly Receipt[] | null): Map<string, Receipt[]> {
  if (!items || items.length === 0) return EMPTY_RECEIPTS_BY_SOURCE;
  const bySource = new Map<string, Receipt[]>();
  for (const receipt of items) {
    const key = receipt.source.sourceId;
    const group = bySource.get(key) ?? [];
    group.push(receipt);
    bySource.set(key, group);
  }
  return bySource;
}

export function MatterTimeline({
  environmentId,
  sources,
  children,
  active,
}: {
  environmentId: EnvironmentId;
  sources: readonly SourceRevisionRef[];
  children: ReactNode;
  active: boolean;
}) {
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const query = useMatterRead(
    environmentId,
    active && read && sources.length ? { action: "receipts", sources } : null,
  );
  const receiptItems = !query.error && query.data?.kind === "receipts" ? query.data.items : null;
  const bySource = buildReceiptsBySource(receiptItems);
  const contextValue = read && active ? { environmentId, canEdit: operate, bySource } : null;
  return <Matters.Provider value={contextValue}>{children}</Matters.Provider>;
}

export function MatterMessage({
  source,
  text,
  selected = false,
}: {
  source: SourceRevisionRef;
  text: string;
  selected?: boolean;
}) {
  const timeline = useContext(Matters);
  const store = useContext(SpaceStoreContext);
  const gt = useGT();
  const [creating, setCreating] = useState(false);
  if (!timeline) return null;
  const receipts =
    timeline.bySource.get(source.sourceId)?.filter((r) => r.source.revision === source.revision) ??
    [];
  const open = (matterId: string) => store.addViewToResources({ kind: "matter", matterId });
  return (
    <>
      {receipts.map((r) =>
        r.version === 1 ? (
          <button
            key={r.matterId}
            type="button"
            data-slot="matter-paper"
            aria-label={gt("Open matter · {title}", { title: r.title })}
            onClick={() => open(r.matterId)}
          >
            <span data-slot="matter-face">
              <MatterWash id={r.matterId} />
              <SidebarSimple size={17} aria-hidden />
              <strong>{r.title}</strong>
              {r.goal && <span>{r.goal}</span>}
              {r.next && <small>{r.next}</small>}
            </span>
          </button>
        ) : (
          <button
            key={r.matterId}
            type="button"
            data-slot="matter-link"
            onClick={() => open(r.matterId)}
          >
            <Check size={14} />
            {gt("Updated · {title}", { title: r.title })}
          </button>
        ),
      )}
      {timeline.canEdit &&
        (creating ? (
          <OrganizeMessage
            environmentId={timeline.environmentId}
            source={source}
            text={text}
            onClose={() => setCreating(false)}
            onOpen={open}
          />
        ) : (
          !receipts.length && (
            <div data-slot="matter-start" data-selected={selected}>
              <Button
                size="icon-sm"
                variant="ghost-muted"
                aria-label={gt("Organize as a matter")}
                title={gt("Organize as a matter")}
                onClick={() => setCreating(true)}
              >
                <BookOpen size={15} />
              </Button>
            </div>
          )
        ))}
    </>
  );
}

interface OrganizeProps {
  environmentId: EnvironmentId;
  source: SourceRevisionRef;
  text: string;
  additional?: readonly { source: SourceRevisionRef; text: string }[];
  onInvalidated?: () => void;
  onClose: () => void;
  onOpen: (matterId: string) => boolean;
}
export function OrganizeMessage(props: OrganizeProps) {
  const sources = [props.source, ...(props.additional ?? []).map((message) => message.source)];
  return <Organizer key={JSON.stringify([props.environmentId, sources])} {...props} />;
}

function Organizer(props: OrganizeProps) {
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const multiple = !!props.additional?.length;
  const list = useMatterRead(
    props.environmentId,
    multiple ? null : { action: "list", history: false },
  );
  const choices =
    !list.error && !list.isPending && list.data?.kind === "list" ? list.data.items : [];
  return (
    <div data-slot="matter-organize">
      <header>
        <strong>
          <T>Organize as a matter</T>
        </strong>
        <Button size="compact" variant="ghost-muted" disabled={busy} onClick={props.onClose}>
          <T>Cancel</T>
        </Button>
      </header>
      {multiple ? (
        <ol className="max-h-48 list-inside list-decimal overflow-auto whitespace-pre-wrap">
          <li>
            <strong>
              <T>Matter card here</T>
            </strong>
            <p>{props.text}</p>
          </li>
          {props.additional?.map(({ source, text }) => (
            <li key={JSON.stringify(source)}>{text}</li>
          ))}
        </ol>
      ) : (
        choices.length > 0 && (
          <MatterChoices choices={choices} target={target} busy={busy} onChoose={setTarget} />
        )
      )}
      {target && (
        <Button
          size="compact"
          variant="ghost-muted"
          disabled={busy}
          onClick={() => setTarget(null)}
        >
          <T>New matter</T>
        </Button>
      )}
      <Proposal
        key={JSON.stringify(target)}
        {...props}
        target={target}
        busy={busy}
        setBusy={setBusy}
      />
    </div>
  );
}

interface Submission {
  failure: MatterChangeFailure;
  retired: boolean;
}

function Proposal({
  environmentId,
  source,
  additional = [],
  text: primaryText,
  onInvalidated,
  onClose,
  onOpen,
  target,
  busy,
  setBusy,
}: OrganizeProps & {
  target: string | null;
  busy: boolean;
  setBusy: (value: boolean) => void;
}) {
  const gt = useGT();
  const pending = useRef<Submission | null>(null);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Retire only this preview's UI callbacks. The admitted write must still settle.
  useLayoutEffect(
    () => () => {
      if (pending.current) pending.current.retired = true;
    },
    [],
  );
  const change = useMatterChange(environmentId, (reason) => {
    if (pending.current) pending.current.failure = reason;
  });
  const existing = useMatterRead(
    environmentId,
    target ? { action: "open", matterId: target } : null,
  );
  const base: OpenMatter | null =
    !existing.error &&
    !existing.isPending &&
    existing.data?.kind === "open" &&
    existing.data.card.matterId === target
      ? existing.data
      : null;
  // Only the reviewed version survives access invalidation, never a copy of the open projection.
  const [version, setVersion] = useState(base?.card.version);
  const [failure, setFailure] = useState<MatterChangeFailure | null>(null);
  const [requestId, setRequestId] = useState(newExodusRequestId);
  const text = additional.length ? "" : primaryText;
  const [title, setTitle] = useState(
    () =>
      text
        .trim()
        .split("\n")[0]
        ?.replace(/^#+\s*/, "")
        .slice(0, 48) ?? "",
  );
  const [note, setNote] = useState(() => {
    const full = text.trim();
    const [first, ...rest] = full.split("\n");
    return !target && first?.replace(/^#+\s*/, "") === title ? rest.join("\n").trim() : full;
  });
  const [decisions, setDecisions] = useState("");
  const [next, setNext] = useState("");
  if (target && !base) {
    return existing.error || existing.data?.kind === "unavailable" ? (
      <p role="alert">
        <T>Matter unavailable.</T>
        <Button size="compact" variant="ghost-muted" onClick={existing.refresh}>
          <T>Retry</T>
        </Button>
      </p>
    ) : (
      <T>Loading…</T>
    );
  }
  if (base && version === undefined) setVersion(base.card.version);
  const conflict = base && version !== base.card.version;
  const awaitingVersion = failure === "version_conflict" && !!base && !conflict;
  const progress = [base?.text.progress, note.trim()].filter(Boolean).join("\n\n");
  async function confirm() {
    if (busy || pending.current || conflict || awaitingVersion) return;
    const submission: Submission = { failure: "unknown", retired: false };
    pending.current = submission;
    setBusy(true);
    const proposal: MatterText = {
      title: title.trim(),
      goal: note.trim(),
      decisions: decisions.trim(),
      progress: "",
      next: next.trim(),
      questions: [],
    };
    const result = await change(
      base
        ? {
            action: "editText",
            requestId,
            matterId: base.card.matterId,
            expectedVersion: base.card.version,
            text: { ...base.text, progress },
            source,
          }
        : {
            action: "organize",
            requestId,
            draft: {
              text: proposal,
              sources: [source, ...additional.map((message) => message.source)],
              documentIds: [],
            },
          },
    );
    pending.current = null;
    // A parked Activity can resume the same organizer. Release its lock without navigating.
    setBusy(false);
    if (submission.retired) return;
    if (result) {
      onClose();
      onOpen(result.matterId);
    } else if (onInvalidated && submission.failure === "target_invalidated") {
      onInvalidated();
    } else {
      setFailure(submission.failure);
    }
  }
  return (
    <fieldset disabled={busy} onChange={() => setRequestId(newExodusRequestId())}>
      {!base && (
        <Input
          aria-label={gt("Matter title")}
          placeholder={gt("Matter title")}
          value={title}
          maxLength={512}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      <Textarea
        rows={3}
        aria-label={base ? gt("Progress") : gt("Goal")}
        placeholder={base ? gt("Progress") : gt("Goal")}
        maxLength={8192}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      {!base && (
        <Textarea
          rows={2}
          aria-label={gt("Decisions")}
          placeholder={gt("Decisions and constraints")}
          value={decisions}
          maxLength={8192}
          onChange={(e) => setDecisions(e.target.value)}
        />
      )}
      {!base && (
        <Input
          aria-label={gt("Next step")}
          placeholder={gt("Next step")}
          value={next}
          maxLength={8192}
          onChange={(e) => setNext(e.target.value)}
        />
      )}
      {progress.length > 8192 && (
        <p role="alert">
          <T>Shorten the progress note.</T>
        </p>
      )}
      {base && conflict ? (
        <div role="alert">
          <T>This matter changed. Review the latest progress before adding yours.</T>
          <p>{base.text.title}</p>
          <p className="whitespace-pre-wrap">{base.text.progress}</p>
          <Button
            size="compact"
            variant="ghost-muted"
            onClick={() => {
              setVersion(base.card.version);
              setRequestId(newExodusRequestId());
              setFailure(null);
            }}
          >
            <T>Use latest version</T>
          </Button>
        </div>
      ) : awaitingVersion ? (
        <div role="alert">
          <T>This matter changed. Refresh to review the latest version.</T>
          <Button size="compact" variant="ghost-muted" onClick={existing.refresh}>
            <T>Refresh</T>
          </Button>
        </div>
      ) : (
        failure && (
          <p role="alert">
            <T>Could not confirm the update. Check the latest version.</T>
          </p>
        )
      )}
      <footer>
        <Button
          size="compact"
          disabled={
            busy ||
            !!conflict ||
            awaitingVersion ||
            progress.length > 8192 ||
            (base ? !note.trim() : !title.trim())
          }
          onClick={() => void confirm()}
        >
          {base ? gt("Add progress") : gt("Create matter")}
        </Button>
      </footer>
    </fieldset>
  );
}

function MatterChoices({
  choices,
  target,
  busy,
  onChoose,
}: {
  choices: readonly MatterCard[];
  target: string | null;
  busy: boolean;
  onChoose: (id: string) => void;
}) {
  return (
    <details key={target} className="max-h-48 overflow-auto">
      <summary className="cursor-pointer wrap-anywhere">
        {choices.find((c) => c.matterId === target)?.title ?? <T>Add to an existing matter</T>}
      </summary>
      <div className="flex min-w-0 flex-col">
        {choices.map((c) => (
          <Button
            key={c.matterId}
            disabled={busy}
            size="sm-multiline"
            variant="ghost-muted"
            onClick={() => onChoose(c.matterId)}
          >
            <span className="min-w-0 wrap-anywhere">{c.title}</span>
          </Button>
        ))}
      </div>
    </details>
  );
}

export function MatterEvidenceActions({
  environmentId,
  source,
  enabled = true,
}: {
  environmentId: EnvironmentId;
  source: SourceRevisionRef;
  enabled?: boolean;
}) {
  const read = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const store = useContext(SpaceStoreContext);
  const canRead = enabled && read;
  const related = useMatterRead(
    environmentId,
    canRead ? { action: "evidenceMatters", source } : null,
  );
  const refreshRelated = useStableCallback(() => {
    if (canRead) related.refresh();
  });
  const [choosing, setChoosing] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<MatterChangeFailure | null>(null);
  const change = useMatterChange(environmentId, setFailure);
  const available =
    canRead && !related.error && !related.isPending && related.data?.kind === "evidenceMatters";
  const list = useMatterRead(
    environmentId,
    available && operate && choosing ? { action: "list", history: false } : null,
  );
  const choices =
    !list.error && !list.isPending && list.data?.kind === "list" ? list.data.items : [];
  const selected = choices.find((c) => c.matterId === target);

  function close() {
    setChoosing(false);
    setTarget(null);
    setFailure(null);
  }

  async function link() {
    if (!available || !operate || busy || !selected) return;
    setBusy(true);
    setFailure(null);
    const result = await change({
      action: "linkEvidence",
      source,
      matterId: selected.matterId,
      expectedVersion: selected.version,
      requestId: newExodusRequestId(),
    });
    setBusy(false);
    if (result) {
      close();
      refreshRelated();
    }
  }

  if (!canRead) return null;
  if (related.error) {
    return (
      <div role="alert">
        <T>Could not load related matters.</T>
        <Button size="compact" variant="ghost-muted" onClick={related.refresh}>
          <T>Retry</T>
        </Button>
      </div>
    );
  }
  if (related.isPending) {
    return (
      <p role="status">
        <T>Loading…</T>
      </p>
    );
  }
  if (related.data?.kind !== "evidenceMatters") return null;
  return (
    <section
      data-slot="matter-evidence"
      className="flex w-full min-w-0 flex-col gap-2 wrap-anywhere"
    >
      <strong>
        <T>Related matters</T>
      </strong>
      {related.data.items.length === 0 && <T>No linked matters.</T>}
      {related.data.items.map(({ matterId, title }) => (
        <Button
          key={matterId}
          size="sm-multiline"
          variant="ghost-muted"
          onClick={() => store.addViewToResources({ kind: "matter", matterId })}
        >
          <span className="min-w-0 wrap-anywhere">{title}</span>
        </Button>
      ))}
      {operate &&
        (choosing ? (
          <>
            {list.error || list.data?.kind === "unavailable" ? (
              <div role="alert">
                <T>Could not load matters.</T>
                <Button size="compact" variant="ghost-muted" onClick={list.refresh}>
                  <T>Retry</T>
                </Button>
              </div>
            ) : list.isPending || list.data?.kind !== "list" ? (
              <T>Loading…</T>
            ) : choices.length === 0 ? (
              <T>No active matters.</T>
            ) : (
              <MatterChoices
                choices={choices}
                target={target}
                busy={busy}
                onChoose={(id) => {
                  setTarget(id);
                  setFailure(null);
                }}
              />
            )}
            {failure && (
              <p role="alert">
                {failure === "version_conflict" ? (
                  <T>This matter changed. Review the latest selection and confirm again.</T>
                ) : failure === "target_invalidated" ? (
                  <T>
                    Check access to the source and matter. If the matter is full, remove an item
                    first.
                  </T>
                ) : (
                  <T>Link not confirmed. Check related matters before trying again.</T>
                )}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="compact" variant="ghost-muted" disabled={busy} onClick={close}>
                <T>Cancel</T>
              </Button>
              <Button size="compact" disabled={busy || !selected} onClick={() => void link()}>
                <T>Confirm link</T>
              </Button>
            </div>
          </>
        ) : (
          <Button size="compact" variant="secondary" onClick={() => setChoosing(true)}>
            <T>Link to a matter</T>
          </Button>
        ))}
    </section>
  );
}
