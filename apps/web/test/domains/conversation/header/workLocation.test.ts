import { expect, it } from "vite-plus/test";
import { workLocationLabel } from "~/domains/conversation/header/workLocation";

it("keeps the shortest distinguishing suffix for same-name worktrees", () => {
  const paths = ["/work/notes/river", "/work/copies/river", "/work/lake"];
  expect(workLocationLabel(paths[1]!, null, paths, "smart")).toBe("copies/river");
  expect(workLocationLabel(paths[2]!, null, paths, "smart")).toBe("lake");
  expect(workLocationLabel("C:\\notes\\river", null, ["D:\\notes\\river"], "smart")).toBe(
    "C:/notes/river",
  );
});
it("only shortens paths inside the actual project root in relative mode", () => {
  expect(workLocationLabel("/work/a/src", "/work/a/", [], "relative")).toBe("a · ./src");
  expect(workLocationLabel("/work/ab", "/work/a", [], "relative")).toBe("/work/ab");
  expect(workLocationLabel("C:\\river", "C:\\river", [], "full")).toBe("C:\\river");
});

it("treats the same folder with a trailing separator as one location", () => {
  expect(workLocationLabel("/work/river", null, ["/work/river/"], "smart")).toBe("river");
});
