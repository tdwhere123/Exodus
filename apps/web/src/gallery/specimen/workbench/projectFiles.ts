import { pick, type Bilingual, type SpecimenLocale } from "../i18n/localizedCopy";
import { NOTES_DOC_MARKDOWN, NOTES_DOC_PATH } from "./workbenchData";

type ProjectFileKind = "markdown" | "code";

interface ResolvedProjectFile {
  readonly path: string;
  readonly kind: ProjectFileKind;
  readonly contents: string;
}

export type ProjectTreeNode =
  | {
      readonly kind: "folder";
      readonly path: string;
      readonly name: string;
      readonly children: readonly ProjectTreeNode[];
    }
  | {
      readonly kind: "file";
      readonly path: string;
      readonly name: string;
      readonly fileKind: ProjectFileKind;
    };

interface CatalogEntry {
  readonly path: string;
  readonly kind: ProjectFileKind;
  readonly contents: string | Bilingual;
}

const ARCHITECTURE_DOC: Bilingual = {
  zh: `# Exodus 本地优先架构说明

> 单用户、本地优先的协作环境：事实源留在本地 SQLite，工作副本隔离并发编辑。

## 核心分层

1. **本地状态与事务**：会话记录、批注与工作副本元数据统一写入本地 SQLite，通过 Outbox 保证幂等派发。
2. **工作副本隔离**：后台助手在独立的 Git worktree 中修改代码，暂存区和提交历史不会污染主工作区。
3. **只读核对再合入**：主工作区通过 Diff 与文件视图检查改动，确认无误后再合入或带入对话。

## 关键模块

- \`src/sync/mergeAnnotations.ts\`：按向量时钟合并并发批注，冲突时保留双版本。
- \`src/contacts/order.ts\`：置顶优先与同名稳定排序，保证通讯录不跳动。`,
  en: `# Exodus Local-First Architecture

> Single-user, local-first collaborative environment: SQLite owns truth locally, and isolated workspace copies contain concurrent edits.

## Core Layers

1. **Local state & transactions**: Conversations, annotations, and workspace copy metadata commit in SQLite with an idempotent outbox.
2. **Workspace copy isolation**: Background workers edit inside dedicated Git worktrees so staging never crosses into the main checkout.
3. **Review before merge**: Inspect changes in Diff and Files views before merging back or referencing them in conversation.

## Key Modules

- \`src/sync/mergeAnnotations.ts\`: Vector-clock merge that preserves both concurrent drafts on conflict.
- \`src/contacts/order.ts\`: Pin-first, stable contact sorting to keep the contact rail predictable.`,
};

const MERGE_ANNOTATIONS_SOURCE = `import type { Annotation } from "./annotation";
import { compareClocks } from "./vectorClock";

export interface MergeResult {
  readonly merged: Annotation;
  readonly conflict: boolean;
}

export function mergeAnnotations(
  base: Annotation,
  local: Annotation,
  remote: Annotation,
): MergeResult {
  const order = compareClocks(local.clock, remote.clock);
  if (order !== "concurrent") {
    return { merged: order === "after" ? local : remote, conflict: false };
  }

  const sameText = local.text === remote.text;
  return {
    merged: sameText ? local : { ...base, pending: [local, remote] },
    conflict: !sameText,
  };
}
`;

const VECTOR_CLOCK_SOURCE = `export type VectorClock = Readonly<Record<string, number>>;
export type ClockOrder = "before" | "after" | "equal" | "concurrent";

export function compareClocks(left: VectorClock, right: VectorClock): ClockOrder {
  let ahead = false;
  let behind = false;
  for (const device of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const delta = (left[device] ?? 0) - (right[device] ?? 0);
    if (delta > 0) ahead = true;
    if (delta < 0) behind = true;
  }
  if (ahead && behind) return "concurrent";
  return ahead ? "after" : behind ? "before" : "equal";
}
`;

