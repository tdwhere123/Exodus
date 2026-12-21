// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const exodusTrigger2Ddl = [
  `CREATE TRIGGER exodus_observation_rules_preserve_invariants
    BEFORE UPDATE ON exodus_observation_rules
    WHEN NEW.rule_id <> OLD.rule_id
      OR NEW.subscription_id <> OLD.subscription_id
      OR NEW.creator_kind <> OLD.creator_kind
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR (OLD.grant_id IS NOT NULL AND NEW.grant_id = OLD.grant_id AND NEW.grant_revision < OLD.grant_revision)
      OR (OLD.status = 'revoked' AND NEW.status <> 'revoked')
    BEGIN
      SELECT RAISE(ABORT, 'Observation rule identity, creator kind, and terminal revocation are immutable');
    END`,
  `CREATE TRIGGER exodus_source_disclosure_grants_preserve_invariants
    BEFORE UPDATE ON exodus_source_disclosure_grants
    WHEN NEW.disclosure_id <> OLD.disclosure_id
      OR NEW.target_bot_id <> OLD.target_bot_id
      OR NEW.rule_id IS NOT OLD.rule_id
      OR NEW.source_id IS NOT OLD.source_id
      OR NEW.source_revision IS NOT OLD.source_revision
      OR NEW.subscription_id IS NOT OLD.subscription_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.revision < OLD.revision
      OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NOT OLD.revoked_at)
    BEGIN
      SELECT RAISE(ABORT, 'Source disclosure selector and terminal revocation are immutable');
    END`,
  `CREATE TRIGGER exodus_observation_coverage_intervals_immutable_update
    BEFORE UPDATE ON exodus_observation_coverage_intervals
    BEGIN
      SELECT RAISE(ABORT, 'Observation coverage intervals are append-only');
    END`,
  `CREATE TRIGGER exodus_observation_coverage_intervals_immutable_delete
    BEFORE DELETE ON exodus_observation_coverage_intervals
    BEGIN
      SELECT RAISE(ABORT, 'Observation coverage intervals cannot be deleted');
    END`,
  `CREATE TRIGGER exodus_work_attempts_preserve_invariants
    BEFORE UPDATE ON exodus_work_attempts
    WHEN NEW.attempt_id <> OLD.attempt_id
      OR NEW.work_item_id <> OLD.work_item_id
      OR NEW.attempt_ordinal <> OLD.attempt_ordinal
      OR NEW.binding_id <> OLD.binding_id
      OR NEW.child_thread_id <> OLD.child_thread_id
      OR NEW.launch_mode <> OLD.launch_mode
      OR NEW.parent_run_id IS NOT OLD.parent_run_id
      OR NEW.remote_allowed_tool_ids_json IS NOT OLD.remote_allowed_tool_ids_json
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
      OR (OLD.run_id IS NOT NULL AND NEW.run_id IS NOT OLD.run_id)
      OR (OLD.delegated_task_id IS NOT NULL AND NEW.delegated_task_id IS NOT OLD.delegated_task_id)
      OR (OLD.phase = 'result_committed' AND (
        NEW.phase <> 'result_committed'
        OR NEW.terminal_outcome IS NOT OLD.terminal_outcome
        OR NEW.is_archived_late_result <> OLD.is_archived_late_result
      ))
    BEGIN
      SELECT RAISE(
        ABORT,
        'WorkAttempt identity, confirmed RunId, and committed terminal outcome are immutable'
      );
    END`,
  `CREATE TRIGGER exodus_work_deliveries_verify_target
    BEFORE INSERT ON exodus_work_deliveries
    WHEN NOT EXISTS (
      SELECT 1 FROM exodus_work_items AS wi
      WHERE wi.work_item_id = NEW.work_item_id
        AND (
          (
            wi.origin_conversation_id IS NOT NULL
            AND wi.origin_binding_id IS NOT NULL
            AND NEW.target_conversation_id = wi.origin_conversation_id
            AND NEW.target_binding_id = wi.origin_binding_id
          )
          OR (
            wi.origin_conversation_id IS NULL
            AND wi.origin_binding_id IS NULL
            AND NEW.target_conversation_id IS NULL
            AND NEW.target_binding_id IS NULL
          )
        )
    )
    BEGIN
      SELECT RAISE(ABORT, 'WorkDelivery target must match conversational origin or stay null when detached');
    END`,
  `CREATE TRIGGER exodus_work_deliveries_preserve_invariants
    BEFORE UPDATE ON exodus_work_deliveries
    WHEN NEW.delivery_id <> OLD.delivery_id
      OR NEW.work_item_id <> OLD.work_item_id
      OR NEW.attempt_id <> OLD.attempt_id
      OR NEW.target_conversation_id IS NOT OLD.target_conversation_id
      OR NEW.target_binding_id IS NOT OLD.target_binding_id
      OR NEW.kind <> OLD.kind
      OR NEW.result_source_id IS NOT OLD.result_source_id
      OR NEW.result_source_revision IS NOT OLD.result_source_revision
      OR NEW.published_at <> OLD.published_at
      OR NEW.version < OLD.version
      OR (OLD.ui_delivered_at IS NOT NULL AND NEW.ui_delivered_at IS NULL)
      OR (OLD.user_viewed_at IS NOT NULL AND NEW.user_viewed_at IS NULL)
      OR (OLD.observed_by_run_id IS NOT NULL AND (
        NEW.observed_by_run_id IS NULL OR NEW.observed_at IS NULL
      ))
    BEGIN
      SELECT RAISE(
        ABORT,
        'WorkDelivery identity, publication target, and monotonic receipts are immutable'
      );
    END`,
  `CREATE TRIGGER exodus_observation_deliveries_preserve_invariants
    BEFORE UPDATE ON exodus_observation_deliveries
    WHEN NEW.delivery_id <> OLD.delivery_id
      OR NEW.subscription_id <> OLD.subscription_id
      OR NEW.rule_id IS NOT OLD.rule_id
      OR NEW.rule_version IS NOT OLD.rule_version
      OR NEW.channel <> OLD.channel
      OR NEW.grant_id IS NOT OLD.grant_id
      OR NEW.grant_revision IS NOT OLD.grant_revision
      OR NEW.created_at <> OLD.created_at
      OR (OLD.claim_generation IS NOT NULL AND (
        NEW.claim_generation IS NOT OLD.claim_generation
        OR NEW.claimed_mono_ms IS NOT OLD.claimed_mono_ms
        OR NEW.sealed_action_json IS NOT OLD.sealed_action_json
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Observation delivery identity and claimed action are immutable');
    END`,
  `CREATE TRIGGER exodus_observation_events_append_change
    AFTER INSERT ON exodus_observation_events
    BEGIN
      INSERT INTO exodus_observation_changes (subscription_id, event_id)
      VALUES (NEW.subscription_id, NEW.event_id);
      INSERT INTO exodus_observation_baselines (event_id, subscription_id, collection_generation)
      SELECT NEW.event_id, NEW.subscription_id, NEW.collection_generation WHERE NEW.is_baseline = 1;
    END`,
  `CREATE TRIGGER exodus_observation_coverage_append_change
    AFTER INSERT ON exodus_observation_coverage_intervals
    BEGIN
      INSERT INTO exodus_observation_changes (subscription_id, cursor_version, interval_ordinal)
      VALUES (NEW.subscription_id, NEW.cursor_version, NEW.interval_ordinal);
    END`,
  `CREATE TRIGGER exodus_conversation_read_cursors_verify_targets_insert
    BEFORE INSERT ON exodus_conversation_read_cursors
    WHEN (
      NEW.conversation_kind = 'room'
      AND NOT EXISTS (
        SELECT 1 FROM exodus_rooms
        WHERE room_id = NEW.room_id
          AND conversation_id = NEW.conversation_id
      )
    ) OR (
      NEW.conversation_kind IN ('main', 'fork')
      AND NEW.anchor_binding_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM exodus_execution_bindings
        WHERE binding_id = NEW.anchor_binding_id
          AND conversation_id = NEW.conversation_id
      )
    )
    BEGIN
      SELECT RAISE(ABORT, 'Conversation read cursor target must belong to the conversation');
    END`,
  `CREATE TRIGGER exodus_conversation_read_cursors_preserve_invariants
    BEFORE UPDATE ON exodus_conversation_read_cursors
    WHEN NEW.conversation_id <> OLD.conversation_id
      OR NEW.conversation_kind <> OLD.conversation_kind
      OR NEW.room_id IS NOT OLD.room_id
      OR NEW.cursor_version <= OLD.cursor_version
      OR (
        OLD.conversation_kind = 'room'
        AND NEW.room_committed_seq < OLD.room_committed_seq
      )
      OR (
        NEW.conversation_kind IN ('main', 'fork')
        AND NEW.anchor_binding_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM exodus_execution_bindings
          WHERE binding_id = NEW.anchor_binding_id
            AND conversation_id = NEW.conversation_id
        )
      )
    BEGIN
      SELECT RAISE(
        ABORT,
        'Conversation read cursor identity is immutable and cursor state must advance monotonically'
      );
    END`,
  `CREATE TRIGGER exodus_source_refs_preserve_identity
    BEFORE UPDATE ON exodus_source_refs
    WHEN NEW.source_id <> OLD.source_id
      OR NEW.owner_kind <> OLD.owner_kind OR NEW.owner_id <> OLD.owner_id
      OR NEW.native_kind <> OLD.native_kind OR NEW.native_scope_id <> OLD.native_scope_id
      OR NEW.native_id <> OLD.native_id OR NEW.author_kind <> OLD.author_kind
      OR NEW.author_bot_id IS NOT OLD.author_bot_id OR NEW.created_at <> OLD.created_at
      OR NEW.revision < OLD.revision
      OR (NEW.revision = OLD.revision AND (
        NEW.digest <> OLD.digest OR NEW.publication_status <> OLD.publication_status
        OR NEW.metadata_json IS NOT OLD.metadata_json
      ))
      OR (OLD.deleted_at IS NOT NULL AND (
        NEW.deleted_at IS NOT OLD.deleted_at OR NEW.revision <> OLD.revision
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Source identity and tombstones are immutable, and body changes require a new revision');
    END`,
  `CREATE TRIGGER exodus_source_refs_preserve_rows
    BEFORE DELETE ON exodus_source_refs
    BEGIN
      SELECT RAISE(ABORT, 'Source rows must be retained');
    END`,
  `CREATE TRIGGER exodus_source_refs_disallow_replacement
    BEFORE INSERT ON exodus_source_refs
    WHEN EXISTS (SELECT 1 FROM exodus_source_refs WHERE source_id = NEW.source_id)
      OR EXISTS (
        SELECT 1 FROM exodus_source_refs
        WHERE native_kind = NEW.native_kind AND native_scope_id = NEW.native_scope_id
          AND native_id = NEW.native_id
      )
    BEGIN
      SELECT RAISE(ABORT, 'Source rows must be retained');
    END`,
  `CREATE TRIGGER exodus_project_grant_requests_preserve_invariants
    BEFORE UPDATE ON exodus_project_grant_requests
    WHEN NEW.request_id <> OLD.request_id
      OR NEW.target_kind <> OLD.target_kind
      OR NEW.bot_id <> OLD.bot_id
      OR NEW.project_id <> OLD.project_id
      OR NEW.conversation_id IS NOT OLD.conversation_id
      OR NEW.work_item_id IS NOT OLD.work_item_id
      OR NEW.created_at <> OLD.created_at
      OR NEW.version <= OLD.version
      OR (OLD.status <> 'pending' AND (
        NEW.status <> OLD.status OR NEW.decided_at IS NOT OLD.decided_at
      ))
    BEGIN
      SELECT RAISE(ABORT, 'Project grant request identity, version monotonicity, and terminal decision are immutable');
    END`,
  `CREATE TRIGGER exodus_automation_reports_preserve_invariants
    BEFORE UPDATE ON exodus_automation_reports
    WHEN NEW.report_id <> OLD.report_id
      OR NEW.rule_id <> OLD.rule_id
      OR NEW.delivery_id <> OLD.delivery_id
      OR NEW.work_item_id IS NOT OLD.work_item_id
      OR NEW.target_conversation_id <> OLD.target_conversation_id
      OR NEW.responsible_bot_id IS NOT OLD.responsible_bot_id
      OR NEW.author_label <> OLD.author_label
      OR NEW.source_id <> OLD.source_id
      OR NEW.source_revision < OLD.source_revision
      OR NEW.created_at <> OLD.created_at
      OR NEW.version < OLD.version
    BEGIN
      SELECT RAISE(ABORT, 'Automation report identity, source binding, and monotonic versioning are immutable');
    END`,
  `CREATE TRIGGER exodus_persona_versions_immutable
    BEFORE UPDATE ON exodus_persona_versions
    BEGIN
      SELECT RAISE(ABORT, 'Persona versions are immutable');
    END`,
];
