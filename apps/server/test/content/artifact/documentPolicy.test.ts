import { describe, expect, it } from "vite-plus/test";

import {
  prepareRenderDocument,
  repairUnclosedRenderDoctype,
} from "../../../src/content/artifact/documentPolicy.ts";

const fragment = "<!doctype html><head><title>方案对比</title></head><body><p>方案对比</p></body>";

describe("prepareRenderDocument", () => {
  it("closes a doctype before the policy meta", () => {
    const prepared = prepareRenderDocument(fragment);

    expect(prepared).not.toContain("html<meta");
    expect(prepared).not.toContain("</script>><head>");
    expect(prepared).not.toContain("</script>><html>");
    expect(prepared.slice(0, "<!doctype html>".length).toLowerCase()).toBe("<!doctype html>");
    const head = prepared.toLowerCase().indexOf("<head>");
    const policy = prepared.indexOf("Content-Security-Policy");
    const title = prepared.indexOf("<title>方案对比</title>");
    const body = prepared.indexOf("<p>方案对比</p>");
    expect(head).toBeGreaterThanOrEqual(0);
    expect(policy).toBeGreaterThan(head);
    expect(title).toBeGreaterThan(policy);
    expect(body).toBeGreaterThan(title);
  });

  it("closes a legacy public doctype before inserting the policy", () => {
    const prepared = prepareRenderDocument(
      '<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd"><html><head><title>方案对比</title></head><body><p>方案对比</p></body></html>',
    );

    expect(prepared).not.toContain("html<meta");
    expect(prepared).not.toContain("</script>><head>");
    expect(
      prepared.startsWith(
        '<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01//EN" "http://www.w3.org/TR/html4/strict.dtd"><html><head>',
      ),
    ).toBe(true);
    expect(prepared.indexOf("Content-Security-Policy")).toBeGreaterThan(prepared.indexOf("<head>"));
    expect(prepared).toContain("<p>方案对比</p>");
  });

  it("repairs a document stored with the policy meta inside the doctype", () => {
    const broken =
      '<!doctype html<meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><script>void 0</script>><head></head><body><p>方案对比</p></body>';
    const repaired = repairUnclosedRenderDoctype(broken);

    expect(repaired).not.toContain("html<meta");
    expect(repaired).not.toContain("</script>><head>");
    expect(repaired?.startsWith("<!doctype html><meta")).toBe(true);
    expect(repaired).toContain("</script><head>");
    expect(repaired).toContain("<p>方案对比</p>");
    expect(repairUnclosedRenderDoctype("<!doctype html><p>kept</p>")).toBeNull();
    expect(repairUnclosedRenderDoctype(prepareRenderDocument(fragment))).toBeNull();
  });
});