const CONTACTS_ORDER_SOURCE = `export interface Contact {
  readonly id: string;
  readonly displayName: string;
  readonly pinnedAt: number | null;
  readonly latestMessage: string | null;
}

type ContactOrder = Pick<Contact, "id" | "displayName" | "pinnedAt">;

function comparePinned(left: ContactOrder, right: ContactOrder): number {
  if (left.pinnedAt === null) return right.pinnedAt === null ? 0 : 1;
  if (right.pinnedAt === null) return -1;
  return left.pinnedAt - right.pinnedAt;
}

export function orderContacts<T extends ContactOrder>(
  contacts: readonly T[],
  collator: Intl.Collator,
): T[] {
  return contacts.toSorted((left, right) => {
    const pinOrder = comparePinned(left, right);
    if (pinOrder !== 0) return pinOrder;

    // Pinned neighbors retain their explicit pin order.
    if (left.pinnedAt !== null) return 0;

    // Stable sort preserves the original order for equal display names.
    return collator.compare(left.displayName, right.displayName);
  });
}
`;

const CONTACTS_RAIL_SOURCE = `import { orderContacts, type Contact } from "./order";

export interface ContactRailRow {
  readonly id: string;
  readonly displayName: string;
  readonly pinned: boolean;
  readonly preview: string | null;
}

export function buildRail(
  contacts: readonly Contact[],
  locale: string,
): ContactRailRow[] {
  const collator = new Intl.Collator(locale, {
    sensitivity: "base",
    numeric: true,
  });

  return orderContacts(contacts, collator).map((contact) => ({
    id: contact.id,
    displayName: contact.displayName,
    pinned: contact.pinnedAt !== null,
    preview: contact.latestMessage,
  }));
}
`;

const CONTACTS_ORDER_TEST_SOURCE = `import { expect, it } from "vite-plus/test";
import { orderContacts } from "../../src/contacts/order";

const collator = new Intl.Collator("en", { sensitivity: "base" });
const mira = { id: "m", displayName: "Mira", pinnedAt: 1 };
const ren = { id: "r", displayName: "Ren", pinnedAt: null };

it("keeps pinned contacts above an earlier name", () => {
  const ada = { id: "a", displayName: "Ada", pinnedAt: null };
  const result = orderContacts([ada, mira], collator);
  expect(result.map((contact) => contact.id)).toEqual(["m", "a"]);
});

it("sorts two pins by the time each pin was placed", () => {
  const earlier = { ...ren, pinnedAt: 0 };
  expect(orderContacts([mira, earlier], collator)).toEqual([earlier, mira]);
});

it("preserves input order for equal names", () => {
  const first = { ...ren, id: "first" };
  const second = { ...ren, id: "second" };
  const result = orderContacts([second, first], collator);
  expect(result).toEqual([second, first]);
});

it("leaves the caller's list untouched", () => {
  const input = Object.freeze([ren, mira]);
  const result = orderContacts(input, collator);
  expect(result).not.toBe(input);
  expect(result[0]).toBe(mira);
  expect(input).toEqual([ren, mira]);
  expect(result).toEqual([mira, ren]);
});

it("preserves equal names regardless of case", () => {
  const lower = { ...ren, id: "lower", displayName: "ren" };
  const result = orderContacts([lower, ren], collator);
  expect(result).toEqual([lower, ren]);
});
`;

const PACKAGE_JSON_SOURCE = `{
  "name": "@exodus/workspace",
  "version": "0.4.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vp dev",
    "typecheck": "vp run typecheck",
    "test": "vp test run"
  },
  "dependencies": {
    "effect": "^3.19.0",
    "react": "^19.3.0"
  }
}
`;

const PROJECT_CATALOG: readonly CatalogEntry[] = [
  { path: NOTES_DOC_PATH, kind: "markdown", contents: NOTES_DOC_MARKDOWN },
  { path: "docs/architecture.md", kind: "markdown", contents: ARCHITECTURE_DOC },
  { path: "src/contacts/order.ts", kind: "code", contents: CONTACTS_ORDER_SOURCE },
  { path: "src/contacts/rail.ts", kind: "code", contents: CONTACTS_RAIL_SOURCE },
  { path: "src/sync/mergeAnnotations.ts", kind: "code", contents: MERGE_ANNOTATIONS_SOURCE },
  { path: "src/sync/vectorClock.ts", kind: "code", contents: VECTOR_CLOCK_SOURCE },
  { path: "test/contacts/order.test.ts", kind: "code", contents: CONTACTS_ORDER_TEST_SOURCE },
  { path: "package.json", kind: "code", contents: PACKAGE_JSON_SOURCE },
];

