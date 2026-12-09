# T00 桌面基线：本地与托管样本

固定对照：`55cd7c2338dc5c1262577af35d12abca95f93ed5`。其产品树与 18/18 CI 通过的 `70bb395b7` 相同。桌面生产源码按计划口径复数为 3,304 文件、875,662 行；原始挑战基线 `3174bbe82` 为 3,303 文件、876,011 行。以下都是旧实现的测量，没有性能提高或发版结论。首轮表是本地快照；正式 Linux 托管浏览器和 100k 的实测在最后一节。源码子集、测试入口与完整安装包不是同一验收口径。

| 基准             | 已取得的证据                                                                                                                                                                                                                         | 尚未验收                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| B1 启动          | Linux 源码 CLI，两份独立临时 profile：真实 descriptor 可读分别用时 6,177 / 5,884 ms，进程均已退出。                                                                                                                                  | Node 版本与正式构建不同；还需正式 Server 和 Electron 首窗可操作。                                                         |
| B2 首屏          | 已确定用生产 Web dist 测传输、包体与可输入时间，不使用 dev server 或旧 dist。                                                                                                                                                        | 新构建、首次输入采样。                                                                                                    |
| B3 会话 / Space  | 原有 24 次切换用例只有 2 次跨 Space，不能把 24 次混合 p95 当作跨 Space p95。                                                                                                                                                         | 同 Space、首次跨 Space、回到已热 Space 分开记录；待完整浏览器依赖。                                                       |
| B4 长历史重连    | 1k / 10k 的生产 WS 订阅处理器与 SQLite 链路，两轮输出摘要一致；每轮 6 次预热、30 次测量。10k 快照 p95 为 36.56 / 16.42 ms，增量为 11.51 / 5.53 ms。                                                                                  | 本机样本按范围保留；本机未跑 100k，不含网络传输和前端。                                                                   |
| B5 Markdown      | 计数点设在真实 HAST 解析路径，不把 React render 当作解析次数。                                                                                                                                                                       | 待完整浏览器依赖与独立重复采样。                                                                                          |
| B6 富视图        | 真实 Pi 接本地脚本模型：105 项工具目录共 78,007 UTF-8 字节；七个组件的普通创建参数 1,379 字节，给模型的成功回执 264 字节，不含组件回显。                                                                                             | 未测权威 tokenizer、规范化/降级/重试的成本，也未把 Host action 误当作模型续轮。T10 先测这些缺口，不重写已紧凑的成功路径。 |
| B7 SQLite 写放大 | 两对独立对照，走真实 Main → 固定 Pi → 本地三段模拟响应 → 持久终态。每次发送 / 流式 / 结算分别改动 106 / 1 / 76 行，共 183；显式 COMMIT 分别 16 / 4 / 12，另有 6 / 0 / 1 条自动提交写语句。                                           | 11 个选定触发器共观测到 10 个逻辑受影响行；本数据只到持久终态，不含后续后台收尾，不是优化后的结果。                       |
| B8 空闲内存      | 启动校准只验证了进程与描述端点匹配，不作为 RSS 证据。                                                                                                                                                                                | 完整桌面+Server、空载 60 秒，以及操作 4 会话和 2 终端并关闭后的测量。                                                     |
| B9 文件观察      | Linux 工作盘，真实观察入口 + SQLite，每个并发档位每轮 1 次热身、20 次采样，两轮 1/5/20 订阅 p95 分别为 127.78/131.83、127.54/129.07、130.89/129.15 ms。共得到 1,040 个预期采样事实（不含热身），无丢失或重复记录，作用域句柄全释放。 | 不外推到其他文件系统或操作系统。另一个低余量 tmpfs 试验有 SQLite `ENOSPC`，不混入结果。                                   |
| B9 格式转换      | 隔离 fixture 走生产转换入口，真实 Pandoc/FFmpeg。两轮各 12 次采样，24/24 均取消 DOCX、回收进程并使等待中的 FLAC 完成。                                                                                                               | 取消至下一任务启动的两轮 p95 为 11.97–72.77 ms，按全范围保留作同环境对照。                                                |

原始观测：[启动、重连、富视图](t00-runtime-samples.json)，[文件观察](t00-observation-samples.json)，[格式转换](t00-conversion-samples.json)。[SQLite 写放大](t00-sqlite-samples.json)两对报告字节相同，保留一份报告及复跑校验。T00 尚未通过；R1–R7 仍单列，不由 CI 结果代替。

## 文件观察复跑

