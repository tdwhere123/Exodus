import { Node, mergeAttributes } from "@tiptap/core";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { NodeViewProps } from "@tiptap/react";
import { useEffect, useRef } from "react";

import { commitMarkdown, parseMarkdown, type EditorNode } from "./markdownDocument";

function TableNodeView({ node, updateAttributes }: NodeViewProps) {
  const rows = (node.attrs.rows as string[][] | undefined) ?? [[""]];
  return (
    <NodeViewWrapper data-slot="markdown-table">
      <table>
        <tbody>
          {rows.map((row, rowIndex) => (
            // oxlint-disable-next-line react/no-array-index-key -- a markdown table cell is identified by its row and column position
            <tr key={rowIndex}>
              {row.map((cell, columnIndex) => (
                // oxlint-disable-next-line react/no-array-index-key -- a markdown table cell is identified by its row and column position
                <td key={columnIndex}>
                  <input
                    value={cell}
                    aria-label={`${rowIndex + 1},${columnIndex + 1}`}
                    onChange={(event) => {
                      const next = rows.map((line, index) =>
                        index === rowIndex
                          ? line.map((value, column) =>
                              column === columnIndex ? event.currentTarget.value : value,
                            )
                          : line,
                      );
                      updateAttributes({ rows: next });
                    }}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </NodeViewWrapper>
  );
}

const markdownTable = Node.create({
  name: "markdownTable",
  group: "block",
  atom: true,
  addAttributes() {
    return {
      rows: { default: [[""]] },
      tableSeparator: { default: null, rendered: false },
    };
  },
  parseHTML: () => [{ tag: "div[data-markdown-table]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "div",
    mergeAttributes(HTMLAttributes, { "data-markdown-table": "" }),
  ],
  addNodeView: () => ReactNodeViewRenderer(TableNodeView),
});

const markdownImage = Node.create({
  name: "markdownImage",
  group: "inline",
  inline: true,
  atom: true,
  addAttributes() {
    return {
      alt: { default: "" },
      src: { default: "" },
    };
  },
  parseHTML: () => [{ tag: "img[data-markdown-image]" }],
  renderHTML: ({ HTMLAttributes }) => [
    "img",
    mergeAttributes(HTMLAttributes, { "data-markdown-image": "", alt: HTMLAttributes.alt }),
  ],
  addNodeView: () =>
    ReactNodeViewRenderer(({ node }: NodeViewProps) => {
      const src = String(node.attrs.src ?? "");
      const alt = String(node.attrs.alt ?? "");
      const previewable = /^(?:https?:|data:|blob:|\/)/u.test(src);
      return (
        <NodeViewWrapper as="span" data-slot="markdown-image">
          {previewable ? <img src={src} alt={alt} /> : <span>{alt || src}</span>}
        </NodeViewWrapper>
      );
    }),
});

export function MarkdownWysiwyg({
  contents,
  readOnly,
  label,
  onChange,
}: {
  readonly contents: string;
  readonly readOnly: boolean;
  readonly label: string;
  readonly onChange: (contents: string) => void;
}) {
  const original = useRef(contents);
  const baseline = useRef("");
  const emitted = useRef(contents);
  const ready = useRef(false);
  const onChangeRef = useRef(onChange);
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- Tiptap calls the latest change handler without recreating the document.
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3, 4, 5, 6] } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      markdownTable,
      markdownImage,
    ],
    content: parseMarkdown(contents) as never,
    editable: !readOnly,
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-label": label,
        "aria-multiline": "true",
      },
    },
    onCreate: ({ editor: created }) => {
      baseline.current = JSON.stringify(created.getJSON());
      original.current = contents;
      emitted.current = contents;
      ready.current = true;
    },
    onUpdate: ({ editor: updated }) => {
      if (!ready.current) return;
      const current = JSON.stringify(updated.getJSON());
      const next = commitMarkdown(original.current, baseline.current, current);
      emitted.current = next;
      onChangeRef.current(next);
    },
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- an external discard or reload replaces the rich-text document without marking it as a user edit.
  useEffect(() => {
    if (!editor || contents === emitted.current) return;
    ready.current = false;
    editor.commands.setContent(parseMarkdown(contents) as never);
    baseline.current = JSON.stringify(editor.getJSON());
    original.current = contents;
    emitted.current = contents;
    ready.current = true;
  }, [contents, editor]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- the writer lock toggles editing without recreating the document.
  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!readOnly);
    try {
      editor.view.dom.setAttribute("aria-readonly", readOnly ? "true" : "false");
    } catch {
      // Tiptap throws from its view proxy until the ProseMirror view is mounted.
    }
  }, [editor, readOnly]);

  return <EditorContent editor={editor} data-slot="markdown-wysiwyg" />;
}

export type { EditorNode };
