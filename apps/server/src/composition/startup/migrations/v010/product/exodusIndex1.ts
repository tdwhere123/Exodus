// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const exodusIndex1Ddl = [
  `CREATE INDEX exodus_runtime_threads_thread_idx ON exodus_runtime_threads(thread_id)`,
  `CREATE INDEX exodus_runtime_threads_session_idx ON exodus_runtime_threads(provider_session_id)`,
  `CREATE INDEX exodus_runtime_threads_owner_idx ON exodus_runtime_threads(owner_node_id)`,
  `CREATE INDEX exodus_runtime_threads_instance_status_idx ON exodus_runtime_threads(provider_instance_id, status)
  `,
  `CREATE INDEX exodus_runtime_threads_pending_tasks_idx
    ON exodus_runtime_threads(thread_id)
    WHERE CASE WHEN json_valid(payload_json)
      THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
      ELSE 0 END
  `,
  `CREATE UNIQUE INDEX exodus_run_attempts_run_ordinal_idx ON exodus_run_attempts(run_id, attempt_ordinal)`,
  `CREATE INDEX exodus_run_attempts_thread_idx ON exodus_run_attempts(thread_id, run_id)`,
  `CREATE INDEX exodus_runtime_turns_thread_idx ON exodus_runtime_turns(thread_id)`,
  `CREATE UNIQUE INDEX exodus_runtime_turns_thread_ordinal_idx ON exodus_runtime_turns(provider_thread_id, ordinal)`,
  `CREATE INDEX exodus_runtime_turns_attempt_idx ON exodus_runtime_turns(run_attempt_id)`,
  `CREATE INDEX exodus_runtime_sessions_thread_idx ON exodus_runtime_sessions(thread_id)`,
  `CREATE INDEX exodus_runtime_session_bindings_thread_idx ON exodus_runtime_session_bindings(thread_id)`,
  `CREATE UNIQUE INDEX idx_exodus_domain_events_stream_version ON exodus_domain_events(aggregate_kind, stream_id, stream_version)`,
  `CREATE INDEX idx_exodus_domain_events_stream_sequence ON exodus_domain_events(aggregate_kind, stream_id, sequence)`,
  `CREATE INDEX idx_exodus_domain_events_command_id ON exodus_domain_events(command_id)`,
  `CREATE INDEX idx_exodus_domain_events_application_sequence ON exodus_domain_events(application_event_version, sequence)`,
  `CREATE INDEX idx_exodus_domain_events_application_high_water
    ON exodus_domain_events(sequence)
    WHERE aggregate_kind = 'project'
      OR (application_event_version = 2 AND aggregate_kind = 'thread')
  `,
  `CREATE INDEX idx_exodus_domain_events_agent_stream_sequence
    ON exodus_domain_events(stream_id, sequence)
    WHERE application_event_version = 2 AND aggregate_kind = 'thread'
  `,
  `CREATE INDEX exodus_domain_events_v2_created_threads_idx
    ON exodus_domain_events(stream_id)
    WHERE application_event_version = 2
      AND aggregate_kind = 'thread'
      AND event_type = 'thread.created'
  `,
  `CREATE INDEX idx_exodus_domain_events_exodus_sequence
    ON exodus_domain_events(sequence) WHERE aggregate_kind = 'exodus'
  `,
  `CREATE INDEX exodus_remote_worker_notices_pending_idx ON exodus_remote_worker_notices(created_at, notice_id) WHERE delivered_at IS NULL`,
  `CREATE UNIQUE INDEX exodus_runs_thread_ordinal_idx ON exodus_runs(thread_id, ordinal)`,
  `CREATE INDEX exodus_runs_provider_thread_idx ON exodus_runs(provider_thread_id)`,
  `CREATE INDEX exodus_runs_thread_status_idx ON exodus_runs(thread_id, status)`,
  `CREATE INDEX exodus_runtime_interactions_run_idx ON exodus_runtime_interactions(run_id, kind, status) WHERE run_id IS NOT NULL`,
  `CREATE INDEX exodus_runtime_interactions_thread_status_idx ON exodus_runtime_interactions(thread_id, status)
  `,
  `CREATE INDEX exodus_messages_thread_created_idx ON exodus_messages(thread_id, created_at, message_id)
  `,
  `CREATE INDEX exodus_messages_run_idx ON exodus_messages(run_id)`,
  `CREATE INDEX exodus_runs_recovery_idx
    ON exodus_runs(status, thread_id)
    WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting')
  `,
  `CREATE INDEX exodus_runtime_interactions_recovery_idx
    ON exodus_runtime_interactions(thread_id)
    WHERE status = 'pending'
  `,
  `CREATE INDEX exodus_messages_latest_user_idx
    ON exodus_messages(thread_id, updated_at DESC, message_id DESC)
    WHERE role = 'user'
  `,
  `CREATE INDEX exodus_runs_delegated_delivery_idx
    ON exodus_runs(thread_id)
    WHERE CASE WHEN json_valid(payload_json)
      THEN json_type(payload_json, '$.delegatedCompletion.delivery') = 'object'
      ELSE 0 END
  `,
  `CREATE INDEX exodus_runs_last_executed_idx
    ON exodus_runs(
      thread_id, (completed_at IS NULL) DESC, completed_at DESC, ordinal DESC, run_id DESC
    )
    WHERE status <> 'queued'
      AND NOT (status = 'cancelled' AND json_extract(payload_json, '$.startedAt') IS NULL)
  `,
  `CREATE INDEX exodus_runs_run_status_idx ON exodus_runs(run_id, status)`,
  `CREATE INDEX exodus_runs_delegated_task_idx
    ON exodus_runs(thread_id, json_extract(payload_json, '$.delegatedTaskId'))
    WHERE json_valid(payload_json) AND json_extract(payload_json, '$.delegatedTaskId') IS NOT NULL
  `,
  `CREATE INDEX exodus_runs_hidden_items_idx
    ON exodus_runs(thread_id, status, run_id)
    WHERE status IN ('rolled_back', 'queued', 'cancelled')
  `,
  `CREATE INDEX exodus_messages_deferred_command_idx
    ON exodus_messages(thread_id, created_at, message_id)
    WHERE role = 'user' AND trim(json_extract(payload_json, '$.text'), ' \t
\r                 　﻿') GLOB '/*'
  `,
  `CREATE UNIQUE INDEX exodus_bots_main_idx ON exodus_bots(is_main) WHERE is_main = 1`,
  `CREATE INDEX exodus_bot_project_grants_project_idx
    ON exodus_bot_project_grants (project_id, bot_id) WHERE status = 'active'
  `,
  `CREATE INDEX exodus_bot_batch_items_order_idx
    ON exodus_bot_batch_items (batch_request_id, item_index, item_key)
  `,
  `CREATE INDEX idx_exodus_bot_deletion_jobs_status
    ON exodus_bot_deletion_jobs (status, started_at, job_id)
  `,
  `CREATE UNIQUE INDEX exodus_conversations_main_idx ON exodus_conversations(bot_id)
    WHERE kind = 'main'
  `,
  `CREATE INDEX exodus_conversations_bot_idx ON exodus_conversations(bot_id, kind)`,
  `CREATE UNIQUE INDEX exodus_execution_bindings_generation_idx
    ON exodus_execution_bindings (conversation_id, bot_id, kind, generation)
    WHERE kind <> 'ephemeral_worker'
  `,
  `CREATE INDEX exodus_execution_bindings_bot_project_idx
    ON exodus_execution_bindings (bot_id, project_id, status)
  `,
  `CREATE INDEX exodus_execution_bindings_conversation_idx
    ON exodus_execution_bindings(conversation_id)
  `,
  `CREATE UNIQUE INDEX exodus_current_bindings_conversation_idx
    ON exodus_current_bindings (conversation_id) WHERE binding_kind <> 'room_member'
  `,
  `CREATE UNIQUE INDEX exodus_current_bindings_room_member_idx
    ON exodus_current_bindings (conversation_id, bot_id, scope_project_key) WHERE binding_kind = 'room_member'
  `,
  `CREATE INDEX exodus_execution_snapshots_binding_idx
    ON exodus_execution_snapshots (binding_id, binding_generation, snapshot_id)
  `,
  `CREATE INDEX exodus_execution_snapshots_thread_idx
    ON exodus_execution_snapshots (thread_id, snapshot_id)
  `,
  `CREATE INDEX exodus_execution_adoptions_run_idx
    ON exodus_execution_adoptions (run_id, observation_id)
  `,
  `CREATE INDEX exodus_chapter_anchors_conversation_order_idx
    ON exodus_chapter_anchors (conversation_id, display_order, anchor_id)
  `,
  `CREATE INDEX exodus_chapter_anchors_binding_kind_idx
    ON exodus_chapter_anchors (conversation_id, binding_id, kind)
  `,
  `CREATE UNIQUE INDEX exodus_compaction_records_binding_entry_idx
    ON exodus_compaction_records (binding_id, pi_entry_id)
  `,
  `CREATE INDEX exodus_compaction_records_conversation_idx
    ON exodus_compaction_records (conversation_id, binding_id, created_at DESC)
  `,
  `CREATE INDEX exodus_handoff_evidence_thread_idx ON exodus_handoff_evidence(thread_id) WHERE thread_id IS NOT NULL`,
  `CREATE INDEX exodus_handoff_evidence_source_thread_status_idx ON exodus_handoff_evidence(source_thread_id, status) WHERE source_thread_id IS NOT NULL`,
  `CREATE INDEX exodus_handoff_evidence_target_thread_idx ON exodus_handoff_evidence(target_thread_id, status) WHERE target_thread_id IS NOT NULL`,
  `CREATE INDEX exodus_handoff_evidence_fork_idx ON exodus_handoff_evidence(target_thread_id) WHERE type = 'fork'`,
  `CREATE INDEX exodus_handoff_evidence_target_binding_idx
    ON exodus_handoff_evidence (target_binding_id, created_at DESC)
  `,
  `CREATE INDEX exodus_handoff_evidence_target_run_idx
    ON exodus_handoff_evidence (target_run_id)
  `,
  `CREATE INDEX exodus_effect_outbox_claim_idx ON exodus_effect_outbox(status, available_at, lease_expires_at, created_at)`,
  `CREATE INDEX exodus_effect_outbox_command_idx ON exodus_effect_outbox(command_id, effect_id)`,
  `CREATE INDEX exodus_effect_outbox_thread_status_idx ON exodus_effect_outbox(thread_id, status, effect_type)`,
  `CREATE INDEX exodus_command_receipts_attempt_idx
    ON exodus_command_receipts (attempt_id) WHERE attempt_id IS NOT NULL
  `,
  `CREATE INDEX idx_exodus_command_receipts_aggregate
    ON exodus_command_receipts (aggregate_kind, aggregate_id) WHERE command_id IS NOT NULL
  `,
  `CREATE INDEX idx_exodus_command_receipts_sequence
    ON exodus_command_receipts (result_sequence) WHERE command_id IS NOT NULL
  `,
  `CREATE INDEX exodus_room_members_bot_idx
    ON exodus_room_members (bot_id, status, room_id)
  `,
  `CREATE INDEX exodus_recipient_deliveries_room_message_idx
    ON exodus_recipient_deliveries (room_id, message_id)
  `,
  `CREATE INDEX exodus_recipient_deliveries_binding_status_idx
    ON exodus_recipient_deliveries (binding_id, status)
  `,
  `CREATE INDEX idx_exodus_forks_origin
    ON exodus_forks(origin_conversation_id, created_at DESC, fork_conversation_id)
  `,
  `CREATE INDEX idx_exodus_forks_bot
    ON exodus_forks(bot_id, status, updated_at DESC)
  `,
  `CREATE INDEX idx_exodus_fork_bring_backs_target
    ON exodus_fork_bring_backs(target_conversation_id, created_at, bring_back_id)
  `,
  `CREATE INDEX idx_exodus_fork_bring_backs_fork
    ON exodus_fork_bring_backs(fork_conversation_id, created_at, bring_back_id)
  `,
  `CREATE INDEX exodus_automation_grants_bot_scope_idx
    ON exodus_automation_grants (bot_id, project_id)
    WHERE revoked_at IS NULL
  `,
  `CREATE INDEX exodus_observation_rules_bot_idx
    ON exodus_observation_rules (responsible_bot_id, status)
    WHERE responsible_bot_id IS NOT NULL
  `,
  `CREATE INDEX exodus_observation_rules_subscription_idx
    ON exodus_observation_rules (subscription_id, status)
  `,
  `CREATE INDEX exodus_disclosure_source_idx
    ON exodus_source_disclosure_grants (target_bot_id, source_id, source_revision)
    WHERE revoked_at IS NULL AND source_id IS NOT NULL
  `,
  `CREATE INDEX exodus_disclosure_subscription_idx
    ON exodus_source_disclosure_grants (target_bot_id, subscription_id)
    WHERE revoked_at IS NULL AND subscription_id IS NOT NULL
  `,
  `CREATE UNIQUE INDEX exodus_work_attempts_delegated_task_idx
    ON exodus_work_attempts (delegated_task_id) WHERE delegated_task_id IS NOT NULL
  `,
  `CREATE UNIQUE INDEX exodus_work_attempts_run_idx
    ON exodus_work_attempts (run_id) WHERE run_id IS NOT NULL
  `,
  `CREATE INDEX exodus_work_deliveries_work_item_idx
    ON exodus_work_deliveries (work_item_id, published_at, delivery_id)
  `,
  `CREATE INDEX exodus_work_deliveries_target_idx
    ON exodus_work_deliveries (target_conversation_id, published_at, delivery_id)
  `,
  `CREATE INDEX exodus_ui_views_conversation_idx
    ON exodus_ui_views (conversation_id, created_at, view_id)
  `,
  `CREATE INDEX exodus_ui_views_author_idx
    ON exodus_ui_views (author_bot_id, status)
  `,
  `CREATE INDEX exodus_ui_views_room_idx
    ON exodus_ui_views (room_id, status)
  `,
  `CREATE INDEX exodus_ui_views_saved_idx
    ON exodus_ui_views (pinned, reusable, saved_at, view_id)
    WHERE status = 'active' AND (saved_name IS NOT NULL OR pinned = 1 OR reusable = 1)
  `,
  `CREATE INDEX exodus_ui_action_receipts_view_idx
    ON exodus_ui_action_receipts (view_id, created_at)
  `,
  `CREATE INDEX exodus_observation_subscriptions_due_idx
    ON exodus_observation_subscriptions (next_due_at, subscription_id)
    WHERE status = 'active' AND next_due_at IS NOT NULL
  `,
  `CREATE INDEX exodus_observation_subscriptions_shared_idx
    ON exodus_observation_subscriptions (source_kind, target_key, credential_scope_key, filter_digest)
    WHERE status = 'active'
  `,
  `CREATE INDEX exodus_observation_subscriptions_bot_idx
    ON exodus_observation_subscriptions (exclusive_bot_id, status) WHERE exclusive_bot_id IS NOT NULL
  `,
  `CREATE INDEX exodus_observation_events_occurred_idx
    ON exodus_observation_events (subscription_id, occurred_at DESC, event_id DESC)
  `,
  `CREATE INDEX exodus_delivery_grant_claim_idx
    ON exodus_observation_deliveries (grant_id, claim_generation, claimed_mono_ms)
    WHERE grant_id IS NOT NULL AND claimed_mono_ms IS NOT NULL
  `,
  `CREATE INDEX exodus_observation_changes_subscription_idx
    ON exodus_observation_changes (subscription_id, sequence)
  `,
  `CREATE INDEX exodus_observation_baselines_generation_idx
    ON exodus_observation_baselines (subscription_id, collection_generation)
  `,
  `CREATE INDEX exodus_conversation_read_cursors_room_idx
    ON exodus_conversation_read_cursors (room_id)
    WHERE room_id IS NOT NULL
  `,
  `CREATE INDEX exodus_source_refs_owner_idx ON exodus_source_refs(owner_kind, owner_id)`,
  `CREATE INDEX exodus_source_refs_author_idx ON exodus_source_refs(author_bot_id)`,
  `CREATE UNIQUE INDEX exodus_project_grant_requests_pending_work_idx
    ON exodus_project_grant_requests (work_item_id)
    WHERE status = 'pending' AND work_item_id IS NOT NULL
  `,
  `CREATE INDEX exodus_project_grant_requests_status_idx
    ON exodus_project_grant_requests (status, updated_at)
  `,
  `CREATE INDEX exodus_project_grant_requests_scope_idx
    ON exodus_project_grant_requests (bot_id, project_id, status)
  `,
  `CREATE UNIQUE INDEX exodus_automation_reports_delivery_target_idx
    ON exodus_automation_reports (delivery_id, target_conversation_id)
  `,
  `CREATE INDEX exodus_automation_reports_target_idx
    ON exodus_automation_reports (target_conversation_id, created_at, report_id)
  `,
  `CREATE INDEX exodus_persona_versions_digest_idx
    ON exodus_persona_versions (owner_kind, owner_id, document_kind, digest)
  `,
  `CREATE INDEX exodus_persona_versions_path_idx
    ON exodus_persona_versions (relative_path)
  `,
  `CREATE INDEX exodus_source_refs_owner_change_idx
    ON exodus_source_refs(owner_kind, owner_id, change_seq)
  `,
  `CREATE INDEX exodus_usage_cost_ledger_bot_time
    ON exodus_usage_cost_ledger (bot_id, occurred_at)
  `,
  `CREATE INDEX exodus_work_items_origin_idx
    ON exodus_work_items (origin_conversation_id, created_at, work_item_id)
  `,
  `CREATE INDEX exodus_work_items_responsible_bot_idx
    ON exodus_work_items (responsible_bot_id, status, updated_at)
  `,
  `CREATE INDEX exodus_work_items_current_attempt_idx
    ON exodus_work_items (current_attempt_id) WHERE current_attempt_id IS NOT NULL
  `,
  `CREATE UNIQUE INDEX exodus_work_items_delivery_idx
    ON exodus_work_items (origin_delivery_id) WHERE origin_delivery_id IS NOT NULL
  `,
  `CREATE UNIQUE INDEX exodus_work_items_workflow_step_idx
    ON exodus_work_items (workflow_run_id, workflow_step_name)
    WHERE workflow_run_id IS NOT NULL AND workflow_step_name IS NOT NULL
  `,
  `CREATE UNIQUE INDEX exodus_work_attempts_dispatch_receipt_idx
    ON exodus_work_attempts (dispatch_receipt_key)
    WHERE dispatch_receipt_key IS NOT NULL
  `,
  `CREATE INDEX exodus_host_grant_requests_work_idx
    ON exodus_host_grant_requests (work_item_id, status)
  `,
];
