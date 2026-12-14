# 验收场景

可执行的中文 Gherkin 是产品行为的唯一验收契约。新增场景默认进入 `npm run test:bdd`，缺少步骤绑定会令检查失败。`@BT_*` 身份必须唯一；场景大纲的每个例子均单独执行。

当前尚不能自动验收的范围在 `acceptance-gaps.json` 中逐项登记原因及场景编号，并在对应场景或功能上添加同名标签。排除项也必须进入覆盖报告；不得为了让检查通过而删除场景或随意扩充排除标签。BT_D01–D13 逐例运行锁定版本的 Pi Durable 和持久 SQLite，BT_D07 使用 Chromium，BT_F06 通过受控提供方和真实用量记录验收。当前清单为空。

当前归档删除入口由 `72_force_archived_deletion.feature` 及更新后的 BT_Y92–Y99、Y101、Y119 验收：直接强制删除，无二次确认或执行核对。`55_archived_room_deletion.feature` 保留旧版已持久安全删除协议的恢复与资源隔离检查；BT_X01 验收当前直接删除入口。`73_model_service_error.feature` 验收模型 HTTP 错误消息与“跳过/停止任务”决定。`75_model_output_timeout.feature` 验收未指定输出额度 384000，以及非流式请求不被 Node 默认 300 秒响应头时限打断（BT_Y176–Y179）。

报告区分直接执行的 Gherkin、仅关联的回归断言和明确待验收项。`@BT_*` 关联用于追溯，场景是否通过以 Gherkin 的执行结果为准。更新功能遵循[功能变更工作流](../docs/development-workflow.md)。

BT_U01、BT_U02、BT_U03、BT_U09 使用 `@real_browser`，由默认 BDD 逐条驱动真实 Chromium；运行前须按[浏览器验收技能](../.agents/skills/verify-squad/SKILL.md)准备 Playwright、浏览器及中文字体。默认入口先构建并核对源码与产物，截图、trace、HTTP/SQLite 观察和清理记录保留在 `reports/verify-squad/`。这些编号已从待验收登记移除；下方 2026-10-30 数字保留为历史记录。

单测只补充场景无法清楚表达的验证形态。集成、浏览器、样式和形式化检查按各自边界提供证据。单测准入和评审记录见[测试设计](../docs/testing/test-design.md)。存量测试的逐项承接、直接执行及故障检出证据见 [KEJ-100 测试审计](../docs/testing/kej-100/README.md)。既有验收缺口继续如实登记。

`76_hierarchical_summary.feature` 的 BT_Q50–BT_Q54 验收多篇文章逐层收成一条顶层摘要。`@BT_Q07` 仍是八份文档的一次归并。

`52_map_recovery.feature` 的 BT_Q36–Q49 已改为直接交付契约，旧补救申报、逐片验收与恢复证明要求按用户明确指令移除。BT_Y57、Y59、Y60、Y112、E100 同步改为信任子 Agent 返回值；工具来源本身的真实性和执行授权仍在原边界验收。原停止、旧目标与旧尝试隔离分支继续保留，未加入待验收或跳过名单。

## 场景粒度

- 用业务语言说明用户获得的能力，写清用户或外部系统可观察的前置条件、事件和结果。保留权限、失败、停止、额度、隔离和恢复等约束，以及业务额度、协议值等决定行为的数值。避免照录界面操作步骤。
- 通过场景直接验收操作可用性、内容可访问性、键盘与焦点、响应式遮挡、拖拽和尺寸边界、取消，以及数据或偏好的持久化与恢复等结果。具体视窗尺寸、拖拽距离和断点样本放在步骤夹具或低层测试中。
- 颜色、字号、字体、间距、圆角、阴影、装饰图标、仅用于视觉的几何值、等高或排列顺序，以及 CSS 选择器、类名、DOM 层级等细节由设计规范和专门的样式或视觉回归承接。[界面样式规范](../docs/ui-style.md)
- 无障碍要求按可操作、可感知、可理解的结果表达。需要量化的对比度、缩放或触控尺寸应注明标准依据，放在专门检查中。当前 CSS 数值不得作为行为要求。
- 清理场景须保留有价值的行为和异常分支，沿用 `@BT_*` 编号并同步步骤绑定。保留失败、权限与恢复要求，直接执行须有实际绑定和断言。纯样式场景可以退出，下方登记原编号、原因和承接检查，编号不得复用。禁止用空步骤或隐藏名单冒充执行。

