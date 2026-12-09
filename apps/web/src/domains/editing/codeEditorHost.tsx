import { T } from "gt-react";
import { useEffect, useState, type ComponentType } from "react";

import type { CodeEditorSurfaceProps } from "./editingTypes";

const loadCodeEditor = () => import("./codeMirrorSurface");

export function CodeEditorHost(props: CodeEditorSurfaceProps) {
  const [Surface, setSurface] = useState<ComponentType<CodeEditorSurfaceProps> | null>(null);
  const [failed, setFailed] = useState(false);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- CodeMirror stays out of the first-screen bundle until an editor mounts.
  useEffect(() => {
    let active = true;
    void loadCodeEditor()
      .then((module) => {
        if (active) setSurface(() => module.CodeMirrorSurface);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);

  if (failed) {
    return (
      <p data-slot="project-file-editor-notice" role="alert">
        <T>The code editor failed to load.</T>
      </p>
    );
  }
  if (!Surface) {
    return (
      <p data-slot="project-file-editor-notice" role="status">
        <T>Loading editor…</T>
      </p>
    );
  }
  return <Surface {...props} />;
}
