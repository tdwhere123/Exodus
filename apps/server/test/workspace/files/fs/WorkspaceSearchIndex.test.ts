import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import { afterEach, expect, it } from "@effect/vitest";
import * as HostProcess from "@exodus/shared/HostProcess";
import { PROJECT_FAVICON_EXTENSIONS, isProjectFaviconPath } from "@exodus/shared/projectFavicon";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { ChildProcessSpawner } from "effect/process";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as ProjectStore from "../../../../src/workspace/project/store/ProjectStore.ts";
import * as VcsProcess from "../../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as WorkspaceSearchIndex from "../../../../src/workspace/files/fs/WorkspaceSearchIndex.ts";

const testLayer = VcsProcess.layer.pipe(Layer.provideMerge(NodeServices.layer));

afterEach(() => {
  vi.restoreAllMocks();
});

const stubIsolatedPath = Effect.fn(function* (
  prefix: string,
  commands: ReadonlyArray<string> = [],
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const binDir = yield* fileSystem.makeTempDirectoryScoped({ prefix });
  const isWindows = (yield* HostProcess.Platform) === "win32";
  const pathDirs = ((yield* HostProcess.Environment).PATH ?? "")
    .split(isWindows ? ";" : ":")
    .filter(Boolean);
  for (const command of commands) {
    const fileName = isWindows ? `${command}.exe` : command;
    const resolved = yield* Effect.forEach(pathDirs, (dir) => {
      const candidate = path.join(dir, fileName);
      return fileSystem.exists(candidate).pipe(
        Effect.map((exists) => (exists ? candidate : null)),
        Effect.orElseSucceed(() => null),
      );
    }).pipe(Effect.map((matches) => matches.find((item): item is string => item !== null)));
    if (resolved) {
      yield* fileSystem.symlink(resolved, path.join(binDir, fileName));
    }
  }
  yield* Effect.acquireRelease(
    Effect.sync(() => vi.stubEnv("PATH", binDir)),
    () => Effect.sync(() => vi.unstubAllEnvs()),
  );
  return binDir;
});

