import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_QUERY_PARAM,
  type ExecutionEnvironmentDescriptor,
} from "@exodus/contracts/host";
import { describe, expect, it } from "vite-plus/test";

import {
  appendOrchestrationProtocol,
  orchestrationProtocolCompatibilityError,
} from "../../../../src/host/connection/model/compatibility.ts";

const descriptor = (
  orchestrationProtocolVersion?: number,
  schemaFingerprint: string | null = ORCHESTRATION_SCHEMA_FINGERPRINT,
): ExecutionEnvironmentDescriptor => ({
  environmentId: EnvironmentId.make("environment-remote"),
  label: "Build Mac",
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "9.0.0",
  ...(orchestrationProtocolVersion === undefined ? {} : { orchestrationProtocolVersion }),
  ...(schemaFingerprint === null ? {} : { schemaFingerprint }),
  capabilities: { repositoryIdentity: true },
});

describe("orchestration protocol compatibility", () => {
  it("accepts the current protocol and schema fingerprint and announces both without disturbing socket credentials", () => {
    expect(
      orchestrationProtocolCompatibilityError(descriptor(ORCHESTRATION_PROTOCOL_VERSION)),
    ).toBeNull();

    const socketUrl = new URL(
      appendOrchestrationProtocol("wss://host.test/ws?wsTicket=secret&connectionMethod=relay"),
    );
    expect(socketUrl.searchParams.get("orchestrationProtocol")).toBe(
      String(ORCHESTRATION_PROTOCOL_VERSION),
    );
    expect(socketUrl.searchParams.get(SCHEMA_FINGERPRINT_QUERY_PARAM)).toBe(
      ORCHESTRATION_SCHEMA_FINGERPRINT,
    );
    expect(socketUrl.searchParams.get("clientCapabilities")).toBe("settingsSecretReferences");
    expect(socketUrl.searchParams.get("wsTicket")).toBe("secret");
    expect(socketUrl.searchParams.get("connectionMethod")).toBe("relay");
  });

  it("fails closed when the server omits schemaFingerprint", () => {
    const error = orchestrationProtocolCompatibilityError(
      descriptor(ORCHESTRATION_PROTOCOL_VERSION, null),
    );
    expect(error).toMatchObject({ reason: "unsupported" });
    expect(error?.message).toContain("schema fingerprint");
  });

  it("fails closed when the server reports a mismatched schemaFingerprint", () => {
    const error = orchestrationProtocolCompatibilityError(
      descriptor(ORCHESTRATION_PROTOCOL_VERSION, "sf1:0000000000000000"),
    );
    expect(error).toMatchObject({ reason: "unsupported" });
    expect(error?.message).toContain("sf1:0000000000000000");
    expect(error?.message).toContain(ORCHESTRATION_SCHEMA_FINGERPRINT);
  });

  it("treats missing metadata as protocol 1", () => {
    const error = orchestrationProtocolCompatibilityError(descriptor());
    if (Number(ORCHESTRATION_PROTOCOL_VERSION) === 1) {
      expect(error).toBeNull();
    } else {
      expect(error).toMatchObject({ reason: "unsupported" });
    }
  });

  it("blocks a different protocol before connecting", () => {
    const error = orchestrationProtocolCompatibilityError(
      descriptor(ORCHESTRATION_PROTOCOL_VERSION + 1),
    );
    expect(error).toMatchObject({ reason: "unsupported" });
    expect(error?.message).toContain("This client is not supported");
    expect(error).not.toHaveProperty("serverUpdateRequired");
  });

  it("offers a remote update only for an older host that can update itself", () => {
    const older = descriptor(ORCHESTRATION_PROTOCOL_VERSION - 1);
    const withCapabilities = (capabilities: ExecutionEnvironmentDescriptor["capabilities"]) =>
      orchestrationProtocolCompatibilityError({ ...older, capabilities });

    expect(
      withCapabilities({ repositoryIdentity: true, serverSelfUpdate: "boot-service" }),
    ).toMatchObject({ serverUpdateRequired: true });
    expect(withCapabilities({ repositoryIdentity: true })).not.toHaveProperty(
      "serverUpdateRequired",
    );
    expect(
      withCapabilities({ repositoryIdentity: true, serverSelfUpdate: "desktop-managed" }),
    ).not.toHaveProperty("serverUpdateRequired");
    expect(
      withCapabilities({
        repositoryIdentity: true,
        serverSelfUpdate: "desktop-managed",
        desktopAppUpdate: true,
      }),
    ).toMatchObject({ serverUpdateRequired: true });
  });
});
