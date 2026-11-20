import type { NativeRuntime } from './native-runtime.ts'
import type { HostStore } from './store.ts'

export type RichUiRuntime = {
  readonly native: NativeRuntime
  readonly workspaceRoot: () => string | undefined
}

const runtimes = new WeakMap<HostStore, RichUiRuntime>()

export function attachRichUiRuntime(store: HostStore, runtime: RichUiRuntime): void {
  runtimes.set(store, runtime)
}

export function getRichUiRuntime(store: HostStore): RichUiRuntime | undefined {
  return runtimes.get(store)
}

export const RICH_UI_MIGRATION_SQL = `
  CREATE TABLE rich_ui_views (
    view_id TEXT PRIMARY KEY NOT NULL,
    dsh_session_id TEXT NOT NULL,
    binding_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    turn INTEGER,
    author_bot_id TEXT,
    work_item_id TEXT,
    route_binding_id TEXT NOT NULL,
    audience_json TEXT NOT NULL,
    action_schema_version INTEGER NOT NULL,
    anchor_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (dsh_session_id, call_id)
  );

  CREATE TABLE rich_ui_items (
    view_id TEXT NOT NULL REFERENCES rich_ui_views (view_id),
    item_id TEXT NOT NULL,
    ord INTEGER NOT NULL,
    key TEXT NOT NULL,
    type TEXT NOT NULL,
    component_version INTEGER NOT NULL,
    title TEXT,
    status TEXT NOT NULL,
    degraded_reason TEXT,
    params_json TEXT NOT NULL,
    fields_json TEXT,
    PRIMARY KEY (view_id, item_id),
    UNIQUE (view_id, key)
  );

  CREATE TABLE rich_ui_datasets (
    dataset_id TEXT PRIMARY KEY NOT NULL,
    view_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    source_kind TEXT NOT NULL,
    contained_path TEXT,
    inline_json TEXT,
    format TEXT,
    source_version TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (view_id, item_id) REFERENCES rich_ui_items (view_id, item_id)
  );

  CREATE TABLE rich_ui_actions (
    action_id TEXT PRIMARY KEY NOT NULL,
    view_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    payload_digest TEXT NOT NULL,
    request_id TEXT NOT NULL,
    routed_binding_id TEXT NOT NULL,
    audience_kind TEXT NOT NULL,
    state TEXT NOT NULL,
    receipt_ref TEXT,
    reason TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (view_id, item_id) REFERENCES rich_ui_items (view_id, item_id)
  );
`
