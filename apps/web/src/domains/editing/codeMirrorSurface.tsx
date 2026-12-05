import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { Extension } from "@codemirror/state";

import type { CodeEditorSurfaceProps } from "./editingTypes";

const editorHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, class: "ex-cm-keyword" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], class: "ex-cm-comment" },
  { tag: tags.string, class: "ex-cm-string" },
  { tag: [tags.number, tags.bool, tags.null], class: "ex-cm-literal" },
  { tag: tags.function(tags.variableName), class: "ex-cm-function" },
  { tag: [tags.typeName, tags.className], class: "ex-cm-type" },
  { tag: [tags.tagName, tags.attributeName], class: "ex-cm-tag" },
  { tag: tags.heading, class: "ex-cm-heading" },
  { tag: tags.operator, class: "ex-cm-operator" },
]);

function readOnlyExtensions(readOnly: boolean): Extension {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
}

function editorNewlines(contents: string) {
  return contents.replaceAll("\r\n", "\n");
}

const shellLanguage = StreamLanguage.define({
  startState: () => ({}),
  token(stream) {
    if (stream.eatSpace()) return null;
    if (stream.match(/^#.*/)) return "comment";
    if (stream.match(/^(?:'[^']*'|"[^"]*")/)) return "string";
    if (stream.match(/^\$\{[^}]+\}|^\$[A-Za-z_][\w]*|^\$[0-9#@*?!-]/)) return "variableName";
    if (
      stream.match(
        /^(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|in|function|return|export|local|echo|cd|set|unset)\b/,
      )
    ) {
      return "keyword";
    }
    if (stream.match(/^[A-Za-z_][\w]*=/)) return "definition";
    if (stream.match(/^[0-9]+/)) return "number";
    if (stream.match(/^[|&;<>()]+/)) return "operator";
    stream.next();
    return null;
  },
  tokenTable: {
    comment: tags.comment,
    string: tags.string,
    variableName: tags.variableName,
    keyword: tags.keyword,
    definition: tags.definition(tags.variableName),
    number: tags.number,
    operator: tags.operator,
  },
});

async function loadLanguage(label: string): Promise<Extension | null> {
  switch (label) {
    case "js":
    case "mjs":
    case "cjs":
      return (await import("@codemirror/lang-javascript")).javascript();
    case "jsx":
      return (await import("@codemirror/lang-javascript")).javascript({ jsx: true });
    case "ts":
    case "mts":
    case "cts":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true });
    case "tsx":
      return (await import("@codemirror/lang-javascript")).javascript({
        jsx: true,
        typescript: true,
      });
    case "json":
      return (await import("@codemirror/lang-json")).json();
    case "py":
      return (await import("@codemirror/lang-python")).python();
    case "rs":
      return (await import("@codemirror/lang-rust")).rust();
    case "go":
      return (await import("@codemirror/lang-go")).go();
    case "css":
    case "scss":
    case "less":
      return (await import("@codemirror/lang-css")).css();
    case "html":
    case "htm":
      return (await import("@codemirror/lang-html")).html();
    case "yaml":
    case "yml":
      return (await import("@codemirror/lang-yaml")).yaml();
    case "sql":
      return (await import("@codemirror/lang-sql")).sql();
    case "md":
    case "mdx":
    case "markdown":
      return (await import("@codemirror/lang-markdown")).markdown();
    case "sh":
    case "bash":
    case "zsh":
    case "fish":
      return shellLanguage;
    default:
      return null;
  }
}

export function CodeMirrorSurface({
  contents,
  readOnly,
  language,
  label,
  onChange,
  onSelection,
}: CodeEditorSurfaceProps) {
  const parent = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSelectionRef = useRef(onSelection);
  const languageCompartment = useRef(new Compartment());
  const readOnlyCompartment = useRef(new Compartment());
  const initial = useRef({ contents, readOnly, label });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the mounted editor calls the latest change handler without being recreated.
  useEffect(() => {
    onChangeRef.current = onChange;
    onSelectionRef.current = onSelection;
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- one editor instance per file session; later props sync below.
  useLayoutEffect(() => {
    const parentEl = parent.current;
    if (!parentEl) return;
    const release = { tab: false };
    const view = new EditorView({
      parent: parentEl,
      state: EditorState.create({
        doc: editorNewlines(initial.current.contents),
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          foldGutter(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          indentUnit.of("  "),
          syntaxHighlighting(editorHighlightStyle),
          keymap.of([...searchKeymap, ...historyKeymap, ...foldKeymap, ...defaultKeymap]),
          Prec.highest(
            keymap.of([
              {
                key: "Escape",
                run: () => {
                  release.tab = true;
                  return false;
                },
              },
              {
                key: "Tab",
                run: (editor) => {
                  if (release.tab) {
                    release.tab = false;
                    editor.contentDOM.blur();
                    return true;
                  }
                  editor.dispatch(editor.state.replaceSelection("  "));
                  return true;
                },
              },
            ]),
          ),
          EditorView.lineWrapping,
          EditorView.theme({
            "&": { height: "100%" },
            ".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit" },
          }),
          languageCompartment.current.of([]),
          readOnlyCompartment.current.of(readOnlyExtensions(initial.current.readOnly)),
          EditorView.contentAttributes.of({ "aria-label": initial.current.label }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
            if (update.docChanged || update.selectionSet) {
              const range = update.state.selection.main;
              onSelectionRef.current(range.empty ? null : { start: range.from, end: range.to });
            }
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- CodeMirror owns the document; this keeps that document in step with the saved draft.
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
    onSelectionRef.current = onSelection;
    const view = viewRef.current;
    if (!view) return;
    const next = editorNewlines(contents);
    if (view.state.doc.toString() !== next) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
    }
    view.dispatch({
      effects: readOnlyCompartment.current.reconfigure(readOnlyExtensions(readOnly)),
    });
  }, [contents, readOnly, onChange, onSelection]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- language packages load after the editor frame and are dropped if the file changes.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    let active = true;
    void loadLanguage(language).then((extension) => {
      if (!active || viewRef.current !== view) return;
      view.dispatch({
        effects: languageCompartment.current.reconfigure(extension ?? []),
      });
    });
    return () => {
      active = false;
    };
  }, [language]);

  return <div ref={parent} data-slot="code-editor-host" />;
}