在已安装锁定依赖、使用仓库固定 Node 的 Linux 工作树运行；具体运行环境和源码状态随报告记录：

```sh
EXODUS_BENCH_TMPROOT="$PWD" node scripts/exodus/bench/observation/bench-observers.mjs
```

默认 1/5/20 个订阅，每档 1 次热身和 20 次正式采样。脚本只使用随机的临时目录与隔离 SQLite；会检查磁盘容量。加固后用 1 次正式采样冒烟复验：每档分别收到 1/5/20 条预期事实，全部句柄释放。这不是新的 p95 对照。

## Web 与富视图复跑（Linux）

使用仓库固定 Node、冻结锁文件的完整依赖和仓库 Playwright 版本。B2 要新构建的生产 `apps/web/dist`，不能用 dev server 或旧包；B3/B5 要真实 Chromium，不用 jsdom 顶替。以下各组在同一运行器串行重复两轮并保留各自原始样本。

```sh
node apps/server/node_modules/playwright-core/cli.js install --with-deps --only-shell chromium
(cd apps/web && pnpm exec vp build)
node scripts/exodus/bench/web/bench-first-load-host.mjs 5
node scripts/exodus/bench/web/navigation-markdown-rich.mjs navigation
node scripts/exodus/bench/web/navigation-markdown-rich.mjs streaming-markdown
node scripts/exodus/bench/web/navigation-markdown-rich.mjs rich-wire
node scripts/exodus/bench/web/bench-conversion.mjs
```

B6 需要预先按仓库 CI 固定版本及 SHA 准备 `EXODUS_TEST_PI_EXECUTABLE`；脚本会在启动前再验。隔离复跑的两次报告 SHA-256 均为 `db7b61c36e1e65fb47a582dfd2676a9749c95072d42a423c1d94bc6228d645e9`，工具目录和普通成功回执的字节数一致。B9 转换需要本机 Pandoc、FFmpeg。B2 已试通隔离 Host 启动与一次性配对签发，但未完成浏览器兑换与计时；B3/B5 无有效实测，保留未验收。基准不使用真实账号或供应商服务。

## 锁定 Node 26.13.1 的校准与写入复跑

- [启动和重连样本](t00-node26-samples.json)：Linux 源码宿主两次就绪 6,014 / 5,404 ms；本轮观测到的进程、端口、临时配置均清理。依然不是安装包首窗至可操作的基线。B4 两轮含真实服务端重连和独立的客户端 reducer；100k 预检需 771,131,136 B，本机可用 265,572,352 B，未建大库。
- [SQLite 两组计数](t00-node26-sqlite-counts.json)：每个实例是一条 Main 对话通过固定 Pi 和本地三段响应落盘，持久结果一致。32 条显式 COMMIT、7 条自动提交写、183 次 SQLite 行变更，持久终态后不再计。一次对照记录 12 个而非 13 个结算 BEGIN，没有把这项差异抹掉。
- [桌面启动、内存和隔离说明](../../scripts/exodus/bench/desktop/bench-startup.md)。新版夹具校准 9/9；整机空载与结束 4 个会话、2 个实际终端后的 60 秒读数仍未取得。

```sh
pnpm bench:test-startup
pnpm bench:projection --messages=10000 --samples=30 --warmup=6
pnpm bench:sqlite
```

依赖、终端、Pi 及磁盘条件见各脚本；B4/B7 使用本机临时测试数据，不能作为正式发布的验收。

历史样本保留原始显示标签；现行脚本按实际场景命名，未改采样定义或验收口径。

## Linux 托管复跑：十万条重连与生产 Web

