// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const engineTrigger1Ddl = [
  `CREATE TRIGGER orchestration_v2_message_search_insert
    AFTER INSERT ON orchestration_v2_projection_messages
    WHEN new.streaming = 0
      AND (
        new.role = 'assistant'
        OR (
          new.role = 'user'
          AND COALESCE(json_extract(new.payload_json, '$.createdBy'), 'user') = 'user'
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads AS subagent_threads
        WHERE subagent_threads.thread_id = new.thread_id
          AND json_extract(subagent_threads.payload_json, '$.lineage.relationshipToParent') = 'subagent'
      )
      AND CASE
        WHEN substr(json_extract(new.payload_json, '$.text'), 1, 11) = 'Ultrathink:' COLLATE NOCASE
          THEN ltrim(substr(json_extract(new.payload_json, '$.text'), 12), '	
\r                  　﻿')
        ELSE json_extract(new.payload_json, '$.text')
      END COLLATE BINARY <> '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'
    BEGIN
      INSERT INTO orchestration_v2_message_search (rowid, text)
      SELECT new.rowid, replace(replace(COALESCE(new.search_text, json_extract(new.payload_json, '$.text')), '’', ''''), '‘', '''')
      WHERE json_extract(new.payload_json, '$.text') IS NOT NULL;
    END`,
  `CREATE TRIGGER orchestration_v2_message_search_update
    AFTER UPDATE ON orchestration_v2_projection_messages
    WHEN (old.streaming = 0 OR new.streaming = 0)
      AND (
        old.streaming IS NOT new.streaming
        OR old.role IS NOT new.role
        OR replace(replace(COALESCE(old.search_text, json_extract(old.payload_json, '$.text')), '’', ''''), '‘', '''')
          IS NOT replace(replace(COALESCE(new.search_text, json_extract(new.payload_json, '$.text')), '’', ''''), '‘', '''')
        OR json_extract(old.payload_json, '$.createdBy')
          IS NOT json_extract(new.payload_json, '$.createdBy')
      )
    BEGIN
      DELETE FROM orchestration_v2_message_search WHERE rowid = old.rowid AND old.streaming = 0;
      INSERT INTO orchestration_v2_message_search (rowid, text)
      SELECT new.rowid, replace(replace(COALESCE(new.search_text, json_extract(new.payload_json, '$.text')), '’', ''''), '‘', '''')
      WHERE new.streaming = 0
      AND (
        new.role = 'assistant'
        OR (
          new.role = 'user'
          AND COALESCE(json_extract(new.payload_json, '$.createdBy'), 'user') = 'user'
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_threads AS subagent_threads
        WHERE subagent_threads.thread_id = new.thread_id
          AND json_extract(subagent_threads.payload_json, '$.lineage.relationshipToParent') = 'subagent'
      )
      AND CASE
        WHEN substr(json_extract(new.payload_json, '$.text'), 1, 11) = 'Ultrathink:' COLLATE NOCASE
          THEN ltrim(substr(json_extract(new.payload_json, '$.text'), 12), '	
\r                  　﻿')
        ELSE json_extract(new.payload_json, '$.text')
      END COLLATE BINARY <> '[User attached one or more files without additional text. Respond using the conversation context and the attached files.]'
      AND json_extract(new.payload_json, '$.text') IS NOT NULL;
    END`,
  `CREATE TRIGGER orchestration_v2_message_search_delete
    AFTER DELETE ON orchestration_v2_projection_messages
    WHEN old.streaming = 0
    BEGIN
      DELETE FROM orchestration_v2_message_search WHERE rowid = old.rowid;
    END`,
  `CREATE TRIGGER orchestration_v2_turn_item_counts_insert
    AFTER INSERT ON orchestration_v2_projection_turn_items
    BEGIN
      INSERT INTO orchestration_v2_projection_turn_item_counts (thread_id, run_key, item_count)
      VALUES (new.thread_id, COALESCE(new.run_id, ''), 1)
      ON CONFLICT (thread_id, run_key) DO UPDATE SET item_count = item_count + 1;
    END`,
  `CREATE TRIGGER orchestration_v2_turn_item_counts_update
    AFTER UPDATE OF thread_id, run_id ON orchestration_v2_projection_turn_items
    WHEN old.thread_id IS NOT new.thread_id OR old.run_id IS NOT new.run_id
    BEGIN
      UPDATE orchestration_v2_projection_turn_item_counts SET item_count = item_count - 1
      WHERE thread_id = old.thread_id AND run_key = COALESCE(old.run_id, '');
      DELETE FROM orchestration_v2_projection_turn_item_counts
      WHERE thread_id = old.thread_id AND run_key = COALESCE(old.run_id, '') AND item_count <= 0;
      INSERT INTO orchestration_v2_projection_turn_item_counts (thread_id, run_key, item_count)
      VALUES (new.thread_id, COALESCE(new.run_id, ''), 1)
      ON CONFLICT (thread_id, run_key) DO UPDATE SET item_count = item_count + 1;
    END`,
  `CREATE TRIGGER orchestration_v2_turn_item_counts_delete
    AFTER DELETE ON orchestration_v2_projection_turn_items
    BEGIN
      UPDATE orchestration_v2_projection_turn_item_counts SET item_count = item_count - 1
      WHERE thread_id = old.thread_id AND run_key = COALESCE(old.run_id, '');
      DELETE FROM orchestration_v2_projection_turn_item_counts
      WHERE thread_id = old.thread_id AND run_key = COALESCE(old.run_id, '') AND item_count <= 0;
    END`,
  `CREATE TRIGGER orchestration_v2_thread_item_counts_count_insert
    AFTER INSERT ON orchestration_v2_projection_turn_item_counts
    WHEN new.run_key = ''
      OR EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE run_id = new.run_key)
    BEGIN
      INSERT INTO orchestration_v2_projection_thread_item_counts (thread_id, item_count)
      VALUES (new.thread_id, new.item_count)
      ON CONFLICT (thread_id) DO UPDATE SET item_count = item_count + excluded.item_count;
    END`,
  `CREATE TRIGGER orchestration_v2_thread_item_counts_count_update
    AFTER UPDATE ON orchestration_v2_projection_turn_item_counts
    BEGIN
      UPDATE orchestration_v2_projection_thread_item_counts
      SET item_count = item_count - old.item_count
      WHERE thread_id = old.thread_id
        AND (old.run_key = ''
          OR EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE run_id = old.run_key));
      INSERT INTO orchestration_v2_projection_thread_item_counts (thread_id, item_count)
      SELECT new.thread_id, new.item_count
      WHERE new.run_key = ''
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE run_id = new.run_key)
      ON CONFLICT (thread_id) DO UPDATE SET item_count = item_count + excluded.item_count;
      DELETE FROM orchestration_v2_projection_thread_item_counts
      WHERE thread_id = old.thread_id AND item_count <= 0;
    END`,
  `CREATE TRIGGER orchestration_v2_thread_item_counts_count_delete
    AFTER DELETE ON orchestration_v2_projection_turn_item_counts
    WHEN old.run_key = ''
      OR EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE run_id = old.run_key)
    BEGIN
      UPDATE orchestration_v2_projection_thread_item_counts
      SET item_count = item_count - old.item_count
      WHERE thread_id = old.thread_id;
      DELETE FROM orchestration_v2_projection_thread_item_counts
      WHERE thread_id = old.thread_id AND item_count <= 0;
    END`,
  `CREATE TRIGGER orchestration_v2_thread_item_counts_run_insert
    AFTER INSERT ON orchestration_v2_projection_runs
    BEGIN
      INSERT INTO orchestration_v2_projection_thread_item_counts (thread_id, item_count)
      SELECT thread_id, COUNT(*)
      FROM orchestration_v2_projection_turn_items
      WHERE run_id = new.run_id
      GROUP BY thread_id
      ON CONFLICT (thread_id) DO UPDATE SET item_count = item_count + excluded.item_count;
    END`,
  `CREATE TRIGGER orchestration_v2_thread_item_counts_run_delete
    AFTER DELETE ON orchestration_v2_projection_runs
    BEGIN
      UPDATE orchestration_v2_projection_thread_item_counts
      SET item_count = item_count - (
        SELECT COUNT(*)
        FROM orchestration_v2_projection_turn_items item
        WHERE item.run_id = old.run_id
          AND item.thread_id = orchestration_v2_projection_thread_item_counts.thread_id
      )
      WHERE thread_id IN (
        SELECT thread_id FROM orchestration_v2_projection_turn_items WHERE run_id = old.run_id
      );
      DELETE FROM orchestration_v2_projection_thread_item_counts
      WHERE item_count <= 0 AND thread_id IN (
        SELECT thread_id FROM orchestration_v2_projection_turn_items WHERE run_id = old.run_id
      );
    END`,
];
