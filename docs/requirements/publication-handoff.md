# 协作发布的材料交接

## EARS 核查

用户实测月报有 20 项核检通过，仅发布边界一项退回。汇总工作缺失主笔与核检已有的发布标准，修订又带回了可能冲突的汇总要求。以下条目覆盖用户确认的 P1 至 P3。

| 编号 | 要求 | 核查结论 |
| --- | --- | --- |
| PH-1 | 当任务启用协作发布核检、协调员归并成员材料时，系统应将当前目标的同一条发布标准交给协调员、主笔与独立核检。 | BT_F118。普通汇总接收完整验收标准，分组与分层归并只追加共享的发布标准。普通调研分片仍用各自的标准。 |
| PH-2 | 当协调员与主笔处理包含内部取证记录的材料时，系统应指导双方保留供读者核对的来源、口径与实质限制，默认在后台保存命令、退出码和执行回执。若用户明确要求审计明细，双方应遵循其指定的交付范围。 | BT_F119。原始指令和内部材料均保留，双方获得相同的写作边界。现有 BT_F102 已保护用户要求的分工说明。 |
| PH-3 | 当独立核检退回协作成稿时，系统应从主笔修订上下文移除普通汇总及其消息、附件副本，继续提供成员原始材料、用户指令和当前稿件的核检意见，在后台保留未经改动的汇总。 | BT_F120。按工作标识隔离普通汇总，重启后仍有效。分组与分层材料保留可追溯事实，修订指令明确舍弃被核检否决的写作建议。 |

复用当前目标的验收标准，按来源识别发布条款，兼容相同条文合并。新建汇总和领取旧版普通汇总时都能获得标准。分组估算和实际交接均计入新增条款。成员与归并材料保留在原任务内，无需新增模型权限。写作指导不会按关键词删改用户要求的技术内容，发布仍须经独立核检。

## XState 交互状态图

沿用现有事件和状态，改变工作输入。下图展示各阶段从同一任务读取的材料。

```mermaid
flowchart LR
  G[当前目标验收标准] --> A[普通汇总或分组、分层归并]
  G --> W[主笔成稿]
  M[成员材料与用户原话] --> A
  A -->|DISCUSSION_RESULT| W
  W -->|DELIVER 冻结验收标准| C[独立核检]
  C -->|CHECK_RESULT 退回| R[主笔修订]
  M --> R
  R -->|DELIVER| C
  A --> B[后台保留汇总与取证记录]
```

## 验证

模型基线为 `72ab79225c9c` 加本次交接改动。改动前复现普通汇总未收到标准、分组及分层的发布标准缺失、退回时普通汇总仍随材料传给主笔。接入提示词前，以下命令在三条 XState 路径均通过。普通归并沿首次成稿、独立核检、退回、再次分配主笔的路径，分组和分层验证归并工作的输入。

```sh
MODEL_NAME=fixture node --import tsx --input-type=module -e "import {handoffModel, verifyHandoff} from './tests/publication-handoff-model-fixture.ts'; for (const kind of ['普通汇总','分层归并','分组归并']) verifyHandoff(handoffModel(kind));"
```

下列兼容模型检查通过 55 项，后台讨论回归通过 31 项，BT_F118 至 BT_F120 直接执行 6 个场景全部通过。集成场景通过真实引擎、SQLite、WorkRunner 和模型适配器，使用受控 HTTP 响应验证请求内容、核检和重启后的修订交接。模型自行遵循写作边界的概率不在此断言范围内。

```sh
MODEL_NAME=fixture node --import tsx tests/compatibility-model-gate.ts
MODEL_NAME=fixture node_modules/.bin/vitest run tests/background-discussion.test.ts
MODEL_NAME=fixture TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx node_modules/@cucumber/cucumber/bin/cucumber.js features/83_collaborative_publication.feature --import 'tests/bdd/*.ts' --format summary --tags '@BT_F118 or @BT_F119 or @BT_F120'
```
