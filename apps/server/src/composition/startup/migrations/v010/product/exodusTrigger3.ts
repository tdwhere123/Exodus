// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const exodusTrigger3Ddl = [
  `CREATE TRIGGER exodus_message_search_insert
    AFTER INSERT ON exodus_messages
    WHEN new.streaming = 0 AND new.search_text IS NOT NULL
    BEGIN
      INSERT INTO exodus_message_search (rowid, text)
      VALUES (new.rowid, new.search_text);
    END`,
  `CREATE TRIGGER exodus_message_search_update
    AFTER UPDATE ON exodus_messages
    WHEN old.rowid IS NOT new.rowid
      OR old.streaming IS NOT new.streaming
      OR old.search_text IS NOT new.search_text
    BEGIN
      DELETE FROM exodus_message_search
      WHERE rowid = old.rowid AND old.streaming = 0 AND old.search_text IS NOT NULL;
      INSERT INTO exodus_message_search (rowid, text)
      SELECT new.rowid, new.search_text
      WHERE new.streaming = 0 AND new.search_text IS NOT NULL;
    END`,
  `CREATE TRIGGER exodus_message_search_delete
    AFTER DELETE ON exodus_messages
    WHEN old.streaming = 0 AND old.search_text IS NOT NULL
    BEGIN
      DELETE FROM exodus_message_search WHERE rowid = old.rowid;
    END`,
  `CREATE TRIGGER exodus_source_refs_assign_change_seq
    AFTER INSERT ON exodus_source_refs
    WHEN NEW.change_seq = 0
    BEGIN
      UPDATE exodus_source_change_counter SET next_seq = next_seq + 1 WHERE id = 1;
      UPDATE exodus_source_refs
      SET change_seq = (SELECT next_seq FROM exodus_source_change_counter WHERE id = 1),
          updated_at = CASE WHEN NEW.updated_at <> '' THEN NEW.updated_at ELSE NEW.created_at END
      WHERE source_id = NEW.source_id;
    END`,
  `CREATE TRIGGER exodus_source_refs_bump_change_seq
    AFTER UPDATE OF revision, digest, publication_status, metadata_json, deleted_at, updated_at
    ON exodus_source_refs
    WHEN NEW.change_seq = OLD.change_seq
    BEGIN
      UPDATE exodus_source_change_counter SET next_seq = next_seq + 1 WHERE id = 1;
      UPDATE exodus_source_refs
      SET change_seq = (SELECT next_seq FROM exodus_source_change_counter WHERE id = 1),
          updated_at = CASE
            WHEN NEW.updated_at <> OLD.updated_at AND NEW.updated_at <> '' THEN NEW.updated_at
            WHEN NEW.deleted_at IS NOT OLD.deleted_at AND NEW.deleted_at IS NOT NULL THEN NEW.deleted_at
            ELSE NEW.updated_at
          END
      WHERE source_id = NEW.source_id;
    END`,
  `CREATE TRIGGER exodus_work_items_preserve_invariants
    BEFORE UPDATE ON exodus_work_items
    WHEN NEW.work_item_id <> OLD.work_item_id
      OR NEW.origin_conversation_id IS NOT OLD.origin_conversation_id
      OR NEW.origin_binding_id IS NOT OLD.origin_binding_id
      OR NEW.origin_message_id IS NOT OLD.origin_message_id
      OR NEW.origin_initiator_kind <> OLD.origin_initiator_kind
      OR NEW.origin_initiator_bot_id IS NOT OLD.origin_initiator_bot_id
      OR NEW.origin_delivery_id IS NOT OLD.origin_delivery_id
      OR NEW.workflow_run_id IS NOT OLD.workflow_run_id
      OR NEW.workflow_step_name IS NOT OLD.workflow_step_name
      OR NEW.origin_audience_json <> OLD.origin_audience_json
      OR NEW.causal_depth <> OLD.causal_depth
      OR (OLD.causal_root_id IS NOT NULL AND NEW.causal_root_id IS NOT OLD.causal_root_id)
      OR NEW.target_environment_id <> OLD.target_environment_id
      OR NEW.remote_project_id IS NOT OLD.remote_project_id
      OR NEW.workspace_strategy <> OLD.workspace_strategy
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR (OLD.status IN ('cancelled', 'rejected') AND NEW.status <> OLD.status)
    BEGIN
      SELECT RAISE(ABORT, 'WorkItem origin, placement, causal lineage, and terminal states are immutable');
    END`,
];
