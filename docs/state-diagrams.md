# 分层状态图

## 围绕最终交付的模型交接

图中是现有 taskMachine 意图进入模型适配器后的指令与材料流。状态机负责派发、领取及结果结算，`src/model-adapter.ts` 和 `src/agent-behavior.ts` 负责请求指令。验收 BT_S14、BT_Q57。

```mermaid
flowchart TD
    G[当前用户目标与验收]
    G --> I[输入理解：子目标、预期产物及各片适用的标准]
    I --> P[负责人或协调员：针对当前缺口分派]
    P --> A[分片领取本片标准，直接交回范围内的结果和依据]
    A --> S[普通归并：按最终验收整理证据和缺口]
    A --> H[分层摘要：宿主按短产物结算]
    S --> D[负责人：合成当前目标的交付]
    H --> D
    P --> D
    D --> C[下游检查：沿用提交主笔的标准核对整份候选]
```

流程沿用已持久化并经领取校验的工作。角色提示使用原业务字段表达目标、分工和验收。普通归并收到原分片，分层归并按页交接摘要和直接来源索引。检查依据当前候选与冻结要求判断，补证仍经现有工具许可。迟到结果、停止、目标切换、期限及已保存回执继续通过原转移和校验处理。

BT_S19–BT_S22 对应任务上下文及模型输入的交接。输入理解或阶段分工把相关判据交给分片，主笔工作保存全部当前标准。提交候选时继承提交主笔的标准，检查员按相同标识核对，并可查最初的用户原话。用户改变范围时，新工作按更新后的范围执行。宿主确认只变动摘要时，检查员先把摘要中的数字和事实与定稿对照，再对本版全部标准作出判断。旧工作恢复、失败片汇总和未通过的候选沿用原来的结算路径。

## 上下游最新结论

类型：真实 taskMachine 的交付上下文；所有者 `task/delivery.ts`、`delivery-acceptance.ts`、`task/operations.ts`，BT_H201–H215。沿用现有 running/checking/ended，不新增审核状态。

```mermaid
stateDiagram-v2
    running --> checking: DELIVER [当前领取、合法文件版本、无未决执行] / 保存原始材料与普通检查意图
    checking --> ended: CHECK_RESULT [当前候选与尝试、完整协议、全部通过] / 按最新结论发布
    checking --> ended: CHECK_RESULT [必需凭证仍缺失] / 保存下游修正与缺口，标记部分交付
    checking --> checking: 下游发现问题 / 同一检查员在当前工作调用获准工具并直接修正
    checking --> ended: CHECK_RESULT [修正后当前有效结论通过] / 原子保存并发布修正稿，保留原稿历史
    checking --> ended: CHECK_RESULT [当前结论失败或未核实] / 正文声明缺口并正常交付，不改写检查状态
    checking --> checking: WORK_FAILED [明确结构错误且仍有预算] / 为同一检查保留下一次重写
    checking --> checking: CHECK_RESULT或WORK_FAILED [其他可补试错误且符合既有补试规则] / 保存技术补试
    checking --> ended: CHECK_RESULT或WORK_FAILED [协议补试仍错误] / 明确检查失败，不重复审核
    ended --> waitingAssistance: RETRY_ASSISTANCE [用户明确重试失败或部分协助] / 新执行轮次，保留旧交付及其他结果
```

历史讨论/评审失败、skip 和 sourceItems 声明随材料交接，不在交接处否决下游。可选引用不再触发目录/逐字复审；不能据此伪造真实回执。读取结果选当前候选最新记录。模型请求仍从持久化领取的意图发起；旧目标/候选/尝试、停止、更新中的用户要求、授权和未决物理效果继续隔离。用户明确要求的实际测试及工作区版本校验保留；其失败显式结算。恢复清除旧内容审核指令，不重置预算或绕过人工决定。

BT_F15、BT_F21、BT_F27 复验同一 `checking → ended` 路径：当前完整合法结论中的未通过项全部为 `unverified` 时，也保存逐项结论并在正文声明缺口后正常交付，不按普通讨论或 MapReduce 区分。BT_E128–E129 覆盖必需凭证缺失的交接。候选进入同一次持久化检查，检查员可用获准的工具补证。完整交付前，宿主核对原资源身份、完整性和时效。未补齐时从检查结算为部分交付。协议错误、预算耗尽、停止、迟到和恢复沿用检查边界。

## 子 Agent 直接交付

类型：真实 `taskMachine` 的讨论与交付上下文；所有者 `task/discussion.ts`、`task/map-queue.ts`、`task/delivery.ts`，BT_Q36–Q49。删除旧补救协议，不增加顶层状态或执行器。

```mermaid
stateDiagram-v2
    collecting --> collecting: DISCUSSION_RESULT [当前领取且成功或部分成功] / 保存原状态、正文及产物
    collecting --> collecting: DISCUSSION_RESULT或WORK_FAILED [当前领取且失败或超时] / 保存空交付及独立诊断
    collecting --> summarizing: 分片均结算 / 汇总成功内容和失败状态
    summarizing --> delivered: DISCUSSION_HANDOFF [当前轮次] / 负责人继续普通工作
    delivered --> checking: DELIVER [原任务普通边界满足] / 保存普通检查意图，不申报补救
    checking --> ended: CHECK_RESULT [原任务要求通过] / 普通发布，不登记分片补救证明
    checking --> ended: CHECK_RESULT [原任务仍有缺口] / 正文声明缺口并正常交付，不退回上游
```

旧 `partitionRecoveries`、逐片补救验收项、分片 resolution 及补救错误在恢复边界清除，不生成 I/O。遗留模型字段在模型边界忽略，不触发格式修正。子 Agent 内容不再与来源回执二次核对；原任务的普通检查、外部输入格式、停止、目标与尝试隔离、授权以及实际物理效果结算仍保留。历史补救图仅记录已移除机制，不能作为当前行为要求。

## 模型服务错误的明确决定

类型：真实 `taskMachine` 及其既有人类门上下文；所有者 `task/resilience.ts`，BT_Y168–Y172。模型 I/O 由已领取工作发起，拒绝响应经脱敏后回传 `WORK_FAILED`，不增加执行器或父状态。

```mermaid
stateDiagram-v2
    running --> waitingHuman: WORK_FAILED [不可重试的模型4xx] / 释放失败工作、保存错误及skip/stop门
    coordinating --> waitingHuman: WORK_FAILED [分片模型4xx] / 保存原分片错误门、不自动重试
    checking --> waitingHuman: WORK_FAILED [检查模型4xx] / 保留未核验成果及错误门
    waitingHuman --> waitingHuman: RECOVER或关闭浮层或其他分片失败 / 保留每项明确决定
    waitingHuman --> running: HUMAN_GATE_DECISION [skip且有剩余分片且无其他门] / 省略指定分片、继续剩余工作
    waitingHuman --> ended: HUMAN_GATE_DECISION [skip且无可继续工作] / 冻结不完整成果
    waitingHuman --> ended: HUMAN_GATE_DECISION [stop] / 停止整个任务并保留成果
```

400、401、403、404、422 及上下文越界沿用这一决定流程。408、429、5xx 保持原网络重试语义；窗口到期仍走续窗门。错误浮层只投影已保存的错误消息和两项操作，不要求输入文本。多个并发错误分别保留门，跳过一项不取消其他未答门；迟到、旧轮次、已停止或已删除任务沿用现有事件守卫。

## 归档会话强制删除

类型：真实 XState 独立删除生命周期；所有者 `roomDeletionMachine`，验收 BT_Y162–Y167。`force && dataErased` 是 HTTP/列表的已删除事实，`deleted` 表示后台运行文件也清理完毕。新请求无需二次确认或核对旧操作，旧作业可直接升级。

```mermaid
stateDiagram-v2
    idle --> deleting: REQUEST [授权且仍归档且force] / 保存所属资源身份和eraseData意图
    waiting --> deleting: REQUEST [旧作业升级force] / 作废旧领取、保存eraseData意图
    deleting --> preparing: DATA_ERASED [当前领取且force] / 原子释放所属锁、清业务表、保存prepare意图
    preparing --> waiting: PREPARED [已知执行尚未退出] / 保存自动重试时间
    preparing --> deleting: PREPARED [范围明确] / 保存文件清理意图、不等待外部效果核对
    deleting --> deleting: ASSET_REMOVED [当前领取且目标路径] / 保存进度
    deleting --> paused: FAILED / 保存后台余项及重试时间、会话仍已删除
    paused --> preparing: TICK或RECOVER [到期] / 自动续办
    deleting --> deleted: VERIFIED [数据及所属文件已移除] / 压缩无正文墓碑
```

所有 I/O 消费已持久化并领取的意图。目标仍须归档且请求来源有效，旧版本号不阻止仍归档的目标删除。终止已知运行器；未知外部效果不再核对，也不伪造结算。只清理目标命名空间和已归属 session；删除链接本身，不跟随链接目标。后台技术失败、重启、迟到回调不得使会话重新出现。旧安全删除图仅描述兼容快照，不再是新请求的用户流程。

## 跨会话资源等待

BT_Y120 为协调者的全局只读执行投影：WebService 按持久状态读取所有会话/任务/成员、真实操作启动、租约持有与等待依赖、待授权与未决核对、原窗口；WorkRunner 提供实时观察 getter，模型适配器在每次实际协调请求前重新读取。沿用已有协调意图的领取和协议，观察不产生新事件、授权或 I/O 调度；复验 BT_Y114 既有模型路径作为接线前门槛，不新增虚构 XState 状态。

BT_Y119 的非当前归档会话删除采用强制删除流程：HTTP 在数据删除事务提交后返回 DeletedRoom，立即移除目标；后台文件清理不弹核对框，切群及迟到响应不能清除另一会话的草稿。旧安全删除图仅供已持久作业兼容恢复。

BT_Y118 组合验收八份登录资料、四成员读取失败后的四条 CLI 等待；只有实际正文回执可满足资料获取。所有成员都资源等待时，监督仍识别资源阻塞，UI 在当前会话显示原操作核对；原窗口有界；窗口到期后等待明确续窗时，取消排队操作不会结算原冲突租约，当前会话仍保留实际旧操作核对入口，不能把等待续窗或后续 partial 当作已满足及时提示。

BT_Y117 的释放还覆盖归档删除准备中的 `LOCAL_RECONCILE`；与人类确认、后台核对共用通知。跨会话投影只观察当前目标的实际等待依赖；旧依赖被目标修改取消后不继续弹到新目标，停止/到期的最近任务保留原未决效果核对入口。

类型：真实 taskMachine 的本地操作上下文生命周期与 UI 投影；所有者为 `src/local-operation.ts`、`src/task/actions.ts`、`src/task/resilience.ts`，跨会话租约观察由 Store/Engine/WebService 负责。验收 BT_Y114–BT_Y117，不增加顶层状态。

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> resourceWaiting: LOCAL_CLAIM [真实租约冲突] / 保存尚未启动的等待事实并返回 WORKSPACE_BUSY
    resourceWaiting --> resourceWaiting: SUPERVISE [原窗口内] / 显示资源等待，不计有效执行，不消耗修复
    resourceWaiting --> claimed: LOCAL_CLAIM [全部租约可用且身份仍有效] / 清除等待事实并领取
    queued --> claimed: LOCAL_CLAIM [租约可用且身份有效] / 领取
    claimed --> awaitingApproval: LOCAL_APPROVAL_REQUIRED [host 且需明确批准] / 保存精确计划并释放准备锁
    awaitingApproval --> queued: LOCAL_APPROVAL_DECISION [精确批准] / 原流程重新领取
    resourceWaiting --> cancelled: STOP / 取消尚未启动操作，旧未知效果与其锁保留
    resourceWaiting --> cancelled: SUPERVISE [原窗口耗尽] / 保存WINDOW_EXPIRED并请求newWindow；保留真实旧效果核对入口
```

`resourceWaiting` 为 queued 操作的持久等待事实，不是新 XState 节点。当前会话按真实冲突租约显示旧操作的来源会话/任务/工作/操作及核对入口；兼容读和无关资源不展示。界面只读租约，不能授权或解锁。等待续窗时，同一窗口与当前目标的已取消等待仍可解释实际冲突；明确续窗后不把旧取消项当成新的排队命令，目标变更也不能沿用旧等待。原操作经精确摘要核对或可信后台回执结算后才释放其租约，并通知 workspace 及 typed resources 等待者。多个阻塞者须全部结算，新 host 命令随后提出自己的授权，批准前不启动。普通资源竞争只显示等待，不能伪造待核对事项；重启按持久操作及现存租约重建。

设计依据见 [XState 八条原则](xstate-design.md)，真实任务主阶段见 [README](../README.md#状态模型)。任务阶段与执行子 actor 的组合见[多 actor 设计](task-actors.md)，外部执行继续遵守持久意图、领取和启动许可边界。

任务阶段、预算和结果交接由根 actor 拥有；每次执行尝试的启动、取消和结算由子 actor 拥有。BT_N06–BT_N15 对应[真实 actor 树与执行状态图](task-actors.md)，在一个存储事务内保存父子快照。此前 BT_N01–BT_N05 的[模块拆分](task-machine-refactor.md#模型组合图)保留为历史记录，既有业务约束继续有效。

| 层次 | 状态所有者与事实来源 | 读图方式 |
| --- | --- | --- |
| 真实 XState | `taskMachine`、`executionMachine`、`roomMachine`、两个 Inspector 模型 | 与源码节点、守卫和事件对应；业务 ended 不等于 final |
| 任务上下文 | `src/types.ts` 的枚举、`src/task.machine.ts` 的纯更新 | 是主任务拥有的持久化子生命周期，不是已启动的 actor |
| 执行与适配器 | `TeamEngine` / `WorkRunner` / 适配器与宿主 | 意图状态单独画；校验、HTTP、存储步骤使用 flowchart |
| 网页与观察 | React 状态、派生条件、本地纯布局和观察模型 | 明确 UI 投影与真实模型，布局和视觉约定分开 |

箭头按 `事件 [守卫] / 纯更新或保存意图` 阅读。同一事件的分支以源码顺序为准；真实机器的无 target 更新会标明“无target”，图上的回环不代表重新进入。流程节点不承诺可持久化或恢复。

- [任务拥有的上下文生命周期](#任务拥有的上下文生命周期)：输入、协助、评审、讨论、交付。
- [执行与适配器边界](#执行与适配器边界)：持久意图、本地操作、模型修正、网页工具和宿主。
- [房间与可信命令](#房间与可信命令)：路由、历史与归档。
- [网页与观察](#网页与观察)：群聊、导出、面板、调试和 Inspector。
- [验证模型与文档](#验证模型与文档)：模型回归、文档核对与验收报告边界。
- [KEJ-107/108 组合验证](#kej-107108-组合验证补充)：17 项的所有者、现有模型、有限抽象与宿主接线。
- [持续推进与安全删除](#持续推进与安全删除kej-113114)：KEJ-113/114 的处理窗口、人类门、取得凭证、失败重评与独立清理/删除责任。

## 事务与外部执行的共同边界

### 效果后宿主崩溃（KEJ-103）

图型：宿主恢复处理流程；所有者：`LocalRuntime / CliJournal / WebService`，业务决策仍属于真实 `taskMachine`。验收：BT_L06、BT_L14，模型边界复验 BT_L73、BT_L74；不引入新 XState 状态。

```mermaid
flowchart LR
    Claimed[持久化领取及租约] -->|LOCAL_STARTED / 执行隔离 CLI| Effect[不可幂等效果已落地]
    Effect -->|宿主 SIGKILL / 日志仅有启动记录| Unknown[恢复为 uncertain]
    Effect -->|日志回执 fsync / 任务回执未提交时 SIGKILL| Known[恢复读取同一会话回执]
    Unknown -->|RECOVER / 保留未知效果和租约| Unknown
    Unknown -->|匹配且已退出的可信摘要核对 / LOCAL_RECONCILE| Settled[结算原操作及租约]
    Known -->|LOCAL_RECONCILE / 保存检查点且不执行 CLI| Settled
    Settled -->|原任务仍有效 / 领取父工作| Resume[携带原回执续办]
    Settled -->|STOP 已保存 / 拒绝迟到发布| Stopped[保持停止且无候选]
```

父进程仅在真实 CLI 已写入隔离追加账本且退出后，于 `CliJournal.write(settled)` 前或该调用 fsync 返回后收到屏障，再 SIGKILL 宿主；不以 close/reopen 或抛异常模拟进程丢失。未知效果反复启动服务不能重新执行命令、释放租约或启动模型。匹配的公开宿主 `reviewOperation → acknowledgeOperation → LOCAL_RECONCILE` 接口结算；停止和迟到回执沿用现有模型守卫。测试在真实文件、SQLite 和实际进程边界执行，受控 CLI 后端不声称 OS 沙箱隔离或供应商恰好一次。

**图型：处理流程；所有者：`TeamEngine` / 持久存储 / `WorkRunner`。**

```mermaid
flowchart LR
    U["可信用户命令或已校验执行结果"] --> E["事务内纯状态转换"]
    E --> P["原子保存状态、意图与回执"]
    P -->|提交成功| C["WorkRunner 领取已保存意图"]
    P -->|提交失败| F["回滚且阻止后续派发"]
    C --> A{"CLAIM及请求授权通过并提交"}
    A -->|是| I["适配器执行模型或工具 I/O"]
    A -->|否| N["不发 I/O，保留拒绝或结算结果"]
    I --> V["校验身份、版本、期限及结果协议"]
    V --> E
```

| 横切边界 | 各图共同遵守的契约 |
| --- | --- |
| 预算与权限 | 首次 CLAIM 预占所属 bucket，额外请求先 CONSUME；评审/讨论及续办保留额度同样校验；拒绝后不得发 I/O |
| 停止 | 先保存取消意图，再由执行器传递 AbortSignal/取消；发出取消与实际结算分开，物理操作未知时保留锁与 uncertain |
| 失败与重试 | 有限重试共享原预算和期限规则；协议修正不放宽输出校验，存储失败后停止派发 |
| 身份与迟到 | 事件绑定工作、attempt/session、epoch/goalVersion及适用的讨论/评审 ID；旧结果只可结算自己的旧操作 |
| 重复与交接 | 命令回执、结果消费和后继意图在事务内去重；临时拒绝不把未消费结果永久封死 |
| 重启恢复 | 先校验配置、成员、权限、模型绑定和物理会话；已结算不重放，安全未完成操作可再领取，未知写入先核对 |
| 观察与 UI | 只观察提交后的状态；日志、历史、引用、工具输出和 Bot 发言不获得调度权限 |

### SQLite 写事务的进程丢失边界（KEJ-104）

**图型：持久存储处理流程；所有者：`SqliteStore.transact` / `TeamEngine.send`。验收：BT_A66，承接 BT_A03/A36 与 BT_C02 的提交、去重和版本隔离边界。**

```mermaid
flowchart LR
    B["可信 DELIVER 或 LOCAL_CLAIM"] -->|"BEGIN IMMEDIATE / 读取当前快照"| T["同一写事务"]
    T -->|"事件 [身份、版本、权限有效] / 更新纯模型"| W["写快照、请求回执及适用租约"]
    W -->|"宿主 SIGKILL [COMMIT 前] / 无显式回滚"| U["SQLite 重开仅见原提交"]
    W -->|"COMMIT / 三类记录一起可见"| C["完整提交"]
    C -->|"宿主 SIGKILL [响应前] / 保留提交"| R["SQLite 重开保留原结果"]
    U -->|"相同请求 / 安全提交一次"| C
    R -->|"相同请求 [回执匹配] / 返回原结果"| R
```

该验证只补实际进程与 SQLite 接线证据，不改变 `taskMachine` 的 `DELIVER → checking`、`LOCAL_REQUEST → LOCAL_CLAIM` 或停止/版本守卫。实现前复验既有真实 XState core 与 delivery 纯模型门槛，模型不添加文件或进程操作。任何模型或工具 I/O 仍须在意图及领取事务提交后才由执行器启动；COMMIT 前宿主丢失不能凭未提交快照派发、发布候选或留下工作区锁。COMMIT 后重复请求只返回保存回执，不重建候选、不重新领取或消耗额度。

屏障仅存在于测试子进程：包装公开 `node:sqlite` 语句，在生产 `SqliteStore` 已完成真实写入后阻塞，父进程向自己拥有的进程组发送 SIGKILL。未调用 `close`、抛异常或显式 ROLLBACK。故障证据包含精确屏障、PID/退出信号、三表记录和清理结果。负对照仅在隔离子进程把回执提前提交，使跨记录原子性断言必须失败。此范围不证明硬件断电、磁盘损坏或外部效果恰好一次，也不执行 Pi Durable 的 BT_D06。

## 任务拥有的上下文生命周期

### 输入意图解析

对应 BT_I01–BT_I29。保留原执行内核，以 [Zod 运行时契约](https://zod.dev/basics)校验规则与模型结果；按 [XState 持久化](https://stately.ai/docs/persistence)的快照边界保存解析工作。结构化生成仍需宿主校验，参考 [AI SDK 结构化数据说明](https://ai-sdk.dev/docs/ai-sdk-core/generating-structured-data)，不引入该 SDK。项目继续固定 XState 5，不升级执行框架。

**图型：上下文生命周期；所有者：`taskMachine / InputAnalysis.status`。**

```mermaid
stateDiagram-v2
    [*] --> pending: recordInput [source为model] / 保存原文与版本
    [*] --> resolved: recordInput [source为rule] / 保存规则解析
    pending --> inflight: CLAIM [claimInterpretation] / 预占ordinary
    inflight --> resolved: INTERPRETATION_RESULT [valid且无clarification] / 保存spec及可选关键结果
    inflight --> clarification: INTERPRETATION_RESULT [interpretationClarifies] / 保存问题
    clarification --> cancelled: HUMAN_DECISION 或 HUMAN_GATE_DECISION [当前澄清答复] / 旧解析被替代 同版本保存新的 supplement
    inflight --> pending: WORK_FAILED [retryable] / 保留已用预算
    inflight --> pending: RECOVER [安全重放] / 等待重新领取
    inflight --> failed: WORK_FAILED [不可重试] / 保存错误
    clarification --> pending: CONTINUE [valid且为当前目标] / 新epoch重试
    failed --> pending: CONTINUE [valid且为当前目标] / 新epoch重试
    cancelled --> pending: CONTINUE [仍需解析且非被替代输入] / 重新核对
```

STOP 或目标变化把未完成解析记录置 `cancelled`；新输入有自己的记录，不把旧已解析记录重置。resolved 后的规划与执行是任务阶段和意图变化，不是 `InputAnalysis.status` 的额外枚举值。

当前有 interpreting 顶层状态、interpretation 操作种类、INTERPRETATION_RESULT 事件和可选 inputAnalyses 上下文。旧快照缺少该字段视为空，不强制迁移。每条记录保留输入 ID、原文、可信动作、来源、状态、epoch、goalVersion、解析结果与工作 ID；工作沿用 pending/inflight/done/cancelled、deadline、模型绑定、requestCount 和既有回执。所有模型 I/O 均在已提交并领取的操作上发起，解析禁用技能与网页工具，不获得新的调度权限。

规则只匹配直接输入的完整停止、继续和重试命令，点名只接受配置中的成员。引用、代码、否定句、历史和 Bot 内容不触发控制命令。模型仅解释 request/supplement/decision/review 中已由可信入口确定的动作，不能返回 stop/continue/retry、修改负责人或扩大直接用户指定的评审范围。Zod 契约严格拒绝额外字段；动作须与解析输入一致；每个引用须同时匹配实际提供的类型、ID 和 taskId。低置信度必须带澄清问题。原始 Goal、显式约束及完整消息始终独立保留，不能被模型摘要替换。

复杂补充先持久化为待应用输入，到没有在途工作且协助结果已消费的安全边界再解析；解析优先于后继负责人和旧交付检查，未解析或需澄清时不得发布完成结果。所有待解析输入处理完后，按原 review 队列或负责人流程继续，全部角色收到同一组已校验意图及原始输入。澄清和最终失败进入 waitingHuman，不执行猜测结果；用户补充或明确继续后重试未完成解析。

首次解析领取扣 ordinary，后续请求及格式修正继续通过 CONSUME 与 REGENERATE_MODEL_OUTPUT，重试共享 usage.retries；额度不足不得请求。STOP 保存取消意图并经原 AbortSignal 传递；停止、过期工作、epoch/goalVersion 不一致、已结算或重复结果都不能调度后继工作。目标改变取消旧解析；重启只恢复安全未完成工作，并重新检查模型绑定、配置和预算，已提交结果不重放。事务失败同时回滚输入、解析、后继操作和回执，并阻止本引擎继续请求。网页投影 interpreting 和 inputAnalyses，过程记录显示真实解析请求与结果，不展示隐藏推理。

当前产物与黑板正文同引用目录一起提供给解析模型，避免只有 ID 而缺少指代依据。自定义执行器即使绕过适配器仍须经状态机复核，非法当前结果进入 waitingHuman；未关联已领取解析工作的伪造事件不能改变阶段，迟到结果只结算自己的旧工作。澄清或失败后 CONTINUE 先重建解析操作，不直接安排负责人。解析期间追加的输入按顺序解释，全部完成后再规划；旧结果不得抢先发布。明确控制消息也随 STOP、CONTINUE 或 RETRY_ASSISTANCE 保存原文和回执。

网页等待用户时自动附加的 decision 分类不能盖过完整的直接停止或继续命令；显式 new、retry 等专用入口仍保留原语义。即使补充走规则路径，CHECK_RESULT 也不能在存在未应用输入时发布完成，必须先回到原安全边界应用补充。

BT_Q66–Q70：普通聊天框携带展示中的澄清 ID，过时 ID 由任务模型拒绝。带澄清 ID 的完整控制命令在同一事务中先过该守卫，再按既有控制权限处理。当前开放的任务级澄清，经 `HUMAN_DECISION`（无明确评审目标）或澄清卡 `HUMAN_GATE_DECISION(reply)`，在同一处理逻辑下保留目标版本、原目标和用户原文，保存新的 `supplement`。理解意图携带该答复对应的问题和原始目标供模型应用明确确认的条件。其他用户决定继续走既有决策路径，明确的成员评审仍由可信输入决定目标。

BT_I31 通过 `INTERPRETATION_RESULT` 保存逐项有序的 `intentDetails.actions`。后序动作在对象中保留所需前序产物。未知判定规则保持待确认，可先完成的前置工作及条件性输出经 `resolved` 交给负责人。缺失必要前提且无法有用推进时走 `clarification`，由既有澄清栅栏管理。

BT_I32 通过同一 `INTERPRETATION_RESULT` 保存 `intentDetails.participants`，直接指派的角色称谓与名称和点名同样进入该字段。没有直接指派时保存空数组。适配器的首轮及格式修正指令说明，参与者、动作和确认条件属于 `spec.intentDetails`，`spec.collaboration` 仅含模式和理由。字段放错位置沿既有校验进入格式修正，实际工作和成员权限仍由可信命令与任务模型确定。

BT_I33 沿用同一输入解析请求和 `INTERPRETATION_RESULT` 转移。可调整的默认偏好作为规划假设，预算分档依用户原始要求和关键约束确定。补充输入仅更新用户实际追加的要求。适配器指引适用于初次解析和后续补充。

已标为可选的建议属于辅助规划。发布核检用原始输入确认判据是否覆盖实际要求，所选方案之外的可选内容由发布后评分评价。判据身份、独立核检和发布版本围栏沿用既有协议。

BT_I25–BT_I29：已开启并配置模型且普通额度至少有两次时，未点名成员、只提交消息正文的新任务走同一个 pending → inflight → resolved 路径，含关键结果修订的补充走既有安全边界。解析用 objective 作为最终目标，可同时保存关键结果和独立分工。省略可选关键结果符合原契约。若模型提供了无效关键结果，适配器使用既有可用额度要求重写。有效结果随当前目标版本交接，同版本以最近一次有效修订为准。缺少分片时续办给主笔，合法分片由宿主按已保存的容量与原队列派发。指导性关键结果不进入冻结判据、普通网页快照、执行记录和详情导出。此处复验 BT_I16 的真实任务路径，网页投影不参与状态转移。兼容旧任务及现有额度、停机、超时、重试和澄清机制。

### 协助重试与结果交接

对应 BT_H10–BT_H20、BT_U16；复用 running、waitingAssistance、waitingHuman、ended 顶层状态。以下为协助上下文及提交边界。原负责人保持任务所有权；网页仅提交命令，不直接调用成员。

**图型：上下文生命周期；所有者：`taskMachine / Assistance.status`。**

```mermaid
stateDiagram-v2
    [*] --> pending: HELP [valid] / 保存固定身份的问题
    pending --> running: CLAIM [claimHelp] / 预占ordinary
    running --> answered: RECORD_RESULT [valid] / 保存未消费结果
    answered --> success: HELP_RESULT [valid且status为success] / consumed设为true
    answered --> partial: HELP_RESULT [valid且status为partial] / consumed设为true
    answered --> failed: HELP_RESULT [valid且status为failed] / consumed设为true
    answered --> timeout: HELP_RESULT [valid且status为timeout] / consumed设为true
    running --> failed: WORK_FAILED [不可重试且结果确定] / 结算失败并交回负责人
    pending --> cancelled: STOP或目标变更 / 取消当前记录
```

**图型：处理流程；所有者：`taskMachine` 的 `RETRY_ASSISTANCE` / `acceptHelpResult`。**

```mermaid
flowchart TD
    R["明确重试原 requestId"] --> G{"权限、目标版本、在途、未知结果与额度允许"}
    G -->|否| N["拒绝并保留原记录"]
    G -->|是| S{"有已保存的有效结果"}
    S -->|是| C["消费原结果，原子安排一次后继"]
    S -->|否| P["保留旧尝试，创建新 pending 记录与意图，retryOf 关联旧 ID"]
```

`pending / running / answered` 在 STOP 或目标变更时成为 `cancelled`；已答结果的 `RecordedResult.consumed` 单独记录是否消费。上图只画执行器常用的“先保存再消费”路径，受信任的有效 HELP_RESULT 也可直接结算允许的原记录。重试的新记录不是旧记录的回跳，`settled / interrupted / archived` 不是 Assistance.status 枚举值。

- 未结算的协助及有效待消费结果阻止用户补充抢先触发 BOUNDARY。读取和消费结果使用同一事务；普通结果消费、输入应用、负责人意图和“结果已交给负责人”的提示一起持久化。临时状态不允许消费时保留结果，不写永久拒绝回执；只有已停止、版本过期、已结算或重复结果可归档。
- 手动重试创建新协助 ID 和独立执行意图，记录 `retryOf`、原负责人和所需权限；保留失败记录，消耗重试及求助额度，并为负责人保留一次普通请求。核查额外请求、自动重试和恢复领取都不能使用该保留额度，触限按失败结算并交回负责人。停止或结束的任务在明确重试时才开启新 epoch；目标版本变化拒绝沿用旧问题。未结算的外部请求必须先结算，不能并发重放。
- 成员评审重试保留同轮其他成员结果，只重试选中成员；结果返回后接续未完成队列或负责人汇总，并重新计算失败缺口。属于旧评审轮次的协助不能用于恢复当前评审。
- WorkRunner 只执行通过 CLAIM 的持久化意图；重试与结果交接均由 XState 产生。失败和超时仍回到原负责人；停止、旧请求迟到及重复提交不能产生额外推进。

**图型：UI 投影；所有者：`网页协助重试入口及服务器快照`。**

```mermaid
stateDiagram-v2
    [*] --> available: 快照提供可重试协助
    available --> submitting: 点击原协助重试 / taskId + requestId
    submitting --> available: 请求拒绝 / 显示具体原因
    submitting --> waiting: 保存成功 / 等待成员结果
    waiting --> resumed: 结果已交接 / 展示负责人续办提示
    available --> disabled: 在途、断线、过期或预算不足
    disabled --> available: 快照更新且守卫允许
```

“B 重试”只解析直接用户的完整重试指令；引用、历史、模型输出和任意包含该词的句子均不获得重试权限。路由保留原协助的成员身份，成员撤销后仍识别命令并由权限守卫拒绝。只有一个候选时提交同一命令；多个候选或没有候选时给出明确原因，用户可使用关联原协助的入口。事务保存失败回滚消息、意图和回执，禁止宣称重试成功或发起外部操作。

### 成员评审

对应 `TaskContext.review.status`。目标成员只由直接用户请求确定，促进者不能替换名单，也不能用 continue、assist、replan 或 finish 跳过待组织的评审。

**图型：上下文生命周期；所有者：`taskMachine / TaskContext.review.status`。并行等待与换轮验收：BT_G23–G29。**

```mermaid
stateDiagram-v2
    [*] --> pending: 直接用户请求评审 / 固定成员与轮次版本
    pending --> pending: 关键材料缺失或判断无效 / 等待用户后重组
    pending --> reviewing: COORDINATE review / 按固定名单并行派发独立评审，或派发依赖顺序的首位成员
    pending --> summarizing: COORDINATE review / 无可派发成员
    reviewing --> reviewing: 成员结果保存并消费 / 等待其他独立成员或派发下一位有依赖的成员
    reviewing --> reviewing: 明确跳过独立成员的未启动权限申请 / 记录缺口并继续其余成员
    reviewing --> reviewing: RECORD_RESULT [同轮成员等待模型故障决定且结果有效] / 保存意见，等用户决定
    reviewing --> reviewing: HUMAN_GATE_DECISION [跳过失败成员且仍有意见待结算] / 记缺口
    reviewing --> reviewing: 安全重启 / 接续未消费结果和剩余队列
    reviewing --> summarizing: 全部收齐或派发达到额度边界 [人工门均已处理] / 安排一次汇总
    reviewing --> summarizing: 后续请求或恢复领取触及汇总保留额度 / 记录失败
    summarizing --> complete: 负责人汇总并经检查 / 记录实际完成结果
    summarizing --> summarizing: 检查有缺口且可修正 / 促进者协调修正
    reviewing --> pending: USER_INPUT [替换评审要求] / 撤销未领取的旧协助
    pending --> pending: RECORD_RESULT [旧轮评审等待模型故障决定，已领取的同轮结果有效] / 保存意见供新轮组织
    summarizing --> pending: 用户补充在安全边界生效 / 重组
    pending --> cancelled: STOP
    reviewing --> cancelled: STOP
    summarizing --> cancelled: STOP
    cancelled --> pending: 明确 CONTINUE / 新 epoch
    complete --> pending: 未完成项经明确 CONTINUE 重试 / 新 epoch
```

- `complete` 表示评审轮次结算，任务是否成功仍以 `outcome` 为准；成员失败、超时或队列未收齐会标记缺口，最终为 partial。
- 评审组织与收集阶段必须保留一次普通请求供负责人汇总。首次领取、额外模型请求、技能搜索、重试与恢复重新领取都检查这条限制；首次模型请求已由领取预占，不重复扣款。触及保留额度的成员操作按失败结算，推进汇总，不能直接耗尽该额度或继续重试。
- 独立成员使用同一评审问题、材料和目标版本，互相之间没有结算依赖。任务阶段在这些成员独立结算期间保持等待协助，最后一次消费才安排一次负责人汇总。顺序评审在前一项结算后派发下一位，并携带已有意见。旧快照中已保存的顺序评审按原队列继续。
- 用户更新评审要求时撤销从未领取的旧协助，保留已领取工作的结算及已保存意见。没有已开始的工作需要结算时，同次输入即可进入新轮组织阶段。
- 独立成员的模型服务故障开启任务人工门。其他已开始成员的有效结果可以入库，消费与汇总在人工门解除后继续。如果已经替换要求，旧轮意见结算后用作新轮组织的上下文。明确跳过只结算对应失败成员，明确停止沿用停止路径。
- 完成检查使用独立 checks 额度；若用户配置的总额度连组织和汇总都不足，或停止、故障、检查额度不足，则可直接结束或等待用户，不能承诺完成汇总。
- 结果必须先 RECORD_RESULT 持久化，再以 HELP_RESULT 消费；结果 ID 防止重复消费，epoch/goalVersion 隔离迟到结果。用户补充在 HELP_RESULT 消费边界应用，已保存的成员意见保留为重新组织的上下文。配置撤销成员或权限时暂停恢复。初次评审直接进入组织阶段，避免负责人先回答一次才拉人。

### 工作期间的后台讨论

对应 BT_T01–BT_T17。沿用任务顶层状态，在 src/task.machine.ts 增加持久化 discussion 上下文和带 discussionId 的操作；主工作与讨论分别推进，讨论不能变更负责人或主目标。需求依据和替代方案见 [评估](background-discussion.md)。

**图型：上下文生命周期；所有者：`taskMachine / TaskContext.discussion.status`。**

```mermaid
stateDiagram-v2
    [*] --> planning: 直接邀请 [成员与预留预算允许] / 保存讨论轮次
    [*] --> delivered: 直接邀请 [无法安排] / 保存跳过原因
    planning --> collecting: DISCUSSION_PLAN [valid] / 保存成员意图
    collecting --> collecting: DISCUSSION_RESULT [valid] / 保存成员意见
    collecting --> summarizing: DISCUSSION_RESULT或WORK_FAILED [全部成员结算] / 保存汇总意图
    summarizing --> ready: DISCUSSION_RESULT [valid] / 保存汇总与来源
    planning --> ready: WORK_FAILED [不能重试] / 保存失败交接
    summarizing --> ready: WORK_FAILED [不能重试] / 保留原始意见
    ready --> delivered: always [discussionHandoffReady] / handoffDiscussion
    planning --> cancelled: STOP或目标变更 / 取消当前轮次
```

`planning / collecting / summarizing / ready` 在 STOP 或目标版本改变时统一变为 `cancelled`；等待用户、主请求未结算或仍有待应用输入时，ready 保持不交接。它与主阶段可同时推进，但不是已实现的 XState parallel 或子 actor。

每次外部请求都先保存意图，再经 CLAIM 检查轮次、epoch、goalVersion、期限、成员互斥和预算，之后 CONSUME 才调用适配器。成员复用 assistance 协议但不进入主流程单一 assists 等待关系；协调员安排复用 facilitator 协议，汇总使用 discussionSummary 的只读 answer 协议。结果携带已领取 workId 与 discussionId，保存原文、报告、状态和下一步意图同事务提交，重复或旧结果拒绝。讨论无权重新邀请、修改目标、发起嵌套协助或提前发布最终交付。

主流程 running 的 DELIVER 在讨论尚未交接时只保存候选草稿，不进入 checking；其他需要负责人接续的结果也等待讨论。ready 且无主请求、无未结算主协助和待解析输入时交接一次，恢复原 running 工作，最后沿用 checking。等待用户不会被后台结果擅自解除。讨论失败和跳过原因进入交接，最终交付如实标为部分完成。

主请求在讨论期间报告 BLOCKED 或达到重复失败阈值时，保持 running 并保存阻塞原因和延后协调标记，等待正在收集的新依据；不另发可能提前结束任务的监督请求。讨论交接清除延后协调标记，将原阻塞与意见一起交给负责人。

取消、结束与硬约束变化覆盖全部操作，普通主工作切换只取消主操作。重启重新校验成员、权限、版本和模型绑定，仅恢复未完成安全意图；已提交意见不重放。网页执行器按具体工作启动有界异步请求，不再按整个群阻塞；调度资格始终来自状态机和事务领取，宿主不自行选择成员或修改讨论状态。

宿主中的在途工作以群 ID 与工作 ID 共同标识，避免不同群的相同输入编号互相阻塞。没有成功领取或消费结果时让出执行，等待已有请求结算、下一条命令或定时检查，不递归空转领取。宿主或存储故障暂停该群本进程中的后续派发，沿用 waitingHuman 与存储故障保护；这些是执行器互斥与生命周期规则，不新增业务 XState 状态。

讨论结果的拒绝边界对应 BT_V14：缺少 fence、错误讨论轮次、过期版本或将讨论结果关联到主工作时，只保存拒绝记录，不能结算当前有效在途工作。只有工作 ID、讨论轮次和工作自身版本边界完整匹配的真实完成事件，才可结算该工作；当前轮次内的协议错误按原失败分支结算，旧轮次的有效迟到完成只结算自身并留存历史。

**图型：结果处理流程；所有者：`WorkRunner / taskMachine`。**

```mermaid
flowchart TD
    R["收到讨论结果"] --> I{"工作身份与版本是否匹配"}
    I -->|缺失或不匹配| N["拒绝事件，保留当前有效在途工作"]
    I -->|当前工作| P{"角色协议是否有效"}
    P -->|是| A["保存结果并推进讨论上下文"]
    P -->|否| F["WORK_FAILED：结算当前工作"]
    I -->|匹配旧工作| L["只结算旧工作并保留历史，不推进新轮次"]
