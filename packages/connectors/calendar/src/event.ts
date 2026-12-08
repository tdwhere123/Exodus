export interface CalendarAttendee {
  readonly name: string;
}

/** One bounded calendar occurrence. External text is already sanitized. */
export interface CalendarEvent {
  readonly key: string;
  readonly uid: string;
  readonly recurrenceId: string | null;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly allDay: boolean;
  readonly summary: string;
  readonly location: string | null;
  readonly cancelled: boolean;
  readonly attendees: ReadonlyArray<CalendarAttendee>;
  readonly href?: string;
  /** Provider id in one calendar. Google cancellations resolve through this, not iCalUID. */
  readonly sourceId?: string;
}

export interface CalendarWindow {
  readonly startMs: number;
  readonly endMs: number;
  readonly nowMs: number;
  readonly reminderLeadMs: number;
}

export function eventKey(uid: string, recurrenceId: string | null): string {
  return `${uid}\t${recurrenceId ?? ""}`;
}

export function overlapsWindow(event: CalendarEvent, window: CalendarWindow): boolean {
  const start = Date.parse(event.startsAt);
  const end = Date.parse(event.endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  return start < window.endMs && Math.max(end, start + 1) > window.startMs;
}
