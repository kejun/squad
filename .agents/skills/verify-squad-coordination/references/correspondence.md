# 当前单向交付对应（2026-11-12）

当前维护范围、逐文件分类、退休性质及版本链真实反例见 [本轮审查](../../../../docs/implementation/forward-delivery-formal.md) 与 [逐文件记录](../../../../docs/implementation/forward-delivery-formal-review.json)。精确源码和同步状态见 coverage.json。以下旧章节中的自动作者修订、MapRecovery、验证失败不交付等描述仅保留为历史；与当前流程冲突时采用本节及实际模型/配置。

- Budget：单普通工作、两个用户 epoch，额度3后明确追加到5，重试1、一次安全恢复；PaidBudget、RetryBound 保留。
- CheckBudget：一个检查工作、已配置 checks5、真实 MAX_SAFE_INTEGER 重试配置、两次恢复；覆盖五次请求与多次网络补试。CheckAccounting、BoundedChecks、RetryAccounting、ProtocolRetryOnce、DeclaredDelivery；有效失败判断结束交付，不创建作者修订。
- 工具请求被拒的核检沿用 `CONSUME` 计费。恢复同一次收尾时，已领取的请求只结算结果，尚未领取的请求仍扣一次检查额度。CheckBudget 的既有轨迹不产生 `toolRequestRejected`，这一分支的单次领取、无余额、恢复与停止轨迹由 `tests/tool-action-repair-model-fixture.ts` 在真实 XState 核对。协作候选发布的对应范围见 [CollaborativePublication](../../verify-squad-delivery/references/correspondence.md)。
- Shards：两分片，各 success/partial/failed，一次归并及 owner 交接，停止/一次目标变化/一次重开；保留原结果状态，Progress 依赖可执行动作弱公平。
- ForwardDelivery：两分片已结算（成功/失败）的公共前缀；一 owner/check、三种结论、一次直接修正、旧候选、停止、换目标、一次重开及回滚。NoReviewBackflow、DeclaredGaps、CurrentVerdict、HistoryImmutable 和 Progress。新历史结论的两种快照输入独立列为探针，不混作 TLC 可达历史。
- 其余组合：DiscussionBudget、review/retry/host 三种 ReservedRequests、help/check 两种 InputBoundary、ReviewQueue、DeferredCoordination、ToolRecovery、12 种 CancelledDiscussion，保持各自有限域及真实效果保护。
- MapRecovery 逐片补救验收、自动作者修订计数和 verification 作者预留切片已因用户明确删除该机制而退休；其原保护由上述新性质按新承诺替代，旧证据仍是历史。

实现连接仍是 TLC 全图与真实 TeamEngine 公开事务的一边一代表前缀对照；冻结原文、版本、授权、停止和未决效果保护分别保留。CHECK_RESULT 中直接修正、结论保存及 finish 是同一事务；工具请求/领取/启动/结果各自是独立事务。验证输出为信息，不能让 failed/unverified 自动变为 verified。

## 按网页路线结算的 ToolRecovery

公开 `CONSUME` 保存请求及路线指纹。`RECORD_TOOL_FAILURE` 复用已授权请求的指纹，即使没有下次请求余额也保存一次失败。每条路线可提供两次重选反馈，第三次失败也保存并阻止再次请求。不同路线各自计数，所有外部请求仍使用原普通额度。

有限域包含两条路线、四个已付网页请求、一次恢复和两个工作尝试。内存和 SQLite 逐边核对真实记录、路线归属、额度前沿、停止、到期和恢复。两个新增可达见证分别覆盖同路耗尽与换路结算。源码负对照检出混算路线、提前丢弃已接纳回执、漏掉额度结算边界，以及错误接受重复、未知或迟到回执。真实 HTTP、快照分页和恢复后业务结算由可执行验收覆盖。

## KEJ-117/118 已保存正文与读取前提

逐文件对应见 [本轮审查](drift-review-kej-117-118.json)。两个旧覆盖表均与 `828b8c6` 的全部 123 个文件逐字节吻合；`4838d94` 和 `5de9db1` 修改其中 26 个文件，并新增四个生产依赖。原样入口在 TLC 前由覆盖指纹检查阻断。现有 Budget、CheckBudget、Shards 和各组合的界限、性质及公平性沿用。普通领取扣费的故障对照匹配当前继续领取守卫，仍删除原扣费动作并要求 PaidBudget 断言失败。

ReadPrerequisite 检查同一绑定两片、同域不同账号一片及一次恢复。实际驱动通过 TeamEngine 提交并领取模型内的合成只读操作，分别执行首个可信 LOCAL_RESULT、READ_PREREQUISITE_DEFER、原工作到期领取、LOCAL_REQUEST、LOCAL_CLAIM、LOCAL_STARTED 和可信 LOCAL_RESULT。等待期间能观察未到期拒领、独立路径可领取和原截止时间。两类恢复分别在等待中或第一次到期领取后发生；后者的补领复用已预付的单次扣额。验证成功的原子回执放行同路径待派发片，持续未就绪的回执产生同路径缺口。故障对照提前放行、解除同路径派发守卫或重复扣额，在内存和 SQLite 上要求命中特定行为断言。

这张图覆盖已启动的第一个只读合成操作到验证回执，探索一次有界时间推进和一次恢复。进程实际审批、设备授权分类、Web 网关/配额分类及 Retry-After 由 BT_L206–BT_L212 的定向场景和独立测试覆盖。KEJ-117 的模型正文投影由 BT_L203–BT_L205 在真实消息接线处验证。旧 ToolRecovery 继续检查单个负责人按请求路线分离的重选计数。