it.live("image searches match the image subset of a file search without fetching every file", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcsProcess = yield* VcsProcess.VcsProcess;
    const writeFiles = Effect.fn(function* (root: string, relativePaths: ReadonlyArray<string>) {
      for (const relativePath of relativePaths) {
        yield* fileSystem.makeDirectory(path.dirname(path.join(root, relativePath)), {
          recursive: true,
        });
        yield* fileSystem.writeFileString(path.join(root, relativePath), "");
        yield* fileSystem.utimes(path.join(root, relativePath), 0, 0);
      }
    });

    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-image-search-" });
    yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
    yield* fileSystem.writeFileString(path.join(cwd, ".git/info/exclude"), "hidden/\n");
    yield* writeFiles(cwd, [
      ...Array.from({ length: 220 }, (_, index) => `assets/source-${index}.ts`),
      ...PROJECT_FAVICON_EXTENSIONS.flatMap((extension) => [
        `assets/logo${extension}`,
        `other/logo${extension.toUpperCase()}`,
      ]),
      "assets/logo.ts",
      "assets/logotype.png",
      "assetss/logotype.png",
      "assets/images/logo.PNG",
      "assets/foo{bar}.png",
      "assets/[id].png",
      "hidden/logo.png",
    ]);

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
    const fullPage = yield* searchIndex.search("", 200, undefined, false);
    expect(fullPage.entries.length).toBeLessThanOrEqual(200);
    expect(fullPage.truncated).toBe(true);
    const imagePage = yield* searchIndex.search("", 200, undefined, true);
    expect(imagePage.entries.length).toBeLessThanOrEqual(200);

    // The image filter must not change query matching of fuzzy paths, globs, negations or locations.
    for (const query of [
      "",
      "logo",
      "lgo",
      "*.png",
      "!*.png",
      "assets/**",
      "!assets/",
      "assets*/",
      "/assets",
      "assets/",
      "logo:12",
      "/assets/logotype.png",
      "assets/images/",
      "logo *.svg !other",
      "foo{bar}.png",
      "[id].png",
      "*.{png,svg}",
      "hidden/",
    ]) {
      const ordinary = yield* searchIndex.search(query, 1000, "file");
      const expected = ordinary.entries.filter((entry) => isProjectFaviconPath(entry.path));
      for (const limit of [1, 200]) {
        const images = yield* searchIndex.search(query, limit, "directory", true);
        expect(images, `query=${query} limit=${limit}`).toEqual({
          entries: expected.slice(0, limit),
          truncated: expected.length > limit,
        });
      }
    }

    // Past 15,000 matches fff drops its filename fallback, which the image glob would otherwise
    // reorder: "x/logo/logo.png" must keep its place relative to "a/xxlogo.png".
    const largeCwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-image-rank-" });
    yield* writeFiles(largeCwd, [
      ...Array.from({ length: 14_998 }, (_, index) => `b/logo-${index}.png`),
      "x/logo/source.ts",
      "a/xxlogo.png",
      "x/logo/logo.png",
    ]);
    const largeIndex = yield* WorkspaceSearchIndex.make(largeCwd);
    const pairPaths = ["a/xxlogo.png", "x/logo/logo.png"];
    const ordinary = yield* largeIndex.search("logo", 20_000, "file");
    const images = yield* largeIndex.search("logo", 20_000, "file", true);
    expect(images.entries).toHaveLength(15_000);
    expect(images.entries.filter((entry) => pairPaths.includes(entry.path))).toEqual(
      ordinary.entries.filter((entry) => pairPaths.includes(entry.path)),
    );
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live("fetches past Git-ignored entries when searching with small limits", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-search-ignored-" });
      const vcsProcess = yield* VcsProcess.VcsProcess;
      yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
      yield* fs.writeFileString(path.join(cwd, ".git", "info", "exclude"), "hidden/\n");
      yield* fs.makeDirectory(path.join(cwd, "hidden"));
      yield* fs.writeFileString(path.join(cwd, "hidden", "a.ts"), "");
      yield* fs.writeFileString(path.join(cwd, "hidden", "b.ts"), "");
      yield* fs.writeFileString(path.join(cwd, "hidden", "c.ts"), "");
      yield* fs.makeDirectory(path.join(cwd, "src"));
      yield* fs.writeFileString(path.join(cwd, "src", "a.ts"), "");

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
      const result = yield* searchIndex.search("a", 1, "file", false);

      expect(result).toEqual({ entries: [{ kind: "file", path: "src/a.ts" }], truncated: false });
    }),
  ).pipe(Effect.provide(testLayer)),
);

// A backslash is a file name character on Linux and macOS, so only Windows may treat it as a separator.
it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "keeps a backslash in a POSIX folder name as part of the search result path",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-search-backslash-" });
        yield* fs.makeDirectory(path.join(cwd, "dir\\one"), { recursive: true });
        yield* fs.writeFileString(path.join(cwd, "dir\\one", "report.txt"), "");

        const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
        const result = yield* searchIndex.search("report", 50, "file");

        expect(result.entries).toEqual([{ kind: "file", path: "dir\\one/report.txt" }]);
      }),
    ).pipe(Effect.provide(testLayer)),
);