[运行与原始 ZIP](https://github.com/tdwhere123/Exodus/actions/runs/48242360122)；[Web 原始样本](t00-hosted-linux-web.json) · [重连原始样本](t00-hosted-linux-reconnect.json)。同一标准 Ubuntu runner、四逻辑核、Node 26.13.1、Chromium 156.0.8078.4；源代码固定 `466fb59a78e46b0ad5b18cb8a85239e8d7dfadc7`（相对上一批只加入临时工作流）。两轮四种场景串行，收到了 8/8 报告。旧云机样本不同宿主，不与这些数字池化。

| 场景             | 两轮观测                                                                                                                                                               | 不能由此得出的结论                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| B2 生产首屏      | 同一个已校验 dist、冷浏览器上下文，每轮 1 次预热、5 次实际键入。导航至可输入 p95 **1,201 / 1,154 ms**；首屏已收编码响应 **2,549,975 B**；完整 dist **247,787,408 B**。 | 排除 API 流量和输入后字节；不是桌面包启动或原生 UI。                                                                                        |
| B3 会话与 Space  | 24 个切换动作的混合同步 p95 **113.4 / 109.0 ms**；各有 **24 个**长任务。每轮真正跨 Space 只有两个动作（首次进入和返回），各保留独立数值。                              | 不把同 Space 和跨 Space 混合 p95 当跨 Space 分布，也不宣称长任务消失。                                                                      |
| B4 100k 重连     | 两份 100,000 条合成历史和 16 项增量；每轮 6 次预热、30 次采样。服务端快照 p95 **9.82 / 10.39 ms**，增量 **3.09 / 3.23 ms**，两轮响应字节数与摘要逐项同值。             | 包括实际订阅处理、响应序列化和独立的客户端 reducer，但不含 socket 传输、网络往返或 DOM；100k 是库内历史量，不表示把 100k 条一次传给客户端。 |
| B5 Markdown 流式 | 平均 **58.06 / 58.06 fps**，帧间隔 p95 同为 **16.70 ms**；完成块重解析 **0 / 0**，但已闭合块仍重复做 HAST 组件分类 **769 / 769**（不是 DOM 重建次数）。                | 不是 60fps 或“完成块不重复遍历”通过，仍为优化基线。                                                                                         |

托管任务按约定取样后移除；正常 CI 和门槛不变。波动大的指标不单独挡 T00：同环境和负载保留两轮原始数据，同一种统计值的最低/最高分别对比。桌面包首窗、两个独立 PTY 退出后整机内存等缺失实测仍未完成，**不放行 T00**。

### One-off hosted Linux desktop attempt

[Single hosted run](https://github.com/tdwhere123/Exodus/actions/runs/48247305839)
built one unpacked Linux x64 distribution through the repository packager.
The [verified receipt](./t00-hosted-linux-desktop-attempt.json) records its
executable hash and the sanitized probe statuses. Both launch and idle
exited with code 1 at collection startup; the artifact has no measured
sample or detailed failure stage. This is a successful package build,
**not** B1/B8 verification or a product-startup diagnosis. No min/max
exists for these two probes. Prior source, Web and reconnect results
are unaffected. The temporary workflow was removed without rerunning it.

### Follow-up: packaged Electron launch still unverified

[Second hosted collection](https://github.com/tdwhere123/Exodus/actions/runs/48251285129)
built the unchanged product baseline from `08df873d`. The executable SHA-256
matches the first package. ELF/library preflight and authenticated Xvfb access
passed; the last retained stage for both probes was `electron-launch`,
before a first window or memory sample. Read the
[verified receipt](./t00-hosted-linux-desktop-collection.json) for exact
product/collector revisions and the two bounded failure labels. This does
not establish why Electron exited and yields no B1 or B8 sample or range.
The temporary workflow was removed. No third job ran and no sandbox
requirement was relaxed.

### Follow-up: official deb installation route

[Installed-package run](https://github.com/tdwhere123/Exodus/actions/runs/48252536974)
built the same pinned product baseline as a deb and installed Exodus 0.1.0
on disposable Ubuntu. The [verified receipt](./t00-hosted-linux-installed-attempt.json)
contains only `installed-path`: the stricter ownership/path preflight
did not pass. The evidence does not distinguish its individual tests;
AppArmor profile validation and runtime sampling were not reached.
There is no package/runtime measurement manifest and no B1/B8 data.
The one-off workflow was removed; normal CI is unchanged.

### Follow-up: official deb launch measured; idle probe not verified

[Hosted run 48254163244](https://github.com/tdwhere123/Exodus/actions/runs/48254163244)
confirmed that the normal runner user could write to `/opt`, removed only
group/other write access on that directory, and passed the installed-path
and package AppArmor preflight. It built and installed the pinned deb
without publishing it. The [verified receipt](./t00-hosted-linux-trusted-desktop.json)
includes the manifest and both B1 first-actionable-window samples:
**4504.72 ms** and **4237.20 ms** (range **4237.20–4504.72 ms**).
Both runs used fresh profiles/processes; OS file caches were not cleared.
The idle probe stopped at renderer verification without emitting B8
samples, so it did not establish the full workload's runtime sandbox
evidence. Do not interpret the B1 startup sample as that evidence or infer
that the renderer was unsandboxed from the failed check alone. The
desktop baseline is partial and does not release the product push hold.
