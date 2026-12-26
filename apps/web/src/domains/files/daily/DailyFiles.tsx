import { createFileDraftSessions, type FileDraftAccess } from "@exodus/client-runtime/workspace";
import type { SourceRevisionRef } from "@exodus/contracts/source";
import type { BotId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { WorkbenchDocument, WorkbenchDocumentCommand } from "@exodus/contracts/workspace";
import { T, useGT, useLocale } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { PierreEntryIcon } from "~/ui/file-tree/PierreEntryIcon";
import {
  ArrowClockwise,
  ArrowSquareOut,
  Clock,
  Folder,
  FolderSimple,
  Layout,
  List,
  Plus,
  SidebarSimple,
  Star,
  BookOpen,
} from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { useSurfaceTheme } from "~/ui/useSurfaceTheme";
import { DailyDocument } from "./DailyDocument";
import type { AskForRevision, DocumentCommand, OpenDocument } from "./documentTypes";
import { MessageDocument, type Delivery } from "./MessageDocument";
import { formatBytes } from "~/ui/formatBytes";
import { DailyFileActions, type FileAction } from "./DailyFileActions";
import "./daily-files.css";

type Section = "edited" | "opened" | "all" | "favorites" | { botId: BotId };
type Partner = { botId: BotId; name: string; avatar?: string | null | undefined };
type Project = { id: ProjectId; title: string };
type Pins = { opened: string[]; favorites: string[] };
type Props = {
  initialBotId?: BotId | undefined;
  environmentId: EnvironmentId;
  visible: boolean;
  bots: readonly Partner[];
  projects: readonly Project[];
  canWrite: boolean;
  draftAccess: FileDraftAccess;
  execute: DocumentCommand;
  deliverySource?: SourceRevisionRef | undefined;
  ask?: AskForRevision;
  onProject: (id: ProjectId) => void;
};

function readPins(key: string): Pins {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      value &&
      typeof value === "object" &&
      "opened" in value &&
      "favorites" in value &&
      Array.isArray(value.opened) &&
      Array.isArray(value.favorites) &&
      [...value.opened, ...value.favorites].every((x) => typeof x === "string")
    )
      return { opened: value.opened, favorites: value.favorites };
  } catch {
    // Local navigation is optional. Documents and permissions always come from the Host.
  }
  return { opened: [], favorites: [] };
}

const documentDraft = createFileDraftSessions(
  (file: OpenDocument) => file.contents !== file.original,
);

