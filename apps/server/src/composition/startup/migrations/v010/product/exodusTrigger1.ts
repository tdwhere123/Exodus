// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const exodusTrigger1Ddl = [
  `CREATE TRIGGER exodus_bots_preserve_deletion_barrier
    BEFORE UPDATE OF deletion_barrier_at, lifecycle ON exodus_bots
    WHEN OLD.deletion_barrier_at IS NOT NULL AND (
      NEW.deletion_barrier_at IS NOT OLD.deletion_barrier_at OR
      (OLD.lifecycle = 'deleted' AND NEW.lifecycle <> 'deleted')
    )
    BEGIN
      SELECT RAISE(ABORT, 'Bot deletion barrier cannot be reversed');
    END`,
  `CREATE TRIGGER exodus_bot_batches_preserve_provenance
    BEFORE UPDATE OF batch_request_id, initiator_kind, initiator_bot_id, initiator_binding_id, source_ref
      ON exodus_bot_batches
    WHEN NEW.batch_request_id <> OLD.batch_request_id
      OR NEW.initiator_kind <> OLD.initiator_kind
      OR NEW.initiator_bot_id IS NOT OLD.initiator_bot_id
      OR NEW.initiator_binding_id IS NOT OLD.initiator_binding_id
      OR NEW.source_ref IS NOT OLD.source_ref
    BEGIN
      SELECT RAISE(ABORT, 'Bot batch provenance is immutable');
    END`,
  `CREATE TRIGGER exodus_bot_batch_items_preserve_succeeded
    BEFORE UPDATE ON exodus_bot_batch_items
    WHEN OLD.status = 'succeeded' AND (
      NEW.status <> 'succeeded'
      OR NEW.bot_id IS NOT OLD.bot_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'Succeeded batch item cannot be reverted or reassigned');
    END`,
  `CREATE TRIGGER exodus_chapter_anchors_preserve_invariants
    BEFORE UPDATE ON exodus_chapter_anchors
    WHEN NEW.anchor_id <> OLD.anchor_id
      OR NEW.conversation_id <> OLD.conversation_id
      OR NEW.binding_id <> OLD.binding_id
      OR NEW.thread_id <> OLD.thread_id
      OR NEW.turn_item_id IS NOT OLD.turn_item_id
      OR NEW.kind <> OLD.kind
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL)
    BEGIN
      SELECT RAISE(ABORT, 'Chapter anchor identity, kind, and tombstone are immutable');
    END`,
  `CREATE TRIGGER exodus_compaction_records_immutable
    BEFORE UPDATE ON exodus_compaction_records
    WHEN NEW.compaction_id <> OLD.compaction_id
      OR NEW.conversation_id <> OLD.conversation_id
      OR NEW.binding_id <> OLD.binding_id
      OR NEW.thread_id <> OLD.thread_id
      OR NEW.pi_entry_id <> OLD.pi_entry_id
      OR NEW.created_at <> OLD.created_at
    BEGIN
      SELECT RAISE(ABORT, 'Compaction record identity and locator are immutable');
    END`,
  `CREATE TRIGGER exodus_rooms_verify_conversation
    BEFORE INSERT ON exodus_rooms
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_conversations
      WHERE conversation_id = NEW.conversation_id
        AND kind = 'room'
        AND room_id = NEW.room_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'Room must bind to a room conversation with matching room_id');
    END`,
  `CREATE TRIGGER exodus_rooms_preserve_invariants
    BEFORE UPDATE ON exodus_rooms
    WHEN NEW.room_id <> OLD.room_id
      OR NEW.conversation_id <> OLD.conversation_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.next_seq < OLD.next_seq
      OR NEW.revision < OLD.revision
      OR (NEW.coordinator_bot_id <> OLD.coordinator_bot_id AND NOT EXISTS (
        SELECT 1 FROM exodus_room_members
        WHERE room_id = NEW.room_id
          AND bot_id = NEW.coordinator_bot_id
          AND status = 'active'
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Room identity is immutable and coordinator must remain an active member');
    END`,
  `CREATE TRIGGER exodus_room_members_preserve_invariants
    BEFORE UPDATE ON exodus_room_members
    WHEN NEW.room_id <> OLD.room_id
      OR NEW.bot_id <> OLD.bot_id
      OR NEW.joined_at <> OLD.joined_at
      OR NEW.revision < OLD.revision
      OR (NEW.status = 'removed' AND EXISTS (
        SELECT 1 FROM exodus_rooms
        WHERE room_id = NEW.room_id AND coordinator_bot_id = NEW.bot_id
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Room member identity is immutable and active coordinator cannot be removed without a successor');
    END`,
  `CREATE TRIGGER exodus_room_messages_verify_source
    BEFORE INSERT ON exodus_room_messages
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_source_refs
      WHERE source_id = NEW.source_id
        AND owner_kind = 'room'
        AND owner_id = NEW.room_id
        AND native_kind = 'room_message'
        AND native_scope_id = NEW.room_id
        AND native_id = NEW.message_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'Room message source_id must reference a room_message SourceRef owned by the same Room and message');
    END`,
  `CREATE TRIGGER exodus_room_messages_preserve_invariants
    BEFORE UPDATE ON exodus_room_messages
    WHEN NEW.message_id <> OLD.message_id
      OR NEW.room_id <> OLD.room_id
      OR NEW.seq <> OLD.seq
      OR NEW.source_id <> OLD.source_id
      OR NEW.author_kind <> OLD.author_kind
      OR NEW.author_bot_id IS NOT OLD.author_bot_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.revision < OLD.revision
      OR (OLD.publication_status = 'deleted' AND NEW.publication_status <> 'deleted')
      OR (OLD.publication_status = 'interrupted' AND NEW.publication_status IN ('publishing', 'committed'))
    BEGIN
      SELECT RAISE(ABORT, 'Room message identity, seq, source, author, and terminal statuses are immutable');
    END`,
  `CREATE TRIGGER exodus_recipient_deliveries_preserve_invariants
    BEFORE UPDATE ON exodus_recipient_deliveries
    WHEN NEW.delivery_id <> OLD.delivery_id
      OR NEW.room_id <> OLD.room_id
      OR NEW.message_id <> OLD.message_id
      OR NEW.recipient_bot_id <> OLD.recipient_bot_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR NEW.retry_count < OLD.retry_count
    BEGIN
      SELECT RAISE(ABORT, 'Recipient delivery identity, target, and monotonic counters are immutable');
    END`,
  `CREATE TRIGGER exodus_forks_verify_fork_conversation
    BEFORE INSERT ON exodus_forks
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_conversations
      WHERE conversation_id = NEW.fork_conversation_id
        AND kind = 'fork'
        AND bot_id = NEW.bot_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks requires a fork conversation owned by the same bot');
    END`,
  `CREATE TRIGGER exodus_forks_verify_origin_conversation
    BEFORE INSERT ON exodus_forks
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_conversations
      WHERE conversation_id = NEW.origin_conversation_id
        AND kind IN ('main', 'fork')
        AND bot_id = NEW.bot_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks origin must be a main or fork conversation owned by the same bot');
    END`,
  `CREATE TRIGGER exodus_forks_verify_origin_binding
    BEFORE INSERT ON exodus_forks
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_execution_bindings
      WHERE binding_id = NEW.origin_binding_id
        AND conversation_id = NEW.origin_conversation_id
        AND bot_id = NEW.bot_id
        AND kind IN ('bot_main', 'bot_fork')
        AND thread_id = NEW.origin_thread_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks origin_binding_id must align with origin conversation, bot, and thread');
    END`,
  `CREATE TRIGGER exodus_forks_verify_fork_binding
    BEFORE INSERT ON exodus_forks
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_execution_bindings
      WHERE binding_id = NEW.binding_id
        AND conversation_id = NEW.fork_conversation_id
        AND bot_id = NEW.bot_id
        AND kind = 'bot_fork'
        AND project_id IS NEW.project_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks binding_id must align with fork conversation, bot, kind, and project');
    END`,
  `CREATE TRIGGER exodus_forks_verify_handoff
    BEFORE INSERT ON exodus_forks
    WHEN NEW.handoff_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM exodus_handoff_evidence
        WHERE handoff_id = NEW.handoff_id
          AND target_binding_id = NEW.binding_id
          AND reason = 'fork_summary_continuation'
      )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks handoff_id must reference a fork_summary_continuation handoff for binding_id');
    END`,
  `CREATE TRIGGER exodus_forks_immutable_lineage
    BEFORE UPDATE ON exodus_forks
    WHEN NEW.fork_conversation_id <> OLD.fork_conversation_id
      OR NEW.bot_id <> OLD.bot_id
      OR NEW.origin_conversation_id <> OLD.origin_conversation_id
      OR NEW.origin_binding_id <> OLD.origin_binding_id
      OR NEW.origin_thread_id <> OLD.origin_thread_id
      OR NEW.origin_cut_run_id IS NOT OLD.origin_cut_run_id
      OR NEW.origin_turn_item_id IS NOT OLD.origin_turn_item_id
      OR NEW.origin_display_order IS NOT OLD.origin_display_order
      OR NEW.mode <> OLD.mode
      OR NEW.project_id IS NOT OLD.project_id
      OR NEW.binding_id <> OLD.binding_id
      OR NEW.handoff_id IS NOT OLD.handoff_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.version <= OLD.version
    BEGIN
      SELECT RAISE(ABORT, 'exodus_forks identity and lineage columns are immutable and version must advance');
    END`,
  `CREATE TRIGGER exodus_fork_bring_backs_verify_insert
    BEFORE INSERT ON exodus_fork_bring_backs
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_execution_bindings AS b
      JOIN exodus_conversations AS c ON c.conversation_id = b.conversation_id
      WHERE b.binding_id = NEW.target_binding_id
        AND b.conversation_id = NEW.target_conversation_id
        AND c.kind IN ('main', 'fork')
    )
    BEGIN
      SELECT RAISE(ABORT, 'exodus_fork_bring_backs target_binding_id must belong to target_conversation_id');
    END`,
  `CREATE TRIGGER exodus_fork_bring_backs_immutable_update
    BEFORE UPDATE ON exodus_fork_bring_backs
    BEGIN
      SELECT RAISE(ABORT, 'exodus_fork_bring_backs rows are immutable');
    END`,
  `CREATE TRIGGER exodus_fork_bring_backs_immutable_delete
    BEFORE DELETE ON exodus_fork_bring_backs
    BEGIN
      SELECT RAISE(ABORT, 'exodus_fork_bring_backs rows cannot be deleted');
    END`,
  `CREATE TRIGGER exodus_automation_grants_preserve_invariants
    BEFORE UPDATE ON exodus_automation_grants
    WHEN NEW.grant_id <> OLD.grant_id
      OR NEW.bot_id <> OLD.bot_id
      OR NEW.project_id IS NOT OLD.project_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.revision < OLD.revision
      OR (OLD.revoked_at IS NOT NULL AND (
        NEW.revoked_at IS NOT OLD.revoked_at OR NEW.ceiling_json IS NOT OLD.ceiling_json
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Automation grant identity, scope, and terminal revocation are immutable');
    END`,
];
