/* oxlint-disable react/no-array-index-key -- Sheet tabs stay keyed by workbook order. */
import { formatAttachmentSize } from "@exodus/client-runtime/content";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import VirtualTablePreview from "~/domains/files/preview-core/data/VirtualTablePreview";
import { FileSurfaceNotice } from "~/domains/files/preview-core/fileSurfaceChrome";
import { m } from "~/i18n/messages";
import type { WorkbookSheetSummary } from "../officePreviewProtocol";

export default function XlsxTablePreview(props: {
  readonly name: string;
  readonly sheets: readonly WorkbookSheetSummary[];
  readonly sizeBytes?: number | undefined;
  readonly getRows: (sheet: number, page: number) => readonly (readonly string[])[] | undefined;
  readonly loadPage: (sheet: number, page: number) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [activeSheet, setActiveSheet] = useState(0);
  const sheetIndex = activeSheet < props.sheets.length ? activeSheet : 0;
  const sheet = props.sheets[sheetIndex];
  const sheetName = (index: number) =>
    props.sheets[index]?.name ?? gt("Sheet {number}", { number: String(index + 1) });
  const sizeDetails =
    props.sizeBytes !== undefined
      ? ` · ${props.sizeBytes === 0 ? gt("0 bytes") : formatAttachmentSize(props.sizeBytes, messages)}`
      : "";

  if (!sheet) {
    return (
      <p className="p-6 text-xs text-(color:--ex-text-muted)">
        {m(msg("This workbook has no visible sheets."))}
      </p>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-1 border-b border-(--ex-border)/60 px-3 py-2 text-xs text-(color:--ex-text-muted) tabular-nums"
        role="status"
      >
        {gt("Sheet {page} of {count}", {
          page: String(sheetIndex + 1),
          count: String(props.sheets.length),
        })}{" "}
        ·{" "}
        {gt("{count, plural, one {{formatted} row} other {{formatted} rows}}", {
          count: sheet.rowCount,
          formatted: sheet.rowCount.toLocaleString(),
        })}{" "}
        ·{" "}
        {gt("{count, plural, one {{formatted} column} other {{formatted} columns}}", {
          count: sheet.columns,
          formatted: sheet.columns.toLocaleString(),
        })}
        {sizeDetails}
      </div>
      <FileSurfaceNotice>
        {sheet.truncated
          ? gt(
              "Cell values only. Charts, images, and formatting are not shown. Preview limited to 250,000 rows, 1,024 columns, and bounded cell text.",
            )
          : gt("Cell values only. Charts, images, and formatting are not shown.")}
      </FileSurfaceNotice>
      {sheet.rowCount === 0 ? (
        <div className="min-h-0 flex-1">
          <p className="p-6 text-xs text-(color:--ex-text-muted)">
            <T>This sheet is empty.</T>
          </p>
        </div>
      ) : (
        <VirtualTablePreview
          key={sheetIndex}
          name={`${props.name}: ${sheetName(sheetIndex)}`}
          count={sheet.rowCount}
          columns={sheet.columns}
          getRows={(pageIndex) => props.getRows(sheetIndex, pageIndex)}
          loadPage={(pageIndex) => props.loadPage(sheetIndex, pageIndex)}
        />
      )}
      <div
        role="tablist"
        aria-label={gt("Sheets")}
        className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-t border-(--ex-border) px-2"
        onKeyDown={(event) => {
          const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
          const current = Array.from(buttons).findIndex((button) => button === event.target);
          const next =
            event.key === "ArrowRight"
              ? (current + 1) % props.sheets.length
              : event.key === "ArrowLeft"
                ? (current + props.sheets.length - 1) % props.sheets.length
                : event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? props.sheets.length - 1
                    : -1;
          if (next < 0) return;
          event.preventDefault();
          setActiveSheet(next);
          buttons[next]?.focus();
        }}
      >
        {props.sheets.map((item, index) => (
          <button
            key={index}
            type="button"
            role="tab"
            aria-selected={index === sheetIndex}
            tabIndex={index === sheetIndex ? 0 : -1}
            onClick={() => setActiveSheet(index)}
            className="h-7 shrink-0 rounded-md px-2.5 text-xs text-(color:--ex-text-muted) hover:bg-(--ex-hover-fill) hover:text-(color:--ex-text) aria-selected:bg-(--ex-selected-fill) aria-selected:font-medium aria-selected:text-(color:--ex-text)"
          >
            {item.name ?? sheetName(index)}
          </button>
        ))}
      </div>
    </div>
  );
}