it.live("filters whole-word content searches past non-whole-word occurrences", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-search-whole-word-" });
      yield* fs.makeDirectory(path.join(cwd, "src"), { recursive: true });
      yield* fs.writeFileString(path.join(cwd, "src", "a-prefix.ts"), "needleSuffix\n".repeat(120));
      yield* fs.writeFileString(
        path.join(cwd, "src", "words.ts"),
        "needleSuffix\nneedleSuffix\nneedle\n",
      );

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
      const result = yield* searchIndex.searchContents({
        query: "needle",
        limit: 1,
        caseSensitive: true,
        wholeWord: true,
        useRegex: false,
      });

      expect(result).toEqual({
        matches: [
          {
            path: "src/words.ts",
            lineNumber: 3,
            lineContent: "needle",
            matchRanges: [{ start: 0, end: 6 }],
          },
        ],
        truncated: false,
      });
    }),
  ).pipe(Effect.provide(testLayer)),
);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "answers content searches with git grep when rg is absent and falls back on unsupported regex",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vcsProcess = yield* VcsProcess.VcsProcess;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-content-git-tier-" });
      yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
      yield* fileSystem.writeFileString(path.join(cwd, ".gitignore"), "ignored.txt\n");
      yield* fileSystem.makeDirectory(path.join(cwd, "src"));
      yield* fileSystem.writeFileString(
        path.join(cwd, "src/a.ts"),
        "const Needle = 1;\r\nneedles(a.b);\nnone\n",
      );
      yield* fileSystem.writeFileString(path.join(cwd, "ignored.txt"), "needle\n");
      yield* fileSystem.writeFileString(path.join(cwd, ".ignore"), "out/\n");
      yield* fileSystem.makeDirectory(path.join(cwd, "out/deep"), { recursive: true });
      yield* fileSystem.writeFileString(path.join(cwd, "out/deep/g.txt"), "needle\n");

      yield* stubIsolatedPath("t3-content-git-bin-", ["git"]);

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
      const search = (input: Partial<Parameters<typeof searchIndex.searchContents>[0]>) =>
        searchIndex.searchContents({
          query: "needle",
          limit: 10,
          caseSensitive: false,
          wholeWord: false,
          useRegex: false,
          ...input,
        });

      expect(yield* search({})).toEqual({
        matches: [
          {
            path: "src/a.ts",
            lineNumber: 1,
            lineContent: "const Needle = 1;",
            matchRanges: [{ start: 6, end: 12 }],
          },
          {
            path: "src/a.ts",
            lineNumber: 2,
            lineContent: "needles(a.b);",
            matchRanges: [{ start: 0, end: 6 }],
          },
        ],
        truncated: false,
      });
      expect((yield* search({ caseSensitive: true, wholeWord: true })).matches).toEqual([]);
      expect((yield* search({ query: "a.b" })).matches.map((match) => match.matchRanges)).toEqual([
        [{ start: 8, end: 11 }],
      ]);
      expect(
        (yield* search({ query: "ne+dles?", useRegex: true })).matches.map(
          (match) => match.matchRanges,
        ),
      ).toEqual([[{ start: 6, end: 12 }], [{ start: 0, end: 7 }]]);
      expect(
        (yield* search({ query: "[a-z]e", useRegex: true })).matches.map(
          (match) => match.matchRanges,
        ),
      ).toEqual([
        [{ start: 4, end: 6 }],
        [
          { start: 6, end: 8 },
          { start: 10, end: 12 },
        ],
        [
          { start: 0, end: 2 },
          { start: 4, end: 6 },
        ],
        [{ start: 2, end: 4 }],
      ]);
      const invalid = yield* search({ query: "a.b(", useRegex: true });
      expect(invalid.matches).toEqual([]);
      expect(invalid.regexFallbackError).toBeDefined();
      expect(yield* search({ limit: 1 })).toMatchObject({ truncated: true });

      // When git cannot give PCRE regex results or ranges, Tier 3 plain scan answers instead.
      const failingGitIndex = (
        failingArgument: string,
        stderr: string,
        output: { readonly exitCode: number; readonly stdout: string } = {
          exitCode: 128,
          stdout: "",
        },
      ) =>
        WorkspaceSearchIndex.make(cwd, "content").pipe(
          Effect.provideService(
            VcsProcess.VcsProcess,
            VcsProcess.VcsProcess.of({
              run: (input) =>
                input.args.includes(failingArgument)
                  ? Effect.succeed({
                      exitCode: ChildProcessSpawner.ExitCode(output.exitCode),
                      stdout: output.stdout,
                      stderr,
                      stdoutTruncated: output.exitCode === 0,
                      stderrTruncated: false,
                    })
                  : vcsProcess.run(input),
            }),
          ),
        );
      const regexInput = {
        query: "ne+dles?",
        limit: 10,
        caseSensitive: false,
        wholeWord: true,
        useRegex: true,
      };
      const noPcreIndex = yield* failingGitIndex(
        "-P",
        "fatal: cannot use Perl-compatible regexes when not compiled with USE_LIBPCRE\n",
      );
      const noPcreResult = yield* noPcreIndex.searchContents(regexInput);
      expect(noPcreResult.regexFallbackError).toBeUndefined();
      expect(noPcreResult.matches.map((m) => m.lineNumber)).toEqual([1, 2]);

      const noRangesIndex = yield* failingGitIndex("-o", "fatal: unexpected failure\n");
      const noRangesResult = yield* noRangesIndex.searchContents(regexInput);
      expect(noRangesResult.matches.map((m) => m.lineNumber)).toEqual([1, 2]);

      // Ranges output cut off after line 1: line 2 is left out and the result says so.
      const cutRangesIndex = yield* failingGitIndex("-o", "", {
        exitCode: 0,
        stdout: "src/a.ts\u00001\u00007\u0000Needle\nsrc/a.ts\u00002",
      });
      expect(yield* cutRangesIndex.searchContents(regexInput)).toEqual({
        matches: [
          {
            path: "src/a.ts",
            lineNumber: 1,
            lineContent: "const Needle = 1;",
            matchRanges: [{ start: 6, end: 12 }],
          },
        ],
        truncated: true,
      });
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "reports the requested page and overflow even when all content hits are in one file",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "exodus-search-page-" });
        const vcsProcess = yield* VcsProcess.VcsProcess;
        yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
        yield* fileSystem.writeFileString(
          path.join(cwd, "hits.txt"),
          "needle\n".repeat(102) + "prefixWord\n".repeat(120) + "prefix\n",
        );

        for (const binaries of [undefined, ["git"], []]) {
          if (binaries) yield* stubIsolatedPath("exodus-search-bin-", binaries);
          const index = yield* WorkspaceSearchIndex.make(cwd, "content");
          for (const limit of [100, 101, 102]) {
            const result = yield* index.searchContents({
              query: "needle",
              caseSensitive: true,
              wholeWord: false,
              useRegex: false,
              limit,
            });
            expect(result.matches).toHaveLength(limit);
            expect(result.matches.at(-1)?.lineNumber).toBe(limit);
            expect(result.truncated).toBe(limit < 102);
          }
          const filtered = yield* index.searchContents({
            query: "prefix",
            caseSensitive: true,
            wholeWord: true,
            useRegex: true,
            limit: 1,
          });
          expect(filtered.matches.map((match) => match.lineNumber)).toEqual([223]);
          expect(filtered.truncated).toBe(false);
        }
      }),
    ).pipe(Effect.provide(testLayer)),
);