编写依据见 [Cucumber 行为表达建议](https://cucumber.io/docs/bdd/better-gherkin/)与 [Gherkin 结果和步骤说明](https://cucumber.io/docs/gherkin/reference/)。

## 退出 Gherkin 的纯样式场景

以下编号于 2026-10-30 退出，不再复用，也不进入待验收排除名单。产品要求和检查继续保留在[界面样式规范](../docs/ui-style.md)，不以隐藏场景或空绑定维持通过数量。

| 原编号 | 原要求与退出原因 | 承接检查 |
| --- | --- | --- |
| BT_U15 | 消息正文基础字号和颜色，仅为静态样式；换行与语义已由 BT_U10 覆盖 | `tests/ui-style.test.ts`；浏览器 `verify-squad --feature layout` |
| BT_P10 | 全页文字最小字号，仅为样式审计；不冒充完整无障碍验收 | `tests/ui-style.test.ts` 调用 `tests/typography-audit.ts` |
| BT_P20 | 聊天和详情标题栏等高，仅为静态几何规则 | `tests/ui-style.test.ts` 多布局检查 |

BT_U14、BT_U18 去除资源比例、文字的视觉呈现、装饰图标及按钮位置条款，保留品牌识别与可访问的过程入口。BT_P01–BT_P09、BT_P11–BT_P19、BT_P21 改用行为和布局条件描述；原来的边界样本、偏好恢复、取消和键盘断言继续由步骤夹具及布局回归测试执行。场景身份不变。

## 本次清理验证（2026-10-30）

- `npm run check` 通过：三组 TypeScript 检查、494 项 Vitest 回归、530 个直接执行的 Gherkin 用例及 10308 个步骤通过。覆盖报告为 299 个定义、556 个展开用例；原有 18 个定义、26 个待验收用例保持登记，未新增排除项。
- `node node_modules/vitest/vitest.mjs run tests/panel-layout.test.ts --maxWorkers=1`：既有纯布局转换 4 项通过，覆盖边界、反向拖拽、偏好和非触发路径。对应源码 `web/src/panel-layout.ts` SHA-256 为 `02af47b5386c914e0f0f966998e14c3fb5e1ca115854355721f18be17708bba9`。
- `node node_modules/vitest/vitest.mjs run tests/ui-style.test.ts --maxWorkers=1`：7 项专门样式检查通过；该文件也进入完整回归。
- 扫描全部 22 个 `.feature`，已移除本次识别的具体视觉条款及纯样式步骤绑定。产品代码和业务状态未在此次清理中修改，新增 XState 验证不适用；交互图在 `docs/state-diagrams.md` 的「页面侧栏与字号」「网页交互」同步说明验收归属。
- 此次没有重新运行真实浏览器；样式规范中的浏览器证据明确保留原执行时间，模拟 DOM 检查不冒充浏览器验收。

本轮单向交接契约：BT_H201–H215 覆盖最新有效结论、直接补救、缺口正常交付和必要安全边界。BT_F07–F31、F50–F51、F60–F83、S05/S13、Y151/Y161 中原来要求退回、内容预审或引用复审的语义按用户新要求更新，编号保留，不加入排除名单。模型与真实接线证据、旧夹具处置及历史形式化证明的限制见 [移除重复审核](../docs/implementation/remove-map-recovery.md)。

BT_J02 的“工程验证修订”展开例随自动作者修订机制退休；其余评审/协助重试/宿主续办预留保护保留。当前检查工作内的验证请求由 CheckBudget 及 BT_F50–F51、BT_H209/H212 承接，不再为已删除的上游修订预留费用。详见 [形式化维护](../docs/implementation/forward-delivery-formal.md)。
