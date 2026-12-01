# 工具结果后的决策

用户要求模型在工具执行后根据调用目的和实际结果判断。用法错误可修正时调整参数，遇到登录墙等路径限制时换用授权工具，反复没有进展时停止该路线。如果最终目标仍有缺口，则评估其他可行路径，并避免无意义的工具调用和模型请求。

| 编号 | 条件与可观察响应 | 关联场景 |
| --- | --- | --- |
| TD-01 | 当工具调用结算或被拒绝时，下一次业务模型请求应携带调用目的及相应回执。后续投影保留目的与可读取的结果引用。 | BT_L168、BT_L173 |
| TD-02 | 如果已结算的命令报缺少必需参数，则回执应提供用法诊断，模型可以依据确认的用法修正并通过原授权入口重试。 | BT_L169 |
| TD-03 | 如果同址返回仅含登录提示的网页，则回执应标识需要认证，必需来源继续显示未取得，模型可选择已有授权的读取器。 | BT_L170 |
| TD-04 | 当搜索结果确有变化时，系统应允许模型核实新来源。持续只搜索且缺少可信证据时沿用八次上界，达到边界后仅进行一次综合。 | BT_L171 |
| TD-05 | 当负责人明确返回部分完成或失败时，系统应保存阶段材料或失败原因。有可用额度时允许一次协调判断，使用已有重规划入口。当该机会已用或额度耗尽时，按实际结果结算。 | BT_L172 |
| TD-06 | 如果技能搜索返回确定的服务或响应错误，则系统应向原工作返回稳定错误码，在现有权限和额度内允许模型选其他工具。 | BT_L173 |

以上各项沿用任务版本、工作领取、权限和预算检查。模型在原有下一轮选择动作，无需单独发起分类请求。当前网关的模型 Schema 要求提供调用目的。缺字段的旧请求仍可执行，回执使用已知动作或原命令的授权原因提供简短说明。

## 验证入口

使用真实 XState 和持久化快照往返验证搜索继续、单次综合、自动协调以及额度耗尽。受控模型、网页和真实本地命令验证调用目的、诊断、来源覆盖、工具次数及阶段产物。

```sh
node --import tsx tests/tool-loop-model-fixture.ts
TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx node_modules/@cucumber/cucumber/bin/cucumber.js \
  features/87_tool_decisions.feature --import 'tests/bdd/*.ts' --format summary
```

## 历史回归核对

范围为当前分支经过的工具选择、回执、执行恢复和后续交付。以 Git 历史中的修复及其当前可执行契约为依据。现有断言能检出原反例时沿用现有入口。

| 历史问题 | 现有或补充的验证 |
| --- | --- |
| 网页、CLI 或局部参数失败导致立即放弃、重跑已成功动作或越权执行 | 继续使用 BT_M52–M59、BT_M66–M73、BT_L119–L123、BT_L169、BT_L173。BT_M69 补验修正版试图换用途时，执行参数和最终回执仍服务原目的。 |
| CLI 关闭时序丢失实际回执、分页重复扣额、游标错误、宿主重复采集和调度饥饿 | 复跑 [CLI 持久化回归](../../tests/local-tools-durability.test.ts)、[分页性质](../../tests/evidence-pagination.property.test.ts)、[证据收敛性质](../../tests/evidence-read-convergence.property.test.ts)及 [宿主调度性质](../../tests/host-scheduling.property.test.ts)。 |
| 宿主命令选错环境、错误批准后启动、技能版本在恢复后漂移 | 复跑 [宿主读取性质](../../tests/verified-host-read.property.test.ts)及 [技能网关性质](../../tests/skill-gateway.property.test.ts)。Gherkin 另核对注册用法、环境选择和授权执行。 |
| 旧拒绝页和登录页被误当正文，污染必需来源或被重新送入收尾 | BT_L160–L167 继续复验新回执、来源覆盖和网页分页。BT_L165 在旧拒绝页基础上补英文和中文登录页的持久化恢复、拒绝分页及收尾过滤。 |
| 同一调用靠改写字段或目的重复执行，新结果仍被强制收尾，或搜索计数在重启后被清零 | BT_L141 补不同调用目的与对象键顺序，BT_L147 保留无目的的兼容回执。BT_L171 新增四个重启位置的搜索轨迹，覆盖迟到观察、八次上界、唯一收尾和可信新证据恢复。 |
| 明确部分完成或失败被误计为完整，重启后重复协调或旧回复覆盖阶段成果 | BT_L172 补续办与重规划各自返回部分结果或失败的快照恢复组合，断言旧尝试被拒、协调只有一次、已有材料仍随部分交付保留。 |