const listedPaths = (searchIndex: WorkspaceSearchIndex.WorkspaceSearchIndex["Service"]) =>
  searchIndex.list().pipe(Effect.map((result) => result.entries.map((entry) => entry.path)));

it.live(
  "discovers workspace-internal symlinks, excludes outside symlinks, and updates on refresh",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3code-symlink-refresh-",
        });
        const outside = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3code-outside-" });
        yield* fileSystem.writeFileString(path.join(cwd, "a.ts"), "");
        yield* fileSystem.symlink("a.ts", path.join(cwd, "old-link.ts"));

        const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
        const concurrent = yield* Effect.all(
          Array.from({ length: 8 }, () => listedPaths(searchIndex)),
          { concurrency: "unbounded" },
        );
        yield* fileSystem.remove(path.join(cwd, "old-link.ts"));
        yield* fileSystem.symlink("a.ts", path.join(cwd, "new-link.ts"));
        const beforeRefresh = yield* listedPaths(searchIndex);
        yield* searchIndex.refresh();
        const afterRefresh = yield* listedPaths(searchIndex);
        yield* fileSystem.remove(path.join(cwd, "new-link.ts"));
        yield* fileSystem.symlink(outside, path.join(cwd, "new-link.ts"));
        yield* searchIndex.refresh();
        const afterReplaceOutside = yield* listedPaths(searchIndex);

        expect(concurrent).toEqual(Array.from({ length: 8 }, () => ["a.ts", "old-link.ts"]));
        expect(beforeRefresh).toEqual(["a.ts", "old-link.ts"]);
        expect(afterRefresh).toEqual(["a.ts", "new-link.ts"]);
        expect(afterReplaceOutside).toEqual(["a.ts"]);
      }),
    ).pipe(Effect.provide(testLayer)),
);