KEJ-121 将读取状态转换与领取调度拆开。`read-prerequisite.ts` 保留共享路径状态、恢复和一次性补试扣额，`read-prerequisite-scheduling.ts` 计算到期、权限、额度与空槽。`partition-resources.ts`、`map-scheduling-state.ts` 与 `local-operation-state.ts` 分别提供资源投影、原调度存储形状与本地效果状态查询。ReadPrerequisite 各边仍使用原事件和回执，提前补试与过早派发两项故障控制迁到新调度模块。旧 SQLite 测试以 `44b31cf` 生成的等待及就绪快照核对重开、计费和过期重新验证。 [KEJ-121 验证记录](../../../../docs/testing/kej-120-122/README.md#kej-121)

## KEJ-122 补试竞争

`RetryContention` 从两个补试已经等待的公共前缀开始。受控时间只区分到期前和同时到期，读取验证和模型网络补试共用一槽。另有一个共用读取路径、尚未派发的分片。模型网络最多领取一次，读取最多领取两次，允许一次可信确认未开始后的重开，以及一次已有读取授权的撤销。初始编号 0 代表进入组合之前的尝试。新尝试保留原先读取补试的扣额。模型将实际外部内容和时间截止固定在可信成功回执可到达的范围内。

- 两类 `Claim` 使用真实 `TeamEngine.claim`。单槽拥有者、当期 attempt、启动及成功结算分别记录。读取补试重开的 SQLite 轨迹以同一任务的前后快照核对补领和扣额。迟到结果使用独立事件 ID，通过领域尝试号校验拒绝。
- `RevokeRead` 和 `CheckRevokedStart` 对应撤销已领取宿主操作的授权、尝试 `LOCAL_STARTED` 并保存可信的未开始结果。`ApproveRead`、`StartRead`、`FinishRead` 在实际回放中分别产生新的显式许可、真实 XState 的启动转换及当前结果。读取前置条件的 `ready` 投影和同路径分片派发顺序分别核对。
- `RetryAccounting` 记录两条补试的逻辑领取成本。回放在固定公共前缀后核对普通额度增量，包括已计入的撤销宿主领取、新的已授权读取和同路径分片领取。`UniqueExecution`、`NoStaleSettlement` 与 `AuthorizedStart` 检查启动、结算和授权约束。

时钟推进、持续可执行的领取、启动、可信结算和同路径分片执行采用弱公平。`AuthorizedProgress` 以最终持续拥有读取许可为条件。`NetworkProgress` 以最终不持续存在占据唯一槽位的被拒读取领取为条件。环境可选择撤销、重新授权或重开。无限崩溃、超出本域的超时、真实第三方可用性和任务外资源竞争由其他验收覆盖。

`check-extensions.py` 保留完整 TLC 图、两项活性检查和四个可达见证。独立读回从图抽取两条标记路径，和 MemoryStore、重新打开的 SQLite 在相同检查点的真实 XState 投影比较。网络先领路径包含读取撤销，读取先领路径还包含未开始重开、补领及旧尝试回放。检查点之间的真实事务由 `tests/shard-retry-composition-fixture.ts` 驱动，图中各阶段的对应信息保存在 `trace-plan.json` 与 `replay.json`。fast-check 另生成两类时序并核对同一接口。

## PR #97 工具回执与有限调整

以 `bd4699e` 为基线审查 `b93160a`。两个覆盖清单的原有指纹均与基线文件逐一核对；15 个已覆盖文件发生变化，另加入 `src/tool-call-purpose.ts` 作为回执及模型协议的传递依赖。[需求、场景和逐文件审查](../../../../docs/requirements/tool-decisions.md#形式化对应审查)

- Budget、CheckBudget、Shards、DiscussionBudget、ReservedRequests 和 ReviewQueue 仍按原事件计费和预留。驱动使用合成模型结果与已领取工作，未通过模型 HTTP 选择工具或读取调用目的。CLI 错误分类和检查点回执元数据更新保留原结算事务。
- ForwardDelivery 和 InputBoundary 的直接 `DELIVER` 均不带 `incomplete`，因此不会触发新的一次协调分支。现有模型仍分别验证下游缺口与未应用输入保护。新分支保留阶段产物并按 epoch、目标版本及额度判定协调机会，由 `BT_L172` 验证续办、重开和旧尝试隔离。
- DeferredCoordination 仍由既有失败信号、阻塞及定时器覆盖延期与恢复。新 `DELIVER(incomplete)` 在同一提交中记录协调标记并复用原安全边界；此入口的有限验证由 `BT_L172` 承接。
- ToolRecovery 仍直接提交已计费的 `web_fetch` 和 `RECORD_TOOL_FAILURE`，验证真实请求身份、两次反馈上限、恢复、停止、到期和额度。搜索探索、结果目的、登录页识别及技能搜索错误由 `BT_L168` 至 `BT_L171`、`BT_L173` 验证。
- CancelledDiscussion 的独立物理效果保留及已知回执后的退休条件继续用原边和负对照验证。新回执目的不参与进程所有权、租约或续办权限。

## 历史对应与原始证据

BT_F31冻结原始输入引用的来源链修复见[对应审查](drift-review-raw-input-citation.json)；保留精确ID/逐字引用、原子边界和预算性质。

# Code/model correspondence

## KEJ-112 工具推荐与 CLI 纠正的范围审查

冻结产品 `7e5b3426d0909e133fd6329a06e08288ea4c5c62` 的逐文件审查见 [drift-review-kej-112.json](drift-review-kej-112.json)。可用基线 `6134a0c` 与此前同步映射的全部覆盖文件逐字节相符。新推荐与诊断是当前工作上下文的纯只读投影；原 Budget/CheckBudget/Shards 以及23个扩展图不调用模型 HTTP，不证明自然语言工具选择的正确性。

新 `LOCAL_REQUEST` 守卫仅在同一工作已有两次相同可诊断 CLI 失败时拒绝，不创建操作、不扣执行费用。现有图中的物理操作前缀至多一项相关 CLI，MapRecovery 来源为成功完整回执；因此这些图中新增条件恒false。Engine 的事件标识增加请求/尝试/消息哈希，避免被拒绝动作占用下一操作槽位；仍为一次 send 事务且不改变操作身份和授权。原图/性质/公平性/边界保持，不将既有 Web ToolRecovery 的两次失败反馈证明冒充 CLI 重复上限证明。新的重复/帮助/恢复和推荐语义由 BT_L117–BT_L123 的真实 XState 模型及接线验收独立承接。

覆盖图保守纳入新 `cli-failure.ts`、`task/tool-guidance.ts` 与 `tool-recommendation.ts` 传递依赖。原样漂移、完整证明、双存储逐边回放、真实代码负对照、原版复验和读回结果见审查记录；仅在全部入口完成后推进正式同步记录。

## KEJ-106 旧讨论工作的安全退休

首轮受审产品提交 `b6ea8ac5d67b5acf331df0030d6157e582f016fa`，最终Engine增量提交 `3d81b0792d9c00c16bbc59fa4f2914bcccc0189b`；逐文件指纹、审查与执行结果见 [drift-review-kej-106.json](drift-review-kej-106.json)。`facts.canRetireDiscussionWork`仅接受带discussionId、pending/inflight、安全且无本地物理未决的旧轮次/旧版本工作。`recoveryIssue`不再让这类已可退休的历史成员阻塞当前配置；reducer在RECOVER的同一事务内以及可信LOCAL_RESULT/LOCAL_RECONCILE后复用release退休。unsafe、uncertain、物理未决和当前有效轮次不满足守卫，release仍有物理占用保护，未拆分事务或改变费用。最终Engine增量只改变ended任务是否选入原RECOVER事务，不将RECOVER与flush合并成一个原子动作。原Shards被排除的取消inflight→RECOVER、Budget/CheckBudget无discussion前缀及各自普通ended重开路径均未扩域。

Budget/CheckBudget公共前缀及每次context读取显式断言无discussion与无discussionId，因此新守卫恒false。原Shards只允许Active安全inflight恢复，或无inflight的非Active重开（Shards.tla的Reopen守卫）；原图不含LOCAL_*。这些已有状态/边的投影和语义不变，TLA/CFG/性质/公平性均保留。

新增`discussion-recovery-probes.mjs`复用replay.mjs的公共前缀，不复制BDD驱动、不在临时源码负对照中导入原工作树的实现。双存储各15个有限实例中13个从submit/claim/send/recover等公开入口推进；historical-pending只改持久快照中的旧工作status，以复现旧版RECOVER生成的兼容形状；unsafe-compatibility只改replay分类，是守卫输入实例而非当前可达历史。SQLite重开实际关闭并重建连接。最终Engine只对含可退休安全旧讨论工作者的ended任务发送RECOVER；没有可退休工作者的ended任务仍跳过。map-ended/discussion-ended真实重开两次，检查ended/outcome/owner列表和计费不变，public submit(intent:continue,replyToTaskId)后双方重新claim；两种已知LOCAL_*实例先在ended任务真实恢复，确认安全companion退休、另一成员unknown保留，公开继续拒绝UNRESOLVED_WORK，可信receipt后才继续并重邀双方。所有实例无适配器/OS执行。

6个新增真实源码负对照使用不变的正确TLC图及驱动：删RECOVER退休→CancelledRecovery；恢复检查继续校验旧成员→ObsoleteMemberRecovery；删已知LOCAL_*退休→SettledDiscussionRecovery；移除safe守卫→UnsafeRetention；允许退休当前轮次→ActiveDiscussionRecovery；恢复旧Engine ended无条件跳过→EndedDiscussionRecovery。每项Memory/SQLite都必须因目标行为失败，不能以源码哈希/导入错误冒充检出。物理/uncertain保留有正向有限实例；不声称每个冗余守卫都有独立突变完备性。

Shards仍未穷举取消后inflight→RECOVER、新轮次重新邀请、任意成员/版本/本地效果组合。新增有限实例不是这部分的TLC证明；预算与宿主执行领域仍是独立切片，不能由各自通过推出全系统组合证明。

BT_M37 检查信封说明审查：基于 `670df3e08d80a2179c4ab9e733e7f810bb1a0bbe`，仅 `checkMessages` 两条协议提示文本改变；模型、投影、守卫、事务和回放边界不变。逐项审查与验证状态见 [检查信封审查](drift-review-check-envelope.json)。

KEJ-100 依赖审查：`c1f380da1527b8c22a8aaaaf7aef10cd2695146e`，仅空单测集合的 CLI 处理变化；无产品转移、守卫、事务或模型变更。当前审查及完整复跑证据见 [drift-review-kej-100.json](drift-review-kej-100.json)。以下保留 PR40 的产品源码审查。

审查基线：`21ee46039f594d9b93d400bf703e14d42fab2b0e`（PR40）。旧基线 `cd987f2f4a7e29ad3efae1af36a0f432ce813c8f` 至此的全部21个src差异、提交消息和性质判断见 [drift-review-pr40.json](drift-review-pr40.json)。旧基线与PR37 squash main d7b80a4完整树相同。没有修改产品行为。本审查继承 AGENTS.md 的事务/纯状态边界，以真实 TeamEngine 公共入口为回放对象。每个抽象动作对应 engine.send/claim 的一次提交，Reopen 包含重建存储连接及 public recover 对本任务的一次 RECOVER；没有跨实际事务伪造原子性。模型起点有可执行前缀，不能直接注入不可能的 context。三个模型与补充容量实例均显式断言context.sourceArtifact缺席，防止投影静默忽略来源任务行为。

## Budget

公共前缀：submit（显式 goal、输入解析关闭）→ 一个 pending owner。

- `Claim` → `TeamEngine.claim` → `task/policy.permissionProblem(CLAIM)`、`task/budget.requestBudgetProblem` → `task/reducer.reduce(CLAIM)`。普通 work 的 claim 增加 usage，并将 requestCount 归零。
- `Consume` → `send(CONSUME)` → policy 请求计数守卫 → reducer：第一个请求用领取已支付额度，后续请求再加 usage。
- `Fail`/`Uncertain` → `send(WORK_FAILED)` → guards.retryable/canRetryWork → reducer：仅已知可重放 transient 且剩余额度/重试额度足够才重排；unknown 不自动重排。
- `Recover` → 关闭/重开 SQLite（MemoryStore保留同一对象）→ new TeamEngine + recover(room)。安全 inflight 回 pending，不清 usage/retries；再次领取付普通额度。
- `Continue` → send(CONTINUE, extraOrdinary:2)，是**用户显式追加**，不是自动刷新额度；进入第二 epoch、保留 usage/retries。
- `StaleAttempt` → 旧 attempt 的失败事件被 policy 拒绝，不应释放当前尝试。
- `DeniedClaim` → 耗尽额度的 claim 返回 null，并可能经过任务结束逻辑取消 pending work。本模型将 cancelled/done 都投影到已结算2，只在实际允许的 waitingHuman/ended 中继续。
- `DeniedConsume` → 已耗尽额度时额外请求拒绝，不增计费。

`charges` 是驱动对成功领取与额外 CONSUME 的独立计数，不从 usage 计算；因此删计费能被查出。work聚合了done/cancelled，因为本模型只关心之后允许用户继续而非两者内部语义；若其后有区别的新路径，须扩展投影。

## CheckBudget

公共前缀：submit → claim owner → DELIVER（非空合格文本、无文件输出）→ pending bounded check，cycle.requests=0。

- `ClaimCheck` → claim 只增加 attempt，不增加 usage.checks/currentRequests。
- `Consume` → policy 检查当前 candidate 的一用许可与 deliveryCheckBudgetProblem → reducer 增加 cycle.requests、usage.checks/currentRequests，reserved技术许可变used。
- `Failure` → transient WORK_FAILED，只有 work.requestCount>0、无 cycle.retry、未耗完请求/全局retry才 reserveDeliveryRetry；在首次请求前失败不构成免费技术重试。
- `BadProtocol` → CHECK_RESULT 空 criteriaResults，经 checkDisposition 协议校验走技术 retry 或停止；不通过格式错误虚构业务检查失败。
- `FailedJudgment` → 完整 criteriaResults 全failed，经 checkedDelivery/canReviseDelivery 与 beginDeliveryRevision 在同一事务内按首次失败项数固定2至3次额度，额度未用尽且可复核时生成 deliveryRevision owner；达到上限后再失败终止。
- `PassedJudgment` → 同一候选完整判断全passed，结束周期。实际证据内容校验由 verify-squad-delivery 覆盖。
- `ClaimRevision`/`DeliverRevision` → 真实 claim owner / DELIVER 两次独立提交，不合并为一原子动作。新 check requestCount 为0，但 cycle.requests/retry/revisionUsed 保留。
- `Recover` → 支持两个恢复事件，pending重复恢复保留reserved；已发请求的inflight先预留一次technical permit；used后再恢复无法另预留则结束。工作额度高于所需普通步骤，不把这个模型当作普通预算组合证明。
- `DeniedConsume`/`DuplicateResult` → 没有新许可的重复请求与已结算检查结果被拒绝，不追加请求/修订。

`revisions` 从持久 owner intents 的 deliveryRevision 标志计数，独立于 cycle.revisionUsed，因此遗漏标记不会空通过。`checks` 读取全局计费，`requests` 读取周期计数。模型只含一个周期，所以检查二者相等；跨多个用户周期全局检查数不能再这样投影。

## Shards

公共前缀：submit复杂输入 → claim interpretation → INTERPRETATION_RESULT携带两个独立分片。`startMapReduce` 的宿主成员分配、quota守卫创建两项pending assistance，owner暂不运行。

KEJ-99 将成员、协助余额、普通余额限制合并为 `task/map-reduce-capacity.ts` 的共享纯函数。对于schema允许的2..8片，`partitions.length <= max(0,min(8,members,assists,ordinary-2))` 与旧三个dispatch守卫等价。prepareInterpretation 在 cancelWork 后为未收费理解请求预留1次；CLAIM 先收费，再仅对已有数字提示刷新容量，不给历史缺省字段补值。TLC前缀的普通额度20、4名非owner成员足够创建两片，驱动独立断言准备/领取容量均4。之后的分片结算、唯一归并与handoff动作没有变化，故不扩张或缩小图中的变量/动作/性质。

`capacity-probes.mjs` 是与TLC图分开的有限实例：双存储各运行容量0/1的两片整体回退、容量2的两片完整分发、容量4的四片完整分发、公开claim→recover→re-claim后普通计费保持且提示4→3使原四片整体回退、旧快照移除新增提示后重领不补字段但仍执行当前dispatch守卫。直接调用 `validInputIntent` 验证数字cap与缺省静态协议，不能据此声称运行适配器HTTP或修复循环。保留完整分片目标/产出/归并要求及owner输入，分别检查 assist消费和无部分派发。每种新增断言有真实源码突变负对照；0/1/4片和容量状态没有加入模型穷举。

- `Claim1/2` → TeamEngine.claim，经 policy/workLaneAvailable 允许两成员并行。
- `Success/Partial1/2` → DISCUSSION_RESULT，acceptDiscussion在同一状态提交释放work、保存原始results、必要时设置incomplete，仅所有分片非pending/inflight才创建discussionSummary。
- `Failure1/2` → WORK_FAILED、discussionFailed；保留失败结果并参与“已结算”判断，不自动重试或伪造成功。
- `ClaimSummary` → claim reducer；`SummaryResult` / `SummaryFailure` → 归并内容或原始来源兜底，discussionReady 与机器内部 DISCUSSION_HANDOFF 在同一宏步存储提交内完成。`task.machine.ts`/guards 的 handoff 要求无在途阻塞；本界限只含该两分片与reducer。
- `Stop` / `ChangeGoal` → STOP / USER_INPUT含goal，cancelWork(true) 取消pending，保留真实inflight等待物理结算，discussion变cancelled。目标版本变化不等于原work版本变化。
- `Late1/2/LateSummary` → actions.reject 允许过期完成只结算属于自己的旧work，不推进新目标；**不是全状态stutter**。模型明确释放旧work，无results或handoff变化。
- `Duplicate1/2/DuplicateSummary` → 同结果内容使用新event ID，真实状态守卫拒绝。不是仅依赖存储receipt去重。
- `Reopen` → active安全inflight回pending（可再领取），已结算results不变；也允许无inflight边界重开。`interrupted` 记录本次reopen是否遇到inflight，防止恢复见证仅静态空通过。只允许一次reopen，所以再领取次数有界，普通额度20足够；不证明无限崩溃下预算公平。

独立 `RecoveredStaleAttempt` 探针保留恢复前的分片 ticket，重开并再次领取后送回旧 attempt，断言拒绝且投影完全不变；真实负对照移除 policy attempt 守卫必须检出。图投影没有把每个隐藏 attempt 编号列为模型变量，因此不声称对所有尝试历史等价。

`results`按成员身份投影，保留success/partial/failed但不按数组顺序比较；原始正文在fixture固定，本文不证明任意正文的语义质量。owner handoff计数只匹配原round.id和delivered快照，不将换目标产生的新owner计入旧轮次。

## 审查中修正的模型误差（非产品缺陷）

1. 初稿把额度拒绝的claim当stutter；真实引擎结束并取消耗尽的工作，改为结算投影。
2. 初稿把迟到分片结果当stutter；actions.reject会物理释放原work，按源码加入Late动作结算。
3. 初稿仅无inflight重开；为覆盖执行中恢复，加入current active inflight→pending与独立中断见证。
4. ordinary模型不等于交付检查预算，因此单独新增CheckBudget，没有用普通额度检查代替KEJ88的2+1检查/一次修订契约。

## 覆盖缺口

TLC不枚举超过两个分片、容量资源状态、任意输入组合、动态成员权限、宿主副作用、真实模型HTTP返回质量、时间超时、发布证据任意正文、磁盘崩溃或多个任务竞争；新增有限实例的范围见上文。KEJ-98 的固定来源解析、原文保存与跨任务发布不在这三个无source前缀中，不因新增传递依赖哈希声称已形式化证明。Shards未覆盖取消后仍inflight时再RECOVER，authority技能覆盖不同但相关的授权/恢复边界，不能由两技能单独通过推出它们完整组合。Budget不含所有discussion/host-reservation支路，CheckBudget不含stop/new goal/new user delivery-cycle。明确列出的有限模型和代表前缀之外仍需产品回归与审查。


## KEJ-102–105：验收接线与成功响应资源边界

受审产品及构建编排为 `32c26b376b46ae1a03718a6820683b59b802b413`；旧名义同步 `3d81b0792d9c00c16bbc59fa4f2914bcccc0189b` 在此 clone 不可用，先逐项证明可用 squash 基线 `8a2f82bf26d467e8974ecbf8cc4ac3861fcf96da` 与旧覆盖清单所有源字节完全一致，再审阅其后提交消息和逐文件差异。旧新指纹、分类、原样 blocked 及完整检查状态见 [本轮对应审查](drift-review-kej-102-105.json)。

Budget/CheckBudget/Shards 及容量/讨论恢复实例仍由合成事件和省略 maxResponseBytes 的固定服务配置驱动。新适配器读取不参与请求计费或分片结算；原守卫、retry/修订上限、唯一归并与有限投影不变。 `package.json` 仅将 build 改为同样的两套 tsc 和 Vite 加构建证据记录，不改变依赖锁或本技能执行入口。没有新的领域写入口、事务拆分或投影字段；TLA/CFG、性质、公平性、界限及原真实代码负对照保持。

成功响应的实际解压字节上限、取消读取、UTF-8 边界与非瞬时失败由 BT_M46–M49 的真实 HTTP/SQLite/Runner 验收及撤销读取上限的负对照承接；本有限检查不证明供应方 I/O 读取、资源上界、真实进程终止、SQLite 底层抗断电或这几种领域的组合。KEJ-103/104 的真实 SIGKILL/SQLite 依赖验收是额外证据，不替换原模型的事务假设。审查后先更新已确认的覆盖指纹，保留旧 sync；只有完整正负/恢复检查与独立读回成功后才推进同步元数据。

完整检查与独立读回已通过：`reports/verify-squad-coordination/kej-102-105-controlled-env`，396.510 秒，保留 301 项原始证据。三套原图及恢复图的队列均为零，两存储全部边与有限实例比较通过，22 项真实源码负对照均因目标行为失败，清理和 checker 输入不变检查通过；具体数量见审查 JSON 的 verification。同步推进到受测产品 `32c26b376b46ae1a03718a6820683b59b802b413`，后续集成 HEAD 的全部覆盖源/依赖逐项保持相同字节；不把元数据推进说成第二次完整验证。

## KEJ-107/108：协作组合的新增有限域

原 Budget/CheckBudget/Shards 保持其完整历史域。新增入口 `scripts/check-extensions.py` 独立运行以下**真实 TLC 有限图**，不把旧 capacity/discussion-recovery 有限实例改名为证明。每图每条边从公共可达前缀重新建立真实 TeamEngine，在 MemoryStore 与 SQLite 逐步比较所有图变量；每条边只选一条最短代表前缀，未证明其他隐藏历史等价。记录源码实际 SHA、checker 输入、原始 TLC 图/日志、完整双存储回放、独立可达见证、真实源码负对照、原版复验与证据读回。

- **DiscussionBudget**：原负责人已领取且消费首请求；直接邀请两位空闲成员并由已领取促进者保存计划为 Init。`used/requests` 对应 usage.ordinary 与原工作 requestCount；`member1/2` 对应两个已承诺意图状态；`summary` 对应 discussionSummary；`handoff/successor` 对应 delivered 与新负责人领取；`reserve` 独立从 pending 成员/汇总和轮次状态推导。成员 CLAIM、结果、汇总 CLAIM、结果、原 owner SETTLE、后继 CLAIM 均是独立事务。一个额外 owner CONSUME 可与它们交错；达到保护边界拒绝。证明两成员、一次归并、一次负责人续办在此余额7的动态域，**不是任意多轮或所有预算领域笛卡尔乘积证明**。
- **ReservedRequests**：review/retry/host/verification 四个独立可达前缀固定当前义务，枚举首次免费使用已付请求、额外付费请求及前沿拒绝。host 前缀中活跃宿主批次与背景讨论同时存在；保留量3含一个尚未收费宿主命令、一次讨论归并及一次 owner 续办。verification 是缺报告后真正生成的唯一修订 owner，保留验证费用；没有执行 CLI 或模型。四域不枚举义务生命周期任意变化，变化部分由 DiscussionBudget 和其他技能承接。依据 `task/budget.requestBudgetProblem`、reducer CLAIM/CONSUME。
- **InputBoundary**：help/check 两前缀。help 枚举补充与保存结果的先后、独立 Flush、解释领取、成功/澄清、一次恢复、一次明确继续及停止。check 的 Init 是一个已消费首请求且已冻结证据的真实候选；旧 CHECK_RESULT 在补充未解析时只能交接，解释成功在同宏步 BOUNDARY 清除旧检查证据。`InputNote.applied` 与 `InputAnalysis.status` 是不同事实：help 消费可能先标 applied，再解释；check 路径解释结束后才标 applied。CONTINUE 新建 deliveryCycle，会清除旧 evidence；这是源码行为而不是额外模型迁移。没有第二个补充、真实语义质量或无限澄清。
- **ReviewQueue**：两名明确请求的评审成员、成功/确定失败、RECORD_RESULT 与 Flush 分立、一次安全恢复、重复/迟到结果、一次对第一位失败成员的显式 retryOf 修复。completed 必须属于 targets 且唯一；同一收集阶段只有一个有效成员工作；每次完整收集只生成一个有效汇总。修复沿用同 reviewId，会保留第二位结果并取代旧 pending owner，因此完整历史可以有两份汇总意图，但只有当前一份有效。停止后只有无在途工作时显式继续才建立空的新 pending 轮次；新轮次后续执行不在这个图里。预算足够，不冒充共享预算组合保证。
- **DeferredCoordination**：一个 safe 工具、两个失败指纹、阈值2、一次新证据进展、一次普通 ACTIVITY、一次恢复和停止。repeat 的重置不会撤销已有协调义务。工具结算或安全恢复后由当前宏步生成唯一协调意图，STOP 阻止后继。若工具结算后有待领取的负责人，`TickClaimable` 在进展期限先于工作到期时检查同一工作身份。`Tick` 在负责人工作到期时覆盖无有效工作时的协调。负对照绕过有效工作判据，由两个存储的 `RetainClaimableWork` 断言检出。`Progress` 在持续有效的延期请求、可执行工具最终结算/安全恢复/领取动作弱公平下成立。
- **CancelledDiscussion**：map/discussion 两公共前缀 × goal/stop/end 三失效来源 × 无物理操作/一项已启动隔离 CLI，共12域。两个旧成员均真实 CLAIM，物理变体的 request、claim、start 各自先经公开事务到达 Init。Cancel、RECOVER、可信 LOCAL_RESULT、显式继续、owner CLAIM、新邀请、planner CLAIM、计划、新成员 CLAIM、旧结果拒绝分别为图边。最多两次恢复；一个旧成员未知时保留占用并拒绝继续，安全同伴退休；已知原回执后释放，再公开邀请双方。没有 unsafe 讨论快照、人为改状态或 OS 命令。本地进程是否真结算由外部可信回执假设承担，其他技能检查其执行接线。

### 原子性及活性边界

InputBoundary/ReviewQueue/Deferred 的恢复边使用 constructor 重开连接后 `engine.send(RECOVER)`，**不调用会继续 flush 的 engine.recover**；Flush 单列。CancelledDiscussion 没有保存结果、只有一个任务、时钟0且所有期限尚未到：其 engine.recover 至多产生一个 RECOVER 事务；已退休 ended 任务重开为0提交 no-op。测试 Store 代理独立计算提交次数并断言这一限制，所以并未把多个提交伪装为原子操作。TLC 的单个环境重开/恢复尝试可对应0或1提交，执行中间没有其他被模型省略的存储变更。

所有安全结论独立于公平性。Input Progress 允许合法澄清或 STOP 作明确终点；不把“用户最终回答所有澄清”写成无条件保证。Review Progress 假设可领取工作/合成返回/Flush 弱公平，允许用户停止。Cancelled RetirementProgress 除恢复弱公平，还假设已启动效果最终有可信已知回执；若永远未知，安全保留但不声称终会释放。Discussion 的公平推进动作只覆盖有预算的基础领取/返回/交接，不证明额外工具总能成功。ReservedRequests 只证明授权/计费安全，不作业务完成活性声明。

### 首轮模型误差及新增源码审阅

首轮发现的是模型投影问题：澄清是合法人工等待终点；CONTINUE 新建周期清 evidence；旧事件拒绝可能退休自己的已取消工作，不能一律 stutter；safe 工具恢复为 pending 后达到重复阈值仍可协调并取消该 pending。这些修正从现有源码和公共回放取得，没有弱化产品承诺或改产品代码。

原覆盖清单从6432243到当前工作树的额外传递依赖变化为 `local-runtime.prepareScratch` 对缓存工程副本再次准备，以及 `local-skills.readonlyDirectories` 对已发布技能目录再次设只读。旧三模型和新增组合图均不调用这些文件系统适配器；其初始化模块不增加业务动作、调度、许可或事务。因此保留原域并更新实际字节漂移门禁，真实执行可靠性由独立接线验收负责。源码版本以最终证据中的 commit 与 coveredFileHashes 为准；未完成整轮检查前不推进成功同步声明。

当前产品e77f052还在WebService启动效果核对循环中增加closing提前退出。新增/旧协调驱动不实例化该服务，模型无启动I/O，故不改变有限切片；真实接线由服务恢复验收负责。以上三项已逐文件审查，非仅更新哈希。

首次全域回放还区分了ended恢复选择：若安全旧同伴已由迟到结果退休，而只剩带物理未决的旧成员，engine.recover可能0提交跳过，原成员仍为inflight/cancelling并继续占用，不是已结算。CancelledDiscussion因此将Host RECOVER与room Reopen分别建边；后者包含明确0提交条件，前者单独做1次RECOVER。两者均保留未知成员，可信结算后才退休。本模型不证明WebService会为这条ended历史自动发起效果核对。

可信回执退休的负对照单独指向KnownReceiptRetirement：receiptAfterCancel来自持久trace中cancel-round与trusted-receipt的顺序，只在取消后得到可信已知回执时要求原工作立即done，不把“恢复前已获得的回执”错误等同为已退休。primaryBusy直接投影原负责人inflight，LateOwner仅结算该原工作。两字段均进入真实TLC变量和每边双存储投影，不隐藏影响Continue的状态。

### 最终执行结果

产品源码e77f052acacd208fd8eb8587ac6901ba19003220上，`reports/verify-squad-coordination/kej-107-108-extensions-complete`完整通过，389.684秒。21配置正向及未改坏原版复验，各阶段每个存储比较2998条模型边；58个声明的前提见证、18项真实源码负对照在两存储均以正常exit1、AssertionError及各自目标性质失败。5个外层SHA自洽删除输入分别因目标raw缺失/必需进度性质缺失被拒绝。独立读回889份保留证据通过，三个cleanup字段均为true。原三图当前产品复验及330份读回为`reports/verify-squad-coordination/kej-107-108-original-reviewed`，339.623秒。

此前candidate/final目录是模型投影/负控定位的未完成红运行，不是当前产品缺陷结论，不作为通过证据。最终完整轮中源码、模型、checker和fixture均未变化；后续仅推进当前成功元数据，不把元数据推进说成额外完整复跑。场景BT_J01–J06另直接执行18实例全部通过；这与21配置TLC及双存储图对应证据分别计数。


## KEJ-109 CLI 元数据与定向引用诊断审查

最终受审产品提交为 `8f4a1acb31f1aa9d73996e60dbb9aa3becce0596`。历史同步 e77 提交在当前浅克隆不可用，已逐项核对可用基线 5b8c596 的全部原覆盖文件与旧 SHA 完全一致，再审阅其后三个提交及10个已覆盖文件和3个新导入模块。逐文件理由、原样 blocked、运行和独立读回记录见 [KEJ-109审查](drift-review-kej-109.json)。

CLI catalog/分页及共享调用经验是纯投影或适配器路径，不新增调度、计费或执行授权。交付引用诊断在原 CHECK_RESULT/WORK_FAILED 事务内只追加当前候选的 checkDiagnostics；原引用错误码、补试/请求/修订上限和事务边界保留。非引文错误不追加诊断，CheckBudget 的 BadProtocol 和无诊断技术失败仍得到相同固定材料。现有模型、性质、公平性和界限均不变；新引用正文诊断、真实CLI发现与模型HTTP质量由独立场景验收，不能因本检查通过声称已形式化证明。

本轮原三图完整检查及原版复验在 `reports/verify-squad-coordination/kej-109-reviewed` 通过，422.184秒：Budget151状态/345边、CheckBudget117状态/237边、Shards456状态/1379边，双存储每阶段比较1961边，19个见证、22项真实双存储源码负对照通过；独立读回331文件通过。组合入口 `reports/verify-squad-coordination/kej-109-extensions-reviewed` 完整通过，467.595秒：21配置、58见证、18项双存储真实源码负对照、恢复后全域复验、5项自洽证据删除负控、每存储每阶段2998边以及892份原始证据独立读回通过。两入口cleanup全true。

实际运行在2cd9bad加当时已存在的适配器消息排序改动上；随后逐文件证明全部覆盖源码与最终产品提交 `8f4a1acb31f1aa9d73996e60dbb9aa3becce0596` 完全一致，再推进两个syncCommit。新增场景身份的后续重编号不改本模型或覆盖代码。当前元数据不是一次额外完整复跑；旧e77记录和本轮初始blocked证据均保留。


## 显式生命周期实施对应审查

源码基线 97b7349 至本次候选的全部变更及迁移写入口逐项记录于仓库 `docs/testing/explicit-lifecycles-review.json`。原覆盖指纹与 97b7349 的文件逐项相同。批次同步和分片补位属于原任务事务内自动微步；交付阶段绑定原固定材料，未拆分保存/领取/执行许可事务。迁移的计费、修订、容量刷新、归并和证据重置负对照已定位新写入口。原 TLA/CFG 边界、性质与公平性保持；八片四并发、宿主服务生命周期由新增场景和纯模型路径承接，不冒称原两片切片已穷举新队列。完整结果以本轮运行/独立读回记录为准，pending 或 blocked 不推进 syncCommit。

## KEJ-110 自适应交付预算对应

需求 [KEJ-110](https://linear.app/kejunz/issue/KEJ-110) 第3项与 `features/50_adaptive_delivery_revision.feature` BT_F77–BT_F81 是改变旧单次承诺的依据。产品 `src/task/delivery-cycle.ts` 的 deliveryRevisionBudget/read兼容与 beginDeliveryRevision 是唯一额度解释和递增所有者，`src/task/delivery.ts` 的 canReviseDelivery 和 deliveryCheckBudgetProblem 控制生成修订及每次检查；不拆分原 CHECK_RESULT、DELIVER、CONSUME 事务，不新增外部动作。

CheckBudget 从“最大一修订，两候选，2普通+1技术”扩为“最多3修订，4候选，4普通+1技术”。`revisionLimit` 投影 `cycle.revisions.limit ?? 2`；`recordedRevisions` 投影 `cycle.revisions.used ?? 0`；`revisions` 从真实持久 deliveryRevision owner 意图独立计数。`FailedJudgment` 对四项要求只令一项failed；`FailedManyJudgment` 令三项failed；二者都经同一真实 CHECK_RESULT。第一次失败若允许修订，按实际failed数分配2/3；之后固定，不因后续三项失败扩大。当前要求总数四项、普通额度20、checks30、retries1，所以模型关注自身上限，非全系统额度组合。

`BoundedRevisions` 替代旧 `OneRevision`；等式 recordedRevisions=revisions、marker iff revisions>0 和上限2..3均由每边真实投影复验。`BoundedChecks` 仍保护普通与技术请求分开计费，按固定上限动态扩域，不改变 OneTechnicalRetry。新增独立可达性见证 NeverFiveRequests、NeverSecondRevision、NeverThirdRevision、NeverExpandedLimit，旧三请求/重试/unknown/恢复见证保留。新增真实代码负对照遗漏used递增与把limit设4，并保留遗漏revisionUsed marker；每个都必须在Memory/SQLite因BoundedRevisions失败而非因导入或源码hash。

旧快照 `revisionUsed=true` 且无revisions沿用旧一次额度、预算不足不安排修订、机械补交同额度、unverified不改写和停止/迟到结果，由 BT_F77–81 与既有直接场景单独验收；没有把这些加入本次TLC切片。传递源变化需要独立审查及完整运行，不能因只改提示而自动略过hash门禁。原始门禁已运行并因预期源码漂移blocked，证据 `reports/verify-squad-coordination/kej-110-original-drift`；最终成功结果和同步提交在完成后记录。

## KEJ-111 工具失败反馈与分片补齐

受审产品固定为 `c239dd39d86f143a2f435f48590c648b20745b8b`。旧同步清单与可用基线49d2bc0的覆盖字节逐项一致；原样九入口因已确认源码漂移 blocked，具体差异和各路径影响见[逐文件审查](drift-review-kej-111.json)。保留原 Budget/CheckBudget/Shards 及21扩展配置。Shards 只到负责人收到原始结果，尚无补齐声明或发布，所以失败仍未解决，原 `PreserveIncomplete` 继续成立。

### ToolRecovery

Init 经公开 CLAIM 和初始模型 CONSUME 建立一个当前 owner；普通额度5，最多3个Web请求、2条失败反馈，一次安全 RECOVER、分别领取及首请求使用，一次截止/停止边界。新反馈是单个 `engine.send(RECORD_TOOL_FAILURE)` 事务，不收费；后续模型/工具请求仍分别经过原 CONSUME。模型枚举错误请求ID、工具、attempt、fence、重复、无余额、截止后的拒绝。`failures` 投影真实 `Intent.toolRecovery.failures`，`used` 与请求计数独立投影持久usage和CONSUME trace；恢复不重置历史。

`BoundedToolRecovery`、`ToolRecoveryAccounting`、`ToolFailureIdentity`、`StoppedToolRecovery` 分别检查上限、收费/下一请求预留、已消费请求绑定及失效边界。五项独立见证证明首/次反馈、恢复后反馈、预算前沿及截止探针可达。六项真实源码负对照移除上限、重复、请求trace、预留、截止守卫或额外收费，必须在两存储因相应性质失败。公开CONSUME事件没有强制真实适配器的模型回合顺序；本图只验证事件协议和预算，真实HTTP失败转反馈、再选择CLI及SQLite继续由产品场景验收。

### MapRecovery

Init 经公开输入解释、两个成员 CLAIM/CONSUME/结果（一个failed、一个partial）、归并partial和owner领取到达。owner通过 LOCAL_REQUEST/LOCAL_CLAIM/LOCAL_STARTED/LOCAL_RESULT 保存一份合成完整成功CLI来源；不运行实际CLI。图枚举不声明/声明一片/声明两片、独立check领取和CONSUME、全部通过/failed/unverified、缺引文/错引文的一次技术补试、错误revision/attempt、重复/未消费结果、STOP/改目标及一次constructor重开。重开只重连Store，不冒充RECOVER或flush事务。每边从公开前缀重建真实TeamEngine并在Memory/SQLite比较全部变量；选一条最短代表前缀，不证明隐藏历史任意等价。

`NoUnresolvedPublication` 要求两片均声明且独立检查通过才发布；`NoUnverifiedRecovery` 阻止提前resolution；`RecoveryHistoryImmutable` 对原queue失败字段及round.results作完整固定字符串比较；`VerifiedRecoveryEvidence` 独立核对proof中的候选revision、check、轮次、epoch、goal、owner、指定来源及实际exact quote；`RecoveryIsolation` 和 `OutstandingRecoveryDebt` 约束停止/旧目标及未补齐标记。所有原验收条件同时在真实CHECK_RESULT中判断，新增criterion不能替代它们。`RecoveryProgress` 只在可领取check、付费请求及合成通过结果弱公平下到达结算，STOP/换目标可明确终止；不保证模型会作出正确判断。

七项独立可达见证覆盖完整声明/成功发布、部分声明结算、引用补试、重开保存proof、停止及旧目标。五项真实源码负对照分别绕过剩余分片门禁、改写原状态、取消指定来源引用、放过无效来源及检查前写resolution；必须在双存储以目标断言正常失败。另有六项公开前缀探针拒绝failed/truncated/unknown来源、重复声明、错轮次及真正上一epoch的来源。第七项独立评审缺口探针将明确记录的有限review快照输入Store，随后只走公开DELIVER/CHECK_RESULT，检查map补齐不能绕过review.incomplete；其origin明确为 `bounded-snapshot-input`。ReviewQueue单独验证评审生命周期，本轮未声称枚举两者完整组合。

两新增图均枚举完有限域，原版与故障代码使用相同捕获图。读回器强制新模型性质、图/日志/配置、逐边JSONL、新驱动正文及probe来源分类；新增自洽删除驱动正文控制，保留原五项读回控制。完整结果记录在覆盖清单中，只有冻结产品九入口及独立读回成功后推进sync；适配器选择正确替代工具、CLI真实执行与任意正文语义仍属独立产品验收。

## KEJ-113/114：逻辑终止、独立清理与执行恢复

逐文件旧/候选 SHA、可用等价基线、原样四入口 blocked 记录及最终验证状态见 [本轮审查](drift-review-kej-113-114.json)。可用 `15d2714` 与旧 coverage 的全部76项、extensions 的全部76项逐字相同；本轮产品仍为受审 HEAD 加工作区差异，以冻结时保存指纹为准。更新候选 pins 只是执行漂移门禁的准备，不是通过或同步。

原 Budget、CheckBudget、Shards 及其界限、性质、公平性和时限保持。新 acquisition/window/no-start/human/supervisor 事件不在这三个图字母表。原合成目标无明确读取 URL、typed resourceRequirements 或 sourceItems，故取得正文新增前置条件在这些前缀为空；MapRecovery 的旧完整CLI来源/逐字引用门槛保持。ToolRecovery 新增失败事件 at，但仍只保存两次合法反馈、不收费、恢复不清零；故障改坏定位同步到新代码，目标不变。

KEJ-113 明确改变旧 CancelledDiscussion 的成员占用承诺：旧要求未知物理工作阻挡整个成员和显式继续；新要求把未知操作交给独立 cleanup，保留操作身份和实际冲突资源，允许新的纯内容或独立资源工作继续。授权依据为 `features/58_execution_recovery.feature` BT_Y70、任务韧性场景和 `docs/implementation/kej-113-adapter.md` R34，且原用户要求执行失败不能永久卡住总任务。未移交 cleanup 的未知效果仍阻挡继续；旧轮结果不能推进新轮。

因此保留原12域、两成员、单物理操作、两次恢复及一次新邀请，新增 custody（无/待核对/已结算）和 resourceHeld。后者由真实 Store 成功 acquireWorkspace/releaseWorkspace 在提交后记录；回放不会从模型或命令stdout推断锁已持有。STOP/EXHAUSTED 在同一公开事务立即移交物理责任；RECOVER 是独立事务，将运行中操作变为 uncertain，退休安全旧成员及原owner。继续、owner领取、邀请、planner领取、计划、新成员领取、可信原回执仍分别是公共边。模型新增允许“新内容已领取、旧操作仍uncertain、cleanup待核对、实际旧lease仍持有”的路径；goal失效尚无移交时保留原拒绝行为。Reopen 到带cleanup的ended任务可执行一个RECOVER，仍由提交计数断言时钟0/无结果前缀至多一个事务。

`CancelledRetirement`、`UnknownMemberRetention`、`KnownReceiptRetirement`、条件性 `RetirementProgress` 保持。`RoundIsolation` 从“新成员只能在旧成员done后领取”改为“旧逻辑工作done或已交cleanup、无旧普通执行占用”；以新增 `UnknownResourceCustody` 和 `CleanupCustody` 补足真实效果隔离。原“跳过ended恢复”及已知回执退休负控定位新守卫；新增实际过早releaseWorkspace、丢弃cleanup owner两项真实源码负控。四个stop/end物理域新增独立可达见证，确认内容继续路径并非空通过。真实进程、RW计划、隔离能力、prepare租约释放与跨域资源冲突仍由R25/R26模型及真实Runtime验收承接，本旧legacy单lease域不声称证明它们。

对应审查实际发现 frozen/stopped RECOVER 提前返回跳过安全旧成员及owner退休；保留真实公开反例，并由产品owner修复后复验。随后发现邀请和Map容量前置busy仍把cleanup成员算作占用；同样作为产品接线缺口交回修复，未将永远缺员写成模型允许。完整入口、真实负控、原版恢复复验及独立读回结果以本轮审查 validation 为准。

旧式unsafe TOOL没有LOCAL子记录时，Store现在从所有房间持久inflight/uncertain快照形成同事务global物理屏障；可信RECONCILE退休前保留，当前inflight父的合法子frame仍属同一责任边界。Engine新unsafe CLAIM在收费前原子检查资源，不把临时busy变成永久回执。旧有限图没有此unsafe资源申请/核对组合；仅历史unsafe输入探针仍检查不能退休/重放。跨房间实际Engine双存储验证由 `tests/legacy-effects-acceptance.ts` / BT_Z106 承担，未扩大这些TLC域。


KEJ-113/114 最终复验：冻结产品 `36916b5c6e974c11f8e51720189c64facef9269e`，本技能两个完整入口均完成真实源码负对照、原版复验和各自独立读回，结果为 updated。最终原始证据分别为 `reports/kej-113-114-four-formal-36916b5-final-3/coordination`、`reports/kej-113-114-four-formal-36916b5-final-3/coordination-extensions`；汇总与最新独立读回位于 `reports/kej-113-114-four-formal-36916b5-final-3`。精确计数、首轮冗余负控失败与维护理由见[逐文件审查](drift-review-kej-113-114.json)。同步元数据不表示额外完整运行；本技能有限域不证明新宿主、网页、人类门或删除行为的全部组合。


## 共享 Agent 行为规范维护

冻结产品 `4032d88341b75c3b419215b73a63c0830f6f137a` 只新增静态共享提示模块，并在默认适配器的固定检查和普通模型工作 system 消息中各注入一次，替换原 owner/facilitator 短段。逐文件来源、归档依赖和实际运行状态见[本轮审查](drift-review-shared-agent-behavior.json)。旧有限模型、性质、夹具、真实源码负对照和超时保持；九入口全部完整验证和独立读回成功前保留旧 sync。LocalEffects 的真实适配器桥仍使用受控 transport，其通过不代表真实模型服从自然语言规范；新增上下文占用和六角色请求由独立适配器场景验证。


共享规范最终复验：冻结产品 `4032d88341b75c3b419215b73a63c0830f6f137a` 的九入口均完整通过正向、真实源码负对照、原版复验和独立读回，结果为 updated。本技能精确证据路径和保证边界见[本轮审查](drift-review-shared-agent-behavior.json)；仅同步元数据，不冒称额外完整运行。


## LB07 固定核查引用提示的第二阶段审查

冻结产品 `e1c29edbc080b4638b34b9406e4e81b057e20940` 只在 checkMessages 增加一条既有来源目录和可选引用省略规则说明；共享规范、宿主校验和旧有限性质均未改。`4032d883` 的完整证明仅保留为第一阶段历史；本阶段须以新源码重新完成九入口全部正向、真实源码负对照、原版复验和独立读回。逐项差分及阶段状态见[共享规范审查](drift-review-shared-agent-behavior.json)。


LB07 第二阶段最终复验：冻结产品 `e1c29edbc080b4638b34b9406e4e81b057e20940` 的九入口均完整通过正向、真实源码负对照、原版复验和独立读回，结果为 updated。本技能精确证据路径和保证边界见[本轮审查](drift-review-shared-agent-behavior.json)；仅同步元数据，不冒称额外完整运行。

## 排队、独立评审、分片期限与文件交付

本轮从 `3c7cbe0c57cda90deb185ac095fda88c45381fc0` 核对冻结产品差异。该基线与两份清单的原 102 项源码指纹逐项一致。原样运行在 30 项源码漂移处停止。本轮统一核对新字节，保留历史 `syncCommit`。单任务额度、源数据为空的两分片、串行评审、下游核查与取消恢复仍沿用原有限域和代表前缀。并行评审、房间排队和明确文件缺口的直接交付由各自 Gherkin 验收。分片图不枚举新领取时钟的全部边界。新行为与旧有限模型的任意组合未被穷举。

基础回放在同一次真实存储事务之间复用只读快照投影，每次事务结束与重开后重新读取。真实状态转换、断言和两种存储逐边回放仍执行。未优化与优化的 690 条 Budget 观察和前 1,129 条 Shards 观察移除 TLC 内部状态编号后逐条一致。并发环境中双存储 Shards 在原 180 秒完成 2,500 项观察，300 秒完成 2,698 项，360 秒预算内完成全部 2,802 项。完整 Shards 首轮与原版复验分别为 213.472 和 214.500 秒，包含每种存储 1,379 条边和 22 个快照或恢复探针。双存储 CheckBudget 首轮为 171.039 秒，原版复验在 180 秒完成 2,237 条边观察。相同原版 TLC 图与冻结代码在独立 240 秒调用中于 106.930 秒完成每种存储 1,157 条边，独立读取逐条核对图和状态。360 与 240 秒只适用于对应的双存储回放。单存储故障对照的 180 秒及其他 TLA 检查时限保持原配置。

基础验证分别完成三个有限域、所有可达见证、21 项真实源码故障的两种存储回放与全部原版复验。原完整入口因最后一次回放超时保留为 `blocked`，最后一项通过独立记录补足。本轮未重新运行调整时限后的整个基础入口。扩展完整入口于 1,652.813 秒退出零。22 个有限域各完成首轮和复验，每种存储每轮共验证 3,729 条边。73 项可达见证、31 项源代码故障和 7 项证据遗漏对照均按预期被检出，独立读取核对了 1,112 件证据。评审失败对照移到唯一的 `refreshReviewFailures` 调用。两种存储都在 `Claim1 → Fail1` 触发 `PreserveReviewFailure`。

本地精确证据保留于 `/workspace/scratch/squad-coordination-final.LiuYbz`。基础入口 `base-shards-360`、基础最后一步 `restored-checkbudget-240` 和扩展完整入口 `extensions-exact` 各自保留调用与原始文件。扩展生产器携带其运行时的基础回放脚本副本，实际扩展回放和读回使用自己的入口与脚本。

## 首批不变量反例修复

本切片的源码指纹已按基线逐项核对。有限域与新增验收场景的对应见[首批不变量反例修复](../../../../docs/invariant-first-batch-verification.md#既有形式化范围)。

## 规划技能摘要

首轮请求可携带摘要，预算沿用该请求的既有预留。分片、归并与后续请求仍按原规则领取和计费。[本地技能规划摘要的源码对应审查](../../../../docs/implementation/planner-skill-hints.md#形式化模型与源码的对应关系)

## 模型输入缓存

请求先领取额度再进入传输。低命中及缺少用量只影响报告，分片派发、恢复与归并继续沿用既有预算。[逐次缓存测量与源码审查](../../../../docs/state-diagrams.md#执行测量)

## 证据分页与宿主 CLI

连续分页空转发生在同一已领取工作内，收尾结果交给原协调与交付事务。[源码对应审查](../../../../docs/state-diagrams.md#分页与宿主路由的源码对应审查)

定时器读取已提交的任务投影；并行成员未结算时等待事件，任务的额度、领取和并行评审状态仍由原状态机决定。[调度与取证对应审查](../../../../docs/requirements/host-scheduling.md#形式化模型对应)。

目录引用只在任务登记或旧任务首次领取时写入。成员模型调用和物理执行仍由原额度所有者计量。[技能网关对应审查](../../../../docs/requirements/resident-skill-gateway.md#形式化对应)。

## 发现候选和结构化重写

三路发现只读取已发布元数据，重写通过同一工作提交修正记录。每次模型请求仍经过 `CONSUME`，已领取宿主读取到启动时核对普通执行额度。[范围与源码对应](../../../../docs/requirements/verified-host-reads.md#形式化对应核查)

## 空闲成员与意图分片（GA-10、GA-10-V1）

[首轮 CI](https://github.com/kejun/squad/actions/runs/49200267358) 在检查源码对应时阻断。对照 `634b0cc` 至 `e42c2c3`，九份清单的 1,200 个文件项中，每份仅 `src/model-adapter.ts` 变化。差异限于 interpretation 的系统提示。两个数值来自 `prepareInterpretation` 和领取时刷新的只读容量，旧载荷缺字段时省略这句。模型建议可能改变，成员仍由宿主选择。

- Coordination 的 Shards、InputBoundary 与预算模型仍从原事件和资源条件开始。未改容量公式、计划准入、队列、重试次数或归并时机。原有限域不证明模型会选到合适的分片数。
- Handoff、Delivery 的目标版本、结果交接、证据与候选冻结不变。Authority、Local Effects、Host Retry 的领取许可、工具边界、请求计费和未决效果处理不变。
- 保留全部性质、回放、负对照和独立读回，仅同步上述文件指纹。首轮分工由 BT_Q08、BT_Q62、BT_Q83 及[计划样本](../../../../docs/testing/intent-capacity-evaluation/README.md)另验。样本中来源缺失和无效编号仍需单独处理。
