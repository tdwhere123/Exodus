import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import type { MatterText } from "@exodus/contracts/work";
import { T, useGT } from "gt-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { useEnvironmentScope } from "~/environments/access";
import { newExodusRequestId } from "~/environments/exodus";
import { SpaceStoreContext } from "~/space/spaceStore";
import { BookOpen, Check, SidebarSimple } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Textarea } from "~/ui/primitives/textarea";
import { type Receipt, type OpenMatter, useMatterChange, useMatterRead } from "./matterQueries";
import { MatterWash } from "./MatterWash";
import "./matter.css";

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
  onClose: () => void;
  onOpen: (matterId: string) => boolean;
}
export function OrganizeMessage(props: OrganizeProps) {
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const controls = { busy, setBusy };
  const list = useMatterRead(props.environmentId, { action: "list", history: false });
  const existing = useMatterRead(
    props.environmentId,
    target ? { action: "open", matterId: target } : null,
  );
  const choices = list.data?.kind === "list" ? list.data.items : [];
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
      {choices.length > 0 && (
        <details key={target}>
          <summary>
            {target ? (
              choices.find((c) => c.matterId === target)?.title
            ) : (
              <T>Add to an existing matter</T>
            )}
          </summary>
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
          {choices.map((c) => (
            <Button
              key={c.matterId}
              disabled={busy}
              size="compact"
              variant="ghost-muted"
              onClick={() => setTarget(c.matterId)}
            >
              {c.title}
            </Button>
          ))}
        </details>
      )}
      {!target ? (
        <Proposal key="new" {...props} {...controls} />
      ) : existing.data?.kind === "open" && existing.data.card.matterId === target ? (
        <Proposal key={target} {...props} {...controls} previous={existing.data} />
      ) : existing.error || existing.data?.kind === "unavailable" ? (
        <p role="alert">
          <T>Matter unavailable.</T>
        </p>
      ) : (
        <T>Loading…</T>
      )}
    </div>
  );
}

function Proposal({
  environmentId,
  source,
  text,
  onClose,
  onOpen,
  previous,
  busy,
  setBusy,
}: OrganizeProps & { previous?: OpenMatter; busy: boolean; setBusy: (value: boolean) => void }) {
  const gt = useGT();
  const change = useMatterChange(environmentId);
  const [base] = useState(previous);
  const [failed, setFailed] = useState(false);
  const [requestId, setRequestId] = useState(newExodusRequestId);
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
    return !base && first?.replace(/^#+\s*/, "") === title ? rest.join("\n").trim() : full;
  });
  const [next, setNext] = useState("");
  const progress = [base?.text.progress, note.trim()].filter(Boolean).join("\n\n");
  async function confirm() {
    if (busy) return;
    setBusy(true);
    const proposal: MatterText = {
      title: title.trim(),
      goal: note.trim(),
      decisions: "",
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
            draft: { text: proposal, sources: [source], documentIds: [] },
          },
    );
    setBusy(false);
    setFailed(!result);
    if (result) {
      onClose();
      onOpen(result.matterId);
    }
  }
  return (
    <fieldset disabled={busy} onChange={() => setRequestId(newExodusRequestId())}>
      {!base && (
        <Input
          aria-label={gt("Matter title")}
          value={title}
          maxLength={512}
          onChange={(e) => setTitle(e.target.value)}
        />
      )}
      <Textarea
        rows={3}
        aria-label={base ? gt("Progress") : gt("Goal")}
        maxLength={8192}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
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
      {failed && (
        <p role="alert">
          <T>Could not confirm the update. Check the latest version.</T>
        </p>
      )}
      <footer>
        <Button
          size="compact"
          disabled={busy || progress.length > 8192 || (base ? !note.trim() : !title.trim())}
          onClick={() => void confirm()}
        >
          {base ? gt("Add progress") : gt("Create matter")}
        </Button>
      </footer>
    </fieldset>
  );
}
