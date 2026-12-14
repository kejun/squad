# Squad 协作工作区体验与验收依据

原始要求为「先调研成熟同类产品的交互设计，提炼经过实践验证的交互模式与设计惯例，再对照当前已实现的交互方式，进行差异分析与体验缺口分析」，关注「操作的直观性、交互反馈、状态可感知性、操作流畅性及视觉与行为的一致性」，结合场景按频率、收益与成本排序，优先提升整体 Look & Feel。「在既定范围内一次性完成全部修改，不得分批实施或将部分改动推迟至后续处理。」

## 调研与取舍

参考可查到的已上线设计。下表的频率是按周报汇总、分主题新闻与出行规划的操作路径估算，收益为预期，没有使用产品埋点。成本低表示局部界面，中表示多处联动，高表示还需从服务快照推导和核实版本。排序表达风险和价值，全部属于同一交付。

| 顺序及频率 / 收益 / 成本 | 基线证据、体验问题 | 参考做法 | 采用方式及预期 |
| --- | --- | --- | --- |
| 1 中 / 高 / 中 | Chromium 实测起草月报补充时队列切去旅行任务，发送后被记到旅行任务。模板还能覆盖输入 | [VS Code](https://code.visualstudio.com/docs/chat/chat-overview)区分引导本次和排队，[Slack](https://slack.com/help/articles/201457107-Send-and-read-messages)保留草稿 | 明示目标、分开草稿，目标改变时保留原文并要求重新选择，避免误投与重写 |
| 2 高 / 高 / 中 | 追问在消息、对话框、卡片、状态重复。360 宽时状态说明仅剩 85 像素。白底状态名和摘要对比度约 4.07 和 2.38 | [Carbon](https://carbondesignsystem.com/building-blocks/core/components/modal)区分关键打断与行内反馈，[WCAG](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html)普通文字至少 4.5 | 保持聊天历史，单一待办入口。突出主要动作，危险动作区分，次要设置按需展开，窄屏换行 |
| 3 高 / 高 / 高 | 协作已有分片通知和部分阶段进度，普通分片缺逐项视图，“等待协助”难辨是否需要人 | [ChatGPT 深度研究](https://help.openai.com/zh-hans-cn/articles/10500283-deep-research-in-chatgpt)呈现计划和进度，[VS Code](https://code.visualstudio.com/blogs/2026/02/05/multi-agent-development)折叠子任务 | 同一处展示分工、进度、例外，支持现有补充指令。新闻按主题、月报按周查看，避免重复追问 |
| 4 高 / 高 / 高 | 核检仅概览能看待补原因。历史结论随当前结果变化，冻结草稿和成稿易混 | [ChatGPT 深度研究](https://help.openai.com/en/articles/10500283-deep-research-in-chatgpt)区分报告、来源和过程，[Canvas](https://openai.com/index/introducing-canvas/)限定修改范围 | 看清哪版哪项未通过、何时停止、如何继续。显式分开成稿、原件和过程导出，降低错发风险 |
| 5 中 / 高 / 中 | 跨群只能看到标题，切回群聊回到底部 | [Slack](https://slack.com/help/articles/33076000248851-Work-with-AI-agents-in-Slack)按需处理状态筛选，[Claude Cowork](https://claude.com/docs/cowork/guide/dispatch)区分运行和等待回答，[Slack 未读](https://slack.com/help/articles/226410907-View-all-your-unread-messages)按上下文定位 | 群级状态和待我处理筛选，保留阅读位置和新消息起点，减少逐群检查 |
| 6 中 / 中 / 中 | 附件可打开但更版关系需自己比对，超限引用发送后才失败 | [NotebookLM](https://blog.google/innovation-and-ai/products/notebooklm-new-features-availability/)按来源回看，[Google Docs](https://workspaceupdates.googleblog.com/2019/06/compare-docs.html)比较两稿 | 从文档回到有依据的来源，只比较明确关联的版本，输入前显示不可引用原因，减少重复核对 |

## EARS 与逐项核查

以下是把调研结论落在现有产品边界内的方案。U23–U34 对应同号 BT 场景，U35 补充验证 UI-U23 的同任务换门分支。逐项核对了触发、可见结果、权限、例外和既有保护，均可用现有任务模型验收。

- UI-U23 当补充草稿的原任务或回复门失效时，网页应保留原文并阻止静默改投。通过，BT_R06/R07 仅保护传入的归属，发送前需保留意图。
- UI-U24 当切换委托模式、使用模板或会话内刷新时，网页应隔离、保护并恢复草稿。通过，沿用按群分隔，删除及发送成功清理，浏览器存储不可用时仅保留内存。
- UI-U25 当用户选择继续任务并说明修订范围时，网页应将该要求随继续请求交给原任务。通过，复用继续命令与既有时长、额度校验。
- UI-U26 在有效普通输入澄清时，网页应以主输入框作为回复入口。通过，保留明确决定、BT_Y81 自动提示和高风险操作的单独授权。
- UI-U27 当同一人工提示暂时关闭并切群返回时，网页应保留可重开入口且不反复打断或代答。通过，沿用门版本与 BT_Y90 隔离。
- UI-U28 当其他群有等待用户的任务时，网页应显示状态并可筛选。通过，复用列表读操作，不按群额外下载全部详情。
- UI-U29 当用户离底阅读并切群返回时，网页应恢复阅读锚点，新增消息可定位。通过，仅记录本地定位信息，保留原跟随与跳底。
- UI-U30 在普通并行分片执行时，网页应显示真实分片进度并可查看每片目标与状态。通过，复用现有队列，未知结果不算成功。
- UI-U31 在发布核检退回及纠错停止时，网页应标明核检版本、结果与具体问题，让用户看清自动修订或等待人工。通过，沿用已记录判定，缺字段不臆测，过往版本不替新稿背书。
- UI-U32 当读者复制成稿或导出记录时，网页应明确范围并隔离正文与内部过程。通过，沿用 BT_A12–A14 完整记录导出和 BT_Y87–Y89 冻结原件下载。
- UI-U33 当查看有明确版本关系的稿件时，网页应提供来源与对照，无法引用时事先说明。通过，仅依赖可靠标识，不猜测来源，复用服务端大小限制。
- UI-U34 当原失败任务续办成功时，历史消息应保留当时结论。通过，按消息身份读取历史，无法确认时保持中性。

以上偏差属于界面投影和交互接线。沿用三栏与既有命令，避免为显示进度另建调度器、看板或强制计划确认。新增摘要字段可缺省。没有改变任务机器、授权、预算、幂等和外部执行规则。浏览器状态不具有审批权。

## 验证边界

在基线 `b7ac74a` 上复验真实任务模型，未改变 XState 转移。以下门槛通过后才接入投影与界面。

```sh
node --import tsx --input-type=module -e "import {verifyMapQueueModel} from './tests/map-queue-fixture.ts';import * as model from './tests/source-artifact-model-contract-fixture.ts'; verifyMapQueueModel(); for(const fn of Object.values(model)) for await(const _ of fn()) {}"
for model in task-resilience collaborative-publication publication-repair-limit; do
  node --import tsx tests/$model-model-fixture.ts || exit 1
done
```

覆盖分片并发和停止、任务恢复、人工澄清、续办、固定来源和旧结果隔离、候选核检、同类纠错停止及人工修订再核检。UI 的输入和阅读位置由 React 持有，真实 Chromium 以及 DOM 绑定分别核对交互和结果。完整入口为 `npm run check`，需按仓库浏览器说明配置 Chromium、Playwright 与中文字体。

### 变更与已有验证的对应

- BT_U23–U27、U35 在 App、use-workspace-drafts 及 HumanBlockers 处理用户原意与明确操作。仅复用现有提交路由，输入没有获得新的执行权限。浏览器会话存储不可用时仅在内存保留草稿。
- BT_U28–U29 在 WebService、use-room-reading 和群列表处理关注点及位置。原启动、恢复、归档、删除与调度路径读取原群记录。群摘要读取当前任务和仍未关闭的清理门，仅按已保存的数据刷新内存缓存，不驱动命令。
- BT_U30–U34 在 task-presentation、TaskProgress、Details、ReportReferences 和导出组件中反映既有分片、发布与核检结果。版本对照忽略首尾一致的行，在中间显示两版范围。只有存在明确来源时才可定位到原资料。
- 对照基线核对七份包含 web/service 与 web/contracts 的验证清单，另两份 handoff 未涉及。新增的只读投影纳入同一文件范围。未改变配额、审批、调度、模型事件、事务、回执或冻结发布的真值来源。既有授权、交付、协调、本地执行及宿主续办的有限模型和负对照仍适用，界面可用性由新增场景独立验收。

### 本次验收记录

- BT_U23–U35 全部直接执行通过，其中 BT_U25–U27 使用 Chromium，其余场景按断言需要接入 DOM、服务或真实任务快照。另用 Chromium 走查月报切换到旅行任务、切群阅读、移动端待办与核检停止。使用受控模型响应，未接入真实外部模型。
- 额外走查修正了两处验证时序。BT_U01 的停止验证等待主笔实际执行，再按同一个请求编号核对 HTTP 取消。BT_G04 按派发名单验证每位评审恰好完成一次，独立评审允许乱序返回。可用 `node .agents/skills/verify-squad/scripts/verify.mjs --feature all` 复验。
- 在本机，默认检查遇到 Vitest 长时间缓冲输出和串行验收总时限。保留原样本、场景排除清单及超时设置，分别用 Vitest 的 `--disableConsoleIntercept` 和 Cucumber 的 `--parallel 3` 执行。597 项回归测试、2,753 个展开场景通过，`node --import tsx scripts/spec-coverage.ts` 核对通过。该次交互改动未增加验收缺口。当时登记的 22 个待验收用例现已纳入[持久执行和费用验收](durable-and-cost.md)。
