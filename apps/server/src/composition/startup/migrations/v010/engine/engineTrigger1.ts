// Exodus 0.1.0 fresh schema. One entry is one SQLite statement (including complete triggers).
export const engineTrigger1Ddl = [
  `CREATE TRIGGER orchestration_v2_message_search_insert
    AFTER INSERT ON orchestration_v2_projection_messages
    WHEN new.streaming = 0
      AND new.search_text IS NOT NULL
    BEGIN
      INSERT INTO orchestration_v2_message_search (rowid, text)
      VALUES (new.rowid, new.search_text);
    END`,
  `CREATE TRIGGER orchestration_v2_message_search_update
    AFTER UPDATE ON orchestration_v2_projection_messages
    WHEN (old.streaming = 0 OR new.streaming = 0)
      AND (
        old.streaming IS NOT new.streaming
        OR old.search_text IS NOT new.search_text
      )
    BEGIN
      DELETE FROM orchestration_v2_message_search
      WHERE rowid = old.rowid AND old.streaming = 0 AND old.search_text IS NOT NULL;
      INSERT INTO orchestration_v2_message_search (rowid, text)
      SELECT new.rowid, new.search_text
      WHERE new.streaming = 0 AND new.search_text IS NOT NULL;
    END`,
  `CREATE TRIGGER orchestration_v2_message_search_delete
    AFTER DELETE ON orchestration_v2_projection_messages
    WHEN old.streaming = 0 AND old.search_text IS NOT NULL
    BEGIN
      DELETE FROM orchestration_v2_message_search WHERE rowid = old.rowid;
    END`,
];
