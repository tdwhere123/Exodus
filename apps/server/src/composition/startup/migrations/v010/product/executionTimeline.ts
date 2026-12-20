// Timeline records own their query keys. The inline output flag is computed by
// the item writer because it inspects nested tool output.
export const executionTimelineDdl = [
  `CREATE TABLE exodus_threads (
      thread_id TEXT PRIMARY KEY NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_extract(payload_json, '$.id') IS thread_id),
      project_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.projectId')) STORED NOT NULL,
      title TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.title')) STORED NOT NULL,
      interaction_mode TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.interactionMode')) STORED NOT NULL,
      active_provider_thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.activeProviderThreadId')) STORED,
      created_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.createdAt')) STORED NOT NULL,
      updated_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.updatedAt')) STORED NOT NULL,
      archived_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.archivedAt')) STORED,
      deleted_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.deletedAt')) STORED,
      provider_instance_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerInstanceId')) STORED
    )`,
  `CREATE TABLE exodus_execution_nodes (
      node_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_extract(payload_json, '$.id') IS node_id),
      run_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.runId')) STORED,
      parent_node_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.parentNodeId')) STORED,
      root_node_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.rootNodeId')) STORED NOT NULL,
      kind TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.kind')) STORED NOT NULL,
      status TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.status')) STORED NOT NULL,
      provider_thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerThreadId')) STORED,
      provider_turn_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerTurnId')) STORED,
      started_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.startedAt')) STORED,
      completed_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.completedAt')) STORED
    )`,
  `CREATE TABLE exodus_runtime_subagents (
      subagent_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_extract(payload_json, '$.id') IS subagent_id),
      run_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.runId')) STORED,
      parent_node_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.parentNodeId')) STORED NOT NULL,
      provider_thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerThreadId')) STORED,
      child_thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.childThreadId')) STORED,
      origin TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.origin')) STORED NOT NULL,
      status TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.status')) STORED NOT NULL,
      started_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.startedAt')) STORED,
      completed_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.completedAt')) STORED,
      updated_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.updatedAt')) STORED NOT NULL,
      completion_delivery_state TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.completionDelivery.state')) STORED
    )`,
  `CREATE TABLE exodus_timeline_items (
      turn_item_id TEXT PRIMARY KEY NOT NULL,
      thread_id TEXT NOT NULL,
      payload_json TEXT NOT NULL CHECK (json_extract(payload_json, '$.id') IS turn_item_id),
      run_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.runId')) STORED,
      node_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.nodeId')) STORED,
      provider_thread_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerThreadId')) STORED,
      provider_turn_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.providerTurnId')) STORED,
      parent_item_id TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.parentItemId')) STORED,
      ordinal INTEGER GENERATED ALWAYS AS (json_extract(payload_json, '$.ordinal')) STORED NOT NULL,
      type TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.type')) STORED NOT NULL,
      status TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.status')) STORED NOT NULL,
      updated_at TEXT GENERATED ALWAYS AS (json_extract(payload_json, '$.updatedAt')) STORED NOT NULL,
      inline_work_output INTEGER NOT NULL DEFAULT 0
    )`,
  `CREATE INDEX exodus_threads_project_updated_idx ON exodus_threads(project_id, updated_at)`,
  `CREATE INDEX exodus_execution_nodes_thread_run_idx ON exodus_execution_nodes(thread_id, run_id)`,
  `CREATE INDEX exodus_timeline_items_thread_ordinal_idx ON exodus_timeline_items(thread_id, ordinal, turn_item_id)
  `,
  `CREATE INDEX exodus_timeline_items_run_ordinal_idx ON exodus_timeline_items(run_id, ordinal)`,
  `CREATE INDEX exodus_timeline_items_node_ordinal_idx ON exodus_timeline_items(node_id, ordinal)`,
  `CREATE INDEX exodus_runtime_subagents_thread_idx ON exodus_runtime_subagents(thread_id, started_at, subagent_id)`,
  `CREATE INDEX exodus_runtime_subagents_provider_thread_idx ON exodus_runtime_subagents(provider_thread_id)`,
  `CREATE INDEX exodus_runtime_subagents_child_thread_idx ON exodus_runtime_subagents(child_thread_id)`,
  `CREATE INDEX exodus_timeline_items_recovery_idx
    ON exodus_timeline_items(thread_id)
    WHERE type IN ('command_execution', 'dynamic_tool', 'subagent')
      AND status IN ('pending', 'running', 'waiting')
  `,
  `CREATE INDEX exodus_timeline_items_thread_run_idx ON exodus_timeline_items(thread_id, run_id)`,
  `CREATE INDEX exodus_timeline_items_shell_pending_idx
    ON exodus_timeline_items(thread_id, run_id)
    WHERE type IN ('command_execution', 'dynamic_tool', 'subagent')
      AND status NOT IN ('completed', 'interrupted', 'failed', 'cancelled')
  `,
  `CREATE INDEX exodus_timeline_items_user_message_idx
    ON exodus_timeline_items(thread_id, ordinal, turn_item_id)
    WHERE type = 'user_message'
  `,
  `CREATE INDEX exodus_execution_nodes_live_idx
    ON exodus_execution_nodes(thread_id)
    WHERE status IN ('pending', 'starting', 'running', 'waiting')
  `,
  `CREATE INDEX exodus_timeline_items_failed_error_idx
    ON exodus_timeline_items(
      thread_id, run_id, node_id, updated_at DESC, ordinal DESC, turn_item_id DESC
    )
    WHERE type = 'error' AND status = 'failed'
  `,
  `CREATE INDEX exodus_timeline_items_stop_request_idx
    ON exodus_timeline_items(thread_id, run_id)
    WHERE type = 'run_interrupt_request'
  `,
  `CREATE INDEX exodus_timeline_items_waiting_link_idx
    ON exodus_timeline_items(thread_id, updated_at DESC, turn_item_id DESC)
    WHERE type = 'link_request' AND status = 'waiting'
  `,
  `CREATE INDEX exodus_timeline_items_active_ordinal_idx
    ON exodus_timeline_items(thread_id, ordinal, turn_item_id)
    WHERE status IN ('pending', 'running', 'waiting')
  `,
  `CREATE INDEX exodus_timeline_items_active_run_idx
    ON exodus_timeline_items(thread_id, run_id)
    WHERE status IN ('pending', 'running', 'waiting')
  `,
  `CREATE INDEX exodus_runtime_subagents_settled_idx
    ON exodus_runtime_subagents(thread_id, status, completion_delivery_state, run_id)
  `,
  `CREATE INDEX exodus_threads_subagent_result_idx
    ON exodus_threads(
      thread_id, json_extract(payload_json, '$.lineage.parentThreadId')
    )
    WHERE CASE WHEN json_valid(payload_json) THEN
      json_extract(payload_json, '$.lineage.relationshipToParent') = 'subagent'
      AND json_extract(payload_json, '$.lineage.parentThreadId') IS NOT NULL
      AND json_extract(payload_json, '$.forkedFrom.type') = 'node'
      ELSE 0 END
  `,
  `CREATE INDEX exodus_timeline_items_conversation_idx
    ON exodus_timeline_items(thread_id, ordinal, type, run_id)
    WHERE type NOT IN (
      'command_execution', 'reasoning', 'file_change', 'file_search', 'web_search', 'dynamic_tool'
    )
  `,
  `CREATE INDEX exodus_execution_nodes_settled_leaf_idx
    ON exodus_execution_nodes(
      thread_id,
      (kind IN ('tool_call', 'assistant_message', 'reasoning')
        AND status IN ('completed', 'interrupted', 'failed', 'cancelled', 'rolled_back')
        AND run_id IS NOT NULL)
    )
  `,
  `CREATE INDEX exodus_timeline_items_thread_type_idx ON exodus_timeline_items(thread_id, type, status)`,
  `CREATE INDEX exodus_threads_worktree_path_idx
    ON exodus_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END
    )
  `,
  `CREATE INDEX exodus_threads_root_thread_idx
    ON exodus_threads(
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END
    )
  `,
  `CREATE INDEX exodus_timeline_items_queued_input_idx
    ON exodus_timeline_items(run_id)
    WHERE type = 'user_message'
      AND json_valid(payload_json)
      AND json_extract(payload_json, '$.inputIntent') = 'queued_turn'
  `,
  `CREATE INDEX exodus_timeline_items_message_ordinal_idx
    ON exodus_timeline_items(
      thread_id, json_extract(payload_json, '$.messageId'), ordinal
    )
    WHERE type IN ('user_message', 'assistant_message') AND json_valid(payload_json)
  `,
  `CREATE INDEX exodus_threads_active_shell_idx
    ON exodus_threads(
      updated_at,
      thread_id,
      project_id,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.relationshipToParent') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.parentThreadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.sideChat') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledOverride') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.settledAt') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.pinnedAt') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.pinOrderKey') END,
      CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.snoozedUntil') END,
      CASE WHEN json_valid(payload_json) THEN json_type(payload_json, '$.pullRequests[0]') END
    )
    WHERE deleted_at IS NULL AND archived_at IS NULL
  `,
  `CREATE INDEX exodus_timeline_items_usage_limit_idx
    ON exodus_timeline_items(thread_id)
    WHERE type = 'error' AND status = 'failed'
      AND CASE WHEN json_valid(payload_json) THEN
        json_extract(payload_json, '$.failure.class') = 'usage_limit'
        ELSE 0 END
  `,
  `CREATE INDEX exodus_runtime_subagents_routable_idx
    ON exodus_runtime_subagents(thread_id, subagent_id)
    WHERE origin = 'provider_native' AND status = 'completed'
  `,
  `CREATE INDEX exodus_threads_worktree_path_key_idx
    ON exodus_threads(
      CASE WHEN json_valid(payload_json)
        THEN lower(rtrim(replace(trim(json_extract(payload_json, '$.worktreePath')), '\\', '/'), '/'))
      END
    )
  `,
];
