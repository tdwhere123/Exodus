# E00 — 固定版 DSH 纵向验证与最小共享契约

**状态：实施中（2026-11-16 启动；0.1/0.2 尚未验收）。**

当前 owner：Grok 4.6 xHigh，独立 `.worktrees/native-baseline` / `feat/native-baseline` 实施固定版隔离脚手架与真实纵向链路；Astra 在根检出集成验收；Alaya 源码候选已检查，本轮不再检查同级仓库。DSH 远端 HEAD 已解析为 `39163dd30f703a79079e2d2446545cff3c453738`，Alaya 本地干净 HEAD 为 `469e1908d1a9c6e8df101765d457c1a0dcc3a549`；Alaya daemon `0.3.11` / protocol `41.1.0`（private 源码工作区、AGPL）仅为已检查候选，不是兼容性或运行验收；晚期 E04 再固定运行组合，不作 E00 成功门槛。当前仅授权 E00/E01；E00 验收后推进 E01，E01 验收后停止，E02 及以后全部暂停。E00 原生 Client/Slot 证明仍属于本卡。

- 0.1：进行中；先守卫，再任何原生运行探针。
- 0.2：待 0.1 隔离成立后执行；只替换 Provider，不替换 Session/Gateway/Client。
- 0.3：待真实链路证据稳定最小合同，不预铺业务 DTO。
- 0.4：待验收后交接 E01；保留前端接口但不启动 E05。
本卡只交付让 E01/E05 可并行编码的基础，不一次性实现全部业务状态、RPC 或 Mock 场景。锁定 DSH 可复现版本（本卡不构建、安装或运行 Alaya），先证明真实 Cordis 插件 → Session → Gateway → Client 链路可用；再用该证据建立最小共享叶包与数据端口。全局范围与授权见 [总计划](README.md)。

## 按需阅读与接口定位

