/**
 * Sandbox capability probe. V1 Linux ships path gate + process-group kill +
 * env scrub only — no user namespace / seccomp / bubblewrap wiring.
 * Never claim full isolation when those are absent.
 */

export type IsolationLevel = "none" | "degraded" | "unsupported";

export type IsolationCapabilities = {
  readonly platform: NodeJS.Platform;
  readonly pathGate: boolean;
  readonly processGroup: boolean;
  readonly envScrub: boolean;
  readonly userNamespace: boolean;
  readonly seccomp: boolean;
  readonly bubblewrap: boolean;
};

export type IsolationProbe = {
  readonly isolationLevel: IsolationLevel;
  readonly capabilities: IsolationCapabilities;
  readonly reasons: readonly string[];
};

/**
 * Probe what this host can honestly claim. Does not enable kernel sandboxes.
 * Non-Linux → unsupported (Win/WSL belong to later platform cards).
 */
export function probeIsolation(
  platform: NodeJS.Platform = process.platform,
): IsolationProbe {
  if (platform !== "linux") {
    return {
      isolationLevel: "unsupported",
      capabilities: {
        platform,
        pathGate: false,
        processGroup: false,
        envScrub: false,
        userNamespace: false,
        seccomp: false,
        bubblewrap: false,
      },
      reasons: [
        `platform ${platform} is not Linux V1; Win/WSL sandbox deferred to platform cards`,
      ],
    };
  }

  return {
    isolationLevel: "degraded",
    capabilities: {
      platform: "linux",
      pathGate: true,
      processGroup: true,
      envScrub: true,
      userNamespace: false,
      seccomp: false,
      bubblewrap: false,
    },
    reasons: [
      "V1 provides path gate + process-group lifecycle + env scrub only",
      "no user namespace / seccomp / bubblewrap enforcement in this build",
    ],
  };
}