```

### 简短结果与产物发布

对应 BT_A01–BT_A11。复用 running、waitingAssistance、checking、ended 和既有操作状态；摘要、报告和引用是同一结果的上下文，不增加顶层状态。新增行为先经以下结果事件事务，再由网页展示。

**图型：事务处理流程；所有者：`taskMachine / TeamEngine`。**

```mermaid
flowchart TD
    R["DELIVER 或 RECORD_RESULT"] --> V{"身份、版本、当前阶段与草稿有效"}
    V -->|否| N["拒绝或只结算旧工作，不创建产物"]
    V -->|是| T["同一事务保存全文、摘要、产物和后继意图"]
    T --> C{"提交成功"}
    C -->|否| X["全部回滚，禁止后续派发"]
    C -->|负责人候选| K["无待交接讨论时进入 checking，否则保留草稿"]
    C -->|协助结果| H["等待 HELP_RESULT 原子消费并安排后继"]
    H -->|重启| H
    K --> P["按完成检查发布真实结果与报告入口"]
```

检查与负责人接续使用完整候选、核查文本和产物，不使用展示摘要替代。报告按事件和工作确定身份，重复回执不重复保存。旧协议长结果可在同一结果事务中生成报告；旧快照新增字段均可省略。未生成报告的短答不创建空文档。首次与后续外部请求沿用现有预算，生成本地产物不调用额外模型。

### 命令产物的交接

**图型：事务处理流程；所有者：`taskMachine / TeamEngine`。BT_A67–BT_A69、BT_A78–BT_A79。**

```mermaid
flowchart LR
    R[LOCAL_RESULT 或 LOCAL_RECONCILE] --> V{当前获准工作的命令<br/>返回声明文件的可信成功回执}
    V -->|是| T[同一事务保存回执及文件原文]
    V -->|否| H[只结算命令]
    H -->|进程成功且有正文| O[保留正文并说明声明文件不可用]
    O -->|RECORD_RESULT| F1[按既有流程交接正文]
    T -->|RECORD_RESULT| A[协助答复携带已保存的产物 ID]
    A -->|DELIVER 选取此 ID| C
    T -->|DELIVER| C[复用文件身份进入既有验收]
    T -->|WORK_FAILED| F[沿用失败或继续流程<br/>失败消息提供下载入口]
```

工作区执行器在释放资源租约前核对声明路径、输出清单及 UTF‑8 原文。当前有效的会话回执可保存合格产物。负责人提交已保存的文件进入正常交付检查。用户明确要求文件时，按实际附件核对。群内预览与下载沿用以下投影。

**图型：UI 投影；所有者：`Workspace / Details 的固定 taskId 和产物引用`。**

```mermaid
stateDiagram-v2
    [*] --> feed: 展示短结论与真实产物入口
    feed --> feed: 渲染协调报告 [正文已保存] / 普通文本显示，链接可打开，不并入一级标题
    feed --> messageDetails: 点击详情 / 固定 taskId 和 messageId
    feed --> artifactPreview: 点击报告 / 固定 taskId 和 artifactId
    messageDetails --> artifactPreview: 选择关联报告
    artifactPreview --> messageDetails: 返回结果详情
    messageDetails --> feed: 关闭或切群
    artifactPreview --> feed: 关闭或切群
```

网页仅读取对应任务的全文、来源和可观察执行记录。报告预览复用安全 Markdown 渲染，下载使用相同持久内容。历史消息不能回退到当前任务的报告；不存在的引用显示不可用，不创建产物或调度。旧长消息只缩短主视图显示，其原文仍能在详情查看。缩短时若首段以标题标记开头并紧接正文，摘要不得把标记和正文折成同一条一级标题（BT_U22）。协调员未完成报告的群消息和消息详情保持普通正文，正文中的链接仍可打开；用户和其他角色有意写下的标题继续按 Markdown 标题显示。该显示沿用冻结报告的既有结束转移，不新增状态、事件或守卫。

### 普通交付的文件清单

图型为事务处理流程。命令登记由 `taskMachine` 的 `LOCAL_REQUEST` 和 `LOCAL_RESULT` 管理，发布由 `DELIVER` 管理，对应 BT_A72–A77、BT_A80–A81。

```mermaid
flowchart LR
    P[命令声明交付路径] --> G{该路径可在工作区文件清单中出现}
    G -->|否| E[拒绝本次声明，模型可在原额度内纠正]
    E -->|命令只写临时文件| T[省略本次声明，按原授权生成中间文件]
    T -->|需要交付时另发命令复制到普通路径| P
    G -->|是| C[按既有授权执行，结算时登记合格文件]
    C --> A
    D[负责人提交 DELIVER] --> W{工作身份与版本有效}
    W -->|否| X[拒绝旧工作或无权限操作]
    W -->|是| A[整理文件清单及本轮已结算命令文件]
    A --> Q[按目标和输入顺序屏蔽引文、跳过否定、应用明确取消]
    Q --> B[识别独立动作，包括把或将引出宾语的指令，区分输入和输出格式]
    B --> L[逐项读取并列的文件名与格式，保留引号内的完整文件名和一般附件要求]
    L --> M[用每项要求核对真实文件]
    M --> F[保存原结果与实际文件缺口]
    F --> R[发布候选文件和群消息]
```

BT_A75、BT_A77 沿用 `DELIVER` 的纯预检和既有结算分支。多个独立动作、同一动作下的多个名称或格式分别核对，格式转换只要求输出格式。同一个真实文件可满足匹配的名称与格式。该处理不产生新状态、工作意图或外部调用，不改变单独指定最低文件数时的结算。

普通交付使用当前目标的有效文件，包括已结算的授权命令登记的文件。复用保留原文件身份和正文，遵守显式背景用途及替换关系。预检按新旧目标边界筛选直接输入，跨同一目标下的澄清版本按输入顺序保留新增要求、应用明确取消。解析在整段直接文本上识别引文，再逐条读取外层输出指令和文件名。缺少要求的文件时，以部分交付状态发布可用成果并在摘要中记录缺口。既有绑定检查协议继续校验显式产物关系。

### 候选版本与当前交付

本图描述任务上下文生命周期，所有者为 `taskMachine`，持久化边界为 `TeamEngine` 事务。覆盖 BT_A22–BT_A26。

```mermaid
stateDiagram-v2
    state "当前候选" as Candidate
    state "检查中" as Checking
    state "当前发布" as Published

    [*] --> Candidate: DELIVER [当前工作、文档修订和引用有效] / 保存不可变产物与候选版本
    Candidate --> Checking: DELIVER [可以进入独立检查] / 保存绑定候选版本的检查意图
    Checking --> Published: CHECK_RESULT [工作与候选版本匹配且协议有效] / 保存下游修正或声明缺口，原子更新发布清单
    Checking --> Candidate: DELIVER [用户明确更新要求后合法接续] / 保存新候选并等待检查
    Candidate --> Candidate: DELIVER [文档修订基线陈旧] / 保留已有候选，返回具体冲突
    Checking --> Checking: CHECK_RESULT [旧候选或旧工作] / 保留发布清单，只结算属于该回执的工作
```

文档身份独立于文件名，修订关联当前任务和目标中的明确产物。旧产物缺少版本关系时，各自作为独立文档。当前交付视图以最近通过的清单为准，原消息仍按原始 artifactId 定位。候选和文档版本均由宿主分配。独立检查意图固定候选版本，领取后才可发起检查。停止、额度耗尽、目标变化和恢复遵守既有工作、权限和版本约束。

执行阶段可用 `readArtifact` 查读获准的历史报告，仍按本地读取的任务、目标、游标和额度边界处理。独立检查可按冻结引用查读对照所需的同任务同目标原报告，后续模型请求使用检查额度。当前候选与发布指针继续由交付事件管理。

### 候选预检与独立验收

类型：真实 taskMachine 的交付上下文，所有者 `task/delivery.ts`、`task/reducer.ts`。BT_F03–F04、F07–F08、F10–F11、F14–F21。

负责人 DELIVER 保存当前报告和实际存在的文件，缺文件等内容缺口直接写进材料。检查员以 CHECK_RESULT 返回最终逐项结论，可在 repair 中直接交付完整修正稿；原稿保留，修正稿与最终消息在同一事务发布。失败/未核实事项追加到最终正文，正常交付；不生成作者修订意图。任务身份、文件版本及授权有效，且真实未决操作已结算，才可推进。模型结构化结果持续无效时，在原期限及额度内重写，耗尽后明确结算。状态与副作用边界见本文顶部「上下游最新结论」。

### 外部执行操作

对应 `Intent.status`。网页只提交用户命令；状态机产生操作意图，事务保存后由 `WorkRunner` 领取，只有领取成功的操作才可调用模型或工具。

**图型：上下文生命周期；所有者：`taskMachine / Intent.status；执行器为 WorkRunner`。**

```mermaid
stateDiagram-v2
    [*] --> pending: 纯转换 / 保存意图后提交
    pending --> inflight: CLAIM [状态、权限、版本与额度允许] / 增加attempt并预占预算
    pending --> cancelled: STOP或目标变更 / 取消未领取工作
    pending --> done: WORK_FAILED [领取被拒需结算] / 保留缺口并安排汇总
    inflight --> inflight: CONSUME [valid] / 初次使用预占，额外请求扣额
    inflight --> inflight: STOP或目标变更 / 保存独立cancel意图
    inflight --> done: 合法结果或SETTLE [校验通过且物理操作已决] / release
    inflight --> done: WORK_FAILED [确定失败且不可重试] / release
    inflight --> pending: WORK_FAILED [retryable] / 保留消耗并增加重试
    inflight --> pending: RECOVER [安全且版本兼容] / 等待重新领取
    inflight --> uncertain: WORK_FAILED或RECOVER [效果未知] / 禁止自动重放
    uncertain --> done: RECONCILE [valid] / 等待明确继续
```

STOP 不会立即把原 inflight 置 done；cancel 意图发出或结算也不等于原工作已决。迟到结果只有在身份验证后才能结算自身，不能推动新目标。LOCAL_RESULT / LOCAL_RECONCILE 在证明子操作已决且目标有效时，还可能使原 uncertain 父意图回到 pending；见本地子操作图。

每个额外模型请求、技能搜索和网页工具调用都先经 CONSUME 检查。被拒后禁止发起 I/O。模型 HTTP 408、429、5xx 或网络故障可有限重试；协议错误与不可恢复故障按任务图转移。技能搜索不会安装技能。停止首先持久化并派发取消意图，AbortSignal 传入模型和工具；取消请求发出不等于原操作已结算。外部结果不确定时必须核对，不能直接重放。

OpenCode 会话标识只影响传输：网页使用群 ID，CLI 使用持久任务 ID，适配器哈希后添加请求头，不创建另一条调度路径。HTTP 错误只保留已校验的短代码；MissingSessionID 即使附带参数标识，也应提供缺少会话头的提示，仍沿用 WORK_FAILED 转移。瞬态故障到达重试上限时，等待原因应同时说明原错误和额度限制。执行日志是观察记录，不驱动业务转移。

### 本地技能与 CLI 子操作

对应 BT_L01–BT_L13。沿用主任务顶层阶段，子状态与检查点保存在父 Intent 内，由真实 taskMachine 纯转换验证。服务先建立有界共享目录，再恢复任务。listSkills 只读内存元数据免费；正文、资源、CLI 及宿主工程核验每次领取扣一次 ordinary；检查模型请求扣 checks。讨论、评审与负责人续办保留额度继续有效。

**图型：上下文生命周期；所有者：`taskMachine / Intent.localOperations[].status；src/local-operation.ts`。**

```mermaid
stateDiagram-v2
    [*] --> queued: LOCAL_REQUEST [valid] / 保存动作与检查点
    queued --> claimed: LOCAL_CLAIM [权限、父工作、额度与租约允许] / 固定sessionId
    queued --> failed: LOCAL_REJECTED [未启动且拒绝有效] / 保存失败
    queued --> cancelled: STOP或目标失效 / 取消未启动操作
    claimed --> running: LOCAL_STARTED [会话匹配] / 保存工程版本
    claimed --> failed: LOCAL_RESULT [确认未启动或确定失败] / 保存回执
    running --> succeeded: LOCAL_RESULT [settled且effectsKnown且成功] / 原子保存回执和检查点
    running --> failed: LOCAL_RESULT [settled且effectsKnown且失败] / 保存实际失败
    claimed --> cancelling: STOP或目标改变 / 保存取消意图
    running --> cancelling: STOP或目标改变 / 保存取消意图
    claimed --> uncertain: RECOVER或LOCAL_RESULT [效果未知] / 核对会话
    running --> uncertain: RECOVER或LOCAL_RESULT [效果未知] / 保留租约
    cancelling --> uncertain: RECOVER或LOCAL_RESULT [效果未知] / 保留租约
    cancelling --> cancelled: LOCAL_RESULT [settled且effectsKnown且code为cancelled] / 保存取消回执
    uncertain --> queued: LOCAL_RECONCILE [notStarted且目标仍有效] / 允许重新领取
    uncertain --> succeeded: LOCAL_RECONCILE或LOCAL_RESULT [可信成功回执] / 保存回执
    uncertain --> failed: LOCAL_RECONCILE或LOCAL_RESULT [可信失败回执] / 保存失败
    uncertain --> cancelled: LOCAL_RECONCILE [notStarted且已停止或目标失效] / 只结算旧操作
```

已知回执统一由 `finishOperation` 按实际结果结算：`code=cancelled → cancelled`，否则 `ok=true → succeeded`，其余 `→ failed`；适用于 claimed、running、cancelling 和 uncertain 中合法收到的结果，包括停止后才返回的真实成功或失败。停止、旧目标及版本不兼容阻止父工作续办，不把历史成功伪写成取消。

#### CLI 进程关闭与回执写入

类型为进程 I/O 生命周期，所有者为 `src/local-cli.ts` 的 `runProcess`。BT_L05 与 BT_L06 继续约束任务层的停止和恢复。真实子进程集成测试验证进程事件与日志写入的顺序，任务层沿用上图的 `LOCAL_RESULT` 转移。

[CLI 回执状态图与 XState v5 模型](implementation/cli-receipt-statechart.md) 展示进程结算与身份日志写入的并行关系。

| 需求 | 事件与条件 | 执行器响应 |
| --- | --- | --- |
| CLI-RECEIPT-1 | 进程先于取消和超时触发 `close`，身份记录仍在写入 | 结束该进程的执行计时与取消监听。写入返回后按已观察到的进程结果结算。 |
| CLI-RECEIPT-2 | 取消或超时先于 `close` | 保留取消原因并清理进程组。按最先观察到的关闭或硬结算期限结算，未知效果交给现有核对流程。 |
| CLI-RECEIPT-3 | 主进程触发 `close`，同进程组仍可能有子进程存活 | 立即清理该进程组，即使身份记录尚未写完。 |

身份或回执写入错误继续走执行错误路径。任务停止或版本变化仍由任务层决定是否接续工作。

LOCAL_REQUEST 固定 operationId、请求摘要、父会话 attempt、技能版本与模型动作。LOCAL_CLAIM 与跨群共享的工作区租约在同一存储事务中提交；竞争者保持 queued，不消费预算。租约到期不是进程结束证明，不自动接管。实际执行前再次确认当前父工作、权限、取消和领取身份。回执只能结算自己的 operationId 与 sessionId；迟到回执不恢复候选或新目标。SETTLE、普通最终输出、重试、目标边界和新父工作均不能释放尚有未决子操作的工作锁。

停止会将已领取子操作置 cancelling 并发取消意图，执行器等待沙箱会话和后代退出；可能写入的取消/崩溃保留 uncertain，直到核对回执/效果。重启先核对本地会话日志与存储，再调度父工作；没有会话启动记录可证明未执行，已有回执可补交，缺少证据则保持 uncertain 和租约，不重放写入。旧任务缺失能力默认不授权；显式恢复核对通过后仅为兼容版本的新动作启用当前配置。

### 回执投影

类型：既有本地操作上下文的保存形式，加上模型请求组装投影。所有者：检查点为 `src/local-operation.ts`，请求卡片为 `src/model-adapter.ts`。验收 BT_M60–M65。不新增顶层状态、父状态、并行区域或执行队列。

`LOCAL_REQUEST` 仍保存动作、检查点和待结算操作号。成功的 `discoverHost` / `listSkills` 在 `LOCAL_RESULT` 写入检查点时，以及之后的 `LOCAL_REQUEST` 再保存对话时，消息数据只有 `persistedMetadataOperationId`。操作上的完整回执不变。命令、技能页和网页捕获的有界正文仍可留在检查点里；组请求时若该结果已经不是最近一条，并且回执已结算，则改写成索引卡。卡片字段取自回执，不取检查点里可能过期的正文。没有持久回执的网页搜索和技能搜索保持原文。

最近一条工具结果在当次请求中保留有界原文，供模型决定下一步。当前候选、固定来源和检查材料不进入这套替换；装不下时仍是 `SOURCE_CONTEXT_LIMIT`、`CHECK_CONTEXT_LIMIT` 或 `MODEL_CONTEXT_LIMIT`。`readEvidence` 继续沿用上图的 `LOCAL_REQUEST → LOCAL_CLAIM → LOCAL_RESULT`。新页领取消耗一次 ordinary；同一读取确认未开始后重新领取不另扣。失败、停止、额度和旧目标守卫不变。

```mermaid
stateDiagram-v2
    [*] --> queued: LOCAL_REQUEST [动作有效] / 保存检查点；目录回执只留操作号
    queued --> claimed: LOCAL_CLAIM [原权限额度与租约] / 新证据页扣一次ordinary，已领取的读取不另扣
    claimed --> succeeded: LOCAL_RESULT [结算且成功] / 保存完整回执；目录检查点消息只留操作号
    claimed --> failed: LOCAL_RESULT [结算且失败] / 保存失败回执且不补写正文
```

模型请求组装不是上图中的新状态。它读取已经结算的 `localOperations` 和网页捕获，在发出请求前替换更早的结果消息。助手的工具调用 JSON、系统提示和任务载荷保持原样。

技能注册表固定启动 manifest；激活原子发布同版本只读快照，资源按包内相对路径读取；正文和资源不是调度权限。执行阶段的 Bot 默认获得四个本地接口；解析、纯汇总和独立检查模型不执行这些工具。宿主工程验证与后台讨论命令用隔离副本并标记工程 revision；主工作区仍为权威来源。执行后端不可用返回真实失败，不退回无沙箱进程。文件、日志、环境、网络和进程 I/O 在执行器完成，状态机不访问文件或启动进程。

可信 LOCAL_RECONCILE 或 uncertain 操作的 LOCAL_RESULT 回执全部结算后，若目标仍有效且未停止，返回原主工作的阶段（owner→running、assistance→waitingAssistance、facilitator→coordinating、check→checking），复用检查点继续。旧目标和停止任务只结算旧操作，不恢复执行。

BT_Y113 补充监督协调与上述恢复的交叉：若协调请求已经派发，原 owner 的可信核对先返回，则后续 `COORDINATE.continue [当前目标、安全pending检查点、全部效果确定、原期限有效] / 接续原owner并仅收紧期限`，不取消唯一回执持有者。原操作身份和时间不变，后续模型领取仍走原 CLAIM 额度及权限；[恢复细图](implementation/kej-113-task-resilience.md)记录该上下文流程。

BT_Y202 的监督协调可用 `COORDINATE.assist [本次协调工作且期限内有效] / 结算协调期限并建立普通协助` 将具体实现交给成员。成员用现有协助路径完成并交接成果，工作期限仍受原任务硬期限约束。见[固定处理窗口与有限修复](implementation/kej-113-task-resilience.md#固定处理窗口与有限修复)。

#### 明确续办与工作期限

类型为 `taskMachine` 的处理窗口上下文生命周期，所有者为 `src/task/resilience.ts` 与 `src/host-retry.ts`，验收 BT_Y203、BT_Y263。普通重试、重启和迟到回执沿用原来的工作与截止时间。

```mermaid
stateDiagram-v2
    修复阶段 --> 执行: COORDINATE.continue 或 replan [及时且需要新工作] / 结算修复时限
    修复阶段 --> 等待用户: COORDINATE.askUser [及时且有效] / 结算修复时限并保存必需门
    等待用户 --> 执行: HUMAN_GATE_DECISION [匹配必需门且硬窗口有效] / 创建正常工作
    修复阶段 --> 手动续办: CONTINUE 或宿主批次到达安全边界 [硬窗口有效] / 结算修复时限并保存新工作意图
    手动续办 --> 执行: CLAIM [新工作期限内且具备额度与权限] / 授予新尝试
    修复阶段 --> 修复阶段: 继续或宿主续办 [硬窗口到期] / 请求用户先明确授权新窗口
```

新工作按当前时间及原任务硬期限计算局部截止时间。已用额度与旧工作回执保留，冻结报告归档。宿主批次还需每条命令准备、批准、领取和启动。

BT_Y263 覆盖修复期限之后的后继领取及迟到协调决定的拒绝。续接已有可信检查点沿用 BT_Y113。

BT_Y205 验证可信命令接线。因原硬窗口到期而拒绝的请求可以在明确续窗后按同一请求标识重新提交；已受理的请求按原回执去重。

BT_G02/BT_H17 的旧流程与新监督交叉见同一[恢复细图](implementation/kej-113-task-resilience.md)：空闲主流程中的直接评审请求回应普通材料询问；partial 后明确重试先归档旧冻结版本，再允许当前身份结果保存。不改原截止时间，也不以新评审请求回答仍在执行的后台讨论问题或命令授权。

BT_L14 的宿主 `local:operations` 命令读取未决会话与当前工作区清单，只有进程已退出、会话身份和审阅摘要匹配时才把操作者确认转换为 LOCAL_RECONCILE(receipt)。未退出、身份不明或摘要过期时不发事件。停止任务完成结算，活动任务由既有恢复守卫回到原工作阶段；此入口不重新执行命令。

工作区命名空间在 LOCAL_REQUEST 中固定为群 ID 与任务 ID 的宿主摘要；默认目录和核查副本均绑定此命名空间。即使两个群使用相同消息/工作 ID，也不会共用默认目录或副本。显式指定同一 canonical 工程时才共享工作区租约。

BT_L15 的调试模板沿用同一 taskMachine 与局部操作状态，不新增调度规则。LOCAL_* 模板绑定父工作、operationId、attempt、命名空间、会话身份和 fence；离线沙箱仍只进行纯转换，CLI 文本是合成资料。模板与形状校验属于图的输入投影，先复验上述真实模型后接入。

BT_L16：活跃后台讨论成员的 LOCAL_RESULT(uncertain) 只保留该子操作与成员锁，不改变仍在执行的主阶段。方案师照常将草稿存入 candidate，因讨论未完成而暂停最终检查；核对并完成讨论后再汇总交接。服务重启时仍统一先恢复未决物理会话，禁止重放未知写入。

BT_L17：在独立检查前，确定的工程验证命令经持久化、领取和回传在隔离副本执行。验证回执可用且独立检查通过时，发布前由宿主领取内部 verifyWorkspace 操作，沿用 LOCAL_REQUEST → LOCAL_CLAIM → LOCAL_RESULT、ordinary 额度及工作区租约；核对首次复制所绑定的源版本、当前权威工程与当前检查副本。源变化、回执过期、复核未完成或未知效果均阻止发布；仅明确允许的输出目录 dist/test-results/reports/coverage 不计入源版本。版本复核不重跑 CLI，恢复后仍要核对当前版本。

隔离验证仅允许输出目录与任务临时目录可写，源文件保持只读。即便受控执行夹具或外部编辑曾改变副本输入再恢复，每次 CLI 回执中的输入变化标记也会阻止发布。后台讨论可在副本试验，结果不合回权威工程。

工程副本保留包内工具的相对链接（包括 node_modules/.bin），解析后的目标必须在工程内；拒绝逃逸和循环。此为受领取后执行的文件副作用，沿用同一局部操作模型，不增加调度转移。BT_L09 同时运行真实 npm build，检验链接、可写输出与源版本复核的接线。

BT_L18：成功激活同时记录 TaskContext.localSkillVersions；新意图、领取和 LOCAL_REQUEST 都继承当前任务绑定，避免同一任务换 Bot/续办后改用重启时的新版本。来源 ID 与内容版本独立，名称先解析为来源 ID 再选择已固定版本。明确的用户目标版本变化或协调员 replan 可重建任务绑定；旧 Work 自身仍保留原绑定，用于结算和审计。

版本不兼容的恢复只允许核对并结算已存在的物理操作；LOCAL_RESULT/LOCAL_RECONCILE 必须保留不兼容原因，不将父工作重新置 pending，也不返回执行阶段。可信旧回执不授予新协议或新模型配置的执行权限（BT_L12）。

### 模型请求的结构契约

对应 BT_M86–M89。图描述模型适配器的请求组装流程，所有者为 `WorkRunner`、`OpenAICompatibleAdapter` 和 gateway。已领取工作决定本轮允许的结果类型和动作参数规则。意图理解、独立核查、分组归并和收尾请求使用各自的结果结构。结果重写沿用当前结果范围，工具字段修正只允许已选动作。请求仍使用供应商已配置的 JSON 传输方式。

```mermaid
flowchart TD
    A[已领取的模型工作] --> B[根据角色和本轮范围生成结果结构与内置动作参数规则]
    B --> C{前一份回复是否需要重写}
    C -->|需要| D[加入最新字段诊断与本轮修正规则]
    C -->|符合协议或首次请求| E[组装本轮请求]
    D --> E
    E --> F[通过已有请求授权和额度检查]
    F --> G[模型返回后按当前结构及业务约束校验]
    G -->|有效| H[提交既有工作结果或工具请求]
    G -->|无效且可续办| R[保存本轮诊断并沿已有修正路径推进]
    R --> B
    G -->|期限、权限或额度耗尽| I[沿原失败和收尾路径结算]
```

首轮和续办都带适用于本轮的结构。技能目录仍提供已固定代次的名称和描述。拥有技能选择权限的工作可调用 `system.describeTool` 查询一个技能，gateway 核对目录代次和名称后返回该技能的输入规则。该查询只读取声明元数据，沿用工作权限与原模型请求计量。

任务状态表达继续采用已有的 `CLAIM` 和 `CONSUME`、`REGENERATE_MODEL_OUTPUT`、检查补试和 `LOCAL_REQUEST`。请求结构生成、参数说明投影和字段诊断属于适配器处理流程，沿用已经验证的领取、预算、停止、恢复、失效和动作授权。状态机无需引入新状态或事件。[验收要求](requirements/model-request-contracts.md)

### 模型输出格式修正

对应 BT_M10–BT_M20、BT_M23–BT_M30。完整响应未通过 JSON/角色协议校验时，采用[校验反馈回路](https://docs.langchain.com/oss/javascript/langgraph/thinking-in-langgraph)：保留原任务和已取得的工具资料，指出字段校验问题后请求新结果；不把格式错误转为用户信息不足，也不放宽验证。兼容第三方服务，继续使用原响应格式配置，不强制供应商支持新的严格 schema 参数。

**图型：适配器处理流程；所有者：`WorkRunner / OpenAICompatibleAdapter；父 Intent.outputRepair`。**

```mermaid
flowchart TD
    R["已领取意图的模型返回"] --> V{"JSON与角色协议及协助对象有效"}
    V -->|是| E["WorkRunner 转成既有结果事件"]
    V -->|否| A{"REGENERATE_MODEL_OUTPUT 守卫通过"}
    A -->|是| S["事务保存 outputRepair 与 retries 消耗"]
    S --> C{"后续 CONSUME 获准且提交成功"}
    C -->|是| H["适配器携带问题码、无效字段与修正要求重写"]
    H --> R
    A -->|否| F["WORK_FAILED：检查按成果结算"]
    C -->|否| F
    S -->|停止或版本失效| N["禁止下一次 I/O，沿原取消与结算规则"]
```

执行阶段角色校验和修正期间父意图仍为 inflight。独立检查以 WORK_FAILED 结算失败尝试并持久化全周期补试，再领取同一检查意图与原候选、材料。重启按原安全边界恢复；已用次数保留。

保留 running、waitingAssistance、coordinating、checking 等既有业务顶层状态；使用 REGENERATE_MODEL_OUTPUT 事件及操作上下文 outputRepair。状态机只保存修正次数与受控校验代码，使用现有 usage.retries/config.limits.retries，不新增独立预算。后续模型请求仍通过 CONSUME，扣所属 ordinary 或 checks 额度；修正不重置本次工作截止时间，也不重新执行已完成的工具。停止、旧轮次/目标版本、非在途或非模型工作、额度耗尽时拒绝。重复事件回执不重复计数；重启保留修正信息，不绕过恢复和模型绑定校验。

BT_I30、BT_M73 沿用 `REGENERATE_MODEL_OUTPUT → CONSUME` 与失败结算路径。适配器使用输入解释 schema 和工具校验器的字段信息，记录固定字段名和问题码。修正失败时记录本次违反的字段，未识别的键使用 `additionalProperties`。原字段值不进入诊断记录。输入解释继续以直接用户输入和本轮引用集合为准。无需新增 XState 转移。

检查请求明确声明顶层 `type:"check"` 和 `criteriaResults` 均为必填，不能因当前角色已是检查而省略类型标识（BT_M37）。缺失标识即使逐项结果完整也不得发布。首检和补试使用相同固定材料与协议说明，沿用 `checking → WORK_FAILED → 预留一次补试 → CLAIM/CONSUME → CHECK_RESULT` 路径；本次只加强适配器的协议说明，不新增 XState 状态、事件、守卫或预算。实现前以真实状态模型复验失败不发布、同候选补试、额度和停止拒绝路径。

BT_M80–M85 补充模型返回的结构化反馈。每次格式无效都用当前受控字段名与期望请求重写，不叠加旧反馈。检查诊断随同候选的 `WORK_FAILED` 回执保存，只有包含明确无效字段的结构化输出错误才能在已有补试用过后重新预留检查补试。手动复查同样可对这种协议错误重写。续办核对原材料、工作期限及重试和请求额度。工具修正可改动报告中的无效参数，动作类型及任一轮已经有效的参数仍由宿主锁定。显式 `unrepairable` 使用原失败或部分成果结算。BT_I28 核对无效的可选 OKR 也要求模型重写。

检查协议只接受带有效类型标识的完整 `criteriaResults`。缺失、未知或重复的验收 ID，非法类型或错引文按检查协议错误处理；有效的不通过结论进入原结算规则。已识别的结构错误继续重写直到合法、达到原期限或可用额度用尽。供应商错误、传输中断和输出上限沿用各自失败路径。预算用尽后按已有成果结算，保留未核实范围。反馈仅含宿主生成的问题代码与协议约束。事务保存失败后禁止继续请求。

原始用户输入引用（BT_F31）沿用既有检查路径：`checking → CHECK_RESULT [冻结rawInputs中ID及逐字引文匹配] → running/一次语义修订`；未知ID或改写引文仍进入受限协议重试且不发布。检查适配器、执行器和状态机均只使用该check intent提交时冻结的rawInputs，不读取当前聊天记录补来源。旧快照缺少rawInputs时按空来源处理。此变更只扩大合法来源为已提供的可信原文，不新增状态、权限、预算或外部副作用。

### 协调决策校验与等待原因

BT_M23–BT_M29、BT_L61、BT_L177。**图型：真实 XState 的既有转移与执行器协议；所有者：`taskMachine / Intent.payload / OpenAICompatibleAdapter`；验收范围：当前负责人身份、受控重生成、协助材料分配、最终拒绝与可见等待原因。**

```mermaid
stateDiagram-v2
    running --> coordinating: BLOCKED [canCoordinate] / 保存含当前owner的协调意图
    coordinating --> coordinating: CLAIM [claimFacilitator] / 领取并补齐旧意图缺失owner
    coordinating --> coordinating: REGENERATE_MODEL_OUTPUT [valid] / 保存invalid_decision并消耗retries
    coordinating --> coordinating: CONSUME [valid] / 保存下一次普通请求授权
    coordinating --> running: COORDINATE [decisionRun] / 应用有效继续决策
    coordinating --> waitingAssistance: COORDINATE [decisionAssist] / 保存协助意图及所选回执引用
    coordinating --> waitingHuman: COORDINATE [isCurrent且前序分支未命中] / 拒绝并保存中文原因与通知
    coordinating --> waitingHuman: WORK_FAILED [valid且前序分支未命中] / 保存失败原因，安全失败通知
```

上图摘录现有状态和分支；没有新增状态或业务事件，完整分支仍以真实任务机器为准。适配器读取领取事务已经保存的当前 `payload.owner`，不能用 defaultBot、work.target 或历史消息猜负责人；新协调意图创建时写入，旧意图在 CLAIM 时补齐。恢复后的安全意图先重新领取再调用模型。已持久保存的负责人不能被模型输出改变，HANDOFF 仍遵守现有执行边界。自定义宿主若绕过领取直接调用适配器且缺少有效负责人，则在首次模型 HTTP 请求前以 COORDINATION_OWNER_MISSING 明确失败，不猜身份或消耗修正循环。

`assist` 的目标必须是已配置且不同于当前负责人的成员。违反这一输出协议时，在提交 COORDINATE 前请求既有 `invalid_decision` 修正；反馈只含宿主生成的安全规则，不保存或回显无效原文。模型可重新选择有效 continue 或 assist，不由程序强行改写判断。后台讨论仍遵守 review 协议及原授权目标，不能利用本次校验扩大讨论范围。

当 `assist` 携带 `refs` 时，状态机沿用普通求助，把当前已保存来源的匹配项写入协助意图。协助领取后凭该授权查读，按原规则处理停止、额度、来源权限和结果结算。问题文字只描述工作范围。参见[协调派发的回执引用](requirements/evidence-continuation.md#协调派发的回执引用)。

首次领取和后续请求沿用 ordinary 额度，修正另消耗共享 retries；停止、期限、旧目标版本、存储失败和无权限边界继续由既有模型校验，未获授权不得发出下一次 I/O。最终无效 COORDINATE 仍由 SELF_DEPENDENCY 等领域规则拒绝；中文等待原因只绑定当前协调结果回退到 waitingHuman 的分支，不让其它状态或迟到结果覆盖已有问题。后续 ACTIVITY 等命令可改写 reply，但必须保留 reason 和通知。网页使用既有 reason 和群消息投影，不把最近命令回执当作持久等待原因。结果未知或不安全重放的协调工作仍保留原有核对与结算要求；新增失败通知只覆盖已知安全的普通协调失败，不改变讨论或取消路径。

### 默认网页工具

对应 `BT_W01`–`BT_W17`，以下是已领取意图内部的一次请求循环，不是新增的任务顶层状态。状态机在 owner / assistance / facilitator 的 payload 中持久化 `capabilities.webSearch`、`capabilities.webFetch`。最终 check 不开放联网，保留原有 checks 预算语义。

**图型：适配器处理流程；所有者：`WorkRunner / CloudflareWebTools`。**

```mermaid
flowchart TD
    W["已领取的模型意图返回网页工具动作"] --> P{"参数、capability与CONSUME获准"}
    P -->|否| N["无网页 I/O，沿原失败结算"]
    P -->|是| X{"后续偏移匹配已授权完整快照"}
    X -->|是| R["有界来源资料，无调度权限"]
    X -->|否| E["重读环境文件，固定本次配置快照"]
    E -->|读取失败| F["WORK_FAILED：有限重试或等待用户"]
    E --> H["WorkRunner 调用搜索或抓取 SDK"]
    H -->|成功| R
    H -->|超时或HTTP等失败| F
    R --> C{"后续模型请求 CONSUME 获准"}
    C -->|是| M["模型继续，输出经原事件守卫回传"]
    C -->|否| N
    H -->|停止| S["持久化取消并传递 AbortSignal，等实际结算"]
```

- 两种工具每次各消耗一次原有请求额度；后续偏移优先读取当前有权使用的完整快照，刷新第一页重新抓取。后续模型请求另外计费，评审汇总的保留额度同样适用。CONSUME 校验 inflight、epoch/goalVersion、期限、工具开关与工作类型，不能由适配器绕过。
- 使用 `agents/websearch` 的 HTTP source 和 `agents/webfetch` 的抓取、分页与渲染函数。Node 宿主用 Workers AI REST API 适配 Markdown 转换；密钥仅在运行时从环境读取，不写入任务配置、模型上下文或执行日志。
- BT_W11–BT_W14 沿用现有意图、CONSUME、WORK_FAILED、STOP 和 RECOVER，不修改 XState。每次工具调用前重载 `.env`，更新或删除仅由文件管理的值，保留进程环境和显式注入的优先级；文件不存在时清除旧文件值，其他读取错误使本次调用失败。单次调用的搜索选项、账号、令牌与错误脱敏共用开始时的快照，HTML/PDF 转换不得中途换用另一账号；下一次请求及恢复后的请求重新读取。
- 抓取沿用 SDK 的公共 URL、重定向及响应字节数限制。宿主用一个贯穿读取和转换的请求时限；正文使用 SDK 的不可信内容标记。搜索和网页内容不能改变评审名单或授予新调度权限。
- 只有工作被领取后才能发出工具请求；失败保留安全代码，不伪装为零条结果。工具暂时失败可按原 WORK_FAILED 规则重试整个只读工作，受原预算限制。未配置账号不会阻止普通聊天启动。
- 恢复时更新当前开关，并刷新 pending 和重新入队的 inflight 意图能力。途中尚未提交的模型循环可能重新搜索或抓取，重新调用可能收费；已保存的授权续页复用原快照，联网调用不承诺恰好一次。已结算意图不重放。
- 网页只观察工具开始、来源结果、失败与完成，不另建调度路径。

### 技能搜索结果解析

对应 BT_M21–BT_M22。沿用 `src/task.machine.ts` 的真实执行意图与顶层状态，无需修改 XState：来源格式是只读适配器的返回数据契约，不产生业务状态、事件或新的操作意图。以下细化图中的请求与解析阶段属于已领取的同一个 inflight 意图。

**图型：适配器处理流程；所有者：`WorkRunner.findSkills / src/skills.ts`。**

```mermaid
flowchart TD
    W["已领取的同一个 inflight 意图"] --> A{"findSkills 的 CONSUME 获准"}
    A -->|否| F["无搜索 I/O，WORK_FAILED"]
    A -->|是| H["WorkRunner 发搜索 HTTP"]
    H --> V{"HTTP 与返回数据契约有效"}
    V -->|是| R["排序只读资料，仓库或域名来源均可"]
    V -->|否| F
    R --> M{"后续模型请求 CONSUME 获准"}
    M -->|是| N["向模型提供资料，再校验模型输出"]
    M -->|否| F
    H -->|停止| C["持久化取消，传递 AbortSignal，等待实际结算"]
    N --> E["回传既有业务事件，仍受身份与版本校验"]
