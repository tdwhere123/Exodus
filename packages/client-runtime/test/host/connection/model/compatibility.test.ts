import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_SCHEMA_FINGERPRINT,
  SCHEMA_FINGERPRINT_QUERY_PARAM,
  SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM,
  SERVER_SELF_UPDATE_CHANNEL_VERSION,
  type ExecutionEnvironmentDescriptor,
} from "@exodus/contracts/host";
import { describe, expect, it } from "vite-plus/test";

import {
  appendOrchestrationProtocol,
  appendServerSelfUpdateChannel,
  classifyOrchestrationProtocolCompatibility,
  orchestrationProtocolCompatibilityError,
} from "../../../../src/host/connection/model/compatibility.ts";

const descriptor = (
  orchestrationProtocolVersion?: number,
  schemaFingerprint: string | null = ORCHESTRATION_SCHEMA_FINGERPRINT,
  capabilities: ExecutionEnvironmentDescriptor["capabilities"] = { repositoryIdentity: true },
): ExecutionEnvironmentDescriptor => ({
  environmentId: EnvironmentId.make("environment-remote"),
  label: "Build Mac",
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "9.0.0",
  ...(orchestrationProtocolVersion === undefined ? {} : { orchestrationProtocolVersion }),
  ...(schemaFingerprint === null ? {} : { schemaFingerprint }),
  capabilities,
});