it.live("refresh invalidates the shared scan for both list and search callers", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "exodus-index-refresh-" });
      const vcsProcess = yield* VcsProcess.VcsProcess;
      yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
      yield* fileSystem.writeFileString(path.join(cwd, "old.ts"), "");

      const scanned = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let scans = 0;
      const searchIndex = yield* WorkspaceSearchIndex.make(cwd).pipe(
        Effect.provideService(VcsProcess.VcsProcess, {
          ...vcsProcess,
          run: (input) =>
            input.operation === "WorkspaceSearchIndex.rgFiles" ||
            input.operation === "WorkspaceSearchIndex.gitLsFiles"
              ? vcsProcess.run(input).pipe(
                  Effect.tap(() => {
                    scans += 1;
                    return scans === 1
                      ? Deferred.succeed(scanned, undefined).pipe(
                          Effect.andThen(Deferred.await(release)),
                        )
                      : Effect.void;
                  }),
                )
              : vcsProcess.run(input),
        }),
      );

      const listing = yield* Effect.forkChild(listedPaths(searchIndex));
      yield* Deferred.await(scanned);
      yield* fileSystem.writeFileString(path.join(cwd, "new.ts"), "");
      yield* searchIndex.refresh();
      const search = yield* Effect.forkChild(searchIndex.search("new", 10, "file"), {
        startImmediately: true,
      });
      yield* Deferred.succeed(release, undefined);

      expect((yield* Fiber.join(search)).entries).toEqual([{ path: "new.ts", kind: "file" }]);
      expect(yield* Fiber.join(listing)).toEqual(["new.ts", "old.ts"]);
      expect(scans).toBe(2);
    }),
  ).pipe(Effect.provide(testLayer)),
);

it.live(
  "lists inside symlinks with their target kind and drops outside symlinks when searching",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) === "win32") return;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3code-symlink-kind-" });
        const outside = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3code-outside-" });
        yield* fileSystem.makeDirectory(path.join(cwd, "src"));
        yield* fileSystem.writeFileString(path.join(cwd, "link-file.ts"), "");
        yield* fileSystem.symlink("src", path.join(cwd, "src-link"));
        yield* fileSystem.symlink(outside, path.join(cwd, "outside-link"));

        const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
        const searched = yield* searchIndex.search("link", 10);
        const files = yield* searchIndex.search("link", 1, "file");
        const listed = yield* searchIndex.list();

        expect(searched.entries).toEqual([
          { path: "link-file.ts", kind: "file" },
          { path: "src-link", kind: "directory" },
        ]);
        expect(files).toEqual({
          entries: [{ path: "link-file.ts", kind: "file" }],
          truncated: false,
        });
        expect(listed.entries).toEqual([
          { path: "link-file.ts", kind: "file" },
          { path: "src", kind: "directory" },
          { path: "src-link", kind: "directory" },
        ]);
      }),
    ).pipe(Effect.provide(testLayer)),
);

it.live("finds symlinks inside nested folders alongside > 1,000 workspace entries", () =>
  Effect.scoped(
    Effect.gen(function* () {
      if ((yield* HostProcess.Platform) === "win32") return;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3code-symlink-pages-" });
      yield* fileSystem.makeDirectory(path.join(cwd, "bulk"));
      yield* Effect.forEach(
        Array.from({ length: 1_050 }, (_, index) => index),
        (index) => fileSystem.writeFileString(path.join(cwd, "bulk", `f-${index}.ts`), ""),
        { concurrency: 16 },
      );
      yield* fileSystem.makeDirectory(path.join(cwd, "late"));
      yield* fileSystem.writeFileString(path.join(cwd, "late/a.ts"), "");
      yield* fileSystem.symlink("a.ts", path.join(cwd, "late/link.ts"));

      const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
      const found = yield* searchIndex.search("late/link.ts", 10);

      expect(found.entries).toEqual([{ path: "late/link.ts", kind: "file" }]);
    }),
  ).pipe(Effect.provide(testLayer)),
);

// Node HostProcess reads HOME on POSIX; temp HOME cannot stand in reliably on Windows.
it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "refuses to index a workspace rooted at the home directory",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const home = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-search-home-" }),
        );
        yield* fs.makeDirectory(path.join(home, "OneDrive", "Remix"), { recursive: true });
        yield* fs.writeFileString(path.join(home, "OneDrive", "Remix", "part.stl"), "solid part\n");
        yield* Effect.acquireRelease(
          Effect.sync(() => vi.stubEnv("HOME", home)),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        );

        const result = yield* WorkspaceSearchIndex.make(home).pipe(
          Effect.flatMap((searchIndex) => searchIndex.search("stl", 50, undefined, false)),
          Effect.map(({ entries }) => entries),
          Effect.catchTags({
            WorkspaceSearchIndexCreateFailed: (error) => Effect.succeed(error._tag),
          }),
        );

        expect(result).toBe("WorkspaceSearchIndexCreateFailed");
      }),
    ).pipe(Effect.provide(testLayer)),
);