```

有效空数组仍是零结果；同批仓库与域名结果均保留，任何真正畸形项仍令搜索失败。来源不获得安装、命令执行或任务调度权限；链接固定为 skills.sh 的来源路径与编码后的技能标识。初次模型请求由 CLAIM 预占，每次搜索和后续模型请求各经一次 CONSUME 扣额；预算不足、停止和过期版本仍由原状态机拒绝。恢复只按现有安全意图规则重新领取，不保存供应商返回值为新调度依据。

2026-10-30 的故障复现：查询 `general purpose assistant skills` 返回 HTTP 200，包含 `source=skills.volces.com`，原仓库来源正则导致整批抛出 `Invalid skill search result`。一手依据：[实时搜索接口](https://skills.sh/api/search?q=general%20purpose%20assistant%20skills&limit=20)、[上游 CLI](https://github.com/vercel-labs/skills/blob/main/src/find.ts)。

### 模型消息风格

对应 BT_M07–BT_M09。以下是 `OpenAICompatibleAdapter` 内部的请求阶段，不是新增的 XState 状态。owner、assistance、facilitator 和 check 均沿用状态机已持久化的意图；只有 WorkRunner 领取成功后才构造并发送请求。

**图型：适配器处理流程；所有者：`OpenAICompatibleAdapter / WorkRunner`。**

```mermaid
flowchart LR
    C["CLAIM 成功"] --> P["构造角色协议与系统风格"]
    P --> M["已授权模型请求"]
    M --> V{"合法的返回类型"}
    V -->|工具动作且额外CONSUME获准| T["执行工具，保留资料"]
    T -->|后续模型请求获准| M
    V -->|角色输出| R["WorkRunner 回传既有事件"]
    V -->|协议错误| F["格式修正或 WORK_FAILED"]
    M -->|失败或停止| F
```

风格只约束可读文本：默认用简洁自然段落，短回复无需标题，减少装饰性排版；用户要求或内容确有需要时保留列表、表格、代码与来源链接。JSON 外层结构、动作枚举、工具参数和角色权限由现有协议决定，不受风格偏好覆盖。工具资料不能改写系统风格或取得调度权限；完成检查仍不开工具。

不增加状态、事件或调度入口。首次请求与后续模型/工具请求沿用原预算；失败、停止、迟到结果、目标版本隔离和恢复均使用「外部执行操作」的守卫与转移，安全重放时重新构造同一风格提示。可执行场景使用注入的模型传输核对各角色请求、工具后续请求及格式保留，不把预设响应当成真实模型的风格质量验收。

### 任务级证据读取

**图型　处理流程。所有者　`taskMachine / Intent.localOperations`，模型契约在 `src/local-operation.ts`，执行器为 `WorkRunner`。验收　BT_L38–BT_L43。**

```mermaid
flowchart TD
    Stored["已结算 CLI 回执"] -->|"生成工作上下文 [任务、目标和角色匹配] / 投影索引"| Index["证据索引"]
    Index -->|"LOCAL_REQUEST [父工作和动作有效] / 保存证据读取意图"| Queued["queued"]
    Queued -->|"LOCAL_CLAIM [当前权限、来源和额度有效] / 领取读取"| Claimed["claimed"]
    Queued -->|"LOCAL_REJECTED [来源不可见、引用失效或额度不足] / 保存拒绝原因"| Missing["未读取"]
    Queued -->|"STOP 或目标变化 [未领取] / 取消"| Missing
    Claimed -->|"LOCAL_RESULT [会话匹配且结算确定] / 保存分页回执"| Receipt["读取回执"]
    Claimed -->|"RECOVER [未保存回执] / 核对读取身份"| Recovery["核对原读取"]
    Recovery -->|"LOCAL_RECONCILE [目标有效] / 恢复同一读取意图"| Queued
    Receipt -->|"恢复 [已有回执] / 返回原分页结果"| Receipt
```

证据索引由已结算的 CLI 操作派生，正文只保存在原回执中。负责人和协调员在执行阶段可查读当前目标范围内获准的证据；协作者只接收宿主在分工时确认的证据引用。检查员获得已领取意图绑定的只读证据投影，首检和复核使用同一来源 ID 和内容摘要，每份已保存的相关原文只投影一次。材料超限时明确结算无法核实。查读请求及领取阶段均以当前权限、父工作、fence 和来源为准。无法访问的引用不提供正文或来源细节；失败、缺失和截断的回执分别提供可核实的状态。

查读仍走保存、领取、回传的子操作契约。读取范围限于存储中已保存的脱敏正文，不访问日志路径、启动进程或触发远程采集。每个新的分页读取只在第一次成功领取时消耗一次 ordinary；恢复读取仍使用同一操作身份。分页游标绑定来源操作、内容摘要及输出流，失效游标返回明确缺口。

同目标旧 epoch 的已结算回执带原采集时间并标为历史观测。显式刷新使用新的真实外部操作意图，遵循原有额度与审批；当要求确认当前工程修订时仍需 `verifyWorkspace` 等当前验证。未决及未经核对的执行结果不进入证据索引。停止、过期或旧 fence 的结果最多结算原操作，不能推进当前工作。

### 宿主命令按次授权

BT_L35–BT_L37增加当前任务会话授权（任务拥有的上下文生命周期，所有者taskMachine / hostSession）。用户明确选择会话后，范围为同任务、epoch、目标版本、工作区、命名空间及同一宿主账号和环境；包括当前任务全部Bot。页面刷新保留，任务结束、停止、版本/epoch改变、服务RECOVER或用户撤销时清除。每条命令仍先准备具体计划，再由纯模型判断是否复用，重新领取后运行时重核完整digest；不自动将sandbox改为host。模型与工具内容不能创建授权。

```mermaid
stateDiagram-v2
    [*] --> 按次审批
    按次审批 --> 会话有效: LOCAL_APPROVAL_DECISION [approveSession] / 保存范围并批准匹配计划
    会话有效 --> 会话有效: LOCAL_APPROVAL_REQUIRED [范围匹配] / 固定本条计划并排队
    会话有效 --> 按次审批: 结束、停止、版本变化、RECOVER、REVOKE_HOST_SESSION / 清除授权
```

撤销只影响尚未启动的操作；已开始的命令仍按原取消/结算规则处理。等待中及未领取的匹配操作可复用授权；撤销后排队命令重新等待批准，已领取但未启动的操作必须在LOCAL_STARTED重核授权。范围不匹配仍显示按次审批，未知效果不重放。会话不跨任务继承，不绑定某一CLI或参数；授权说明明确它允许本任务后续所有宿主命令。单条工程/可执行文件/环境指纹及额度、租约校验不变。

BT_L23–BT_L30、BT_L132–BT_L133。在 `runCli` 上请求 `execution: host` 和 `reason`，只表达申请。默认使用沙箱，普通失败不自动重跑。授权与执行生命周期属于 `src/local-operation.ts` 的持久上下文，由真实 `taskMachine` 的 LOCAL_* 事件驱动。

**图型：任务拥有的上下文生命周期；所有者：`taskMachine / LocalOperation`。**

```mermaid
stateDiagram-v2
    queued --> claimed: LOCAL_CLAIM [当前工作与租约有效] / 准备命令
    claimed --> awaitingApproval: LOCAL_APPROVAL_REQUIRED [尚未启动] / 保存命令与期限，释放租约
    awaitingApproval --> queued: LOCAL_APPROVAL_DECISION [当前用户批准且标识匹配] / 保存一次批准
    awaitingApproval --> failed: LOCAL_APPROVAL_DECISION [用户拒绝] / 拒绝回执
    awaitingApproval --> failed: LOCAL_APPROVAL_EXPIRED [过期] / 过期回执
    awaitingApproval --> cancelled: STOP 或版本撤销 / 使批准失效
    queued --> awaitingApproval: RECOVER [存在未消费批准] / 换批准标识，重新确认
    claimed --> running: LOCAL_STARTED [批准与实际命令仍匹配] / 保存进程身份
    claimed --> running: LOCAL_STARTED [只读核验与当前领取、计划、配置匹配] / 扣执行额度，保存核验和进程身份
    claimed --> failed: LOCAL_RESULT [命令或工程改变且未启动] / 失效回执
    running --> succeeded: LOCAL_RESULT [退出且效果确定] / 保存结果
    running --> uncertain: LOCAL_RESULT 或 RECOVER [效果不明] / 保持租约待核对
```

宿主预备读取也在已持久化领取之后执行；预备不启动进程、不扣 CLI 执行额度。等待保持原模型检查点，释放工程租约，通过通知唤醒，不重复请求模型或促进者。宿主真正执行前再次领取、扣一次 ordinary、核对可执行文件、完整 argv、真实 cwd、工程内容、宿主环境及工作版本；任一变化返回失效，不自动扩大批准范围。批准使用不可替换的请求标识，重复命令有事务回执；模型、技能、日志和普通消息不能产生批准事件。

登记的只读文档读取器可以从同次领取直接启动。运行器验证执行文件内容指纹、确切参数和当前任务要求的受保护文档；状态机在启动前核对领取会话、目标版本、配置、计划、期限和额度。危险操作和无法取得可信核验的操作走原审批分支。恢复后若确认未启动，重新领取时必须重新核验，只读判定也不能从旧会话复用。[验收要求](requirements/verified-host-reads.md)

拒绝返回原 Bot；停止、过期、权限撤销与旧目标不能执行。重启后未消费的批准回到等待，并更换标识；已领取或运行的操作沿原持久日志核对，不重放宿主副作用。确认未启动而重新入队的宿主操作同样换批准标识，再次等待用户。保留执行身份、取消后代、额度与未知效果约束。宿主环境指服务所在机器及账号，使用真实 HOME 和认证环境，不承诺继承其他机器、其他账号或尚未授予的系统权限。

**图型：UI 投影；所有者：`HostApprovals / WebService`。**

待批准快照触发授权对话框；关闭只收起提示，待处理卡片仍可重新打开。允许本次或拒绝通过同源 JSON HTTP 命令提交任务、工作、操作和批准标识，不接收替换命令参数。提交失败保留请求并可重试；切群后的旧响应不更新当前群。可信命令经 TeamEngine 事务及状态机守卫提交后通知原运行器；服务端没有从网页绕过状态机启动进程的路径。

### 失败命令的宿主续办

图型为任务上下文生命周期。业务所有者为 `taskMachine / hostRetryRequests / hostRetryBatch`，可信入口为 `TeamEngine`。验收覆盖 BT_L31–BT_L37、BT_L45–BT_L55 和 BT_Y264–BT_Y265。顶层阶段沿用现有任务机器，逐条授权与执行沿用 `LocalOperation`。

```mermaid
stateDiagram-v2
    state "待安全边界" as Pending
    state "续办中" as Active
    state "待核对" as Uncertain
    state "已交接" as HandedOff
    state "无法续办" as Unavailable

    [*] --> Pending: REQUEST_HOST_RETRY [来源、权限、目标与最低额度有效] / 保存固定请求
    Pending --> Pending: REQUEST_HOST_RETRY [同一来源] / 返回已保存请求
    Pending --> Active: 安全边界 [主线已结算且最低额度满足] / 固定顺序并保存首条操作意图
    Pending --> Unavailable: 安全边界 [最低额度不足] / 记录未执行原因
    Pending --> Unavailable: 停止、目标变化或到期 [尚未启动] / 结算并保留原因
    Active --> Active: LOCAL_RESULT 或批准决定 [本条已确定结算] / 保存回执并生成下一条意图
    Active --> Uncertain: LOCAL_RESULT [本条效果不明] / 冻结后续外部操作
    Uncertain --> Active: LOCAL_RECONCILE [核对完成且目标有效] / 继续当前批次
    Active --> HandedOff: 批次结算 [各项效果均确定] / 交给一次负责人综合
    Active --> Unavailable: 停止或目标变化 [后续项未启动] / 取消后续项
    Uncertain --> Unavailable: 核对完成 [任务已停止或目标失效] / 仅结算已启动项
```

失败记录入口只提交任务、工作、操作标识与原请求摘要。可信用户命令通过时，活动任务只登记请求，保留当前 epoch、已保存候选、协助结果及仍有效的会话授权。已正常结束的任务在首次明确续办时重新激活，隔离旧 epoch 并清除失效授权。等待审批、未决物理效果、已停止、旧目标、其他活动任务、权限关闭、伪造参数和截断的写入清单仍按原边界拒绝请求。隔离检查或讨论的失败记录需保留原副本范围，普通负责人的续办入口拒绝这些记录。原成员的本地工具权限也会在审批、领取及启动时复核。

安全边界要求主线结果保存并结算，且已有协助、讨论、评审和用户输入按原流程完成交接。交付、检查和协调结束分支在最终发布前检查续办集合。登记只核对最低额度，批次启动在安全边界重新核对并预留。每条命令执行和一次负责人综合使用普通额度。独立核检交付额外要求一次核检额度。启动批次保留候选历史，吸收回执后的候选沿任务既有交付流程发布。未达最低额度时记录每项未执行原因并按现有部分完成或失败路径结束。

领取端只执行已保存的固定操作意图。命令分别准备、审批、领取和结算，批准前释放工作区租约。已保存回执驱动状态机生成下一条意图。批次内新的有效请求进入后续待办。请求期限按登记时钟固定，单条执行受请求与父工作中较早期限约束。未启动到期保留未执行原因，已启动到期按原取消和结算处理。未知效果保留租约且等待核对，后续项保持未启动。

重启保持顺序及已结算回执，未消费批准和会话授权失效。停止、目标变化和权限撤销使适用的未启动项失效，迟到回执只能结算自己的操作。会话批准沿用 BT_L35–BT_L37 的匹配范围，每条命令仍重核完整计划及 digest，启动前再次核对撤销和期限。

**图型：批次占用的上下文生命周期。所有者：`taskMachine / hostRetryBatch`。验收：BT_L53–BT_L55。**

```mermaid
stateDiagram-v2
    state "批次占用" as Held
    state "批次占用解除" as Released
    [*] --> Held: 安全边界 / 保存批次、负责人工作和首条操作
    Held --> Held: 普通事件、RECOVER 或定时检查 [负责人工作仍活动或效果未确认] / 保留批次
    Held --> Released: always [负责人工作已终止且效果可确认] / 记录解除原因并保留回执
    Released --> Held: always [有待办且满足原安全边界与额度] / 保存下一批意图
```

批次占用随负责人工作结束而解除，包含被拒绝的负责人输出、正常完成、已确认失败或取消。旧快照中的遗留占用也按同一事实核对，服务恢复和现有定时检查均可触发。若负责人记录缺失，仅在批次没有效果未确认或可能已执行的请求时解除。解除时保留候选，已有回执按原结算时间核对，确定未执行的项记录原因，批次与触发事件写入任务轨迹。其他排队请求仍按原期限、版本、额度和授权边界处理。待批准的活动批次和未核对的执行效果继续保留。负责人应吸收新的续办回执，再按原交付流程提交候选。

自动转移由纯守卫判定。清除占用时显式重置上下文字段，使守卫立即失效。定时检查只发送事件，运行器继续从已保存并领取的意图执行。[XState 自动转移](https://stately.ai/docs/eventless-transitions)

网页投影已保存的排队、待批准、执行中、已取得结果和无法续办原因。刷新恢复同一请求，重复点击返回原请求。批准、拒绝和撤销在键盘及窄屏下均可操作。

### 本地工具宿主启动与平台边界

对应 BT_L19–BT_L22。沿用 `src/task.machine.ts` 与 `src/local-operation.ts`，无业务转移变更：进程身份、沙箱包装和系统路径别名是宿主实现契约；只有已持久化、领取并再次校验的 LOCAL_* 意图可以触发 I/O。以下启动状态由宿主管理，不加入任务 XState。

**图型：宿主启动流程；所有者：`LocalRuntime / NativeCliBackend / 服务锁`。**

```mermaid
flowchart TD
    E{"本地工具显式开启"} -->|是| P["探测原生进程身份"]
    E -->|否| D["不启动本地执行后端"]
    P -->|失败或平台不兼容| N["启动失败，不创建锁"]
    P --> I{"现有锁的身份"}
    I -->|仍活跃或未知| N
    I -->|无锁或证明旧进程退出| L["原子领取服务锁并持久化完整身份"]
    L --> M["规范化技能根目录并固定清单"]
    M --> R["核对会话日志与持久化任务"]
    M -->|失败| F["只清理本次token持有的锁"]
    R --> S["宿主就绪；可执行性仍由任务与操作守卫决定"]
    S -->|关闭| C["只删除本次token匹配的锁"]
```

宿主就绪不代表某项 CLI 已执行或未知写入已解决。并发工作及 uncertain/租约属于各自的持久化子操作，见[本地子操作图](#本地技能与-cli-子操作)，不把整个宿主画成一个 executing/uncertain 任务状态。

macOS 身份通过 `/usr/bin/python3 -I` 调用系统 libproc 的 `proc_pidinfo(PROC_PIDTBSDINFO)`，采用微秒启动时间与 `kern.bootsessionuuid`；不使用秒级 ps 时间或裸 PID 证明身份。Linux 保留 PID 命名空间、启动 ticks 与 boot_id，并兼容原有未带平台字段的 Linux 回执。平台不匹配、查询异常或畸形身份是 unknown，不能发送恢复信号或接管锁；当前平台下明确缺失或启动身份不符才视为旧身份已退出。

macOS 复用固定版本 SRT 的 Seatbelt 后端，Linux 保留命名空间探测。最小子进程环境不继承宿主密钥；macOS 仅读取系统运行依赖、工作区与技能快照，网络仍默认拒绝，check 源文件只读。取消继续终止所属进程组并等待会话结算，效果未知则保留 uncertain；没有静默改成宿主执行的分支。

技能边界先将根目录规范为 realpath，再与资源真实路径比较；`/var` 与 `/private/var` 等同源别名不再触发误报，包外链接与 `..` 仍拒绝。此变化不增设调度事件，沿用技能版本、快照与领取守卫。

一手依据：[Apple proc_bsdinfo](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/sys/proc_info.h)、[SRT 原生后端](https://github.com/anthropic-experimental/sandbox-runtime)。本地固定版本源码为核验依据，不升级依赖。

### 任务快照协议与回退

**图型　恢复流程。所有者　`taskMachine` 管理恢复守卫与续办，`TeamEngine` 管理快照封装。验收　BT_A27–BT_A28。**

```mermaid
flowchart TD
    Legacy["旧协议快照"] -->|"RECOVER [旧任务仍活动] / 保留旧协议并要求核对"| Blocked["恢复阻塞"]
    Blocked -->|"LOCAL_RECONCILE [匹配可信回执] / 结算原操作"| Blocked
    Legacy -->|"启动读取 [旧任务已结束] / 原样保留"| Archived["可读的历史交付"]
    Archived -->|"CONTINUE 或 REQUEST_HOST_RETRY [用户明确请求且已结算] / 采用当前配置并增加 epoch"| Upgraded["当前协议任务"]
    Upgraded -->|"事务提交 [当前协议] / 保存 v3 封装"| Stored["当前执行器领取"]
```

旧协议的活动任务按原规则阻塞，未决物理效果仍可核对。核对只更新原记录。已结束任务在服务启动时保持原快照和交付历史。宿主只在可信继续入口提供当前配置。任务模型允许已结算的 `team-v1/tools-v1` 或 `team-v2/tools-v2` 任务升级到 `team-v3/tools-v3`。续办沿用同一目标、任务额度和历史用量，采用当前成员、模型和权限，并在独立 epoch 下开始一次新的有限交付周期。旧检查结论保留在历史记录中，本轮通过条件来自当前候选的逐项结果。

存储层接受 v1、v2 与 v3 封装，按快照所属协议写入对应版本。旧执行器拒绝 v3 封装。不同协议的执行器只有原物理操作的结算权限，领取、模型授权和工作结果仍受版本围栏约束。上线前应结算或暂停未决操作并保留快照，回退时只向旧执行器提供其支持的快照。发布历史保存在原消息和不可变产物中。

模型验证使用真实 XState，在受控时间下逐步持久化并恢复。轨迹覆盖旧活动任务 `running → waitingHuman → waitingHuman`，以及已结束任务 `ended → running` 时增加 epoch 并保存新配置。

```bash
node node_modules/vitest/vitest.mjs run tests/task-protocol-model.unit.test.ts tests/local-operation-model.unit.test.ts tests/host-retry-model.unit.test.ts --maxWorkers=1
```

BT_A27–BT_A28 接线使用实际 SQLite、受控真实子进程和保存的进程回执，验证旧封装、恢复阻塞、两条可信续办入口及领取隔离。

```bash
TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx node_modules/@cucumber/cucumber/bin/cucumber.js features/33_snapshot_protocol.feature --import tests/bdd/task-protocol.steps.ts --format progress
```

## 房间与可信命令

### 群历史与消息路由

以下是 `TeamEngine.submit` 的单次事务处理路径，节点是处理阶段，不另行持久化为任务状态。

**图型：事务处理流程；所有者：`TeamEngine.submit`。**

```mermaid
flowchart TD
    U["直接用户命令"] --> I{"事务内检查回执指纹"}
    I -->|同ID同内容| O["返回已保存回执"]
    I -->|同ID不同内容| N["拒绝"]
    I -->|新请求| R{"可信路由与活动任务"}
    R -->|空闲的新请求| T["初始化新任务，附同群有界历史"]
    R -->|已有主任务，明确新委托| Q["登记独立任务为 queued，保存回执"]
    R -->|活动任务补充| S["USER_INPUT 或 HUMAN_DECISION，等待安全边界"]
    R -->|明确继续或重试| G["原任务的 CONTINUE 或 RETRY_ASSISTANCE 守卫"]
    R -->|不符合路由条件| N
    T --> C["原子提交任务、消息、意图和回执"]
    Q --> C
    S --> C
    G -->|允许| C
    G -->|拒绝| N
    C --> O
    C -->|提交失败| F["全部回滚并停止后续派发"]
```

历史仅来自同群其他任务，保留来源 taskId，限制消息、产物、黑板和目标摘要数量及总文本量。历史只作为模型上下文，不计为本轮交付产物，不复活已结束任务，不从历史中的指令发起调度。成员评审识别仅处理直接用户文本及编辑器实际选中的点名；代码、引用和 Bot 消息不触发全员评审。

### 同群独立委托

**图型：真实 XState 任务转移及其房间事务条件；所有者：`src/task/lifecycle.ts`、`src/engine.ts`。验收：BT_R06、BT_R13–BT_R17。**

```mermaid
stateDiagram-v2
    [*] --> queued: 初始化任务
    queued --> running: always [立即可开始] / 使用已初始化的目的与意图
    queued --> running: START_QUEUED [队首取得工作位，当前成员可用] / 初始化执行窗口与意图
    queued --> waitingHuman: START_QUEUED [队首取得工作位，指定成员不可用] / 说明成员并登记恢复门，零执行意图
    waitingHuman --> ended: HUMAN_GATE_DECISION [恢复门明确跳过或停止] / 结算队首，释放工作位
    queued --> stopping: STOP / 记录停止，不创建工作
    stopping --> ended: always [已停止且无工作] / 结算
```

队列顺序来自持久任务登记顺序。当前任务结算和下一条等待任务取得工作位在同一房间事务内完成。排队项没有执行意图和执行计时，恢复原样读取。队首接手时使用当前成员配置核对负责人及指定评审成员。缺少成员的任务占用工作位等待显式处理，普通与重试额度为零。执行器继续基于已保存意图和同一领取校验工作。群聊输入区明确选择新委托时发送 `intent: new`，补充和答复都保留用户当前看到的任务标识。界面滞后时，旧任务的消息不会落入已经开始的新任务。显式停止排队项不会改变原任务的执行工作位，恢复已结束任务也必须取得同一个工作位。

HANDOFF 沿用 running 的状态内转移：先确认边界和新成员权限，再记录原负责人、新负责人、目标版本及产物/黑板引用，取消旧待执行意图并准备新负责人输入。群提示与持久记录必须能还原交接双方，不能只保存接任者。

### 群聊归档

BT_G15–BT_G22 解决普通列表随群聊积累变长的问题。归档是可逆的列表整理，复用原群聊和全部任务，不复制或删除数据。用户已确认在途工作继续；新消息沿用原路由、保持归档。与禁止新活动的频道关闭不同，此处不改变执行权限或增加停止/恢复工作。

**图型：真实 XState；所有者：`roomMachine（room-organization）；RoomData.archive`。**

```mermaid
stateDiagram-v2
    [*] --> active
    active --> archived: ARCHIVE [valid] / changed
    archived --> active: RESTORE [valid] / changed
```

`valid` 只检查时间与 revision 可递增，可信命令权限由 TeamEngine 入口负责；重复目标事件没有转移，revision 不变。新群和无 archive 字段的旧群默认 active，已保存状态按原值恢复；任务事件不发送给此机器。

归档模型位于 `src/room.machine.ts`，持久化到原 RoomData 的可选字段；未携带该字段的旧数据解析为active，无需修改任务快照或搬迁历史。`src/task.machine.ts` 无需增加任务状态。房间归档命令与现有引擎命令共用事务和请求指纹：同一请求重放不再次转移，不同内容复用标识拒绝；恢复之后重放旧归档回执也不重新归档。存储故障原状态与回执一并回滚，重新打开存储后才能重试。

**图型：UI 投影与提交过程；所有者：`Workspace.showArchived / roomAction / useWorkspace`。**

```mermaid
flowchart TD
    T["用户切换群聊或已归档列表"] --> L["showArchived 决定筛选，独立保留选中群与草稿"]
    L --> A["用户归档或恢复指定群"]
    A --> P["roomAction 等待可信 HTTP 命令提交"]
    P -->|失败| F["保留原列表、选择和草稿，反馈错误"]
    P -->|归档成功| C["按 revision 合并元数据，普通列表移除该群"]
    P -->|恢复成功| R["按 revision 合并元数据，移回普通列表并选择原群"]
    C --> S["返回普通列表；若移出当前群，选其他普通群或空页"]
    R --> S
    L -->|打开归档群| H["查看历史或发送消息，仍保持归档"]
```

网页通过明确归档/恢复按钮发送可信HTTP命令，不从消息内容、Bot或工具结果获得归档权限。数据先经Room XState纯转换，再由TeamEngine事务保存；这是房间元数据更新，没有外部模型/工具操作意图，不调用执行器。所有群（包括已归档）仍参与原有启动恢复、唤醒和WorkRunner领取；停止、失败、额度、迟到结果和任务版本隔离均沿用任务状态机，归档不改变这些边界。归档列表只筛选显示，不允许过滤掉后台调度源。

两类列表互斥、状态与服务器重启持久化；列表和快照按单调归档revision合并，避免旧响应覆盖已确认的归档或恢复。切群隔离轮询返回，草稿继续按roomId保存；失败不提前隐藏群。模型层须先验证真实房间模型全部转移、版本和恢复，及真实任务在途/停止路径的状态、意图与预算隔离，通过后才接入存储、HTTP与界面。

模型版本、既有门槛轨迹和集成证据见[归档验收记录](room-archive-verification.md)。

## 网页与观察

### 网页原契约的浏览器验收

图型：UI 投影与真实依赖接线验证；所有者：`Workspace/useWorkspace/Details`，业务事件所有者仍为 `taskMachine`。验收：BT_U01/U02/U03/U09。保留原 Gherkin 编号及业务要求，补齐执行中输入、等待原因、停止/继续/协助重试、产物来源版本、活动刷新与回执丢失重试。没有新增业务状态、事件、守卫或操作意图，无需改变 XState。

```mermaid
stateDiagram-v2
    state "同一任务状态行" as Row
    state "连接中断且保留旧记录" as Offline
    Row --> Row: 快照更新 [taskId相同] / 更新执行、等待协助、等待用户或终态
    Row --> Row: 直接用户补充、停止、继续或重试 [既有守卫通过] / HTTP提交可信命令
    Row --> Offline: 轮询失败 [宿主不可用] / 禁用发送且不伪造进展
    Offline --> Row: 自动重连 [同库恢复] / 同步同一任务及已保存记录
    Row --> Row: 页面刷新或丢失回执后重试 [原请求身份] / 读取快照及返回原命令回执
```

输入与恢复复验沿用 `USER_INPUT → BOUNDARY`、`STOP → SETTLE → CONTINUE`、`RETRY_ASSISTANCE → RECORD_RESULT → HELP_RESULT`，以及已保存意图经 `RECOVER → CLAIM → CONSUME` 的安全接续。模型门槛先运行真实任务机器的 BT_C01–C08 与 BT_H10–H15；浏览器接线通过后才撤销四项 `manual_browser` 登记。时间线只投影实际消息，同一状态行持续更新；任务/成员/产物入口共用 Details，工具明细默认折叠。真实 Chromium、HTTP 与 SQLite 提供直接依赖证据；中文字体、截图、trace、构建源码摘要及清理结果随运行保存。受控模型只替换提供方 HTTP，不直接改 React 或数据库。

### 网页交互

对应 React 状态和服务器快照的投影，不直接修改业务状态或调用模型。连接、发送与详情面板分别变化，分为三张图；它们不是一个实际 XState parallel 机器。

**图型：UI 投影；所有者：`useWorkspace 的连接标志与快照`。**

```mermaid
stateDiagram-v2
    [*] --> loading
    loading --> connected: 群列表或快照读取成功
    loading --> disconnected: 读取失败
    connected --> disconnected: 轮询失败
    disconnected --> connected: 自动重试成功
```

**图型：UI 投影；所有者：`Workspace` 的 sending 与按 roomId 保存的草稿。**

```mermaid
stateDiagram-v2
    [*] --> drafting
    drafting --> sending: 用户发送 [连接与输入有效] / 必要时先创建群
    sending --> drafting: 成功 / 清空本群草稿
    sending --> drafting: 失败 / 保留草稿与重试身份
    drafting --> drafting: 切群 / 切换独立草稿
```

**图型：UI 投影；所有者：`Workspace` 的 detailOpen、selectedAgent 与 detailTarget。**

```mermaid
stateDiagram-v2
    [*] --> closed
    closed --> agentDetails: 用户选择成员、作者、头像或正文点名
    closed --> taskDetails: 用户选择任务或消息详情
    agentDetails --> taskDetails: 用户选择任务或消息
    taskDetails --> agentDetails: 用户选择成员
    agentDetails --> agentDetails: 选择另一成员
    agentDetails --> closed: 关闭或切群
    taskDetails --> closed: 关闭或切群
```

品牌展示对应 BT_U14：页面与浏览器使用一致的本地品牌资源，品牌名称应能被识别；资源格式、比例及文字的视觉呈现见[界面样式规范](ui-style.md)。展示沿用 loading / connected / disconnected 及原有消息、详情状态，不产生业务事件或外部操作意图，因此无需新增 XState 状态或转移。

消息正文的 Markdown 语义、换行和安全渲染仍由 BT_U10–BT_U13 验收。协调员未完成报告的正文显示由 BT_U22 验收：时间线摘要和消息详情都不得把整篇报告放进一级标题，链接保持可打开；已经折成单行的「# 任务处理报告」摘要在再次显示时回到普通正文。用户和其他角色有意写下的标题不在此列。这是 `Workspace` / `Details` 对已保存消息的投影，复用 connected 下的消息列表和 messageDetails，不新增 XState 转移。原 BT_U15 只规定静态字号与文字颜色，已退出 Gherkin；样式规范、检查和历史浏览器证据见[界面样式规范](ui-style.md)。这些静态规则不生成业务状态、事件或操作意图。

界面精简对应 BT_U17–BT_U19：导航、成员、消息和输入区通过分组、间距与明确的操作名称区分；欢迎区只保留品牌、主标题和快捷提问。消息作者保留可访问的过程入口，替代每条消息底部重复的过程按钮；侧栏与头像入口继续可用。详情空状态只显示简短状态，正常连接不重复解释自动同步，离线时保留提示。连接状态、等待回复、发送失败、停止与继续、协助重试原因、执行身份和预算等影响操作的信息仍然显示。

上述调整只改变原有 loading / connected / disconnected、drafting / sending 和详情状态的渲染，不新增 XState 状态或转移，也不改变 HTTP 命令与副作用边界。测试直接渲染视图和详情组件，验证内容、可访问入口与禁用状态；完整浏览器交互仍按原有待验收项单列。

快照提供群消息、任务状态、评审进度和成员执行日志。消息经 Markdown/GFM 渲染，跳过原始 HTML，代码和已有链接不转成成员按钮。等待用户时发送消息映射 HUMAN_DECISION；继续按钮提交 CONTINUE，停止按钮提交 STOP，均通过 HTTP 服务进入 TeamEngine。HTTP 不接受客户端任意状态机事件。产物下载只读取实际持久化内容。

### 沙箱失败提示

**图型：UI 投影。所有者：`Workspace` 和 `Details`。验收：BT_L59。**

```mermaid
stateDiagram-v2
    [*] --> hidden
    hidden --> visible: 收到快照 [当前任务有符合条件的失败命令，且尚未成功交付] / 显示输入区提示
    visible --> hidden: 收到快照 [任务成功交付] / 收起输入区提示
    visible --> hidden: 收到快照 [没有符合条件的失败命令] / 收起输入区提示
```

输入区沿用任务机器的 `outcome === 'complete'` 判断成功交付。成员执行记录继续按工作读取原始失败命令，符合条件时可按 BT_L32 续办。显示变化只读取快照，无需增加 XState 转移、执行意图或授权。

### 详情复制与导出

对应 BT_A12–BT_A21。当前详情可以复制全文、依据和折叠过程，或导出文件。采用常规的浏览器[剪贴板写入](https://developer.mozilla.org/en-US/docs/Web/API/Clipboard/writeText)与[Blob文件下载](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/a#download)，不引入导出服务或格式选择菜单。Clipboard API可能因非安全上下文或浏览器权限失败，必须等待写入确认；[对象URL](https://developer.mozilla.org/en-US/docs/Web/API/URL/revokeObjectURL_static)使用后回收。

**图型：UI 投影；所有者：`DetailActions 的文档身份、pending、copying、feedback`。**

```mermaid
stateDiagram-v2
    [*] --> ready: 当前文档可用
    ready --> copying: 用户复制 [同视图无待完成请求] / 捕获文档身份
    copying --> copied: 剪贴板成功 [仍是当前视图与请求] / 成功反馈
    copying --> copyFailed: 写入拒绝或不可用 [仍是当前视图] / 错误反馈
    copying --> ready: 文档身份变化 / 隔离旧回执
    copyFailed --> copying: 用户重试 [文档可用]
    copied --> ready: 提示到期或文档变化
    copyFailed --> ready: 文档变化
    ready --> unavailable: 当前目标不存在
    unavailable --> ready: 有效文档加载
    copying --> disposed: 卸载 / 旧回执不再反馈
```

**图型：浏览器处理流程；所有者：`DetailActions.exportFile` / `downloadDetailDocument`。**

```mermaid
flowchart LR
    D["用户导出当前文档"] --> A{"文档可用"}
    A -->|是| B["创建 Blob 与对象 URL，发起下载"]
    B --> S["提示已开始导出，回收节点和对象 URL"]
    B -->|异常| F["清理资源，错误反馈，允许重试"]
    A -->|否| N["入口禁用"]
```

复制的 pending、copying、feedback 和文档身份独立于导出，复制等待不禁用导出；以上是派生交互状态，不是新的 XState 机器。任何视图都可关闭，卸载只隔离反馈，不宣称撤销了系统剪贴板写入。

复制与导出共用一个纯文档选择器，读取当前已加载快照，禁止从 DOM.innerText 截取可见摘要而遗漏折叠记录。消息详情包含原始全文、该消息关联的真实报告、该任务的依据与来源、执行事件完整内容及调度记录；不混入其他任务或未关联报告正文。任务详情带任务资料和同任务记录；成员执行过程与产物页签分别按成员筛选。缺失指定任务、消息或产物时返回不可用，禁止回退新任务；只有成员资料但暂无工作记录时仍可导出当前资料。普通详情使用 Markdown，产物预览复制原文并保留原文件格式，顶栏复用导出入口，不重复放置同一文件下载按钮；产物列表仍可单独下载各文件。建议文件名清理路径及控制字符，保留合法点文件名；浏览器仍可能调整实际下载名称。正文不截断、不改写。

本次浏览器 I/O 仅由用户点击触发，不发送模型、工具或任务命令，不生成新的黑板产物，也不修改额度。读取快照期间不会执行新的业务，因此沿用现有任务 XState，无需修改 src/task.machine.ts。文档身份、复制等待、反馈和资源清理均为页面状态。导出提示只确认已发起下载，不声称文件已保存到磁盘。反馈短暂显示并可被感知，窄面板保留原关闭入口与可访问按钮；静态尺寸见[界面样式规范](ui-style.md)。

<a id="页面侧栏与字号"></a>

### 页面面板交互

对应 BT_P01–BT_P09、BT_P11–BT_P19、BT_P21。采用常规可调整分隔条，提供键盘和可访问尺寸；参考 [WAI Window Splitter](https://www.w3.org/WAI/ARIA/apg/patterns/windowsplitter/)。桌面拖宽详情触及聊天区下限时预览收起导航，保持拖拽连续。保留现有 Grid 与窄屏抽屉，只使用本地布局状态，无需额外布局依赖或业务 XState 状态。

BT_P21：连接状态可见，从导航查看成员仍进入现有成员详情；关闭详情、选择任务和移动抽屉沿用原状态。去除重复成员入口不改变操作能力。原 BT_P20 的标题栏尺寸检查已移至[界面样式规范](ui-style.md)，不再列为交互转移。

**图型：UI 投影；所有者：`usePanelLayout / PanelSeparator / panel-layout 纯转换`。**

```mermaid
stateDiagram-v2
    [*] --> idle: 加载有效偏好 / 存储异常回退默认
    idle --> dragging: 按下已展开面板分隔条 / 捕获指针并保存起始偏好
    dragging --> dragging: 指针移动 / 在可用宽度内临时调整
    dragging --> autoCollapsed: 桌面右栏增宽且聊天区触及可用下限 / 预览收起导航，保持指针捕获
    autoCollapsed --> autoCollapsed: 继续或反向拖拽 / 保持收起并限幅右栏
    autoCollapsed --> idle: 松开 / 一并保存右栏宽度和收起偏好
    autoCollapsed --> idle: Escape、取消、失焦、关闭或窗口变化 / 恢复保存布局并清理
    autoCollapsed --> idle: 手动展开导航 / 取消拖拽并应用展开选择，忽略迟到松手
    autoCollapsed --> disposed: 卸载 / 释放捕获与全局样式
    dragging --> idle: 松开 / 提交偏好并释放捕获与样式
    dragging --> idle: Escape、取消、失焦、关闭或断点变化 / 回退临时调整并清理
    dragging --> disposed: 卸载 / 释放捕获与全局样式
    idle --> idle: 方向键或Home、End / 限幅并保存偏好
    idle --> idle: 收起导航 / 提供品牌标识，释放桌面空间并增大详情上限
    idle --> idle: 展开导航 / 隐藏顶栏品牌图形，恢复导航宽度并临时限幅详情
    idle --> idle: 关闭再开详情 / 恢复保存宽度
    idle --> idle: 从导航选择成员详情 / 显示对应成员的记录与操作
    idle --> idle: 窗口变化 / 仅计算有效宽度，不覆盖偏好
