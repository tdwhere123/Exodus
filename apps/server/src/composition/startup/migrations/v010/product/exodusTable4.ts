// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const exodusTable4Ddl = [
  `CREATE TABLE exodus_ui_action_receipts (
      action_id TEXT PRIMARY KEY CHECK (length(trim(action_id)) > 0),
      view_id TEXT NOT NULL REFERENCES exodus_ui_views(view_id),
      source_version INTEGER NOT NULL CHECK (source_version >= 1),
      payload_digest TEXT NOT NULL CHECK (length(trim(payload_digest)) > 0),
      action_kind TEXT NOT NULL CHECK (
        action_kind IN ('choice_submit', 'form_submit', 'continue_with_selection')
      ),
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
      result_json TEXT NOT NULL CHECK (json_valid(result_json)),
      created_at TEXT NOT NULL
    ) STRICT
  `,
  `CREATE TABLE exodus_observation_subscriptions (
      subscription_id TEXT PRIMARY KEY,
      source_kind TEXT NOT NULL CHECK (length(trim(source_kind, char(9, 10, 11, 12, 13, 32))) > 0),
      target_key TEXT NOT NULL,
      credential_scope_key TEXT NOT NULL,
      filter_digest TEXT NOT NULL,
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('user_private', 'project', 'room', 'bot_private')),
      owner_id TEXT NOT NULL CHECK (owner_kind <> 'user_private' OR owner_id = 'user'),
      owner_bot_id TEXT GENERATED ALWAYS AS (CASE WHEN owner_kind = 'bot_private' THEN owner_id END)
        VIRTUAL REFERENCES exodus_bots(bot_id),
      project_id TEXT CHECK (owner_kind <> 'project' OR (project_id IS NOT NULL AND project_id = owner_id)),
      exclusive_bot_id TEXT REFERENCES exodus_bots(bot_id),
      schedule_json TEXT CHECK (schedule_json IS NULL OR json_valid(schedule_json)),
      next_due_at TEXT,
      status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'revoked', 'deleted')),
      version INTEGER NOT NULL CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      collection_generation INTEGER NOT NULL DEFAULT 1 CHECK (collection_generation >= 1)
    ) STRICT
  `,
  `CREATE TABLE exodus_observation_events (
      event_id TEXT PRIMARY KEY,
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      dedupe_key TEXT NOT NULL,
      source_id TEXT NOT NULL UNIQUE REFERENCES exodus_source_refs(source_id),
      source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
      occurred_at TEXT NOT NULL,
      received_at TEXT NOT NULL,
      relay_received_at TEXT,
      summary_title TEXT NOT NULL CHECK (length(trim(summary_title)) > 0 AND length(summary_title) <= 256),
      payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
      created_at TEXT NOT NULL,
      is_baseline INTEGER NOT NULL DEFAULT 0 CHECK (is_baseline IN (0, 1)),
      fact_details_json TEXT CHECK (fact_details_json IS NULL OR json_valid(fact_details_json)),
      collection_generation INTEGER NOT NULL DEFAULT 1 CHECK (collection_generation >= 1), producer_generation TEXT,
      UNIQUE (subscription_id, collection_generation, dedupe_key)
    ) STRICT
  `,
  `CREATE TABLE "exodus_observation_deliveries" (
      delivery_id TEXT PRIMARY KEY CHECK (length(trim(delivery_id)) > 0),
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      rule_id TEXT REFERENCES exodus_observation_rules(rule_id),
      rule_version INTEGER CHECK (rule_version IS NULL OR rule_version >= 1),
      channel TEXT NOT NULL CHECK (
        channel IN ('notification_view', 'worker_execution', 'deterministic_execution')
      ),
      grant_id TEXT REFERENCES exodus_automation_grants(grant_id),
      grant_revision INTEGER CHECK (grant_revision IS NULL OR grant_revision >= 1),
      coalesce_key TEXT NOT NULL CHECK (length(trim(coalesce_key)) > 0),
      event_ids_json TEXT NOT NULL CHECK (
        json_valid(event_ids_json) AND json_type(event_ids_json) = 'array'
      ),
      source_refs_json TEXT NOT NULL CHECK (
        json_valid(source_refs_json) AND json_type(source_refs_json) = 'array'
      ),
      sealed_action_json TEXT CHECK (
        sealed_action_json IS NULL OR (
          json_valid(sealed_action_json)
          AND json_type(sealed_action_json) = 'object'
          AND json_type(sealed_action_json, '$.schemaVersion') = 'integer'
          AND sealed_action_json ->> '$.schemaVersion' = 1
          AND json_type(sealed_action_json, '$.targetKind') = 'text'
          AND json_type(sealed_action_json, '$.causalRootId') = 'text'
          AND json_type(sealed_action_json, '$.causalParentId') IN ('null', 'text')
          AND json_type(sealed_action_json, '$.causalDepth') = 'integer'
          AND (sealed_action_json ->> '$.causalDepth') >= 0
          AND json_type(sealed_action_json, '$.disclosures') = 'array'
        ) IS TRUE
      ),
      timing_generation TEXT CHECK (timing_generation IS NULL OR length(trim(timing_generation)) > 0),
      due_mono_ms INTEGER CHECK (due_mono_ms IS NULL OR due_mono_ms >= 0),
      claim_generation TEXT CHECK (claim_generation IS NULL OR length(trim(claim_generation)) > 0),
      claimed_mono_ms INTEGER CHECK (claimed_mono_ms IS NULL OR claimed_mono_ms >= 0),
      status TEXT NOT NULL CHECK (
        status IN (
          'pending', 'delivered', 'admitted', 'withheld_rule_paused',
          'suppressed_quota', 'suppressed_offline', 'denied_auth', 'failed', 'unknown', 'expired', 'unsupported_source'
        )
      ),
      execution_ref TEXT CHECK (execution_ref IS NULL OR length(trim(execution_ref)) > 0),
      reason TEXT CHECK (reason IS NULL OR length(trim(reason)) > 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      CHECK ((grant_id IS NULL) = (grant_revision IS NULL)),
      CHECK ((timing_generation IS NULL) = (due_mono_ms IS NULL)),
      CHECK ((claim_generation IS NULL) = (claimed_mono_ms IS NULL)),
      CHECK (
        (
          channel = 'notification_view'
          AND rule_id IS NULL
          AND rule_version IS NULL
          AND grant_id IS NULL
          AND sealed_action_json IS NULL
          AND timing_generation IS NULL
          AND claim_generation IS NULL
          AND status IN ('pending', 'delivered', 'failed', 'unknown')
        )
        OR (
          channel IN ('worker_execution', 'deterministic_execution')
          AND rule_id IS NOT NULL
          AND rule_version IS NOT NULL
          AND status IN (
            'pending', 'admitted', 'withheld_rule_paused', 'suppressed_quota',
            'suppressed_offline', 'denied_auth', 'failed', 'unknown', 'expired', 'unsupported_source'
          )
        )
      ),
      CHECK (
        claim_generation IS NULL
        OR (sealed_action_json IS NOT NULL AND status IN ('admitted', 'failed', 'unknown'))
      ),
      UNIQUE (subscription_id, channel, coalesce_key),
      FOREIGN KEY (subscription_id, rule_id)
        REFERENCES exodus_observation_rules(subscription_id, rule_id)
    ) STRICT
  `,
  `CREATE TABLE exodus_observation_entities (
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      entity_key TEXT NOT NULL CHECK (length(trim(entity_key)) > 0),
      state_json TEXT NOT NULL CHECK (json_valid(state_json)),
      source_id TEXT NOT NULL REFERENCES exodus_source_refs(source_id),
      source_revision INTEGER NOT NULL CHECK (source_revision >= 1),
      observed_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (subscription_id, entity_key)
    ) STRICT
  `,
  `CREATE TABLE exodus_observation_changes (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      event_id TEXT UNIQUE REFERENCES exodus_observation_events(event_id),
      cursor_version INTEGER,
      interval_ordinal INTEGER,
      UNIQUE (subscription_id, cursor_version, interval_ordinal),
      FOREIGN KEY (subscription_id, cursor_version, interval_ordinal)
        REFERENCES exodus_observation_coverage_intervals(subscription_id, cursor_version, interval_ordinal),
      CHECK (
        (event_id IS NOT NULL AND cursor_version IS NULL AND interval_ordinal IS NULL)
        OR (event_id IS NULL AND cursor_version IS NOT NULL AND interval_ordinal IS NOT NULL)
      )
    ) STRICT
  `,
  `CREATE TABLE exodus_observation_consumer_cursors (
      consumer_kind TEXT NOT NULL CHECK (consumer_kind IN ('automation', 'workflow', 'awareness', 'alaya')),
      consumer_id TEXT NOT NULL CHECK (length(trim(consumer_id)) > 0),
      scope_key TEXT NOT NULL CHECK (length(trim(scope_key)) > 0),
      sequence INTEGER NOT NULL REFERENCES exodus_observation_changes(sequence),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (consumer_kind, consumer_id, scope_key)
    ) STRICT
  `,
  `CREATE TABLE exodus_observation_baselines (
      event_id TEXT PRIMARY KEY REFERENCES exodus_observation_events(event_id),
      subscription_id TEXT NOT NULL REFERENCES exodus_observation_subscriptions(subscription_id),
      collection_generation INTEGER NOT NULL CHECK (collection_generation >= 1)
    ) STRICT
  `,
  `CREATE TABLE exodus_conversation_read_cursors (
      conversation_id TEXT PRIMARY KEY REFERENCES exodus_conversations(conversation_id),
      conversation_kind TEXT NOT NULL CHECK (conversation_kind IN ('main', 'room', 'fork')),
      anchor_binding_id TEXT REFERENCES exodus_execution_bindings(binding_id),
      anchor_turn_item_id TEXT CHECK (
        anchor_turn_item_id IS NULL OR length(trim(anchor_turn_item_id)) > 0
      ),
      anchor_message_id TEXT CHECK (
        anchor_message_id IS NULL OR length(trim(anchor_message_id)) > 0
      ),
      anchor_effective_time_ms INTEGER CHECK (
        anchor_effective_time_ms IS NULL OR anchor_effective_time_ms >= 0
      ),
      read_ahead_anchors_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(read_ahead_anchors_json) AND json_type(read_ahead_anchors_json) = 'array'
      ),
      room_id TEXT REFERENCES exodus_rooms(room_id),
      room_committed_seq INTEGER CHECK (room_committed_seq IS NULL OR room_committed_seq >= 0),
      room_message_id TEXT,
      room_read_ahead_seqs_json TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(room_read_ahead_seqs_json) AND json_type(room_read_ahead_seqs_json) = 'array'
      ),
      last_device_source TEXT CHECK (
        last_device_source IS NULL OR length(trim(last_device_source)) > 0
      ),
      cursor_version INTEGER NOT NULL CHECK (cursor_version >= 1),
      marked_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (conversation_id, conversation_kind)
        REFERENCES exodus_conversations(conversation_id, kind),
      FOREIGN KEY (room_id, room_message_id)
        REFERENCES exodus_room_messages(room_id, message_id),
      CHECK (
        (
          conversation_kind = 'room'
          AND room_id IS NOT NULL
          AND room_committed_seq IS NOT NULL
          AND (room_committed_seq > 0 OR room_message_id IS NULL)
          AND anchor_binding_id IS NULL
          AND anchor_turn_item_id IS NULL
          AND anchor_message_id IS NULL
          AND anchor_effective_time_ms IS NULL
          AND read_ahead_anchors_json = '[]'
        )
        OR (
          conversation_kind IN ('main', 'fork')
          AND room_id IS NULL
          AND room_committed_seq IS NULL
          AND room_message_id IS NULL
          AND room_read_ahead_seqs_json = '[]'
          AND (
            (
              anchor_binding_id IS NULL
              AND anchor_turn_item_id IS NULL
              AND anchor_message_id IS NULL
              AND anchor_effective_time_ms IS NULL
            )
            OR (
              anchor_binding_id IS NOT NULL
              AND anchor_turn_item_id IS NOT NULL
              AND anchor_effective_time_ms IS NOT NULL
            )
          )
        )
      )
    ) STRICT
  `,
  `CREATE TABLE "exodus_source_refs" (
      source_id TEXT PRIMARY KEY,
      owner_kind TEXT NOT NULL CHECK (owner_kind IN ('bot_private', 'room', 'project', 'restricted_work', 'user_private')),
      owner_id TEXT NOT NULL CHECK (owner_kind <> 'user_private' OR owner_id = 'user'),
      native_kind TEXT NOT NULL CHECK (
        native_kind IN ('thread_message', 'room_message', 'project_file', 'work_artifact', 'environment_event', 'automation_report')
      ),
      native_scope_id TEXT NOT NULL,
      native_id TEXT NOT NULL,
      owner_bot_id TEXT GENERATED ALWAYS AS (CASE WHEN owner_kind = 'bot_private' THEN owner_id END)
        VIRTUAL REFERENCES exodus_bots(bot_id),
      author_kind TEXT NOT NULL CHECK (author_kind IN ('bot', 'user', 'system')),
      author_bot_id TEXT REFERENCES exodus_bots(bot_id),
      revision INTEGER NOT NULL CHECK (revision >= 1),
      digest TEXT NOT NULL,
      publication_status TEXT NOT NULL CHECK (publication_status IN ('committed', 'interrupted')),
      created_at TEXT NOT NULL,
      deleted_at TEXT,
      metadata_json TEXT CHECK (
        metadata_json IS NULL OR CASE
          WHEN length(metadata_json) <= 4096 AND instr(metadata_json, char(0)) = 0
            AND json_valid(metadata_json)
          THEN json_type(metadata_json) = 'object'
          ELSE 0
        END
      ), change_seq INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT '',
      CHECK ((author_bot_id IS NOT NULL) = (author_kind = 'bot')),
      CHECK (native_kind <> 'room_message' OR (owner_kind = 'room' AND owner_id = native_scope_id)),
      UNIQUE (native_kind, native_scope_id, native_id)
    ) STRICT, WITHOUT ROWID
  `,
];
