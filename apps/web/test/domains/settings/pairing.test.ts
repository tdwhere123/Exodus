import { pairingPermissions } from "@exodus/contracts/access";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";
import {
  pairingInput,
  verifiedPairingCredential,
} from "~/domains/settings/connected/controllers/pairing";

it("verifies the exact permissions before exposing a one-time credential", () => {
  const read = pairingPermissions(pairingInput("", false));
  const input = pairingInput(" Tablet ", true);
  const operate = pairingPermissions(input);
  expect(read).toEqual(["orchestration:read"]);
  expect(input).toEqual({
    label: "Tablet",
    scopes: ["orchestration:read", "orchestration:operate"],
  });
  const receipt = { id: "link", credential: "test-code", expiresAt: DateTime.makeUnsafe(0) };
  expect(verifiedPairingCredential(read, receipt)).toBeNull();
  expect(verifiedPairingCredential(read, { ...receipt, permissions: operate })).toBeNull();
  expect(verifiedPairingCredential(operate, { ...receipt, permissions: read })).toBeNull();
  expect(
    verifiedPairingCredential(operate, { ...receipt, permissions: [...read, ...read] }),
  ).toBeNull();
  expect(
    verifiedPairingCredential(
      operate,
      { ...receipt, permissions: [...operate].reverse() },
      "https://example.test/",
    )?.pairingUrl,
  ).toBe("https://example.test/pair#token=test-code");
});
