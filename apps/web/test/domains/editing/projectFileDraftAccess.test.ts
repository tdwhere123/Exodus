import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { AuthFilesystemReadScope, type AuthSessionState } from "@exodus/contracts/access";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { appAtomRegistry as registry } from "~/rpc/atomRegistry";
import { createProjectFileEditorIo } from "~/domains/editing/projectFileEditorIo";
import { createFileDraftSessions } from "@exodus/client-runtime/workspace";

vi.mock(import("@exodus/client-runtime/transport/rpc"), async (original) => ({
  ...(await original()),
  environmentConnectionAtom: () => connection as never,
}));
vi.mock(import("~/environments/access"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentSession: { ...actual.environmentSession, sessionStateAtom: () => grants },
  };
});
vi.mock(import("~/environments/workspace/projects"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    environmentProjects: { ...actual.environmentProjects, projectAtom: () => project as never },
  };
});

const project = Atom.make({ workspaceRoot: "/p" });
const connectionState = (transport: object) =>
  AsyncResult.success([{ phase: "connected" }, Option.some(transport)] as const);
const rpc = {};
const connection = Atom.make(connectionState(rpc));
const granted = (allowed: boolean): AuthSessionState => ({
  authenticated: true,
  auth: {
    policy: "loopback-browser",
    bootstrapMethods: [],
    sessionMethods: [],
    sessionCookieName: "test",
  },
  permissions: allowed ? [AuthFilesystemReadScope] : [],
});
const grants = Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(
  AsyncResult.success(granted(true)),
);

it("retires even a closed dirty draft across read revocation, a replaced connection, or a changed project root", () => {
  const { draftAccess } = createProjectFileEditorIo(EnvironmentId.make("local"));
  const access = draftAccess!(ProjectId.make("p"), "/p");
  const drafts = createFileDraftSessions((state: string) => state === "dirty");
  const open = () => {
    const scope = access.current();
    expect(scope).not.toBeNull();
    return drafts(scope!, "note.md", "disk", access);
  };
  const holdClosedDraft = () => {
    const doc = open();
    const close = doc.attach(() => {});
    doc.set("dirty");
    close();
    expect(doc.current()).toBe("dirty");
    return doc;
  };
  const restoreGrant = holdClosedDraft();
  registry.set(grants, AsyncResult.success(granted(false)));
  expect(access.current()).toBeNull();
  expect(restoreGrant.signal.aborted).toBe(true);
  registry.set(grants, AsyncResult.success(granted(true)));
  expect(open().current()).toBe("disk");

  const changeProject = holdClosedDraft();
  registry.set(project, { workspaceRoot: "/another" });
  expect(changeProject.signal.aborted).toBe(true);
  registry.set(project, { workspaceRoot: "/p" });

  const reconnect = holdClosedDraft();
  registry.set(connection, connectionState({}));
  expect(reconnect.signal.aborted).toBe(true);
  expect(open().current()).toBe("disk");
});
