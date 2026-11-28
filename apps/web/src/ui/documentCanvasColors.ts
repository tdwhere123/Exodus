import "./tokens.css";

export function resolveDocumentCanvasColors(element: Element = document.documentElement) {
  const style = getComputedStyle(element);
  const read = (name: string) => style.getPropertyValue(name).trim();
  return {
    paper: read("--ex-document-paper"),
    ink: read("--ex-document-ink"),
    unavailableImage: read("--ex-document-unavailable-image"),
    sheet: {
      header: read("--ex-sheet-header"),
      label: read("--ex-sheet-label"),
      line: read("--ex-sheet-line"),
      edge: read("--ex-sheet-edge"),
      corner: read("--ex-sheet-corner"),
      selectedHeader: read("--ex-sheet-selected-header"),
      selectedLabel: read("--ex-sheet-selected-label"),
      accent: read("--ex-sheet-accent"),
      selection: read("--ex-sheet-selection"),
      engineGridline: read("--ex-sheet-engine-gridline"),
    },
  };
}

export type DocumentCanvasColors = ReturnType<typeof resolveDocumentCanvasColors>;