本轮真实 XState 的属性检查位于 [tool-decisions.property.test.ts](../../tests/tool-decisions.property.test.ts)，属于有限的时序矩阵。Gherkin 直接执行工具相关的 524 个场景，并复验与交付衔接的首批七项不变量的 35 个展开场景。12 个定向 Vitest 文件共 171 个用例通过。

在临时副本中恢复四项旧错误，属性和验收分别检出搜索被误计为进展、可以再次协调、旧登录页仍显示已获取、压缩回执丢失目的。现有 [会话组合故障注入](../../tests/model-session-composition-controls.mjs) 已对齐回执代码，省略网页回执和回放损坏模型正文的负对照均被检出，正常实现复验通过。

这里的结果适用于本地受控测试，真实模型决策质量及生产成本仍待验证。

## 形式化对应审查

**PR97-CI-01**（原请求「解决 CI 的报错问题，直到全绿」）。当 PR #97 的 CI 检查工具决策改动时，受影响的形式化入口应在源码对应审查后，用当前源码完整执行现有性质、双存储回放、真实源码故障对照和独立读回。验收以同一 PR 提交的适用 CI 检查全部通过为准。

**PR97-CI-02**。当技能发现出现暂时故障或服务拒绝授权时，系统应把原失败交给既有工作恢复入口，分别执行有界计费恢复或保留授权边界。技能服务成功返回无效响应时，应给模型带目的的错误回执，由模型选择已有权限的替代工具。核查使用既有 BT_Y65、BT_Y66 和 BT_L173。原 CI 中四种暂时故障绕过了恢复计数，401 和 403 各重复发出了六次请求。恢复现有状态模型的接线能同时满足三个场景。

接线修复前复验 `b93160a` 的真实任务模型。使用 `LocalModel` 逐事件保存和恢复，发送 `CONSUME` 与 `WORK_FAILED`。408、429、503 和连接中断均产生一次恢复计费及待领工作；401、403 均进入 `waitingHuman` 且不消耗重试。`node --import tsx --input-type=module -e 'import { finiteDependencyRecoveryModel } from "./tests/execution-recovery-model-fixture.ts"; console.log(finiteDependencyRecoveryModel());'` 验证两次额度用尽停在明确的人类处理门。`node --import tsx tests/tool-loop-model-fixture.ts` 复验探索、一次综合和不完整协调通过。现有 XState 转移承接这三个场景。

**PR97-CI-03**。当 Gherkin 复验历史兼容轨迹和服务关闭时，夹具应保留原快照及关闭时限断言，并分别核对新增回执用途、协调守卫和固定目录条件。BT_N02、BT_N04 的旧预期遗漏合法用途及新增守卫，修复后文件内全部 62 个场景通过。BT_Y68 的非当前宿主审批场景在受控的 24,000 项目录下稳定复现 5 秒步骤超时，实际关闭耗时 24 毫秒。夹具采用固定目录后，在同一负载下通过，关闭耗时 25 毫秒。BT_Y68、BT_Y69 共 7 个场景通过。工具搜索接线修复后，BT_Y65、BT_Y66 和 BT_L173 的 12 个展开场景全部通过。

