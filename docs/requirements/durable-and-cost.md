# 持久执行和费用的逐项验收核查

在 `feat/workspace-interactions` 的基线 `5e12493` 上，Pi Durable 和费用展示共登记了 14 个待验收场景定义，展开为 22 个用例。下表保留实施前的核查结论。原场景和示例全部保留，现已直接执行通过。结果见[验收记录](#验收记录)。

| 编号 | 契约及例数 | 触发条件与可观察结果 | 核查结论 |
| --- | --- | --- | --- |
| PD-01 | BT_D01 ×1 | 当已接收的 M1 以原身份重投时，应返回原任务状态，主任务和群消息各一份。 | 保留原引擎按群判重和内容冲突拒绝，复核重开后的逻辑身份。 |
| PD-02 | BT_D02 ×1 | 当 H1 和等待关系落盘但尚未投递就重启时，应恢复原请求派发、唯一公开求助及 A 对该请求的等待关系。 | 复用待派发意图，检查真正的接收记录。 |
| PD-03 | BT_D03 ×1 | 当 B 已接纳 H1 而派发方未保存回执就重启时，补发应关联同一逻辑执行。 | 仅领取不等于已接纳，检查 Pi 两次接纳返回的任务身份和执行数。 |
| PD-04 | BT_D04 ×1 | 当 R1 已保存而尚未回传就重启时，应只向原任务 A 回传一次，并产生一次恢复推进。 | 保持结果入库与父任务消费两个边界。 |
| PD-05 | BT_D05 ×1 | 当已消费的 R1 用新投递编号再到达时，应返回已处理，后继动作、公开答复与黑板变更不可重复。 | 检查结果身份去重，不能只复用相同事件 ID。 |
| PD-06 | BT_D06 ×2 | 当推进在提交前或提交后确认前中断时，重开应分别看到未消费且仍等待、已消费且有后继。重投后有效推进总数都应为一。 | 在实际事务两侧终止子进程，恢复调度前读落盘状态。 |
| PD-07 | BT_D07 ×1 | 当网页关闭后重入同一群时，后端应继续执行，页面恢复权威状态与消息，不重发委托。 | 真实 Chromium 关闭与重入，检查 HTTP 提交和后端调用。 |
| PD-08 | BT_D08 ×4 | 当活动任务重启时，安全请求应恢复原执行，协助恢复关系与期限，用户待答不发模型，已存检查恢复原期限。 | 复核唤醒与持久时间，不能由重复轮询掩盖缺失的下一步。 |
| PD-09 | BT_D09 ×3 | 当外部操作缺回执时，应按匹配的幂等回执补记，或按实际查询结果关联，无法确认时明确等待人工。不得重做写操作。 | 区分只读查询与重新派发，检查外部写次数、跨群隔离和未知状态。 |
| PD-10 | BT_D10 ×1 | 如果无法可靠提交，则应停止并报告故障，持久存储恢复后才重查未完成意图。 | 同时验证业务存储和 Pi 接纳失败均无新增外部执行。 |
| PD-11 | BT_D11 ×1 | 当停止意图已落盘后重启时，旧操作不得重发，在途工作应继续结算。 | 检查真实在途请求与取消意图，持久执行不得绕过原停止边界。 |
| PD-12 | BT_D12 ×1 | 当安全模型请求中断并重试时，应保持同一逻辑执行，准确反映多次物理调用。 | 检查真实传输次数、尝试号和预算，不能将去重扩大到提供方。 |
| PD-13 | BT_D13 ×3 | 当安全读取遇瞬态故障时，应在额度内补试一次。权限拒绝应明确失败。写操作回执未知时应先核对。 | 保留原引擎的故障分类和补试额度，Pi 不独立重试业务动作。 |
| PC-01 | BT_F06 ×1 | 当提供方未报可靠费用且用户查看用量并停止任务时，应显示未知，不宣称已发请求退款。 | 复用观测通道，分开额度与金额。验证未报、明确零值、部分待定、停止及重启。 |

复核 PD-08、PD-10 时，用同一意图连续五次中断真实子进程，确认 Pi 仅在达到重启上限的那一次报告暂停，随后重开仍保留不可执行的任务。宿主每次启动均应核查持久状态，无法调度时应报告并停止派发，防止空等。PC-01 只展示已记录的请求，单笔零值也不能推断为全任务免费。

PD-10 和 BT_K06 的关停边界也适用于已有请求尚未返回时发生的业务存储故障。此时无法保存 STOP，宿主仍应释放在途等待并关闭，向调用方保留故障，重开后依据原持久记录恢复。

## 方案比较

用户已确认兼容方案。锁定与现有 agents 0.30.0 对等依赖一致的 @earendil-works/pi-durable 1.4.0。让 Pi 负责持久接纳与唤醒，业务状态、预算、权限、停止和结果消费保留在现有 SQLite 与 XState 事务中。新后端可显式启用，原启动方式不变。替代方案为默认启用，需额外核查已有应用的升级、数据库文件及关闭行为。两种方案均要求真实后端逐例执行。官方包的 Node 22 最低版本是 22.19.0，现有 CI 使用 24.22.1。

费用只采信服务端明确给出且有文档依据的金额及单位。正文、请求数、令牌数均不作为金额依据，缺测不能解释为免费。按物理请求保留记录，停止不抹除已报告数据。

## 调研证据

- [官方 Pi Durable 1.4.0](https://www.npmjs.com/package/@earendil-works/pi-durable/v/1.4.0) 支持 Harness、defineTask、事务文档、SQLite 和持久化睡眠。隔离样例验证了正常重开和执行阶段 SIGKILL 后恢复，均取回原任务。样例未接入 Squad。
- [OpenRouter 提供方用量说明](https://openrouter.ai/docs/guides/guides/usage-accounting) 区分用户扣费和上游推理成本，不能混加。
- 基线运行 tests/durability.test.ts 共 18 项回归通过。verifyServiceCompositionModel 与 task-resilience-model-fixture 的已有断言通过。以上仅为基线，与新增 Pi 验收分开。

## 模型与复验

在 `5e12493` 的真实 XState 上先运行以下检查。接入 Pi 未改动业务机的转移。服务组合验证确认恢复后未决写入仍需核对，停止后旧主笔不能领取或再扣预算。任务恢复验证逐事件重开快照，覆盖停止与恢复顺序、迟到回执、已存结果再激活及期限顺序等 11 组检查。

```sh
node --import tsx --input-type=module -e "import {verifyServiceCompositionModel} from './tests/service-composition-model-gate.ts'; console.log(verifyServiceCompositionModel())"
node --import tsx tests/task-resilience-model-fixture.ts
```

按 [README 的本地验证环境](../../README.md)安装依赖和 Chromium。以下命令直接运行原有 14 个场景定义，保留所有示例行。

```sh
npm run build
TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx node_modules/@cucumber/cucumber/bin/cucumber.js \
  features/06_durability.feature features/07_budget_and_delivery.feature \
  --import 'tests/bdd/*.ts' --tags '@durability or @BT_F06' --format progress
```

BT_D07 在真实 Chromium 中关闭最后一页并重新进入。BT_D10 在持久接纳失败之外，还覆盖一个群请求在途、另一群提交失败时的关停。BT_K07 在默认后端与 Pi 后端分别核查单群故障隔离和恢复。BT_F06 通过受控模型返回缺报、零值、正数与在途请求，重开后核对 SQLite 投影、任务详情与导出内容。

详见[状态图](../state-diagrams.md#持久派发恢复和费用)和 [Pi 接纳与恢复的形式化验证](../testing/pi-durable-formal.md)。TLC 检查单宿主、单意图、至多一次中断的 456 个可达状态。六项模型负对照和两种业务存储上的实现回放均检出了预期错误。重复中断、跨群和真实进程退出另由集成测试检查。没有对外部系统只执行一次或实际结算金额作出保证。

## 验收记录

在 Linux、Node 24.22.1 环境完成锁文件干净安装、构建、三套 TypeScript 检查和领域依赖检查。原登记的 22 个用例共 2,867 步通过。完整运行覆盖 92 个功能文件和 1,178 个场景定义，2,775 个用例共 349,759 步全部通过，覆盖报告的待验收定义和用例均为 0。Vitest 的 60 个文件共 597 项回归全部通过。

本机分开执行检查。单进程 Vitest 与形式化回放并行时触及总时限，改用两个工作进程并直接输出日志。完整 Cucumber 使用三个工作进程，在高负载的形式化作业结束后重跑。保留原样本和超时限制，覆盖报告只读取最后一次完整运行的结果。复验时先运行本页的构建命令，配置好 Chromium、原生沙箱和 OCR 依赖。

```sh
mkdir -p test-results
SQUAD_PROPERTY_PROFILE=smoke node node_modules/vitest/vitest.mjs run --dir tests \
  --maxWorkers=2 --reporter=default --disableConsoleIntercept \
  --reporter=json --outputFile=test-results/vitest.json
TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx node_modules/@cucumber/cucumber/bin/cucumber.js \
  features --import 'tests/bdd/*.ts' --parallel 3 --format progress \
  --format json:test-results/cucumber.json --format message:test-results/cucumber.ndjson
node --import tsx scripts/spec-coverage.ts
node tests/service-composition-negative.mjs
node .agents/skills/verify-squad/scripts/verify.mjs --feature all
```

服务组合的 5 项故障注入均检出预期问题，恢复原实现后的 10 项检查通过。九组既有形式化验证均完成独立读回，覆盖文件摘要全部一致。另用真实宿主和本地受控模型核对进程中断。重开后原任务完成，重复提交没有增加任务或用户消息，主笔对同一意图发出了两次物理请求。

五组 Chromium 代表流程均通过。全量运行还暴露出两处验收时序问题。BT_U09 在页面替换节点后重新定位文字，继续检查实际渲染字体。BT_Y145 核对临时输入文件的设备号和 inode，以免其他文件复用同一描述符编号造成误报。对照实验中保留原文件句柄时断言失败，关闭后复用编号仍通过。
