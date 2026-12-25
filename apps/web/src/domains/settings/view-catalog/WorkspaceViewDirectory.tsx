import { OfficialViewGuide } from "./OfficialViewGuide";
import { T, useGT, useMessages } from "gt-react";
import { useState, useSyncExternalStore } from "react";
import type { SpaceStore } from "~/space/spaceStore";
import { CaretRight, DotsThree, Plus } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { mapSpacesFromStore } from "../connected/settingsProjection";
import { createSpacesController } from "../connected/spacesController";
import {
  VIEW_PREVIEW_ORDER,
  ViewCatalogPreview,
  hasViewCatalogScreenshot,
} from "./ViewCatalogPreview";
import "./viewPluginCatalog.css";
import "./workspaceViewDirectory.css";

type View = ReturnType<typeof mapSpacesFromStore>["viewCapabilities"][number];
const order = new Map<string, number>(VIEW_PREVIEW_ORDER.map((id, index) => [id, index]));

function ViewMark({ store, id }: { readonly store: SpaceStore; readonly id: View["id"] }) {
  const Icon = store.registry.get(id)?.icon;
  return (
    <span data-view-mark={id} aria-hidden="true">
      {id === "git" ? (
        <svg viewBox="0 0 32 32" width="1.14em" height="1.14em" fill="none">
          <rect
            x="4.6"
            y="4.6"
            width="22.8"
            height="22.8"
            rx="3.1"
            transform="rotate(45 16 16)"
            fill="var(--ex-mark-git)"
          />
          <path d="m10 6 12 12m-7.5-7.5V23" stroke="var(--ex-reading-paper)" strokeWidth="2.1" />
          <g fill="var(--ex-reading-paper)">
            <circle cx="14.5" cy="10.5" r="2.6" />
            <circle cx="22.5" cy="18.5" r="2.6" />
            <circle cx="14.5" cy="23" r="2.6" />
          </g>
        </svg>
      ) : id === "file" ? (
        <svg viewBox="0 0 32 32" width="1.08em" height="1.08em">
          <path
            fill="var(--ex-mark-folder)"
            d="M1 8q0-3 3-3h7l3 3h14q3 0 3 3v13q0 3-3 3H4q-3 0-3-3Z"
          />
          <rect x="4" y="10" width="24" height="11" rx="2" fill="var(--ex-reading-paper)" />
          <rect x="1" y="12" width="30" height="15" rx="3" fill="var(--ex-mark-folder)" />
        </svg>
      ) : (
        Icon && <Icon size="1.05em" weight="duotone" />
      )}
    </span>
  );
}

function ViewDetails({
  store,
  view,
  onMonitoring,
}: {
  onMonitoring: (() => void) | undefined;
  readonly store: SpaceStore;
  readonly view: View;
}) {
  const [confirm, setConfirm] = useState(false);
  const controller = createSpacesController(store);
  return (
    <article data-official-view="">
      <header>
        <ViewMark store={store} id={view.id} />
        <div>
          <h2 tabIndex={-1} data-extension-detail-heading="">
            {view.name}
          </h2>
          <p>
            <T>Exodus · Workspace view</T>
          </p>
        </div>
        {view.enabled ? (
          <Button size="sm" variant="secondary" onClick={() => setConfirm(true)}>
            <T>Remove from workspace</T>
          </Button>
        ) : (
          <Button size="sm" onClick={() => controller.setViewEnabled(view.id, true)}>
            <Plus aria-hidden="true" size={14} />
            <T>Add view</T>
          </Button>
        )}
      </header>
      {confirm && view.enabled && (
        <div data-view-confirm="" role="group">
          <p>
            <T>
              Open views become resource cards in place. Adding the view again restores them. Saved
              layouts and Bot permissions stay unchanged.
            </T>
          </p>
          <Button size="xs" variant="ghost" onClick={() => setConfirm(false)}>
            <T>Cancel</T>
          </Button>
          <Button
            size="xs"
            variant="destructive"
            onClick={() => {
              controller.setViewEnabled(view.id, false);
              setConfirm(false);
            }}
          >
            <T>Confirm removal</T>
          </Button>
        </div>
      )}
      {hasViewCatalogScreenshot(view.id) && (
        <div data-view-picture="">
          <ViewCatalogPreview id={view.id} />
        </div>
      )}
      <p>{view.description}</p>
      <OfficialViewGuide id={view.id} />
      {view.id === "observation" && onMonitoring && (
        <Button size="sm" variant="secondary" onClick={onMonitoring}>
          <T>Set up environment monitoring</T>
        </Button>
      )}
      <div data-view-info="">
        <strong>
          <T>Availability</T>
        </strong>
        <p role="status">{view.enabled ? <T>Available in all spaces</T> : <T>Not added</T>}</p>
      </div>
      <div data-view-info="">
        <strong>
          <T>Bot access</T>
        </strong>
        <p>
          <T>Adding a view does not give Bots access to your projects.</T>
        </p>
      </div>
    </article>
  );
}

export function WorkspaceViewDirectory({
  store,
  selected,
  onMonitoring,
  installed,
  matches,
  compact,
  onBrowse,
  onOpen,
}: {
  readonly store: SpaceStore;
  readonly onMonitoring?: (() => void) | undefined;
  readonly selected?: string;
  readonly installed?: boolean;
  readonly matches?: (terms: readonly string[]) => boolean;
  readonly compact?: boolean;
  readonly onBrowse?: () => void;
  readonly onOpen?: (id: string, name: string) => void;
}) {
  const gt = useGT();
  const t = useMessages();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const views = mapSpacesFromStore(snapshot, store.registry, t).viewCapabilities;
  if (selected) {
    const view = views.find((v) => v.id === selected);
    return view ? (
      <ViewDetails onMonitoring={onMonitoring} view={view} store={store} />
    ) : (
      <p>
        <T>Extension unavailable</T>
      </p>
    );
  }
  const filtered = views
    .filter(
      (view) =>
        (!installed || view.enabled) &&
        (!matches || matches([view.name, view.id, view.description ?? "", gt("Views"), "Exodus"])),
    )
    .sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  if (!filtered.length) return null;
  return (
    <section data-market-group="">
      <h2>
        {onBrowse ? (
          <button
            type="button"
            onClick={onBrowse}
            aria-label={gt("Browse all views")}
            data-extension-origin="group:view"
          >
            {gt("Views")}
            <CaretRight size={14} aria-hidden="true" />
          </button>
        ) : (
          <T>Workspace views</T>
        )}
      </h2>
      <div data-market-grid="">
        {(compact ? filtered.slice(0, 6) : filtered).map((view) => (
          <button
            type="button"
            key={view.id}
            data-market-item=""
            data-extension-origin={"view:" + view.id}
            onClick={() => onOpen?.(view.id, view.name)}
          >
            <ViewMark store={store} id={view.id} />
            <span data-extension-item-copy="">
              <strong>{view.name}</strong>
              <span>{view.description}</span>
            </span>
            {view.enabled ? (
              <DotsThree size={18} aria-label={gt("Manage view")} />
            ) : (
              <Plus size={16} aria-label={gt("Add view")} />
            )}
          </button>
        ))}
      </div>
    </section>
  );
}
