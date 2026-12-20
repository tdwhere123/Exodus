import { IDLE_COMPACTION_TEXT } from "@exodus/contracts/execution";

// SQLite's trim needs the characters JavaScript's String.prototype.trim removes spelled out.
const JAVASCRIPT_TRIM_WHITESPACE =
  " \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

const text = `json_extract(payload_json, '$.text')`;
const whitespace = `'${JAVASCRIPT_TRIM_WHITESPACE}'`;

/**
 * A user message that may be a slash command, whose turns defer context to the next one. The
 * partial index on it is only used when the read spells this text the same way.
 */
export const DEFERRED_COMMAND_MESSAGE_CONDITION = `role = 'user' AND trim(${text}, ${whitespace}) GLOB '/*'`;

// Match isCompactionCommandMessage without loading a conversation: inspect one delimiter
// past the command so "/compact notes" is maintenance but "/compacted" still counts.
export function compactionPromptCondition(alias?: "message" | "prompt"): string {
  const payload = alias ? `${alias}.payload_json` : "payload_json";
  const text = `json_extract(${payload}, '$.text')`;
  const prefix = `substr(ltrim(${text}, ${whitespace}), 1, ${IDLE_COMPACTION_TEXT.length + 1})`;
  return `(
    lower(rtrim(${prefix}, ${whitespace})) = '${IDLE_COMPACTION_TEXT}'
    AND coalesce(json_array_length(${payload}, '$.attachments'), 0) = 0
  )`;
}

export const CONVERSATION_USER_MESSAGE_CONDITION = `role = 'user' AND NOT ${compactionPromptCondition()}`;
