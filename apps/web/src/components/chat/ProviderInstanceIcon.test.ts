import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import { ProviderDriverKind } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import { providerLogoColor, providerTextColor } from "./ProviderInstanceIcon";

describe("providerTextColor", () => {
  it("uses packaged Pi icon fills", () => {
    expect(providerTextColor(PI_DRIVER_KIND)).toEqual({
      className: "text-(--icon-light) dark:text-(--icon-dark)",
      style: { "--icon-light": "#0F0F0F", "--icon-dark": "#F5F5F5" },
    });
  });

  it("has no packaged color for an unknown driver", () => {
    expect(providerTextColor(ProviderDriverKind.make("unknown"))).toEqual({});
    expect(providerLogoColor(ProviderDriverKind.make("unknown"))).toBeNull();
  });
});
