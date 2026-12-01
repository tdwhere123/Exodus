# FE-05 公共组件与领域组件打磨

目的：提升当前核心页面的组件质量与一致性，先在真实状态下验收组件，再进入整页。依赖 FE-01；Secret/Link/PR 相关组件依赖对应 FE-02/03；确需改变方向时先完成 FE-04 的具体决定。

遵循 [DESIGN](../../ui-ux/DESIGN.md)、[space-architecture](../../ui-ux/space-architecture.md) 与当前前端 skill。写范围沿用 `apps/web/src/ui`、`domains`、`gallery` 和对应 CSS/tests；不再引入 Storybook、第二套 tokens 或通用设计系统。

## 按组件族提出小 Issue

- 先处理会影响多个当前页面的实际问题：表单/按钮/状态反馈、菜单/Popover/Dialog、导航/状态标记、资源卡和请求卡。每项明确出现位置与用户影响，不为了抽象统一重写稳定 primitive。
- Composer、Timeline、Room recipient、待处理等领域组件保持自己的业务职责；只共享真实通用部分，不能把不同权限/终态语义压成一个万能组件。
- 在现有 Gallery 给生产组件补必要状态：正常、加载、空、失败/重试、部分数据、长中文/英文/路径、极少/极多条目和交互中断。保留可复现 fixture，避免只留无数据入口的截图。

## 现有基础与重点验收

`ui/overlays/{menu,popover,dialog}.tsx` 已使用 Base UI Portal；`space/KeepAliveViewHost.tsx` 已有 parking/inert/身份保留；`gallery/GalleryPage.tsx:65–84,249–269` 已支持主题、宽度、语言、状态与 reducedMotion。这些是扩充入口，不需要重建。

按实际变化验证可访问名称、键盘顺序、焦点回收、Escape、portal 堆叠/裁剪、保活切换、IME、禁用/加载/失败、长文本与窄宽容器。Motion 使用现有 token，频繁操作及时响应，中断/反向不丢状态；reduced-motion 覆盖命令式和 CSS/JS 动效，不能只看 Gallery 的 MotionConfig。

同一公共 primitive、tokens、manifest 或全局样式由一个当前 Issue 写入；下游页面等该变更落地后再调整。尺寸、密度、状态与图标都取现行规范，不复活旧 F2 光球或上游营销页风格。

## 完成条件

每个 Issue 有真实复现、具体改善、Gallery 与实际使用点的对照；受影响组件状态、键盘/焦点与必要 browser checks 通过。能用现有测试证明的复用，不为低风险样式更改建立镜像实现测试。新动效/大面积 blur 或布局计算有性能疑点时，回到 FE-01 的测量方法给证据。

这一轮选定组件改善完成后更新必要规范，PR 留检查结果与未验证项，经 review 和本地验收删卡。未选组件留未来 Issue，不以“全组件统一”无限扩张。
