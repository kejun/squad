# 负责人按需探索：最小实现与本地验证

日期：2026-12-04（Asia/Shanghai）。基线：`10be58c35cf95dc1988990bdc95c6e10ee4bea90`。

## 实现

生产代码仅在 `src/model-adapter.ts` 的普通 owner 系统提示数组增加一个条件段落。遇到影响推进的未确认假设、证据冲突或确定失败的方法时，负责人应比较至多三个不同解释，指出支持证据、反证条件及成本最低的获准区分检查。明确任务可直接完成；有价值的独立调查复用已有阶段分片；新证据只修订受影响成果。

未增加状态、事件、角色、协议字段、依赖或自动重试循环。默认 `deliveryReport: summary` 保持；工具收尾、停止、预算、期限及未知效果仍由原宿主边界约束。工具字段定向修正继续使用其专用最小提示，不重新探索任务。

需求见 `docs/requirements/owner-exploration.md`。场景为 `features/92_owner_exploration.feature` 的 BT_S15–S18；状态对应在 `docs/state-diagrams.md` 的“负责人执行中的阶段分工”，沿用真实 `taskMachine` 的 `running`、`STAGE_RESULT`、成果替换、分片交接和 `DELIVER`。

## 实现前模型门槛

以下命令在生产提示修改前已经通过；均执行仓库真实状态模型，不能解释为真实语言模型效果：

```sh
node --import tsx tests/runtime-stage-model-fixture.ts
node --import tsx tests/shared-agent-behavior-model-fixture.ts
node --import tsx tests/tool-loop-model-fixture.ts
```

- 阶段模型覆盖 BT_Q72–Q79，逐事件保存及恢复 XState 快照，共两轮，检查队列、归并、定向修复、版本、预算、未知效果、恢复和迟到结果。
- 共享行为模型检查 13 组协议和生命周期边界，包括未知写入不重放、取消不等于物理停止、恢复不续期、普通消息不授予审批。
- 工具循环模型检查重复、探索、已核实进展、恢复、一次最终请求及有界协调。

## 红绿过程与日志审阅

1. 先运行 BT_S15：8 例中 6 例因实际 owner HTTP 请求没有探索指令而失败，错误均为 `OwnerExplorationRoleScope: 0 !== 1`；不存在导入或环境失败。其余两例没有 owner 请求。该红测保存在 `reports/owner-exploration-20261204/s15-red.*`。
2. BT_S16–18 在修改生产提示前全部通过。这确认一次交付、阶段隔离和定向替换已经由现有宿主支持，无须新增调度逻辑。
3. 加入 owner 条件段后，新增 11 个场景全部通过。实际捕获 29 次 HTTP 模型请求，其中 18 次普通 owner 请求各含一次探索指令；其余 11 次非 owner 请求没有该指令。原输出 schema 枚举、共同规范及成员指令保持。
4. 独立审查指出隔离断言只覆盖 context，可能漏掉其他消息中的泄漏。补充完整 `request.messages` 的断言，并将排查和费用场景的输入改成相符任务；再次运行 11 例全部通过。没有因测试失败扩大生产补丁。

| 场景 | 实际观察 |
| --- | --- |
| BT_S15：角色、最终输出格式修正、阶段接续 | owner 各一份新指令；interpretation、assistance、facilitator、discussionSummary、check 均无新指令；协议枚举不变。 |
| BT_S16：简单表格 | 1 次 owner 请求，直接交付；0 分片、0 协助、0 最终检查，使用执行摘要。 |
| BT_S17：两名成员处理三片 | 甲先返回后，同一成员领取丙片。丙的完整消息不含甲独有结论；owner 接续收到三片原文及 resultId，只有一次归并交接。 |
| BT_S18：反证后替换并重启 | 原解释替换后、依赖修订前，旧解释及依赖已失效；独立成果仍可用。SQLite 重开保留阶段与待执行 workId；最终 5 个阶段成果、6 次 owner 请求、0 协助/检查，独立 artifactId 和正文不变。 |

这些提供者返回由测试脚本控制。它们证明真实 HTTP、生产适配器、WorkRunner、TeamEngine、XState 和 SQLite 的接线与边界，**不证明真实模型会自主选择这些行动，也不证明成功率或成本改善**。

