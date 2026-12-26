import { T, useGT } from "gt-react";
import type { FormatConversionFailure } from "./conversionCatalog";

export function ConversionLossReview({
  review,
  pending,
  sheetName,
  accepted,
  onSheetChange,
  onAccept,
}: {
  readonly review: FormatConversionFailure;
  readonly pending: boolean;
  readonly sheetName: string | undefined;
  readonly accepted: boolean;
  readonly onSheetChange: (name: string) => void;
  readonly onAccept: (accepted: boolean) => void;
}) {
  const gt = useGT();
  const labels: Record<string, string> = {
    "Column headers are lost when a table without records becomes a JSON array.": gt(
      "Column headers are lost when a table without records becomes a JSON array.",
    ),
    "Missing JSON fields become empty strings.": gt("Missing JSON fields become empty strings."),
    "Nested JSON objects and arrays become JSON text in cells.": gt(
      "Nested JSON objects and arrays become JSON text in cells.",
    ),
    "JSON row arrays become a table whose first row is the column header.": gt(
      "JSON row arrays become a table whose first row is the column header.",
    ),
    "The single JSON object becomes a one-row table.": gt(
      "The single JSON object becomes a one-row table.",
    ),
    "Rich text formatting is removed; text is retained.": gt(
      "Rich text formatting is removed; text is retained.",
    ),
    "Numbers outside the safe numeric range become text.": gt(
      "Numbers outside the safe numeric range become text.",
    ),
    "Date or error cell types become text.": gt("Date or error cell types become text."),
    "Formulas are replaced by their cached values, or empty cells when no cache exists.": gt(
      "Formulas are replaced by their cached values, or empty cells when no cache exists.",
    ),
    "Cell styles and number/date display formats are removed; stored values are retained.": gt(
      "Cell styles and number/date display formats are removed; stored values are retained.",
    ),
    "Merged cell layout is removed.": gt("Merged cell layout is removed."),
    "CSV cannot retain number, boolean, or null types; cells become text and null becomes empty text.":
      gt(
        "CSV cannot retain number, boolean, or null types; cells become text and null becomes empty text.",
      ),
  };
  const label = (loss: string) => {
    const omitted = /^Worksheets not exported: (.*)\.$/s.exec(loss);
    return omitted
      ? gt("Worksheets not exported: {names}.", { names: omitted[1] ?? "" })
      : (labels[loss] ?? loss);
  };
  return (
    <div role="note">
      <p>
        <T>Review the losses before exporting a copy. Your original file is kept.</T>
      </p>
      {review.sheets && review.sheets.length > 0 ? (
        <fieldset disabled={pending}>
          <legend>
            <T>Worksheet to export</T>
          </legend>
          {review.sheets.map((name) => (
            <label key={name}>
              <input
                type="radio"
                name="conversion-sheet"
                checked={sheetName === name}
                onChange={() => onSheetChange(name)}
              />
              {name}
            </label>
          ))}
        </fieldset>
      ) : null}
      <ul>
        {review.losses?.map((loss) => (
          <li key={loss}>{label(loss)}</li>
        ))}
      </ul>
      {review.losses && review.losses.length > 0 ? (
        <label>
          <input
            type="checkbox"
            disabled={pending}
            checked={accepted}
            onChange={(event) => onAccept(event.currentTarget.checked)}
          />
          <T>I accept these losses in the exported copy.</T>
        </label>
      ) : null}
    </div>
  );
}
