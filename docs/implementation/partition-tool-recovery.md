# 分片工具重选耗尽的状态机结算

本图说明真实 `src/task.machine.ts` 的分片结算及队列上下文，由 `src/task/discussion.ts` 与 `src/task/map-queue.ts` 实现。对应 [RUN-03](../requirements/partition-tool-recovery.md) 及 BT_Y260–Y262。顶层任务状态和操作协议沿用现有模型。

```mermaid
stateDiagram-v2
    state "分片已领取" as Active
    state "部分结算" as Partial
    state "原失败结算" as Failed
    state "待人工核对" as Uncertain
    state "归并或原负责人处理" as Merge

    Active --> Active: RECORD_TOOL_FAILURE [已获准请求的确定失败] / 记录错误与路线，按该路线判定耗尽
    Active --> Partial: WORK_FAILED [可信重选耗尽且有当前分片、当前尝试的可信已保存正文] / 记录已知来源、正文摘录、失败原因和缺口
    Active --> Failed: WORK_FAILED [重选耗尽且无合格当前正文，或工作期限已到] / 复用原结算原因
    Active --> Uncertain: WORK_FAILED [副作用结果未知] / 保留原待核对状态
    Active --> Active: WORK_FAILED [旧尝试或旧版本] / 拒绝过期回传
    Partial --> Merge: 队列推进 [本轮其余分片已完成或明确结算] / 保留部分结果及出处
    Failed --> Merge: 队列推进 [原归并守卫成立] / 保留缺口原因
```

停止、目标变化和处理窗口到期沿用顶层优先路径。队列为确定的重选耗尽保存稳定原因 `TOOL_RECOVERY_EXHAUSTED`，该原因禁止以新阅读方法或普通瞬时故障重排该分片。状态机既不重新领取该工作，也不产生为本次失败增加模型、读取或重试额度的操作。适用时沿用原归并路径发出后继工作意图。已保存的完整正文和稳定回执保留；用于交接的正文摘录与来源说明受有界展示约束。

## 对应与验证

原偏差是 `WORK_FAILED` 将已验证回执与失败原因一起丢在分片结算之外。使用原有的已验证回执选择、`partial` 状态和值域修正结算。分片继续交给现有队列与归并者。同一网页路线两次失败后仍可反馈，第三次确定失败会保存并结算。工具许可和预留额度沿用既有规则。队列的终止原因与详情原因分别保留，现有非耗尽原因仍可进入新方法重评。

- 真实 XState。执行 `node --import tsx tests/partition-tool-recovery-model.fixture.ts`，每个事件作持久化快照往返，八条路径通过。正向轨迹保留两条当前正文与原回执身份，归并看到同一部分结果。反向轨迹验证无正文、登录页、来自其他分片或旧尝试的正文、已过期工作、迟到回传及待核对副作用。
- 直接场景。执行 `env TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx node_modules/@cucumber/cucumber/bin/cucumber.js features/51_tool_recovery.feature --import 'tests/bdd/*.ts' --format summary`，26 个用例通过。正向接线使用实际 WorkRunner 和 OpenAI 兼容适配器，分别经过 MemoryStore 和 SQLite，模型与网页传输均使用受控响应。只执行两次有效读和三次故障读，既有归并保留来源，未新增重选或同分片重派。
- 真实源码负对照。在隔离源码分别丢弃可信正文、重开耗尽队列重评、移除可信回执检查，模型依次在部分结果、零增重试额度和登录拒绝页排除处失败。移除变体后模型重新通过。原结果见 `reports/partition-tool-recovery/`。
