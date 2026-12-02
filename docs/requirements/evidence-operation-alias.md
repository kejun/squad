# 网页回执查读身份

最近一次运行中，两个分片用工具结果里公开的网页请求 ID 查读已保存的正文。两条请求均有对应的已取得回执，查读依然返回 `EVIDENCE_UNAVAILABLE`。用户要求修复已确认的问题并合入 PR #98，确认了沿用已有授权范围的精确别名方案。

| 编号 | EARS | 验收 |
| --- | --- | --- |
| RUN-02A | 当工作用精确网页请求 ID 查读证据，且该 ID 唯一对应当前轮次内该工作已经获准查读的网页回执时，系统应使用规范回执 ID 查读已保存的正文，保留规范来源身份和原文边界。 | BT_L174 |
| RUN-02B | 当工作交替使用网页请求 ID 和规范回执 ID 查读同一来源时，系统应保留同一个分页进度、游标和额度；重复读同一页应使用已有进度。 | BT_L174 |
| RUN-02C | 如果请求 ID 无对应回执、对应多个回执、对应的回执当前不可用或不在授权范围内，则系统应拒绝查读且不暴露正文或消费读取额度。 | BT_L175 |

核查结果。请求 ID 与回执 ID 均已由宿主提供，现有规范查读路径仍有用。别名只影响 `readEvidence` 入口，现有证据分配、查读授权、引用校验、已冻结候选材料和原始回执格式沿用原契约。旧轮次中同目标的原回执仍可按现有规范 ID 查读并显示历史身份。纯模型可通过既有本地意图事件验证，宿主接线可用隔离 SQLite 和受控模型、网页响应执行。

## 查读意图处理图

真实 XState 本地操作的细化图。源码所有者为 `src/local-operation.ts` 的请求、领取转移，及 `src/task/evidence.ts` 的纯证据选择。验收范围为 BT_L174、BT_L175。沿用现有本地操作状态和事件。

```mermaid
stateDiagram-v2
  [*] --> queued: LOCAL_REQUEST [任务、工作与尝试有效] / 将无歧义、已授权的网页请求 ID 解析为规范回执 ID，冻结下一未读位置
  queued --> claimed: LOCAL_CLAIM [规范回执仍可见且额度可用] / 按规范来源与游标授权查读，复用页不收费
  queued --> failed: LOCAL_REJECTED [身份无法解析或许可已失效] / 保存拒绝回执
  claimed --> succeeded: LOCAL_RESULT [同一工作范围与领取有效] / 保存结果及可信游标
  queued --> cancelled: STOP / 撤销待领取意图
```

宿主只在领取已保存的查读意图后读取回执。游标仍绑定规范身份、数据流和内容哈希。任务或工作失效后不得继续查读，调用恢复仍经原有领取规则。歧义和不可读来源统一使用已有的 `EVIDENCE_UNAVAILABLE`。

## 偏差与验证记录

RUN-02 属于证据查读的实现接线偏差。现场回执提供了可识别的原请求身份，但查读意图直接拿该身份查找规范回执，两个已取得的有效来源因此被宿主拒绝。修复在本地查读意图中解析别名，宿主提交和模型工具指纹沿用同一解析器，查读仍需持久领取。已有授权、来源隔离和查读协议保持原范围。

基线 `20a30afbd5c0` 的纯模型路径拒绝了本应获准的查读。加入纯模型逻辑后，BT_L174 和 BT_L175 的收据、领取、分页、额度及六项否定边界通过 XState 持久快照往返。随后验证真实模型适配器、网页工具适配器、执行器和隔离 SQLite 接线。模型和网页传输由合成响应控制，实际只抓取一次，每页额度为 `1、0、1`，第二次读取复用规范请求指纹与第一份可信游标。

```sh
node --import tsx tests/evidence-operation-alias-model-fixture.ts
TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx node_modules/@cucumber/cucumber/bin/cucumber.js features/29_task_evidence.feature --import 'tests/bdd/*.ts' --tags '@BT_L174 or @BT_L175' --format summary
node --import tsx --import ./tests/evidence-operation-alias-authority-fault-loader.mjs tests/evidence-operation-alias-model-fixture.ts
```

前两条命令应通过。最后一条只在加载时去掉分工授权检查，应在未分配回执用例中得到 `OK`，触发原断言失败。撤除加载器后的测试应恢复全绿。