- [核心架构 §2 三层职责](../specs/core-architecture.md#2-三层职责与适配边界)、[§3.1 分域状态](../specs/core-architecture.md#31-分域状态合同)、[§10 插件与版本](../specs/core-architecture.md#10-插件版本与仍需核实的边界)。
- [总纲 §4 并行开发](../specs/overview.md#4-前后端分离复用-dsh-与并行开发)；[Alaya §4 映射](../specs/alaya-memory-and-source-contract.md#4-alaya-已有机制与具体接线)用于理解版本/协议责任，不要求本卡继续检查 Alaya 或完成记忆接线。
- 接口范围：DSH Cordis 插件挂载/卸载、Session Controller 接纳与事件、Gateway 订阅、Client Slot；Exodus 最小 `ExodusDataPort`、`DataSource` 与事件信封。具体上游符号/路径由切片 0.1 在固定提交中定位并记录，当前 `NOT_VERIFIED`，不把历史文件名冒充现成接口。
- 大文件先 `rg -n '^#{1,4} ' <path>` 定位以上标题，再按 offset/limit 读取相邻章节；不要求完整读取大于 30 KB 的规范。

## 1. 边界与交接

- 只改造 DSH 原生 Web/Host 组合，不恢复旧 Pi/Electron 布局，不另起 Harness、队列、凭据仓或 Prompt Builder。原生消息/工具/Provider 类型优先复用。
- `.do-it/specs/`、`.do-it/ui-ux/`、`.do-it/plans/`（含 done）持续纳入 Git，独立 worktree 随提交共享。仅本地临时记录与生成物（如 `.do-it/worklog/`、`.do-it/tmp/`、`.do-it/generated/`）忽略；既有已跟踪历史不删除，不能用“新增 ignore”冒充已取消跟踪。产品构建和运行时测试不依赖 `.do-it/`。
- `docs/handbook/` 在实现时记录已验证代码接口、运行方式和不变量定位，不复制产品规范。此卡不建立空洞的多层框架或完整业务转换表。
- E01/E02/E03/E04 分别拥有自己的状态机、业务 RPC 与相关测试/Mock 夹具，随消费者落地；E00 只固定分域原则、首个切片需要的身份/事件/错误形状与端口出处。
- `ExodusDataPort` 为唯一客户端端口名称，Mock/Live 实现相同合同；模拟响应显式 `dataSource: "mock_unwired"`。最初只需一个纵向样例和空/错误/未接线状态，Room/Worker/导入完整夹具不阻塞 E01/E05 开工。

## 2. 分步可执行切片

1. **切片 0.1 — 固定版、隔离测试与最小工作区：**
   - 选定 DSH 获取方式及精确 commit/包版本，核实 Node/pnpm engines，不为迁就宿主降低要求。保留已检查 Alaya 源码候选元数据；真实 protocol/daemon 组合延至全部前端阶段完成后的 E04 运行入口重定，不混用动态 main 与历史 `6d148de`。
   - 建立根工作区、build/typecheck/test/结构检查命令、必要包与 NOTICE 许可记录；维护现有 `.gitignore`，清除旧项目说明与无效路径，不忽略共享规范。
   - 在任何真实链路探针前建立 Provider-free/User-data-free 守卫：仅放行测试自建 loopback/socket，HOME、配置、Session 与 SQLite 指向临时目录。负向读取测试使用合成受保护目录或访问拦截探针，不实际读取真实 `~/.codex`、`~/.claude`、`.env` 内容。
2. **切片 0.2 — 真实最小纵向链路（先于业务契约扩展）：**
   - 在固定 DSH 中挂载最小 Cordis 插件，调用真实 Session Controller，使用本地确定性假 Provider，经过真实 Gateway/Remote 事件订阅在真实 Client/Slot 展示结果与来源引用。
   - 记录一次成功收发、一次受控拒绝、插件卸载/重载或客户端断线重连的真实结果；不以 Mock Session/Gateway/Client 的端口测试代替。禁止外部模型调用。
   - 将用到的固定版包/导出符号、请求/事件路径、命令与证据位置写入 handbook。接线不支持时定位缺口及扩展替代，不静默侵入 Agent Loop/Session 核心。此链路通过不宣称整 Turn 冻结、持久去重或 Alaya ACL 已验收。
3. **切片 0.3 — 从已验证链路稳定最小共享合同：**
   - 建立唯一 `packages/protocol`（或实际选定叶包），只依赖必要上游基础类型/Schema 库；编码首个 Bot/Main 切片所需品牌 ID、命令信封 `requestId/expectedVersion`、事件游标与重同步语义、`DataSource`、未知 Usage 表达。
   - 分域状态遵循架构 §3.1；用最小类型/Schema 负例阻止模型就绪、记忆结果、模拟出处混入执行状态。暂未消费的领域 DTO 不预先铺满。
   - 定义 `ExodusDataPort` 和最小可替换 Mock；E01/E05 共用一个样例完成契约测试。E03 与 E04 逻辑评估按架构 §6.1 固定候选→授权→实际交付证据目标；E01/E03 正常接纳/路径/成员/生命周期检查不依赖 Alaya，但不替代 E04 的通用最终授权/证据；E03 3.4 联合验收留至晚期 E04，最终授权未安装时增强候选/历史注入失败关闭，不等待全部 E00 业务夹具。
4. **切片 0.4 — 开工交接：**
   - 建立 handbook 最小入口，记录固定版本、真实纵向命令、源码接口定位和未核实项。
   - E01 接手业务 SQLite、整 Turn 冻结、原生投递对账及生命周期；E05 接手真实 Client 上的视觉/壳层。复用 0.2 的插件/Client 接线，不各重建一份骨架。其余状态/RPC/Mock 由责任卡逐项扩展并同步消费者。

## 3. 完成与验收判据

- DSH 固定版本与获取方式落盘（不要求 Alaya 安装/构建/运行）；干净环境下安装、build、typecheck、结构检查和针对性测试通过，命令写入交接记录。
- 0.2 穿过真实 Cordis → Session → Gateway → Client，成功、拒绝与重连/生命周期结果有可复跑证据；假 Provider 只替代外部模型，不替代被验收链路。
- 规范可在独立 worktree 中读取；`git check-ignore` 证明三类规范/计划不忽略，本地临时记录、`.worktrees/`、`.codegraph/`、构建/运行数据忽略；不以整个 `.do-it/` 从 status 消失为验收。
- 最小共享合同无业务层反向依赖；非法状态组合/ID 混用、未知 Usage 和 Mock 出处有类型及运行时验证。非本卡业务转换表列为各 owner 后续工作，不是假完成项。
- 隔离守卫经安全负向探针验证；E01/E05 可在独立 worktree 直接依赖最小端口启动，不等全业务 Mock 或 Alaya 全功能联调。
