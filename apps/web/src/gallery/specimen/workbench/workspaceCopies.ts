import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { pick } from "../i18n/localizedCopy";
import type { DiffSurfaceFile } from "~/domains/git/diff-surface/diffSurfaceTypes";
import type { GitWorkspaceCopy } from "~/domains/git/workbench/gitWorkbenchTypes";

import type { SpecimenLocale } from "../i18n/localizedCopy";
import { PATCH_FILES } from "./workbenchData";

export const SORT_FILES: readonly DiffSurfaceFile[] = [
  {
    id: "src/contacts/order.ts",
    path: "src/contacts/order.ts",
    status: "modified",
    additions: 23,
    deletions: 8,
    patch: `diff --git a/src/contacts/order.ts b/src/contacts/order.ts
--- a/src/contacts/order.ts
+++ b/src/contacts/order.ts
@@ -1,8 +1,23 @@
-export function orderContacts(contacts: Contact[]) {
-  return contacts.sort((a, b) => {
-    const left = a.displayName.toLowerCase();
-    const right = b.displayName.toLowerCase();
-    if (left === right) return b.lastMessageAt - a.lastMessageAt;
-    return left < right ? -1 : 1;
-  });
-}
+type ContactOrder = Pick<Contact, "id" | "displayName" | "pinnedAt">;
+
+function comparePinned(left: ContactOrder, right: ContactOrder): number {
+  if (left.pinnedAt === null) return right.pinnedAt === null ? 0 : 1;
+  if (right.pinnedAt === null) return -1;
+  return left.pinnedAt - right.pinnedAt;
+}
+
+export function orderContacts<T extends ContactOrder>(
+  contacts: readonly T[],
+  collator: Intl.Collator,
+): T[] {
+  return contacts.toSorted((left, right) => {
+    const pinOrder = comparePinned(left, right);
+    if (pinOrder !== 0) return pinOrder;
+
+    // Pinned neighbors retain their explicit pin order.
+    if (left.pinnedAt !== null) return 0;
+
+    // Stable sort preserves the original order for equal display names.
+    return collator.compare(left.displayName, right.displayName);
+  });
+}
`,
  },
  {
    id: "src/contacts/rail.ts",
    path: "src/contacts/rail.ts",
    status: "modified",
    additions: 25,
    deletions: 7,
    patch: `diff --git a/src/contacts/rail.ts b/src/contacts/rail.ts
--- a/src/contacts/rail.ts
+++ b/src/contacts/rail.ts
@@ -1,7 +1,25 @@
-export function buildRail(contacts: Contact[]) {
-  const ordered = contacts.sort(byLastMessage);
-  return ordered.map((contact, index) => ({
-    key: index,
-    contact,
-  }));
-}
+import { orderContacts } from "./order";
+
+export interface ContactRailRow {
+  id: string;
+  displayName: string;
+  pinned: boolean;
+  preview: string | null;
+}
+
+export function buildRail(
+  contacts: readonly Contact[],
+  locale: string,
+): ContactRailRow[] {
+  const collator = new Intl.Collator(locale, {
+    sensitivity: "base",
+    numeric: true,
+  });
+
+  return orderContacts(contacts, collator).map((contact) => ({
+    id: contact.id,
+    displayName: contact.displayName,
+    pinned: contact.pinnedAt !== null,
+    preview: contact.latestMessage,
+  }));
+}
`,
  },
  {
    id: "test/contacts/order.test.ts",
    path: "test/contacts/order.test.ts",
    status: "modified",
    additions: 36,
    deletions: 4,
    patch: `diff --git a/test/contacts/order.test.ts b/test/contacts/order.test.ts
--- a/test/contacts/order.test.ts
+++ b/test/contacts/order.test.ts
@@ -1,4 +1,36 @@
-it("orders contacts", () => {
-  const result = orderContacts([ren, mira]);
-  expect(result[0]).toBe(mira);
-});
+const collator = new Intl.Collator("en", { sensitivity: "base" });
+const mira = { id: "m", displayName: "Mira", pinnedAt: 1 };
+const ren = { id: "r", displayName: "Ren", pinnedAt: null };
+
+it("keeps pinned contacts above an earlier name", () => {
+  const ada = { id: "a", displayName: "Ada", pinnedAt: null };
+  const result = orderContacts([ada, mira], collator);
+  expect(result.map(contact => contact.id)).toEqual(["m", "a"]);
+});
+
+it("sorts two pins by the time each pin was placed", () => {
+  const earlier = { ...ren, pinnedAt: 0 };
+  expect(orderContacts([mira, earlier], collator)).toEqual([earlier, mira]);
+});
+
+it("preserves input order for equal names", () => {
+  const first = { ...ren, id: "first" };
+  const second = { ...ren, id: "second" };
+  const result = orderContacts([second, first], collator);
+  expect(result).toEqual([second, first]);
+});
+
+it("leaves the caller's list untouched", () => {
+  const input = Object.freeze([ren, mira]);
+  const result = orderContacts(input, collator);
+  expect(result).not.toBe(input);
+  expect(result[0]).toBe(mira);
+  expect(input).toEqual([ren, mira]);
+  expect(result).toEqual([mira, ren]);
+});
+
+it("preserves equal names regardless of case", () => {
+  const lower = { ...ren, id: "lower", displayName: "ren" };
+  const result = orderContacts([lower, ren], collator);
+  expect(result).toEqual([lower, ren]);
+});
`,
  },
];
export const copyFiles = { main: PATCH_FILES, sort: SORT_FILES, notes: [PATCH_FILES[2]!] };
export type CopyId = keyof typeof copyFiles;
export function workspaceCopies(locale: SpecimenLocale): GitWorkspaceCopy[] {
  return [
    {
      id: "main",
      kind: "main",
      branch: "main",
      worktreePath: "~/Projects/Exodus",
      changedFilesCount: 3,
    },
    ...(["sort", "notes"] as const).map((id) => ({
      id,
      kind: "isolated" as const,
      branch: id === "sort" ? "feat/sort-fix" : "docs/notes",
      workerId: id,
      workerRunning: true,
      workerModel: id === "sort" ? "anthropic/claude-sonnet-5-5" : "openai/gpt-6.2-astra",
      label:
        id === "sort"
          ? pick({ zh: "修复联系人排序", en: "Fix contact ordering" }, locale)
          : pick({ zh: "整理文档", en: "Organize notes" }, locale),
      worktreePath: `~/Projects/Exodus/.worktrees/${id}`,
      changedFilesCount: copyFiles[id].length,
      responsibleBotName: "Mira",
      responsibleBotPortraitSrc: getNeighborAvatarById("mira")!.headshot.src,
    })),
  ];
}