// ripgrep, git+ignore-stack, and plain traversal let a matching `.ignore` decide ahead of `.gitignore`.
it.live("finds Git-ignored files that a root .ignore re-includes", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const vcsProcess = yield* VcsProcess.VcsProcess;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-reinclude-" });
    yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
    yield* fileSystem.writeFileString(path.join(cwd, ".gitignore"), "notes/\n");
    yield* fileSystem.writeFileString(
      path.join(cwd, ".ignore"),
      "!notes/\nnotes/**/*\n!notes/**/\n!notes/**/*.md\n",
    );
    yield* fileSystem.makeDirectory(path.join(cwd, "notes", "daily"), { recursive: true });
    yield* fileSystem.writeFileString(path.join(cwd, "notes", "daily", "standup.md"), "");
    yield* fileSystem.writeFileString(path.join(cwd, "notes", "daily", "standup.txt"), "");

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
    const result = yield* searchIndex.search("standup", 50, "file");

    expect(result.entries).toEqual([{ kind: "file", path: "notes/daily/standup.md" }]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live.each([
  { query: "needle", caseSensitive: true, expected: ["notes.md:1:0-6", "words.ts:2:0-6,8-14"] },
  { query: "NEEDLE", caseSensitive: false, expected: ["notes.md:1:0-6", "words.ts:2:0-6,8-14"] },
  { query: "needle *.ts", caseSensitive: true, expected: ["notes.md:1:0-11"] },
  { query: "alpha", caseSensitive: false, expected: ["fold.txt:1:0-5"] },
])("matches whole words in a real workspace for $query", ({ query, caseSensitive, expected }) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-search-whole-word-" });
    yield* fileSystem.writeFileString(
      path.join(cwd, "words.ts"),
      "needleSuffix\nneedle, needle.\n\u00e9needle\n",
    );
    yield* fileSystem.writeFileString(path.join(cwd, "notes.md"), "needle *.ts\n");
    yield* fileSystem.writeFileString(path.join(cwd, "fold.txt"), "ALPHA\nalphaSuffix\n");

    const searchIndex = yield* WorkspaceSearchIndex.make(cwd, "content");
    const result = yield* searchIndex.searchContents({
      query,
      limit: 500,
      caseSensitive,
      wholeWord: true,
      useRegex: false,
    });

    expect(
      result.matches
        .map(
          (match) =>
            `${match.path}:${match.lineNumber}:${match.matchRanges.map((range) => `${range.start}-${range.end}`).join(",")}`,
        )
        .toSorted(),
    ).toEqual(expected);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.live(
  "refuses to instantiate an index or spawn search processes for unpromoted scratch directories",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vcsProcess = yield* VcsProcess.VcsProcess;
      const config = yield* ServerConfig.ServerConfig;
      const scratchRoot = path.join(config.baseDir, "scratch");
      const scratchDir = path.join(scratchRoot, "unpromoted-chat");
      const promotedDir = path.join(scratchRoot, "promoted-project");
      yield* fileSystem.makeDirectory(scratchDir, { recursive: true });
      yield* fileSystem.makeDirectory(promotedDir, { recursive: true });
      yield* fileSystem.writeFileString(path.join(promotedDir, "note.txt"), "hello\n");

      const processRunSpy = vi.spyOn(vcsProcess, "run");
      const scratchError = yield* Effect.flip(WorkspaceSearchIndex.make(scratchDir));
      expect(scratchError._tag).toBe("WorkspaceSearchIndexCreateFailed");
      expect(processRunSpy).toHaveBeenCalledTimes(0);

      const promotedLayer = Layer.mock(ProjectStore.ProjectStoreV2)({
        list: () =>
          Effect.succeed([
            {
              projectId: ProjectId.make("promoted-proj"),
              title: "Promoted",
              hasCustomTitle: false,
              workspaceRoot: promotedDir,
              defaultModelSelection: null,
              defaultThreadEnvMode: null,
              autoPull: false,
              faviconPath: null,
              projectIcon: null,
              scripts: [],
              trackedFolders: [],
              pinnedAt: null,
              archivedAt: null,
              createdAt: "2026-08-01T00:00:00.000Z",
              updatedAt: "2026-08-01T00:00:00.000Z",
              deletedAt: null,
            },
          ]),
      });
      const promotedIndex = yield* WorkspaceSearchIndex.make(promotedDir).pipe(
        Effect.provide(promotedLayer),
      );
      const search = yield* promotedIndex.search("note", 10);
      expect(search.entries).toEqual([{ kind: "file", path: "note.txt" }]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          testLayer,
          ServerConfig.layerTest(process.cwd(), { prefix: "t3-scratch-search-" }).pipe(
            Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
          ),
        ),
      ),
    ),
);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "falls back to git (Tier 2) for both paths and contents when rg is absent from PATH",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vcsProcess = yield* VcsProcess.VcsProcess;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tier2-fallback-" });
        yield* vcsProcess.run({ operation: "test.gitInit", command: "git", args: ["init"], cwd });
        yield* fs.makeDirectory(path.join(cwd, "src"), { recursive: true });
        yield* fs.writeFileString(path.join(cwd, "src/main.ts"), "export const token = 'abc';\n");
        yield* fs.writeFileString(path.join(cwd, ".gitignore"), "dist/\n");
        yield* fs.makeDirectory(path.join(cwd, "dist"), { recursive: true });
        yield* fs.writeFileString(path.join(cwd, "dist/bundle.js"), "token\n");

        yield* stubIsolatedPath("t3-tier2-bin-", ["git"]);
        const spy = vi.spyOn(vcsProcess, "run");

        const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
        const searched = yield* searchIndex.search("main", 20, "file");
        const content = yield* searchIndex.searchContents({
          query: "token",
          limit: 20,
          caseSensitive: true,
          wholeWord: true,
          useRegex: false,
        });

        expect(searched.entries).toEqual([{ kind: "file", path: "src/main.ts" }]);
        expect(content.matches.map((m) => m.path)).toEqual(["src/main.ts"]);
        const operations = spy.mock.calls.map(([input]) => input.operation);
        expect(operations).not.toContain("WorkspaceSearchIndex.rgFiles");
        expect(operations).not.toContain("WorkspaceSearchIndex.rgJson");
        expect(operations).toContain("WorkspaceSearchIndex.gitLsFiles");
        expect(operations).toContain("WorkspaceSearchIndex.gitGrep");
      }),
    ).pipe(Effect.provide(testLayer)),
);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "uses plain non-git Tier 3 search when rg is absent, skips binary/oversized files, and falls back on invalid regex",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vcsProcess = yield* VcsProcess.VcsProcess;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-tier3-plain-" });
        yield* fs.makeDirectory(path.join(cwd, "src"), { recursive: true });
        yield* fs.writeFileString(path.join(cwd, "src/app.ts"), "const needle = 1;\nneedle(\n");
        yield* fs.writeFile(
          path.join(cwd, "src/binary.bin"),
          new Uint8Array([0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0x00, 0x01]),
        );
        yield* fs.writeFile(
          path.join(cwd, "src/huge.txt"),
          Buffer.alloc(4 * 1024 * 1024 + 32, "a"),
        );

        yield* stubIsolatedPath("t3-tier3-bin-", []);
        const spy = vi.spyOn(vcsProcess, "run");

        const searchIndex = yield* WorkspaceSearchIndex.make(cwd);
        const pathResult = yield* searchIndex.search("app", 20, "file");
        const contentResult = yield* searchIndex.searchContents({
          query: "needle",
          limit: 20,
          caseSensitive: true,
          wholeWord: false,
          useRegex: false,
        });
        const invalidRegex = yield* searchIndex.searchContents({
          query: "needle(",
          limit: 20,
          caseSensitive: true,
          wholeWord: false,
          useRegex: true,
        });

        expect(pathResult.entries).toEqual([{ kind: "file", path: "src/app.ts" }]);
        expect(contentResult.matches).toEqual([
          {
            path: "src/app.ts",
            lineNumber: 1,
            lineContent: "const needle = 1;",
            matchRanges: [{ start: 6, end: 12 }],
          },
          {
            path: "src/app.ts",
            lineNumber: 2,
            lineContent: "needle(",
            matchRanges: [{ start: 0, end: 6 }],
          },
        ]);
        expect(invalidRegex.regexFallbackError).toBeDefined();
        expect(invalidRegex.matches).toEqual([
          {
            path: "src/app.ts",
            lineNumber: 2,
            lineContent: "needle(",
            matchRanges: [{ start: 0, end: 7 }],
          },
        ]);
        expect(spy).not.toHaveBeenCalled();
      }),
    ).pipe(Effect.provide(testLayer)),
);

