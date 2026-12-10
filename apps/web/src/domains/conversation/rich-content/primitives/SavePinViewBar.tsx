import type { RichAnyView } from "@exodus/client-runtime/content";
import type { RichViewId } from "@exodus/contracts/content";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { Check, PencilSimple, PushPin, Star } from "~/ui/icons";
import { Badge } from "~/ui/primitives/badge";
import { Input } from "~/ui/primitives/input";

export interface RichViewSaveInput {
  readonly viewId: RichViewId;
  readonly savedName?: string | null | undefined;
  readonly pinned?: boolean | undefined;
  readonly reusable?: boolean | undefined;
}

export type SaveRichView = (input: RichViewSaveInput) => boolean | Promise<boolean>;

export function SavePinViewBar({
  view,
  onSaveView,
  onReuseView,
}: {
  readonly view: RichAnyView;
  readonly onSaveView?: SaveRichView | undefined;
  readonly onReuseView?: ((viewId: RichViewId) => void | Promise<unknown>) | undefined;
}) {
  const gt = useGT();
  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState(view.savedName ?? view.title ?? "");
  const [reusableDraft, setReusableDraft] = useState(view.reusable);
  const inFlight = useRef(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "failed">("idle");

  async function submit(input: RichViewSaveInput, closeOnSuccess: boolean) {
    if (onSaveView === undefined || inFlight.current) return;
    inFlight.current = true;
    setSaveState("saving");
    try {
      if (!(await onSaveView(input))) {
        setSaveState("failed");
        return;
      }
      if (closeOnSuccess) setEditing(false);
      setSaveState("idle");
    } catch {
      setSaveState("failed");
    } finally {
      inFlight.current = false;
    }
  }

  const saving = saveState === "saving";

  if (onSaveView === undefined && onReuseView === undefined && !view.pinned && !view.savedName) {
    return null;
  }

  return (
    <div data-slot="rich-view-toolbar">
      <div data-slot="rich-view-badges">
        {view.savedName && (
          <Badge variant="secondary" size="sm">
            {view.savedName}
          </Badge>
        )}
        {view.pinned && (
          <Badge variant="info" size="sm">
            {gt("Pinned")}
          </Badge>
        )}
        {view.reusable && (
          <Badge variant="secondary" size="sm">
            {gt("Reusable")}
          </Badge>
        )}
      </div>
      <div data-slot="rich-view-controls">
        {onSaveView !== undefined && (
          <>
            <button
              type="button"
              data-slot="rich-view-control-btn"
              data-active={view.pinned ? "true" : undefined}
              aria-pressed={view.pinned}
              aria-label={view.pinned ? gt("Unpin view") : gt("Pin view")}
              disabled={saving}
              onClick={() => void submit({ viewId: view.viewId, pinned: !view.pinned }, false)}
            >
              <PushPin aria-hidden="true" size={13} weight={view.pinned ? "fill" : "regular"} />
              <span>{view.pinned ? gt("Unpin") : gt("Pin")}</span>
            </button>
            <button
              type="button"
              data-slot="rich-view-control-btn"
              data-active={view.savedName !== null ? "true" : undefined}
              aria-expanded={editing}
              disabled={saving}
              onClick={() => {
                setSaveState("idle");
                setNameDraft(view.savedName ?? view.title ?? "");
                setReusableDraft(view.reusable);
                setEditing((prev) => !prev);
              }}
            >
              {view.savedName ? (
                <PencilSimple aria-hidden="true" size={13} />
              ) : (
                <Star aria-hidden="true" size={13} />
              )}
              <span>{view.savedName ? gt("Edit saved") : gt("Save view")}</span>
            </button>
          </>
        )}
        {onReuseView !== undefined && view.reusable && (
          <button
            type="button"
            data-slot="rich-view-control-btn"
            onClick={() => void onReuseView(view.viewId)}
          >
            <span>{gt("Reuse in conversation")}</span>
          </button>
        )}
      </div>
      {editing && onSaveView !== undefined && (
        <form
          data-slot="rich-save-popover"
          onSubmit={(event) => {
            event.preventDefault();
            const trimmed = nameDraft.trim();
            void submit(
              {
                viewId: view.viewId,
                savedName: trimmed.length > 0 ? trimmed : null,
                reusable: reusableDraft,
              },
              true,
            );
          }}
        >
          <Input
            value={nameDraft}
            disabled={saving}
            placeholder={gt("Saved view name…")}
            aria-label={gt("Saved view name")}
            onChange={(event) => setNameDraft(event.currentTarget.value)}
          />
          <label data-slot="rich-save-reusable-toggle">
            <input
              type="checkbox"
              checked={reusableDraft}
              disabled={saving}
              onChange={(event) => setReusableDraft(event.currentTarget.checked)}
            />
            <span>{gt("Allow cross-conversation reuse")}</span>
          </label>
          <button
            type="submit"
            data-slot="rich-view-control-btn"
            data-active="true"
            disabled={saving}
          >
            <Check aria-hidden="true" size={13} />
            <span>{saving ? gt("Saving...") : gt("Save")}</span>
          </button>
        </form>
      )}
      {saveState === "failed" && (
        <p role="alert" data-slot="rich-field-error">
          {gt("Could not save this view. Try again.")}
        </p>
      )}
    </div>
  );
}