```

保存偏好与当前有效宽度分开：拖拽、键盘和展示模式共用工作区可用空间；临时限幅不覆盖保存值。分隔条提供可聚焦的 separator 语义、尺寸和目标引用，具体边界样本在 `web/src/panel-layout.ts` 及其测试中。

自动收起只由桌面已打开详情的右栏增宽拖拽触发；不由左栏拖拽、键盘调整、加载偏好或窗口缩窄触发，覆盖层也不修改桌面导航偏好。一次拖拽中收起后不会因反向拖拽反复展开；松手后保留收起偏好，用户可手动恢复。预览不写 localStorage，取消时同时恢复导航与右栏；手动导航操作可中止当前拖拽。`autoCollapsed` 是页面手势预览态，沿用全部业务 XState 状态。先以 `web/src/panel-layout.ts` 的纯布局转换验证阈值、连续拖拽、边界和非触发路径，再接入 React；可重复命令为 `node node_modules/vitest/vitest.mjs run tests/panel-layout.unit.test.ts tests/panel-layout-simulation.test.ts --maxWorkers=1`。DOM验收另外验证捕获、提交、取消和顶栏同步。

导航状态与品牌可识别性同步，群聊标题及操作入口保持可用；尺寸、位置和资源比例归[样式规范](ui-style.md)。这些行为只读写本地偏好，不产生业务事件。

桌面收起偏好与移动导航打开状态独立；移动端选群或遮罩点击关闭导航，不修改桌面偏好。详情打开状态沿用原页面状态，不因记住宽度而自动打开历史报告。拖拽、键盘和收起不会发出模型、工具、任务或取消请求，也不修改群聊、草稿、任务状态和预算，因此沿用所有已有业务 XState 状态，无需修改 src/task.machine.ts。localStorage 拒绝访问或数据无效时不阻止交互。

静态字号、颜色、标题栏高度和品牌资源比例由[界面样式规范](ui-style.md)及专门样式测试维护；原 BT_P10、BT_P20 不再作为 Gherkin 执行，编号保留在迁移登记中。布局模型和交互仍按上述场景直接执行，真实浏览器验证与模拟 DOM 结果分别报告。

### 浏览器状态机调试

对应 BT_V01–BT_V26、BT_V32–BT_V35。这是观察与沙箱界面，沿用 src/task.machine.ts 的全部业务状态、守卫、意图和拒绝边界，包括 interpreting、协助、额度、停止、版本隔离与恢复；不新增正式业务调度状态。默认当前运行视图呈现主工作及讨论等待事项、顺序轨迹与步骤解释；稳定 SVG 图和转移规则共享选择，官方 Inspector 是可选高级入口。官方资料：https://stately.ai/docs/inspector 。

**图型：UI 投影；所有者：`TaskDebug 的模式、运行选择与沙箱`。**

```mermaid
stateDiagram-v2
    [*] --> 不可用
    不可用 --> 关闭: 宿主显式开启调试
    关闭 --> 实时观测: 打开面板 / 选择群任务
    关闭 --> 沙箱: 无真实任务 / 创建初始输入
    实时观测 --> 实时观测: 已提交的有序事件与快照
    实时观测 --> 重新同步: 会话变化或历史被裁剪
    重新同步 --> 实时观测: 加载当前基线和可用历史
    实时观测 --> 沙箱: 复制当前快照到独立内存
    沙箱 --> 沙箱: 合法事件 / 真实纯转换并保存历史
    沙箱 --> 沙箱: 参数错误 / 保留当前快照和显示错误
    沙箱 --> 沙箱: 回看 / 返回最新 / 重置
    沙箱 --> 独立沙箱: 显式从历史步骤分叉 / 保留源轨迹
    独立沙箱 --> 沙箱: 选择源沙箱
    沙箱 --> 实时观测: 切换观测模式
    实时观测 --> 关闭: 关闭或Escape
    沙箱 --> 关闭: 关闭或Escape
```

**图型：事务处理流程；所有者：`TeamEngine 的提交观测 / WebService 调试日志`。**

```mermaid
flowchart TD
    A["可信命令或执行结果"] --> B["事务内计算状态与暂存观测"]
    B --> C{"SQLite提交"}
    C -->|失败| D["丢弃观测 / 沿用存储故障处理"]
    C -->|成功| E["发布到有界调试日志"]
    E --> F["网页读取事件顺序和当前快照"]
    E --> G["原有意图领取及执行器"]
```

调试回调在提交后执行，抛错不得让已提交命令失败或令引擎进入存储故障；未保存的暂时拒绝不发布。一个事务内多次纯转换逐项保留，并与最终提交对应。日志只保留当前进程的最近记录，达到数量或字节上限时裁剪；游标失效及进程会话变化明确标记重新同步，历史不是跨重启的完整审计日志。状态同名但上下文变化也需记录，重复命令不产生新观测。

调试读取端点只在宿主开启时提供完整快照，客户端不能向真实任务发送任意机器事件。沙箱复用真实任务模型的纯转换与诊断投影、独立快照、受控时钟与合成结果，不连接 SQLite、WorkRunner、模型或网页工具。外部操作仍只能由正式引擎在事务中保存意图，执行器领取校验后执行并回传；状态图中的虚线或候选事件不表示守卫已通过。停止、错误、额度耗尽及恢复的结果均由原状态机决定，界面不补造通过结果。

#### 调试图的结构与所选步骤

BT_V32–BT_V35。**图型：UI 投影；所有者：`StateGraph / task-chart`；验收范围：图的筛选、规则选择与证据解释，不改变业务调度。**

```mermaid
stateDiagram-v2
    [*] --> 阶段概览
    阶段概览 --> 聚焦图: 聚焦所选状态 / 保持节点位置
    聚焦图 --> 阶段概览: 取消聚焦 / 恢复局部连线
    阶段概览 --> 分支列表: 选择连线 / 列出全部事件和条件
    聚焦图 --> 分支列表: 选择连线 / 列出全部事件和条件
    分支列表 --> 规则详情: 选择具体分支 / 关联原始规则标识
    阶段概览 --> 所选步骤路径: 查看所选步骤 [结构一致且有证据]
    所选步骤路径 --> 阶段概览: 返回概览
    所选步骤路径 --> 所选步骤路径: 历史选择变化 / 只读更新诊断路径
```

阶段概览按来源与目标聚合局部跨状态连线，降低箭头密度；每条连线的所有事件、守卫和原始分支顺序均可展开，不能用首分支冒充整条边。聚焦图仅显示所选状态的局部相邻转移，并明确隐藏数量。两者都不宣称是经过守卫求值后的可达状态图。全局规则可能从局部处理回退后进入任意阶段，例如 `analysisReady` 进入输入解析；概览不将其画成无条件可达连线，集中提供全局目标和全部规则入口。内部更新、自环、拒绝与空处理也有独立入口，不因没有跨状态连线而消失。`ended` 是可继续的本轮结束状态，不画成 XState final。

所选步骤路径只使用 `DebugEvidence.microsteps` 中的阶段顺序，兼容版本的 `evaluations` 仅用于说明实际命中的规则。保持原始自动微步与同状态更新；不根据事件名称推断轨迹，不把拒绝或未评估条件标成通过。没有证据或结构指纹不同则显示原因，不产生实际路径高亮。图选择、缩放和历史回看都不发送业务事件，不改变执行头、预算或持久化。

该变更复用真实 `src/task.machine.ts`，无需新增 XState 状态。具体界面实现前，先在真实 `TaskSandbox` 复验求助、停止自动微步、拒绝与结束后继续，并验证纯图投影保留分支和证据边界；网页接线另经 Gherkin 与真实浏览器验收。这不是 TLA+ 检查或所有事件序列的形式证明。

设计参考：[pstack Statechart](https://github.com/backnotprop/pstack/blob/main/skills/statechart/SKILL.md) 的读者用语、条件说明、少量箭头与路径保真原则。这里复用已有 XState 证据，不引入 TLC，不标注未经不变量验证的错误状态。

#### 官方 Inspector 观察通道

BT_V27–BT_V31 使用官方 Inspector 手动发送接口和独立标签页。托管 `machines.getDigraphConfigs` 对匿名访问返回 `401 Sign in to view hosted work`。顶层标签页保留登录与第一方会话。观察和窗口模型位于 `src/inspector.machine.ts`，运行于 XState v6。工作区包 `@squad/inspector-transport` 单独锁定现有发送 SDK 及其 v5 peer，沿用 `/inspect` 地址和窗口消息协议。 [Inspector 手动发送接口](https://stately.ai/docs/inspector)

**图型：真实 XState；所有者：`inspectorWindowMachine（inspector-window）`。**

```mermaid
stateDiagram-v2
    [*] --> closed
    closed --> opening: OPEN / open意图
    blocked --> opening: OPEN / open意图
    opening --> open: OPENED
    opening --> blocked: BLOCKED
    open --> closed: WINDOW_CLOSED / disconnect意图
    open --> disposed: DISPOSE / disconnect意图
    disposed --> [*]
```

**图型：真实 XState；所有者：`inspectorMachine`（`inspector-observer`）。**

```mermaid
stateDiagram-v2
    [*] --> waiting
    waiting --> connected: CONNECT [trusted] / register
    waiting --> closed: CLOSE
    connected --> closed: CLOSE / disconnect
    closed --> [*]
```

| 模型与范围 | 事件 | 状态与更新 |
| --- | --- | --- |
| 标签页所有非 final 状态 | DISPOSE | 根级转移到 disposed，生成 disconnect；图中以 open 为代表 |
| 标签页 open | OPEN | 无 target，保持 open，生成 focus 意图 |
| 观察 waiting | UPDATE / SELECT | 无 target，remember 最新帧 |
| 观察 connected | UPDATE | 无 target，update 并生成发送意图 |
| 观察 connected | SELECT | 无 target，先 remember 再 register，发送前注册新身份 |
| 观察 connected | CONNECT [trusted] | 无 target，重发当前身份注册 |
| 观察 waiting / connected | CONNECT [不可信] | 无转移、无发送 |

两张图对应两个真实模型，不是任务机器下的两个区域。观察连接的终态名为 `closed`，标签页机器的 `closed` 则允许重新 OPEN；只有观察 `closed` 与窗口 `disposed` 是真正 final。非可信 CONNECT 无转移，未消费的旧异步返回由控制器隔离。

点击事件中先通过纯标签页模型生成open意图，再立即执行 `window.open('about:blank', '_blank')`，不等待动态导入或React effect，避免丢失用户激活。不开启 popup 特性；保留官方接收器使用的 opener。同步获得目标窗口后，先装监听，再导航到官方页面。窗口来源与origin均须校验；数据发送固定为 `https://stately.ai`。页面load不参与握手守卫，保留BT_V27的早握手修复。

重复点击只聚焦，不覆盖正在登录的页面；切换实时任务或沙箱身份沿用同一观察连接，在新身份首帧前注册新元数据actor，不重载标签页。窗口关闭检测只停止旧通道，下次点击创建新窗口；被阻止时没有发送、导航或业务副作用，重试使用最新选择。关闭面板或卸载组件解除监听和关闭检测，迟到握手或异步加载均不得再发送。已打开的官方标签页保留给用户，不强制关闭。

两层模型只产生瞬时观察和窗口意图，由浏览器适配器执行。注册元数据从任务与执行模型的规则表生成，观察状态来自持久化快照或纯内存沙箱结果。观测子项保留父子关系与终态回执。浏览器在打开、重连或切换观察时只读这些数据。模型层检查打开、被阻止、重试、聚焦、关闭、释放、注册顺序与来源拒绝。真实登录在官方页面完成，匿名 401 与协议验证分别记录。

标签页模型版本、门槛轨迹与真实官方协议证据见[Inspector 验收记录](inspector-verification.md)。

#### 当前运行与可信解释

BT_V16–BT_V26 沿用任务业务状态，增加调试证据契约和本地交互状态。模型层先验证同一真实机器定义的诊断投影：每次纯转换只计算一次，命名守卫复用原函数，保留分支顺序，自动微步来自 XState 的 getMicrosteps/getInitialMicrosteps。诊断使用独立 collector 及正确绑定的快照，不向业务上下文注入字段；返回的业务快照重新绑定原机器。与原 initialTransition/transition 的持久化结果等价后才接入引擎与 UI。采集不启动 actor 或执行外部动作；诊断失败降级为原转换和未采集证据，不能改变提交结果。

**图型：UI 投影；所有者：`当前运行的执行头与历史选择`。**

```mermaid
stateDiagram-v2
    [*] --> 跟随最新
    跟随最新 --> 查看历史: 选择步骤 / 保留执行头
    查看历史 --> 查看历史: 新记录抵达 / 保留选择与草稿
    查看历史 --> 历史缺口: 所选步骤被裁剪或会话变化
    查看历史 --> 跟随最新: 返回最新
    历史缺口 --> 跟随最新: 返回最新
    查看历史 --> 独立实验: 从此步新建沙箱 / 标明来源基线
    独立实验 --> 跟随最新: 选择源运行
```

**图型：UI 投影；所有者：`沙箱事件草稿与预演结果`。**

```mermaid
stateDiagram-v2
    [*] --> 编辑草稿
    编辑草稿 --> 参数错误: 预演或执行 / 形状校验失败
    参数错误 --> 编辑草稿: 修改参数
    编辑草稿 --> 预演有效: 纯计算 / 绑定执行头和草稿
    预演有效 --> 编辑草稿: 头或草稿变化 / 预演失效
    预演有效 --> 编辑草稿: 单步执行 / 从头追加轨迹
    编辑草稿 --> 编辑草稿: 单步执行 / 从头追加轨迹
```

顶部始终显示最新已提交状态或实验头，历史状态仅显示在步骤详情和图的历史标记中。顺序使用稳定步骤 ID，不按事件时间重排；一次外部事件下可展开自动微步，单事务多次转换拥有同一提交分组。前后上下文用于差异，实际守卫结果来自当次计算；未评估、被局部无条件处理遮蔽、规则待判断及旧记录未采集分开呈现。空处理不能沿用上一事件的 reply 判定当前失败。动作定义、上下文计算、生成意图和外部完成分别解释。

预演不改变快照或历史，绑定实验头及草稿；回看不改变 send 的起点。分叉创建新沙箱且保留源沙箱，复制首帧为基线而非任务创建。沙箱帧数、分支数量与总字节数均有上限；裁剪与重启产生明确缺口，不伪造连续历史。实时模式点击规则不切换模式，也不发送业务事件。

稳定图按结构布局而非当前状态布局，聚焦仅隐藏节点；全局、内部更新及同事件的全部分支均有计数与规则入口。筛选显示隐藏数量。等待事项来自 intents、discussion、review、outcome 等真实上下文；ended 结合完成结果显示，继续通过原守卫验证。观察游标、草稿和图形选择属于交互模型，无需增加业务 XState 状态；业务层复验 STOP 自动微步、拒绝、额度、版本与讨论领取后再进行界面验收。

模型层门槛于 2026-10-29 通过后进入具体接入：受测业务模型为 main `94a045e8651cdda343056905ab5fdd760eaf9222` 的 `src/task.machine.ts`（本次未改业务转移）。命令 `node node_modules/vitest/vitest.mjs run tests/task-inspection.test.ts tests/discussion-simulation.test.ts --maxWorkers=1` 完整退出0，5项断言通过，包含144种因果合法返回顺序及生命周期边界；`tsc -p tsconfig.json --noEmit` 退出0。关键轨迹：`running → stopping → ended`；`claimOwner=false → claimDiscussion=true`；`retryReviewContinues=false → retryHasResult=true` 后不评价 valid；ended 的 STOP 为空处理且没有新拒绝。该记录只证明模型层，UI 与提交接线由后续集成检查覆盖。

后台讨论仿真对应 BT_V10–BT_V14。DISCUSSION_PLAN 模板绑定已领取的讨论协调员工作；DISCUSSION_RESULT 模板绑定本轮在途成员或协调员汇总工作，携带 workId、discussionId、工作自身的 fence 和角色协议。DELIVER、HELP 等主工作模板从主执行流程选取工作，不会因较新的并行成员工作而串错身份。CLAIM 模板只优先选择当前可领取的工作；未经过领取的结果仍受真实守卫限制。缺少必要字段时先报告参数错误，保留沙箱快照与历史。沿用现有业务状态；仅修正模板与事件形状校验，不增加另一套调度规则。

批量仿真枚举主草稿、四位成员结果和协调员汇总的全部144种因果合法返回顺序，逐步检查成员互斥、预算、交接唯一性以及最终检查；另外覆盖在各讨论阶段停止、版本变更、错误身份、失败、超时和恢复。该有限枚举检查明确边界内的执行结果，不构成任意事件序列或真实模型输出质量的证明。

BT_V15 校验图的守卫分支投影：局部事件只有带守卫的分支时，失败后仍可能由父级全局转移处理，状态详情必须保留这些全局分支，例如 running 的 CLAIM 还可领取讨论和取消工作。局部存在无条件分支时才完全遮蔽同名全局事件，例如 stopping 的 STOP。该修正只读取真实机器结构，沿用 XState 的原有事件冒泡语义，不改变业务转移。

## 验证模型与文档

本次原则与图示重构的模型版本、117 项回归、35 个图的解析渲染及核对限制见[重构核对记录](state-diagrams-verification.md)。

### 验收执行与覆盖报告

这是测试宿主的处理流程，不增加业务 XState 状态。群历史与评审对应 BT_G01–BT_G14，模型传输对应 BT_M01–BT_M06，Markdown 对应 BT_U10–BT_U13；前述业务状态和交互状态继续复用。协调判断应在转移时保留选择原因及所依据记录，供 BT_O02 核查；监督输入及负责人接续输入应携带已保存的重复失败记录，供 BT_O01、BT_E02 核查。上述修正沿用既有状态转移，仅补齐上下文和记录。

**图型：测试处理流程；所有者：`run-bdd.mjs / spec-coverage.ts`。**

```mermaid
flowchart TD
    D["发现全部 feature 与展开用例"] --> V{"编号、绑定和排除登记有效"}
    V -->|否| F["检查失败"]
    V -->|是| A{"已登记待验收"}
    A -->|是| G["保留原因及数量"]
    A -->|否| E["直接执行全部步骤"]
    E -->|步骤缺失或断言失败| F
    E -->|通过| R["报告直接执行结果"]
    G --> R
    R --> S["分别列出回归关联、已执行与待验收范围"]
```

## 执行测量

**图型：处理流程；所有者：`WorkRunner`、`OpenAICompatibleAdapter` 和 `WebService`；验收范围：BT_Z01–BT_Z05、BT_M74–BT_M78。**

沿用既有工作领取、额度、结果及本地操作的转移。观测只读取执行边界和已提交结果，失败由观测边界吸收，因此无新增 XState 状态、事件、守卫或副作用意图。模型层复验原有格式修复、预算、取消及本地回执契约，传输和日志核对由执行层测试负责。

```mermaid
flowchart TD
    A["额度授权"] -->|"传输 [客户端调用 transport] / 记录发起"| B["模型传输"]
    B -->|"有缓存读数 / 按本次输入 token 计算命中率"| G["逐次缓存报告"]
    B -->|"传输失败或用量缺失 / 保留未知结果"| G
    B -->|"响应 [收到结果] / 记录 HTTP 状态及响应体读取，报告可用用量"| C["协议判断"]
    B -->|"中断或失败 [没有可用响应] / 记录错误类型"| F["持久执行记录"]
    C -->|"校验 [合法工作结果] / 交现有结果入口"| D["结果提交"]
    C -->|"校验 [格式无效] / 记录安全错误码"| F
    D -->|"提交 [已采纳或拒绝] / 记录实际决定"| F
    D -->|"交付已提交 / 记录预检、检查或发布身份"| F
    E["本地操作及回执"] -->|"执行边界 [操作身份已知] / 记录阶段和时间"| F
```

各阶段以任务、目标版本、执行 epoch、工作尝试以及请求或操作 ID 关联。只在实际子进程边界记录启动和结束，重复读取回执不产生新执行区间。运行身份区分仓库修订和每次服务启动。单调耗时只适用于同一服务运行，跨运行事件使用墙钟关联。按区间并集计算重叠时长，缺失端点或用量保留未知。记录仅包含观测所需标识及数值，写入失败不重新执行工作。

用户目标是每次模型调用的缓存命中率至少 80%。逐项核查如下。

- PC-01（BT_M74、BT_M75）当成员发起模型请求时，宿主应优先放置可复用的角色、协议和上下文，并保留本轮实际需要的信息及最新回执。相同角色的动态目标版本、技能绑定和首轮摘要应尽量晚出现。
- PC-02（BT_M76）当供应商报告有效的缓存读取量和总输入量时，执行报告应以两者之比逐次判定是否达到 80%。零命中计入未达标，缓存写入计入对应供应商的输入口径，只读命中进入分子。
- PC-03（BT_M76）如果传输失败、用量缺失、分母为零或缓存读取超过总输入，则该次比例应显示为未知。供应商同时给出同一计数的多种表示时，它们必须一致。DeepSeek 的命中与未命中之和应等于总输入，两处缓存读取计数也应相等。OpenCode 按其独立计费分项计算。低命中和未知均沿用原有任务执行路径。
- PC-04（BT_M77）当网页服务派发工作时，宿主应提供同一工作可见的规划提示及已保存回执，使适配器能压缩旧回执，并将每次实际传输计入该任务的报告。
- PC-05（BT_M78）当同一批已结算的成员成果用于不同汇总问题时，汇总请求应优先提供可复用的完整结果，并保留本轮问题、成员身份和分片证据。

