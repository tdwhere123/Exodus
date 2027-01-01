import { describe, expect, it } from "vite-plus/test";
import { addedHanSourceDebtKeys, compareHanSourceDebt, hanSourceKeys } from "./hanSourceDebt.ts";

describe("English GT-source Han debt", () => {
  it("finds Han text inside a rich GT entry without inspecting object keys", () => {
    expect(
      hanSourceKeys({
        english: "Copy key",
        rich: [{ k: "time", c: "有效期" }, "Expires"],
        ignored: { 中文: "Metadata key only" },
        unicode: "𠮷",
      }),
    ).toEqual(["rich", "unicode"]);
  });

  it("rejects one new Han source key even when total debt does not increase", () => {
    expect(compareHanSourceDebt({ old: "已有中文" }, ["old"])).toEqual({
      count: 1,
      duplicatedApproval: false,
      unexpected: [],
      retired: [],
    });
    expect(compareHanSourceDebt({ new: "新增中文" }, ["old"])).toEqual({
      count: 1,
      duplicatedApproval: false,
      unexpected: ["new"],
      retired: ["old"],
    });
  });

  it("rejects same-count allowance replacement across a reviewed base", () => {
    const current = { new: "新增中文" };
    expect(compareHanSourceDebt(current, ["new"]).unexpected).toEqual([]);
    expect(addedHanSourceDebtKeys(["old"], ["new"])).toEqual(["new"]);
    expect(addedHanSourceDebtKeys(["one", "two"], ["two"])).toEqual([]);
  });

  it("requires a retired key to leave the exact allowance and rejects duplicate allowances", () => {
    expect(compareHanSourceDebt({ old: "English now" }, ["old"])).toEqual({
      count: 0,
      duplicatedApproval: false,
      unexpected: [],
      retired: ["old"],
    });
    expect(compareHanSourceDebt({ old: "旧文字" }, ["old", "old"]).duplicatedApproval).toBe(true);
  });
});
