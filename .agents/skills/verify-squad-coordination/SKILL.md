---
name: verify-squad-coordination
description: "共享额度、分片归并、输入交接、评审队列、下游缺口交付或恢复调度改动时，运行 TLC、双存储逐边回放与真实源码故障注入。"
---

# Verify Squad coordination

先读 AGENTS.md、[当前实现对应](references/correspondence.md)和[单向交付维护](../../../docs/implementation/forward-delivery-formal.md)。精确覆盖文件、候选/已同步提交以 references/*coverage.json 为准；历史审查保留在 references/drift-review-*.json。本轮以新流程替代旧审核承诺，不沿用旧证明宣称新流程通过。

## 运行

使用本 checkout 的锁定依赖（缺少依赖时才运行 npm ci）、受支持的 Node、Python3.10+ 与 Java11+。设置 TLA2TOOLS_JAR 指向官方 TLA+ Tools1.7.4 / TLC2.19；SHA256 必须为 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`。命令支持 --jar 和 --evidence（全新目录）。

为避免导入本机模型配置，当前进程先使用 `env -u MODEL_API_KEY MODEL_BASE_URL=http://127.0.0.1:1/v1 MODEL_NAME=formal-fixture MODEL_NO_AUTH=true` 前缀；实际回放用显式固定配置，不调用该端点、不改用户 .env。

```sh
python3 .agents/skills/verify-squad-coordination/scripts/check.py
python3 .agents/skills/verify-squad-coordination/scripts/check-extensions.py
```

- Budget：单普通工作、两个用户 epoch，额度3后明确追加到5，重试1、一次安全恢复；PaidBudget、RetryBound 保留。
- CheckBudget：一个检查工作、已配置 checks5、真实 MAX_SAFE_INTEGER 重试配置、两次恢复；覆盖五次请求与多次网络补试。CheckAccounting、BoundedChecks、RetryAccounting、ProtocolRetryOnce、DeclaredDelivery；有效失败判断结束交付，不创建作者修订。
- Shards：两分片，各 success/partial/failed，一次归并及 owner 交接，停止/一次目标变化/一次重开；保留原结果状态，Progress 依赖可执行动作弱公平。
- ForwardDelivery：两分片已结算（成功/失败）的公共前缀；一 owner/check、三种结论、一次直接修正、旧候选、停止、换目标、一次重开及回滚。NoReviewBackflow、DeclaredGaps、CurrentVerdict、HistoryImmutable 和 Progress。新历史结论的两种快照输入独立列为探针，不混作 TLC 可达历史。
- 其余组合：DiscussionBudget、review/retry/host 三种 ReservedRequests、help/check 两种 InputBoundary、ReviewQueue、DeferredCoordination、ToolRecovery、12 种 CancelledDiscussion，保持各自有限域及真实效果保护。
- ReadPrerequisite：绑定到同一语雀路径的两个分片和另一账号的一片。使用可信宿主回执、受控时钟、一次恢复，以及原分片的一个付费验证。检查同路径隔离、到期前拒绝领取、恢复不重复扣费、已验证放行和持续失败缺口。实际 CLI 与 Web 传输使用独立 Gherkin 验收。
- RetryContention：读取验证补试与模型网络补试同刻到期、共用一槽，另有一个待派发的同路径分片。TLC 遍历有限图并检查两项有条件的活性。两条图路径分别在 MemoryStore 和可重开的 SQLite 回放，逐个检查点比较槽位、授权撤销、尝试号、扣额、迟到回执及同路径放行。公平性及实际事件分组见[对应说明](references/correspondence.md#kej-122-补试竞争)。
- MapRecovery 逐片补救验收、自动作者修订计数和 verification 作者预留切片已因用户明确删除该机制而退休；其原保护由上述新性质按新承诺替代，旧证据仍是历史。

## 完成条件

源码漂移先按[维护流程](references/maintenance.md)审查。完成检查须执行 TLC 全有限图及适用的独立活性、独立可达见证、隔离真实源码负对照、恢复原版后的复验和独立读回。MemoryStore 和 SQLite 对 RetryContention 回放两条图路径，对其余协调切片回放每条标记边的代表前缀。源码变异须由对应行为断言检出。

仅完整退出0、run.json.status=verified、清理全真且读回成功算通过。原始 TLC 日志须有完整探索、零剩余队列和适用的 temporal checking 完成；不得把缩小范围、模拟、部分输出或过期证据当成通过。记录实际命令、性质、边界、源码与 checker 输入哈希和反例，不照抄历史统计。

对每个生产器输出的实际证据目录分别设置 SQUAD_FORMAL_EVIDENCE 后，只运行对应入口的读回命令：

```sh
python3 .agents/skills/verify-squad-coordination/scripts/check.py --verify-evidence "$SQUAD_FORMAL_EVIDENCE"
python3 .agents/skills/verify-squad-coordination/scripts/check-extensions.py --verify-evidence "$SQUAD_FORMAL_EVIDENCE"
```

每条抽象边只比较一个具体前缀，加上代码对应审查，不是任意 TypeScript 历史的等价证明。数据库事务原子性、可信执行器及各切片明确列出的公平性是前提；模型内容正确性、供应商可用性、强制归档删除、任意规模/无限故障和 UI 不在本证明中。快照探针与真实进程实例单独报告，不扩张成 TLC 域。

维护时请求 `$create-formal-verification-skill 维护 squad 的 verify-squad-coordination`。只有对应审查、全部受影响正负检查及独立读回通过后才推进 syncCommit；产品真实违约保留为 bug，按用户既有修复授权另提产品提交。TLC 模型看不到任意源码改动，真实变异和回放证明对列出的故障敏感，不保证检出全部缺陷。