本地完整执行 `features/58_execution_recovery.feature` 通过 43 个场景。`features/38_adapter_composition.feature` 的 10 个场景和两项组合证据读回均通过。两种模型会话故障分别被资料保留及无效正文隔离断言检出，恢复原版后通过。

原样运行在 TLC 前因 15 个覆盖源码指纹漂移而停止。以最新已通过 CI 的主线 `bd4699e` 为字节基线，审查产品提交 `b93160a`，包含新增的传递依赖 `src/tool-call-purpose.ts`。保持现有性质、有限域和故障检出要求。此次修复针对验证覆盖记录。[原 CI 运行](https://github.com/kejun/squad/actions/runs/46651668008)

| 变更文件 | 形式化对应及域外验收 |
| --- | --- |
| `src/cli-failure.ts`、`src/skills.ts` | 参数诊断和技能查询错误保留稳定结果。既有宿主批准、执行许可和重放身份不由错误文案决定。工具反馈由 BT_L169、BT_L173 核对。 |
| `src/model-adapter.ts`、`src/model-tool-schema.ts`、`src/receipt-projection.ts`、`src/tool-call-purpose.ts` | 调用目的作为模型输入与回执元数据保留。适配器从动作中移除目的后派发，领取校验和授权参数仍来自原调用。用途及压缩投影由 BT_L168、BT_M69、BT_L173 核对。 |
| `src/local-operation.ts` | `finishOperation` 在同一次任务提交中追加带目的的回执并消费待处理检查点。`AtomicCheckpoint` 的回放仍逐边核对待处理身份与回执数量，`drop-checkpoint` 负对照保留。宿主续办仍比对原 `op.result`。 |
| `src/resource-acquisition.ts` | 对历史取得的登录提示页重新投影为待认证。涉及真实网页内容的类别及必需来源覆盖由 BT_L165、BT_L170 核对。 |
| `src/runner.ts`、`src/task/tool-loop.ts` | 探索标记仅用于 Web 和技能搜索的只读观察。新搜索结果可供核查，达到无可信进展的边界后仅综合一次。既有指纹、领取身份和付费路径仍用于派发。BT_L171 与真实工具循环模型验证此域。 |
| `src/task/delivery.ts`、`src/task/guards.ts`、`src/task/lifecycle.ts`、`src/task/policy.ts`、`src/task/reducer.ts`、`src/types.ts` | 带 `incomplete` 的有效负责人交付进入同任务版本一次协调或不完整结算。完整候选、下游检查和已发布来源仍走原交付入口。保留现有限定图内的交付、调度、交接与授权断言，由 BT_L172 和真实状态机回放单独验证新增的收尾路径。 |

技能搜索接线提交 `0bb7977` 只改动上述对应范围中的 `src/model-adapter.ts`。其失败分流直接复用已验证的 `WORK_FAILED`，并保留响应体无效的工具回执。本地用固定 TLC 1.7.4 对这份源码完整复跑九个形式化入口，包含双存储回放、可达见证、真实源码负对照、原版复验及独立读回。证据保存在 `reports/pr97-final/`，运行命令与 CI 中的形式化入口相同，显式指定 `--jar` 和独立 `--evidence` 目录。九份清单的源码身份与该提交逐字节相符。

**PR97-TD-01**（TD-05、BT_L172，待裁决）。用 `tests/local-model-fixture.ts` 的真实 XState 逐步持久化回放，先领取负责人，再发起对 B 的后台讨论。在讨论 `planning` 时让原负责人提交 `DELIVER { incomplete: 'failed' }`。结果被接受、负责人已结算，但失败说明未存入任务。`src/task/reducer.ts` 先释放工作，随后 `settleIncompleteDelivery` 遇到讨论未交接而提前返回。现有 BT_L172 及这些有限图未覆盖该交错。此项属于实现与交付契约的偏差，保留待确认，后续修复需验证讨论交接后仍可看到失败说明。
