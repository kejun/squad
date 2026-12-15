<img src="web/public/logo.svg" alt="squad logo" width="96" height="96" />

# squad

squad 是一个群聊协作工作台，依据中文 Gherkin 规格以 TypeScript/XState 实现。核心负责任务、协助、监督、黑板、预算与人类控制；外部模型和工具通过 WorkAdapter 接入。

当前交付包含 React/Base UI 群聊网页、本地 HTTP 宿主、可执行状态机、真实 SQLite 事务存储、操作驱动器、OpenAI 兼容模型适配器、输入意图解析、回归测试和 Gherkin 的 Cucumber 步骤绑定。文件数据库默认使用 Pi Durable 持久派发和唤醒。模型协议使用受控 HTTP 验证；真实供应商效果另行评估。

## 运行

需要 Node.js 22.19+（22.x）或 24.11+，以满足 Agents SDK 和 Pi Durable 的依赖要求。本轮使用 Node.js 24.22.1。应用状态机固定为 XState `6.0.0-beta.5`，依赖版本和完整性由 package-lock.json 记录。完整检查还需要 Python 3、Playwright、Chromium 和可显示中文的字体，CI 已固定准备这些依赖。 [迁移契约](docs/requirements/xstate-v6.md) · [浏览器验收环境](.agents/skills/verify-squad/SKILL.md#launch)

```sh
npm ci
npm run check
npm run demo
```

check 执行前后端、全部测试及夹具的严格 TypeScript 检查、回归测试、全部可自动验收的 Gherkin 场景，并生成 reports/spec-coverage.md。新增场景默认执行，漏绑定会失败；明确待验收项需在 features/acceptance-gaps.json 逐项登记。demo 使用受控模型替身演示 A 求助 B、保存回传、A 继续、检查交付与结束，不消耗真实模型费用。

产品行为以可执行中文 Gherkin 为唯一验收契约。`npm run test:unit` 只运行符合准入的补充验证；完整检查仍执行全部适用层次。分层、独立模型验证命令和本次清理记录见 [测试说明](tests/README.md)。

`npm run simulate:discussion` 批量运行后台讨论的真实 XState 转换，包括全部144种合法结果返回顺序与生命周期边界，输出逐步 JSON 轨迹和 Markdown 汇总到 `reports/`，任何断言失败都会返回非零退出码。[已运行的仿真结果与修正](docs/discussion-simulation.md)说明覆盖范围、实际轨迹和保证边界；脚本不调用真实模型或工具。

## 群聊网页

```sh
npm run dev
```

打开 http://127.0.0.1:5173 。开发命令同时启动 Vite 和本地 API，按 Ctrl+C 一起退出。模型使用现有 `.env` 配置，密钥仅由服务端读取。未配置模型时网页仍能打开，并提示配置方式。

- 左侧新建、切换群聊；每个群的消息和执行记录保存在 `team.sqlite`，刷新或重启后仍可查看。
- 在输入框键入 `@`，或点击「点名成员」选择负责人，支持方向键与 Enter 补全。直接发送时由默认成员负责。普通消息中的引用不会自动触发成员调度。
- Enter 发送，Shift+Enter 换行。执行期间可以补充当前工作；成员等待回复时，发送内容作为用户决定处理。
- 群聊消息支持 Markdown：标题、粗体、列表、引用、链接、图片、代码块、表格和任务清单；普通换行保留。正文中的成员点名仍可点击查看过程，代码和链接内容按原样显示。协调员的未完成任务报告在时间线和消息详情中显示为普通正文，不把整篇报告放进一级标题；用户和成员自己写的标题仍按标题显示。
- 已成功交付的 Markdown 可从预览中点「引用到新任务」，也可直接说「修改 a.md，补充部署说明，输出为 b.md」。同名产物需先选择；默认沿用来源任务负责人，也可直接 @ 现有成员。新任务固定原文，由主笔提交后发布独立文档，并可从「来源」返回原产物。原任务及下载入口保留；群内有活动任务时保留草稿并提示等待后重发。首版支持同群单份 `.md` / `.markdown`，原文上限 32 KiB。
- 点击成员列表、群聊头像或「查看执行过程」，在右侧查看该成员的执行请求、协助、模型输出、技能搜索、错误和取消记录。原始输出默认折叠；空闲成员显示空状态。
- 点击底部任务状态查看目标、额度、调度记录和已有产物；「停止」会取消正在等待的模型请求，已停止任务可明确继续。连接中断时暂停发送并显示重连提示。
- 同一群的新任务会带上有来源标识的历史发言、方案与产物。已结束的任务保持结束；历史文件作为参考材料，不会直接冒充本轮交付。既有的等待任务在收到下一条用户消息时，也会补齐群历史。
- 直接说「大家都提提意见」「其他人评审一下方案」会启动成员评审。促进者根据现有方案形成评审问题，成员在额度内并行提出独立意见，负责人汇总一次。要求成员基于前序意见时按顺序派发。执行中的单独点名评审限定于选中的成员。引用、代码和 Bot 发言不会触发全员调度。
- 成员正在工作时，直接说「所有人都参与讨论一下」会由协调员立即组织当时空闲的成员并行提供一轮意见，再汇总给原负责人。原请求继续执行，返回的草稿与讨论汇总都保存后才安排负责人续办；忙碌、失败或额度不足的成员会明确列出。
- 评审队列与结果一同持久化；重启后接续剩余成员。停止会取消本轮队列，明确继续才开始新轮次；评审失败或额度不足会如实记录缺口，并以部分完成交付。普通额度会为最终汇总保留一次请求。

界面基于 `@base-ui/react` 的 Button、Popover、Tabs、Collapsible、Tooltip 和 Scroll Area，采用独立 CSS，兼容手机布局。详情展示可观察的执行记录，不包含模型隐藏推理。成员从 `team.config.ts` 加载，新增成员无需修改前端。

本地生产运行：

```sh
npm run build
npm start
```

打开 http://127.0.0.1:4318 。`WEB_PORT` 可修改 API/生产服务端口（默认 `4318`），`WEB_DATABASE` 可指定独立数据库路径（默认 `team.sqlite`）。开发代理跟随 `WEB_PORT`。服务仅监听本机回环地址，适合本地使用。

`npm start` 与开发宿主由独立进程守卫管理。宿主退出、启动不就绪或健康探测持续失败时，守卫会终止旧宿主并退避重启。明确停止守卫后，自动重启也结束。任务通用策略的缺省值为 3 小时总窗口、最多 2 次监督修复、30 秒修复窗口和 5 秒关闭宽限。仓库的 `team.config.ts` 将总窗口和修复次数设为各自的支持上限。可在 `TeamConfig.resilience` 配置这些值。普通重试和重启保留原截止时间。窗口到期时，独立的到期流程保存 `WINDOW_EXPIRED` 并请求用户明确授权新窗口。已有必需人类请求保持待答，答复后仍须单独授权续窗。用户明确结束、停止或有限修复耗尽时，系统把可信成果、未核实材料、跳过项和未决效果写入固定的部分交付报告。

## 本地技能与 CLI

成员在首次决策时会收到内置接口、目录规模与共享经验。`discoverHost` 用 BM25 和名称假设召回完整 CLI 条目，技能候选提供 ID、名称和用途，通过 `loadSkill` 加载并绑定版本。宿主专用 CLI 和使用宿主登录态的语雀命令首次调用就进入宿主审批，沙箱尝试次数为零。`discoverHost` 可同时提交用途词、`terms` 同义词、多个候选命令名，并查询平台、技能目录与沙箱状态。不运行探测命令、不扫描凭据、不自动安装；未召回或未查询的命令仍为未知。命令存在不代表已获得宿主批准或已执行。当前服务未接入原生 MCP transport，回执会明确说明，不能据此推断机器上没有 MCP 配置。

服务启动时扫描运行账号的 `~/.agents/skills/`，所有 Bot 共用同一代目录。可通过 `SQUAD_LOCAL_SKILLS_ROOTS` 指定技能源。后台刷新成功后，后续规划即可检索新版用途。正文与引用按需加载，CLI 在受控工作区执行。新增 Bot 自动继承，可用 `Bot.localTools = false` 单独关闭。

模型使用 `discoverHost`、`listSkills`、`loadSkill`、`readSkillResource`、`readEvidence`、`readArtifact`、`runCli` 等本地 JSON 动作。每次磁盘/命令操作先经 XState 保存和领取；命令回执、技能版本和模型续办检查点持久化。检查与后台讨论在副本中运行；检查的源文件只读，输出目录可写，正面结论提交前复核源版本。具备实际沙箱约束的独立副本可并行执行，准备源快照持短读租约，同一副本及真实共享写入保持互斥。未知宿主或旧自定义工具效果保留全局隔离，直至可信核对。

`SQUAD_CLI_CATALOG_FILE` 指向管理员维护的工具用途目录。`SQUAD_ACQUISITION_READERS_FILE` 指向专用CLI正文校验器的静态JSON；配置只声明参数和响应契约，真实执行后才能形成资源凭证。未登记的命令仍保留真实进程结果，正文状态为未知。以下示例要求管理员已有专用 `yuque-reader document <id>` 入口，并返回匹配文档ID及完整正文，不自动安装或授权该命令：

```json
[{"id":"yuque-doc-json","version":"1","command":"yuque-reader","argsPrefix":["document"],"format":"json-document","resource":{"kind":"document-argument","index":1,"service":"yuque","namespace":"team"}}]
```

目录及正文校验器配置的指纹纳入工具版本；配置变化后的旧任务须重新核查。跨文档建议需要专用读取器提供可信访问目录、账号范围及正文完整性契约。 [长期读取经验配置](docs/local-tools.md#长期读取经验)凭证绑定原资源、操作、尝试、正文指纹和采集时间。模型重试复用已保存凭证时保留原身份，不能重标为新抓取。归档会话直接强制删除，不要求确认或核对未知效果；立即删除数据及所属锁，运行文件在后台自动清理和重试。用户源工程、共享技能、账号配置及外部业务结果保留。

默认 CLI 后端为固定版本的 Anthropic Sandbox Runtime：macOS 使用 sandbox-exec 和系统 Python 3 的 libproc 进程身份探测，Linux 使用 bubblewrap、socat、ripgrep 及用户/PID/网络命名空间。依赖不可用时明确返回 `CLI_SANDBOX_UNAVAILABLE`，不自动降级。需要使用本机登录态或系统能力时，Bot 可申请按次宿主执行，网页显示具体命令与目录，由用户“允许本次”或“拒绝”，无需逐个 CLI 预配置。批准前不执行，重启后重新确认；宿主权限属于服务机器及账号。`npm run verify:local-sandbox` 验证实际文件、网络与环境边界（环境不可用退出78）。[运行配置与未决操作核对](docs/local-tools.md) 说明目录、权限及恢复命令；[验证记录](docs/local-tools-verification.md) 区分模型、真实子进程和 OS 沙箱证据。

## 代码位置

默认配置包含 5 个群成员：方案师 `A`、核查员 `B`、`builder-1`、`builder-2`、`builder-3`。三个 Builder 均负责实现、修改与验证，默认继承主模型；所有成员默认支持技能搜索、网页搜索、网页抓取，以及本地技能和 CLI。角色说明和工具权限在 `team.config.ts` 中调整，模型分配在 `.env` 中调整。后台促进者独立运行，不计入这 5 个成员。所有成员共用任务预算；主工作保持顺序调度，用户邀请的后台讨论和已识别的独立 map-reduce 分片允许不同空闲成员并行执行。

| 文件 | 职责 |
| --- | --- |
| src/task.machine.ts | XState 状态、守卫、上下文更新与待执行操作 |
| src/local-operation.ts | 父工作内局部操作的纯契约与守卫 |
| src/local-skills.ts | 启动目录、版本快照和包内资源读取 |
| src/local-cli.ts / src/local-runtime.ts | OS 后端、进程会话、工作区与恢复回执 |
| src/engine.ts | 群路由、命令去重、原子提交、派发领取、期限检查与恢复 |
| src/store.ts | SQLite 与内存适配器，状态、消息、操作意图及回执一起保存 |
| src/runner.ts | 提交后执行外部操作，将结果转为受校验事件 |
| src/model-adapter.ts | 第三方模型 HTTP 调用、结构化输出与技能搜索循环 |
| src/input-intent.ts | 输入意图 Zod 契约、确定性快速路径、解析策略与引用校验 |
| src/web-tools.ts | Cloudflare Agents SDK 网页搜索、抓取、Markdown 转换与分页 |
| src/model-config.ts | 模型分配、固定执行配置与恢复兼容检查 |
| src/model-env.ts | 自动加载 .env、模型默认值与成员覆盖项 |
| src/web/ | 群聊 HTTP 接口、执行宿主、持久执行日志和前后端契约 |
| web/ | React/Base UI 群聊、点名补全和成员执行详情 |
| scripts/dev.mjs、scripts/web.ts | 本地开发和生产服务入口 |
| .env.example | 模型服务、密钥和各 Bot 模型的配置示例 |
| src/types.ts | 任务、消息、协助、黑板、预算、事件与配置契约 |
| team.config.ts | 示例角色、工具权限与有限额度 |
| features/ | 原始中文 Gherkin 基线，未修改需求以迁就实现 |
| tests/ | 状态回归、故障恢复、Gherkin 步骤绑定与验收门禁 |
| scripts/spec-coverage.ts | 区分回归关联、原场景直接通过和待绑定范围 |

## 状态模型

Web 宿主使用文件数据库时默认开启 Pi Durable，负责持久派发和唤醒。业务状态仍由 XState 持有，费用属于只读观测。参见[持久派发、恢复和费用](docs/state-diagrams.md#持久派发恢复和费用)及[逐项核查](docs/requirements/durable-and-cost.md)。

[协作工作区的阅读与交付](docs/state-diagrams.md#协作工作区的阅读与交付)覆盖草稿归属、待处理事项、分工进度、核检续修、成稿阅读和费用展示（BT_U23–U44）。[调研与验收依据](docs/requirements/workspace-interactions.md)

负责人可根据已保存的输入在执行中开启分片，归并结果随后交回原负责人。阶段的成果版本、失败和交接可恢复。见[负责人执行中的阶段分工](docs/state-diagrams.md#负责人执行中的阶段分工)（BT_Q72–BT_Q79）。

并行工作命中当前任务的人工授权门时，原工具调用等待明确决定并沿用原身份重新准入。见[宿主授权期间的工具准入](docs/implementation/host-approval-gates.md#已领取分片的工具准入等待)。

成员可读取自己取得或明确分配的执行证据。翻页只为首次取得且未随任务交接的页计费。重复读取与过界游标使用已保存的进度，连续无进展时以已有材料收尾。见[执行证据分页](docs/state-diagrams.md#执行证据分页与收尾)。后继工作接收已有正文和范围，可由宿主选择下一处未读位置。见[已保存证据的续读位置](docs/state-diagrams.md#已保存证据的续读位置)。沿同一网址和格式请求后续网页偏移时，优先使用已授权的完整快照。重新请求第一页会再次联网。网页请求 ID 在唯一指向当前已授权的保存回执时也可用于查读。见[网页证据回执的查读身份](docs/requirements/evidence-operation-alias.md#查读意图处理图)。宿主根据已提交的任务责任调度。重复读取已核实的同一只读来源使用原始回执。见[宿主唤醒与重复采集](docs/state-diagrams.md#宿主唤醒与重复采集)。

群聊可在主笔交付时发布正文和文件，并依据已保存的结果生成[执行摘要](docs/state-diagrams.md#交付完成与执行摘要)。启用协作成稿核检时，主笔采用成员材料后提交的成稿先进入核检。群聊保留协助状态和重试入口，分工原文、结果和中间文件保存在任务详情（BT_F96–F101）。执行摘要路径的严重问题随交付写入群聊消息（BT_F88–F94）。

发布前，系统按[普通交付的文件清单](docs/state-diagrams.md#普通交付的文件清单)逐项核对当前目标的附件要求。同句多个指令、同一指令列出的多个文件名或格式都参与核对。带引号的文件名作为整体，引用的指令不生效。澄清受众保留原要求，明确取消后只核对新增的文本要求。后继工作可复用已结算的命令交付文件。缺少文件时群聊以部分交付状态提供已有成果，并在执行摘要中说明缺口（BT_A75–A77）。

独立分片的工具参数修正失败后，可用已取得的材料完成一次有界续办。见[模型请求的上下文与工具修正](docs/state-diagrams.md#模型请求的上下文与工具修正)（BT_M70–M72）。网页工具重选用尽时，已核实的当前分片材料和明确缺口可一并参与归并。见[分片工具重选耗尽的状态机结算](docs/implementation/partition-tool-recovery.md)（BT_Y260–Y262）。

模型根据调用目的和回执决定修参、换工具或收尾。负责人明确报告未完成时，任务保留已取得的材料，并按现有额度安排有限协调。见[工具调用后的决策](docs/state-diagrams.md#工具调用后的决策)（BT_L168–BT_L173）。

主笔开工时收到当前交付的验收标准。分片按各自负责的标准和预期产物交回材料。主笔合稿后，检查员沿用该次提交的标准独立核检。若仅摘要变动，检查员可直接对照摘要和定稿事实。验收见[目标与分工](docs/requirements/goal-aligned-handoffs.md)及[模型交接](docs/state-diagrams.md#围绕最终交付的模型交接)。

分层摘要在宿主结算后继续推进，网页重选耗尽时带着已有成果衔接，检查员可在原检查补齐真实凭证，定时进展检查保留可领取的有效工作。验收条目见[正向推进](docs/requirements/forward-workflow.md)及[状态细图](docs/state-diagrams.md)。

协调员未完成报告在群时间线和消息详情中保持普通正文，链接仍可打开；缩短长消息时不得把标题标记和后续正文折成一条一级标题。用户和成员有意写下的标题仍按 Markdown 渲染。沿用冻结报告的既有结束转移，见[简短结果与产物发布](docs/state-diagrams.md#简短结果与产物发布)和[网页交互](docs/state-diagrams.md#网页交互)（BT_U22）。


子 Agent 直接交付，不再使用[分片补救申报](docs/implementation/remove-map-recovery.md)：成功或部分成功按原样汇总，失败的正文和文件为空；负责人走普通交付流程，不再逐片申报、匹配来源或登记补救证明。BT_Q36–Q49 覆盖新行为；恢复旧任务时丢弃已移除协议。

宿主根据当前目标和已核实的凭证，为负责人提供必需来源覆盖摘要。可追溯的公网跳转保留入口与实际来源，取得的片段可供查阅，完整覆盖仍核对适用的版本和本轮要求（BT_L160–L162、BT_L191–L192）。[来源覆盖上下文](docs/state-diagrams.md#必需来源的模型上下文)

协作成稿的核检绑定候选版本。核检退回稿件时，主笔收到该版本逐项的理由和引用。主笔给检查员的说明随本版核检工作保存；群聊显示面向读者的摘要，正文与交付附件按核准版本发布。自动修订可按核检指定的正文、摘要或附件局部修改。未定位时保留完整交付协议。连续同类错误达到三次或单次修订累计五次时停止自动纠错，未核准的稿件留在后台。自动返工后仍有问题，用户可点“继续执行”，让主笔依据最新意见修订。只有技术故障、未判明稿件问题时，继续执行会在剩余额度内复核原稿。见[协作成稿的发布核检](docs/state-diagrams.md#协作成稿的发布核检bt_f96bt_f105)（BT_F115–F116）。其他任务可沿用执行摘要。已排程的建议性核检沿用其协议，见[交付完成与核检结果](docs/state-diagrams.md#交付完成与核检结果)（BT_F85–F87）。

模型返回不可自动重试的 400、403 等错误时，负责人和分片进入[模型服务错误门](docs/implementation/model-service-error.md)，可明确选择跳过或停止。历史核检遇到同类错误时发布已有候选并保存脱敏错误。BT_Y168–Y172、BT_F85–F87。

模型传输暂时失败后，当前工作按[网络等待和续办](docs/state-diagrams.md#模型网络等待和续办)从保存位置补试。并行分片按网关路径错峰恢复。自动补试用尽后，用户可按已有成果交付或停止，有剩余处理时间和额度时可继续补试（BT_L193–L201）。

归档会话删除采用[强制删除](docs/implementation/force-archived-deletion.md)：直接提交数据删除并释放所属锁，立即移除列表项；运行文件由同一个持久作业后台清理与自动重试，无需确认或核对旧操作。状态转移见[强制删除细图](docs/state-diagrams.md#归档会话强制删除)。BT_Y162–Y167 覆盖该行为，替代旧删除流程中的人类核对要求。

共享资源被旧任务未决执行占用时，当前会话显示实际阻塞来源与原操作核对入口；未领取命令不计为有效执行，窗口到期等待续窗时仍保留实际旧操作核对入口，核对后仍沿用精确宿主授权。协调者每次请求读取所有会话的最新执行、资源与等待视图；归档删除直接移除目标，后台清理不会占住会话列表。见[跨会话资源等待](docs/state-diagrams.md#跨会话资源等待)（BT_Y114–BT_Y120）。

获准成员每轮读取渐进式工具上下文；完整条目经 `discoverHost` 召回后进入后续请求，可直接选择宿主工具后请求具体调用授权。后台共享快照刷新与模型读取分离，观察版本不改变执行契约；选中条目变化先重选，批准后的程序和环境仍执行精确核验。见[统一工具上下文与目录快照](docs/state-diagrams.md#统一工具上下文与目录快照)（BT_Y121–BT_Y130）、[工具发现规划](docs/requirements/tool-discovery-planning.md)（KEJ-115 / BT_Y173–Y175）。

应用启动时扫描宿主全局技能。输入理解和可选择技能的成员在任务前缀中看到全部名称与描述。任务固定目录代次，成员可通过统一入口选择说明或已注册脚本。见[目录与 gateway 约定](docs/requirements/resident-skill-gateway.md)。

输入理解和首次负责人规划同时召回沙箱工具、宿主技能和宿主 CLI。三路共用 10 秒等待预算，齐备时立即继续，到期时使用已取得的候选。候选用于规划。注册的宿主文档读取器可通过路径、文件指纹和任务目标核验后直接运行。见[三路工具发现](docs/requirements/intent-tool-discovery.md)和[宿主只读规则](docs/requirements/verified-host-reads.md)。

离线 Clidex 快照补充两种环境中已核对安装归属的 CLI 用途。模型可用 `system.describeCli` 按实际命令和环境读取有限用法示例与来源。见[离线 CLI 资料](docs/requirements/clidex-cli-catalog.md)（BT_Y232–BT_Y235）。

管理员可通过 `SQUAD_PRIVATE_CLI_USAGE_FILE` 补充当前安装的私有 CLI 用法。查询按指定环境采用公共、私有或本机资料，宿主专属命令会提示应使用宿主环境。见[私有 CLI 用法与查询路由](docs/requirements/private-cli-usage.md)（BT_Y236–BT_Y241）。

完整工具目录与已结算 CLI 诊断的原权限和持久限次边界见[工具推荐与失败纠正](docs/state-diagrams.md#工具推荐与失败纠正kej-112)。上下文读取不产生 I/O；相同 CLI 两次可诊断失败后由本地请求守卫拒绝第三次，恢复沿用持久化操作记录。

下游一次接收完整报告和冻结来源，在当前工作直接补救；原增量重审已移除，见[单向交付](docs/state-diagrams.md#上下游最新结论)。

同任务已核实的能力元数据及确定的沙箱不可用事实可供后续成员复用，独立来源优先用满总分片容量；见[任务能力事实与充分分片](docs/state-diagrams.md#任务能力事实与充分分片kej-110)（BT_L113–L116、BT_Q34–Q35），原权限、版本与并发边界保持有效。

同任务成员可复用已结算的 CLI 调用经验，边界见[调用经验投影](docs/state-diagrams.md#同任务-cli-调用经验投影)（BT_L109–L110）；实际执行仍须独立领取和授权。

可选引用不触发二次审核。结构化检查结果不合规时，检查员沿用当前候选和材料，根据最新字段诊断重写，直至通过校验或触及任务的权限、期限和额度边界。BT_F60–F62 验收正常采用下游结论及停止后的隔离。

KEJ-107／108 的 [17 项组合验证索引](docs/formal-verification.md#kej-107108-组合覆盖)覆盖本地效果恢复、宿主续办、工程检查、预算、输入与讨论，以及交付、评审、授权、来源、网页和宿主接线。[组合状态图](docs/state-diagrams.md#kej-107108-组合验证补充)区分真实 XState、任务上下文、宿主流程和 UI 投影，不把验证抽象画成新增产品节点。

模型成功响应的实际字节读取上限沿用既有失败、停止和检查结算路径，见[成功响应资源边界](docs/state-diagrams.md#模型成功响应资源边界bt_m46bt_m49)（BT_M46–M49）；无需新增任务状态。

未指定输出额度时每个模型请求 384000 token。非流式补全的响应头和响应体时限默认 2147483647 毫秒，避免 Node fetch 在 300 秒默认响应头时限处掐断长生成；工作期限、用户停止和协议校验仍沿用原路径。见[非流式传输时限](docs/state-diagrams.md#非流式传输时限)（BT_Y176–Y179）。

已落库的更早工具结果在组请求时改成回执索引卡，最近一条保留有界原文。获准的旧命令和工作区正文随请求按容量附上。目录发现和技能目录在检查点里只保存操作号。当前候选、固定来源和检查材料不参与替换。见[回执投影](docs/state-diagrams.md#回执投影)（BT_M60–M65）。

CLI 外部效果后的真实宿主终止沿用已领取操作 → uncertain → 可信核对或持久回执续办的既有路径；BT_L06 的进程屏障、重复恢复和停止边界见[效果后宿主崩溃](docs/state-diagrams.md#效果后宿主崩溃kej-103)。该依赖接线验证不增加状态或调度权限。

[SQLite 进程丢失边界](docs/state-diagrams.md#sqlite-写事务的进程丢失边界kej-104)以真实写事务验证报告结果和本地领取的快照、回执及工作区租约原子性；沿用既有 XState 转移，不新增生命周期。

网页原契约 BT_U01/U02/U03/U09 的真实浏览器绑定及复验边界见[网页原契约验收](docs/state-diagrams.md#网页原契约的浏览器验收)。只投影既有业务状态，不增加业务调度。

讨论取消后的恢复沿用父任务的事务上下文，区分可退休的旧安全模型工作与必须核对的物理效果；恢复及可信效果结算不能重新排队已废弃轮次，结束任务清理后须由用户继续，见[讨论取消与恢复](docs/state-diagrams.md#讨论取消与恢复kej-106)。

[MapReduce 分片容量](docs/state-diagrams.md#mapreduce-分片容量kej-99)让输入理解与派发共用总分片与额度上限。[独立分片队列](docs/state-diagrams.md#独立分片队列bt_q27bt_q33)支持八片由四名成员轮转处理，每片保留身份、尝试和结果。排队遵守任务及修复窗口，单次执行期限从领取起算。放不进一页的当前文章改由[分层摘要](docs/state-diagrams.md#分层摘要)沿同一容量和队列逐层收成一条顶层摘要，方案师请求只带这条摘要及其直接来源索引（BT_Q50–BT_Q54）。八份文档的一次归并不改道。

[分片读取前提与延迟补试](docs/state-diagrams.md#分片读取前提与延迟补试kej-118)按可信读取路径协调语雀设备授权与 Web 限流，其他读取路径可以继续运行（BT_L206–BT_L212、BT_Y269–BT_Y270）。

[长期执行经验](docs/state-diagrams.md#长期执行经验)在同会话保存失败观察、可信读取路线和已发布分片。已确认适用的路线先在一个分片验证，可信反证只影响对应范围。固定正文版本和提取要求匹配时，已完成的分片可直接进入交接。

启用模型输入理解时，普通新任务在同一次解析中提炼最终目标、生成指导性 OKR 并决定分工。用户可继续发消息修订关键结果；交付使用原有判据。见[输入意图解析](docs/state-diagrams.md#输入意图解析)（BT_I25–BT_I29）。

输入理解在同一次请求内记录用户意图、分工选择及其依据。用户明确要求多名成员共同完成时，保留协作要求，并在工作可独立开展且容量允许时按共同条件分片。多人旅行草案的分工提示要求共享候选路线和住宿晚数，主笔在正式交付和证据收尾时使用同一份成稿核对指引。未要求协作、可以用清晰假设和少量查证起草的开放式计划可交给主笔。聊天框和澄清卡的有效答复按同一规则重新判断分工，宿主在派发时复核资源。[分片选择与容量](docs/state-diagrams.md#mapreduce-分片容量kej-99)（BT_Q62、BT_Q66–Q70、BT_L127）。

输入理解以每项取证能否开始为依据判断独立性。分片各自负责具体证据，依赖多份材料的最终取舍留给主笔。存在顺序依赖时保留各步及其输入。缺少判定规则且可以先推进时，记录条件性结论。结构化参与者保留用户直接指派的名称和角色称谓，意图明细与分工选择分别记录。[输入意图解析](docs/state-diagrams.md#输入意图解析)（BT_I31、BT_I32、BT_Q71）。

[跨任务产物引用](docs/state-diagrams.md#跨任务产物引用kej-98)按完整文件名固定成功交付的单份 Markdown 原文。用户可以按明确文件名修订文档，也可以说「从上一轮 `月报.md` 提炼业务进展」。两种请求沿用相同的来源选择和任务阶段，提炼范围及交付格式以当前请求为准。

[普通交付的文件清单](docs/state-diagrams.md#普通交付的文件清单)只选本轮有效产物。历史文件继续作为来源。如果缺少用户要求的文件，群消息会随结果说明缺口。

获准成员的命令在结算时保存实际生成的文件。协助答复把已保存的产物交给负责人，只有标准输出时可以用正文继续。见[命令产物的交接](docs/state-diagrams.md#命令产物的交接)（BT_A78–A79）。

宿主能力发现复用本地子操作的保存、领取、结果与停止边界，见[能力发现状态约束](docs/state-diagrams.md#宿主能力发现)。它不新增业务阶段，也不授予命令或 MCP 权限。

按用途或域名检索可信 CLI 目录与本地技能的分页边界见[命令目录与技能检索](docs/state-diagrams.md#命令目录与技能检索kej-109)。目录帮助参数和环境要求只是资料，执行仍由原 `runCli` 意图及批准控制。

技能资料读取的交付证据沿用现有 `LOCAL_RESULT → DELIVER → checking` 路径。检查只在需要时按固定引用查读已结算证据，分页、失败或旧目标读取不能冒充完整资料。公开信息建议中可选细节的续页、主笔收尾时的交付核对和检查材料见[模型请求的上下文与工具修正](docs/state-diagrams.md#模型请求的上下文与工具修正)。

普通自动分片材料较大且有并行余量时，现有队列在原分片结算后安排一层组内归并。主笔收到组成果、要求和原始引用，负责最终交付。见[主笔树形归并](docs/state-diagrams.md#主笔树形归并)（BT_Q58–BT_Q61）。

协调意图保存当前负责人，协助对象必须为其他已配置成员；无效对象先走既有模型输出修正，最终拒绝或修正耗尽时保存中文等待原因并发送通知，后续命令回执不会代替该原因。场景与边界见[协调决策校验与等待原因](docs/state-diagrams.md#协调决策校验与等待原因)。

协调派发可通过 `refs` 把选定的已保存回执交给协助者。成员在已有权限内查读正文。见[协调派发的回执引用](docs/requirements/evidence-continuation.md#协调派发的回执引用)（BT_L61、BT_L177）。

调试面板的状态图使用中文阶段、可展开的事件与条件分支，以及当次诊断证据中的执行路径。阶段概览只画局部跨状态连线；全局转移、内部更新和空处理保留独立规则入口，所选步骤包含真实自动微步。详见[调试图投影边界](docs/state-diagrams.md#调试图的结构与所选步骤)。

任务根 actor 统一管理阶段、预算和结果交接，每次领取的执行请求使用独立子 actor；父子快照在同一事务提交。BT_N06–BT_N15 的边界、执行状态与恢复协议见[多 actor 设计](docs/task-actors.md)；前一轮模块拆分与 BT_N01–BT_N05 冻结业务基线见[重构记录](docs/task-machine-refactor.md)。

KEJ-113/114 的持续推进与安全删除按[监督、凭证和删除模型](docs/state-diagrams.md#持续推进与安全删除kej-113114)实现：任务保留八阶段，固定处理窗口、人类门、冻结交付和独立清理责任由对应所有者保存；删除拥有独立持久生命周期，网页与任务记录在内存和文件模式下使用同一数据库。各模块文档分别记录真实模型、执行接线和验收范围。

有效的修复协调决定建立新工作或保存人类门时结算本次修复时限。后继工作受原任务硬期限约束，同一工作的可信续接仍受原修复截止时间约束。见[修复与续办细图](docs/state-diagrams.md#明确续办与工作期限)（BT_Y113、BT_Y202、BT_Y263）。

实际执行结果与有限保证范围见[KEJ-113/114 验证记录](docs/implementation/kej-113-114-verification.md)。

所有默认模型工作共用[Agent行为规范](docs/implementation/shared-agent-behavior.md)，在原角色、能力和输出协议内约束证据、完成声明、纠错与推进。规范接入复用原状态事件；[流程与验证边界](docs/state-diagrams.md#共享-agent-行为规范)区分提示注入、宿主强制边界与真实模型效果。

模型调用以每次请求至少 80% 的输入 token 命中供应商前缀缓存为目标。运行 `node --import tsx scripts/execution-measurement.ts <任务ID> [数据库]`，在各次运行的 `usage.promptCache` 查看逐次计数、比例和达标结果。首次冷读计入结果，缺少有效计数时标记为未知。机制和计量口径见[执行测量](docs/state-diagrams.md#执行测量)。

宿主命令的批准令牌过期后，原命令丧失执行资格。未答复的权限请求保持可见，直到收到明确决定或同一工作已转入后续操作。迟到决定只适用于原命令，见[授权门模型](docs/implementation/host-approval-gates.md)（BT_Y204）。

可信效果核对后的协调续办接续原负责人检查点，保留原操作回执、身份和执行时间，不重放已结算命令；恢复交叉边界见 BT_Y113 及[恢复细图](docs/implementation/kej-113-task-resilience.md)。

监督协调在修复期限内提交有效的成员接手决定后，接手成员按正常工作时限执行并向主笔交接，仍受原任务硬期限约束。见 BT_Y202 和[固定处理窗口与有限修复](docs/implementation/kej-113-task-resilience.md#固定处理窗口与有限修复)。

明确继续和宿主续办按新工作的时限派发，沿用原任务硬期限与已用额度。任务硬期限到期后，可通过网页授权新窗口再继续。见[明确续办与工作期限](docs/state-diagrams.md#明确续办与工作期限)（BT_Y203）。

用户[继续任务并增加普通额度](docs/state-diagrams.md#继续时增加普通额度)时，增额最高保存为最大安全整数，累计消费保留。

当旧工具在窗口到期时仍有效果未决，失败通知与监督均保留原工作的清理责任。冲突资源在可信回执结算后释放。见[固定处理窗口与独立清理](docs/state-diagrams.md#固定处理窗口与独立清理)（BT_Y206）。

设计遵循 [XState 八条原则](docs/xstate-design.md)：按状态所有者和生命周期划分，区分真实机器、上下文生命周期、执行流程与 UI 投影。以下两图合起来展示 `src/task.machine.ts` 的九个真实状态与选定路径，完整公共规则见表，细节见[分层索引](docs/state-diagrams.md)。

成功路径（解析和协助按需发生）：

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> running: always [可立即开始]
    queued --> running: START_QUEUED [取得工作位且成员可用] / 开始窗口与执行意图
    running --> interpreting: always [analysisReady] / beginInterpretation
    interpreting --> running: INTERPRETATION_RESULT [valid且无需澄清] / apply
    running --> waitingAssistance: HELP [valid] / apply
    waitingAssistance --> running: HELP_RESULT [valid且不继续评审] / apply
    running --> ended: DELIVER [有效候选且采用执行摘要] / 发布原交付并保存摘要
    running --> checking: DELIVER [有效候选且需要核检] / 保存绑定候选及证据的检查意图
    checking --> checking: BEGIN_READ_FINALIZATION [工具请求无法修正] / 固定本次核检的只读收尾
    checking --> running: CHECK_RESULT [协作核检有可修订结论且有余量] / 保存意见，安排主笔修订
    checking --> ended: CHECK_RESULT [收尾仅余取证缺口且需发布核准] / 保留原稿及逐项结论
    checking --> ended: CHECK_RESULT [可交付的合法结论] / 发布成稿并说明已知缺口
```

控制路径（与上图为同一个 taskMachine，不是另一台机器或父状态）：

```mermaid
stateDiagram-v2
    running --> coordinating: BLOCKED [canCoordinate] / apply
    coordinating --> running: COORDINATE [decisionRun] / apply
    coordinating --> waitingHuman: COORDINATE [decisionAsk] / apply
    queued --> waitingHuman: START_QUEUED [取得工作位且指定成员不可用] / 保存恢复门
    waitingHuman --> waitingHuman: RECORD_RESULT [同轮评审等待模型故障决定] / 保存有效意见
    waitingHuman --> running: CONTINUE [valid] / apply
    queued --> stopping: STOP [valid] / 取消等待中的委托
    running --> stopping: STOP [valid] / apply
    stopping --> ended: always [stoppedSettled] / stopped
    ended --> running: CONTINUE [valid] / apply
```

`coordinating`、`stopping` 是控制阶段。`ended` 是可继续的业务状态，结果由 `outcome = complete | partial | failed | stopped` 表示，不是 XState `final`。图中箭头表示选定的显式转移；同次事件后的自动微步可能继续进入解析或评审组织，不能把中间目标当作最终快照。

| 公共规则 | 当前模型的语义 |
| --- | --- |
| STOP | 根级 `[valid] → stopping` 保存取消意图；`stopping`、`ended` 的局部 STOP 为空处理。只有无在途及未知操作才经 `stoppedSettled` 结束 |
| USER_INPUT / HUMAN_DECISION | 先保存输入，安全边界才应用；根级 `always` 按 `analysisReady → inputsReady` 顺序处理；复杂输入优先解析 |
| 评审要求替换 | 立即撤销旧轮未领取工作；已开始的工作先结算，安全边界按最新要求组织 |
| CLAIM / WORK_FAILED | 优先检查当前状态的分支，未命中才回退根级讨论或取消分支；已提交意图才可执行，失败按重试、未知结果或等待用户分支处理 |
| EXHAUSTED | `[valid] → ended`，保留真实结果与已用预算，不承诺额度外的汇总或重试 |
| RECOVER | 配置、成员、权限、模型、版本和未决物理操作均须核对；安全恢复保留当前阶段，否则转 `waitingHuman`；`ended` 使用其局部恢复规则 |
| LOCAL_REQUEST / LOCAL_RESULT / LOCAL_RECONCILE | 新命令声明交付文件时，领取前核对其路径是否可登记。可信且已结算的当前结果可按父工作种类恢复阶段或登记文件；旧目标和停止任务只结算旧操作 |
| REQUEST_HOST_RETRY | 活动任务在同一 epoch 登记固定续办。已正常结束的任务首次续办时进入 running。仅安全边界可固定批次并生成首条本地操作 |
| HOST_RETRY_RECONCILE | 定时检查唤醒任务模型，按已保存的负责人工作与执行事实解除旧批次阻塞。恢复和普通事件也触发同一自动转移；可继续的待办仍经原安全边界 |
| RETRY_ASSISTANCE | 先尝试消费已保存有效结果，否则创建关联旧尝试的新记录；分支目标由评审队列和真实守卫决定，不重置预算 |
| 无效、重复或迟到事件 | 按权限、身份、fence、期限及回执守卫拒绝或只结算自身，不推进新目标；局部无条件处理会遮蔽同名根事件 |

每个持久化任务由 `TeamEngine` 以纯转换和事务推进，`WorkRunner` 领取后才执行外部 I/O。评审、讨论、协助、输入和本地子操作保存在 context 中，仍由任务机器统一拥有；图的拆分不表示它们已经成为独立 actor。

| 关心的问题 | 详细模型与验收范围 |
| --- | --- |
| 服务恢复、启动失败与幂等关闭 | [服务生命周期](docs/state-diagrams.md#显式服务生命周期bt_k08bt_k09)：独立宿主 XState，BT_K03–K09 |
| 输入、协助、评审、后台讨论、交付 | [任务上下文](docs/state-diagrams.md#任务拥有的上下文生命周期)：BT_I、BT_H、BT_G01–G14、BT_G23–G29、BT_T、BT_A01–A11 |
| 当前交付、文档修订与历史报告 | [候选版本与当前交付](docs/state-diagrams.md#候选版本与当前交付)，BT_A22–BT_A26 |
| 当前候选与下游直接补救 | [交付验收](docs/state-diagrams.md#候选预检与独立验收)，BT_F03–F04、BT_F07–F08、BT_F10–F11、BT_F14–F21 |
| 完整材料、全部要求与单次下游交付 | [增量交付复核](docs/state-diagrams.md#增量交付复核bt_f65bt_f70)，BT_F65–BT_F70、BT_F83 |
| 下游直接补救与缺口交付 | [自适应交付修订](docs/state-diagrams.md#自适应交付修订kej-110)，BT_F77–BT_F81 |
| 核检工具纠错与已有材料收尾 | [模型请求的上下文与工具修正](docs/state-diagrams.md#模型请求的上下文与工具修正)，BT_F106–BT_F109 |
| 主工作区文件交给核检副本 | [共享工具经验观察流](docs/state-diagrams.md#共享工具经验观察流)，BT_Y271 |
| 独立工作首次查读交接正文 | [独立工作副本的首次正文查读](docs/state-diagrams.md#独立工作副本的首次正文查读)，BT_L220 |
| 成员复用能力事实与充分分片 | [任务能力事实与充分分片](docs/state-diagrams.md#任务能力事实与充分分片kej-110)，BT_L113–BT_L116、BT_Q34–BT_Q35 |
| 文档工作项的原始来源与状态预检 | [文档工作项来源预检](docs/state-diagrams.md#文档工作项来源预检kej-110)，BT_F71–BT_F76、BT_F82 |
| 意图领取、工具、结构化回包、格式修正和宿主操作 | [执行与适配器](docs/state-diagrams.md#执行与适配器边界)、[模型请求的结构契约](docs/state-diagrams.md#模型请求的结构契约)和[字段诊断](docs/state-diagrams.md#模型输出格式修正)（BT_M、BT_W、BT_L、BT_I30） |
| 技能搜索错误回执与依赖恢复 | [工具调用后的决策](docs/state-diagrams.md#工具调用后的决策)，BT_Y65、BT_Y66、BT_L173 |
| 任务内证据查读、刷新与历史观测 | [任务级证据读取](docs/state-diagrams.md#任务级证据读取)：BT_L38–BT_L43 |
| 只读取证进度、一次收尾和模型传输时限 | [执行证据分页与收尾](docs/state-diagrams.md#只读取证进度与一次收尾)（BT_L134–BT_L140、BT_L178、BT_L180–BT_L185） |
| 已读正文的请求投影 | [已保存正文的请求投影](docs/state-diagrams.md#已保存正文的请求投影)（BT_L203–BT_L205、BT_L216–BT_L218） |
| 通用工具循环、真正进展和单次收尾 | [通用工具循环与单次收尾](docs/state-diagrams.md#通用工具循环与单次收尾)（BT_L141–BT_L147、BT_L202） |
| 网页失败回执与工具进展 | [网页回执的工具进展判定](docs/state-diagrams.md#网页回执的工具进展判定)（BT_L163） |
| 网页配额和网关的分片等待 | [网页读取路径](docs/state-diagrams.md#网页配额和网关的分片等待)（BT_L210） |
| 长快照分页与命令回执的截断状态 | [已保存证据的续读位置](docs/state-diagrams.md#已保存证据的续读位置)（BT_L186、BT_L187） |
| 从已核实来源保存原文产物 | [从原文回执保存产物](docs/state-diagrams.md#从原文回执保存产物)（BT_L151–BT_L153） |
| 私有 CLI 用法发布和环境查询 | [私有 CLI 用法与查询路由](docs/state-diagrams.md#私有-cli-用法与查询路由)（BT_Y236–BT_Y241、BT_L157–BT_L159） |
| 核验只读宿主 CLI、按次和会话审批、拒绝与恢复 | [宿主命令授权](docs/state-diagrams.md#宿主命令按次授权)（BT_L23–BT_L30、BT_L35–BT_L37、BT_L132–BT_L133、BT_L219；核检匹配宿主路由后的原操作） |
| 沙箱失败后的主动申请、用户续办和遗留批次恢复 | [失败命令的宿主续办](docs/state-diagrams.md#失败命令的宿主续办)（BT_L31–BT_L34、BT_L45–BT_L55、BT_Y264–BT_Y265） |
| 成功交付后收起输入区的失败提示 | [沙箱失败提示](docs/state-diagrams.md#沙箱失败提示)（BT_L59） |
| 模型请求、实际本地执行与耗时 | [执行测量](docs/state-diagrams.md#执行测量)：BT_Z01–BT_Z05；原业务状态不变 |
| 工具与交付协议升级及旧任务续办 | [任务快照协议与回退](docs/state-diagrams.md#任务快照协议与回退)：BT_A27–BT_A28 |
| 群历史、可信路由、归档 | [房间与命令](docs/state-diagrams.md#房间与可信命令)、[同群独立委托](docs/state-diagrams.md#同群独立委托)：BT_R、BT_G15–G22；归档不打断在途任务 |
| 草稿、详情、导出、布局、调试与 Inspector | [网页与观察](docs/state-diagrams.md#网页与观察)：BT_U、BT_P、BT_A12–A21、BT_V；UI 仅读取快照或提交可信命令 |

调试默认关闭；`npm run dev` 默认开启，或使用 `SQUAD_DEBUG=1 npm start`。宿主允许后从顶栏或 `?debug=1` 打开，本地运行视图和沙箱复用真实机器，不能向真实任务写入任意事件。官方 Inspector 在独立标签页打开，需要的托管认证仍在 Stately 完成；详见[观察通道](docs/state-diagrams.md#官方-inspector-观察通道)及[验收记录](docs/inspector-verification.md)。

浏览器验收先 `npm run build`，再 `npm run test:debug-browser`；可用 `SQUAD_PLAYWRIGHT_MODULE`、`SQUAD_CHROMIUM` 指定依赖，`SQUAD_VERIFY_INSPECTOR=1` 加验官方协议。脚本使用独立数据库和模型 HTTP 夹具，完整退出且报告为 verified、清理项全为 true 才算通过；登录后的托管绘图单独报告。静态字号、颜色与几何约定见[样式规范](docs/ui-style.md)，不列为业务状态。

本机可用 `node --import tsx scripts/execution-measurement.ts <task-id> [database]` 读取指定任务的结构化执行记录。对照试验可用 `SQUAD_MEASUREMENT_DATASET` 标记资料快照。报告按服务运行分组，列出模型传输、命令准备、人工决定及子进程时长，并单列工作阶段和综合等待。只有已配对的同运行端点进入观测并集，报告保留缺失端点和未分类时长。记录可由证据读取追溯原操作，并按续办请求、候选版本和验收项核对已提交结果。

## 接入接口

默认向负责人、协助成员和后台促进者提供 `find skills` 技能搜索，配置入口为 `team.config.ts` 的 `skillSearch.enabled`，省略时也默认开启。适配器从工作输入的 `capabilities.findSkills` 发现能力，通过 `await scope.findSkills('react testing')` 搜索，返回技能名称、来源、安装量及链接。每次搜索额外消耗一次普通额度，并沿用当前任务的轮次、停止和取消控制。搜索失败会报错，不会伪装成零结果；找到技能后是否采用由任务上下文决定。

查询直接使用 Vercel Skills CLI 相同的 `https://skills.sh/api/search` 接口；当前实现提供搜索，不执行安装。内置模型适配器已通过结构化动作协议开放 `findSkills`，兼容不提供原生函数调用的服务。可在构造 `WorkRunner` 时通过第四参数注入搜索传输，供离线验证使用。

搜索结果的 `source` 支持 `owner/repo` 仓库和 `skills.volces.com` 这类域名，链接固定指向 skills.sh；名称、来源或安装量畸形时仍报错，不能把失败当成空结果。[上游 CLI 的搜索实现](https://github.com/vercel-labs/skills/blob/main/src/find.ts)同样接收来源字符串并返回 skills.sh 链接。

## 默认网页工具

`A`、`B` 和三个 Builder，以及后台促进者，默认都可使用 `web_search` / `web_fetch`。使用官方 `agents@0.30.0` 的 `agents/websearch`、`agents/webfetch` 接口，在现有 Node.js 宿主运行，无需部署 Worker，兼容各 Bot 独立配置的模型服务。完成检查不开放搜索，仍使用独立 checks 额度。

在 `.env` 填写同一组凭据：

```dotenv
CLOUDFLARE_ACCOUNT_ID=你的32位账号ID
CLOUDFLARE_API_TOKEN=你的API令牌
# 可选：省略时使用 default 网关和平台默认搜索提供商
# CLOUDFLARE_AI_GATEWAY_ID=default
# CLOUDFLARE_WEB_SEARCH_PROVIDER=ceramic
# CLOUDFLARE_WEB_SEARCH_BYOK_ALIAS=default
# SQUAD_WEB_TOOLS_ENABLED=false
```

搜索令牌需要目标账号的 **Workers AI: Read** 和 **AI Gateway: Read** 权限，网关需有搜索额度或已存储的提供商密钥。提供商支持 `ceramic`、`exa`、`linkup`。未填写凭据仍能启动和聊天；实际搜索或文档转换时会明确提示缺少配置。凭据仅从宿主环境读取，不进入持久任务配置或模型上下文。

每次 `web_search` / `web_fetch` 调用前会重载 `.env`：修改账号、令牌、网关、搜索提供商或 BYOK 别名后，下一次调用自动生效，无需重启或发送信号。删除、清空文件中的凭据或删除文件后，不会继续使用之前从文件加载的令牌；其他文件读取错误会明确报错。在途调用固定使用开始时的配置，避免抓取与转换使用不同账号。

启动时已设置的进程环境变量优先于文件；显式注入 `CloudflareWebToolsOptions.env` 时由注入方管理配置，不读取文件。模型服务地址、模型名称、成员分配与 `SQUAD_WEB_TOOLS_ENABLED` 仍属于启动配置，修改后需要重启。

- `web_search` 返回标题、来源 URL 与摘要，最多 5 条，每条摘要最多 600 字符。
- `web_fetch` 优先请求 Markdown，HTML/PDF 等文档经 Workers AI REST API 转换；Markdown、JSON、纯文本和 `raw` 文本读取无需 Cloudflare 凭据。每页最多 20,000 字符，按返回的 `nextOffset` 续读。
- 每次搜索或抓取各消耗 1 次 ordinary 额度，后续模型调用另计。默认单次工具超时 30 秒，抓取上限 5 MB、最多 5 次重定向；评审汇总保留额度、停止与版本隔离同样有效。
- 抓取沿用 SDK 的公共 URL 策略，拒绝私网 IP、localhost、URL 凭据、非 HTTP(S) 地址和不安全重定向。SDK 不通过 DNS 校验公共域名最终解析到的 IP；如部署在有敏感内网访问权的环境，应限制出口或通过 `CloudflareWebToolsOptions.allowedHosts` 限定站点。
- 工具返回资料不能授予任务调度权限，模型收到来源和不可信正文标记。群聊成员执行详情显示联网开始、结果与失败。不会绕过登录、执行页面 JavaScript 或操控浏览器。
- 恢复未完成的只读工作可能再次搜索、抓取或转换并产生费用，仍累计原有预算；已结算工作不重放，暂无跨调用页面缓存。

自定义适配器可调用 `scope.webSearch({ query }, signal)` 和 `scope.webFetch({ url, offset }, signal)`。两者返回 `{ output, text }`，其中 `output` 保留结构化来源和元数据，`text` 是 SDK 为模型整理的有界内容。内置模型适配器使用结构化 JSON 动作循环，无需供应商原生函数调用。`WorkRunner` 第五参数可以注入工具宿主用于验证；仅传输被替换，验收仍执行真实 SDK。

官方接口依据：[网页搜索](https://developers.cloudflare.com/agents/tools/web-search/)、[网页抓取](https://developers.cloudflare.com/agents/tools/web-fetch/)、[Markdown 转换 REST API](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/usage/rest-api/)。自动化验证使用受控 HTTP 响应，不代表真实账号的权限、余额和服务可用性已验证。

## 输入意图

意图识别使用 XState、SQLite、预算及执行回执，Zod 负责运行时验证。明确的点名、停止、继续和协助重试使用 TypeScript 规则；开启模型意图识别后，有足够额度且只发送普通消息的新任务、含关键结果修订的消息，以及带多个要求、条件、约束或含糊指代的输入进入模型解析。规则与模型结果都形成相同契约：输入动作、目标、约束、交付要求、验收标准、引用和澄清问题。模型结果只是对用户输入的解释，不能改写可信命令、指定负责人、扩大评审或授予工具权限。

解析复用 OpenAICompatibleAdapter 和普通预算，不添加模型 SDK 或第二套执行框架。默认使用促进者模型，可用 `INTENT_MODEL_*` 单独配置，继承与跨服务密钥隔离规则同其他角色。`SQUAD_INTENT_ANALYSIS_ENABLED=false` 关闭深度解析；未配置模型时保留规则规范化和原有离线执行方式。该策略按需调用，不保证规则能理解任意自然语言。

解析原文、状态、结果、epoch、goalVersion、请求次数和回执随任务快照保存。负责人、协助者和协调者接收解析意图和原始目标；验收检查接收原始输入和本轮生效的验收要求。引用只允许指向本次实际提供的消息、产物、黑板或任务；历史产物仍是参考资料。解析需要澄清或最终失败时暂停执行，用户补充或明确继续后才接续。真实模型的理解质量需要用实际输入另行评估。

初始请求或补充被识别为独立、只读的 map-reduce 任务时，解析可提出不同分片及归并要求；宿主按现有成员和剩余额度创建多个独立成员执行上下文，不创建永久成员或授予新权限。分片全部结算后才归并，并把原始结果交回原负责人。没有空闲成员或首轮总额度不足时整体降级；分片多于成员时排队处理。状态与异常边界见[并行分片生命周期](docs/state-diagrams.md#并行分片生命周期)，对应 BT_Q01–BT_Q06。

## 第三方模型配置

模型服务统一在项目根目录的 `.env` 中配置，启动时自动读取。成功响应按实际解压后的字节数计量。环境配置未指定上限时使用最大安全整数。直接构造 `ModelService` 且省略 `maxResponseBytes` 时，适配器使用 8 MiB。可通过 `MODEL_MAX_RESPONSE_BYTES` 设置正整数字节数，各角色也支持同后缀覆盖，例如 `CHECK_MODEL_MAX_RESPONSE_BYTES`。响应字节上限独立于 `maxTokens`。超限会取消读取、明确报错，并按失败结算。先复制示例文件：

```sh
cp .env.example .env
```

填写默认服务，以及需要单独指定模型的成员：

```dotenv
# 默认连接，所有未覆盖的字段使用这一组值。
MODEL_BASE_URL=https://your-provider.example/v1
MODEL_NAME=YOUR_DEFAULT_MODEL
MODEL_API_KEY=your-key
MODEL_JSON_MODE=true

# 5 个 Bot 可以各用不同模型。
A_MODEL_NAME=YOUR_PLANNER_MODEL
B_MODEL_NAME=YOUR_REVIEW_MODEL
BUILDER_1_MODEL_NAME=YOUR_BUILDER_1_MODEL
BUILDER_2_MODEL_NAME=YOUR_BUILDER_2_MODEL
BUILDER_3_MODEL_NAME=YOUR_BUILDER_3_MODEL

# Builder 3 使用另一家服务时，还需填写其地址及独立密钥。
BUILDER_3_MODEL_BASE_URL=https://another-provider.example/v1
BUILDER_3_MODEL_API_KEY=another-key

# 促进者可单独选择模型。CHECK_MODEL_* 对已有核检协议生效。
FACILITATOR_MODEL_NAME=YOUR_FACILITATOR_MODEL
CHECK_MODEL_NAME=YOUR_CHECK_MODEL
```

地址和模型 ID 均为占位示例，需替换为供应商实际值。`baseUrl` 对应的变量是 API 根地址，例如以 `/v1` 或 `/compatible-mode/v1` 结尾；适配器会拼接 `/chat/completions`。支持 OpenAI 兼容的 Chat Completions 服务，原生 Anthropic、Gemini 协议需另接适配器，或通过兼容网关访问。

默认前缀为 `MODEL`；成员前缀为 `A_MODEL`、`B_MODEL`、`BUILDER_1_MODEL`、`BUILDER_2_MODEL`、`BUILDER_3_MODEL`，后台前缀为 `FACILITATOR_MODEL`、`CHECK_MODEL`。每组都支持以下后缀：

| 后缀 | 示例 | 含义 |
| --- | --- | --- |
| `BASE_URL` | `A_MODEL_BASE_URL` | API 根地址 |
| `NAME` | `A_MODEL_NAME` | 真实模型 ID |
| `API_KEY` | `A_MODEL_API_KEY` | 该角色使用的密钥 |
| `NO_AUTH` | `MODEL_NO_AUTH=true` | 明确使用无鉴权服务 |
| `JSON_MODE` | `B_MODEL_JSON_MODE=false` | 是否发送 JSON 输出格式参数 |
| `TEMPERATURE` | `MODEL_TEMPERATURE=0.2` | 温度 |
| `MAX_TOKENS` | `MODEL_MAX_TOKENS=8192` | 单次输出 Token 上限；未设置时为 384000 |
| `MAX_RESPONSE_BYTES` | `CHECK_MODEL_MAX_RESPONSE_BYTES=8388608` | 成功响应实际解压后的字节上限。超限时取消读取并报告失败 |
| `CONTEXT_WINDOW_TOKENS` | `CHECK_MODEL_CONTEXT_WINDOW_TOKENS=131072` | 可选。完成检查发送固定材料前，按该模型上下文容量做保守预检 |
| `EXTRA_BODY` | `MODEL_EXTRA_BODY={"enable_thinking":false}` | 供应商扩展 JSON 参数 |

空白的成员配置继承默认值；完成检查未单独配置时，继承促进者的模型选择。同一地址可以共用默认密钥，修改为另一地址后必须设置对应角色的密钥，或明确设置该角色的 `NO_AUTH=true`，不会把默认服务的密钥转发到新地址。布尔项使用 `true` 或 `false`。

未设置 `MAX_TOKENS` 时，每个模型的输出额度都是 384000。实际请求保留原始模型 ID，因此 `deepseek-v4.1-flash` 与 `deepseek-ai/DeepSeek-V4.1-Flash` 都会带上这份额度。显式 `MAX_TOKENS` 优先；`EXTRA_BODY` 里的 `max_tokens` 或 `max_completion_tokens` 会代替自动 `max_tokens`。

非流式请求使用 `stream: false`。`MODEL_HEADERS_TIMEOUT_MS` 控制等待响应头的时长，非流式供应商可能在生成结束后才发送响应头。`MODEL_BODY_TIMEOUT_MS` 控制接收响应体时连续无数据的最长等待时间。`.env.example` 已填入等待响应头 300 秒、等待响应体数据 60 秒，可用于验证耗时约 110 秒的月报。部署时请按供应商实测耗时调整。两项各自未设置或留空时使用 2,147,483,647 毫秒。收尾综合沿用当前模型配置。更短的工作期限和用户停止仍可取消请求。

希望减少思考带来的延迟时，可显式设置 `MODEL_EXTRA_BODY={"enable_thinking":false}`，也支持各角色的同名后缀。默认不添加该参数；是否降低延迟、是否仍返回 reasoning 由提供商实现决定，不能据此保证完全关闭思考。

上下文容量只在同一地址和模型间继承。预检按 UTF-8 字节估算输入上界并预留输出空间，供应商仍按自身分词器执行实际容量限制。自建兼容网关需要关闭提示词自动截断。OpenRouter 检查使用具体模型 ID，并关闭上下文压缩。[OpenRouter 消息变换文档](https://openrouter.ai/docs/guides/features/message-transforms)

已有进程环境变量优先于 `.env`。修改文件后重启生效，不会热切换正在执行的任务。`.env` 和 `.env.*` 已被 Git 忽略，仓库仅提交 `.env.example`；任务快照仅保留密钥变量名，不保存密钥值。完全不配置模型时，离线测试和受控演示仍可运行。

配置完成后运行真实模型：

```sh
npm run model:run -- "为这个目标给出方案，必要时向核查员求助"
```

此命令每次新建一个演示群，将任务保存在 `team.sqlite`，支持 Ctrl+C 停止。缺少必需密钥时不会发送请求。它使用默认 Bot；网页使用相同模型配置与执行内核。宿主接入方式如下：

```typescript
const runner = new WorkRunner(engine, new OpenAICompatibleAdapter(config));
await runner.runOne(roomId, taskId);
```

首次模型请求使用领取工作时预留的额度；技能搜索和后续模型请求分别再扣一次额度。HTTP 408、429、5xx 和网络故障使用任务级有限重试；完整返回的 JSON 或角色协议错误先通过持久化的格式修正回路重新生成，共享现有 retries 额度。鉴权失败、供应商响应损坏、截断回答或修正无法继续时进入原有失败处理，不自动切换服务。操作超时覆盖模型、技能搜索及格式修正。模型和服务配置固定在任务操作上，恢复时发现服务或路由变化会暂停，避免静默换模型重放。

模型适配器支持文本交付、求助、促进者决策、完成检查和技能搜索。现有 `read`、`writeArtifact` 等通用工具由额外的 `WorkAdapter` 接入，不能把模型声称生成了文件当作已持久化的产物。

使用 OpenCode Go 时，适配器自动发送 `x-opencode-session` 和 `User-Agent: squad-bots/0.1.0`。网页以群聊作为稳定会话，CLI 以任务作为会话；协助、检查、重试及重启保持同一会话标识，无需在 `.env` 中额外填写请求头。缺少该标识时，OpenCode 会返回 HTTP 400 / `MissingSessionID`。HTTP 错误仅保存短错误代码和参数名，不持久化供应商的原始响应或回显内容。

```typescript
const engine = new TeamEngine(new SqliteStore('team.sqlite'), config);
const start = engine.submit('room1', {
  id: 'stable-user-request-id',
  text: '@A 形成方案并核实来源',
  mentions: ['A'],
  goal: {
    text: '形成方案',
    constraints: ['关键结论必须引用来源'],
    criteria: ['覆盖方案与恢复边界'],
    requiredArtifacts: 1,
  },
});
```

mentions 是编辑器实际点名得到的成员身份；不要从引用资料、工具文本或 Bot 普通发言中构造调度请求。群评审识别只读取直接用户提交，支持常见的中文/英文集体评审表达及实际点名评审；它不是通用的自然语言意图提取器。goal 和 intent 由上游界面或意图提取模块提供。send 是可信后端事件接口，不应直接向未经校验的客户端或模型开放。

宿主通过 WorkRunner 领取已提交的操作，并调用 WorkAdapter.execute。适配器必须保留 intent.id 作为稳定逻辑身份，将模型输出校验为 WorkOutput，并遵守 AbortSignal。涉及外部写入时，还要提供幂等操作或结果核对。

领取操作预占首次执行额度。一个适配器内部若继续执行多轮模型或工具请求，必须在每个额外请求之前调用第三参数 scope.authorizeAdditionalRequest，并为该请求提供稳定身份；拒绝时禁止发出请求。该钩子也检查轮次和目标版本。Pi Durable 沿用 WorkRunner 对每次实际调用的授权与计量。

格式修正还需先调用 scope.regenerateModelOutput 保存受控问题代码及重试扣费，再通过上述请求授权钩子发起后续调用；自定义宿主未提供修正授权时拒绝重新生成。无效响应原文不会作为修正反馈或结果保存，已有工具资料保留在本次工作上下文中。

宿主启动后调用 recover；运行时依据 nextWake 安排 tick。必需人类门待答时仍保留原处理窗口首次到期的预算观察，观察后只保留独立清理等必要唤醒；该计时不调用模型、不反复询问，也不代替用户决定。状态机本身不启动隐藏轮询线程。启用 Pi Durable 后，宿主恢复时重读业务意图，按原身份接续未决执行，期限到达时重新核对业务状态。

## 启用 Pi Durable

`npm start` 和 `npm run dev` 默认对文件数据库启用 Pi Durable 1.4.0。原有 `team.sqlite` 可以直接使用，无需手工迁移。首次启动会在同目录创建 `team.sqlite.pi.sqlite`，只保存派发关联摘要、任务状态和期限，委托正文仍保存在业务库。自定义路径时，Pi 库名为 `<WEB_DATABASE>.pi.sqlite`。

| 启动时的 `SQUAD_PI_DURABLE` | 行为 |
| --- | --- |
| 未设置或空值 | 文件库启用，`:memory:` 直接派发 |
| `1` 或 `true` | 显式启用，需要文件数据库 |
| `0` 或 `false` | 直接派发，不打开或删除已有 Pi 库 |
| 其他值 | Web 子进程报告配置错误并退出 |

可在项目 `.env` 中设置，进程环境变量优先。切换前停止当前宿主及其监督进程，每套数据库只运行一个宿主。关闭 Pi 的单次启动示例为 `SQUAD_PI_DURABLE=0 npm start`。下次启动前移除该配置即可恢复默认。

- **备份和恢复**。停机后同时保留业务库、已有的 Pi 库和相应 SQLite 日志。升级时确保所在目录可写。
- **异常退出**。重启会按原业务意图恢复可安全接续的工作。若 Pi 库打不开，Web 子进程会报错退出，监督进程可能再次尝试启动。系统不会自行切换到直接派发。
- **正常关停**。宿主停止派发，向执行中的普通请求发出停止指令并清理资源。已经停止的工作不会因重启重新执行。等待本地审批的工作保留原有等待规则。

同一 Pi 任务连续五次中断且未提交新进度时，Pi 会暂停该任务。启动报 `PI_DURABLE_BLOCKED` 时，先停止自动重启、备份两库，再根据错误中的任务编号和原因排查。仅重启不会解除 `restart_limit`。排除崩溃原因并核对外部操作后，由维护人员按 Pi 的恢复流程处理暂停的任务。Squad 不会自动清零重启计数。

安全请求中断后可能再次调用提供方。外部写入缺回执时保留未确认状态，嵌入式宿主可用 `queryReceipt` 接入只读回执查询。未配置查询或无法确认时等待人工核对。

任务详情按已记录的请求列出模型费用。当前仅采信 OpenRouter 官方 HTTPS 端点报告的 `usage.cost` 点数。未提供可靠单位、缺报或仍在途的请求显示未知。停止任务保留已有记录。额度和令牌数不折算成金额。观测写入失败时记录可能不全，实际扣费以提供方账单为准。

## 可靠性机制

- XState 使用纯状态转换。状态机动作只更新可序列化状态和操作意图，不直接发送模型请求。
- SQLite 同一事务保存任务快照、群消息、黑板、待执行操作与请求回执。提交失败后，当前引擎停止新增执行，需重新打开。
- 派发前领取操作，再次检查状态、权限、目标版本、执行轮次与预算。停止后只能派发取消请求。
- 协助结果先通过 RECORD_RESULT 保存，再由 HELP_RESULT 原子消费并推进父任务；重启可补回传，重复消费无效。
- 目标修改、用户决定、停止及新轮次会使旧判断失效。迟到结果只留历史，不发布为新结论。
- 所有成员共享主任务额度；检查额度单独预留。重试不重置预算，继续增额需要明确输入。
- 不确定的外部操作进入等待并要求 RECONCILE；不会直接重放。

当前恢复实现对安全的未完成操作保留逻辑身份并允许重新请求，不承诺模型提供方只接收到一次物理请求。SQLite 测试针对进程退出与事务恢复，不构成硬件断电或外部工具恰好执行一次的保证。

## 验证范围

六个有限形式化验证技能及各自的原检查、组合入口和独立读回命令见 [形式化验证说明](docs/formal-verification.md)。它们检查结果交接、交付、授权、协调、本地效果和宿主续办；TLC 穷举声明的有限域，每条标记边在真实实现回放，另保留可达性、源码负对照与原版复验证据。不同小模型不能拼成全系统证明，也不能代替 Gherkin、真实浏览器或原生沙箱验收。

测试跨越 TeamEngine 的同一接口，覆盖主动求助、被动监督、停止传播、版本隔离、黑板冲突、预算和完成检查。SQLite 恢复测试会实际启动子进程，在命名检查点退出，再重新打开数据库。

Gherkin 已直接覆盖消息路由、协助、监督、黑板、人类控制、额度、交付、群历史、成员评审、模型传输和 Markdown 渲染。全部未登记为待验收的场景及例子必须直接通过；回归关联不能代替直接执行。覆盖报告同时检查唯一场景编号、排除登记与执行遗漏，场景说明见 features/README.md。

BT_U01、U02、U03、U09 的原网页契约与 BT_U20、U21 的跨群回执、快照隔离均通过真实 Chromium 逐条执行，进入默认 Gherkin 检查。BT_K03–K07 使用真实服务和 SQLite 检查启动、关闭与故障边界；BT_V41 用生产 Inspector 控制器枚举两代装载顺序。独立驱动、故障检出与实际证据类型见[网页验证技能](.agents/skills/verify-squad/SKILL.md#kej-108-组合验证入口)。其余新增场景为 BT_J01–J06、BT_L81–L84、BT_L90–L93、BT_M50–M51、BT_F50–F53、BT_N30–N32 和 BT_K01–K02，各自执行层见组合索引，回归标签不替代直接执行。

BT_D01–D13 的 21 个例子使用真实 Pi Durable 后端。[BT_D14–D19](features/95_pi_host.feature) 从 Web 启动入口验证默认配置、原库升级、异常恢复、关停与回退。BT_F06 使用受控模型传输和真实 SQLite，覆盖未知费用、明确零值和停止时在途请求。[验收依据](docs/requirements/durable-and-cost.md)

网页已提供已有产物的下载入口；文件是否实际生成仍取决于 WorkAdapter，不能把模型声称的文件当作产物。核心状态与 Gherkin 基线可继续复用。

## 设计依据

- https://stately.ai/docs/pure-transitions
- https://stately.ai/docs/persistence
- https://stately.ai/docs/typescript
- https://api-docs.deepseek.com/api/create-chat-completion/
- https://help.aliyun.com/en/model-studio/qwen-api-via-openai-chat-completions

状态机 API 以锁定版 XState 随包文档为准。运行 `npx xstate docs` 查看安装版本的文档位置。

原生沙箱运行时的最小只读文件视图见[状态模型细化](docs/state-diagrams.md#原生沙箱运行时可见性bt_l22)，沿用本地操作领取与回传模型。

输入理解阶段的协议边界见 [BT_I22 状态说明](docs/state-diagrams.md)：解释器不接收产物修订执行指令，负责人保留该协议；沿用既有解释到运行状态路径。

模型输出诊断与容量失败沿用既有状态路径。主笔首次请求提供新报告的交付示例，字段修正请求聚焦原结果。容量截断与字段反馈见 [BT_M31/BT_M32](docs/state-diagrams.md#协议字段诊断与输出容量失败bt_m31bt_m32)。

检查可按精确ID逐字引用本候选冻结的用户原始输入（BT_F31）；未提供ID和改写引文仍拒绝，不从当前聊天记录补来源。

检查请求显式要求 `type:"check"` 与 `criteriaResults` 两个顶层字段，缺少类型标识仍拒绝发布；首检和有界补试沿用同一固定材料与状态路径（BT_M37），不自动补字段。

明确用户条件与资料规则冲突的处理见 [BT_F23](docs/state-diagrams.md)：资料解释不得放宽用户条件，检查同时核对文字规则与结构化结果；样本数值相同不足以证明规则等价。

成员协作过程的固定交付证据见 [BT_F24](docs/state-diagrams.md)：提交时保存当前目标已消费的成员请求与答复，检查器可核验完整终审正文；不以作者自述替代审查记录。
BT_Q25–Q26 同时覆盖已归并交接的 Map-Reduce 分片：固定成员与分片对应、请求、原始答复及附件；旧目标或未交接轮次不进入当前检查。
BT_I23–I24 要求解释和检查保留用户措辞的强度：“无需工具”不自动成为禁止工具或新增非调用审计要求；明确禁令和明确要求的审计证据仍须执行。

引用诊断沿用现有检查协议失败路径（BT_F25），仅用固定错误码区分来源不存在与逐字引用不匹配，保留拒绝与有界补试规则。

成员审查证据保留可逐字引用的原始文本视图（BT_F26），JSON元数据与原始答复均来自同一冻结记录，不解码或归一化模型返回的引文。

交付缺口由当前检查员自行补救；无法补齐的事项写入正文并正常交付，不再自动退回负责人或重开检查（BT_F77–BT_F81、BT_H209–H212）。

网页工具的已知失败按同一路线最多反馈两次，第三次确定失败单独保存并结算。独立且已授权的路线可在原额度内继续；见[网页失败的有界工具重选](docs/state-diagrams.md#网页失败的有界工具重选kej-111)（BT_M52–BT_M59）。

Map-Reduce 子 Agent 的成功和部分成功结果直接汇总，失败交付为空；负责人无需补救申报或逐片验收，按原任务要求普通交付。原失败状态保留，原任务的独立成员评审要求不变。见[子 Agent 直接交付](docs/state-diagrams.md#子-agent-直接交付)（BT_Q36–BT_Q49）。

自动 CLI 目录从有效 PATH 和本机安装包/手册静态资料生成用途与适用场景，无人工目录也可选择工具；目录完整返回且不执行命令。观察流程复用现有 ToolInventoryStore，执行继续由真实任务模型和宿主批准控制。见[自动目录需求](docs/requirements/automatic-cli-catalog.md)和[目录观察流程](docs/state-diagrams.md#自动-cli-目录观察)。

标准输入命令沿用现有本地操作与宿主审批生命周期，输入路径与字节哈希参与精确批准，详见 [标准输入与精确审批](docs/state-diagrams.md#标准输入与精确审批)；契约为 [R-SI01–R-SI04](docs/requirements/cli-stdin.md)。

共享工具经验把适用条件、具体行动和预期结果连同验证级别一起交给模型；新任务直接获得工作区中间产物和有条件的 OCR stdin 配方。主笔要把下载原文和清洗稿交给核检员时，应在提交前写入主工作区的普通目录，交接具体相对路径。`.tmp/` 用于当前工作的临时文件，核检副本有自己的 `.tmp/`。同会话历史只复用仍匹配当前配置与目录的能力事实，不证明当前资源已读取。见[共享工具经验观察流](docs/state-diagrams.md#共享工具经验观察流)（BT_Y140–Y144、BT_Y271）。

窗口到期与文件标准输入的网页投影沿用真实 `waitingHuman` / 宿主批准状态，见 [网页验收契约](docs/requirements/window-stdin-ui.md) 与 [决定投影图](docs/state-diagrams.md#窗口与标准输入的网页决定投影)；BT_Y149–Y150 覆盖关闭、恢复、三小时续窗和批准前输入计划可见性。

标准输入执行回执还固定实际调用、已测输入指纹及校验事实；交付检查重核身份并拒绝丢失的旧快照，见 [标准输入证据冻结](docs/state-diagrams.md#标准输入证据的冻结与复核) 与 Y151–Y153。

最大预算与模型输入共享仍复用上述真实任务状态和权限边界，见[预算要求](docs/requirements/maximum-budgets.md)及[流程说明](docs/state-diagrams.md#最大预算与共享元数据max-0105)。新默认模型上下文为1,048,571 token，DeepSeek V4.1 Flash默认输出384,000 token；配置的容量不代表提供方硬上限能够扩大。