export function DailyFiles({
  initialBotId,
  environmentId,
  visible,
  bots,
  projects,
  canWrite,
  draftAccess,
  execute,
  deliverySource,
  ask,
  onProject,
}: Props) {
  const gt = useGT();
  const locale = useLocale();
  const { attachTheme, theme } = useSurfaceTheme();
  const key = "exodus.daily-files." + environmentId;
  const [pins, setPins] = useState(() => readPins(key));
  const [section, setSection] = useState<Section>(
    initialBotId ? { botId: initialBotId } : "edited",
  );
  const [trash, setTrash] = useState(false);
  const [selection, setSelection] = useState<string[] | null>(null);
  const [sort, setSort] = useState<"time" | "size" | null>(null);
  const [documents, setDocuments] = useState<readonly WorkbenchDocument[] | null>(null);
  const [opened, setOpened] = useState<OpenDocument | null>(null);
  const [delivery, setDelivery] = useState<Delivery | null>(null);
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [rail, setRail] = useState<"auto" | "show" | "hide">("auto");
  const [covers, setCovers] = useState(true);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [today, setToday] = useState(() => new Date().toDateString());
  const root = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const draftSession = useRef<ReturnType<typeof documentDraft> | null>(null);
  const detach = useRef<(() => void) | null>(null);
  const latestRead = useRef<OpenDocument | null>(null);
  const [comparison, setComparison] = useState<OpenDocument | null>(null);
  const conflictText = gt("The file already exists or has changed. Your changes were not saved.");
  const dirty = opened !== null && opened.contents !== opened.original;
  const target =
    typeof section === "object" ? bots.find((b) => b.botId === section.botId) : bots[0];
  const sections = [
    { id: "edited", label: gt("Recently edited"), Icon: Clock },
    { id: "opened", label: gt("Recently opened"), Icon: BookOpen },
    { id: "all", label: gt("My documents"), Icon: Folder },
    { id: "favorites", label: gt("Favorites"), Icon: Star },
  ] as const;
  const heading =
    typeof section === "object"
      ? (target?.name ?? section.botId)
      : sections.find((s) => s.id === section)?.label;
  function remember(next: Pins) {
    setPins(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setMessage(gt("This file list is only available for this session."));
    }
  }
  function refresh(feedback = "") {
    const token = ++generation.current;
    void execute({ action: "list", includeTrash: true })
      .catch(() => null)
      .then((result) => {
        if (token !== generation.current) return;
        setSelection(null);
        if (result?.kind === "list") {
          setToday(new Date().toDateString());
          setDocuments(result.documents);
          setMessage(feedback);
        } else {
          setDocuments(null);
          setMessage(gt("Could not load documents."));
        }
      });
  }
  const load = useEffectEvent(() => refresh());
  const inDocument = opened !== null;
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- refresh host metadata when a parked view becomes visible, never read bodies in the background.
  useEffect(() => {
    if (!visible || inDocument) return;
    void load();
    return () => {
      generation.current++;
    };
  }, [visible, inDocument]);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- release the external draft subscription on unmount; a pending Host save may still rebase the retained draft.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      detach.current?.();
      detach.current = null;
      draftSession.current = null;
      latestRead.current = null;
    };
  }, []);

  function leaveDocument() {
    setDelivery(null);
    detach.current?.();
    detach.current = null;
    draftSession.current = null;
    latestRead.current = null;
    setComparison(null);
    setOpened(null);
  }

  async function compareWithCurrent() {
    const session = draftSession.current;
    const document = session?.current()?.document;
    if (!session || !document) return;
    const current = await execute({ action: "read", documentId: document.documentId }).catch(
      () => null,
    );
    if (
      current?.kind !== "read" ||
      current.contents === undefined ||
      !mounted.current ||
      session !== draftSession.current ||
      !session.current() ||
      current.document.documentId !== document.documentId
    )
      return;
    const comparison = { ...current, contents: current.contents, original: current.contents };
    latestRead.current = comparison;
    setComparison(comparison);
  }

  function choose(next: Section) {
    if (dirty || inFlight.current) return;
    setSection(next);
    setSelection(null);
    setTrash(false);
    setSort(null);
    setSearch("");
    setCreating(false);
    setTitle("");
    setRail("auto");
    leaveDocument();
  }
  async function change(input: WorkbenchDocumentCommand) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage("");
    setComparison(null);
    const scope = draftAccess.current();
    const saving = input.action === "edit" ? draftSession.current : null;
    const result = await execute(input).catch(() => null);
    inFlight.current = false;
    if (draftAccess.current() !== scope) {
      if (mounted.current) setBusy(false);
      return;
    }
    if (mounted.current) setBusy(false);
    if (!mounted.current && (saving === null || result?.kind !== "saved")) return;
    if (result?.kind === "conflict") {
      setMessage(conflictText);
      return;
    }
    if (!result || (result.kind !== "read" && result.kind !== "saved")) {
      setMessage(
        result?.kind === "missing"
          ? gt("File not found.")
          : result?.kind === "denied"
            ? gt("Access denied.")
            : result?.kind === "invalid"
              ? gt("Check the file name and contents.")
              : gt("Could not confirm the file operation."),
      );
      return;
    }
    const contents =
      result.kind === "read" ? result.contents : "contents" in input ? input.contents : undefined;
    if (contents === undefined) {
      setMessage(gt("Could not read the document."));
      return;
    }
    const { document, digest, mtimeNs } = result;
    const fresh = { document, digest, mtimeNs, contents, original: contents };
    if (saving) {
      const retained = saving.current();
      if (retained) {
        saving.set({ ...fresh, contents: retained.contents });
        if (mounted.current) latestRead.current = fresh;
      }
      return;
    }
    if (scope) {
      detach.current?.();
      const session = documentDraft(
        scope,
        JSON.stringify([environmentId, document.documentId]),
        fresh,
        draftAccess,
      );
      draftSession.current = session;
      latestRead.current = fresh;
      detach.current = session.attach(setOpened);
      const retained = session.current();
      if (retained && retained.contents !== retained.original) {
        if (digest !== retained.digest || mtimeNs !== retained.mtimeNs) setMessage(conflictText);
      } else {
        session.set(fresh);
      }
    } else {
      setOpened(fresh);
    }
    setCreating(false);
    setTitle("");
    setRail("auto");
    if (input.action !== "edit")
      remember({
        ...pins,
        opened: [
          document.documentId,
          ...pins.opened.filter((id) => id !== document.documentId),
        ].slice(0, 100),
      });
  }
  const owner = (d: WorkbenchDocument) =>
    bots.find((b) => b.botId === d.ownerBotId)?.name ?? d.ownerBotId;
  const ids = new Map((documents ?? []).map((d) => [d.documentId, d]));
  const matches = trash
    ? (documents ?? []).filter(
        (d) =>
          d.trashToken &&
          (typeof section !== "object" || (d.projectId === null && section.botId === d.ownerBotId)),
      )
    : (section === "opened"
        ? pins.opened.flatMap((id) => ids.get(id) ?? [])
        : (documents ?? []).filter((d) =>
            section === "favorites"
              ? pins.favorites.includes(d.documentId)
              : typeof section === "object"
                ? !d.projectId &&
                  (d.ownerBotId === section.botId || d.sharedWith.includes(section.botId))
                : section !== "all" || !d.projectId,
          )
      ).filter((d) => !d.trashToken);
  const filtered = matches.filter((d) =>
    [d.title, owner(d), d.folder].join(" ").toLowerCase().includes(search.trim().toLowerCase()),
  );
  if (sort === "size") filtered.sort((a, b) => (b.byteSize ?? -1) - (a.byteSize ?? -1));
  if (sort === "time") filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const featured = covers && !selection && !trash && !search.trim() ? filtered.slice(0, 3) : [];
  const selectable = (d: WorkbenchDocument) =>
    !d.projectId &&
    (d.byteSize !== null || !!d.missingFile || !!d.pendingMove) &&
    (!d.recoveryRequired || !!d.pendingMove) &&
    (typeof section !== "object" || d.ownerBotId === section.botId);
  const selected = filtered.filter((d) => selectable(d) && selection?.includes(d.documentId));
  async function run(action: FileAction, names?: ReadonlyMap<string, string>) {
    if (inFlight.current || !selected.length) return;
    inFlight.current = true;
    setBusy(true);
    const failed: string[] = [];
    for (const { documentId, title, trashToken } of selected) {
      const input: WorkbenchDocumentCommand =
        action === "export"
          ? { action: "read", documentId }
          : action === "forgetMissing"
            ? { action, documentId, title, trashToken: trashToken ?? null, confirmed: true }
            : action === "trash" || action === "resumeMove"
              ? { action, documentId }
              : action === "restore"
                ? {
                    action,
                    documentId,
                    trashToken: trashToken!,
                    name: names?.get(documentId)?.trim() ?? title,
                  }
                : { action, documentId, trashToken: trashToken!, confirmed: true };
      const result = await execute(input).catch(() => null);
      if (action === "export" && result?.kind === "read" && result.contents !== undefined) {
        const url = URL.createObjectURL(
          new Blob([result.contents], { type: "text/plain;charset=utf-8" }),
        );
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = title;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      } else if (result?.kind !== "ok") failed.push(title);
    }
    inFlight.current = false;
    setBusy(false);
    const feedback =
      failed.length && action === "restore"
        ? locale.startsWith("zh")
          ? gt("恢复未完成，请核对原件并选择未使用的名称。")
          : gt("Restore incomplete. Check the file and choose an unused name.")
        : failed.length
          ? gt("Could not confirm changes for {files}", { files: failed.join(", ") })
          : "";
    if (action === "export") setMessage(feedback);
    else refresh(feedback);
  }
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
  const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
  function row(d: WorkbenchDocument, card: boolean) {
    const when = new Date(d.updatedAt);
    const time = when.toDateString() === today ? clock.format(when) : date.format(when);
    const where = projects.find((p) => p.id === d.projectId)?.title ?? owner(d);
    const shared = typeof section === "object" && d.ownerBotId !== section.botId;
    const destinations = d.sharedWith.map((id) => bots.find((b) => b.botId === id)?.name ?? id);
    const info = [
      d.folder,
      shared ? gt("Shared by {name}", { name: owner(d) }) : where,
      destinations.length ? gt("Shared with {names}", { names: destinations.join(", ") }) : null,
      d.missingFile
        ? gt("File not found.")
        : d.byteSize == null
          ? gt("Unknown")
          : formatBytes(d.byteSize),
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <button
        type="button"
        key={d.documentId}
        data-slot={card ? "daily-cover" : "daily-row"}
        disabled={
          busy ||
          (!selection && (d.recoveryRequired || d.byteSize === null)) ||
          (selection !== null && !selectable(d)) ||
          (trash && !selection)
        }
        aria-pressed={selection?.includes(d.documentId)}
        onClick={() => {
          if (selection) {
            setSelection(
              selection.includes(d.documentId)
                ? selection.filter((id) => id !== d.documentId)
                : [...selection, d.documentId],
            );
          } else {
            setDelivery(null);
            void change({ action: "read", documentId: d.documentId });
          }
        }}
      >
        {card ? (
          <span data-slot="daily-art" aria-hidden="true" />
        ) : (
          <PierreEntryIcon pathValue={d.title} kind="file" theme={theme.appearance} />
        )}
        <strong>
          {selection && selectable(d) && (selection.includes(d.documentId) ? "✓ " : "○ ")}
          {d.title}
        </strong>
        <small>{info}</small>
        <time dateTime={d.updatedAt}>{d.recoveryRequired ? gt("Recovery required") : time}</time>
      </button>
    );
  }
  const toggle = (
    <Button
      size="icon-sm"
      variant="ghost-muted"
      aria-label={gt("Toggle file navigation")}
      onClick={() => {
        if (!root.current) return;
        const small =
          window.getComputedStyle(root.current).getPropertyValue("--daily-narrow").trim() === "1";
        setRail(rail === "show" || (rail === "auto" && !small) ? "hide" : "show");
      }}
    >
      <SidebarSimple size={16} />
    </Button>
  );
  return (
    <section ref={attachTheme} data-slot="daily-files">
      <div data-slot="daily-layout" data-rail={rail} ref={root}>
        <aside data-slot="daily-sidebar">
          <header>
            <strong>
              <T>Files</T>
            </strong>
            {toggle}
          </header>
          <nav aria-label={gt("Daily files")}>
            {sections.map(({ id, label, Icon }) => (
              <button
                key={id}
                disabled={dirty || busy}
                aria-pressed={section === id && !opened}
                onClick={() => choose(id)}
              >
                <Icon size={16} />
                {label}
              </button>
            ))}
            {bots.length > 0 && (
              <h3>
                <T>Companions</T>
              </h3>
            )}
            {bots.map((b) => (
              <button
                key={b.botId}
                disabled={dirty || busy}
                aria-pressed={typeof section === "object" && section.botId === b.botId && !opened}
                onClick={() => choose({ botId: b.botId })}
              >
                <NeighborAvatar decorative size={22} name={b.name} avatar={b.avatar ?? null} />
                <span>{b.name}</span>
              </button>
            ))}
            {projects.length > 0 && (
              <h3>
                <T>Projects</T>
              </h3>
            )}
            {projects.map((p) => (
              <button key={p.id} disabled={dirty || busy} onClick={() => onProject(p.id)}>
                <FolderSimple size={16} />
                <span>{p.title}</span>
                <ArrowSquareOut size={12} />
              </button>
            ))}
          </nav>
        </aside>
        {rail === "show" && (
          <button
            type="button"
            data-slot="daily-dismiss"
            aria-label={gt("Close navigation")}
            onClick={() => setRail("auto")}
          />
        )}
        <div data-slot="daily-content">
          {message && <p role="alert">{message}</p>}
          {opened ? (
            <DailyDocument
              key={opened.document.documentId}
              file={opened}
              bots={bots}
              ask={ask}
              execute={execute}
              delivery={delivery}
              onRefresh={() => change({ action: "read", documentId: opened.document.documentId })}
              canWrite={canWrite}
              busy={busy}
              compare={message === conflictText ? compareWithCurrent : undefined}
              latest={comparison?.contents}
              onUseLatest={
                comparison
                  ? () => {
                      const draft = draftSession.current?.current();
                      if (draft)
                        draftSession.current?.set({ ...comparison, contents: draft.contents });
                      setMessage("");
                      setComparison(null);
                    }
                  : undefined
              }
              onChange={(contents) => {
                const current = draftSession.current?.current();
                if (current) draftSession.current?.set({ ...current, contents });
              }}
              onDiscard={() => {
                draftSession.current?.set(
                  latestRead.current ?? { ...opened, contents: opened.original },
                );
                setMessage("");
                void change({ action: "read", documentId: opened.document.documentId });
              }}
              onBack={() => {
                leaveDocument();
                setMessage("");
              }}
              favorite={pins.favorites.includes(opened.document.documentId)}
              onFavorite={() => {
                const id = opened.document.documentId;
                remember({
                  ...pins,
                  favorites: pins.favorites.includes(id)
                    ? pins.favorites.filter((x) => x !== id)
                    : [id, ...pins.favorites],
                });
              }}
              onSave={() =>
                void change({
                  action: "edit",
                  documentId: opened.document.documentId,
                  expectedDigest: opened.digest,
                  expectedMtimeNs: opened.mtimeNs,
                  contents: opened.contents,
                })
              }
            />
          ) : (
            <>
              {visible && deliverySource && !trash && !selection && !creating && (
                <MessageDocument
                  source={deliverySource}
                  execute={execute}
                  bots={bots}
                  documents={documents ?? []}
                  canWrite={canWrite}
                  busy={busy}
                  onOpen={(documentId, original) => {
                    setDelivery(original);
                    void change({ action: "read", documentId });
                  }}
                  onCreate={(input) => {
                    setDelivery(null);
                    void change(input);
                  }}
                />
              )}
              <header>
                <div data-slot="daily-show">{toggle}</div>
                <h2>{heading}</h2>
                <div data-slot="daily-search">
                  <Input
                    size="compact"
                    type="search"
                    aria-label={gt("Find files")}
                    placeholder={gt("Find files")}
                    value={search}
                    onChange={(e) => {
                      setSelection(trash ? [] : null);
                      setSearch(e.currentTarget.value);
                    }}
                  />
                </div>
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={gt("Refresh")}
                  disabled={busy}
                  onClick={() => void refresh()}
                >
                  <ArrowClockwise size={15} />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={covers ? gt("List view") : gt("Cover view")}
                  onClick={() => setCovers(!covers)}
                >
                  {covers ? <List size={16} /> : <Layout size={16} />}
                </Button>
                {target && canWrite && !trash && (
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt("New document")}
                    aria-expanded={creating}
                    onClick={() => setCreating(!creating)}
                  >
                    <Plus size={16} />
                  </Button>
                )}
              </header>
              <div data-slot="daily-actions">
                <div data-slot="daily-sort-group">
                  <Button
                    variant="ghost"
                    size="compact"
                    aria-pressed={sort === "time"}
                    data-active={sort === "time" ? "" : undefined}
                    onClick={() => setSort("time")}
                  >
                    <T>Last edited</T>
                  </Button>
                  <Button
                    variant="ghost"
                    size="compact"
                    aria-pressed={sort === "size"}
                    data-active={sort === "size" ? "" : undefined}
                    onClick={() => setSort("size")}
                  >
                    <T>Size</T>
                  </Button>
                </div>
                <span data-slot="daily-actions-divider" aria-hidden="true" />
                <Button
                  variant="ghost"
                  size="compact"
                  disabled={busy}
                  aria-pressed={trash}
                  data-active={trash ? "" : undefined}
                  onClick={() => {
                    setTrash(!trash);
                    setSelection(null);
                    setCreating(false);
                    setSearch("");
                  }}
                >
                  <T>Trash</T>
                </Button>
                <Button
                  variant="ghost"
                  size="compact"
                  disabled={busy}
                  aria-pressed={!!selection}
                  data-active={selection ? "" : undefined}
                  onClick={() => setSelection(selection ? null : [])}
                >
                  {selection ? gt("Cancel") : gt("Select")}
                </Button>
                {selection && (
                  <DailyFileActions
                    selected={selected}
                    trash={trash}
                    busy={busy}
                    canWrite={canWrite}
                    run={(action, names) => void run(action, names)}
                  />
                )}
              </div>
              {creating && target && canWrite && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = title.trim();
                    if (name)
                      void change({
                        action: "create",
                        name: name.includes(".") ? name : name + ".md",
                        botId: target.botId,
                        contents: "",
                      });
                  }}
                >
                  <span>
                    <Folder size={14} />
                    {target.name}
                  </span>
                  <Input
                    size="compact"
                    aria-label={gt("Document name")}
                    value={title}
                    placeholder={gt("Document name")}
                    onChange={(e) => setTitle(e.currentTarget.value)}
                  />
                  <Button size="compact" type="submit" disabled={!title.trim() || busy}>
                    <T>Create</T>
                  </Button>
                </form>
              )}
              <div data-slot="daily-scroll">
                {documents === null ? (
                  !message && (
                    <p role="status">
                      <T>Loading files…</T>
                    </p>
                  )
                ) : !filtered.length ? (
                  <p role="status">
                    {search.trim()
                      ? gt("No files match this filter.")
                      : gt("No documents here yet.")}
                  </p>
                ) : (
                  <>
                    {featured.length > 0 && (
                      <div data-slot="daily-covers">{featured.map((d) => row(d, true))}</div>
                    )}
                    {filtered.length > featured.length && (
                      <div data-slot="daily-list">
                        <h3>
                          <T>Files</T>
                          <span>
                            <T>Last edited</T>
                          </span>
                        </h3>
                        {filtered.slice(featured.length).map((d) => row(d, false))}
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
