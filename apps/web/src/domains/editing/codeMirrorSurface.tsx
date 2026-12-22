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
import { Annotation, Compartment, EditorState, Prec, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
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

const aiChangedLineDecoration = Decoration.line({ class: "ex-cm-ai-changed-line" });

function buildHighlightedLinesExtension(lines: ReadonlySet<number> | undefined): Extension {
  if (!lines || lines.size === 0) return [];
  const sortedLines = Array.from(lines).toSorted((a, b) => a - b);
  return EditorView.decorations.compute(["doc"], (state) => {
    const builder = new RangeSetBuilder<Decoration>();
    for (const lineNumber of sortedLines) {
      if (lineNumber < 1 || lineNumber > state.doc.lines) continue;
      builder.add(
        state.doc.line(lineNumber).from,
        state.doc.line(lineNumber).from,
        aiChangedLineDecoration,
      );
    }
    return builder.finish();
  });
}

function editorNewlines(contents: string) {
  return contents.replaceAll("\r\n", "\n");
}

const externalDocumentSync = Annotation.define<true>();

function splitEnded(source: string): { text: string; ending: string }[] {
  if (source.length === 0) return [];
  const lines: { text: string; ending: string }[] = [];
  const pattern = /\r\n|\n|\r/gu;
  let cursor = 0;
  for (const match of source.matchAll(pattern)) {
    const index = match.index ?? 0;
    lines.push({ text: source.slice(cursor, index), ending: match[0] });
    cursor = index + match[0].length;
  }
  if (cursor < source.length) lines.push({ text: source.slice(cursor), ending: "" });
  return lines;
}

/** Keep each original line ending. A changed line keeps the ending that belonged to that line. */
export function applyFileNewlines(original: string, edited: string): string {
  const normalized = edited.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const base = splitEnded(original);
  const next = splitEnded(normalized);
  if (base.length > 0 && base.length === next.length) {
    return next
      .map((line, index) => {
        const previous = base[index]?.ending ?? "";
        const ending =
          index === next.length - 1 && line.ending === "" ? "" : previous || line.ending;
        return `${line.text}${ending}`;
      })
      .join("");
  }
  const endings = new Set(base.map((line) => line.ending).filter((ending) => ending.length > 0));
  const [only] = endings;
  if (endings.size === 1 && only !== undefined && only !== "\n") {
    return normalized.replaceAll("\n", only);
  }
  return normalized;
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

function buildEditorExtensions({
  label,
  readOnly,
  highlightedLines,
  languageCompartment,
  readOnlyCompartment,
  highlightCompartment,
  onChangeRef,
  onSelectionRef,
  newlineSource,
}: {
  readonly label: string;
  readonly readOnly: boolean;
  readonly highlightedLines: ReadonlySet<number> | undefined;
  readonly languageCompartment: Compartment;
  readonly readOnlyCompartment: Compartment;
  readonly highlightCompartment: Compartment;
  readonly onChangeRef: { current: CodeEditorSurfaceProps["onChange"] };
  readonly onSelectionRef: { current: CodeEditorSurfaceProps["onSelection"] };
  readonly newlineSource: { current: string };
}): Extension[] {
  const release = { tab: false };
  return [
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
    languageCompartment.of([]),
    readOnlyCompartment.of(readOnlyExtensions(readOnly)),
    highlightCompartment.of(buildHighlightedLinesExtension(highlightedLines)),
    EditorView.contentAttributes.of({
      "aria-label": label,
      "aria-keyshortcuts": "Shift+F10",
    }),
    EditorView.updateListener.of((update) => {
      const userEdit = update.transactions.some(
        (transaction) =>
          transaction.docChanged && transaction.annotation(externalDocumentSync) !== true,
      );
      if (userEdit) {
        onChangeRef.current(applyFileNewlines(newlineSource.current, update.state.doc.toString()));
      }
      if (update.docChanged || update.selectionSet) {
        const range = update.state.selection.main;
        onSelectionRef.current(range.empty ? null : { start: range.from, end: range.to });
      }
    }),
  ];
}

export function CodeMirrorSurface({
  contents,
  readOnly,
  language,
  label,
  highlightedLines,
  scrollToLine,
  onChange,
  onSelection,
}: CodeEditorSurfaceProps) {
  const parent = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSelectionRef = useRef(onSelection);
  const newlineSource = useRef(contents);
  const languageCompartment = useRef(new Compartment());
  const readOnlyCompartment = useRef(new Compartment());
  const highlightCompartment = useRef(new Compartment());
  const lastScrollNonceRef = useRef<number | null>(null);
  const initial = useRef({ contents, readOnly, label, highlightedLines });
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the mounted editor calls the latest change handler without being recreated.
  useEffect(() => {
    onChangeRef.current = onChange;
    onSelectionRef.current = onSelection;
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- one editor instance per file session; later props sync below.
  useLayoutEffect(() => {
    const parentEl = parent.current;
    if (!parentEl) return;
    const view = new EditorView({
      parent: parentEl,
      state: EditorState.create({
        doc: editorNewlines(initial.current.contents),
        extensions: buildEditorExtensions({
          label: initial.current.label,
          readOnly: initial.current.readOnly,
          highlightedLines: initial.current.highlightedLines,
          languageCompartment: languageCompartment.current,
          readOnlyCompartment: readOnlyCompartment.current,
          highlightCompartment: highlightCompartment.current,
          onChangeRef,
          onSelectionRef,
          newlineSource,
        }),
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- CodeMirror owns the document; this keeps that document, highlights, and scroll position in step.
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
    onSelectionRef.current = onSelection;
    newlineSource.current = contents;
    const view = viewRef.current;
    if (!view) return;
    const next = editorNewlines(contents);
    if (view.state.doc.toString() !== next) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: next },
        annotations: externalDocumentSync.of(true),
      });
    }
    const effects = [
      readOnlyCompartment.current.reconfigure(readOnlyExtensions(readOnly)),
      highlightCompartment.current.reconfigure(buildHighlightedLinesExtension(highlightedLines)),
    ];
    if (scrollToLine && scrollToLine.nonce !== lastScrollNonceRef.current) {
      lastScrollNonceRef.current = scrollToLine.nonce;
      const clampedLine = Math.min(Math.max(1, scrollToLine.line), view.state.doc.lines);
      effects.push(
        EditorView.scrollIntoView(view.state.doc.line(clampedLine).from, { y: "center" }),
      );
    }
    view.dispatch({ effects });
  }, [contents, readOnly, highlightedLines, scrollToLine, onChange, onSelection]);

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