describe("orchestration protocol compatibility", () => {
  it("accepts the current protocol and schema fingerprint and announces both without disturbing socket credentials", () => {
    const current = descriptor(ORCHESTRATION_PROTOCOL_VERSION);
    expect(classifyOrchestrationProtocolCompatibility(current)).toEqual({ status: "compatible" });
    expect(orchestrationProtocolCompatibilityError(current)).toBeNull();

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

  it("formats the dedicated self-update management channel URL without orchestration params", () => {
    const updateUrl = new URL(
      appendServerSelfUpdateChannel(
        `wss://host.test/ws?wsTicket=secret&connectionMethod=relay&orchestrationProtocol=${ORCHESTRATION_PROTOCOL_VERSION}&schemaFingerprint=${encodeURIComponent(ORCHESTRATION_SCHEMA_FINGERPRINT)}&clientCapabilities=settingsSecretReferences`,
      ),
    );
    expect(updateUrl.searchParams.get(SERVER_SELF_UPDATE_CHANNEL_QUERY_PARAM)).toBe(
      String(SERVER_SELF_UPDATE_CHANNEL_VERSION),
    );
    expect(updateUrl.searchParams.get("orchestrationProtocol")).toBeNull();
    expect(updateUrl.searchParams.get(SCHEMA_FINGERPRINT_QUERY_PARAM)).toBeNull();
    expect(updateUrl.searchParams.get("clientCapabilities")).toBeNull();
    expect(updateUrl.searchParams.get("wsTicket")).toBe("secret");
    expect(updateUrl.searchParams.get("connectionMethod")).toBe("relay");
  });

  it("classifies missing schemaFingerprint as an outdated host and offers auto-update only with a compatible channel", () => {
    const withoutChannel = descriptor(ORCHESTRATION_PROTOCOL_VERSION, null, {
      repositoryIdentity: true,
      serverSelfUpdate: "boot-service",
    });
    expect(classifyOrchestrationProtocolCompatibility(withoutChannel)).toEqual({
      status: "host-outdated",
      reason: "schema-fingerprint-missing",
      canAutoUpdate: false,
    });
    const manualError = orchestrationProtocolCompatibilityError(withoutChannel);
    expect(manualError).toMatchObject({ reason: "unsupported" });
    expect(manualError?.message).toContain("schema fingerprint");
    expect(manualError?.message).toContain("manually");
    expect(manualError).not.toHaveProperty("serverUpdateRequired");

    const withChannel = descriptor(ORCHESTRATION_PROTOCOL_VERSION, null, {
      repositoryIdentity: true,
      serverSelfUpdate: "boot-service",
      serverSelfUpdateChannel: SERVER_SELF_UPDATE_CHANNEL_VERSION,
    });
    expect(classifyOrchestrationProtocolCompatibility(withChannel)).toEqual({
      status: "host-outdated",
      reason: "schema-fingerprint-missing",
      canAutoUpdate: true,
    });
    expect(orchestrationProtocolCompatibilityError(withChannel)).toMatchObject({
      reason: "unsupported",
      serverUpdateRequired: true,
    });
  });

  it("classifies same-protocol mismatched schemaFingerprint as direction-unknown and never offers host auto-update", () => {
    const mismatched = descriptor(ORCHESTRATION_PROTOCOL_VERSION, "sf1:0000000000000000", {
      repositoryIdentity: true,
      serverSelfUpdate: "boot-service",
      serverSelfUpdateChannel: SERVER_SELF_UPDATE_CHANNEL_VERSION,
    });
    expect(classifyOrchestrationProtocolCompatibility(mismatched)).toEqual({
      status: "direction-unknown",
      serverFingerprint: "sf1:0000000000000000",
      clientFingerprint: ORCHESTRATION_SCHEMA_FINGERPRINT,
    });
    const error = orchestrationProtocolCompatibilityError(mismatched);
    expect(error).toMatchObject({ reason: "unsupported" });
    expect(error?.message).toContain("sf1:0000000000000000");
    expect(error?.message).toContain("RPC and stream schemas");
    expect(error?.message).toContain(ORCHESTRATION_SCHEMA_FINGERPRINT);
    expect(error?.message).toContain("manually");
    expect(error).not.toHaveProperty("serverUpdateRequired");
  });

  it("treats missing protocol metadata as protocol 1 (host-outdated)", () => {
    const error = orchestrationProtocolCompatibilityError(descriptor());
    if (Number(ORCHESTRATION_PROTOCOL_VERSION) === 1) {
      expect(error).toBeNull();
    } else {
      expect(error).toMatchObject({ reason: "unsupported" });
      expect(error?.message).toContain("manually");
      expect(error).not.toHaveProperty("serverUpdateRequired");
    }
  });

  it("classifies a newer server protocol as client-outdated and never offers host auto-update", () => {
    const newer = descriptor(ORCHESTRATION_PROTOCOL_VERSION + 1, ORCHESTRATION_SCHEMA_FINGERPRINT, {
      repositoryIdentity: true,
      serverSelfUpdate: "boot-service",
      serverSelfUpdateChannel: SERVER_SELF_UPDATE_CHANNEL_VERSION,
    });
    expect(classifyOrchestrationProtocolCompatibility(newer)).toEqual({
      status: "client-outdated",
    });
    const error = orchestrationProtocolCompatibilityError(newer);
    expect(error).toMatchObject({ reason: "unsupported" });
    expect(error?.message).toContain("This client is not supported");
    expect(error).not.toHaveProperty("serverUpdateRequired");
  });

  it("offers a remote update only for an older host that supports self-update and the compatible management channel", () => {
    const older = descriptor(ORCHESTRATION_PROTOCOL_VERSION - 1);
    const withCapabilities = (capabilities: ExecutionEnvironmentDescriptor["capabilities"]) =>
      orchestrationProtocolCompatibilityError({ ...older, capabilities });

    expect(
      withCapabilities({
        repositoryIdentity: true,
        serverSelfUpdate: "boot-service",
        serverSelfUpdateChannel: SERVER_SELF_UPDATE_CHANNEL_VERSION,
      }),
    ).toMatchObject({ serverUpdateRequired: true });
    // Legacy host without serverSelfUpdateChannel cannot be auto-updated over bare /ws.
    expect(
      withCapabilities({
        repositoryIdentity: true,
        serverSelfUpdate: "boot-service",
      }),
    ).not.toHaveProperty("serverUpdateRequired");
    expect(
      withCapabilities({
        repositoryIdentity: true,
        serverSelfUpdate: "boot-service",
        serverSelfUpdateChannel: SERVER_SELF_UPDATE_CHANNEL_VERSION + 1,
      }),
    ).not.toHaveProperty("serverUpdateRequired");
    expect(withCapabilities({ repositoryIdentity: true })).not.toHaveProperty(
      "serverUpdateRequired",
    );
    expect(
      withCapabilities({
        repositoryIdentity: true,
        serverSelfUpdate: "desktop-managed",
        serverSelfUpdateChannel: SERVER_SELF_UPDATE_CHANNEL_VERSION,
      }),
    ).not.toHaveProperty("serverUpdateRequired");
    expect(
      withCapabilities({
        repositoryIdentity: true,
        serverSelfUpdate: "desktop-managed",
        desktopAppUpdate: true,
        serverSelfUpdateChannel: SERVER_SELF_UPDATE_CHANNEL_VERSION,
      }),
    ).toMatchObject({ serverUpdateRequired: true });
  });
});
