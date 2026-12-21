import type * as SqlClient from "effect/sql/SqlClient";

export const runtimeRecoveryCandidates = (sql: SqlClient.SqlClient) =>
  sql`
                WITH pending_provider_threads AS MATERIALIZED (
                  SELECT provider_thread_id, thread_id, owner_node_id
                  FROM exodus_runtime_threads
                  WHERE status = 'active'
                    OR CASE WHEN json_valid(payload_json)
                      THEN json_array_length(payload_json, '$.pendingBackgroundTasks') > 0
                      ELSE 0 END
                )
                SELECT thread_id FROM exodus_runs
                WHERE status IN ('preparing', 'starting', 'running', 'waiting')
                UNION
                -- A held queue already went through recovery; rereading it on
                -- every boot costs a projection read per held thread.
                SELECT thread_id FROM exodus_runs
                WHERE status = 'queued'
                  AND CASE WHEN json_valid(payload_json)
                    THEN json_extract(payload_json, '$.queueHeld') IS NOT 1
                    ELSE 1 END
                UNION
                SELECT thread_id FROM exodus_runtime_interactions
                WHERE status = 'pending'
                UNION
                -- One bound thread stops a session; the other arms select the
                -- bound threads with work, so idle threads on a shared session stay out.
                SELECT (
                  SELECT bindings.thread_id
                  FROM exodus_runtime_session_bindings AS bindings
                  JOIN exodus_threads AS threads
                    ON threads.thread_id = bindings.thread_id
                  WHERE bindings.provider_session_id = sessions.provider_session_id
                    AND threads.deleted_at IS NULL
                  ORDER BY bindings.thread_id LIMIT 1
                )
                FROM exodus_runtime_sessions AS sessions
                WHERE sessions.status NOT IN ('stopped', 'error')
                  OR (sessions.status = 'error' AND CASE WHEN json_valid(sessions.payload_json)
                    THEN json_array_length(sessions.payload_json, '$.extensionStatuses') > 0
                    ELSE 0 END)
                UNION
                -- A detach drops the binding but keeps the session's status.
                SELECT sessions.thread_id
                FROM exodus_runtime_sessions AS sessions
                WHERE sessions.status NOT IN ('stopped', 'error')
                  AND sessions.thread_id IS NOT NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM exodus_runtime_session_bindings AS bindings
                    WHERE bindings.provider_session_id = sessions.provider_session_id
                  )
                UNION
                SELECT thread_id FROM pending_provider_threads
                UNION
                SELECT nodes.thread_id FROM pending_provider_threads
                CROSS JOIN exodus_execution_nodes AS nodes
                  ON nodes.node_id = pending_provider_threads.owner_node_id
                UNION
                SELECT item.thread_id FROM exodus_timeline_items AS item
                WHERE NOT EXISTS (
                    SELECT 1 FROM exodus_runs AS run
                    WHERE run.run_id = item.run_id AND run.status = 'rolled_back'
                  )
                  AND type IN ('command_execution', 'dynamic_tool')
                  AND status IN ('pending', 'running', 'waiting')
                UNION
                SELECT thread_id FROM exodus_effect_outbox
                WHERE status IN ('pending', 'running')
              `;
