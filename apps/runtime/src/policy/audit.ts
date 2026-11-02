import type { AuditRecord } from "./types.js";

/** Injectable audit sink; default is an in-memory append log. */
export type AuditSink = {
  append(record: AuditRecord): void;
  list(): readonly AuditRecord[];
};

export function createMemoryAuditSink(): AuditSink {
  const records: AuditRecord[] = [];
  return {
    append(record) {
      records.push(record);
    },
    list() {
      return records;
    },
  };
}