const CATALOG_BY_PATH = new Map(PROJECT_CATALOG.map((entry) => [entry.path, entry]));

interface MutableFolder {
  readonly path: string;
  readonly name: string;
  readonly folders: Map<string, MutableFolder>;
  readonly files: {
    readonly path: string;
    readonly name: string;
    readonly fileKind: ProjectFileKind;
  }[];
}

function buildProjectTree(entries: readonly CatalogEntry[]): {
  readonly tree: readonly ProjectTreeNode[];
  readonly folderPaths: readonly string[];
} {
  const root: MutableFolder = { path: "", name: "", folders: new Map(), files: [] };
  const folderPaths: string[] = [];

  for (const entry of entries) {
    const segments = entry.path.split("/");
    let current = root;
    let prefix = "";
    for (let index = 0; index < segments.length - 1; index += 1) {
      const name = segments[index]!;
      prefix = prefix ? `${prefix}/${name}` : name;
      let next = current.folders.get(name);
      if (!next) {
        next = { path: prefix, name, folders: new Map(), files: [] };
        current.folders.set(name, next);
        folderPaths.push(prefix);
      }
      current = next;
    }
    current.files.push({
      path: entry.path,
      name: segments.at(-1)!,
      fileKind: entry.kind,
    });
  }

  function freeze(folder: MutableFolder): readonly ProjectTreeNode[] {
    const childFolders: ProjectTreeNode[] = [...folder.folders.values()].map((sub) => ({
      kind: "folder",
      path: sub.path,
      name: sub.name,
      children: freeze(sub),
    }));
    const childFiles: ProjectTreeNode[] = folder.files.map((file) => ({
      kind: "file",
      path: file.path,
      name: file.name,
      fileKind: file.fileKind,
    }));
    return [...childFolders, ...childFiles];
  }

  return { tree: freeze(root), folderPaths };
}

const built = buildProjectTree(PROJECT_CATALOG);
export const PROJECT_FILE_TREE: readonly ProjectTreeNode[] = built.tree;
export const DEFAULT_EXPANDED_FOLDERS: readonly string[] = built.folderPaths;

function extractPatchText(patch: string): string {
  return patch
    .split("\n")
    .filter(
      (line) =>
        !line.startsWith("diff --git") &&
        !line.startsWith("new file mode") &&
        !line.startsWith("index ") &&
        !line.startsWith("--- ") &&
        !line.startsWith("+++ ") &&
        !line.startsWith("@@ ") &&
        !line.startsWith("-"),
    )
    .map((line) => (line.startsWith("+") || line.startsWith(" ") ? line.slice(1) : line))
    .join("\n")
    .trim();
}

export function resolveProjectFile(
  path: string,
  locale: SpecimenLocale,
  fallbackPatch?: string,
): ResolvedProjectFile {
  const entry = CATALOG_BY_PATH.get(path);
  if (entry) {
    const contents =
      typeof entry.contents === "string" ? entry.contents : pick(entry.contents, locale);
    return { path: entry.path, kind: entry.kind, contents };
  }

  const kind: ProjectFileKind = path.endsWith(".md") ? "markdown" : "code";
  const fromPatch = fallbackPatch ? extractPatchText(fallbackPatch) : "";
  if (fromPatch) {
    return { path, kind, contents: fromPatch };
  }

  const fallbackContents =
    kind === "markdown"
      ? `# ${path}\n\n${pick({ zh: "此文件位于当前工作副本中。", en: "This file belongs to the active workspace copy." }, locale)}`
      : `// ${path}\nexport {};\n`;
  return { path, kind, contents: fallbackContents };
}