## 本地回归

| 检查 | 结果 | 原始记录 |
| --- | --- | --- |
| 新 feature 92 | 11 / 11 场景通过 | `focused-review-final.log/json/ndjson` |
| features 63、91（非浏览器） | 61 / 61 场景通过 | `regression.log/json/ndjson` |
| feature 79 摘要交付（非浏览器） | 12 / 12 场景通过 | `delivery-summary-bdd.log/json` |
| feature 81 工具循环（非浏览器） | 17 / 17 场景通过 | `tool-loop-bdd.log/json` |
| 全量 Vitest | 52 文件、590 / 590 测试通过 | `vitest-all.log/json` |
| src、web、tests TypeScript | 均 exit 0 | `tsc-src.log`、`tsc-web.log`、`tsc-tests.log` |
| BDD TypeScript | exit 0 | `typecheck-review-final.log` |
| whitespace | `git diff --check` 通过 | 命令退出码 0 |

上表记录均在 `reports/owner-exploration-20261204/`。Cucumber step 总数包含项目全局 hooks，不作为独立断言数量。

按报告中的实际 feature URI 复核选择范围时发现：初轮回归命令误写了 feature 79 文件名，Cucumber 未执行该文件。因此初轮 61 例只记为 63 与 91；随后用正确的 `79_advisory_delivery_check.feature` 单独补跑 12 例并通过，保留原记录。

可复现相关场景：

```sh
TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx \
  node_modules/@cucumber/cucumber/bin/cucumber.js \
  features/63_shared_agent_behavior.feature features/79_advisory_delivery_check.feature \
  features/81_tool_loop_detection.feature features/91_runtime_stages.feature \
  features/92_owner_exploration.feature --import 'tests/bdd/*.ts' \
  --tags 'not @real_browser' --format summary
node node_modules/vitest/vitest.mjs run --dir tests --maxWorkers=1
```

另用真实 WorkRunner、生产兼容适配器及 SQLite 运行收尾分片对照。相同合法 `stage split` 在普通执行时创建两片；重复只读操作进入收尾后，2 次工具操作加 1 次收尾请求得到 `blocked`，新增分片为 0。反控强制自定义 WorkAdapter 将拒绝结果换为 `stage` 时，Runner 仍会接受并创建两片。这是原有自定义适配器兜底缺口，当前生产兼容适配器已拦截；本次未扩大范围修改 Runner。日志：`finalization-stage-probe-candidate.json`。

## 形式化对应

现有九份覆盖清单都包含模型适配器。先用旧指纹运行九入口，全部在 TLC 前以源码漂移 `blocked` 退出；随后逐文件核对旧清单与基线，再审查唯一生产增量。仅更新候选适配器指纹及统一审查引用，保留原 `syncCommit`、性质、有限域、负对照和历史验证记录。完整正式复验由 PR 的现有 CI 矩阵记录，包括独立读回；本地的漂移检查和指纹更新不计为形式化通过。审查记录见 `owner-exploration-formal-review.json`。

## 真实模型回归仍未完成

本轮未获得真实模型输出，不能宣称已经达到模型行为的全部预期：

- 当前项目没有 `MODEL_BASE_URL` 和 `MODEL_NAME`。旧 live evaluator 只用于配置预检，记录 `blocked`、0 个提供者请求；其固定旧基线为 `1893d0be`，不能拿来充当本次 `10be58c` 对照。
- 按用户指定尝试当前 Codex 云环境：CLI 显示已通过 ChatGPT 登录，但实际 `codex exec --ephemeral --sandbox read-only` 启动因只读文件系统失败。将受支持的 `sqlite_home`、`log_dir` 指向本次可写目录后仍失败；独立 app-server 初始化也失败。没有改动认证、扩大权限或将预检失败写为行为通过。
- 真实对照需固定 `10be58c` 与当前单段提示、同一模型/参数/输入/工具/预算，记录全部失败、实际行动、成本和耗时。重点测简单任务额外调用、歧义时的最低成本区分检查、反证后定向修订、事实与旧推断区分，以及未知效果/收尾/额度边界。
- 少量场景全部通过仍只能支持该组场景，不能证明任意任务均成功或复现论文的成功率。
