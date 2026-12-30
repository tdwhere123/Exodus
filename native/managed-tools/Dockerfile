# syntax=docker/dockerfile:1

# Official multi-arch Ubuntu 24.04 LTS (noble-20261214, linux/amd64 + linux/arm64).
# Supported through 2029; pinned by multi-arch OCI index digest for reproducibility.
ARG BASE_IMAGE=ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09

FROM ${BASE_IMAGE} AS pwsh-downloader

ARG TARGETARCH
# PowerShell 7.6 LTS (supported through 2028-11-15), official GitHub Release v7.6.11.
ARG PWSH_VERSION=7.6.11
ARG PWSH_SHA256_AMD64=8c0150127a24e1d2058b725d205fde9c64217934f9ff7bb1b5e14ccc68a2d798
ARG PWSH_SHA256_ARM64=92e565d57588b625d3f086b94101bc5b1250cc22d07f50b02b1f7313fee7ebb0

ENV DEBIAN_FRONTEND=noninteractive

RUN set -eux; \
    apt-get update -o Acquire::Languages=none; \
    apt-get install -y --no-install-recommends ca-certificates curl; \
    rm -rf /var/lib/apt/lists/*; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$arch" in \
      amd64) \
        ps_arch="x64"; \
        expected_sha256="$PWSH_SHA256_AMD64"; \
        ;; \
      arm64) \
        ps_arch="arm64"; \
        expected_sha256="$PWSH_SHA256_ARM64"; \
        ;; \
      *) \
        echo "Unsupported target architecture for exodus-managed-tools: $arch (supported: amd64, arm64)" >&2; \
        exit 1; \
        ;; \
    esac; \
    url="https://github.com/PowerShell/PowerShell/releases/download/v${PWSH_VERSION}/powershell-${PWSH_VERSION}-linux-${ps_arch}.tar.gz"; \
    curl -fsSL --retry 3 --retry-delay 2 "$url" -o /tmp/powershell.tar.gz; \
    printf '%s  %s\n' "$expected_sha256" "/tmp/powershell.tar.gz" | sha256sum -c -; \
    mkdir -p /opt/microsoft/powershell/7; \
    tar -xzf /tmp/powershell.tar.gz -C /opt/microsoft/powershell/7; \
    chmod -R a+rX /opt/microsoft/powershell/7; \
    chmod 0755 /opt/microsoft/powershell/7/pwsh; \
    rm -f /tmp/powershell.tar.gz

FROM ${BASE_IMAGE}

LABEL org.exodus.managed-tools="1" \
      org.opencontainers.image.title="Exodus Managed Tools" \
      org.opencontainers.image.description="Isolated Linux runtime with PowerShell 7 Core, Bash, and Git for Exodus managed tools" \
      org.opencontainers.image.base.name="ubuntu:24.04"

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    HOME=/tmp \
    XDG_CACHE_HOME=/tmp/.cache \
    XDG_CONFIG_HOME=/tmp/.config \
    XDG_DATA_HOME=/tmp/.local/share \
    DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=false \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_EnableDiagnostics=0 \
    POWERSHELL_TELEMETRY_OPTOUT=1 \
    POWERSHELL_UPDATECHECK=Off \
    PSModuleAnalysisCachePath=/tmp/.cache/powershell/ModuleAnalysisCache

RUN set -eux; \
    apt-get update -o Acquire::Languages=none; \
    apt-get install -y --no-install-recommends \
      bash \
      ca-certificates \
      coreutils \
      diffutils \
      findutils \
      git \
      grep \
      less \
      libc6 \
      libgcc-s1 \
      libgssapi-krb5-2 \
      libicu74 \
      libssl3t64 \
      libstdc++6 \
      sed \
      zlib1g; \
    rm -rf /var/lib/apt/lists/*; \
    mkdir -p /workspace; \
    chmod 0755 /workspace; \
    printf '/.exodus-worktrees/\n' > /etc/exodus-git-excludes; \
    printf '[safe]\n\tdirectory = *\n[init]\n\tdefaultBranch = main\n[core]\n\texcludesFile = /etc/exodus-git-excludes\n' > /etc/gitconfig; \
    chmod 0644 /etc/gitconfig

COPY --from=pwsh-downloader /opt/microsoft/powershell/7 /opt/microsoft/powershell/7

RUN set -eux; \
    ln -sf /opt/microsoft/powershell/7/pwsh /usr/bin/pwsh; \
    test -x /bin/sleep; \
    test -x /bin/bash; \
    test -x /usr/bin/git; \
    test -x /usr/bin/pwsh

WORKDIR /workspace

ENTRYPOINT ["/bin/sleep"]
CMD ["infinity"]