it.live.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "preserves CJK UTF-8 to UTF-16 ranges, literal [/ { queries, .ignore precedence, and outside symlink denial across all 3 tiers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vcsProcess = yield* VcsProcess.VcsProcess;

        for (const tier of ["tier1-rg", "tier2-git", "tier3-plain"] as const) {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const isGit = tier !== "tier3-plain";
              const cwd = yield* fs.makeTempDirectoryScoped({ prefix: `t3-${tier}-` });
              const outside = yield* fs.makeTempDirectoryScoped({ prefix: `t3-${tier}-out-` });
              if (isGit) {
                yield* vcsProcess.run({
                  operation: "test.gitInit",
                  command: "git",
                  args: ["init"],
                  cwd,
                });
              }

              yield* fs.makeDirectory(path.join(cwd, "routes"), { recursive: true });
              yield* fs.writeFileString(path.join(cwd, "routes/[id].ts"), "export const id = 1;\n");
              yield* fs.writeFileString(
                path.join(cwd, "routes/foo{bar}.ts"),
                "export const bar = 2;\n",
              );
              const cjkLine = "前缀 中文 needle 🚀 后缀";
              yield* fs.writeFileString(path.join(cwd, "routes/cjk.ts"), `${cjkLine}\n`);

              yield* fs.writeFileString(path.join(cwd, ".gitignore"), "secret.ts\n");
              yield* fs.writeFileString(path.join(cwd, ".ignore"), "!secret.ts\nblocked.ts\n");
              yield* fs.writeFileString(path.join(cwd, "secret.ts"), "const needle = 'visible';\n");
              yield* fs.writeFileString(path.join(cwd, "blocked.ts"), "const needle = 'hidden';\n");

              yield* fs.writeFileString(path.join(outside, "leak.txt"), "needle leakTarget\n");
              yield* fs.symlink(outside, path.join(cwd, "outside-dir-link"));
              yield* fs.symlink(
                path.join(outside, "leak.txt"),
                path.join(cwd, "outside-file-link.txt"),
              );

              if (tier === "tier2-git") {
                yield* stubIsolatedPath("t3-bin-git-", ["git"]);
              } else if (tier === "tier3-plain") {
                yield* stubIsolatedPath("t3-bin-empty-", []);
              }

              const index = yield* WorkspaceSearchIndex.make(cwd);
              const listed = yield* index.list();
              const bracketSearch = yield* index.search("[id]", 10, "file");
              const braceSearch = yield* index.search("foo{bar}", 10, "file");
              const contentSearch = yield* index.searchContents({
                query: "needle",
                limit: 20,
                caseSensitive: true,
                wholeWord: false,
                useRegex: false,
              });
              const leakSearch = yield* index.searchContents({
                query: "leakTarget",
                limit: 10,
                caseSensitive: true,
                wholeWord: false,
                useRegex: false,
              });

              const listedPathSet = new Set(listed.entries.map((entry) => entry.path));
              expect(listedPathSet.has("outside-dir-link")).toBe(false);
              expect(listedPathSet.has("outside-file-link.txt")).toBe(false);
              expect(listedPathSet.has("blocked.ts")).toBe(false);
              expect(listedPathSet.has("secret.ts")).toBe(true);

              expect(bracketSearch.entries).toEqual([{ kind: "file", path: "routes/[id].ts" }]);
              expect(braceSearch.entries).toEqual([{ kind: "file", path: "routes/foo{bar}.ts" }]);

              const cjkMatch = contentSearch.matches.find((m) => m.path === "routes/cjk.ts");
              expect(cjkMatch).toBeDefined();
              expect(
                cjkMatch!.lineContent.slice(
                  cjkMatch!.matchRanges[0]!.start,
                  cjkMatch!.matchRanges[0]!.end,
                ),
              ).toBe("needle");
              expect(contentSearch.matches.some((m) => m.path === "blocked.ts")).toBe(false);
              expect(contentSearch.matches.some((m) => m.path.includes("outside"))).toBe(false);
              expect(leakSearch.matches).toEqual([]);
            }),
          );
        }
      }),
    ).pipe(Effect.provide(testLayer)),
);
