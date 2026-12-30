// @effect-diagnostics nodeBuiltinImport:off - builds real worktree layouts on disk.
import * as NodePathLayer from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import {
  desktopCredentialRoots,
  isIsolatedDevHome,
  isProtectedStatePath,
  resolveGitWorktreePath,
  resolveWorktreeT3Home,
} from "../../../src/host/desktop/devHome.ts";

const makeRepo = (
  kind:
    | "worktree"
    | "checkout"
    | "bare"
    | "submodule"
    | "unreadable-git-file"
    | "bare-repo-worktree"
    | "custom-common-dir-worktree",
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-devhome-"));
      if (kind === "worktree") {
        NodeFS.writeFileSync(NodePath.join(root, ".git"), "gitdir: /elsewhere/.git/worktrees/x\n");
      } else if (kind === "bare-repo-worktree") {
        NodeFS.writeFileSync(NodePath.join(root, ".git"), "gitdir: /srv/myrepo.git/worktrees/x\n");
      } else if (kind === "custom-common-dir-worktree") {
        NodeFS.writeFileSync(NodePath.join(root, ".git"), "gitdir: /srv/store/worktrees/x\n");
      } else if (kind === "submodule") {
        NodeFS.writeFileSync(NodePath.join(root, ".git"), "gitdir: ../.git/modules/sub\n");
      } else if (kind === "unreadable-git-file") {
        NodeFS.writeFileSync(NodePath.join(root, ".git"), "not a gitdir pointer\n");
      } else if (kind === "checkout") {
        NodeFS.mkdirSync(NodePath.join(root, ".git"));
      }
      const nested = NodePath.join(root, "apps", "web", "src");
      NodeFS.mkdirSync(nested, { recursive: true });
      return { root, nested };
    }),
    ({ root }) => Effect.sync(() => NodeFS.rmSync(root, { recursive: true, force: true })),
  );

describe("resolveGitWorktreePath", () => {
  it.effect("finds a worktree root from a nested directory", () =>
    Effect.gen(function* () {
      const { root, nested } = yield* makeRepo("worktree");
      assert.equal(yield* resolveGitWorktreePath(nested), NodePath.resolve(root));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a main checkout as not a linked worktree", () =>
    Effect.gen(function* () {
      const { nested } = yield* makeRepo("checkout");
      assert.equal(yield* resolveGitWorktreePath(nested), undefined);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reports a submodule as not a linked worktree", () =>
    Effect.gen(function* () {
      const { nested } = yield* makeRepo("submodule");
      assert.equal(yield* resolveGitWorktreePath(nested), undefined);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("finds a worktree of a bare repository", () =>
    Effect.gen(function* () {
      const { root, nested } = yield* makeRepo("bare-repo-worktree");
      assert.equal(yield* resolveGitWorktreePath(nested), NodePath.resolve(root));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("resolveWorktreeT3Home", () => {
  it.effect("answers with .exodus before the dev runner creates it", () =>
    Effect.gen(function* () {
      const { root, nested } = yield* makeRepo("worktree");
      const home = yield* resolveWorktreeT3Home(nested);
      assert.equal(home, NodePath.join(NodePath.resolve(root), ".exodus"));
      assert.isFalse(NodeFS.existsSync(home ?? ""));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("protected host state roots", () => {
  it.effect(
    "allows an isolated home even when an unrelated protected root is a dangling symlink",
    () =>
      Effect.gen(function* () {
        const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "exodus-protected-home-"));
        try {
          NodeFS.symlinkSync(NodePath.join(home, "missing-target"), NodePath.join(home, ".claude"));
          const isolated = NodePath.join(home, "custom-exodus");
          NodeFS.mkdirSync(isolated, { recursive: true });
          assert.isFalse(yield* isProtectedStatePath(isolated, home));
          assert.isTrue(yield* isIsolatedDevHome(isolated, home));
          assert.isTrue(yield* isProtectedStatePath(NodePath.join(home, ".claude"), home));
          assert.isTrue(
            yield* isProtectedStatePath(NodePath.join(home, ".claude", "userdata"), home),
          );
        } finally {
          NodeFS.rmSync(home, { recursive: true, force: true });
        }
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "derives macOS and Windows desktop credential roots including relocated Windows env directories",
    () =>
      Effect.gen(function* () {
        const posixPath = yield* Path.Path.pipe(Effect.provide(NodePathLayer.layerPosix));
        const winPath = yield* Path.Path.pipe(Effect.provide(NodePathLayer.layerWin32));

        assert.deepEqual(desktopCredentialRoots(posixPath, "linux", "/home/alice", {}), []);
        assert.deepEqual(desktopCredentialRoots(posixPath, "darwin", "/Users/Alice", {}), [
          "/Users/Alice/Library/Keychains",
        ]);

        const winRoots = desktopCredentialRoots(winPath, "win32", "C:\\Users\\Alice", {
          appdata: "D:\\Profiles\\Alice\\Roaming",
          LocalAppData: "E:\\Profiles\\Alice\\Local",
          USERPROFILE: "F:\\AltProfile\\Alice",
          HOMEDRIVE: "G:",
          HOMEPATH: "\\DriveHome\\Alice",
        });
        assert.deepEqual(winRoots, [
          "D:\\Profiles\\Alice\\Roaming\\Microsoft\\Protect",
          "D:\\Profiles\\Alice\\Roaming\\Microsoft\\Credentials",
          "E:\\Profiles\\Alice\\Local\\Microsoft\\Credentials",
          "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Protect",
          "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Credentials",
          "C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Credentials",
          "F:\\AltProfile\\Alice\\AppData\\Roaming\\Microsoft\\Protect",
          "F:\\AltProfile\\Alice\\AppData\\Roaming\\Microsoft\\Credentials",
          "F:\\AltProfile\\Alice\\AppData\\Local\\Microsoft\\Credentials",
          "G:\\DriveHome\\Alice\\AppData\\Roaming\\Microsoft\\Protect",
          "G:\\DriveHome\\Alice\\AppData\\Roaming\\Microsoft\\Credentials",
          "G:\\DriveHome\\Alice\\AppData\\Local\\Microsoft\\Credentials",
        ]);

        // Unsafe or relative Windows env paths (UNC, drive-relative, reserved names) are ignored.
        const sanitizedWinRoots = desktopCredentialRoots(winPath, "win32", "C:\\Users\\Alice", {
          APPDATA: "\\\\server\\share\\Roaming",
          LOCALAPPDATA: "C:relative\\Local",
          USERPROFILE: "\\drive-relative",
          HOMEDRIVE: "C:",
          HOMEPATH: "\\CON",
        });
        assert.deepEqual(sanitizedWinRoots, [
          "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Protect",
          "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Credentials",
          "C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Credentials",
        ]);
      }),
  );
});
