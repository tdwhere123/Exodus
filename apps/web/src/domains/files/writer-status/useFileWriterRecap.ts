import { useState } from "react";

import {
  computeFileEditSummary,
  type ActiveFileWriter,
  type FileEditSummary,
} from "./fileEditHighlights";

export interface WriterEditRecapState {
  readonly writer: ActiveFileWriter;
  readonly summary: FileEditSummary;
}

export function useFileWriterRecap(
  relativePath: string | null,
  activeWriter: ActiveFileWriter | null,
) {
  const [state, setState] = useState<{
    readonly path: string | null;
    readonly lastWriter: ActiveFileWriter | null;
    readonly recap: WriterEditRecapState | null;
    readonly comparing: boolean;
  }>({ path: relativePath, lastWriter: activeWriter, recap: null, comparing: false });

  if (state.path !== relativePath) {
    setState({ path: relativePath, lastWriter: activeWriter, recap: null, comparing: false });
  } else if (activeWriter !== null && state.lastWriter !== activeWriter) {
    setState({ ...state, lastWriter: activeWriter });
  }

  const isCurrentPath = state.path === relativePath;
  const recap = isCurrentPath ? state.recap : null;
  const comparing = isCurrentPath && state.comparing && recap !== null;

  function recordExternalChange(
    previousContents: string,
    nextContents: string,
  ): FileEditSummary | null {
    if (relativePath === null) return null;
    const attributedWriter = activeWriter ?? (isCurrentPath ? state.lastWriter : null);
    if (attributedWriter === null) return null;
    const baseline =
      isCurrentPath && state.recap && activeWriter !== null
        ? state.recap.summary.previousContents
        : previousContents;
    const summary = computeFileEditSummary(relativePath, baseline, nextContents);
    if (summary === null) return null;
    setState({
      path: relativePath,
      lastWriter: attributedWriter,
      recap: { writer: attributedWriter, summary },
      comparing: false,
    });
    return summary;
  }

  function dismiss() {
    setState({ path: relativePath, lastWriter: activeWriter, recap: null, comparing: false });
  }

  function toggleCompare() {
    setState((current) =>
      current.path === relativePath && current.recap !== null
        ? { ...current, comparing: !current.comparing }
        : current,
    );
  }

  return { recap, comparing, recordExternalChange, dismiss, toggleCompare };
}

export function usePreviewWriterRecap(
  relativePath: string | null,
  text: string | null | undefined,
  activeWriter: ActiveFileWriter | null,
) {
  const currentText = text ?? null;
  const [tracked, setTracked] = useState<{
    readonly path: string | null;
    readonly text: string | null;
    readonly lastWriter: ActiveFileWriter | null;
    readonly recap: WriterEditRecapState | null;
    readonly comparing: boolean;
  }>({
    path: relativePath,
    text: currentText,
    lastWriter: activeWriter,
    recap: null,
    comparing: false,
  });

  if (tracked.path !== relativePath) {
    setTracked({
      path: relativePath,
      text: currentText,
      lastWriter: activeWriter,
      recap: null,
      comparing: false,
    });
  } else if (currentText !== null && tracked.text !== currentText) {
    const attributedWriter = activeWriter ?? tracked.lastWriter;
    const nextRecap =
      relativePath !== null && tracked.text !== null && attributedWriter !== null
        ? (() => {
            const baseline =
              tracked.recap && activeWriter !== null
                ? tracked.recap.summary.previousContents
                : tracked.text;
            const summary = computeFileEditSummary(relativePath, baseline, currentText);
            return summary ? { writer: attributedWriter, summary } : tracked.recap;
          })()
        : tracked.recap;
    setTracked({
      path: relativePath,
      text: currentText,
      lastWriter: activeWriter ?? tracked.lastWriter,
      recap: nextRecap,
      comparing: nextRecap ? tracked.comparing : false,
    });
  } else if (activeWriter !== null && tracked.lastWriter !== activeWriter) {
    setTracked({ ...tracked, lastWriter: activeWriter });
  }

  const recap = tracked.path === relativePath ? tracked.recap : null;
  const comparing = tracked.path === relativePath && tracked.comparing && recap !== null;

  return {
    recap,
    comparing,
    toggleCompare() {
      setTracked((current) =>
        current.path === relativePath && current.recap !== null
          ? { ...current, comparing: !current.comparing }
          : current,
      );
    },
    dismiss() {
      setTracked((current) => ({
        ...current,
        lastWriter: activeWriter,
        recap: null,
        comparing: false,
      }));
    },
  };
}
