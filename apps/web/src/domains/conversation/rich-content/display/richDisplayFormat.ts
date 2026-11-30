import type {
  RichArtifactPreviewComponent,
  RichComponentInvalidationReason,
  RichExcerptRange,
  RichTableCellValue,
  RichTableColumn,
  RichTableSortSpec,
} from "@exodus/contracts/content";
import type { SourceAuthor } from "@exodus/contracts/source";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

// oxlint-disable-next-line exodus/no-em-dash-copy -- unknown metric and empty cell placeholder, never prose
export const UNKNOWN_DISPLAY_VALUE = "—";

export function nextTableSortDirection(
  activeColumnKey: string | null,
  activeDirection: "asc" | "desc" | "none",
  targetColumnKey: string,
  defaultSort?: RichTableSortSpec | undefined,
): "asc" | "desc" | "none" {
  if (activeColumnKey !== targetColumnKey || activeDirection === "none") {
    return "asc";
  }
  if (activeDirection === "asc") {
    return "desc";
  }
  // When the defaultSort is on this same column, returning "none" would fall back to defaultSort.
  if (defaultSort !== undefined && defaultSort.columnKey === targetColumnKey) {
    return "asc";
  }
  return "none";
}

export function formatMetricDisplayValue(value: string | number | null | undefined): {
  readonly text: string;
  readonly unknown: boolean;
} {
  if (value === null || value === undefined) {
    return { text: UNKNOWN_DISPLAY_VALUE, unknown: true };
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? { text: String(value), unknown: false }
      : { text: UNKNOWN_DISPLAY_VALUE, unknown: true };
  }
  const trimmed = value.trim();
  return trimmed.length > 0
    ? { text: trimmed, unknown: false }
    : { text: UNKNOWN_DISPLAY_VALUE, unknown: true };
}

export function formatTableCellText(
  value: RichTableCellValue | undefined,
  resolve: MessageResolver = m,
): { readonly text: string; readonly unknown: boolean } {
  if (value === null || value === undefined) {
    return { text: UNKNOWN_DISPLAY_VALUE, unknown: true };
  }
  if (typeof value === "boolean") {
    return { text: value ? resolve(msg("Yes")) : resolve(msg("No")), unknown: false };
  }
  if (typeof value === "number") {
    return Number.isFinite(value)
      ? { text: String(value), unknown: false }
      : { text: UNKNOWN_DISPLAY_VALUE, unknown: true };
  }
  return value.length > 0
    ? { text: value, unknown: false }
    : { text: UNKNOWN_DISPLAY_VALUE, unknown: true };
}

export function resolveColumnAlignment(column: RichTableColumn): "left" | "center" | "right" {
  if (column.align !== undefined) return column.align;
  return column.valueType === "number" ? "right" : "left";
}

export function formatByteSize(byteSize: number): string {
  if (!Number.isFinite(byteSize) || byteSize < 0) return UNKNOWN_DISPLAY_VALUE;
  if (byteSize < 1024) return `${Math.round(byteSize)} B`;
  if (byteSize < 1024 * 1024) return `${(byteSize / 1024).toFixed(1)} KB`;
  return `${(byteSize / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatExcerptRange(
  range: RichExcerptRange,
  resolve: MessageResolver = m,
): string | null {
  if (range.startLine !== undefined && range.endLine !== undefined) {
    return range.startLine === range.endLine
      ? resolve(msg("Line {line}", { line: range.startLine }))
      : resolve(msg("Lines {start}-{end}", { start: range.startLine, end: range.endLine }));
  }
  if (range.startLine !== undefined) {
    return resolve(msg("Line {line}", { line: range.startLine }));
  }
  if (range.startOffset !== undefined && range.endOffset !== undefined) {
    return resolve(msg("Chars {start}-{end}", { start: range.startOffset, end: range.endOffset }));
  }
  return range.anchor ?? null;
}

export function resolveAuthorDisplay(
  author: SourceAuthor,
  authorLabel: string | undefined,
  resolve: MessageResolver = m,
): string {
  if (authorLabel?.trim()) return authorLabel.trim();
  switch (author.kind) {
    case "bot":
      return author.botId;
    case "user":
      return resolve(msg("You"));
    case "system":
      return resolve(msg("System"));
  }
}

export function describeSourceInvalidation(
  reason: RichComponentInvalidationReason,
  resolve: MessageResolver = m,
): {
  readonly badge: string;
  readonly title: string;
  readonly description: string;
  readonly variant: "warning" | "error";
} {
  switch (reason) {
    case "project_grant_revoked":
      return {
        badge: resolve(msg("Revoked")),
        title: resolve(msg("Source access revoked")),
        description: resolve(msg("Project access for this source was revoked.")),
        variant: "error",
      };
    case "unauthorized":
      return {
        badge: resolve(msg("Unauthorized")),
        title: resolve(msg("Source access denied")),
        description: resolve(msg("You no longer have permission to view this source.")),
        variant: "error",
      };
    case "revision_mismatch":
      return {
        badge: resolve(msg("Changed")),
        title: resolve(msg("Source changed")),
        description: resolve(
          msg("The underlying source was modified after this reference was captured."),
        ),
        variant: "warning",
      };
    case "deleted":
      return {
        badge: resolve(msg("Deleted")),
        title: resolve(msg("Source deleted")),
        description: resolve(msg("The referenced source has been deleted.")),
        variant: "error",
      };
    case "not_found":
      return {
        badge: resolve(msg("Unavailable")),
        title: resolve(msg("Source unavailable")),
        description: resolve(msg("The referenced source could not be found.")),
        variant: "warning",
      };
  }
}

export function describeArtifactLocation(
  component: RichArtifactPreviewComponent,
  resolve: MessageResolver = m,
): string | null {
  const location = component.metadata?.location;
  if (location === undefined) return null;
  switch (location.kind) {
    case "project_relative":
      return location.relativePath;
    case "managed_attachment":
      return resolve(msg("Managed attachment"));
    case "inline_data":
      return resolve(msg("Inline artifact"));
  }
}
