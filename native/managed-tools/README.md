# Exodus Managed Tools（Docker Desktop Linux 隔离运行时）

本目录提供 Exodus 在 **Windows** 与 **macOS** 上通过本机 **Docker Desktop（Linux 容器模式）** 隔离执行托管工具所需的镜像定义与真实验证脚本：

- **Windows**：容器内使用 **PowerShell 7 Core (`pwsh`)** + **Linux Git (`git`)**
- **macOS**：容器内使用 **Bash (`/bin/bash`)** + **Linux Git (`git`)**
- **支持架构**：同时支持 `x64`（`linux/amd64`）与 `arm64`（`linux/arm64`，如 Apple Silicon Mac、Windows ARM64）
- **默认本地镜像名**：`exodus-managed-tools:1`
- **镜像标识标签**：`org.exodus.managed-tools=1`

## 1. 镜像内容与可复现来源

[`Dockerfile`](./Dockerfile) 仅使用公开可信的多架构官方基础与上游发行包，不拉取也不上传任何私有项目或用户数据：

- 基础镜像：官方多架构 `ubuntu:24.04`（按 OCI index digest 固定，对应 `noble-20261214`，覆盖 `linux/amd64` 与 `linux/arm64`）
- PowerShell 7 Core：官方 GitHub Release `v7.6.11`（LTS），构建时按目标架构校验官方 SHA-256
- Bash 与 Git：Ubuntu 24.04 官方仓库中的 `bash` 与 `git`

> 若构建时因公司代理、防火墙或网络波动导致 Docker Hub / Ubuntu apt / GitHub Releases 下载失败，Docker 会直接报错退出；请先检查本机 Docker Desktop 的网络与代理设置后再重试。

## 2. 本机准备（Windows / macOS）

### Windows

1. 安装并启动 **Docker Desktop for Windows**（引擎内部的虚拟化方案不改变 Exodus 当前工作环境）。
2. 确认 Docker Desktop 当前处于 **Linux containers** 模式（任务栏 Docker 图标菜单中若显示 `Switch to Windows containers...`，说明当前已是 Linux 容器模式）。
3. 在 PowerShell 中验证 Linux 引擎可用：

   ```powershell
   docker info --format "{{.OSType}} {{.Architecture}}"
   ```

   输出以 `linux` 开头即表示准备就绪。

### macOS

1. 安装并启动 **Docker Desktop for Mac**（Apple Silicon 为 `arm64`，Intel 为 `x64`，默认运行 Linux 容器）。
2. 在终端中验证 Linux 引擎可用：

   ```bash
   docker info --format '{{.OSType}} {{.Architecture}}'
   ```

   输出以 `linux` 开头即表示准备就绪。

## 3. 构建本地镜像

在 Exodus 仓库根目录执行（Windows PowerShell 与 macOS 终端命令相同）：

```bash
docker build -t exodus-managed-tools:1 native/managed-tools
```

构建完成后，确认镜像标签 `org.exodus.managed-tools=1` 已写入：

```bash
docker image inspect --format '{{index .Config.Labels "org.exodus.managed-tools"}}' exodus-managed-tools:1
```

预期输出：`1`。

## 4. 隔离运行参数说明

Exodus 启动该容器时固定启用以下隔离与资源限制参数：

```bash
docker run -d \
  --read-only \
  --tmpfs /tmp:rw,nosuid,nodev \
  --cap-drop=ALL \
  --security-opt=no-new-privileges \
  --pids-limit=256 \
  --memory=1g \
  --memory-swap=1g \
  --workdir /workspace \
  --env HOME=/tmp \
  --mount type=bind,source=<空临时目录或授权工作区>,target=/workspace \
  --entrypoint /bin/sleep \
  exodus-managed-tools:1 \
  infinity
```

容器启动后，按平台通过 `docker exec -i <container-id>` 执行命令：

- Windows 托管 Shell：`docker exec -i <id> pwsh -NoLogo -NoProfile -NonInteractive -Command ...`
- macOS 托管 Shell：`docker exec -i <id> /bin/bash -c ...`

安全与隔离边界：

- 根文件系统只读，写入限于内存临时目录 `/tmp` 和授权挂载。普通项目映射到 `/workspace`。
- 桌面 Git 默认在项目的 `.exodus-worktrees/<仓库>/<分支及摘要>` 创建工作树。切入时，Host 核对检出目录的 `.git` 文件和共享元数据的反向登记，只挂载该工作树和共享的 `.git`，保留两者在 `/workspace` 下的原有路径。兄弟工作树和主检出的文件不随之挂载。外部自定义工作树目录不适用此布局，请使用默认设置。受管工作树的 Git 路径属于 Linux 容器，宿主 Git 不能直接复用这些绝对路径。
- `HOME=/tmp`，不挂载也不读取宿主机用户目录、SSH 密钥或本机 `~/.gitconfig`。
- 本地 Git 身份测试统一通过临时 `git -c user.name=... -c user.email=...` 传入，不依赖也不写入任何用户数据。

## 5. 运行真实 Smoke 验证

[`smoke.sh`](./smoke.sh) 会创建独立的空临时目录挂载到 `/workspace`，按上述完整隔离参数启动容器，并实际验证：

1. `org.exodus.managed-tools=1` 镜像标签；
2. 根文件系统只读、`/tmp` 可写、`/workspace` 初始为空；
3. `pwsh` 执行、标准输入管道与 `/workspace` 读写；
4. `/bin/bash` 执行、标准输入管道与 `/workspace` 读写；
5. Linux `git` 使用临时 `git -c` 身份完成本地仓库初始化、修改、diff 与提交，且不读取宿主机全局配置；
6. 执行中取消长耗时命令并强制清理容器与临时目录，确认无残留。

在 macOS / Linux 终端或 Windows Git Bash 中运行：

```bash
bash native/managed-tools/smoke.sh
```

若希望一步完成构建与验证，可执行：

```bash
bash native/managed-tools/smoke.sh --build
```

## 6. 在原生主机验收

Managed Tools Runtime 在推送时使用 Ubuntu。要验证原生路径、挂载和回收，由仓库所有者从 main 手动选择 `windows-x64`、`macos-x64` 或 `macos-arm64`。使用带 `exodus-docker` 标签、已启动 Docker Desktop Linux 引擎的一次性自托管 runner。Windows 还需 Git Bash。请勿将日常工作的 Docker 主机作为验收机，测试会构建同名镜像并执行宿主启动清理。

同一任务先运行镜像冒烟测试，再通过 Host 资源服务执行 PowerShell、Bash 和 Git，检查拒绝挂载用户主目录、读写同一临时项目和释放资源。Ubuntu 的结果只能证明 Linux 引擎路径，原生端分别记录。

## 7. 常见问题排查

- **`Docker daemon must run Linux containers`**：Docker Desktop 未启动，或 Windows 端切换到了 Windows containers 模式。请启动 Docker Desktop 并切回 Linux containers。
- **构建时下载超时或 TLS 错误**：检查 Docker Desktop 的 Proxy / DNS 设置，确认可访问 Docker Hub、`archive.ubuntu.com` / `ports.ubuntu.com` 与 `github.com`。
- **重建干净镜像**：如需跳过本地缓存重新构建，可执行：

  ```bash
  docker build --no-cache --pull -t exodus-managed-tools:1 native/managed-tools
  ```