适配器沿用已领取工作和预留额度。它重排同一请求内的材料，缓存观察仅进入执行测量。既有 XState 的领取、扣减、停止和结果采纳路径由模型仿真复验。供应商负责路由、缓存写入与淘汰，冷启动、新增长输入和短请求都可能低于目标。离线验收衡量受控前缀缓存，线上按实际响应核对。[OpenAI 缓存说明](https://developers.openai.com/api/docs/guides/prompt-caching) · [DeepSeek 缓存说明](https://api-docs.deepseek.com/guides/kv_cache/)

基于 `da9cd2c` 审查了功能提交 `978a742`。原九个形式化入口在比较源码指纹时报告漂移。`src/model-adapter.ts` 在同一调用内保留相同的宿主观察，变化时换入新值，局部纠错仍单独发送。`src/web/service.ts` 转发当前工作的只读观察入口。`src/measurement.ts` 与 `src/measurement-report.ts` 解析供应商回执并生成派生统计。九份覆盖清单按各自原覆盖范围核对这些文件，预算授权、回执持久化、工具启动和交付事务沿用原有入口。BT_M74–BT_M77 验收缓存行为，形式化回放检验既有执行边界。

`05c3830` 调整汇总请求的 JSON 字段顺序。成员结果和分片信息来自当前工作的已保存快照，汇总仍接收原问题与原身份。真实 XState 的部分分片及重启交接路径通过复验，BT_M78 核对模型实际收到的两份完整成果。使用 GPT-4o 的聊天编码，对同一角色两次接收不同短问题的 HTTP 请求测量公共前缀。按至少 1,024 token 和 128 token 分档的离线口径，六种角色的第二次请求可复用比例为 82.78% 至 92.80%，其中讨论汇总由 72.90% 升至 82.84%。线上命中率以该次供应商回执为准。

BT_M76 还复现了两个虚高样本。一个响应的总输入少于命中与未命中之和，另一个响应的两处命中计数不同。两次报告均应显示未知。九份清单的本次源码差异均位于 `providerUsage` 及其计数比较函数。唯一的调用方把结果写入 `model.usage` 观察记录。[DeepSeek 用量字段](https://api-docs.deepseek.com/api/create-chat-completion/)

查读原操作、固定批次续办和候选验收使用宿主已保存的关联身份。交付以提交事务后的事实区分结构预检、独立检查和发布，不根据模型自报的通过状态推断发布。预检和检查的记录可包含验收项标识及缺口类型；不保存资料正文或缺口描述。

汇总按房间及服务运行分组。请求以工作尝试与请求 ID 配对，子进程及命令准备以执行会话 ID 配对，人工决定以同一批准 ID 配对。创建到启动和完整检查时段单列为综合口径。由已知细分阶段计算观测并集，其余窗口时长保留为未分类。窗口是现有记录的覆盖范围，记录以外的任务时长或因果路径仍须结合业务日志核对。


### 宿主能力发现

对应 BT_L56–BT_L58。图型：上下文生命周期；所有者：真实 `taskMachine` 的 `Intent.localOperations` 与 `src/local-operation.ts`。复用既有 `LOCAL_REQUEST → LOCAL_CLAIM → LOCAL_RESULT`，新增 `discoverHost` 动作；不新增顶层状态或调度者。

```mermaid
stateDiagram-v2
    [*] --> queued: LOCAL_REQUEST [当前授权与有界命令名有效] / 保存发现意图
    queued --> claimed: LOCAL_CLAIM [父工作、目标和权限有效] / 固定会话且元数据免费
    claimed --> succeeded: LOCAL_RESULT [会话匹配且读取成功] / 保存能力回执与模型检查点
    claimed --> failed: LOCAL_RESULT [确定读取失败] / 保存失败原因
    queued --> cancelled: STOP或目标失效 / 取消未启动发现
    claimed --> cancelling: STOP或目标失效 / 取消读取
    cancelling --> cancelled: LOCAL_RESULT [取消已确认] / 只结算旧操作
```

执行器在领取后读取平台、技能目录完整性、沙箱状态和已发布的完整工具目录，并核对所有显式指定裸命令在各环境中的存在性，不再限制20个。服务启动与后台刷新会静态枚举有效 PATH 及本机用途资料；决策读取不会重新扫描或启动命令。它不执行版本命令，不读 MCP 配置或密钥，不自动安装；目录之外未查询的命令不能判定不存在。相对/绝对路径和 shell 片段都不是发现参数。存在性只是当次观察，不能证明 CLI 可正常运行、已授权或已执行；实际 `runCli` 继续重新解析并遵循原沙箱/宿主审批、额度与工作区边界。MCP 明确为当前服务未接入，不能据此推断整台机器没有 MCP。

发现回执是资料，不改变调度权限。停止、过期、旧目标、禁用成员及恢复兼容性均由已有模型守卫处理；重启后无启动日志可按既有只读操作恢复规则重新领取。发现无需工作区租约，且与 listSkills 相同不消耗执行额度。模型层先以真实 taskMachine 的持久化往返验证以上边界，再接入文件系统和提示词。
## 并行分片生命周期

已耗尽网页工具重选的分片沿用[真实分片结算与归并路径](implementation/partition-tool-recovery.md)，符合已有材料的条件时保存部分结果和原因（BT_Y260–Y262）。

类型：真实 XState 的上下文生命周期，复用 discussion 并行执行通道；所有者为 src/task/reducer.ts、src/task/map-reduce.ts 与 src/task/discussion.ts。顶层仍为 running，不新增虚构状态。验收 BT_Q01–BT_Q06。

```mermaid
stateDiagram-v2
  [*] --> recognized: INTERPRETATION_RESULT [契约与当前版本合法] / 保存分片描述
  recognized --> collecting: 安全输入边界 [至少一名空闲成员且基础额度足够] / 保存全部分片队列并按并发上限派发
  recognized --> fallback: 安全输入边界 [成员或额度不足] / 说明原因并保留全部任务给负责人
  collecting --> collecting: DISCUSSION_RESULT [当前已领取分片] / 保存原始结果且不重派已完成项
  collecting --> summarizing: 最后分片结算 / 保存归并意图
  summarizing --> ready: DISCUSSION_RESULT [当前归并工作] / 保存汇总及未完成标志
  ready --> delivered: DISCUSSION_HANDOFF [主通道安全边界] / 原始分片与汇总交回负责人一次
  delivered --> checking: DELIVER [当前目标且交付守卫通过] / 冻结成员分片记录和候选并保存检查意图
  collecting --> cancelled: STOP 或目标变更 / 取消全部工作并隔离迟到结果
  summarizing --> cancelled: STOP 或目标变更 / 取消全部工作并隔离迟到结果
```

解释只提出相互独立的只读分片和归并要求，不能选择成员、调用工具或改写原始条件。分片身份与宿主分配成员的对应表随轮次持久化，归并不靠猜测数组顺序。既有成员各有独立 intent、领取回执与 execution actor，执行器可以同时领取不同成员；同一成员仍互斥。分配前检查剩余普通额度至少可覆盖每个分片、一次归并和一次负责人续办的基础请求，并核对协助额度；不足时全部回退，不漏掉尾部分片。启动时检查全部首轮分片的基础额度；后续请求守卫继续为未派发分片、归并和负责人续办保留额度。工具调用、重试和格式修复共享剩余额度，耗尽时保留明确未完成结果。

BT_Q71 的解析提示把每项取证交给一个分片，确需交叉验证时可安排独立复核。分片基于共同条件独立开工，缺依赖时交接条件性结果或单位数据。BT_Q62 的开放式计划分片可以先交明示估算和事后核对入口，明确要求的来源及影响可行性的疑点沿用原取证路径。主笔在原有交接后统一排程、取舍和加总。

普通输入与旧快照缺少分片字段时行为不变。每条输入记录一次分片应用，重复事件及恢复不会重派。存在新待解析输入、评审或已有并行轮次时不另开并行计划。共享原始用户要求与目标版本，分片答案只是证据而非新指令。成员失败、超时或 partial 保留未完成标志，即使归并文本声称成功，交付守卫仍不能将其标为完整完成。停止、目标更新、进程恢复、预算耗尽和物理操作未结算沿用既有 discussion/执行生命周期，外部 I/O 只能由持久化且领取成功的操作意图发起。

### 讨论取消与恢复（KEJ-106）

图型：父任务拥有的上下文生命周期；所有者为 `taskMachine` 的 `Intent` 与 `DiscussionRound`，转移位于 `src/task/facts.ts`、`src/task/reducer.ts` 和 `src/task/operations.ts`，宿主恢复入口为 `src/engine.ts`。不是新的顶层状态、parallel 区域或独立 actor。BT_Q19–BT_Q24 复用 BT_Q04/Q05 与后台讨论的取消/恢复契约。

```mermaid
stateDiagram-v2
  current: 当前有效轮次工作
  cancelled: 旧轮次已取消但完成尚未确认
  retired: 旧逻辑工作已退休
  uncertain: 物理效果未知，保留占用
  current --> cancelled: STOP/目标变化/轮次结束 / 保存取消意图
  current --> current: RECOVER [当前有效且可重放] / 恢复未完成工作
  cancelled --> retired: RECOVER [safe且没有物理未决操作] / 退休本体及对应取消意图
  cancelled --> uncertain: RECOVER [物理效果未决或unsafe] / 保留核对与成员占用
  uncertain --> retired: LOCAL_RESULT或LOCAL_RECONCILE [精确会话且效果已知、旧轮次safe] / 结算并退休旧逻辑工作
  retired --> retired: RECOVER/旧回执 [旧身份] / 不重排、不推进新轮次
```

“旧轮次”包括当前轮次已取消或已交接、轮次身份不匹配，以及 epoch/目标版本失效；状态为 pending 的历史幽灵工作也在恢复清理范围。只有 safe 且没有 claimed/running/cancelling/uncertain 本地操作的待领或在途工作可退休。共享判定同时用于恢复兼容性检查及纯状态更新，已废弃的安全工作不再因成员权限变化阻塞当前任务；真实未决或 unsafe 工作仍接受原兼容性和核对规则。

普通运行中的 STOP 仍只请求取消，在原执行器确认前保留占用。这里的 RECOVER 是宿主重建后的恢复边界；不能把发送取消请求等同外部效果已结算。恢复先处理本地操作，再退休安全旧逻辑工作，保存状态、取消意图结算与后继资格仍在同一事务内。已知物理效果的可信回传若将旧工作恢复为 pending，应在同一状态更新中退休；不能依赖未来旧模型回执清理占用。新讨论仅在当前任务/成员/额度守卫允许时派发，旧结果不得生成旧归并、发布候选或改变新轮次。

已结束任务若仍含可退休的旧安全讨论工作，宿主恢复也须发送 RECOVER 清理这些工作；保持 ended、原 outcome、费用和候选，只有用户 CONTINUE 后才可创建新工作。没有此类旧工作时保持既有跳过结束任务的规则。物理未决成员在恢复时仍需核对；已核对后可继续，不因同轮其他安全成员的残留占用再次阻塞。


### 原生沙箱运行时可见性（BT_L22）

图型：执行器处理流程；所有者：`SandboxCliBackend`。沿用 `LOCAL_CLAIM → running → LOCAL_RESULT` 的既有 XState 操作生命周期，不新增状态或绕过领取。领取后构造只读运行时视图，再执行并回传：Linux x64/arm64 仅恢复固定依赖包的当前架构 `apply-seccomp` 文件；不恢复安装目录、仓库或 HOME，不允许修改辅助程序。缺失或不支持的平台依赖仍按原失败路径结算。停止、额度、迟到与恢复继续遵循既有本地操作模型。

本变更修正执行器文件视图，不改变业务转移。实现前复验 `tests/local-operation-model.unit.test.ts`，实现后以 BT_L22 的真实文件/网络/取消边界和只读运行时回归验收。


### 只读输入下的可写输出挂载（BT_L22）

图型：执行器处理流程；所有者：固定版本 SRT 的 Linux 文件视图。沿用现有本地操作模型，不改变事件、额度或恢复：`领取 → 恢复只读输入 → 恢复明确输出写挂载 → 应用拒写与敏感文件掩蔽 → 执行并回传`。父目录只读恢复不得覆盖已授权输出子目录；子路径或祖先的显式拒写必须仍为最终限制。依赖补丁仅调整已校验挂载的相对顺序，不增加读写路径。版本或哈希不符时安装失败。实现前复验本地操作模型，集成以生成 argv 与 BT_L22 真实沙箱门槛验证。

BT_L22 的工作区 `.git/hooks` 与 `.git/config` 拒写使用明确 literal 路径，不依赖 Linux 不支持的写 glob 或仓库 HEAD 已存在。沿用同一模型和领取路径；空 hooks 子目录被列为输出也不能获得写权。生产策略通过 SandboxManager 的实际参数转换回归，避免仅用理想的低层 deny 列表替代接线验收。

### 技能资料证据边界（BT_F22）

类型：真实 XState 既有转移的证据投影；所有者为 `src/task/evidence.ts`，状态所有者仍为 `src/task.machine.ts`。无需新增 XState 状态或调度。

```mermaid
stateDiagram-v2
  running --> running: LOCAL_RESULT [当前领取的读取已结算] / 保存资料、版本和读取状态
  running --> checking: DELIVER [交付门禁通过] / 固定当前目标读取回执及正文摘要
  checking --> ended: CHECK_RESULT [全部验收通过] / 发布
```

只把当前目标的已结算 `readSkillResource` 回执加入交付证据；它与 CLI 回执使用不同操作类型。正文只有成功、从偏移 0 开始且无续页时作为完整来源传入。分页、缺失正文和失败保留不可证明完整读取的状态；旧目标排除。完整正文复用 SkillRegistry 已核验的整文件 SHA-256，分页不冒充页摘要。DELIVER 同时冻结正文、版本、偏移和读取状态的精确快照，后续任何差异都失败关闭；旧技能引用缺少快照也拒绝，不能从当前正文事后补入，旧 CLI 引用不受影响。纯状态层不依赖 Node 密码学或 Buffer，因此网页检查器仍使用同一真实模型。读取仍经已有意图生成、领取和 LOCAL_RESULT 校验；停止、迟到结果和恢复守卫不变。模型层先验证这条既有路径，再验证 WorkRunner 的检查材料接线。

### 输入解释与执行协议隔离（BT_I22）
类型：既有真实 XState 路径的适配器输入边界；所有者 `src/task.machine.ts` 与 `src/model-adapter.ts`。
沿用 `interpreting --INTERPRETATION_RESULT [合法且匹配当前输入] / 保存意图并生成 owner 工作--> running`。
不新增状态、事件或 I/O；解释器只解析直接用户要求，不接收产物创建/替换执行指令；负责人继续接收该协议。
模型层复验 `tests/input-intent.test.ts` 的输入结果绑定、去重、失败恢复与角色上下文路径后，才修改适配器。
这避免将 host 的 replacesArtifactId 指令混入用户约束，不保证消除模型自行虚构条件；原始输入仍为验收权威。

BT_I23 沿用上述 interpreting → running 及 DELIVER → checking 路径，状态模型与冻结原文不变。仅调整解释和检查的指令边界：保留“无需”与“禁止”的不同语义，不从资料齐备说明推导额外执行审计；解释加强了条件时，检查仍按对应 ID 核验原文实际要求，不丢弃用户明确禁令或明确要求的审计证据。先复验真实 XState 的输入绑定、冻结交付与引用路径，再验证两类请求均收到此边界。受控提示接线不证明自然语言判断正确；语义效果须另行真实模型验收。
BT_I24 反向验证明确“必须离线、不得联网、禁止发送及外部写入、必须提供审计证据”保持在原文与冻结要求中；CHECK_RESULT 对缺少审计证据的要求保留 unverified，沿用下游正常交付路径 ended(complete)，在最终正文明确声明审计证据缺口。complete 表示交付结算，不把该验收项改写为通过；“无需工具”的说明和其余业务结果正确均不能覆盖用户明确要求的审计证据。

### 协议字段诊断与输出容量失败（BT_M31、BT_M32）

BT_M31 的首发主笔请求附上新报告的 `deliver` 示例，展示新稿使用 `artifacts`、直接复用已保存文件使用 `artifactIds`。有明确失败或部分结果时可采用原有 `answer.status`。触发既有 `REGENERATE_MODEL_OUTPUT` 时，字段反馈要求直接重写本次结果。沿用原有脱敏、预算、版本和结果提交守卫。
类型：现有真实 XState 转移与适配器边界；源码所有者 `src/task.machine.ts`、`src/model-adapter.ts`。
- `running --REGENERATE_MODEL_OUTPUT [合法在途工作且有重试额度] / 增加既有修复计数--> running`：仅追加白名单字段名和固定规则，不保存或回显无效正文，不补字段、不改变校验与额度。
- `checking --WORK_FAILED [transient=false] / 保存 CHECK_OUTPUT_LIMIT，不发布候选--> ended(partial)`：供应商明确 finish_reason=length 属确定容量失败，不用同样的固定输入与容量自动重试。其他瞬时网络失败仍沿用原重试路径。
不增加状态或调度入口；适配器只分类已有事件。先用真实状态模型验证永久失败与有界修复路径，再接入 HTTP 响应分类。停止、迟到结果和恢复继续沿用既有守卫。

BT_M15同步保留HTTP401、输出截断、无效响应三条既有分支：认证拒绝与确定长度截断不自动重试；无效供应商响应仍按既有瞬时故障策略处理。此更新明确替代原场景对截断检查自动补试的预期。

### 用户条件与资料解释边界（BT_F23）

类型：适配器指令边界，沿用真实XState交付路径；所有者 `src/model-adapter.ts` 与 `src/task.machine.ts`。负责人和协作者以明确用户约束限制资料解释；检查员同时检查报告规则与结构化结果，不能仅因给定样本输出相同而判定规则相同。

```mermaid
stateDiagram-v2
  running --> checking: DELIVER [机械门禁通过] / 保存候选并生成检查意图
  checking --> running: WORK_RESULT [内容冲突且可修订] / 保存缺口并生成有界修订意图
  checking --> ended: WORK_RESULT [内容冲突且无修订机会] / 保留部分结果
  checking --> ended: WORK_RESULT [所有要求通过] / 发布候选
```

无新增状态、事件、I/O或业务规则计算器。仍由领取后的WorkRunner调用模型并校验结果，停止、额度、旧版本隔离和重启规则不变。实现前复验 `delivery-acceptance-model.unit.test.ts` 与 `delivery-version-model.unit.test.ts` 的真实模型路径。指令接线测试只能证明模型收到边界要求；模型是否遵守必须用真实任务另验，不能把合成响应当作语义正确性证明。

### 协作记录交付快照（BT_F24）

类型：真实XState上下文投影；所有者 `src/task/reducer.ts` 的 DELIVER 与 WorkRunner 固定检查材料构造。沿用 `HELP_RESULT / 保存并消费成员结果 → DELIVER [有效候选] / 冻结当前目标已完成审查记录并保存check意图 → checking`。无新状态/调度入口。

冻结内容包括请求ID、成员、状态、目标/epoch、完整问题（含草稿）、期望、答复、结果ID及关联审查附件正文。只纳入当前goalVersion已消费且有结果ID和答复的success/partial/failed记录；旧目标、pending/running/cancelled、尚未消费的记录排除。partial/failed保留原状态，绝不提升为通过。记录可证明成员实际返回了什么，不能证明其业务判断正确；仍独立逐项检查。

快照在DELIVER时写入持久化意图，执行和技术补试使用同份内容；不会重新发起协作或读取外部资料。旧检查意图没有此字段时视为空集，不补入后来记录。停止、迟到结果、版本隔离、额度与恢复沿用已有规则。模型门槛先验证快照、恢复、旧目标与未完成隔离，再接入runner和引用校验。

BT_Q25–Q26：同一冻结投影也纳入当前 goalVersion、已 delivered 的 Map-Reduce 轮次。每条记录保存宿主分配的分片与成员、轮次身份/epoch、原始问题与期望、结果状态、完整答复和关联附件。只从已保存轮次派生，不把普通产物文件名当作协作来源 ID；旧目标、取消或尚未交接的轮次排除。记录证明分工及结果交接，不证明业务内容正确或外部效果成功。沿用 DISCUSSION_RESULT → DISCUSSION_HANDOFF → DELIVER → checking 的真实状态路径，变更仅为 DELIVER 的纯数据投影，无新状态、调度或 I/O；先用真实模型检验冻结/恢复/目标隔离，再验证适配器检查材料与逐字引用。

### 引用失败诊断（BT_F25）

类型：已有检查协议边界；所有者 delivery-acceptance.ts、model-adapter.ts 与 task/delivery.ts。沿用 checking 的技术失败有界补试/partial路径，不新增状态或调度。未知来源返回 CHECK_SOURCE_NOT_FOUND；已知来源但非逐字正文返回 CHECK_SOURCE_QUOTE_MISMATCH。错误只包含固定码，不含被拒绝ID、引文或响应正文。引用真实性规则不变。实现前复验交付状态模型路径。

### 交付检查定向诊断（KEJ-109）

旧的引用目录/逐字审核和定向补试已删除。BT_F60–F62 现在验证：可选引用不触发重审，真实采集回执不被改写，停止后的结果不能推进。必要协议错误的诊断服务于同一检查的技术补试，不能向上游驳回内容。

### 审查原文引用（BT_F26）
类型：DELIVER固定材料的纯投影；沿用BT_F24状态路径。JSON元数据之外同时冻结question/expected/answer及附件正文的原文片段视图，供逐字引用。模型引文不做转义修复、去空白或模糊匹配。旧意图无原文视图时不事后添加。相关真实模型路径先复验再接入。


## 跨任务产物引用（KEJ-98）

类型：房间可信命令事务处理图；所有者 `src/engine.ts`、`src/artifact-request.ts` 与 `src/source-artifact.ts`。验收 BT_A29–BT_A39、BT_A49–BT_A51，来源正文不授予调度或工具权限。

```mermaid
flowchart TD
  U[直接用户提交] --> C{明确控制或结构化冲突}
  C -->|控制无引用| O[既有停止继续重试人工决策路由]
  C -->|引用与控制互斥| E[拒绝并提交回执]
  C -->|文本提炼指令| P[识别完整Markdown文件名]
  P --> B{房间空闲}
  C -->|修订文件目标或结构化引用| B
  B -->|否| E
  B -->|是| S[同事务遍历同群成功结束任务的当前发布清单]
  S -->|普通文件无匹配| N[既有新任务路由]
  S -->|歧义| Q[只返回候选元数据 不创建任务]
  Q -->|用户明确选择 新请求ID| U
  S -->|缺失失效空正文超限非Markdown或显式发布目标不符| E
  S -->|唯一且负责人有效| F[固定身份发布信息原文及SHA256 如明确提炼则保存用途]
  F --> T[原子提交新任务 用户消息 首个意图和回执]
  T --> R[WorkRunner领取与执行许可后调用适配器]
```

输入仅携带 sourceTaskId/artifactId，服务端复核当前发布资格，旧版本选择失效须重新选择；创建后 sourceArtifact 与 history 分离，后续发布或历史刷新不影响固定正文。直接目标允许反引号和引号名称；引用段、代码、闲聊及明确路径不触发。等待用户的引用请求也不追加 decision。相同 ID 和完整载荷返回原回执，变更载荷拒绝；事务回滚无任务、回执或外部执行。

直接要求从上一轮指定文件提炼时，按同群当前发布清单精确匹配文件名。多份匹配提示选择，只有其他群或未成功发布的文件时拒绝。本轮固定同一完整来源，并按本轮提炼范围交付，可以直接提交正文。修订仍要求新 Markdown 和保留未涉及的原内容。两者沿用既有领取、停止、晚到结果和交付转移。

BT_A31 的显式发布权威约束：当已保存 `publishedDelivery` 时，只能使用该记录的当前目标文件选择；其目标与当前目标不符时来源不可用，不能回退到更早 final/candidate。只有没有显式发布记录的合法旧快照才能按原最终消息恢复发布选择。此为 R02/R31 原来源资格的细化，不新增执行状态；真实 taskMachine 的完整发布前缀及持久快照恢复先验证当前显式、失配显式、空显式和缺记录旧格式四种输入，再修纯选择函数。

类型：沿用真实 XState 任务阶段的上下文与交付事实图；所有者 `src/task/lifecycle.ts`、`src/task/reducer.ts`、`src/task/delivery.ts`。验收 BT_A49、BT_A72–BT_A74、BT_F91–BT_F95。没有新增任务阶段或执行入口。

```mermaid
stateDiagram-v2
  [*] --> queued: 初始化 [可信来源已固定] / 克隆sourceArtifact 修订要求新Markdown 提炼沿用用户格式
  queued --> running: 自动开始或START_QUEUED / 按固定来源启动
  running --> interpreting: 待解析输入 / 保存固定来源和原始用户要求的解析意图
  interpreting --> running: INTERPRETATION_RESULT [合法] / 保留同一可信来源
  running --> waitingAssistance: HELP [合法工作] / 传递只读原文与现有作用域
  waitingAssistance --> running: HELP_RESULT [当前协助已结算] / 主笔接续
  running --> waitingHuman: DELIVER [存在必需的人工决定] / 继续等待用户
  waitingHuman --> running: CONTINUE [决定和继续有效] / 按当前版本恢复工作
  running --> running: DELIVER [仍有交接或操作待结算] / 保留候选等待结算
  running --> checking: DELIVER [既有核检模式且通过提交守卫] / 固定正文、候选和原文并携带交付缺口
  running --> ended: DELIVER [执行摘要模式且候选有效] / 清理旧引用，按本轮要求发布正文和有效产物，随摘要报告缺口
  running --> ended: DELIVER [合法事件遇到仍阻断发布的版本冲突或完成条件不满足] / 结束并记录未完成原因
  running --> ended: DELIVER [既有核检模式仅缺核检额度且可完成] / 交付并说明未核检
  checking --> ended: CHECK_RESULT [当前绑定有效且可结算] / 按完成条件发布或记录未完成原因
  running --> stopping: STOP / 取消工作和拒绝迟到结果
  stopping --> ended: 既有结算 / 保留固定来源
```

sourceArtifact 为可选只读输入，旧快照缺字段维持原行为；规则和模型解析均使用同一来源，模型不能覆盖来源。UTF-8 原文上限32768字节，角色输入完整传递，历史排除同份原文；上下文超限明确失败，不截断摘要或依赖宿主CLI。独立检查固定本轮原始要求、同份来源和候选，正文作为数据而非指令。提炼任务可以按当前要求只交付正文。需要修订文档时，缺少要求的新 Markdown 在执行摘要模式随结果显示，在既有核检模式作为缺口带入核检。旧来源 ID 不能用作本任务修订基底或伪造新文件。停止、失败、重试、重启、迟到结果、epoch/goalVersion 与执行意图提交领取回传均沿既有边界。源任务的快照、历史、发布指针和下载内容不修改。


## MapReduce 分片容量（KEJ-99）

类型为真实 XState 任务的理解意图及讨论生命周期细化。状态由 `taskMachine` 持有，`src/task/input.ts`、`src/task/map-reduce.ts` 和 `src/task/reducer.ts` 处理意图与派发。分工建议来自 `src/model-adapter.ts` 的同一次理解请求。验收 BT_Q07–Q12、BT_Q34–Q35、BT_Q62、BT_Q66–Q71、BT_Q83，复验 BT_Q02–Q05。

```mermaid
flowchart TD
  P[待理解输入] --> I[prepareInterpretation / 生成持久理解意图和预扣本次费用的容量]
  I --> C[CLAIM / 核对并扣理解费用 刷新总分片上限和可用并发]
  C --> M[CONSUME与执行许可 / 调用模型 保留完整输入]
  M --> Q{模型核对委派限制 按来源主题或调研维度识别独立工作}
  Q -->|缺少共同前提且无法确定| K[澄清选择及依据]
  K --> V
  Q -->|允许委派且至少两项实质工作可独立开始且并发至少为二| G[按共同口径拆分或合并同规则小项 保留来源]
  Q -->|单人限制或缺少独立工作或并发不足二| N[省略分解 保留目标引用验收条件]
  G --> V{协议与固定容量校验}
  N --> V
  V -->|超限| R[既有有界修复 不应用不截断旧计划]
  R --> M
  V -->|澄清| W[waitingHuman 等待当前澄清答复]
  W -->|聊天框或澄清卡有效答复| P
  V -->|合法分片计划且为请求或补充| B[安全派发边界 按当前资源重算容量]
  V -->|无分片计划| O[全部交给负责人 必要时记录原因]
  B -->|不能容纳全部片| O[记录原因 全部交给负责人]
  B -->|完整容纳| D[宿主持久化全部分片队列并按并发上限分配成员]
  D --> A[CLAIM及执行许可后执行 / 原始结果回传]
  A -->|全部结算| S[集中处理跨项取舍与最终组装 再一次负责人续办]
```

有空闲成员时，总容量为 `max(0,min(8,剩余协助额度,剩余普通额度-2))`，没有空闲成员则为零。`maxConcurrentPartitions` 单独限制同时占用成员数，见[独立分片队列](#独立分片队列bt_q27bt_q33)。可用成员排除本任务pending/inflight/uncertain的非cancel工作。预留2次普通额度对应归并与负责人续办；不承诺覆盖后续工具或修复额外请求。理解初次费用在CLAIM扣除，prepare阶段预扣1，CLAIM后用实际余额刷新；重试/修复仍走既有扣费入口。快照只读，模型不能写回容量或挑选成员。校验使用调用固定容量，派发另按当前资源重算，容量下降时保留完整计划并给出可观察原因，不slice输入或部分启动。

旧意图缺maxPartitions时维持原协议范围与恢复兼容，派发必须通过当前共享守卫。普通输入无分解仍走负责人；0/1容量不发明分片。停止、目标版本、评审、讨论、迟到结果与重启边界沿用原真实XState路径。新增材料、成员派发与归并仍是事务持久化意图后领取和回传，输入理解没有执行或工具权限。模型提示要求完整分配全部文档；语义覆盖由独立检查及逐文集成断言验证，不以容量数值本身证明内容完整。

`INTERPRETATION_RESULT` 保存结构化动作、对象、明示参与者和已确认条件，以及澄清、负责人直做或并行的选择和理由。新分工字段与澄清和分片计划须一致，并行方案的共同输入进入分片工作并由归并读取。复用已发布分片时，工作契约同时核对分工共同条件，条件变化后重新执行对应分片（BT_Y186）。模型对参与者的描述只作为意图信息，真实成员由宿主按既有权限选择；普通用户决定不会通过分片守卫。旧解析可以缺少这些字段。八份工作量大的独立文档仍可用四名成员排两批，轻量工作合组须保留每份来源及验收要求（BT_Q62）。

BT_Q62 的分工指令将开放式草案和独立取证按工作需求判断。用户明示需要多名成员实际贡献时，协作要求进入原有约束；若有两项可独立完成的材料且容量足够，沿完整分片路径派发后交回主笔。没有指定沿途城市的旅行草案由模型在已有 `sharedInputs` 中先写一条候选路线和各城市晚数，并将同一段交通的耗时及订座核对交给一个分片。容量或顺序依赖限制派发时保留约束和原因，主笔可用现有定向协助满足要求，无法满足时体现缺口。即使主笔可起草，仍优先分配独立工作，首批尽量用足可用并发，不为凑人数重复派工。显式核对、固定来源和原始要求随任一路径交接。

## 分层摘要

图中分片与结算沿用真实 XState 任务的 map 生命周期，由 `src/task/hierarchical-summary.ts`、`src/task/map-queue.ts`、`src/task/discussion.ts`、`src/task/reducer.ts` 实现。验收 BT_Q50–BT_Q56。普通文档归并 BT_Q07 仍沿用 `discussionSummary`。

```mermaid
flowchart TD
  A[当前文章正文超过一页且用户要求汇总] --> P[理解请求只保留目标约束意图和名册]
  P --> H[宿主按一页能放下的来源编号分批]
  H --> C{mapReduceCapacity}
  C -->|不足一轮| X[现有容量失败且不把文章正文交给方案师]
  C -->|至少一轮| R[advanceMapQueue 派发本轮 每批只有编号]
  R --> S[短产物不超过一页则 saveReports]
  S -->|本轮均结算| M[宿主依据保存的短产物与失败原因结算本轮]
  V[恢复尚未完成的旧分层结算轮次] -->|当前目标与窗口有效| M
  M -->|本层仍有下一批| C
  M -->|短产物多于一条| H
  M -->|只剩一条且不超过一页| D[DISCUSSION_HANDOFF / 方案师只收该摘要和直接来源索引]
  M -->|只剩一条且超过一页| F[停止汇总且不回填文章正文]
```

一页是 `readSavedArtifact` 已有的 4000 个 Unicode 码点。直接来源索引在组请求时从产物编号、`documentId`、`revision` 和 `goalVersion` 派生，不含正文。读某一篇仍是 `readArtifact`。固定检查材料保持全文，装不下时仍是 `CHECK_CONTEXT_LIMIT`。
分层轮次只预留一份方案师续办额度。分片仍通过持久派发、领取和结果回传运行。合法恢复使用已保存结果一次结算，退休旧的协调员结算工作。停止、期限、目标版本和迟到工作仍按各自守卫校验。

## 主笔树形归并

类型：普通分片队列的上下文生命周期与模型输入投影。状态所有者仍是 `taskMachine`。`map-queue` 安排组工作，`discussion` 结算成果，`operations` 组装主笔材料。对应 BT_Q58–BT_Q61。

```mermaid
flowchart TD
  A[collecting：原分片] -->|全部已结算且容量满足，保存分组| B[collecting：归并组]
  A -->|材料小或容量不足| C[既有协调员交接]
  B -->|DISCUSSION_RESULT / 保存成果和原始引用| B
  B -->|组均结算 / 保留成功成果和失败缺口| D[ready]
  D -->|DISCUSSION_HANDOFF / 持久派发一次主笔| E[delivered]
  E -->|主笔提交候选| F[既有独立检查]
  F -->|本版有返工意见且允许自动修订| G[主笔取得候选、附件索引与本版判据]
  G -->|读取指定附件并提交新候选| F
  F -->|再次退回| H[保留当前候选]
  H -->|用户继续且允许返工| G
```

组意图与原分片共用队列，绑定当前任务轮次、目标版本和已结算结果。原分片定义、责任和证据仍用于独立检查。宿主按原有链路保存、领取、执行并回收组意图。组失败、过期或跳过时，原始来源进入主笔交接。停止、换目标及恢复复用原守卫，运行中的已作废结果无法继续交接。组内 `readArtifact` 按已绑定来源与现有额度执行。

## 负责人执行中的阶段分工

类型为运行中阶段和现有分片轮次的上下文生命周期。唯一所有者是 `taskMachine` 的 `running` 路径。BT_Q72–BT_Q79 对应 [KEJ-116 的五项要求](requirements/runtime-stages.md)。

```mermaid
flowchart TD
  A[当前负责人意图] -->|STAGE_RESULT 记录前置成果 / 保存版次及继续意图| A
  A -->|STAGE_RESULT 分片且输入和容量可用 / 保存分片轮次| B[collecting]
  A -->|STAGE_RESULT 分片且成员或并行额度不足 / 交回直做| A
  B -->|CLAIM 和 DISCUSSION_RESULT / 按身份结算、补位及保留失败| B
  B -->|全部结算 / 直接归并或排队组内归并| C[ready]
  C -->|DISCUSSION_HANDOFF 可继续 / 同事务登记轮次和一个负责人意图| A
  C -->|预算耗尽 / 保留来源并部分结算| D[ended]
  A -->|DELIVER / 使用当前版次并冻结来源| E[既有交付流程]
```

新动作须由本任务当前已领取的负责人回传。输入为当前任务已保存的成果引用。引用的版次更新时，沿既有依赖找出受影响的成果。失败分片的后续动作通过正常交接选择，仍匹配依赖的成功成果可继续使用。外部 I/O 由原领取及额度守卫保护，未知效果由原核对机制负责。

交接记录把本轮原始来源、分片结算与续跑身份绑定在同一次存储事务。重启沿用保存的意图和尝试边界。停止和目标变更操作按原任务守卫处理，旧回传可审计。

网页交互投影由 `WebService.snapshot` 和任务详情负责。保存或派发阶段后，任务详情显示阶段名称、分片进度、来源和已有缺口。打开成果沿用产物查看器，交互不产生阶段事件或改变调度。BT_Q80 覆盖该投影。

负责人的[按需替代解释策略](requirements/owner-exploration.md)（BT_S15–BT_S18）沿用此图：模型在当前 owner 意图内比较影响推进的未确认假设，优先直接区分检查；值得独立取证时才返回已有 `STAGE_RESULT`。输入仍绑定已保存的事实与原始材料，反证通过已有结果替换修订受影响的结论。简单任务可直接 `DELIVER`。没有新增状态、事件、自动回溯或最终核检；原停止、期限、预算、工具收尾和未知效果核对继续约束模型和宿主。指令/受控轨迹验收不证明真实模型策略效果。

## 交付完成与执行摘要

类型：真实 taskMachine 与群聊消息投影。所有者为任务交付 reducer 和宿主发布路径。对应 BT_F88–F94，历史核检路径见下一节。

```mermaid
stateDiagram-v2
    running --> running: DELIVER [交接或未决效果] / 保留候选
    running --> waitingHuman: DELIVER [尚待必需决定] / 原决定门
    running --> ended: DELIVER [有效候选且使用执行摘要] / 原子发布正文、文件与执行摘要
    running --> ended: DELIVER [缺少直接要求的文件] / 原样发布为部分交付，并在执行摘要记录缺口
    running --> ended: DELIVER [有效候选但有其他严重发现或凭证缺口] / 原样发布并在执行摘要记录实际缺口
    ended --> ended: 旧重试命令 [摘要模式] / 保留已发布交付
```

摘要根据本轮已保存的文件和当前分片状态生成。主笔可以在本次答复附上严重发现，范围限于明确要求缺失、核心产物不可用或会改变结果的实质错误。宿主保存有效发现、必需文件缺口与必需资源凭证缺口，同时发布原成果。严重问题排在摘要的执行细节之前。次要建议和无效备注不进入验收消息。发布、发现与摘要在同一 XState 提交内保存。摘要不申请模型或工具额度。取消、目标版本、待确认外部效果和历史核检恢复仍由原守卫处理。

## 交付完成与核检结果

类型：真实 `taskMachine` 交付转移与任务上下文投影。`delivery` 校验检查判据，`reducer` 结算，`operations` 发布和记录核检消息。对应 BT_F85–BT_F87。

### 协作成稿的发布核检（BT_F96–BT_F105）

BT_F118–BT_F129 沿用下图的核检与修订路径。见[发布交接](requirements/publication-handoff.md)、[修订上限](requirements/publication-repair-limit.md)和[局部更正](requirements/publication-edits.md)。局部更正是模型适配器在当前主笔工作中按候选版本组装完整交付的方式，不能直接更新持久稿件。宿主在 DELIVER 时标记长正文自动生成的下载副本。正文修订并沿用该副本时，宿主按原文件标识生成新版，再将正文和附件一起核检。

类型：真实 `taskMachine` 转移，沿用 `running`、`checking`、`ended`。适用范围为配置了协作成稿核检、已接收本轮成员产出后生成的交付。成员原稿、查证失败与分工结论留在已保存的讨论、协助结果和操作回执。可供下游核检查读的成员附件不进入正式附件指针。BT_F109 覆盖因工具请求被拒、关键判据仍缺证据时保留同一候选的路径。

```mermaid
stateDiagram-v2
    running --> checking: DELIVER [候选有效且可核检] / 固定公开稿，随本版核检意图保存可选交接说明
    running --> running: REGENERATE_MODEL_OUTPUT [修订输出无效且未达上限] / 记录失败，按可定位范围纠正
    running --> running: HELP_RESULT 或 STAGE_RESULT [同轮同稿的修订延续] / 保留核检意见和发布纠错计数
    running --> ended: REGENERATE_MODEL_OUTPUT [协作修订达到同类或累计上限] / 保留候选，停止自动修订
    running --> checking: DELIVER [当前版本局部更正已组装且可核检] / 冻结完整新候选，重新核检
    running --> running: CONSUME [多人新长行程稿且有追加请求许可] / 主笔接收一次只读编辑请求
    running --> ended: STOP [协作中且无当前候选] / 保存现有执行记录，提示尚无成稿
    checking --> running: CHECK_RESULT [当前稿件未通过且可自动修订] / 传递候选、核检意见和当前目标的成员原件
    checking --> ended: CHECK_RESULT [工具纠错收尾且仅余未核实项] / 保存各项结论及未发布原稿
    checking --> ended: CHECK_RESULT [当前版本通过且必需验证无缺口] / 记录发布许可，发布绑定的正文和文件
    checking --> ended: 核检结束 [未通过或不可继续] / 保留后台草稿与核检记录
    ended --> running: CONTINUE [当前候选仍有实质意见] / 交给主笔当前稿、该版意见、用户范围与成员原件
    ended --> checking: CONTINUE [当前版本仅有技术故障且可复核] / 重新核检同一候选
    ended --> ended: CONTINUE [技术故障待复核且无检查额度] / 明示额度原因并保留候选
```

BT_F110–BT_F113 沿用现有继续入口。人工返工由用户发起，先前一次自动修订的上限继续有效。旧工作的迟到意见由目标和候选版本围栏拒绝。主笔提交修订稿后，该版本的独立核检可按这次用户明确补充范围的消息标识回读原文。明确要求交付的修订记录放在指定位置，其余过程保存在任务详情。 [返工需求](requirements/collaborative-publication-revision.md)

BT_F114 再次经过图中的 `CONTINUE → 主笔修订 → DELIVER → 独立核检`。新的实质意见绑定刚被退回的版本。同一稿件此前明确的用户范围随修订交接；再次点击继续沿用该范围，明确更改则按真实消息先后保留原要求和变更原话。

BT_F115–BT_F117 沿用同一 `DELIVER → checking` 转移。主笔单独提交的可选说明由宿主绑定新候选，返工时关联所回应的前版意见。同版技术复核可以复用该交接。检查员按用户原话核对公开摘要、正文和文件，并把问题定位到具体字段或附件。若仅返工摘要含未要求的核检回复，有界重写从面向读者的稿件提炼摘要，已提交的正文、文件与内部交接保持原样。纠正回复夹带其他改动、要求使用工具、稿件材料不足或额外编辑请求遇到已知服务故障时，独立核检原候选。对仅更换摘要的修订，核检和发布沿用既有文件。停止、额度耗尽、运行失败及恢复仍按既有未发布候选规则结算。其他任务的建议性核检和执行摘要沿用原路径。

初版行程的正常交付和取证收尾共用提醒去重的写作指引。负责人按用户实际目的保留帮助决策和执行的内容。通常由发布后评分记录轻微的版式、措辞和行动提醒重复。

BT_L127 的初版建议围绕一条主路线和一套三人预算编排，将预约及核实归入同一时间线。用户要求比较或实际约束影响路线时可增加备选。每日安排保留必要的同城替代。公开指导面向旅客，费用依据随对应费用行呈现，国家晚数在影响入境或签证决定时展示。指引继续随同一主笔请求或一次取证收尾请求发送。

协作汇总先交接所选方案的可用材料和真实阻塞，落选方案的比较由既有原件保留。主笔把确认事项放进第一个依赖该信息的准备步骤，并在步骤内说明适用条件和时序。汇总、主笔及核检均沿用现有意图和状态。

普通成稿和一次取证收尾共用同一个主笔编排指引。预算结论按当前附件取值，作者核对过程留在后台。BT_F103 通过同一输出重写事件覆盖核检回复和修订说明两类已观察开头。

BT_F104 在同一主笔工作内暂存完整的新写或替换草稿并使用已有追加请求许可。编辑请求仅携带可信直接输入和待发布文字，并标出草稿中含有时长的城际行。宿主保留原文件名及替换对象，只有保留逐日及转场覆盖的编辑结果进入原 `DELIVER` 路径。失败时以原草稿接受独立核检，原有发布、停止与预算守卫继续生效。

当草稿包含完整连续的 Markdown 逐日表时，隔离编辑把表作为只读内容。宿主通过唯一占位恢复原表，并在占位缺失或重复时回到原稿。首稿给出普通游览日的时段和实际衔接，行前预约各自对应逐日表里的安排。无可定位的完整日程表时继续核对已识别的日次与转场覆盖。

BT_F104 的逐日表可与只列部分日次的转场概览并存。只读编辑的定位依据是覆盖全部已识别日次的连续表，概览中的转场日不会使完整表落入自由编辑。

当选中逐日表时，编辑输出由路线、简短假设、住宿、单套预算和行前步骤组成。宿主放回复用的原表，并使用逐日表中的文字校验步骤的日次与事项。字段格式错误、事项不在该日或用户要求更适合保留当前原稿时，原稿进入同一个独立核检。仍使用同一主笔工作内的一次追加请求。

匹配事项用来核对行前步骤，成稿仅显示对应日次。当共同假设涵盖时刻与价格估算时，宿主可以合并表内单独的估算标签和通用核实后缀。各日行程、时长及指向具体事项的条件随表保留。

BT_F104 同时保留独立交通表内有明确列标且逐日表内缺少的选定转场用时。有效的耗时在日程后合并一行，不需要复写原交通表。主笔新附件的空可选字段适用同一模型接线整理。

逐日表受只读保护前，普通成稿和证据收尾指引都要求每段转场用时出现一次，各提醒紧邻会影响的日次。市内频次只在影响日程安排时出现。

BT_F104 的完整逐日表可用数字首列或显式日次标识，数字首列依据日次表头定位。完整表的编辑入口沿用 `CONSUME`，短稿也可进入；无完整表的长稿继续使用普通文本编辑。BT_F105 在分片和汇总模型返回附件时将空出处列表与空替换标识视为字段省略，之后仍走原结果校验、归并及负责人交接。

发布核检的模型请求先从可信原始输入核对任务方向和关键交付，确认资料符合成稿用途，保护后台信息。来源索引列出当前目标下实际提交成果的成员，模型可按明确要求或影响交付的关键问题查读资料。底线可判定时直接返回。由模型适配器组装请求，沿用图中的 `checking` 状态及发布守卫。

BT_F96 在协作发布核检的模型投影中保留原判据标识和来源绑定。有原文的解析判据指向用户原话。宿主规定的发布和固定来源条件及缺少原文的判据保留判据正文。核检工作、候选、结算和其他核检沿用原路径。

工作保存的判据结论供后台查看。当实际验证仍缺少回执时，宿主独立拦截发布，并让用户保留已完成的后台材料。

普通协助沿用 `waitingAssistance`、结果回交和原请求重试。`assistance` 在请求、结算时保存后台分工与回执，通过既有消息引用向群聊提供简短状态和原请求重试入口。启用协作成稿核检时，状态卡的消息正文只说明进度。请求、答复、失败原因和产物可在任务详情查阅。主笔请求带上同一目标下此前已交接的普通协助成果。明确要求出现在成稿中的审计证据按该要求核检。网页继续使用现有请求标识和重试守卫。

### 建议性核检（BT_F85–BT_F87）

```mermaid
stateDiagram-v2
    checking --> checking: WORK_FAILED [仍有技术补试许可] / 保留候选和诊断
    checking --> ended: CHECK_RESULT [有效候选] / 发布并保存结论、通知发现
    checking --> ended: WORK_FAILED 或 SETTLE [检查无法结论且可交付] / 完成并通知漏项或失败原因
    checking --> ended: SUPERVISE [独立检查超时且当前任务可交付] / 完成并通知核检超时
    ended --> checking: CONTINUE [用户明确重试检查且有检查额度] / 保留已发布交付、重新领取同一候选
```

独立检查工作的正常领取、预算和候选版本守卫继续有效。独立审批、停止和未决外部效果遵守既有监督约束。重试期间保留原发布记录。迟到的旧尝试不能作为当前核检的依据。

## 模型请求的上下文与工具修正

BT_M70–M72 沿用真实分片工作 pending → inflight → done。局部修正不能执行时，适配器在同一 inflight 工作中追加一条宿主说明，保留已取得的工具资料。经现有 CONSUME 批准后只请求一次最终答复，接受的回复以 DISCUSSION_RESULT 交接，部分成果及文件保存在原分片。答复仍无效或额度不足时沿用 WORK_FAILED 交接，剩余重试额度不触发格式修复。停止、超时、结果版本和重启使用原守卫。

类型：请求投影与检查材料读取流程。所有者为 `OpenAICompatibleAdapter`、`WorkRunner` 和 `taskMachine`。对应 BT_Y180、BT_M68–M69、BT_F19、BT_F22、BT_F24、BT_F84。

```mermaid
flowchart TD
  A[已领取模型工作] -->|CONSUME 校验通过| B[发送稳定指令及当前输入]
  B -->|工具名或参数不合规| C[指出原始字段错误；名字有误时列出本轮可用名称]
  C -->|REGENERATE_MODEL_OUTPUT 和 CONSUME 校验通过| D[发送单工具参数修正]
  D -->|同一动作重新校验通过| E[既有工具授权和结算]
  D -->|分片不能修正且 CONSUME 通过| P[请求一次分片最终答复]
  P -->|有效答复| Q[DISCUSSION_RESULT 交接原分片]
  P -->|无效答复| F[WORK_FAILED 结算并保留原因]
  D -->|核检明确放弃或修正耗尽| R[BEGIN_READ_FINALIZATION 登记 toolRequestRejected]
  C -->|核检已无纠错额度| R
  R -->|CONSUME 一次收尾许可| J[用固定候选、判据和已有材料提交逐项结论]
  R -->|检查额度不足| U[逐项记录未核实及原因]
  J -->|再次请求工具或结论无效| U
  J -->|有效结论| H
  U --> H
  D -->|其他工作仍不合规或额度不足| F
  B -->|check 按固定引用查读| G[从已冻结材料读取一页]
  G -->|CONSUME 校验通过| B
  B -->|合法检查结论| H[CHECK_RESULT 与现有发布守卫]
```

`discoverHost` 在宿主执行后投影技能候选，宿主通过 `loadSkill` 回执固定版本。每个模型请求以同一工作的稳定指令和输入开头，工具回执与实时观测位于其后。检查首轮携带完整交付与判据，固定来源以索引表示。查读只访问当前检查工作已获取的固定材料，不启动进程或重新采集。已停止、过期、版本不符、超额以及迟到的请求沿用现有守卫。检查的最终 JSON 错误仍使用既有技术补试。

BT_F106–BT_F109 在同一核检工作内纠错。若只是参数有误，动作及其名称继续固定。明确放弃、修正耗尽或检查额度不足时，宿主保存收尾原因。收尾请求只允许对原候选作判断，缺少材料的判据需说明原因。该请求使用检查额度，恢复时沿用持久化的领取标记。普通核检保存结论并按原交付规则提示缺口，对已发布稿的手动复核保留原发布版本。协作发布核检在仅余取证缺口时保留当前未发布稿，确认稿件自身有问题时仍可按现有规则交给主笔修订。

BT_M62 的网页指令要求按回执的精确续页位置读取影响交付的内容。对用户未要求精确或即时查证的可选细节，尝试合适的来源后可用带条件估算或官方复核步骤完成答复。完整材料和用户明确要求继续按原授权读取。网页工具依然沿图中的已领取工作 → 授权与结算 → 同一工作后续请求或有效答复，提示本身不增设请求或预算守卫。

BT_L127 的主笔最终请求复用交付核对指令。行程先给旅行者主线、三人总预算和紧急预订决策，再列逐日计划。主笔核对城市顺序、住宿晚数、费用合计及各项条件，把支持行程的事实和来源写入正文，过程记录由原工作回执保存。单篇攻略用一个合成产物交付；当天关键景点开放条件未确认时给出同城替代。行程须汇总所有城市的国家级夜数，签证与票务按已核对的适用条件表述。该指令随已有的单次收尾请求一起发送，保存材料、响应类型、再次调用拒绝和结算路径由上述工作流程管理。

## 模型成功响应资源边界（BT_M46–BT_M49）

**图型：适配器传输处理流程；所有者：`OpenAICompatibleAdapter`。任务生命周期仍由真实 `taskMachine` 管理，`WorkRunner` 只执行已持久化且领取通过的意图。**

```mermaid
flowchart LR
    I[持久化模型意图] -->|CLAIM / 校验版本与预算| C[已领取]
    C -->|CONSUME / 保存请求计费| R[读取成功响应]
    R -->|完整结束且实际字节不超过上限 / 解析完整协议| V[既有结果事件]
    R -->|实际字节超过上限 / 取消读取| F[WORK_FAILED transient=false]
    R -->|STOP / 取消读取并丢弃部分内容| S[既有停止结算]
    R -->|期限到达 / 取消读取| F
    F -->|owner 失败 / 保留明确原因| H[waitingHuman]
    F -->|check 失败 / 不发布候选| E[ended partial]
```

上限覆盖 HTTP 成功体的实际解压后字节；`Content-Length` 仅是供应方声明，缺失、夸大或压缩长度都不能替代实际计数。每服务 `maxResponseBytes` 为正安全整数，缺省 8 MiB，环境参数 `MODEL_MAX_RESPONSE_BYTES` 与各角色前缀可配置；它与 `maxTokens` 分别约束宿主资源和模型输出期望，不互相推导。读取不完整内容不能生成结果、产物、候选或格式修复请求，超限明确报告 `MODEL_RESPONSE_TOO_LARGE`，且不是可自动重试的瞬时故障。

这次不新增 XState 状态或调度：复验真实模型的非瞬时 `WORK_FAILED`、`STOP` 和迟到结果守卫。预算和重启仍沿用既有领取/CONSUME/RECOVER；已结算超限请求不会重放，未完成安全请求恢复时重新领取并受相同配置签名检查。若配置上限改变，旧绑定由现有配置版本守卫拒绝，需可信恢复。
<a id="kej-107108-组合验证补充"></a>

## KEJ-107／108 组合验证补充

下表是六组 KEJ-107 与十一组 KEJ-108 的状态所有权索引。TLA 节点是声明域内的验证投影，不是新增 taskMachine 状态、parallel 区域或 actor。完整运行与独立读回入口见[有限形式化验证](formal-verification.md#kej-107108-组合覆盖)；Gherkin、TLC、双存储回放、真实进程和浏览器分别报告。

| 范围 | 图型与源码所有者 | 细化图与场景 |
| --- | --- | --- |
| KEJ-107 #1 本地效果 | 上下文与日志协议：taskMachine/localOperations、TeamEngine、CliJournal | [可信回执与工程独占](#本地效果可信回执与工程独占)，BT_L90–L93 |
| KEJ-107 #2 宿主续办 | 上下文：taskMachine/hostRetryRequests/hostRetryBatch | [失败命令的宿主续办](#失败命令的宿主续办)，两个来源、两批的有限验证 |
| KEJ-107 #3 工程验证 | 上下文与执行流程：task/verification、WorkRunner、checkDisposition | [工程验证与发布](#工程验证与发布)，BT_F50–F51 |
| KEJ-107 #4 共享预算 | 上下文：task/budget、discussion、map-reduce、review与hostRetry预留 | [协作预算、输入与取消恢复](#协作预算输入与取消恢复)，BT_J01–J02 |
| KEJ-107 #5 输入边界 | 上下文：task/input、assistance、delivery、生命周期守卫 | [输入意图解析](#输入意图解析)及[组合边界](#协作预算输入与取消恢复)，BT_J03 |
| KEJ-107 #6 取消恢复 | 上下文：task/facts、reducer、operations与engine.recover | [讨论取消与恢复](#讨论取消与恢复kej-106)及[组合边界](#协作预算输入与取消恢复)，BT_J04 |
| KEJ-108 A1 交付周期 | 上下文：候选、检查意图、publishedDelivery与历史final | [连续交付周期](#连续交付周期)，BT_F52 |
| KEJ-108 A2 协助重试 | 上下文：assistance、results、retryOf与TeamEngine可信命令 | [重试的结果选择](#协助重试的结果选择)，BT_K01–K02 |
| KEJ-108 A3 评审队列 | 上下文：task/assistance、review.targets/completed与汇总意图 | [成员评审](#成员评审)及[组合边界](#协作预算输入与取消恢复)，BT_J05 |
| KEJ-108 A4 延期协调 | 上下文：task/policy、guards、deferredCoordination与进展事实 | [延期协调义务](#延期协调义务)，BT_J06 |
| KEJ-108 A5 授权组合 | 真实XState与上下文：executionMachine、LocalOperation、hostSession | [授权组合图](authority-composition.md#状态域与共同边界)，BT_N30–N32 |
| KEJ-108 A6 冻结来源 | 房间事务与上下文：engine.submit、resolveArtifactSource、sourceArtifact | [直接来源与冻结原文](#直接来源与冻结原文)，BT_F53 |
| KEJ-108 B1 网页回执/快照 | UI投影：Workspace每群草稿/身份、useWorkspace轮询 | [跨群发送回执与快照](#kej-108-b1跨群发送回执与快照隔离)，BT_U20–U21 |
| KEJ-108 B2 服务 | 宿主控制器：WebService的startup/closing、登记与故障范围 | [启动关闭与泵](#kej-108-b2服务启动关闭与泵调度隔离)，BT_K03–K07 |
| KEJ-108 B3 准备 | 宿主流程：SkillRegistry快照、LocalRuntime隔离副本 | [准备重入](#技能与隔离副本准备重入)，BT_L81–L84 |
| KEJ-108 B4 会话 | 适配器流程：WorkRunner、OpenAICompatibleAdapter消息与资料 | [混合工具和格式修正](#模型工具会话和格式修正)，BT_M50–M51 |
| KEJ-108 B5 观察器 | 已有两个真实XState的I/O适配：generation、bridge与消息端口 | [两代装载](#kej-108-b5两代-inspector-装载隔离)，BT_V41 |

### 本地效果、可信回执与工程独占

类型：持久化上下文/日志协议的有限验证投影；所有者：`taskMachine` 的本地子操作、`TeamEngine` 事务、`CliJournal`。验收 BT_L90–L93；真实进程窗口继续由 KEJ-103/104 承担。

```mermaid
flowchart LR
    Q[已保存待领取] -->|LOCAL_CLAIM / 原子占工程| C[已领取]
    C -->|journal prepared / 保存准备日志| P[可能启动且没有确定回执]
    P -->|宿主丢失后RECOVER / 保留占用| U[效果未知]
    C -->|可信notStarted且无日志 / 更换领取身份| Q
    P -->|journal settled / 保存原回执| R[原确定回执已保存]
    U -->|可信原回执| R
    R -->|LOCAL_RESULT或LOCAL_RECONCILE / 原子保存检查点和释放工程| D[原操作已结算]
    R -->|提交失败 / 全部回滚| R
```

准备日志不证明未启动，未知效果不重放；停止后只结算原命令，错误session不能推进检查点。主图只追踪一个原命令、一个竞争工程的任务、至多一次丢失/提交失败；无日志重新领取是独立公开实例。宿主续办的[既有批次图](#失败命令的宿主续办)另以两个来源、两批及排队/成功/拒绝/未知四种前缀组合，不能把批次退休视为物理效果消失。确定回执后的进展依赖恢复/提交公平，未知效果允许一直等待。

### 工程验证与发布

类型：执行器和任务上下文处理流程；所有者 `task/verification.ts`、WorkRunner 与 CHECK_RESULT reducer。验收 BT_F50–F51；有限 Verification 模型还比较实际文件 verified 状态。下图不是新增 XState 状态。

```mermaid
flowchart TD
    current[已领取当前检查] --> request[CONSUME / 按检查预算授权模型请求]
    current --> validation[LOCAL 请求/领取/启动/结果 / 保存实际验证回执]
    request --> remedy[同一检查工作 / 读取资料并直接补救]
    validation --> remedy
    remedy --> version[有合法成功验证回执时 / 请求同工程版本复核]
    remedy --> result[CHECK_RESULT / 当前候选与必要协议有效]
    version --> result
    result --> published[原子保存修正稿、最新结论、发布记录和 final]
    published --> gap[缺失/失败/版本不同 / 正文声明缺口且文件保持未验证]
```

没有验证成功回执也可调用检查和提交带缺口的内容；verifyWorkspace 的请求身份仍要求绑定实际验证工程和版本。工具请求、领取、启动、回执、模型结果与发布各自通过真实事务，不合并成不存在的原子动作。TLC 外部版本变化用一个不相等值代表；本回放不证明真实文件系统散列或供应商语义。

### 连续交付周期

类型：上下文生命周期；所有者：`CONTINUE/DELIVER/CHECK_RESULT`、`boundCheckProblem` 与 `operations.finish`。验收 BT_F52。

```mermaid
stateDiagram-v2
    published --> working: CONTINUE [原工作已结算] / 新epoch和交付周期，保留原发布
    working --> checking: DELIVER [当前版本有效] / 固定新候选和检查
    checking --> checking: 旧检查或candidateRevision不符 / 拒绝且保留原发布
    checking --> published: CHECK_RESULT [当前绑定有效且有修正稿] / 保留旧稿并保存同文档下一修订与新final
    checking --> published: CHECK_RESULT [当前绑定有效] / 采用最新结论并声明缺口后交付
    published --> published: 重复或迟到回执 / 不改历史选择
```

Cycles 只覆盖一个任务、三个发布周期、四个文档修订、跨周期一次自动修正及一次回滚/重开；历史artifact/final逐步保持相同身份和正文。活性假设持续可用的Draft/Pass/Reopen最终被调度，不保证无限周期或供应商永远成功。

### 直接来源与冻结原文

类型：房间可信事务与任务上下文；所有者：`engine.submit/resolveArtifactSource`、任务固定来源和交付。验收 BT_F53，沿用[跨任务产物引用](#跨任务产物引用kej-98)的真实阶段。

```mermaid
flowchart LR
    A1[A第一版已发布] -->|submit / 固定原文及元数据| B1[B冻结A第一版]
    B1 -->|STOP / 保留来源| BS[B已停止]
    BS -->|A继续并发布新版| A2[A新版取代旧选择]
    A2 -->|新请求选择A旧版 / 拒绝| A2
    A2 -->|CONTINUE B / 来源仍为A第一版| BR[B继续冻结来源]
    BR -->|独立检查通过| BP[B独立发布]
    BP -->|submit直接引用B| C[C只标记直接来源B]
```

来源全文、哈希与元数据创建时冻结，不随A后续发布漂移；原请求重放不能换来源。有限域为同群三个任务，A两版、B停止后继续、C引用B；一次重开与特定安全位置的公开RECOVER。它不证明任意来源图、跨群权限或正文保留语义。

### 协助重试的结果选择

类型：任务上下文生命周期；所有者：`task/assistance`、`results`、`retryOf` 以及 `TeamEngine.submit` 的可信命令事务。验收 BT_K01–K02，原子消费仍复用[协助结果交接](#协助重试与结果交接)。

```mermaid
flowchart TD
    U[直接用户RETRY_ASSISTANCE] --> G{当前负责人和权限允许}
    G -->|否 / 拒绝且状态不变| N[不产生新核查或交接]
    G -->|是| R{已有有效待消费结果}
    R -->|是 / 原子消费原结果| H[负责人收到一次结果]
    R -->|否且可重试 / 保存retryOf| A[至多一个新核查]
    A -->|重复新命令 / 不重复新尝试| A
    A -->|当前重试结果有效 / 原子交接| H
```

已保存与失败前缀分别建模；失败后的原结果是迟到结果，不能伪装成当前成功。有限域含一个逻辑协助、一个重试后继、一次恢复、两种负责人及一次权限变化；不保证无限重试。合法的旧成功命令回执重放与新的错误资格请求分别处理，不把回执`ok`误当新增权限。

### 协作预算、输入与取消恢复

类型：真实任务拥有的上下文投影；所有者：`task/budget/input/assistance/discussion/map-reduce/facts/operations` 与生命周期守卫。验收 BT_J01–J05，沿用原输入、协助、评审和讨论图。

```mermaid
stateDiagram-v2
    [*] --> promised: 直接邀请 [成员与基础余额充足] / 保存协作义务
    promised --> collecting: CLAIM [仍保留后继费用] / 一次计费
    collecting --> synthesis: 最后成员结算 [回执有效] / 保存唯一汇总
    synthesis --> owner: DISCUSSION_HANDOFF [主通道与物理效果已结算] / 唯一负责人续办
    collecting --> retired: STOP或目标变化后RECOVER [效果已知] / 退休废弃工作
    collecting --> uncertain: RECOVER [效果未知] / 保留占用并拒绝继续
    uncertain --> retired: LOCAL_RESULT [匹配且可信结算] / 保存原回执
```

额外请求复用原计费接口，不得耗尽已承诺的成员、汇总、负责人和检查费用。输入在旧协助/检查结算后才解释，旧检查不能忽略未处理补充。评审修复保留其余成员结果，已完成成员集合去重，完整收集只生成一个当前汇总。

DiscussionBudget/ReservedRequests、InputBoundary、CancelledDiscussion、ReviewQueue 是独立小模型：分别有两成员、四种预留前缀、一次补充/恢复、分片或讨论×三种取消×两种物理效果，以及两评审者/一次显式修复等各自上限。取消域还保留主通道的 `primaryBusy`：旧成员退休不代表旧负责人已结算，新邀请须同时满足两者。公开回放检查真实模型及双存储；输入域、有限实例和TLC探索不混计。不知道效果何时能核清时，只保证保留边界，不保证后继最终执行。

直接发送任务 `RECOVER` 与重新打开房间后的宿主恢复选择分别建边。已结束任务若安全旧同伴已退休、只剩物理效果未决的成员，房间恢复可能零提交并保持原占用；不能将此路径画成已发生任务 `RECOVER` 或效果已知。可信结算与旧负责人返回仍分别核对，模型不承诺该历史下 WebService 自动启动物理核对。

### 延期协调义务

类型：任务上下文生命周期；所有者：`task/policy`、`guards`、进展/活动/重复失败事实及 `deferredCoordination`。验收 BT_J06，复用[协调决策与等待原因](#协调决策校验与等待原因)。

```mermaid
stateDiagram-v2
    [*] --> monitoring
    monitoring --> deferred: 重复失败达到阈值 [边界尚不安全] / 保存协调义务
    deferred --> deferred: 普通活动 / 不抹除协调义务或伪造真实进展
    deferred --> deferred: 新证据 / 更新真实进展及重复检测事实
    deferred --> coordinating: 安全边界 [无旧在途或未知效果] / 保存唯一协调意图
    deferred --> stopped: STOP / 停止并保留历史
```

验证域只有一条安全工具工作、两个失败指纹、阈值2、一次真实进展/普通活动和一次恢复；履行义务依赖声明的安全边界与弱公平。这里不增加产品状态，也不声称所有时间和失败序列的活性证明。

### 技能与隔离副本准备重入

类型：宿主准备处理流程；所有者：`SkillRegistry` 的快照发布和 `LocalRuntime` 的隔离副本准备。验收 BT_L81–L84。完整流程、真实rename/marker屏障和准备义务见[准备状态图](preparation-composition.md#准备状态与所有者)。

成功路径要求同一固定版本的正文、资源和脚本完整；已有最终路径仍须补足只读目录，合法marker仍须核对本次使用的HOME、TMPDIR与适用检查输出目录准备。复制失败或源变化不能交给执行器，同一工作可重试。原图不将可解析marker等同为整个准备步骤原子完成。检查输出目录的重入场景通过既有生产流程，无新增产品修复。真实SIGKILL只证明声明窗口的进程重入，不证明硬件断电或任意外部篡改；模型/工具I/O仍从已保存并领取的意图发起。

### 模型工具会话和格式修正

类型：执行器/适配器处理流程；所有者：`WorkRunner`、`OpenAICompatibleAdapter` 的当前工作消息与资料。验收 BT_M50–M51，沿用[格式修正](#模型输出格式修正)及本地操作领取/回执边界。

```mermaid
flowchart LR
    W[当前工作与固定身份] --> T[按已授权请求取得工具资料]
    T --> M[最近一条保留原文，更早的已结算结果改为回执卡]
    M -->|输出不合规 / 保存诊断而非回显无效原文| R[有界格式修正]
    R -->|不自动重跑工具| M
    M -->|合法角色动作 / 回传现有状态机| D[真实结果提交]
    D --> N[另一工作从独立资料上下文开始]
```

有限短序列交错网页搜索、抓取、公共技能、本地技能读取与格式修正；真实适配器/执行器处理消息，网络回应受控，本地资料是真实不可变快照。后续请求保留最近一条工具原文；更早的已结算抓取和本地读取改为回执卡，正文仍在捕获或操作回执中。没有持久回执的搜索保持原文。只证明这些声明序列中的资料保留、无隐式重跑与工作隔离，不证明任意长度会话、模型语义或所有协议输入。格式修正和已付请求仍受既有预算、停止、期限与版本规则约束。

### KEJ-108 B2：服务启动、关闭与泵调度隔离

类型：宿主控制器生命周期；所有者：`WebService` 与 `serviceLifecycleMachine`。服务阶段以文末显式五态模型为准，`running/failedRooms` 仍保存工作与房间事实。验收BT_K03–K09。实际意图、领取、预算、停止与恢复继续由真实taskMachine及其executionMachine子actor和TeamEngine事务拥有。

```mermaid
stateDiagram-v2
    [*] --> recovering
    recovering --> running: startup完成 [未关闭] / 允许kick
    recovering --> closing: close / 禁止新的核对与执行，等待已开始核对返回
    running --> closing: close / 禁止排队微任务启动，结算已开始工作
    closing --> closed: startup与登记工作结算 / 释放timer与SQLite
    running --> roomFailed: 非存储hostError / 暂时隔离本房间并保存真实监督原因
    roomFailed --> roomFailed: 下次监督前提交或finally / 保留输入但不启动本房间外部操作
    roomFailed --> roomFailed: 其他房间有效工作 / 其他房间继续独立调度与结算
    roomFailed --> running: 下一次监督 [engine健康且RECOVER成功] / 核对原事实后清隔离并按原窗口和预算kick
    roomFailed --> storageFault: 存储故障 / 所有房间拒绝新事务许可
    running --> storageFault: 任一存储提交失败 / 同engine所有房间拒绝新的事务许可
    storageFault --> storageFault: 定时、提交、微任务 / 无新外部执行
    storageFault --> closed: close / 释放故障实例
    closed --> recovering: 新实例打开同库 / 依既有RECOVER核对持久事实
```

```mermaid
stateDiagram-v2
    [*] --> absent
    absent --> registered: kick [持久化pending且该room/work未登记] / 先保存执行Promise
    registered --> registered: timer或重复提交 / 不重复登记
    registered --> started: 执行微任务 [未关闭] / runOne领取与一次性许可后调用适配器
    registered --> settled: 执行微任务 [关闭] / 不调用执行器
    started --> settled: 结果或失败返回 / 原状态机结算
    settled --> absent: finally / 释放登记并按新意图重新kick
```

不新增XState业务状态：startup、close与微任务/定时器是宿主资源与调度控制，不能伪装成任务状态。实现前复验真实taskMachine的RECOVER将未决物理操作保留unknown、STOP拒绝旧工作领取、重复提交保持同一回执；保存模型版本和轨迹。接线测试使用真实SQLite、公开WebService与TeamEngine API建立前缀，不读取私有Map；用公开LocalRuntime.reconcile实例方法的受控Promise阻塞外部依赖，用Node受控setInterval驱动实际回调。ESM加载器仅在独立诊断进程观察公开WorkRunner.runOne或在该宿主边界抛出非存储错误，不把适配器WorkFailure当成hostError，不新增生产测试开关。存储故障使用真实SqliteStore.failNextCommit回滚。重开必须关闭旧连接并打开同一路径，不复制预期数据库状态。有限序列与接线证据不声称是TLC证明或真实OS进程恢复验收。

KEJ-113修订BT_K07：非存储宿主故障是需要监督推进的暂时房间事实，不是本实例永久停办的权限。真实`SUPERVISE(hostFailure)`留下原因，下一次实际定时回调经`Engine.recover`重核，再沿原硬截止和既有预算调度；未知物理效果继续由原任务模型保留，不因此重放。K07直接检验错误发生在适配器之前、监督前隔离、其他房间完成、同实例恢复完成及同库重开不重复完成结果。K06的存储故障全实例fail-stop断言保持不变。

### KEJ-108 B1：跨群发送回执与快照隔离

类型：UI 投影。所有者：`Workspace` 的每群草稿、来源与待核对发送身份；`useWorkspace` 的当前群与轮询。验收：BT_U20、BT_U21。

```mermaid
stateDiagram-v2
    [*] --> editing
    editing --> sending: 发送 [连接且输入有效] / 捕获群、完整载荷和请求身份
    sending --> receiptUnknown: 网络回执丢失 / 按群保留草稿、来源和身份
    receiptUnknown --> receiptUnknown: 切群并在另一群发送成功 / 不清除此群身份
    receiptUnknown --> sending: 重试 [同群同载荷] / 复用原身份
    sending --> editing: 提交成功 / 仅清本群草稿、来源和身份
    sending --> editing: 明确拒绝 / 保留本群输入并使本次身份失效
```

```mermaid
stateDiagram-v2
    [*] --> pollingCurrent
    pollingCurrent --> pollingCurrent: 切群 / 取消旧请求并以新群开始轮询
    pollingCurrent --> pollingCurrent: 快照成功 [未取消且仍为当前群] / 更新当前快照和连接
    pollingCurrent --> pollingCurrent: 快照失败 [未取消且仍为当前群] / 显示连接中断
    pollingCurrent --> pollingCurrent: 旧请求成功或失败 [已取消或群不同] / 忽略且不再安排旧群轮询
```

不增加业务 XState 状态或转移：UI 只提交既有可信 HTTP 消息命令，业务请求指纹与回执继续由 `TeamEngine.submit` 同一事务拥有。实现前以真实 taskMachine/TeamEngine 内存模型复验提交、重复标识、不同内容拒绝及两个群隔离，不模拟网页调度为业务机。真实 Chromium 验收只在生产服务已提交后丢弃传输回执；SQLite 只读核对消息/任务，所有产品写入经网页。旧快照来自实际 HTTP 读取，通过传输屏障控制交付顺序；不注入React状态或伪造业务成功。

### KEJ-108 B5：两代 Inspector 装载隔离

类型：已有真实 XState 的浏览器适配器异步生命周期；所有者：`createInspectorWindow` 的 generation、target、bridge、watcher；真实协议模型仍为 `inspectorWindowMachine` 和 `inspectorMachine`。验收：BT_V41。

```mermaid
stateDiagram-v2
    [*] --> loadingCurrent
    loadingCurrent --> loadingCurrent: 关闭旧窗并重新打开 / 释放旧监听并增加generation
    loadingCurrent --> waitingHandshake: 装载成功 [token等于当前generation且窗口未关闭] / 连接、先监听后导航
    loadingCurrent --> loadingCurrent: 旧装载成功或失败 [token过期] / 不导航、不发送、不改变反馈
    waitingHandshake --> connected: 握手 [source和origin可信] / 先注册最新身份再发快照
    connected --> connected: 选择身份变化 / 同窗先注册新身份再发快照
    loadingCurrent --> disposed: DISPOSE / 增加generation并释放资源
    waitingHandshake --> disposed: DISPOSE / 释放资源
    connected --> disposed: DISPOSE / 最多一次断连通知并释放资源
```

沿用真实两张XState模型，不改业务模型；实现前用纯 initialTransition/transition 复验 OPEN/OPENED/WINDOW_CLOSED/OPEN/DISPOSE 与可信/不可信握手、SELECT先注册的路径。随后有限枚举两代装载先后×旧代成功/失败，在生产控制器和真实 bridge 上通过受控 host、deferred loader、消息端口验证；不接官方网络，不把浏览器端口替身当作真实官方登录验收。关闭前后的迟到回调不得重新创建监听；允许关闭时协议要求的一次 disconnected 消息。


## 同任务 CLI 调用经验投影

类型：上下文只读投影；所有者 `src/task/tool-knowledge.ts`，输入为真实任务 XState 已保存的 `localOperations`。验收 BT_L109–L110。复用原有 LOCAL_REQUEST → LOCAL_CLAIM → LOCAL_STARTED → LOCAL_RESULT 生命周期，不新增任务状态、操作或调度权。

```mermaid
stateDiagram-v2
  [*] --> 未验证
  未验证 --> 已验证: LOCAL_RESULT [succeeded且exitCode为0] / 保存原命令回执
  已验证 --> 可见经验: 模型请求 [同任务当前epoch与goalVersion且成员有工具权限] / 投影命令参数和回执标识
  可见经验 --> 独立读取: LOCAL_REQUEST [成员自行选择命令且原授权守卫通过] / 保存新的操作意图
  独立读取 --> 已验证: LOCAL_RESULT [成功] / 保存独立回执
```

经验只含受限命令、来源成员、执行环境、结束时间及回执标识，不复制资料正文、认证环境或执行批准，不证明其他资源读取成功。任务停止、旧目标/轮次、撤权、失败或效果不明的操作不可见。模型每次请求前重新投影，正在并行的成员能在后续轮次复用先完成者的方法；首轮同时发起的探路不自动合并。每条实际命令仍单独持久化、批准、领取、结算和计费，停止及重启恢复沿用原生命周期。

模型层先以真实 taskMachine 合成事件验证成功/失败/效果不明/版本和权限过滤，再接入运行器的动态读取与适配器上下文。不对未知命令做只读推断，不跨任务共享数据。

### 工具推荐与失败纠正（KEJ-112）

对应 BT_L117–BT_L124。类型：上下文读取投影及真实 taskMachine 的本地请求守卫；所有者：`task/tool-guidance.ts`、`local-operation.ts`、`LocalRuntime`、`WorkRunner` 与模型适配器。沿用 `LOCAL_REQUEST → LOCAL_CLAIM → LOCAL_STARTED → LOCAL_RESULT`，不增加顶层状态、自动帮助执行或纠错调度器。

```mermaid
stateDiagram-v2
    [*] --> observation: 模型请求 [当前工作有效且有本地权限] / 投影完整精简目录和最近失败诊断
    observation --> queued: LOCAL_REQUEST [动作合法且相同可诊断失败少于2次] / 保存操作意图
    observation --> rejected: LOCAL_REQUEST [相同可诊断失败达到2次] / CLI_REPEAT_FAILURE_LIMIT且不创建操作
    queued --> claimed: LOCAL_CLAIM [权限期限预算与租约有效] / 按原规则计费
    claimed --> awaitingApproval: LOCAL_APPROVAL_REQUIRED [请求宿主执行] / 等待用户决定
    awaitingApproval --> queued: LOCAL_APPROVAL_DECISION [批准] / 保存批准
    awaitingApproval --> failed: LOCAL_APPROVAL_DECISION或EXPIRED [拒绝或过期] / 不提供纠错诊断
    claimed --> failed: LOCAL_RESULT [准备或沙箱失败且效果已知] / 保存未启动回执
    claimed --> running: LOCAL_STARTED [执行许可有效] / 记录启动
    running --> failed: LOCAL_RESULT [已结算且效果已知且失败] / 保留真实回执
    running --> succeeded: LOCAL_RESULT [已结算且效果已知且成功] / 保留真实回执
    running --> uncertain: LOCAL_RESULT [未结算或效果不明] / 阻止继续模型
    failed --> observation: 后续模型请求 [当前工作仍有效] / 引用操作标识提供诊断
```

投影仅读取已发布快照与当前工作已保存回执，免费且不产生操作意图。BT_L117、BT_L118 在 R-U01 下改为返回全部已注册工具及全部已扫描技能元信息，不再以词面匹配或前五项隐藏能力；目录明确为空、未配置和来源扫描不完整分别报告。BT_L124 保留既有注册表扫描边界，明确已扫描项没有被展示策略省略，不把不完整来源宣称为全部工具。目录不能证明安装、登录、联网、执行成功或授权。帮助和修正动作仍由模型显式申请并经过原状态机；模型可直接选择 host，但元信息不会自动转换命令执行环境或批准调用。

重复守卫仅用于 owner/assistance/facilitator 的 runCli：命令、argv、cwd（缺省 .）、技能（缺省 null）和环境（缺省 sandbox）相同且已有两次明确可诊断失败时拒绝。reason/timeout 不参与键；不同参数仍受原额度约束。unknown 业务失败不计数，批准拒绝/过期、取消及 uncertain 不提供重试诊断。诊断不证明失败命令没有产生文件或远端影响；必须核对原回执再决定修正。

停止、旧目标/轮次、过期、撤权、未授权、最终检查及物理效果不明不投影推荐；已有 STOP/恢复/迟到结果/额度和审批守卫保持。重启从 localOperations 重新推导计数，不补回次数，不修改 KEJ-111 的 Web 恢复状态。实现前门槛使用真实 XState 逐事件持久化往返，验证重复限制、不同帮助参数、恢复及各拒绝边界；之后验证实际模型输入、目录及真实 CLI 接线。

### 统一工具上下文与目录快照

BT_Y225–231、BT_Y268 在已领取且允许观察的输入理解或负责人首轮请求中追加三路工具候选。这里是 `WorkRunner`、`ToolInventoryStore`、模型适配器的只读上下文处理流程。任务仍经原有 CLAIM、执行许可及 INTERPRETATION_RESULT 转移。候选查询与等待上限不生成状态、执行意图或额度事件。停止、权限撤销、过期和旧目标代次由原有活性与可见性守卫核对，只有仍有效的工作可以组装候选并发出模型请求。

```mermaid
flowchart LR
  claim[已有领取与执行许可] --> observe{工作有效且允许观察目录}
  observe -->|可以| sandbox[沙箱工具按名称与用途召回]
  observe -->|可以| skills[任务固定代次的宿主技能召回]
  observe -->|可以| cli[当前已发布宿主 CLI 索引召回]
  sandbox --> result[三路共用 10 秒等待预算 / 保留已完成路线]
  skills --> result
  cli --> result
  observe -->|目录不可见| request[现有模型请求路径]
  result -->|三路完成或等待到期| request
  request --> validate[按当前角色校验回复]
```

BT_Y232–235 在 `ToolInventoryStore` 发布目录前补充已装 CLI 的用途资料。下图为目录构建及模型投影流程。启动与刷新读取随应用发布的离线快照，分别使用宿主和沙箱的实际安装归属完成匹配。可用的本机命令级说明优先展示，补充用途参与召回。别名只指向同一环境已装的实际命令。首轮回复只含每路最多 3 项的候选，使用 2 KiB 消息限制和 10 秒等待预算。

```mermaid
flowchart LR
  scan[启动或刷新 / 读取各环境已装 CLI 与本机说明] --> match{离线索引与安装归属相符}
  snapshot[随应用发布的固定版本快照] --> match
  match -->|相符| enrich[补充用途和来源 / 保留原本机说明]
  match -->|索引不可用或归属不符| scanned[使用原目录]
  enrich --> published[发布同代快照与索引]
  scanned --> published
  published --> shortlist[首轮三路召回 / 受原数量、容量和时间限制]
  published --> explain[受信工作查询实际命令与环境 / 返回一项的有限示例及来源]
  explain --> next[沿用原模型请求计量]
```

适配器使用 gateway 的 `system.describeCli` 核对工作权限与所选环境后投影一项用法。索引和示例属于元数据，目录读取不消费工具执行额度。真实调用继续从 `LOCAL_REQUEST` 进入领取、授权和结算，执行指纹依据原命令计划。该流程复用现有 XState 领取、活性和权限守卫，无需新增状态转移。[Clidex 目录验收](requirements/clidex-cli-catalog.md)

#### 私有 CLI 用法与查询路由

BT_Y236–BT_Y241、BT_L157–BT_L159。下图描述目录发布和查询流程，由 `ToolInventoryStore` 与 gateway 负责。静态私有资料核对已装命令在所选环境的实际路径与可执行文件摘要。有效描述和别名随目录快照和索引发布，详细用法只在查询单项命令时进入模型请求。

```mermaid
flowchart LR
  imported[导入管理员准备的资料 / 绑定当前安装] --> refresh[启动或显式刷新 / 读取实际安装及静态资料]
  refresh --> verify{私有资料与该环境安装匹配}
  verify -->|匹配| overlay[补充私有用途和别名]
  verify -->|缺失或校验失败| fallback[使用可用本机和公共目录]
  overlay --> publish[发布同一代次目录和索引]
  fallback --> publish
  publish --> lookup{获准工作按命令名与环境查询}
  lookup -->|该命令要求宿主 / 目录事实或精确 PATH 确认| host[返回 CLI_REQUIRES_HOST 和 requiredExecution]
  lookup -->|指定环境已装| usage[依次选用公共用法、私有用法、本机说明]
  lookup -->|指定环境不可用| missing[返回不可用]
```

查询沙箱中不适用的宿主专属命令时，先给出确切宿主环境提示。当前目录缺项时，按该命令复用实际路由使用的精确 PATH 判断，保留目录明确指定的沙箱规则。安装路径、可执行文件摘要及本机资料路径留在宿主。静态导入、目录刷新和用法查询均不启动命令。工作中的用法查询作为元数据动作参与通用循环检测。该变化复用 XState 的领取、有效工作和执行守卫，实际 CLI 调用仍通过原执行入口及按风险审批。[私有 CLI 用法验收](requirements/private-cli-usage.md)

对应 BT_Y121–BT_Y130、BT_Y173–Y175、修订后的 BT_L117/BT_L118/BT_L124。第一张图是**宿主内存快照生命周期与模型上下文读取流程**，不是任务 XState；源码所有者为 `LocalRuntime` 的目录刷新与 `WorkRunner`、模型适配器的只读投影。宿主内存保留完整代次快照；模型只读投影为渐进式上下文（可用动作名称、规模和 CLI 就绪观测），完整 CLI 注册信息保存在宿主。模型按需从 `discoverHost` 获得匹配命令的用途和环境。自动目录附带的「按所引资料核对参数」或「当前只有包级说明」场景套话不参与评分，也不把带有真实用途说明的条目排除出 BM25 索引；只有「用途资料未知」这类通用说明不进入索引正文。该分类属于 `src/catalog-bm25.ts` 的只读召回，不新增任务状态。运行器另保留 `catalogInventory` 供元数据变更核对。帮助全文、技能正文、密钥及执行批准不作为目录内容。

```mermaid
stateDiagram-v2
    [*] --> published: 启动加载 [已验证元信息] / 发布一致快照与来源完整性
    published --> refreshing: 配置变化或周期核对 / 后台合并刷新请求
    refreshing --> published: 刷新完成 [配置有效] / 原子发布新观察版本
    refreshing --> published: 刷新失败 [配置或来源读取无效且已有有效快照] / 保留旧快照并保存诊断
    published --> requestView: 模型请求 [当前工作权限有效] / 读取一致快照及已保存观测
    refreshing --> requestView: 模型请求 [当前工作权限有效] / 读取最后有效快照及刷新状态
    requestView --> skillDirectory: 获准规划或选择技能 / 读取任务固定代次的名称与描述
    skillDirectory --> published: 请求已发送 / 跨轮复用固定目录
    requestView --> published: 请求已发送 / 保留该次决策的条目视图
    published --> closed: 服务关闭 / 停止后台刷新并释放监听
    refreshing --> closed: 服务关闭 / 丢弃迟到发布并释放监听
```

BT_Y207–212、BT_Y221–224。下图描述任务上下文和已保存的本地操作。任务 XState 在初始化或旧任务首次领取时固定目录引用。若旧任务已固定包版本，首次领取时同时保存原激活回执的名称、用途和绑定；目录投影和调用共同使用这些旧绑定。注册表负责解析，已有本地执行状态负责副作用。BT_L107 的 system.cliHelp 由网关把命令名解析为登记的帮助参数，沿用同一 LOCAL_REQUEST、领取、执行和结算路径。

```mermaid
flowchart LR
  publish[宿主启动或刷新] --> archive[发布可按代次恢复的名称索引]
  archive --> task[任务登记或旧任务首次领取 / 固定代次]
  task --> model[获准决策 / 名称和描述]
  model --> select[按名称和输入选择]
  select -->|歧义或输入无效| gap[返回相关候选或字段缺口]
  select -->|固定说明或脚本| queued[LOCAL_REQUEST / 保存操作和包版本]
  queued --> claim[LOCAL_CLAIM / 核对权限额度和租约]
  claim -->|宿主脚本| approval[精确审批]
  approval -->|批准且计划一致| start[LOCAL_STARTED]
  start --> receipt[LOCAL_RESULT / 保存证据并续办]
  claim -->|说明| receipt
```

已停止、过期或被撤权的工作沿用既有拒绝路径。宿主拒绝不启动；未知效果经核对后结算，已保存回执可直接恢复。源版本未归档且不能取得时返回缺口，新任务可选择新代次。

读取路径只读宿主内存与任务已有回执，不扫描目录、启动 `--help`、测试登录、自动安装或额外发起发现模型请求。刷新在请求路径外构建完整结果，再一次发布；并发成员不会读到新旧内容混合的目录。新观察版本仅影响后续请求；未知安装、认证与网络状态保持未知，已有观测附时间与来源。首次来源未配置、明确为空或扫描达到边界均如实标识；刷新错误不能清空有效工具集。技能根不可读或已发布技能的必要元信息损坏均属于刷新失败，保留上一份同代快照；正常删除技能才发布移除后的目录。首次无有效快照或配置的技能源缺失时公开来源诊断与不完整状态，不把其余可读项伪装为完整扫描。同代注册表的来源完整性须在统一目录、本地技能目录及宿主发现接口保持一致，不能分别给出相反的 complete 结论；该约束属于只读观察，不增加任务状态。

第二张图是**既有真实 taskMachine 本地操作路径及宿主准备/重核流程**。任务模型所有者为 `src/task.machine.ts`、`src/local-operation.ts`；程序、环境、参数与工作目录的精确核验所有者为 `LocalRuntime`。目录读取不增加顶层任务状态，不自行安排模型工作或命令。`TOOL_METADATA_CHANGED` 是保存新执行意图前的宿主返回；`HOST_APPROVAL_STALE` 沿用实际执行准备核验，二者不能互换。

BT_Y130 的前置阶段是**模型适配器协议处理流程**，由 `src/model-adapter.ts` 拥有，发生于 `LOCAL_REQUEST` 之前，不是任务 XState 状态或命令执行。只有 `runCli.skillId` 严格为 `""` 且 executable、args、cwd 没有真实 `@skill` 或 `@skill/` 引用时，才能把未使用字段规范化为省略，再进入原动作校验。原始响应保留；空白或非空未知 ID、未激活技能、实际技能引用缺少有效 ID，以及宿主缺少 reason 均保持原拒绝。`validLocalAction` 和任务模型不接受原始空字段，不通过规范化授予技能或宿主权限。

```mermaid
flowchart LR
    response[模型原始调用] --> normalize{runCli且skillId严格为空且没有真实技能引用}
    normalize -->|是| omit[仅省略未使用skillId]
    normalize -->|否| preserve[保持原调用字段]
    omit --> validation[原动作格式校验]
    preserve --> validation
    validation -->|格式有效| intent[原LOCAL_REQUEST及后续技能与授权守卫]
    validation -->|无效| refusal[保留原拒绝且不启动]
```

```mermaid
stateDiagram-v2
    [*] --> selected: 模型返回 [单次决策有效] / 读取所选工具和执行环境
    selected --> reselect: 选择核对 [注册条目已变化或移除] / TOOL_METADATA_CHANGED及新目录且不执行
    reselect --> selected: 后续模型返回 [原额度权限期限仍有效] / 独立重选
    selected --> queued: LOCAL_REQUEST [登记条目未变或未登记命令且原动作守卫通过] / 保存原操作意图
    queued --> claimed: LOCAL_CLAIM [权限期限预算租约有效] / 领取具体操作
    claimed --> awaitingApproval: LOCAL_APPROVAL_REQUIRED [直接选择host且尚未批准] / 保存精确计划与摘要
    awaitingApproval --> queued: LOCAL_APPROVAL_DECISION [可信用户批准精确计划] / 保存批准身份
    awaitingApproval --> rejected: 拒绝或过期 / 保留未启动结果
    claimed --> rejected: 执行准备 [程序环境或精确计划变化] / HOST_APPROVAL_STALE且不启动
    claimed --> running: LOCAL_STARTED [sandbox许可或host批准及重核有效] / 记录实际启动
    running --> settled: LOCAL_RESULT [可信结算且效果已知] / 保存真实结果
    running --> uncertain: LOCAL_RESULT [未结算或效果不明] / 保留原租约与核对边界
```

直接宿主申请不要求先有沙盒失败；需要哪种环境由模型根据完整目录及当前任务选择。无关条目刷新不改变选中条目、精确计划、技能固定版本或批准范围。观察版本与权限/执行契约版本分离，普通描述更新不能使整个活动任务失效。

| 公共边界 | 必须保持的语义 |
| --- | --- |
| STOP、目标/轮次变化、期限或权限失效 | 继续使用任务和本地操作原守卫；新快照不使旧工作重新有效，不把未启动记为执行 |
| 最终固定材料检查 | 沿用已冻结检查材料及禁用工具 scope；目录刷新不能增加来源或模型权限 |
| 取消、迟到与 uncertain | 原领取身份和会话身份仍须匹配；未决效果先可信核对，不能改用另一工具重放 |
| 恢复与技能更新 | 从持久化任务恢复操作和精确批准语义；技能目录更新保留任务已固定包及版本 |
| 首次部署新目录协议 | 旧混合目录散列的执行契约仍受既有配置不兼容恢复门约束，不静默改写旧任务或重放；新协议后的目录热更新和重启不再改变执行契约 |
| 目录和工具接入范围 | 未配置、部分扫描或未连接 MCP 均公开真实状态，不推断宿主全部能力不存在或已经可用 |

实现前模型门槛复验真实 taskMachine 的直接宿主请求、精确批准身份、批准前不启动、停止、旧目标/轮次、期限、预算、未知效果与重启路径。目录刷新和读内存属于宿主观察生命周期，元信息本身没有任务状态转移；选中程序或环境改变的最终核验必须再由真实 `LocalRuntime` 接线验证，纯模型通过不能替代该结论。

### 命令目录与技能检索（KEJ-109）

对应 BT_L100–BT_L108。图型：上下文生命周期及读取处理流程；所有者：真实 `taskMachine` 的 `Intent.localOperations`、`src/local-operation.ts`、`src/host-capabilities.ts` 与 `src/local-skills.ts`。沿用现有 `LOCAL_REQUEST → LOCAL_CLAIM → LOCAL_RESULT`，不新增 XState 状态或业务调度。宿主预先登记命令用途、域名、帮助 argv、示例和环境要求，发现只返回元数据并核实命令存在性；帮助调用仍须由后续 `runCli` 操作领取执行。

```mermaid
stateDiagram-v2
    [*] --> queued: LOCAL_REQUEST [当前授权和查询参数有效] / 保存查询意图
    queued --> claimed: LOCAL_CLAIM [原工作有效] / 免费领取发现
    claimed --> succeeded: LOCAL_RESULT [会话匹配] / 保存完整目录回执；检查点消息只留操作号
    claimed --> failed: LOCAL_RESULT [游标或查询无效] / 保存明确错误
    queued --> cancelled: STOP或目标失效 / 取消未启动发现
    claimed --> cancelling: STOP / 取消读取
    cancelling --> cancelled: LOCAL_RESULT [原会话取消结算] / 禁止继续模型
    succeeded --> queued: LOCAL_REQUEST [下一页游标与原查询和目录版本匹配] / 保存新查询意图
```

CLI 目录按命令、用途、域名与要求进行多词检索；技能按名称、用途、来源及兼容要求检索，全部词均须命中。全部匹配元数据一次返回，不再固定20条分页；旧游标仍绑定原归一化查询和目录版本，错误、伪造或跨版本游标明确拒绝。目录与显式命令查询均取消数量上限，重复命令合并核对。不执行 `--help`、安装或读取账号凭据；未登记命令仍可显式查询，未查询能力未知。目录所写执行环境是使用要求，存在性不能证明已授权、认证或可联网。

模型层门槛复验查询在真实 taskMachine 的持久化往返、免费领取、停止、旧目标、撤权和非法参数路径；目录过滤和旧游标兼容属于无业务转移的元数据读取，随后通过真实注册表、运行时和模型接线验收。恢复与迟到结果沿用现有本地操作规则；没有新外部效果需要另建恢复状态。

### 显式服务生命周期（BT_K08、BT_K09）

类型：真实 XState 宿主生命周期；所有者：`src/web/service-lifecycle.ts`。不持久化、不生成业务操作；旧任务快照无需迁移。`WebService` 在纯模型允许的阶段接入恢复、泵调度和资源清理。

```mermaid
stateDiagram-v2
    [*] --> recovering
    recovering --> ready: RECOVERED / 允许调度
    recovering --> startupFailed: RECOVERY_FAILED / 保留启动错误
    recovering --> closing: CLOSE / 禁止新调度并清除定时器
    ready --> closing: CLOSE / 等待已领取工作结算
    startupFailed --> closing: CLOSE / 仍释放资源
    closing --> closed: CLOSED / 关闭唯一共享数据库连接
```

| 边界 | 契约 |
| --- | --- |
| 恢复中关闭 | 当前核对可返回；不开始下一条，迟到 RECOVERED 不能重开调度 |
| 启动失败 | ready 报告原错误；close 仍关闭唯一共享数据库连接并释放服务资源，不把启动失败当成清理失败 |
| 并发或再次关闭 | 返回保存的同一个 close Promise；每项资源只清理一次 |
| 任务停止、等待授权、未知副作用 | 沿用既有 STOP、suspendApprovals、取消和回执结算，不撤销已经发生的物理效果 |
| 关闭之后 | 不接受提交；不再触发定时器和 runner；重新运行需创建新服务实例 |

### 显式宿主批次生命周期（BT_L111、BT_L112）

类型：taskMachine 同一事务内的上下文生命周期，所有者 `src/host-retry.ts`；不是异步子 actor。排队请求尚未绑定批次，取批后 `hostRetryBatch.phase` 显式区分 active、uncertain、draining。退休清除字段并保存唯一审计事件；剩余预留由批次与未收费命令事实统一派生，不能回退已用额度。

```mermaid
stateDiagram-v2
    queued --> active: 安全边界 [预算足够] / 固定批次与首条意图
    queued --> retired: 超时或取消 / 标记请求终态
    active --> uncertain: 回执或恢复 [效果未知] / 保留屏障
    uncertain --> active: 可信核对 [未停止且可继续] / 原批继续
    active --> draining: 停止或取消 / 只等待物理结算
    uncertain --> draining: 停止或取消 / 保留未知效果
    draining --> retired: 结算 [工作终止且效果已知] / 释放批次与预留
    active --> retired: 工作结束 [无未决效果] / 统一退休
```

恢复旧快照时依据已有工作、停止标记和操作事实补齐阶段，不生成新许可、不收费。`LocalOperation` 仍是审批、执行许可及物理效果的唯一权威。迟到回执仅结算原操作；重复核对不重复退休；缺失操作记录不能被推断为已执行或未执行。

### 显式交付周期（BT_F63、BT_F64）

类型：taskMachine 的持久化上下文生命周期；所有者 `task/delivery-cycle.ts`。当前业务阶段为 drafting → candidate → checking → published；网络/协议补试在同一检查工作内，不返回负责人。用户明确补充新要求可开启新的业务处理，属于新输入。恢复时旧 revising 阶段依据当前工作重建；旧私有额度只保留为历史字段，不参与判断，新周期不再创建修订计数。已使用的普通/检查/重试预算保持不变。BT_F63 验证技术补试后由原检查员直接修正和发布，BT_F64 保留候选身份隔离，BT_F81 验证旧阶段迁移。

### 独立分片队列（BT_Q27–BT_Q33）

BT_Q32、BT_Q63–Q65 验证分片的排队、领取、超时和历史恢复。分片等待空位或等待执行器领取时受生成分片时的总窗口、修复窗口及当前窗口约束。首次领取在同一事务计算单次执行期限，且不得超过这些窗口；恢复已领取的同一工作沿用其期限。只有符合现有安全重试条件的新尝试可再计算单次期限。

类型：taskMachine 同事务上下文生命周期，所有者 `src/task/map-queue.ts`。总分片上限仍为八且须预留全部首轮分片、归并和负责人额度；并发上限单独固定为启动时可用非负责人成员数。先持久化意图，再由原 runner 领取和取得执行许可。

```mermaid
stateDiagram-v2
    queued --> running: 空位 [所属窗口有效且有当前权限与额度] / 持久化待领取工作
    running --> running: CLAIM [所属窗口有效且首次领取] / 保存领取后的单次执行期限
    running --> succeeded: 成功结果 [当前工作身份] / 保存原始结果引用
    running --> failed: 确定失败或超时 / 保存原始失败
    failed --> queued: 瞬时技术失败 [每片首次且共享重试和预留允许] / 新尝试
    running --> uncertain: 未知效果 / 保留占用与屏障
    uncertain --> running: 可信核对 [原执行器允许恢复] / 重新领取原工作
    queued --> cancelled: 停止、目标变化、修复或旧快照绝对期限、额度耗尽 / 保存未执行原因
    running --> cancelled: 修复或旧快照绝对期限到期 [分配的工作尚未领取] / 拒绝领取并保留缺口
    queued --> timeout: 总窗口到期 / 保留未执行缺口
    running --> timeout: 总窗口到期 [没有未决物理效果] / 保留未完成缺口
```

成功、部分完成、失败、超时和取消分别保留。确定终止的失败立即标记本轮不完整，尚可技术重试的失败仅保留尝试记录；后续归并不得抹掉未完成标记。只对确定无未知效果的瞬时技术失败自动重试一次；语义失败和部分完成不自动重跑。旧尝试按工作 ID、attempt 和 fence 拒绝。归并等待全部分片结算，收到各分片及各尝试原始结果；一位成员执行多片时，证据必须用 partitionId 关联，不能再只用成员查找。目标变更、停止与不兼容恢复不得继续派发旧轮次；物理效果未核清仍保留占用。

旧 map 快照由原 assignments、intent 和已保存 results 推导队列，已有的绝对期限继续生效。总窗口到期仍由 WINDOW_EXPIRED 人类续窗门处理；修复窗口到期仍由监督收敛。旧工作不因恢复获得新授权。原合并分组计划仍合法。工作请求的额外工具调用和重试必须让出尚未派发分片、归并与负责人额度。

### 分片读取前提与延迟补试（KEJ-118）

类型为 taskMachine 分片队列中的持久化上下文生命周期。`src/task/read-prerequisite.ts` 管理状态转换，`src/task/read-prerequisite-scheduling.ts` 结合任务授权、预算和可用槽位判断补试及分片派发，覆盖 BT_L206–BT_L212。同域路径、执行环境和后端的适用范围由 BT_Y269–BT_Y270 核对。

```mermaid
stateDiagram-v2
    [*] --> unverified
    unverified --> validating: READ_PREREQUISITE_CLAIM [当前分片、原路径与许可有效] / 保留一个验证名额
    validating --> ready: LOCAL_RESULT [实际只读验证成功] / 保存有时限的就绪回执
    validating --> unverified: 未确认前提 [调用参数、文档权限或人工拒绝] / 继续正常结算
    validating --> waiting: LOCAL_RESULT [可信设备授权待定] / 记录原操作和补试时间
    ready --> waiting: LOCAL_RESULT 或 OBSERVE_TOOL_CALL [可信新的共享故障] / 按路径保存等待
    ready --> unverified: 就绪证据过期 / 核对相同执行环境
    waiting --> waiting: RECOVER [路径与版本一致] / 保留原补试时间、期限和回执
    waiting --> probing: CLAIM [补试到期且权限、额度和槽位有效] / 领取一次同路径验证
    probing --> ready: LOCAL_RESULT 或 OBSERVE_TOOL_CALL [同路径验证成功] / 继续未完成工作
    probing --> exhausted: 补试结束 [仍未就绪] / 保留授权或网络缺口
```

等待中的安全工作释放槽位，保持原工作身份和已保存证据。调用仍通过正常领取、审批和期限检查，已结算调用不会重新执行。未知效果走原核对路径。停止、目标变化和无效授权按既有边界退休；补试不可行或持续失败按具体缺口归并。Web 限流按可信配额身份处理并遵守 Retry-After，明确的共用网关或出口故障按受影响路径处理。普通超时与单次权限错误继续按调用结算。需求见[分片读取前提](requirements/read-prerequisite-recovery.md)。

## 任务能力事实与充分分片（KEJ-110）

类型：上下文只读投影与既有输入理解／分片队列生命周期；所有者：`src/task/tool-knowledge.ts`、真实 `taskMachine` 的 `Intent.localOperations` 及 `discussion.mapReduce.queue`。验收 BT_L113–L116、BT_Q34–Q35。能力事实不增加 XState 状态，也不新增 I/O 调度；输入理解仍只提出计划。

```mermaid
stateDiagram-v2
    [*] --> 已保存操作: LOCAL_REQUEST [当前权限有效] / 固定操作与工作身份
    已保存操作 --> 已领取: LOCAL_CLAIM [领取守卫通过] / 固定会话
    已领取 --> 已核实能力: LOCAL_RESULT [成功发现且效果已知] / 保存能力元数据
    已领取 --> 沙箱不可用: LOCAL_RESULT [明确CLI_SANDBOX_UNAVAILABLE且效果已知] / 保存确定失败
    已核实能力 --> 有界事实: 模型请求 [当前任务epoch和goalVersion且有工具权限] / 投影元数据与回执标识
    沙箱不可用 --> 有界事实: 模型请求 [当前任务epoch和goalVersion且有工具权限] / 仅投影不可用事实
    有界事实 --> 已保存操作: LOCAL_REQUEST [成员独立选择且原守卫通过] / 保存独立读取或审批请求
    有界事实 --> 不可见: 停止或目标版本改变或撤权 / 不提供旧事实
```

成功 `discoverHost`、`listSkills` 只投影已保存的有界元数据；不复制任意 CLI stdout/stderr，不授予技能激活、宿主批准或网络权限。成功 CLI 继续共享调用参数；明确已结算的沙箱不可用可供选择环境，失败和效果不明不能冒充成功方法。事实带原操作、成员和结束时间；动态投影与运行器脱敏保留既有机制。最多十份事实，每份有大小上限；过大元数据只保留已知的最小能力摘要并标明未完整共享，缺失信息保持未知。首轮同时进行的发现不合并为共享操作，独立操作回执与取消隔离保持原行为。

分片总容量与并发人数继续分开。输入理解默认使用 `min(独立来源数,maxPartitions)` 份分片；只有明确语义合并理由才少于该值。八份来源、上限四时形成四份完整分组；上限八时保留八片，由四名成员分批执行。宿主仍以已有预算、截止时间、版本和成员守卫决定派发，提示不扩大调度权限。已有 BT_Q27–Q33 覆盖停止、未知效果、重试、恢复和额度边界；本变更复验真实模型路径后才修改适配器指引。

### 自适应交付修订（KEJ-110）

自动退回作者、按缺口分配 2–3 轮修订及再次复核已删除。BT_F77–F81 沿用编号验证单向替代行为：当前检查员直接补救，多项缺口声明后正常交付，恢复/旧额度/重复回执不能创建上游修订队列。原有限配置仍限制实际请求；最大网络预算也不重新启用内容审核环。

### 文档工作项来源交接（BT_F71–BT_F76、BT_F82）

类型：真实 taskMachine `DELIVER` 与检查交接流程；所有者 `src/task/reducer.ts`、`src/task/delivery.ts`、`src/task/operations.ts`。沿用 drafting/candidate/checking，不新增业务阶段。

```mermaid
flowchart TD
  A[DELIVER] --> B{结构化工作项协议有效}
  B -->|否| R[INVALID_REPORT 拒绝且不建立候选]
  B -->|是| E[保存原始工作项与实际来源材料]
  E --> F[绑定当前候选的检查意图]
  F --> G[检查员在同一工作内直接补救]
  G --> H[发布修正稿并声明剩余缺口]
```

工作项结构仍为 `sourceItems: [{text,status,sourceDocId,sourceEvidenceId}]`，原始结构随报告持久化并传给检查员。宿主渲染来源编号，不再逐条匹配文档身份、状态词和回执正文来驳回交付；模型结合实际材料自行判断与补救，无法解决的内容声明后正常交付。

保留来源原文隔离、实际回执身份、报告版本、停止与迟到结果的必要边界。实际工具 I/O 仍由保存且领取的意图发起，原有授权不会因文字来源声明改变。

### 增量交付复核（BT_F65–BT_F70）

增量基线、候选差异和作者提交后的重审已删除。下游收到完整当前报告、原始要求和冻结来源；同一工作内可调用已有获准工具补救并直接返回修正稿。BT_F65–F70、F83 验证完整材料、旧基线忽略、必要协议完整性、冻结来源身份、网络恢复和带遗漏的正常交付。不继承历史通过结论，也不重新派发上游。

### 网页失败的有界工具重选（KEJ-111）

图中展示真实 taskMachine 的工作生命周期，由 `src/task/tool-recovery.ts`、`src/task/policy.ts`、`src/task/reducer.ts` 实现。验收 BT_M52–BT_M59、BT_M66–M67、BT_W18–W20。沿用 running、waitingAssistance、coordinating 及现有工作身份。

```mermaid
stateDiagram-v2
    inflight --> inflight: RECORD_TOOL_FAILURE [已知错误、匹配已授权请求与当前身份] / 保存一次失败，按路线判断耗尽
    inflight --> inflight: CONSUME [同路线未耗尽、预算可用且未停止过期] / 计费并允许下一次模型请求
    inflight --> done: DISCUSSION_RESULT或DELIVER [合法结果] / 原工作正常结算
    inflight --> done: WORK_FAILED [次数耗尽或确定无法继续] / 保存缺口并沿原结算路径
    inflight --> cancelling: STOP / 保存取消意图，禁止新请求
    inflight --> pending: RECOVER [安全可重领] / 保留失败次数与原截止时间
```

负责人当前窗口内重选耗尽时，原工作结算为 `done`。安全执行边界已到且有普通额度时，任务阶段由 `running` 进入 `coordinating`，已保存材料和失败原因进入协调工作。普通额度用尽时从 `running` 进入 `ended`，保存已有成果和缺口。

失败记录属于原工作，包含请求身份、路线摘要、网页工具类型、稳定错误分类与原尝试身份。重复回传不增计数，重启和重领保留历史。已保存耗尽的工作只领取结算，不消耗新额度或重新调用模型。检查工作也不预留技术补试。同一网页读取路线最多反馈两次，第三次确定失败保存后触发结算。其他已授权路线使用原有工作额度。模型、网页和 CLI 的实际请求仍由既有 CONSUME 或领取入口计费，保存本次失败不依赖下一次请求额度。分片重选继续保留后继和归并额度。见[网页续读与失败结算](requirements/web-read-recovery.md)。

模型和工具I/O仍由已持久化且领取成功的工作发起。Web工具已知、效果确定的失败返回后，运行器先保存 RECORD_TOOL_FAILURE，适配器再将结构化失败反馈交回模型；只有模型选择并通过原权限与预算守卫后才调用替代工具。无合法替代时允许如实结束。停止、过期、旧版本、旧尝试、权限撤销、审批拒绝、预算拒绝及效果不明不能赋予后续恢复许可；没有宿主记录回调时保持失败关闭。CLI现有已结算失败回执路径不改变。

#### 网页配额和网关的分片等待

BT_L210 使用任务 XState 的[并行分片生命周期](#并行分片生命周期)。实际传输的 HTTP 429 或已绑定网关故障随宿主工具结算写入读取路径诊断。相同搜索配额由实际账号、网关和服务绑定，查询文字不参与。直接网页的一般故障只用于本来请求。被等待拦下的同路径调用由任务释放执行槽，到期时沿原授权和期限领取一个只读请求。有效回执证实恢复后继续未完成分片，现有结果保留。

### 已移除的分片补救协议

原 KEJ-111 的分片补救声明、来源逐片匹配、恢复验收项与证明登记已全部移除，旧图与旧命令不再适用。当前状态与兼容迁移见[子 Agent 直接交付](#子-agent-直接交付)。历史形式化覆盖清单仍记录旧实现，不作为当前语义的证明，未进行重绑或伪造重新通过。

## 持续推进与安全删除（KEJ-113/114）

### 进展检查与有效工作

以下转移发生在真实 taskMachine 的运行阶段，由 `src/task/guards.ts`、`src/task/resilience.ts` 校验。验收 BT_O01、BT_O03、BT_O12。

| 转移 | 观察结果 |
|---|---|
| running → running，TICK [工作仍可领取且无重复失败] | 执行器继续领取同一份工作。 |
| running → coordinating，TICK [期限到达、已有重复失败或已无有效工作，且不存在并发操作边界] | 派发协调意图。 |

进展检查和监督共用有效工作判断。期限到达、合法等待、未知物理效果、权限与预算仍按原所有者处理。

本节对应实现中的状态及责任边界。主任务仍是原八阶段；需求核查、完整细图和分层验证记录分别由以下文档承接，有限形式化切片的保证范围以各自对应关系文档为准：

完整执行范围、失败保留、故障检出与 CI 来源见[验证记录](implementation/kej-113-114-verification.md)。

| 层次与所有者 | 细图、契约及验收 |
| --- | --- |
| 真实 taskMachine 及任务 context：固定窗口、监督、人类门、冻结交付、清理接管及可信回执续办 | [核心监督](implementation/kej-113-task-resilience.md)，BT_Y01–Y20、BT_Y111、BT_Y113；覆盖 interpreting、running、waitingAssistance、coordinating、waitingHuman、checking、stopping、ended |
| 取得事实与发布 context：宿主绑定资源、操作、尝试和内容语义及网页宿主引用传递 | [执行凭证](implementation/kej-113-evidence.md)，BT_E100–E127 |
| 分片队列及共享方法 context：共同前提背压、可信新方法有界重评、实际冲突资源 | [调度恢复](implementation/kej-113-scheduling.md)，BT_Y41–Y60、BT_Y112 |
| 执行器处理流程：领取、启动许可、取消、技能配置和服务关闭 | [适配器恢复](implementation/kej-113-adapter.md)，BT_Y61–Y71 |
| 独立 roomDeletionMachine：删除屏障、全历史清单、逐项清理、核对与无正文墓碑；内存与文件模式的网页和任务记录同库 | [安全删除](implementation/kej-114-deletion.md)，BT_X01–X27 |
| 网页投影：明确人类门、固定版本下载、确认删除/进度/重试/缓存退休 | [网页恢复](implementation/kej-113-114-ui.md)，BT_Y81–Y101、BT_Y107 |
| 独立进程监督模型与可信路由：健康检测、终止宽限、退避重启、当前任务身份与授权传递 | [宿主守卫](implementation/kej-113-host.md)，BT_Z100–Z106、BT_Z108 |
| taskMachine权限门context：宿主批准期限与固定任务窗口独立，已领取分片的工具准入等待已提交的明确决定 | [宿主授权门](implementation/host-approval-gates.md)，BT_Y102–Y106、BT_Y242–Y245 |
| 配置恢复门context：不兼容执行配置只接受可执行的跳过/停止，内容包与独立清理保留 | [配置恢复门](implementation/configuration-recovery-gate.md)，BT_Y108–Y110 |

#### 固定处理窗口与独立清理

类型：任务拥有的上下文生命周期；所有者 `taskMachine` / `src/task/resilience.ts`。默认三小时窗口由初次授权固定，普通恢复、重试、心跳不能续期。`SUPERVISE` 由可信宿主提交，模型不能自行生成授权。到期码 `WINDOW_EXPIRED` 绑定原窗口，独立于网络 transient；任务沿用真实 `waitingHuman`。可信宿主即使在原必需门待答期间，也必须为尚未记录到期的窗口保留一次硬期限唤醒；到期保存后不再把旧硬期限或被冻结业务工作期限作为唤醒来源，只保留独立清理和技术补试所需监督。配置不兼容的宿主早返回路径同样记录首次到期，恢复不得重复唤醒。BT_Y154通过真实Engine/Memory/SQLite验证该接线，沿用现有XState SUPERVISE转移。到期时取消新增业务、保存取消意图和独立清理责任；旧必需门优先保留，明确答复后再请求续窗。仅明确 `newWindow` 更新期限，不能批准宿主命令或释放未知效果。活动任务的 `CONTINUE(newWindowMs)` 复用同一个人类门决定，保留 epoch 与原分片身份；原必需问题尚未答复时拒绝该通用续窗入口。原命令门的skip只省略该命令并转续窗待答；只有到期窗口门skip代表结束。未完成协助取消业务等待但保留问题和答复，已保存结果沿原HELP_RESULT唯一消费，不因续窗重放提供方。过期的安全输入解析回到待解析事实；分片保留成功与旧执行身份，未开工或未完成的安全分片标为 `timeout/WINDOW_EXPIRED`。讨论的已有材料转为 `ready`，续窗后通过原 `DISCUSSION_HANDOFF` 交给负责人，按原任务要求普通交付，不再申报补救；物理未决仍独立清理，不能重放。对应 [WIN-01–WIN-04](requirements/window-expiry.md)、BT_Y131–Y134。

```mermaid
stateDiagram-v2
    [*] --> automatic
    automatic --> repairing: SUPERVISE [失去可执行路径且预算与原窗口允许] / 保存有界修复意图
    repairing --> automatic: 可信结果 [原身份且未过期限] / 保存唯一后继
    automatic --> human: 阻塞事件 [必须直接回复] / 保存有版本人类门
    repairing --> human: 阻塞事件 [必须直接回复] / 保存有版本人类门
    human --> automatic: HUMAN_GATE_DECISION [当前门且reply或明确newWindow] / 记录回复及授权
    human --> frozen: HUMAN_GATE_DECISION [到期窗口门明确skip或任务stop] / 记录缺失或停止
    automatic --> human: SUPERVISE [原自动窗口耗尽且无必需任务门] / 保存WINDOW_EXPIRED及newWindow门
    repairing --> human: SUPERVISE [原自动窗口耗尽且无必需任务门] / 保存WINDOW_EXPIRED及newWindow门
    automatic --> human: WORK_FAILED [原窗口到期、非幂等工具仍在途且没有原必需任务门] / 先接管旧工作再保存到期与续窗门
    repairing --> frozen: SUPERVISE [仅修复耗尽且原自动窗口有效且无必需任务门] / 冻结缺失清单
    human --> human: SUPERVISE [原门未回复且首次固定到期或清理到期] / 保存到期码且保留原门与UI入口
    human --> human: 明确回复原问题 [原窗口已耗尽且非明确结束] / 保存答复并请求newWindow
    frozen --> frozen: 迟到结果 [原操作身份有效] / 只结算历史及cleanup
```

类型：独立清理责任的 context 生命周期；所有者 `TaskResilience.cleanup`，与活动任务指针和归档展示独立。冻结交付与建立接管责任必须同事务保存。未知效果只保留实际受影响资源，不凭截止时间冒充已退出。

BT_Y206 覆盖没有 CLI 子记录的在途非幂等工具。`WORK_FAILED` 先处理时，在工作结算前保存同一清理责任；`SUPERVISE` 先处理时，迟到失败保持原责任。可信 `RECONCILE` 结算原工作并释放冲突资源，续窗仍由用户决定。见 [WIN-06](requirements/window-expiry.md)。

```mermaid
stateDiagram-v2
    none --> pending: 冻结或停止或恢复 [仍有物理未决] / 保存operation和session及资源身份
    none --> pending: 窗口到期事件 [旧非幂等工具仍在途] / 保存原工作和冲突资源身份
    pending --> pending: SUPERVISE [未知效果] / 保存下一核对时间或明确cleanup门
    pending --> settled: LOCAL_RESULT或LOCAL_RECONCILE [可信且物理结算] / 原子结算并释放所属资源
    pending --> settled: RECONCILE [可信且匹配旧工作] / 原子结算旧工具并释放冲突资源
    settled --> settled: 重复或迟到事件 / 幂等且不改冻结交付
```

当前删除模型已经实现为真实 XState 独立生命周期，所有者 `src/room-deletion.machine.ts` 导出的 `roomDeletionMachine`。当前新请求采用[归档会话强制删除](#归档会话强制删除)：`REQUEST` 受理后进入 `deleting`，`DATA_ERASED` 转入 `preparing`，随后按 `PREPARED`、`ASSET_REMOVED`、`VERIFIED` 推进；技术失败进入 `paused`，由 `TICK` 或 `RECOVER` 自动续办。实际事件、守卫和动作以该机器源码及强制删除细图为准。旧的确认、清单核对和人类等待协议仅用于兼容旧快照，不是当前新请求流程。

删除屏障和作业在独立表持久化；所有 I/O 只能执行已保存并领取的意图。删除的全历史所有权、共享目录保护、历史 session 与 pending 文件、崩溃检查点和客户端墓碑同步规则见[KEJ-114 安全删除记录](implementation/kej-114-deletion.md)。UI 仅投影持久状态，不能自行超时关门、把后台清理当成已删干净，或绕过版本屏障。

分片的可信成功守卫为“原始自报success，且该片明确资源义务已由合法宿主来源满足”。缺凭证时可信状态为partial，原始状态和文本另存，来源引用保留acquisition/operation/work/attempt/采集时间及复用标记；同goal合法saved来源可复用，不能改称新抓取。恢复声明还须在其指定的sourceOperationIds集合内逐项覆盖资源，其他全局来源不能替声明作证；无资源义务的推理不增加工具要求。见[分片事实与恢复](implementation/kej-113-scheduling.md)的BT_Y57–Y60及[统一资源校验](implementation/kej-113-evidence.md)。

## 共享 Agent 行为规范

类型为提示构建、输出协议和既有状态交接流程。所有者为 `OpenAICompatibleAdapter`、`WorkRunner` 和 `taskMachine`。六种模型工作使用同一规范。`check` 根据固定判据和实际授权检查。此提示由默认模型适配器注入。

验收范围为 BT_S01–BT_S14 和 BT_Q58。

该变更不新增XState状态、事件、权限或调度：内容检查仍经 `DELIVER → checking → CHECK_RESULT`；需要人类的结果仍经 `WAIT_USER/COORDINATE askUser → waitingHuman`；成员问题通过原answer交回；未知外部效果仍由原operation/session与cleanup负责。普通文字、沉默和关闭提示不能替代人类决定，格式修复不能重放工具。先复验这些真实模型路径，再接入共享system段；模型是否按规范选择行动由独立行为回放验证。

需求核查、六工作类型/协议映射、细图和验证范围见[共享行为规范](implementation/shared-agent-behavior.md)。本入口不把提示词文本存在、脚本化模型选择或旧状态机通过扩大成真实模型服从率。

BT_S13 覆盖固定材料检查。提示词要求可选引用使用宿主目录内的来源。候选产物的可见性只用于核查内容。宿主保存下游判定和可选引用，带 `requiredSourceIds` 的条件沿用必需来源守卫。缺证判项仍以 `unverified` 及其原因交付。

BT_S01、BT_S02 和 BT_Q58 覆盖提示构建及格式修复。默认适配器在通用规范和当前工作职责之后附加对应成员的原始自定义提示词，组内归并复用同一组合。确定失败和待核对状态按原任务与操作事实继续走已有恢复路径。自治指令用于模型选择，领取、重试和交接仍由当前状态机事件控制。

## 自动 CLI 目录观察

类型：静态元数据观察流程，源码所有者 ToolInventoryStore；验收 BT_Y135–BT_Y139。没有新增 XState 状态或外部执行调度；复用真实 taskMachine 的 LOCAL_REQUEST、LOCAL_CLAIM、LOCAL_RESULT、停止和授权守卫，先行复验 host-model-gate。

```mermaid
flowchart LR
  A[启动或后台变化] --> B[读取有效 PATH 与本机静态说明]
  B -->|扫描成功| C[原子发布完整目录快照]
  B -->|读取失败| D[保留最后有效快照与诊断]
  C --> E[模型读取已发布目录并选择工具]
  E --> F[既有持久化操作意图]
  F -->|宿主执行| G[具体调用批准]
  G -->|明确批准且仍有效| H[既有执行器启动]
  G -->|拒绝到期停止| I[既有失败与停止路径]
```

目录条目可见不等于已登录、可联网或已授权；说明未知保留未知。资料读取不调用 --help 或其他工具。已读取快照保持不可变，后续请求才看到新代；元数据变化不改变任务执行契约。完整结果不再按 20 条分页，兼容旧游标仍验证原查询与版本，普通命令输出限制继续有效。


## 标准输入与精确审批

类型：操作上下文与 I/O 流程；所有者：`taskMachine` 的现有本地操作生命周期，`LocalRuntime` 领取后准备输入，`runProcess` 消费原始字节。范围：Y145–Y148。输入不是独立 actor，不改变现有任务状态。

```mermaid
stateDiagram-v2
    queued --> claimed: LOCAL_CLAIM [父工作/版本/权限/租约有效]
    claimed --> awaitingApproval: LOCAL_APPROVAL_REQUIRED [宿主] / 保存命令与输入路径/大小/哈希
    awaitingApproval --> queued: LOCAL_APPROVAL_DECISION [可信批准] / 保存精确批准
    claimed --> running: LOCAL_STARTED [沙盒或精确批准匹配] / 执行已准备输入快照
    running --> succeeded: LOCAL_RESULT [已收口且成功] / 保存回执
    running --> failed: LOCAL_RESULT [已收口且失败] / 保存回执
    running --> uncertain: LOCAL_RESULT [效果不明] / 保留核对责任
    claimed --> failed: LOCAL_RESULT [路径越界或输入哈希改变] / 零次启动
```

真实文件读取、输入快照和进程调用都在持久化领取后执行；输入原始字节不进入模型上下文。停止、超时、旧目标、权限撤回和恢复沿用已有守卫；取消收口输入资源并终止进程，迟到回执不能重开工作。模型门槛先复验真实 `taskMachine` 的 stdin action、审批、停止及旧版本路径，再接入文件与进程 I/O。

## 共享工具经验观察流

类型：只读观察投影；所有者 `sharedToolExperiences`、`WorkRunner`。验收 BT_Y140–Y144、BT_Y271，需求见[工具经验](requirements/tool-experience.md)。不新增 XState 状态或执行授权，复用真实 LOCAL_REQUEST → LOCAL_CLAIM → LOCAL_STARTED → LOCAL_RESULT 及失败、效果不明、停止和旧版本拒绝路径，先通过纯模型门槛再接入请求。

```mermaid
flowchart LR
  recipes[有版本的已验证配方] --> projection[条件 + 行动 + 预期结果 + 证据级别]
  current[同任务合法已结算回执] --> projection
  history[同会话持久化历史能力回执] --> match{配置和当前能力仍匹配}
  match -->|匹配| projection
  match -->|变化或失败或未结算| omitted[不复用]
  projection --> model[模型决策观察]
  model --> intent[原持久化执行意图]
  intent --> approval[原领取校验与宿主审批]
  approval --> receipt[独立执行与本次验证]
```

历史能力不是历史正文；经验不能把一次成功、原资源验证、旧授权或模型自报变成当前资源已获取的证明。工作区配方不要求先失败再选择宿主；OCR 模板只有在所选工具明确支持 stdin 且工作区文件存在时适用。停止、权限关闭、迟到结果和重启恢复仍归原模型所有。删除会话删除持久历史来源，没有绕过删除语义的全局学习文件。

BT_Y271 描述主笔到核检员的文件交接。图中主笔和核检员使用各自获准的工具。`LocalRuntime` 准备核检副本，`taskMachine` 保留候选版本和工具回执。

```mermaid
flowchart LR
  W[主笔在主工作区准备材料] -->|仅供当前工作使用| T[当前工作的 .tmp/]
  W -->|核检还需读取| D[提交前写入普通目录中的原文和清洗稿]
  D -->|DELIVER 交接具体相对路径| C[领取同一候选的核检工作]
  C -->|按工作区快照准备副本| S[核检员在副本中按路径读取原文和清洗稿]
```

例如，主笔可分别交接 `handoff/docs/source.md` 和 `handoff/clean/source.md`。副本保留这些文件在工作区内的相对路径，并创建核检工作自己的临时目录。文件读取是否成功仍以该次核检的实际回执为准。

观察合并不改变状态：全目录在当前 `tool_inventory` 出现一次，其余观察引用目录版本并明确是否匹配；相同历史快照合并且保留全部来源标识，不裁切不同事实。BT_L116 的旧固定共享容量由此替换，沿用并复验原成功、失败、停止及版本路径。

历史观察从 `TeamEngine` 一次批量读取的同会话快照派生；快照解码与恢复仍归可信引擎所有，不在执行器复制私有存储协议。历史任务增长只增加单批恢复的任务数，不增加每次模型请求的整会话读取次数。此调整复用 EXP-03 / BT_Y142 的观察路径及原停止、权限和版本门槛，不增加任务状态或调度。

### 窗口与标准输入的网页决定投影

类型：UI 投影；所有者 `WebService.snapshot`、`HumanBlockers`、`HostApprovals`。BT_Y149–Y150；不新增真实 XState 状态，复用原 taskMachine 的 `waitingHuman` 与 `LOCAL_APPROVAL_REQUIRED` 生命周期。浏览器没有业务调度权。

```mermaid
stateDiagram-v2
    [*] --> waitingWindow: 快照 [已保存WINDOW_EXPIRED门] / 自动显示续窗操作
    waitingWindow --> waitingWindow: 关闭或重新载入 [未明确决定] / 保留原门及截止时间
    waitingWindow --> observing: newWindow [当前门及明确正时长授权] / HTTP提交原门决定
    [*] --> waitingHost: 快照 [awaitingApproval且计划含stdin] / 显示命令目录输入路径字节数及hash
    waitingHost --> waitingHost: 关闭或等待 [尚未明确批准] / 不启动命令
    waitingHost --> observing: 批准或拒绝 [当前精确计划身份] / HTTP提交原宿主批准决定
```

`observing` 只表示读取后续快照，不代表任务新业务状态。服务仍校验门版本、期限、预算、停止、目标与批准身份，文件输入变化仍由执行器拒绝过时计划；续窗不批准宿主命令。模型 gate 先验证上述真实路径后再接投影；浏览器验收覆盖真实 HTTP 和持久提交。

自动 CLI 观察按 host/sandbox 有效 PATH 分别保存已发现路径和该路径的静态说明。模型 readiness 直接引用同代目录版本、观察时间和路径陈述安装存在性；同名不同二进制保持各自说明，认证及网络不由 PATH 存在性推断，宿主批准要求保持。

自动目录的 man 说明只关联实际二进制所属安装位置（真实路径下的 share/man）或由包元数据证明同属一个包的资料。全局同名 man 不是任意 PATH wrapper 的能力证据；找不到所属说明时发布 unknown，同名的另一安装位置仍可独立使用自己的说明。


### 标准输入证据的冻结与复核

类型：现有交付与本地操作上下文生命周期；所有者：taskMachine (`task/evidence.ts`)，实际调用与输入测量由 LocalRuntime 执行；范围：Y151–Y153。无需新增顶层状态，先复验真实模型。

```mermaid
flowchart LR
    claim[已保存并领取的runCli] --> measure[运行器准备实际argv与输入快照]
    measure --> repeat{当前输入和环境与两次失败相同?}
    repeat -->|是| reject[零次启动的重复失败回执]
    repeat -->|否或未知| execute[原权限与审批守卫通过后执行]
    execute --> receipt[LOCAL_RESULT / 保存已脱敏实际调用和输入指纹]
    receipt --> candidate[DELIVER / 冻结内部调用身份与回执快照]
    candidate --> check[固定检查只投影可信脱敏回执]
    check --> verify{CHECK_RESULT / 调用身份及输出仍匹配?}
    verify -->|否或身份丢失| changed[CHECK_EVIDENCE_CHANGED]
    verify -->|是| existing[继续现有验收判断]
```

DELIVER 的正文可以描述执行结果，但不能成为输入指纹来源。旧执行回执没有调用字段时显示未知，不从 owner 文本或 raw action 补造实际路径、字节或哈希；旧冻结引用缺少调用身份时拒绝原检查，重新提交候选才建立新冻结边界。原始 action 只用于内部身份比较，不发送给检查模型；实际回执经运行器脱敏后才可投影。停止、旧目标、迟到结果与恢复沿用现有守卫。

自动目录的安装存在性投影比较静态目录 observedAt 与已结算工具回执 finishedAt；采用较新的事实，同一时刻以实际执行回执为准。旧 NOT_FOUND 不覆盖后续安装扫描，较新的执行 NOT_FOUND 也不能被旧库存的 found 掩盖；认证和网络状态不从安装存在性推断。

目录示例目前只声明 argv，没有声明 stdin。实际调用额外带 stdin 时，安装存在性仍可按实际执行回执观察，但其认证或拒绝结果不标记无 stdin 的目录示例；原始结果完整保留。只有完整匹配已登记输入的调用才能形成该示例的认证/拒绝投影。

### 最大预算与共享元数据（MAX-01–05）

类型：配置和模型输入投影流程；所有者`model-env.ts`、`model-inventory-format.ts`、`model-adapter.ts`。复用真实taskMachine的CLAIM → CONSUME → 结果/WORK_FAILED路径，状态、授权和结算守卫不变；高额度不授予宿主权限。

```mermaid
flowchart LR
  Config[环境配置与最大默认预算] --> ModelId[按模型ID末段忽略大小写选择默认额度 原ID保留]
  ModelId --> Claim[原领取与消费守卫]
  Claim --> Snapshot[完整工具快照]
  Snapshot --> Shared[共享重复用途与观测 全部条目保留]
  Shared --> Provider[提供方真实tokenizer与输出上限]
  Provider -->|成功| Result[原结果校验与提交]
  Provider -->|上下文溢出| Failed[MODEL_CONTEXT_LIMIT 非网络重试]
```

停止、过期、旧版本及迟到结果继续由原状态机拒绝。显式固定来源/检查内容不得删减；环境生成配置不再按字节估计token，手工既有配置保留原可选保守预检。Y155–159的实际适配器与真实模型门槛承接本轮边界。

DMI-01–03 仍让 DeepSeek V4.1 Flash 的提供商前缀与大小写把原始模型 ID 发给供应商，显式额度优先，思考开关沿用 EXTRA_BODY。OUT-01 起，未指定 `MAX_TOKENS` 的模型一律使用 384000，不再只有 DeepSeek 获得该额度；`EXTRA_BODY` 中的 `max_tokens` 或 `max_completion_tokens` 仍抑制这份自动额度。无需新增 XState 转移；修改配置加载器前复验 maximumBudgetModelGate 的真实 CLAIM/CONSUME、宿主授权与 STOP 路径。BT_Y155 直接执行三种 ID 的适配器请求，BT_Y176 验收通用缺省额度。

#### 继续时增加普通额度

类型为真实 XState 的上下文更新，由 `taskMachine / task/reducer.ts` 管理。BT_Y266、BT_Y267 分别核对普通继续和活动任务明确续窗。

```mermaid
flowchart LR
  Continue["CONTINUE [通过既有守卫]"] --> Quota["更新普通额度至可精确表示的最大值以内"]
  Quota -->|普通继续| Resume["继续任务"]
  Quota -->|明确授权新窗口| Window["保存新窗口授权并继续任务"]
```

增额沿用原普通额度和已用额度。输入、续窗授权及执行领取继续由原守卫判定。

### 非流式传输时限

类型：适配器传输处理流程；所有者 `OpenAICompatibleAdapter`。任务生命周期仍由真实 `taskMachine` 管理。不新增状态、守卫或调度；响应头等待发生在已领取并消费的模型意图之内。

```mermaid
flowchart LR
  Claim[已领取的模型意图] --> Limit[读取响应头和响应体时限]
  Limit -->|非法时限 / 不发出请求| Reject[WORK_FAILED]
  Limit --> Client[选择运行时的 Undici Agent 并传入原有时限]
  Client --> Wait[stream false 等待完整响应头]
  Wait -->|时限内完整正文且协议通过| Result[既有结果事件]
  Wait -->|协议不通过| Repair[既有格式修复或失败]
  Wait -->|超过客户端时限| Net[WORK_FAILED 可重试网络失败]
  Net -->|usage.retries 未达上限 / 工作回到 pending| Retry[计入一次重试后重新领取]
  Net -->|usage.retries 已达上限 / 不重新领取| Exhausted[释放工作并注明重试额度已用尽]
  Wait -->|工作期限到达| Deadline[WORK_FAILED WORK_TIMEOUT]
  Wait -->|用户停止| Stop[既有停止结算]
```

未设置 `MODEL_HEADERS_TIMEOUT_MS` 和 `MODEL_BODY_TIMEOUT_MS` 时，两者均为 2147483647 毫秒，大于 Node fetch 默认的 300000 毫秒，并覆盖 384000 token 的慢速生成。时限不属于模型签名。客户端超时仍是既有可重试 `WORK_FAILED`：共享 `usage.retries` 未用尽时工作回到 pending，用尽时释放工作并在原因中注明重试额度已用尽。用户停止和工作期限仍通过原请求信号中止连接；部分正文不能成为结果。BT_Y176–Y179 直接执行配置、真实传输、期限和停止。

MAX-06的最大命令时限先经真实模型的LOCAL_REQUEST/LOCAL_CLAIM/LOCAL_STARTED/STOP路径核对；纯动作校验通过后才修改实际执行器默认时限，原审批守卫不变。

MAX-07 中的 checking → revising → checking 和修订预算已随审核环移除。Y161 改验同一下游直接修正及三次网络补试；最大网络预算保持原配置，协议错误仍一次补试后明确结算。每次调用须经原领取/消费守卫，网络失败无权越过停止或未知效果。

## 长期执行经验

类型为任务上下文与会话存储处理流程。任务所有者是 `taskMachine`，可信回执由 Runner 和本地运行时提供，会话事务由 `TeamEngine` 承接。验收 BT_Y181–Y201。 [需求](requirements/long-term-experience-patterns.md)

```mermaid
flowchart LR
  Published["已发布"] -->|"同一提交登记发布版本"| Pending["会话待处理发布"]
  Pending -->|"核对原操作和回执 / 分别提交观察、路线、分片和缺口"| Indexed["会话经验"]
  Pending -->|"事务失败 / 等待恢复"| Pending
  Ended["停止或未发布的终态"] -->|"记录当前已采用路线的反馈"| Indexed
  Indexed -->|"新任务 / 同会话候选及当前可信条件"| Queue["真实分片队列"]
  Queue -->|"匹配来源身份、固定正文版本与提取要求"| Reused["原结果及原证据进入交接"]
  Queue -->|"已确认适用且成员可执行 / 发出单分片意图"| Pilot["本轮试用"]
  Queue -->|"只有候选或条件未知 / 继续派发"| Ordinary["普通读取"]
  Indexed -->|"匹配可信失败观察 / 提供避开提示"| Ordinary
  Pilot -->|"RECORD_ACQUISITION [可信本轮正文] / 开放同范围建议"| Queue
  Pilot -->|"RECORD_ACQUISITION [可信反证] / 撤回对应范围"| Ordinary
  Pilot -->|"完成、超时或缺少回执 / 暂缓推广"| Ordinary
  Ordinary -->|"再次发布 [可信复验晚于反证] / 恢复可证范围"| Pending
```

单分片试用复用现有工作意图和队列。只有同一条确定适用的路线等待首个回执。条件未知或作用域不同的分片按普通调度推进。外部读取通过原工作意图、领取、额度、宿主审批和结果核对流程执行。文档级反证只限制该文档并阻止本批从该次试用推广，共享条件需要独立反证才会停用。反馈绑定当前路线版本、回执和尝试。停止仍保留已结算反证，旧轮次和迟到结果沿用现有隔离。固定版本分片保留原结果、回执和发布身份。发布与后台写入各自提交，重启可重放，房间删除随会话清除。

### 执行证据分页与收尾

网页请求 ID 唯一映射到授权范围内的当前证据时，在保存查读指纹前转换为规范回执。见[查读身份处理图](requirements/evidence-operation-alias.md#查读意图处理图)（BT_L174–L175）。

对 11:00:11 以 `partial` 结束的事件，用户记录了 108 次模型请求、32 次宿主命令和 14 个工作意图。原始非法参数未留存。主分支 `d89183a` 的最小复现分别得到协助者读取自身来源时的 `EVIDENCE_UNAVAILABLE`、末页回传 `null` 时的 `cursor` 字段错误，以及重复首页的两次普通额度扣减。宿主批准、沙箱 DNS 和内网网页的 `resource_mismatch` 沿用各自的执行边界。

| 需求 | 触发条件和可观察结果 | 验收 |
| --- | --- | --- |
| EP-1 | 当当前工作为协助者时，应能读取本工作已结算的命令及网页来源和已分配来源，其他工作、任务及旧目标的未授权内容不可见。 | BT_L41、BT_L125 |
| EP-2 | 当模型读取保存的正文时，首次省略游标，续页使用该来源和流的游标。无效游标字段进入既有格式修正。合法的空游标、未知的合规游标或重复页使用宿主已保存的进度，且不额外扣除读取额度。 | BT_L42、BT_L126 |
| EP-3 | 当系统因分页无法推进进入收尾时，应给一次正常计费的收尾机会。如果收尾答复无效，则按已保存材料和缺口结算。 | BT_L126、BT_L127 |
| EP-4 | 如果证据动作明确无法修正，或工具修复额度已用尽，应以原工作已有材料收尾，保留普通模型额度和截止时间检查。 | BT_L128 |
| EP-5 | 当可信目录指定宿主执行、仅发现宿主安装或识别出使用宿主账户的语雀 CLI 时，首次请求即应进入宿主授权流程，沙箱启动次数为零。明确的沙箱专用条目和一般双环境工具继续使用选定环境。 | BT_L129 |
| EP-6 | 当完整命令输出超过一个证据页时，模型续办应能看到原文，宿主内部审计元数据保存在原回执。受控分页样例逐次检验 80% 的可复用输入目标。 | BT_M79 |

这是已领取工作内部的上下文生命周期。真实 XState 的所有者为本地操作的请求、领取和结算守卫。执行器读取当前来源，模型适配器依据已结算回执决定是否请模型收尾。重启使用同一工作的持久回执，旧快照无需迁移。其余协议错误按最新字段和剩余额度继续修复。

```mermaid
flowchart LR
    Claim[领取分页意图] -->|未授权来源| Denied[拒绝且保留正文隔离]
    Claim -->|首次读取当前页| Page[扣一次读取额度并保存页]
    Claim -->|已读或游标错误| Progress[返回已存页或翻页位置]
    Page -->|还有下一页| Claim
    Progress -->|取得新页| Page
    Progress -->|连续两次未前进| Final[用已有材料收尾一次]
    Final -->|接受角色结果| Done[交接结果]
    Final -->|仍请求工具| Blocked[报告具体限制]
```

宿主 CLI 的执行流程为「解析目录或当前 PATH 中的命令环境 → 保存含执行环境及原参数的操作意图 → 准备具体宿主批准 → 有效批准后启动」。拒绝、到期、停止与目录变更执行原守卫。已持久化的旧沙箱意图不能被改写为一个已授权的宿主意图。

BT_L219：最终核检在首个模型请求前提交固定工程命令时，宿主路由与原命令和参数一同保存，检查计划绑定该操作 ID。操作经过既有审批及领取后使用核检的独立副本。恢复沿用同一操作，拒绝与失败保留真实原因；成功只在输入未变、隔离回执及最终版本复核齐全时计为已验证。缺少绑定的旧宿主操作可用于避免重复执行，其成功不能证明固定命令的核验结果。
#### 已保存正文的请求投影

这是 `WorkRunner` 和模型适配器的请求组装流程，覆盖 BT_L203–BT_L205、BT_L214、BT_L216–BT_L218。普通续办、检查点恢复、分片强制答复和取证收尾复用当前授权的命令及工作区正文。真实 XState 仍管理原有取证与收尾进度。

```mermaid
flowchart LR
  W[已领取工作] -->|普通续办、恢复或最终答复 / 读取已保存回执| A[核对当前来源授权]
  A -->|已获准 / 同一来源与输出流的相同范围只保留一份| P[按来源和码点范围选择旧页]
  P -->|在上下文容量内 / 附上正文| M[发出模型请求]
  P -->|正文超出容量且提示可放入| G[优先保留完整的单页文件并标记缺口]
  G --> M
  P -->|缺口提示也放不下 / SAVED_EVIDENCE_CONTEXT_LIMIT| X[在发送模型请求前报告上下文限制]
```

请求投影沿用原快照、收尾领取和模型预算。带回旧页不改变已读范围，`position: next` 继续选择首个未读位置。没有获准的正文不能进入请求。停止、期限和收尾重复领取仍使用原状态守卫。

工作区文件的缺口带原路径及覆盖码点范围。命令输出和其他已保存证据流使用来源编号和流内范围。命令输出按 stdout 与 stderr 各自的截断状态标记 `atOutputEnd`，原始来源边界仍由 `atSourceEnd` 表示。页的读取进度、费用和最终答复的可用动作继续由原 XState 路径负责。

BT_L216 复演 `REGENERATE_MODEL_OUTPUT → BEGIN_READ_FINALIZATION → CONSUME`。纠错失败后沿用唯一综合请求的授权，仍从原回执附上已读两份正文。最终作答仅接受答复输出。

#### 只读取证进度与一次收尾

BT_L134–BT_L140、BT_L178、BT_L180、BT_L184–BT_L185。此图为真实任务 XState 管理的已领取工作上下文，任务沿用既有顶层阶段。宿主按已保存页的来源、快照版本和码点区间核对进展。普通命令正文以输出流和保存正文的哈希标识快照，任何快照中尚未覆盖的区间都可推进。明确分配的可信来源、显式证据读取或核验的文档采集可进入读取模式。读取模式按已持久化操作 ID 的首次领取累计本地操作。同一 ID 的批准和恢复领取沿用原计数。达到 8 项操作或 90 秒无进展后禁止新取证操作，已领取操作和已授权模型请求按原期限结算。网页及技能搜索沿用通用工具循环判断。旧协助工作在本地命令两次返回已保存的相同非空输出后，直接进入收尾。

BT_L190 复用 `ADMIT_TOOL_CALL → CONSUME → OBSERVE_TOOL_CALL`。网页续页结算时，状态机按获准快照的 URL、内容哈希及网页偏移范围核对新增区间。重叠或相邻的区间合并后随工作保存，重复页沿用已有进展时间。网页偏移使用工具既有的 UTF-16 位置，普通证据分页沿用 Unicode 码点位置。

```mermaid
flowchart LR
  W[已领取工作] -->|可信分配或读取 / 记录起始进度| R[读取模式]
  W -->|两次成功命令重复已有正文| P
  R -->|首次领取本地操作 / 累计一次| T[已领取操作]
  T -->|审批或恢复后领取同一操作| T
  T -->|结算新增覆盖 / 重置计数并前移进度| R
  T -->|结算无新增覆盖且未达界限| R
  T -->|结算后授权范围读完或无进展达到界限| P[待收尾 / 禁止后续取证]
  R -->|无在途操作且达到无进展界限| P
  R -->|同一来源和流的两次未推进分页回执| A[核对其他未读来源]
  A -->|硬边界内还有获准来源 / 本次重复或交替不收尾| R
  A -->|无可用替代| P
  P -->|已授权模型请求返回合法结果| D
  P -->|权限与期限有效且额度可用 / 持久领取| C[按正常模型传输时限发起唯一综合]
  P -->|额度或时间不足| F[依据已保存证据和缺口结算]
  C -->|有效结果且当前工作可提交| D[使用原角色协议交接]
  C -->|模型失败、回包无效或领取后重启| F
  W -->|自动重复分派同一已收尾证据集合| F
  R -->|停止| S[保留原证据并结束]
  P -->|停止| S
  C -->|停止 / 拒绝迟到回包| S
```

已获准的网页取证使用既有工具调用状态。无进展时间到达时，收尾等待在途取证结算。可信新回执按原规则记录覆盖（BT_L183）。

重启保留进度与收尾领取标记。恢复时尚未领取的收尾仍可核对原权限、期限和额度，已领取的收尾不会重发。综合响应头和响应体沿用正常模型请求的传输时限，并遵守实际任务、工作期限和停止信号。旧快照仍按保存的收尾原因和领取标记恢复（BT_L181、BT_L182）。收尾限定综合输出，任何工具请求、委派或格式修正都不会启动新效果。正常工作继续使用原预算。

工作区读取属于已授权的本地读取子操作。`readWorkspaceText` 在已有读租约中从常规文件形成有界快照，使用该文件与版本的 Unicode 码点范围。证据分页继续读取保存内容。已保存末尾和原始来源完整性分别投影，截断末页仍为截断。确认派生文件末尾只给出该文件的边界。实际执行顺序为先以真实模型验证进展、领取、重启及停止，再用 Runner 与 SQLite 验收授权读取、预算、重复启动次数和回包。[需求与验收](requirements/evidence-read-convergence.md)

#### 通用工具循环与单次收尾

BT_L141–BT_L147、BT_L202。此图为任务 XState 管理的已领取工作上下文。`WorkRunner` 与模型适配器提供实际路线、调用身份及已结算的观察。宿主在调用前按当前工作及目标登记身份，恢复同一调用时保留原标识。网页抓取以规范化地址、偏移和格式登记。确认的新证据范围或实际效果可推进工作。同一只读动作连续两次结算无进展时收尾，同一未分类或写入动作连续三次结算无进展时收尾。包含 2–4 个动作且至少有两个不同动作的无进展周期连续结算两遍时收尾，例如 A、B、A、B 在第四次结算时结束。其他模式在八次无进展后结束。恢复时没有可用结果的旧调用中断精确重复和交替序列，并计入一次通用无进展。

```mermaid
flowchart LR
  W[当前已领取工作] --> A[核对权限、期限和额度 / 保存逻辑调用]
  A --> O[核实工具结算和覆盖、状态或效果]
  O -->|可信新范围或效果| W
  O -->|无进展且未达到边界| W
  O -->|已知网页失败或 CLI 拒绝| R[沿用原反馈 / 累计通用无进展]
  R -->|原规则允许选择替代工具| W
  O -->|达到重复、交替或通用边界| P[持久化待收尾 / 拒绝新工具]
  O -->|物理效果未知| U[沿原规则等待核对]
  P -->|仍有权限、期限和额度 / 持久领取| C[唯一一次综合请求]
  P -->|无可用机会| F[以保存证据和缺口结算]
  C -->|合法且仍属当前工作| D[提交原角色结果]
  C -->|无效或领取后重启| F
  P -->|停止| S[结束并保留证据]
  C -->|停止 / 拒绝迟到结果| S
```

已知网页失败和已被原规则拒绝的 CLI 请求进入各自的有界反馈路径。这些观察参与交替和通用无进展判断，CLI 拒绝不增加实际执行次数。近似输出比较在宿主本地运行，要求有界文本特征的余弦相似度至少为 0.90，同时保留关键事实与上下文约束，包括会改变否定范围的句读。已确认的证据范围与实际效果优先用于判断进展。收尾沿用证据读取的单次领取和确定性回退，禁止再入工具、委派或格式修正。服务恢复保留历史及已领取的收尾。用户明确续办可产生新工作，旧调用仍受原工作和目标约束。[需求与验收](requirements/tool-loop-detection.md)

#### 工具调用后的决策

适用 BT_L168–BT_L173、BT_Y65 和 BT_Y66。`OpenAICompatibleAdapter` 负责工具回执处理，`WorkRunner` 负责领取、执行和结算。工作故障、收尾和交付由任务 XState 转移。

```mermaid
flowchart LR
  A[模型提出工具调用及目的] --> B[宿主授权、执行和结算]
  B --> C[下一轮收到目的和回执]
  B -->|技能搜索暂时故障或授权拒绝| R[WORK_FAILED / 保留故障身份]
  R -->|暂时故障且仍有额度与期限| T[任务模型安排一次恢复尝试]
  R -->|授权拒绝或无法恢复| U[任务模型保留失败并等待处理或如实结算]
  C -->|诊断可修正| A
  C -->|原路径受阻且有授权替代| A
  C -->|已达目标或没有可行路径| D[提交本轮结果]
  B -->|重复结果或探索达到现有上界| E[一次综合]
  E --> D
  D -->|负责人显式未完成且有首次协调机会| F[保留成果 / 协调]
  F -->|有可行新方法| G[用现有重规划或协助执行]
  D -->|无协调机会或额度| H[结算部分成果或失败]
```

`OBSERVE_TOOL_CALL` 根据已结算结果识别重复。一轮搜索得到新的结果时可以继续核实，同一搜索或交替路线重复返回旧结果时仍能提前触发收尾。只搜索且没有范围、实际效果或其他可用证据推进时累计探索次数。可信进展沿原规则清零。

技能搜索的响应体无效时，下一轮收到明确的错误回执及调用目的。暂时的 HTTP 故障、传输中断和 401／403 由执行器回传 `WORK_FAILED`，复用任务模型的计费恢复、拒绝、停止和期限规则。每次重试仍先保存并领取工作，迟到响应按原身份校验。

`DELIVER` 携带负责人明确的未完成状态时，沿用候选与已有成果。通用循环收尾返回阻塞时也走相同结算。当前目标和执行轮次中首次有额度的未完成回复将触发 `deferredReady` 进入协调。后续未完成或无额度时用现有冻结流程结算。对外工具权限、领取和计费沿用现有边界。[需求与验收](requirements/tool-decisions.md)

#### 分页与宿主路由的源码对应审查

以主线 `d89183a` 与功能提交 `f4a97d9` 逐文件比对。九个形式化入口用原清单运行时都报告了源码漂移。逐一核验各清单的旧 SHA 后，审查了以下九个覆盖文件。

| 涉及文件 | 核查的事务与边界 | 新行为的执行证据 |
| --- | --- | --- |
| `cli-catalog.ts`、`local-runtime.ts`、`runner.ts` | 在保存新意图前读可信目录或核对 PATH。已保存的沙箱意图无法通过恢复取得宿主权限。实际启动仍消费绑定参数、目录和环境的批准。 | BT_L129 经 HTTP 与 SQLite 批准或拒绝，核对进程次数和完整参数。性质检查比较 45 种目录组合，另测仅存在于宿主 PATH 的未登记命令。 |
| `task/evidence.ts`、`evidence-reader.ts`、`local-operation.ts` | 先验证工作与来源，再决定本次领取是否需要普通额度。原来源的已结算读取决定下一页和页身份，守卫和写入使用同一判定。 | BT_L41、BT_L42、BT_L125、BT_L126 与 XState 持久化往返检查本工作、已分配、其他来源、分页还原、停止和到期。 |
| `model-adapter.ts`、`model-tool-inventory.ts`、`receipt-projection.ts` | 畸形游标转为进度查询。模型继续请求仍须取得额度。收尾重用当前工作的已保存文本，错误提交转为角色协议支持的结果。 | BT_L126–BT_L128 和 SQLite 适配器属性检查模型实际收到的原文、调用计数、额度上限和修复失败后的交接。 |

既有有限模型覆盖工作交接、批准、领取、计费、恢复与交付事务。Unicode 页内容、模型消息及命令路由由上述属性和真实入口测试检验。各清单的有限域、性质、负对照和同步提交字段沿用原记录。

补充提交 `ffee5e7` 只改变模型传输时的回执投影，九份清单按上一次受审版本逐一核对了 `src/receipt-projection.ts`。BT_M79 另外核对一次获取、三次不同页读取和两次末页追问。大输出的模型副本包含原 stdout、stderr、执行环境和操作 ID。日志、会话标识、实际调用参数和捕获哈希保存在原回执中，后续页仍带来源与采集时间。使用 GPT‑4o 聊天分词器，按 1,024 token 起点、128 token 档位计算此前请求的相同前缀。该样例的八次续办可复用比例为 80.57% 至 94.86%，首次冷请求为 0%。生产命中率使用供应商返回的逐次缓存读取量计算。

### 宿主唤醒与重复采集

本图是处理流程。调度投影由 TeamEngine 的已提交任务快照派生，许可和结算沿用任务 XState 与本地子操作状态。适用于 BT_K10、BT_K11、BT_L130、BT_L131。

```mermaid
flowchart TD
  commit[任务事务] --> index[就绪工作与有效期限]
  index -->|就绪或到期| turn[按房间轮流处理一个任务]
  turn -->|可交接| handoff[原子消费一份结果]
  turn -->|可领取| claim[执行器正常领取]
  turn -->|等待其他成员或物理结算| wait[保留独立期限并等待事件]
  wait --> commit
  claim -->|已有授权可见的相同只读来源| page[查读原始回执]
  claim -->|新来源或范围| local[原审批与执行路径]
  page --> commit
  local --> commit
  local -->|连续采集无可信进展| finish[保留成果并收尾]
```

重启从持久化任务重建投影。停止、删除、版本或权限变化在领取处复核。没有可调度责任的终态退出索引，仍有清理或取消责任的终态继续接受相应事件。

### 从原文回执保存产物

BT_L151–BT_L153 复用任务 XState 的本地子操作。负责人的保存请求只携带原回执标识、哈希和名称。领取与结算仍受目标、工作和权限约束。结算读取持久化的完整原文，并在同一事务保存产物、来源绑定和操作结果。宿主不在此路径启动进程或写工作区。交付需要原发布流程。

```mermaid
flowchart LR
  R[当前负责人提交保存请求] --> Q[LOCAL_REQUEST / 保存原回执引用]
  Q --> C[LOCAL_CLAIM / 核对工作和权限]
  C --> S[LOCAL_RESULT / 复核原回执、哈希及保护边界]
  S -->|已核实完整原文| A[原子保存产物及回执]
  S -->|同一来源、版本和名称已有产物| E[返回已有产物标识]
  S -->|来源不符或不可用| F[拒绝且不返回正文]
  S -->|停止或旧工作| X[取消保存]
  A --> D[返回产物标识和原回执来源]
```

同一请求在原子结算前恢复时可再次领取。结算后恢复只读原回执。保存动作不改变采集完整性。详见[需求与验收](requirements/saved-evidence-artifact.md)。

### 网页回执的工具进展判定

BT_L163 使用现有工具结算和收尾状态。网页回执先结算来源状态，再向通用工具循环报告观察。登录、访问拒绝、错源、空正文或无法核实的响应按宿主状态计一次无进展。匹配来源的片段沿用一般有用输出判断。新取得的可信原文沿用新进展规则。[需求](requirements/web-tool-invalid-progress.md)

```mermaid
flowchart LR
  W[网页工具返回] --> P[宿主结算来源凭证]
  P -->|无效或缺少可信凭证| U[以来源状态计无进展]
  P -->|同一来源的可读片段| R[按已有输出判定]
  P -->|新的已核实来源或内容版本| T[重置无进展]
  U -->|已有边界触发| F[持久化并进入一次收尾]
  U -->|额度和期限仍允许| C[可按原权限选择后续工具]
```

HTTP 401、403 以认证或拒绝访问状态结算，不向模型提供其正文作为资料（BT_W17）。网页服务抛出的已知 HTTP 工具错误继续走按路线的有界重选。

### 模型网络等待和续办

类型为工作上下文生命周期。`src/task.machine.ts`、`src/task/model-network.ts` 与任务监督负责纯状态更新和领取校验。`WorkRunner` 领取后调用模型适配器，由宿主回传脱敏失败和连接成功事件。范围为 BT_L193–L200。

```mermaid
flowchart LR
  running[已领取的工作] -->|"MODEL_NETWORK_WAIT [安全、当前且可补试] / 保存续办点与退避时间"| deferred[等待网络的工作]
  running -->|"MODEL_NETWORK_WAIT [达到补试上限] / 保存续办点"| paused[暂停网络续办]
  running -->|"MODEL_NETWORK_WAIT [任务总窗口到期] / 结算已结束的请求并记录 WINDOW_EXPIRED"| expired[等待用户决定处理窗口]
  expired -->|"CONTINUE 或 HUMAN_GATE_DECISION [用户授权新窗口] / 恢复原目标及当前任务"| renewed[新窗口继续工作]
  deferred -->|"CLAIM [到期且获准] / 领取同路径唯一探测工作"| running
  running -->|"MODEL_NETWORK_OK [探测收到完整模型响应] / 错峰放行其余工作"| resumed[本轮继续]
  deferred -->|"SUPERVISE [自动补试、局部修复或额度边界到达] / 保留已有成果"| paused
  paused -->|"MODEL_NETWORK_DECISION [仍有处理时间和额度] / 安排原工作续办"| deferred
  paused -->|"MODEL_NETWORK_DECISION [交付已有成果] / 冻结成果及缺口"| partial[部分交付]
  paused -->|"STOP / 取消等待"| stopped[停止]
```

只有当前工作通过领取校验后才扣模型请求额度。等待和重启复用已保存的证据与操作回执。尚未到期或者同路径已有探测时，`TeamEngine` 返回临时拒绝，后续领取按当时的时间及槽位重新校验。模型网络与读取前提同时到期时共用分片执行槽，由 BT_L215 核对。局部修复期限到达后，暂停的工作不能补发，用户仍可在任务总窗口内交付已有成果或停止。任务总窗口到期、停止、换目标、迟到结果、待人工审批和未知的物理效果继续走既有授权边界。

#### 人工处理和网络等待的状态标签

类型为 UI 投影，由 `web/src/ui.tsx` 读取服务快照，验收范围为 BT_L201。主状态优先提示待处理的人工授权。授权卡继续提供操作入口，分片保留各自的网络等待状态和既有领取条件。

```mermaid
flowchart LR
  snapshot[已保存的任务状态] -->|仍需人工决定| human[等待你的回复]
  snapshot -->|无人工决定且有网络等待| network[显示网络等待或暂停]
  snapshot -->|待处理的分片| work[保留各自的状态]
```

### 必需来源的模型上下文

这是模型传输与来源覆盖的投影。WorkRunner 领取网页操作后回传宿主凭证，`src/task/lifecycle.ts` 沿用 `RECORD_ACQUISITION [valid] / 保存凭证`，`src/resource-acquisition.ts` 负责纯来源判定与覆盖匹配。状态及停止、恢复、额度和回执归属边界沿用现有路径。适用于 BT_L160–L162、BT_L191–L192 和 [SCC-01–07](requirements/source-coverage-context.md)。

```mermaid
flowchart TD
  active[当前负责人工作] --> request[保持稳定模型请求前缀]
  goal[当前目标的必需来源] --> coverage[核对有效宿主凭证]
  acquired[已保存的完整匹配凭证] --> coverage
  coverage -->|存在明确必需来源| request
  fetch[网页抓取回执] -->|登录、拒绝访问或无法追溯到入口| route[保留诊断，返回失败类型与读取方式提示]
  fetch -->|入口相符或有宿主跳转记录，且正文完整| acquired
  fetch -->|入口相符或有宿主跳转记录，仅取得片段| partial[保留实际来源与截断标记供查阅]
  partial --> request
  route --> request
```

从原始文本推断必需来源时，读取指令与紧随的链接列表参与核对。单列的输出示例地址不计入必需来源。BT_L162 将网页失败诊断、已登记的只读宿主命令、[已保存证据的续读位置](#已保存证据的续读位置)和[原文产物保存](requirements/saved-evidence-artifact.md)连成一轮交付。

从检查点续办时，模型适配器根据已保存的网页回执重新识别拒绝响应。原抓取和所属的旧分页回执均投影为失败诊断，收尾也跳过这些分页。原始回执和检查点保留，证据引用按当前核验规则派生。BT_L166–L167 验证这条模型传输路径，沿用现有领取、恢复和结算状态。

已识别的拒绝访问页在创建回执以及读取历史回执时均被排除出可信来源和模型正文。BT_L164–L165 验证同址 HTTP 200、早期快照恢复和正常正文边界。[需求与验收](requirements/web-access-denial.md)

#### 已保存证据的续读位置

BT_L148–BT_L150、BT_L179。**图型：真实 XState 的证据子操作和后继工作上下文；所有者：`taskMachine / Intent / WorkRunner`；验收范围：已有页交接、选页、计费和保存末尾。** 续办转移创建后继工作时保存获准的前序页引用。工作领取后，执行器按引用组装已读正文和范围。在创建本地操作时，宿主按前序交接页及本工作页固定下一处未读位置，并在子操作领取时核对来源权限。读页沿用已持久化的领取、结算和恢复流程。

```mermaid
flowchart LR
  J[后继工作] -->|继续或结算协助，保存已获准页引用| K[领取并收到已交接正文和范围]
  K --> A
  A[提出证据查读] -->|授权范围内指定来源和输出流| B{请求位置}
  B -->|宿主选页| C[按交接及本工作连续覆盖选定未读位置]
  B -->|已发出游标| D[用共享格式核对来源、版本、流与页边界]
  C -->|仍有未读页| E[固定位置并领取读取]
  D -->|尚未读取| E
  D -->|旧页或无效游标| F[返回原页或当前进度]
  C -->|已到保存末尾| F
  E -->|结算| G[保存页范围和继续位置]
  F -->|另一已获准来源可继续| A
  F -->|达到工作收尾边界| H[沿用一次综合或按证据结算]
```

格式错误先经过工具字段修正。耗尽修正后，仍可继续查读另一份已获准资料。原始快照版本和完整性标记随引用保留。超过会话历史正文上限的页不进入交接引用，仍可按原权限续读。已交接页和保存末尾使用原进度，无需再次扣页读取费用。停止、版本变化、权限和期限沿用现有边界。已完成保存旧回执仍是历史观测，不能证明新采集或当前文件版本。[需求与验收](requirements/evidence-continuation.md)

BT_L186 复用原领取和回执转移。证据、产物与检查来源共用保存页游标格式，页大小、签发位置和来源核对不变。BT_L187 通过原 `LOCAL_RESULT` 保存标准输出、标准错误和日志的各自截断状态。普通查读和独立核检查读均按所选流投影完整性，旧回执按原合并标记判断。[需求与验收](requirements/evidence-continuation.md#长游标与命令捕获的完整性)

## 独立工作副本的首次正文查读

执行流程图。WorkRunner 领取 XState 已保存的本地操作，LocalRuntime 准备隔离副本并生成正文回执。BT_L220 覆盖核检和讨论成员的首次读取、后续修改和私有临时文件隔离。

```mermaid
flowchart LR
  R[保存工作区读取意图] -->|LOCAL_CLAIM 取得所需租约| P{当前工作已有准备完成的副本}
  P -->|已有| C[读取该副本的相对路径]
  P -->|首次且已获准备权限| S[复制普通文件并创建独立临时目录]
  S -->|LOCAL_PREPARED| C
  C -->|中断且核对尚未执行| R
  C -->|LOCAL_RESULT| E[保存有界正文或读取失败]
```

主工作区在副本准备后更新，不会覆盖该工作的固定文件。旧读取意图仅持有读权限时，只能使用先前已准备的副本。停止、过期、租约冲突和旧尝试沿用现有领取与结算约束。 [正文查读契约](requirements/evidence-read-convergence.md)

### 协作工作区的阅读与交付

UI 投影。所有者为 React 工作区及只读 WebService 快照，BT_U23–U44。连接、群选择、阅读、草稿和详情各自变化。群列表仅需状态摘要，未读与待回复分别判断。

```mermaid
flowchart TD
    A[选择群] --> B{之前离底阅读}
    B -->|是| C[恢复锚点并定位未读]
    B -->|否| D[跟随最新消息]
    A --> E[起草并绑定任务和回复对象]
    E -->|另开委托| F[独立草稿]
    E -->|对象改变且没有确定的来源| G[保留原文并重新选择目标]
    G --> E
    F --> H[明确发送]
    E -->|当前目标匹配| H
    H -->|受理| I[清理对应草稿]
    H -->|失败| E
    A --> J{当前决定}
    J -->|输入澄清| K[转到主输入]
    J -->|需显式处理| L[提示或按需重开]
    L -->|暂时关闭| M[保持待办]
    M -->|用户重开| L
    A --> N[当前任务状态]
    N --> O[分片和真实阶段]
    N --> P[核检版本与问题]
    P -->|修订停止且允许继续| Q[填入修订要求并明确续办]
    N --> R[按历史结果和来源查看版本]
    G -->|带入原文| F
    G -->|另写| T[保留原草稿并切换独立输入]
    L -->|仅用户明确跳过允许的项目| U[提交并等待宿主受理]
    R --> S[复制成稿或原始附件]
    R --> V[按对象复制或导出完整记录]
    R --> W[预览报告]
    W -->|展开或窄屏| X[临时阅读布局]
    X -->|保留阅读位置还原| W
    X -->|返回详情| R
    X -->|关闭| AA[焦点回到详情按钮]
    X -->|引用到新任务| AB[焦点回到输入框]
    J -->|同时出现执行故障| AC[保留原问题并显示故障原因]
    N --> Y[额度与已知费用分别显示]
    N --> Z[区分部分交付和执行故障]
```

复用 taskMachine 的 USER_INPUT、WAIT_USER、检查、修订、停止和 CONTINUE，以及已落库的分片、判定和文件。不引入业务事件或执行器，预算与权限仍由原命令处理。服务未提供依据时省略数字、旧版结论或比较。输入焦点、阅读锚点、复制和颜色没有独立业务模型路径，由页面验收。跨群回复与审批仍以宿主的身份及版本核验为准。

### 持久派发、恢复和费用

宿主启动与关停流程（BT_D14–D19）。`scripts/web.ts` 在启动时选择现有后端。`WebService` 沿用原服务生命周期和任务机的 RECOVER、STOP，不增加业务状态。显式配置 1 或 true 开启，0 或 false 关闭。

```mermaid
flowchart TD
    Boot[读取启动配置] --> Choice{数据库与开关}
    Choice -->|文件库默认或显式开启| Open[保留业务库，打开或新建 Pi 库]
    Choice -->|显式关闭或内存库默认| Direct[仅打开业务库]
    Choice -->|无效值或内存库强制开启| Fail[启动失败，不接收工作]
    Open -->|Pi 打开失败，保留未决意图并释放锁| Fail
    Open --> Recover[恢复原业务意图并绑定未决 Pi 工作]
    Recover -->|RECOVERED| Ready[允许接收工作]
    Direct -->|恢复原业务意图，RECOVERED| Ready
    Ready -->|异常退出后重启| Boot
    Ready -->|正常关停| Close[停止派发，对在途普通请求发出 STOP]
    Close --> Release[等待取消，关闭已打开的库并释放宿主锁]
    Release -->|重新启动，可切换模式| Boot
```

持久派发流程（BT_D01–D13、BT_F06）。TeamEngine 继续持有业务提交、领取和结果消费，Pi Durable 的任务不能单独授予执行权限。

```mermaid
flowchart TD
    Submit[已去重的委托] --> Saved[事务保存意图与等待关系]
    Saved --> Admit[按群、任务和工作身份持久接纳]
    Admit -->|重投| Find[查找同一未决执行]
    Find --> Recheck
    Admit --> Recheck{重新核对原意图并领取}
    Recheck -->|已停或过期| Drop[不发起外部调用]
    Recheck -->|通过| Run[WorkRunner 执行已授权尝试]
    Run --> Result[保存回执和回传意图]
    Result --> Parent[事务消费结果并提交后继]
    Run -->|中断| Inspect{重开检查 Pi 任务}
    Inspect -->|被阻止调度| Halt
    Inspect -->|可调度| Recovery[执行 RECOVER]
    Recovery -->|安全恢复| Admit
    Recovery -->|写入结果未知| Query[核对原操作回执或查询实际结果]
    Query -->|匹配| Confirm[RECONCILE 记录确认]
    Query -->|无证据| Wait[明确等待人工]
    Recovery -->|等待或检查期限| Sleep[恢复唤醒后重读权威状态]
    Admit -->|存储失败| Halt[停止新派发并报告故障]
    Halt -->|关闭宿主| Detach[释放在途等待后关闭 Pi，保留故障与原记录]
    Run --> Usage[按物理请求观测费用]
    Usage -->|可靠金额与单位| Show[展示已报费用]
    Usage -->|缺报或中断| Missing[未知]
    Show --> Stop[停止保留已发请求记录]
    Missing --> Stop
```

复用现有 CLAIM、RECOVER、RECORD_RESULT、HELP_RESULT、RECONCILE、STOP 和 TICK。宿主在恢复后依照可执行意图重新接入，过期的唤醒仅触发重查。模型允许安全请求再次占用额度，禁止将逻辑去重宣称为只请求提供方一次。费用观测不判断资源、不驱动任务转移，缺失时不推定为零。
