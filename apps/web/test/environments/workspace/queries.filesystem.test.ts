import { AuthFilesystemReadScope, type AuthSessionState } from "@exodus/contracts/access";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  session: null as Pick<AuthSessionState, "authenticated" | "scopes"> | null,
  sessionError: null as string | null,
  sessionWaiting: false,
  phase: "connected" as "connected" | "offline",
  sessionAtom: {},
  searchAtom: {},
  searchRequests: vi.fn(),
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useCallback: <A>(callback: A) => callback,
  useEffect: () => {},
  useMemo: <A>(factory: () => A) => factory(),
  useState: <A>(value: A) => [value, vi.fn()],
}));
vi.mock("~/environments/access", () => ({
  environmentSession: { sessionStateAtom: () => state.sessionAtom },
}));
vi.mock("~/environments/environments", () => ({
  useEnvironmentPresentation: () => ({
    isReady: true,
    presentation: { connection: { phase: state.phase, error: null } },
  }),
}));
vi.mock("~/environments/workspace/projects", () => ({
  projectEnvironment: {
    searchEntries: (target: unknown) => {
      state.searchRequests(target);
      return state.searchAtom;
    },
  },
}));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
vi.mock("~/rpc/environmentQuery", () => ({
  useEnvironmentQuery: (atom: unknown) => ({
    data:
      atom === state.sessionAtom
        ? state.session
        : atom === state.searchAtom
          ? { entries: [{ path: "src/index.ts", kind: "file" }] }
          : null,
    error: atom === state.sessionAtom ? state.sessionError : null,
    isPending:
      atom === state.sessionAtom &&
      (state.sessionWaiting || (state.session === null && state.sessionError === null)),
    refresh: vi.fn(),
  }),
}));

import { useComposerPathSearch } from "~/environments/workspace/filesystem";

const target = {
  environmentId: EnvironmentId.make("test-environment"),
  cwd: "/repo",
  query: "src",
};

beforeEach(() => {
  state.session = null;
  state.sessionError = null;
  state.sessionWaiting = false;
  state.phase = "connected";
  state.searchRequests.mockClear();
});

it.each([
  { query: "", expected: "" },
  { query: "src", expected: "src" },
  { query: "a".repeat(256), expected: "a".repeat(256) },
  {
    query: ["a".repeat(86), "b".repeat(86), "c".repeat(86), "unique.ts"].join("/"),
    expected: ["a".repeat(86), "b".repeat(86), "c".repeat(82)].join("/"),
  },
  { query: `${"a".repeat(255)}😀/boundary.ts`, expected: "a".repeat(255) },
  { query: `${"a".repeat(254)}😀/boundary.ts`, expected: `${"a".repeat(254)}😀` },
])(
  "bounds the path search request while preserving query identity: $query",
  ({ query, expected }) => {
    state.session = { authenticated: true, scopes: [AuthFilesystemReadScope] };
    const result = useComposerPathSearch({ ...target, query: ` ${query} ` });

    expect(state.searchRequests).toHaveBeenCalledExactlyOnceWith({
      environmentId: target.environmentId,
      input: { cwd: target.cwd, query: expected, limit: 80 },
    });
    expect(result.searchedTarget).toMatchObject({ ...target, query });
    expect(result.searchedQuery).toBe(query);
    expect(result.isPending).toBe(false);
  },
);

it("shows path-search denial before typing and never issues an unauthorized request", () => {
  state.session = { authenticated: true, scopes: [] };
  for (const query of ["", target.query]) {
    const result = useComposerPathSearch({ ...target, query });
    expect(state.searchRequests).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      entries: [],
      error: "This connection cannot search host files.",
      isPending: false,
    });
  }
  expect(state.searchRequests).not.toHaveBeenCalled();
});

it("keeps confirmed path-search access during revalidation and drops results when revoked", () => {
  state.session = { authenticated: true, scopes: [AuthFilesystemReadScope] };
  state.sessionWaiting = true;
  expect(useComposerPathSearch(target)).toMatchObject({
    entries: [{ path: "src/index.ts", kind: "file" }],
    isPending: false,
  });

  state.searchRequests.mockClear();
  state.sessionWaiting = false;
  state.session = { authenticated: true, scopes: [] };
  const result = useComposerPathSearch(target);
  expect(state.searchRequests).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    entries: [],
    error: "This connection cannot search host files.",
    isPending: false,
  });
});

it("fails closed on path search after a session check fails, even with a cached grant", () => {
  state.session = { authenticated: true, scopes: [AuthFilesystemReadScope] };
  state.sessionError = "The session has expired.";
  const result = useComposerPathSearch(target);
  expect(state.searchRequests).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    entries: [],
    error: state.sessionError,
    isPending: false,
  });
});
