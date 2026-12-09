# Squad 真实模型迭代测试与效果评估

初测在原定第十轮上限结束。第十轮的三名成员均有实际产出经协调员交给负责人 A，最终发布一份攻略。GPT‑6.2 Astra 与 Claude Fable 5.2 的历史复评综合分为 70.5／100，准确性 3.5、内容干净度 3.0、重点突出 4.0、排版易读 4.0、可执行性 3.0。初评综合分为 83.5，两批评审均未达到五项各 4.5 的门槛。第十一轮起取消轮数限制，改用 Fable 发布前核检及 Astra 发布后评分。代码与报告仅在本地 `codex/squad-live-optimization` 分支提交。 [第十轮发布稿](../../reports/europe-live-optimization/10-verified-single-guide/published-4.md) · [历史复评结果](../../reports/europe-live-optimization/frontier-judge-2026-12-09/quality-scores.json)

2026-12-09 的续测跑到第十五轮。已正式发布的续测样本中，第十二轮综合分最高，为 88.5／100，准确性、可执行性均为 4.0，五项门槛仍未达成。第十五轮已完成真实多人合稿，OpenCode API 余额用尽，Fable 核检请求返回 402，宿主把候选保存在后台。对两个指定评审模型分别验证，均得到 402。 [第十二轮评分](../../reports/europe-live-optimization/12-focused-checked-guide/astra-judge/quality-scores.json) · [服务失败复验](../../reports/europe-live-optimization/15-budget-checked-guide/provider-availability.json)

第十轮耗时 8 分 04 秒，比首次多人发布的第八轮缩短 51.3%。真实模型请求由 38 减至 18，普通额度由 67 减至 29，已计量 token 由 1,106,049 降至 414,226。 [成稿质量评审与性能复算](europe-live-judge.md)

## 原始要求与核查

固定测试输入为「制定一份三人 14 天的欧洲自由行攻略」。用户要求在云环境用真实模型，依次执行、分析完整日志、登记问题、优先小范围优化、用同样的任务复测。最多十轮，也可在结果符合预期或没有高投入产出比的优化时提前停止。代码留在本地分支，暂不推送、不创建 PR，交付完整过程和效果评估报告。

| 编号 | EARS 要求 | 核查方式 |
| --- | --- | --- |
| EL-01 | 当开始测试轮次时，测试应在云环境经 Squad 正常入口把固定原文提交给真实模型。 | 核对群聊首条输入、模型传输、响应状态、提交版本与隔离数据库。 |
| EL-02 | 当一轮到达可判定结果时，测试应回读完整执行日志，登记故障、可优化点及证据。 | 核对各轮状态、模型动作、工具结果、交付检查、原文及问题台账。 |
| EL-03 | 当有收益可验证的小范围修正时，应先记录方案并执行适用验证，再用原任务复测。 | 核对前后版本、命令、重复试验和对应证据。 |
| EL-04 | 当达到预期、没有足够收益的改动，或累计达到十轮时，应结束测试循环。 | 记录实际停止条件与剩余限制。 |
| EL-05 | 完成测试后，应将代码留在本地分支并交付完整报告，禁止推送或创建 PR。 | 核对本地提交、分支、报告及原始证据索引。 |
| EL-06 | 当用户明确要求多人一起完成攻略时，测试应让至少两名不同 Squad 成员实际贡献，并由负责人使用已保存的成果交付。 | 核对两名不同成员的有效模型结果、材料交接和发布内容。只有派发、计划或主笔直做的轮次不算通过。 |
| EL-07 | 当多人协作轮次正式发布攻略时，测试应以两名独立模型评审的准确性、内容干净度、重点突出、排版可读性、可执行性五项平均分均达到 4.5/5 作为质量验收条件。 | 复用[既有评审](europe-live-judge.md)的量表和事实核对步骤，保留原稿、两名评审的分项分数及耗时。 |
| EL-08 | 当启用协作成稿核检且任务使用已保存的成员贡献时，系统应保留执行记录、成员分工和中间产物的后台可追溯性，并在群聊发布经归并的正文、有效来源和影响使用的限制。 | 核对成员原始回执和工具记录仍可查，两类材料未混入正式正文、摘要或附件。 |
| EL-09 | 当上述协作成稿提交时，系统应将当前候选交给既有独立核检；核检未通过、无法完成或回执过期时，应保留稿件和结果记录且只在核检通过后发布对应版本。 | 核对候选版本、检查通过及发布事件的先后与内容绑定。改稿后检查新版本，失败时保留草稿入口。 |
| EL-10 | 第十一至十五轮，同一多人任务应在发布前用 Claude Fable 5.2 核检并保存问题理由，发布后用 GPT‑6.2 Astra 评分并保存五项扣分理由，五项均达 4.5/5 时结束循环。 | 沿用整数五分量表，每份稿件用两次独立 Astra 判断取均分，准确性用可复算事实复核。此次续测取消 EL-04 的十轮上限。 |
| EL-11 | 当协作原始材料留在后台时，系统应保留群聊的协助状态和已有重试操作。如果协作在候选稿提交前停止，前台应说明尚无成稿并指向已有执行记录。 | 复验原协助入口的重试，并核对未提交稿件、已提交但未通过稿件的不同提示。输入材料和失败原因保存在任务详情。 |
| EL-12 | 当负责人的当前目标是制定旅行行程时，正常交付和证据收尾请求应带行程核对指引。其他目标应保留适用于该任务的通用交付和查读指引。 | BT_L127 使用实际攻略目标核对两类请求。BT_L214 使用文件核对目标验证中断恢复后仍能查读并引用两份正文。 |
| EL-13 | 当主笔连续收到同一目标下的普通协助结果时，后续主笔请求应能使用此前已交接的有效结果。若用户明确要求在成稿中附上特定审计证据，主笔和核检员应按该要求处理。 | BT_F102 用两次真实适配器交接核对先前答复的保留、后台状态和明确要求的审计附录。 |
| EL-14 | 当协作成稿提交发布核检时，核检应确认任务范围已经完成，所选资料及版本适用于成稿中的用途。仅在某个细节属于明确要求或直接决定要求是否完成时核对该细节。 | BT_F96 检查首次核检请求的范围和成员结果索引。BT_F97、BT_F99、BT_F102 复验版本、必需的验证记录及明示要求。 |
| EL-15 | 当同一多人任务正式发布后，应评估完成率、内容干净度、重点突出、简洁易读和可执行性，记录扣分依据。五项均达到 4.5/5 时结束循环。简洁易读应同时覆盖文字与排版。 | 第十六轮起使用新量表，沿用两次独立评审取均分，并记录端到端、核检及评分耗时。第十六轮配置 Claude Fable 5.2 核检和 Claude Opus 5.5 评分。 |
| EL-16 | 当使用更新后的 Qwen 接口复跑时，执行应使用 `deepseek-v4.1-flash`，成稿由 `qwen4-max` 评分。执行日志和分工记录保存在后台，发布前仍有独立核检。 | 第十七轮起，核对各阶段的真实模型响应。原 Fable 通道因余额不足，当前使用 `qwen4-max` 分别执行核检及两次发布后评分，保存对应稿件版本及各次响应标识。 |
| EL-17 | 当发布核检退回协作稿时，修订请求应带上当前候选及同一目标下已保存的成员原件。若用户只要求汇总实际贡献，应从后台核对参与和资料使用。 | BT_F96、BT_F97 复验核检的资料来源和修订交接，BT_F102 复验用户明确要求放进成稿的审计说明。 |

用户在第六轮后澄清「任务要求多人一起完成」。该要求约束 Squad 的执行参与者，「三人」仍指旅行人数。测试将原句留作首条消息，以同一任务的补充消息明确协作约束。两次主笔发布继续作为性能与内容样本，协作验收另按 EL-06 核对。原有意图、分片、协助与归并路径可以表达和执行这项需求，无需增加状态或权限。条件允许时将可独立产生的材料分给不同成员；容量或依赖阻挡时保留要求并如实说明缺口。

条目与原文逐项核查，条件均有可观察的结果。模型或网络失败也保留该轮证据。测试复用现有宿主、模型适配器和请求计量，不增加产品功能。测试按三人、14 天、时间与路线衔接、两种费用口径、可执行性和时效性说明检查成稿。出发地、日期、护照、预算和偏好均未给出，评估允许明确标注可调整的规划假设，并分别记录是否触发必需澄清及后续使用的固定输入。价格与时刻由成稿标注适用条件，报告单独记录联网证据。

「循环优化到 4.5 分，全部 4.5 分及以上」对应 EL-07。五项分开判定，任何一项低于门槛均未通过。沿用 EL-04 的十轮上限、EL-06 的协作核查和现有性能口径。第九轮用既有分片共享一条路线及住宿晚数，要求负责人先交代关键决策，再按日程、三人预算和准备事项组织成稿，并在正常交付及收尾时核对路线、金额与条件。相关现有路径由 BT_Q62、BT_L127 复验；整份攻略的质量由真实模型测试验收。

第九轮原稿的共同评分和独立事实复核仍发现正文包含执行过程、排版偏密及景点开放条件遗漏。第十轮沿用 EL-06、EL-07，在同一路线共享条件下给交通与活动开放信息指定唯一负责分片；单篇旅行草案只发布合成后的攻略，按需保留简短贡献说明。能影响当天安排的景点要核实开放条件或在同一日提供同城备选；机场日用出门时间倒推。真实成员材料、冲突取舍和工具回执可从原有执行记录复核。BT_Q62、BT_L127 测试提示及路径，正式发布后再按相同评分口径验收。

续测授权对应 EL-08 至 EL-10。回读确认执行摘要配置会绕过成稿核检，现有建议性核检也允许带缺口发布。此次在普通群聊配置上启用协作成稿核检，复用已保存的工作、候选版本、检查意图和已有操作额度。核检单独读取将发布的内容，后台材料可核实实际协作。对有具体改进点的候选安排一次自动修订并独立检查新版本。核检无法通过时保留后台材料与前端状态说明。既有明确要求交付的引用、可操作的不确定性及明示的审计需求照原范围处理。

本次评分调整对应 EL-14、EL-15。上一轮核检提示要求重算预算、夜数及多项旅行规则，第十四轮的核检把 12,000 个输出 token 全部用于推理。发布前核检查交付范围、资料和版本的使用，以及妨碍用户使用的缺口。成员结果索引可表明谁实际提交了可用材料。涉及原文中的图表、数字或引文时，只读取与明确要求或关键缺口有关的内容。仍由真实状态机绑定检查许可、候选版本和必需验证记录。历史评分按原量表保留。 [新量表](europe-live-judge.md#新量表与复跑)

**EL-P20 已归并的材料被重复派工。** 第十一轮的两个分片已有实际产出，主笔仍为已覆盖的铁路区间再次发出协助请求。新增请求延后成稿，发布核检迟迟未能启动。调整执行指引，完成必要分工后直接归并可用材料，只有影响方案的缺口才再查证。无日期的可变时刻、价格和预约条件使用估计、官方入口及可行备选。取消默认在攻略署名，沿用既有发布核检、工具权限和状态机。第十二轮用 Claude Opus 5.5 生成和归并，保持题目、发布核检与评分模型不变。模型和提示两项变化使这轮耗时不适合归因到单一改动。 [第十一轮状态轨迹](../../reports/europe-live-optimization/11-guarded-collaboration/phase.jsonl)

**EL-P21 普通预约写成强制，备选日与转场冲突。** 第十二轮的两次 Astra 评审都给准确性、可执行性 4.0。主要问题是乌菲兹与学院美术馆的建议预约写成强制、保险没有列全保障和覆盖范围、闭馆换期用到了刚抵达的下午。早订更便宜的表述缺少价格条件。第十三轮保持模型配置，用主笔交付和 Fable 核检两处既有指引区分官方硬要求与预订建议。需要签证时，投保步骤明确覆盖地理、日期与保障项目。闭馆备选须按到达和入场窗口判断可行性。验收仍按同一量表、真实攻略与公开资料。 [第十二轮评分](../../reports/europe-live-optimization/12-focused-checked-guide/astra-judge/quality-scores.json)

**EL-P22 协助原文的隐藏影响重试入口。** 浏览器 BT_U01、BT_U02 依赖普通协助的状态卡片，前端用卡片指向原请求以便重试。第十一轮停止在提交成稿前，状态还误称候选已经保存。沿用协助和停止状态，只把群聊消息压缩成状态卡，保留已有重试绑定，后台仍记录完整请求、结果和失败原因。按当前是否有候选生成停止提示。验收沿用两个浏览器场景，并覆盖后台原件、前台状态和无候选停止。 [第十二轮项目回归](../../reports/europe-live-optimization/offline/round12-project-tests.log)

**EL-P23 预约提醒重复，额外票务细节引入事实错误。** 第十三轮修正了第十二轮的强制预约、投保和换日问题，仍因铁塔电梯票开售天数、退税适用边界、重复提醒、密集表格与预算调整困难失分。第十四轮要求主笔将每个操作细节放在一个位置，逐日表保留该日一个主要安排和简短备选。没有日期时以营业日、预约入口和改期条件为先。未取得官方依据的可变售票窗口、通票定价或附带制度细节不进入发布稿。预算按餐饮、市内交通、门票和有显著差价的可选开支分别估算。出发前先按每名旅客的证件与居留情况确认签证流程。Fable 同时核对这些实际可用性和可读性问题，主笔改稿时保留已通过的内容。 [第十三轮 Astra 扣分依据](../../reports/europe-live-optimization/13-practical-checked-guide/astra-judge/quality-scores.json)

**EL-P24 核检模型把全部输出额度用在推理。** 第十四轮的第 20 次模型响应返回 `finish_reason=length`，12,000 个输出 token 全部用于 Fable 推理，未返回判定。宿主保存草稿并停止在未通过状态。第十五轮提高独立核检模型输出额度至 24,000，简化共同事实检查与通过项说明，保持扣分理由具体。第十四轮草稿另有每日餐饮区间与预算金额不一致，补上按稿中所用晚数、单价和计费单位逐行复算的指引。 [第十四轮请求与结算](../../reports/europe-live-optimization/14-concise-verified-guide/analysis.log)

## 测试方法

- 2026-12-08，Codex Cloud，Node.js 24.22.1。各角色使用 OpenCode Go 上实际部署的 `deepseek-v4.1-flash`，启用真实 Cloudflare 搜索和网页抓取。通过云环境变量绑定模型与账号令牌。
- 使用生产宿主 `scripts/web.ts`、群聊的创建与消息 HTTP 接口、真实 SQLite 和 XState。每轮独立进程、群聊、任务和本地数据目录，发送原提示词一次。第七轮起在同一任务追加协作说明。按实际发布结果及原始产物评分。调用量、token 和检查结果取自宿主持久的执行测量，耗时从提交到观察到终态，含模型、工具、协调和检查。自动重试视为同一测试轮内的请求。
- 每轮合并回读模型请求与可用响应、宿主事件、工具回执、状态轨迹与产物。前两轮的实时调试流受 4 MiB 环形缓存限制，有跳号，以 SQLite 中持久的任务事件、工作回执和执行测量回读补足事件顺序。从第二轮恢复起关闭调试流轮询，继续采集持久化数据和模型请求。未返回响应体的请求保留传输结算记录。
- 基线在持续重复查证后，以 120 普通额度作为测评观察上限并经正式停止入口结束，实际结算 121。后续脚本使用同一上限及默认 13 分钟的单轮外部超时。第八轮在已完成分片归并且仍有额度时，将本地观察窗口延至 18 分钟，以保存同一任务的最终合稿。第九、十轮从实验开始采用 18 分钟窗口，并在测试驱动观察到首条理解工作已领取后发送同一份协作补充。实际提交、领取与补充时间均记录在 `run.json`，计时起点仍是首条任务。产品状态机、工具和任务额度沿用原配置。
- 独立审阅发布报告是否符合三人和 14 天，日程与住宿夜数是否对齐，转场是否留足时间，估算分项能否复算，是否有三人房型和预约、交通、证件的后续操作。费用核对采用人均和三人合计两个口径，容许可解释的取整。出行日期和国籍未知时，先审阅适用条件与来源说明，再判断交付是否可作为规划稿使用。

## 逐轮结果

| 轮次 / 源码 | 观察结果 | 端到端 | 普通额度 | 模型传输 / HTTP 200 | 协议不合规 | 已计量 token |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 基线 `3426d22` | 分片阶段停止，无交付 | 4 分 58 秒 | 121 | 65 / 62 | 2 | 1,174,834 |
| 2 分片边界 `04b7d6b` | 四个分片结算，组内归并阶段停止 | 9 分 26 秒 | 120 | 66 / 63 | 4 | 1,102,861 |
| 3 主笔草案 `b49f744` | 发布攻略，复核发现签证目的国判断错误 | 5 分 31 秒 | 13 | 8 / 8 | 0 | 148,230 |
| 4 交付口径 `e28e6e7` | 首稿格式被拒，核查后主笔回写期间到时 | 13 分 01 秒 | 12 | 9 / 8 | 1 | 157,526 |
| 5 明确交付格式 `d53434c` | 主笔独自发布攻略，主线通过规划稿复核 | 8 分 13 秒 | 5 | 4 / 4 | 0 | 86,724 |
| 6 同版本复测 `7d6e5b4` | 主笔独自发布攻略，城际费用小计需重算 | 6 分 24 秒 | 4 | 3 / 3 | 0 | 57,168 |
| 7 显式协作 `314b099` | 三名成员交回材料，归并未返回即停止 | 13 分 40 秒 | 120 | 64 / 63 | 1 | 1,340,101 |
| 8 收敛协作取证 `8ca7329` | 三名成员的材料经归并并进入最终交付 | 16 分 33 秒 | 67 | 38 / 38 | 0 | 1,106,049 |
| 9 旅行者成稿 `8ae7c89` | 多人发布，三项质量分低于 4.5 | 10 分 01 秒 | 67 | 39 / 39 | 3 | 944,128 |
| 10 单篇与开放核对 `a7d26c2` | 多人发布单稿，准确性与内容干净度低于 4.5 | 8 分 04 秒 | 29 | 18 / 18 | 0 | 414,226 |

普通额度同时涵盖模型、工具和资料续读。已计量 token 为供应商在成功读取的响应中报告的总量。第二轮墙钟时间含恢复间隔，停止轮次的时间只表示测评边界内的观察。

## 问题与第一轮修正决策

| 编号 | 基线实证 | 修正计划 |
| --- | --- | --- |
| EL-P01 | 请求 1 把参与者、动作和已确认条件写入 `collaboration`；原契约拒绝后重发，请求 2 才开始派工。 | 在首轮与格式修正指明 `spec.collaboration` 只有两个字段，另设同级 `spec.intentDetails`。 |
| EL-P02 | 拟定完整日程与交通查证分给不同成员，预算也自行覆盖交通价。分片各自取证的输入并不独立。 | 原分片协议下，每一项查证归一处，其他分片使用共同条件或给出单位/条件结果，由主笔统一排程和加总。 |
| EL-P03 | 无具体出行日期仍反复翻查两段铁路具体时刻和价格，且多次改用重叠的页偏移。超过 120 次普通额度仍没有分片完成。 | 在现有网页工具提示中限定可选取证，沿准确的续页位置，只为会影响交付的证据继续读取。变化信息使用有条件的估算和官方复核路径。 |

上述修正针对适配器指令和对应提示验收。既有 Zod 形状、任务事件、工具权限、额度及归并守卫足以承接。

## 首轮基线

`3426d22` 在 77 秒左右完成意图修正并并发派出三名协助成员。通过 HTTP 200 返回 62 份响应，65 次传输中有 3 次由测评停止中断。两次协议失败分别是意图嵌套及网页工具动作附带未授权字段。第三名成员取签证和本地费用资料，另外两名成员都查了布拉格至维也纳及维也纳至布达佩斯。按模型动作计，这两页出现 31 次抓取或窗口读取请求，其中改写工具动作也计入。重复动作中有些读取已保存窗口，不能把它们都计为重新联网。宿主记录了 43 条网页读取启动、5 条搜索启动和 10 条执行证据查读启动。

没有协助分片返回最终答复，归并、候选、检查和发布均为零。停止时仍有三个在途模型请求，最终阶段 `ended/stopped`。宿主已经为两项工作进入查读收尾，因此数据只能说明测试边界内未交付，无法推断无限等待。可计量 62 份响应合计 1,174,834 token。该数字用于对照消耗，其中 807,680 为记录到的输入缓存读 token，具体计费取决于供应商。

## 第二轮与下一步取舍

`04b7d6b` 一次解析通过，耗时 80.9 秒，意图与分工字段分开落库。五城采用统一的 13 晚口径。首轮出现的跨分片同 URL 抓取从两个降到零，但相同分片内仍用多次抓取或回执翻页追查铁路和签证细节。四个分片已交回，包括标注部分信息待核实的交通材料。交通及预算材料都含有部分价格分项，主笔仍需消除口径重叠。四份材料合计 39,684 字节，触发三项组内归并。观察器的调试接口读取超时后，以同一 SQLite 和任务续跑。最终在 120 个普通额度处停止，未发布候选。该轮 566.0 秒包含采集故障和续跑间隔。

**EL-P04（分工粒度）**。字段和跨分片重复已有改善，派工仍把开放式攻略当成多项完整取证。没有日期和起点时，只要用明确假设、区间和待核对步骤即可先有实用草案。下一轮把是否存在实质取证需求放进分工判断，满足草案条件时由主笔直做。需要多份独立材料或显式要求在线核实时，继续按原有规则评估分片。工具仅优先核对影响方案可行性的事实。已有状态模型和协议足以表达这项取舍。

**EL-P05（可选字段误用）**。第二轮另有两次 `invokeSkill` 修正链协议失败，两次行程材料的 `sourceItems` 结构被拒绝。普通 Markdown 已有省略 `sourceItems` 的指引。保留严格校验，第三轮观察该问题是否继续影响交付。

## 第三轮与交付核对

`b49f744` 一次完成意图解析，采用主笔直做。宿主在网页查读无进展后请求一次收尾，随后发布了 13 晚、14 天的 Markdown 攻略。用量降到 13 个普通额度、8 次真实模型传输。此路径按项目默认摘要报告方式直接发布，宿主独立检查为零次。逐日覆盖和主线预算复算通过，交付结论还需核对下面两项。

- **EL-P06（国家汇总误用）**。第三轮文件把巴黎 4 晚作为法国申请依据。主线卢塞恩 3 晚，意大利三站各 2 晚。按国家计为法国 4、瑞士 3、意大利 6，文件的具体递交建议与路线不符。备用路线也有夜数未分配的样例。日志显示模型是在既有的网页查读收尾请求中生成交付，该请求只重申依据材料作答，没有重申聚合口径。[欧盟委员会签证申请说明，第二轮宿主已保存全文](https://home-affairs.ec.europa.eu/policies/schengen/schengen-visas/applying-schengen-visa_en)
- **EL-P07（适用条件与时效）**。同一文件把折扣卡写成了已覆盖的车票，引用 2026-04 的页面给出 2026-12 的未实施状态，并在旅客条件未知时直接陈述规则。已有的证据状态和报告格式可以表达条件性结论与复核入口。

下一轮将国家夜数的可见汇总、备选天数、票务覆盖与时效检查同时提供给常规主笔和已有的最终收尾请求。用户尚未给出的日期、证件与其他适用条件使用官方核对步骤；普通草案不为此逐个追查当前状态。沿用原交付协议、发布路径及收尾请求次数。

## 第四轮与格式重写

`e28e6e7` 一次解析通过。主笔第一份模型答复已经把主线夜数列为法国 4、意大利 9，但 `deliver` 同时出现该动作不支持的 `status` 字段，并缺少必填的 `artifactIds`。宿主按原协议拒绝并发送字段诊断，首次草稿只作为测试证据保留。

**EL-P08（重写路径的额外工作）**。模型修正时新查了瑞士票务，选了不同的主线，随后沿已有阶段保存和协助流程交给 B 查算城市夜数、预算与签证材料顺序。这次重写偏离了只修正 JSON 格式的指令。核查员交回转场、返程缓冲和保险顺序方面的具体更正，主笔正在回写时触及 13 分钟测评上限。第四轮以 `ended/stopped` 结算，正式发布为零。

第五轮在首次主笔请求给出可填入实际内容的 `deliver` 示例，同时明确 `status` 仅属于 `answer`。将现有诊断中的重写动作收敛为直接返回修正后的结果。协议校验、诊断和发布机制承接此修改。

## 第五轮与独立复核

`d53434c` 一次完成意图解析，主笔抓取了卢浮宫官网并保存回执。随后模型提出一项交通与证件核查，返回时已进入查读收尾，宿主未派发该协助。既有的最后一次收尾请求直接返回合规的 `deliver`。计量记录显示一次提交和一次发布，SQLite 的发布产物与导出的 Markdown 一致，任务进入 `ended/complete`。宿主独立检查为零次，以下结果来自发布后的独立回读。

| 核查项 | 结果 |
| --- | --- |
| 天数、住宿与目的国 | D1 至 D14 连续无缺日。巴黎 4 晚、卢塞恩 2 晚、威尼斯 2 晚、佛罗伦萨 2 晚、罗马 3 晚，共 13 晚。法国 4 晚、瑞士 2 晚、意大利 7 晚，意大利为此主线的主要停留国。 |
| 交通、三人入住和预约 | 四段城际铁路均标明时间和票价为估算。长转场和飞行日无定时预约，罗马长途返程按起飞前约 4.5 小时从住处出发。五城均给出可容纳三名成人的房型，住宿确认和保险列于签证递交之前。罗马总站的站名应为 Roma Termini，稿中写成了 Terminal。 |
| 费用复算 | 三人不含国际机票的小计为 €5,771–9,230，加预备金 €578–923 和国际机票 €1,800–3,300，得 €8,149–13,453，人均取整 €2,716–4,484。低档预备金从 €577.10 向上取整。公布的预算遗漏 D12 与 D13 罗马景点门票，实际选用时须额外计入。 |
| 证据与适用条件 | 留存页面支持卢浮宫周二闭馆及 €22、€32 两档票价，档位资格以官网为准。铁路与季节交通需按实际日期核实，瑞士通票没有被当作包含车票，未沿用第三轮的 ETIAS 时效断言。签证递交步骤应明写仅适用于需要签证的旅客。 [卢浮宫官方开放时间与门票](https://www.louvre.fr/en/visit/hours-admission) |
| 备选方案 | 主线成立。备选说明误把五城删去一城写成三城，增减住宿的备选也需要重排 14 天与 13 晚的口径。 |

**EL-P09（预算覆盖）**。合计计算正确，但票务明细漏掉罗马付费景点。**EL-P10（适用条件与细节一致性）**。签证时间线仍需按护照明确适用对象，备选路线应重新核对天数和住宿，罗马总站名有拼写偏差。回读记录保留了这些遗漏，模型原稿按实际交付存档。

## 第六轮同版本复测

用户要求再执行一轮。`7d6e5b4` 相对第五轮只提交了报告。复测使用相同模型、请求配置和原句，通过新群聊与新 SQLite 单独运行。一次意图解析后继续由主笔直做。主笔向欧盟官网查询 ETIAS，网页返回 HTTP 200，证据回执标记 `empty`，可读正文为零。续写请求返回合规的 `deliver`，无分片、重写或额外取证，提交和发布各一次。SQLite 的发布产物与导出的 Markdown 一致，任务状态为 `ended/complete`。宿主独立检查仍为零次，内容由发布后回读复核。

| 核查项 | 结果 |
| --- | --- |
| 天数、住宿与目的国 | D1 至 D14 齐全，巴黎 4 晚，阿姆斯特丹、柏林和布拉格各 3 晚。按国家合计法国 4 晚，荷兰、德国和捷克各 3 晚，法国为主线路线的主要停留国。意大利及西班牙备选均列齐 13 晚。行程明确按抵达至离开欧洲的日期计天。 |
| 签证、取证与三人安排 | 将中国普通护照明确列为方案假设，说明免签或持有效签证的旅客可跳过递交。四城列有三人房型与住宿区域，保留先备齐住宿凭证和保险再递交的顺序。ETIAS 正文为空，成稿明确交代并给出官方查询入口，未断言实施时间。其他预约、交通与证件细则仍须按条件核对。 |
| 费用复算 | 三段城际车票三人分别为 €150–450、€120–360、€90–240，合计应为 €360–1,050，成稿写作 €390–810。总预算引用了该小计，其余分项不动时，未加预备金的小计应由 €6,990–12,440 修正为 €6,960–12,680。按精确 10% 计预备金，三人含机票重算为 €7,656–13,948。重算只校正稿内数字。活动门票仍仅有整项估算，无法逐项核对。 |
| 日期与转场 | D2 固定安排卢浮宫，缺少遇周二闭馆的换日规则。D8 六小时以上列车后安排需预约的国会大厦穹顶，D14 固定写为午后赴机场，分别需根据延误风险与实际起飞时间调整。 [卢浮宫官方开放时间与门票](https://www.louvre.fr/en/visit/hours-admission) |

**EL-P11（费用跨表不一致）**。城际合计错误传入分档参考。后续小改可沿用现有主笔和收尾核对指令，要求先按逐段上下限计算小计，再同步到预算、预备金及人均总额，并对主要付费活动说明是否已包含。**EL-P12（条件式排程遗漏）**。把开放日、长途到站后的预约和返程出门时间纳入同一交付核对。ETIAS 空正文出现后已有明确降级，保留现有的证据状态。第六轮只复测，所列方案没有改入生产代码。

## 多人协作验收修订

**EL-P13（协作要求被直做策略覆盖）**。第五、六轮有发布但只有主笔实质完成，按澄清后的 EL-06 判定协作未通过。前两轮有并行派工却没有正式交付，第四轮的单次有效协助也没有进入发布。小改集中在模型提示。由意图保留显式协作约束、有独立材料时选择原有分片，有限并行或顺序依赖时由主笔使用定向协助。已有成员回执可复用，缺少必要贡献信息时需标明缺口。没有新增任务状态或调度能力。

先扩充 BT_Q62，旧提示三例在显式协作指引处失败。真实 XState 的分片、容量回退和归并门槛通过，另外复验原始消息解析中追加协作要求的同任务路径，两名成员的结果在归并后交给主笔。接入提示后，BT_Q62、BT_Q13、BT_Q01 共五例、550 步通过。

**EL-P14（同一事实在多个分片反复查证）**。第七轮的逐日路线和交通住宿分片分别查了同几段铁路，预算成员也查了可选通票。没有日期时可先交明示估算与核对入口。分工计划把这类事实集中归属给一个成员，其他成员按共同条件使用；分片执行先交可用材料。明确要求核实的事实与会改变安排的疑点仍可走原网页取证。采用两项可用材料即可覆盖任务时，减少额外分片和重复完整报告。

## 第七轮与分片取证复盘

原句先解析为主笔草案。紧接着的同任务补充被解析为显式协作要求，原主笔草案未开始执行。约 195 秒时，宿主持久化并领取 B 的逐日路线、Builder 1 的城际交通与住宿、Builder 2 的预算与预订风险三项分片，统一使用巴黎、阿姆斯特丹、柏林、布拉格的 13 晚路线。三位成员实际产出材料。预算分片结算为成功，逐日路线与交通住宿以部分结果保存，标明未核实的铁路、票务或住宿信息。

本轮启动 11 次网页搜索、29 次网页读取和 16 次证据查读。逐日路线与交通住宿采集了相同铁路区间的不同网页，精确 URL 的去重无法识别这种重叠。一次 `readEvidence.position` 协议不合规随后修正。全部分片落库后，归并请求开始，但测评停止时尚未返回。期间房间快照查询超时五次，观察器在 817.9 秒恢复读取，看到 120 普通额度后走正式停止入口，820.0 秒结束。没有候选、主笔汇总交付或发布。 [模型及事件摘要](../../reports/europe-live-optimization/07-collaborative/analysis.log) · [停止记录](../../reports/europe-live-optimization/07-collaborative/operator-stop.json)

下一轮沿用协作要求、云端模型和两个用户输入。在现有解析提示上，把可用估算覆盖的初步规划收敛为两项可独立完成的材料，明确各自提供的估算。入口、并发守卫和可用工具不变。分片提示明确无当前值要求时先交标注口径的材料，保留必要和明确请求的取证。扩充 BT_Q62，旧版的攻略场景在新分工约束处失败，纯 XState 的并发领取、部分结果、补充输入、容量回退和归并通过复验。

## 第八轮多人交付与内容复核

两条用户输入与第七轮相同。协作解析仍选择三项分片，将交通、住宿和费用改为按城市或人天套用的估算。三项均成功结算。第 27 次模型请求返回协调员的冲突与缺口清单。第 28 次为负责人 A 的首个请求，其中包含三项已保存的成功结果、三份完整成员文件与归并文档。A 修正日程衔接和预算口径后，用一次合规的 `deliver` 提交。数据库与计量各记录一次候选提交、一次正式发布和零次宿主独立检查，终态为 `ended/complete`。以下核对由发布后独立回读完成。

| 成员 | 实际交回 | 最终成果中采用的材料 |
| --- | --- | --- |
| B | 五城逐日路线与条件式备选 | 阿姆斯特丹、科隆、慕尼黑、罗马、佛罗伦萨的停留 3、2、3、3、2 晚，以及 D4、D6、D9、D12 的转场骨架。 |
| Builder 1 | 交通时长、逐城住宿区与三人房价格 | 科隆至慕尼黑 4 小时 10 分至 4 小时 40 分，五城三人房价格和住宿区域。负责人按这些区间计算住宿总额。 |
| Builder 2 | 三人费用单元、证件与预订清单 | 每人 €30–60 的医疗保险估算、8%–10% 的应急金口径、递交签证前备齐的材料。 |
| 协调员与负责人 A | 保存三份成果的归并记录后合稿 | 采用逐城三人房区间，城市税独立计一次，重算交通、接驳、总预算和人均。 |

独立回读确认 D1 至 D14 无缺日，荷兰 3 晚、德国 5 晚、意大利 5 晚合计 13 晚。四段长途交通分项合计 €375–900，住宿 €2,140–3,660。费用总表小计 €7,669–14,757，预备金 €614–1,476，三人总额 €8,283–16,233，人均 €2,761–5,411。D9 航班转场和 D14 离境日按实际班次安排活动。价格按估算使用。本轮模型原稿按实际发布保留。

**EL-P15（主笔补查与共享前提）**。解析未预先统一候选城市，导致成员的交通单元缺少阿姆斯特丹至科隆。主笔补查后采用第三方页面的典型耗时并标明时刻和报价仍待按日期核对，也重复抓取了预算成员已经请求过的汇率文件。后续可把候选城市和关键区间放进共享输入，并在归并时保留已有回执，只为会改变安排的缺口启动额外核查。**EL-P16（当前规则仍需确认）**。稿中正确计算德意并列五晚，但把受理国叙述得偏向首入荷兰，仍应按旅行目的和实际行程向使领馆确认。通票费率证据也不足以证明三段点对点票均含订座。后续可给出明确的条件核对步骤，按承运人和日期确认。两项保留在内容复核中。

第八轮启动 3 次网页搜索、17 次网页读取、11 次执行证据查读。在三份分片已交回并已进入主笔流程时，另用 SQLite 观察至多 18 分钟，标准采集器随后恢复并导出完整证据。结束时消耗 67 个普通额度，约 993.4 秒。 [观察窗口与状态记录](../../reports/europe-live-optimization/08-bounded-collaboration/observer-extension.jsonl) · [独立复核结果](../../reports/europe-live-optimization/08-bounded-collaboration/collaboration-readback.json)

## 第九轮发布与质量门槛

第九轮把巴黎、阿姆斯特丹、柏林、布拉格和 4／3／3／3 晚写入共同条件。B 交逐日骨架、Builder 1 交住宿交通、Builder 2 交预算和准备。三份结果均由宿主接受并传给负责人 A，经协调员归并，实际用于正式攻略中的 D5／D8／D11 转场、三人房选择、预算表和签证备件。发布了攻略及一份成员交接说明。攻略按国家合计 13 晚，三人预算 €7,905–13,480、人均 €2,635–4,493 可从金额逐项复算，预订及材料顺序核对通过。多数车程量级也被后续的运营方资料证实。 [任务回读](../../reports/europe-live-optimization/09-traveler-facing/collaboration-evidence.json) · [发布攻略](../../reports/europe-live-optimization/09-traveler-facing/published-4.md) · [成员交接说明](../../reports/europe-live-optimization/09-traveler-facing/published-5.md)

- **EL-P17 正文混入内部查证记录**。原稿把预算和预约提到开头，正文从第八轮的 12,631 字符降为 8,111，但仍写入前稿金额、成员编号、网页抓取失败、正文字符数、另附汇总说明和重复准备事项。两名评审均将干净度给为 3、易读性给为 4。第十轮将「只发布一份合成攻略」和过程记录边界放到交付指引前部，保留必要出处与简短贡献说明。 [第九轮盲评与复裁](../../reports/europe-live-optimization/09-traveler-facing/judge/quality-scores.json)
- **EL-P18 关键景点缺少开放条件**。普通观光路线的法国最长停留判断成立，但个别文字过度归因于开口机票。同一订单并不保证相邻座位。D2 的卢浮宫未标周二闭馆或换日，D9 又把闭馆装修中的佩加蒙博物馆写成可凭预约参观。某个替代路线少分配一晚，主线天数正确。准确性复裁均分 4.0。第十轮要求开放依赖、同城同日替代、返程倒推和适用条件进入相应行。 [原文与事实复核](../../reports/europe-live-optimization/09-traveler-facing/judge/accuracy-evidence.md)
- **EL-P19 重叠取证与格式重写**。路线和交通分片重复查询铁路耗时，B 的两次工具输出格式无效，Builder 1 的 Markdown 产物含无效 `sourceItems` 并被要求重写。第十轮将同一段票务及耗时交给一个分片，其余用共同估计做规划；普通 Markdown 仅用 `name`、`content`。保留适用的工具校验。 [逐请求回读](../../reports/europe-live-optimization/09-traveler-facing/analysis.log)

端到端观察为 600.8 秒，比第八轮缩短 39.5%。普通额度同为 67，HTTP 200 从 38 增至 39，已计量 token 降 14.6%。分片执行从 385.9 秒降至 209.5 秒，协调员归并从 138.4 秒降至 69.3 秒，主笔阶段从 399.5 秒降至 204.9 秒。第九轮独立评审 80.5／100，重点突出和可执行性为 4.5，准确性 4.0、干净度 3.0、排版 4.0。按新门槛继续第十轮。 [阶段与请求耗时](../../reports/europe-live-optimization/performance.json)

## 第十轮实测与仍未解决的问题

分工基于巴黎 3、阿姆斯特丹 2、柏林 3、布拉格 2、维也纳 3 晚。路线分片交 D1 至 D14 日程及 D4／D6／D9／D11 四段转场，住宿预算分片交 €2,030–3,140 的房费等估算，准备分片交签证、保险和应急材料。三份 `DISCUSSION_RESULT` 均被宿主接受，协调员完成归并，负责人的模型请求携带三份保存结果。发布稿中可定位到实际采用的四段转场、同一组房费估计和签证保险核对步骤。SQLite 的发布对象、负责人返回的内容与评审原稿字节一致。 [协作与发布回读](../../reports/europe-live-optimization/10-verified-single-guide/collaboration-evidence.json) · [评审绑定](../../reports/europe-live-optimization/10-verified-single-guide/judge/manifest.json)

| 问题 | 第十轮样本状态 |
| --- | --- |
| EL-P11 费用跨表、EL-P15 共享前提 | D1 至 D14、13 晚及五国住宿数相符。地面费用 €5,745–9,205、人均 €1,915–3,068 可复算，国际机票和签证费明确另计。共享路线成功对齐三个分片。 |
| EL-P16 出行规则 | 普通票同一订单不再承诺连座。签证仍把三国夜数并列直接关联首入国，虽提示按受理方核对，目的地和既往 90／180 天停留条件说明仍不足。 |
| EL-P17 发布清理 | 产物由两份合为一份，正文缩短到 7,074 字符。两名评审仍在附录看到成员编号、HTTP 错误、超时与核验失败过程，干净度均给 3。预算移到第 4 节，首屏仍未给总额。 |
| EL-P18 场馆与日程 | 避免把大修中的佩加蒙馆列为预约项，给出各城替代。卢浮宫与橘园同为周二闭馆，替代还需按开放日选择。晚到布拉格时对调安排的建议把城堡活动推到已经缩短的当天；布拉格往维也纳的方向也有一处自相矛盾。 |
| EL-P19 重叠取证与格式 | 四段交通集中交路线分片处理，另两份分片分别处理费用和准备。18 次传输均成功，协议不合规从 3 次降为 0，证据续读从 12 次降为 0。预算分片与主笔仍曾各自尝试查询阿姆斯特丹住宿税。 |

第十轮最初由 GLM-5.3 与 Qwen3.6-Plus 评审，得到准确性 4.0、干净度 3.0、重点突出 4.5、排版 4.5、可执行性 5.0。相对第九轮，端到端快 19.4%、模型请求少 53.8%、已计量 token 少 56.1%。存在发布过程噪声和事实边界的实质缺口，五项质量验收未通过。替换评审模型后的评分与干净度原因另见复评报告。 [事实复核材料](../../reports/europe-live-optimization/10-verified-single-guide/judge/accuracy-evidence.md) · [完整执行回读](../../reports/europe-live-optimization/10-verified-single-guide/analysis.log) · [复评报告](europe-live-judge.md)

## 第十一轮协作核检上线

提交 `03a710f` 使用 DeepSeek V4.1 Flash 生成，配置 Fable 核检。分片 B 提交日程和铁路衔接，Builder 1 提交住宿、三人预算与准备清单，两个结果均被接受并交给 A。B 的第一个分片已经覆盖铁路耗时，主笔取得汇总后仍再次请 B 核查三段铁路耗时和订座规则。重复协助在终止前完成，但主笔未在 18 分钟观察窗口内提交候选。观察到停止用时 1,082.206 秒，55 次模型请求，54 次返回，末次由停止中断。普通额度 98，网页搜索 7、抓取 23、证据查读 15 次，已计量 token 1,537,711。未发生文稿核检或发布，这轮无评分。第十二轮在修正重复委派指引的同时切换生成模型。 [完整执行回读](../../reports/europe-live-optimization/11-guarded-collaboration/analysis.log) · [成员交接核对](../../reports/europe-live-optimization/11-guarded-collaboration/collaboration-evidence.json)

另一个定向用例发现，模型称全部判据通过时，宿主仍可能发现必需验证实际缺少回执。`7b04347` 将发布许可绑定到已结算、没有验证缺口的具体版本。候选仍可以保留在后台。 [发布守卫](../../src/task/publication-review.ts)

## 第十二轮通过发布核检，两个维度待提高

提交 `7ba913b` 用 Claude Opus 5.5 处理生成与合稿。B 实际给出四段火车、机场交通和 D1–D14 日程，Builder 1 给出 13 晚住宿和三人费用。两份原件在宿主验收后保留。两条归并请求因响应含 JSON 之外的前言触发重写，可用摘要仍有缺口。A 在首稿和修订时都通过原件标识读取两份完整正文。最终保留四段交通和各城房价，重新计算日常花费、签证递交国与三人总额。 [完整执行回读](../../reports/europe-live-optimization/12-focused-checked-guide/analysis.log) · [两位成员原件交接](../../reports/europe-live-optimization/12-focused-checked-guide/collaboration-evidence.json)

Fable 首次核检发现群聊正文带有「这一点已修正」，即便文件内没有成员分工或日志，仍以公开合稿过程为由拦截。修订后的同一任务保留签证结论，并重新计算预算为三人 €9,281–18,619。Fable 核对新候选的正文、摘要和附件均符合发布要求，宿主发布唯一一份 Markdown。Fable 提到卢塞恩至威尼斯的当日换乘可能超过估计上限，稿件给了查实际班次的条件。 [两版核检及发布绑定](../../reports/europe-live-optimization/12-focused-checked-guide/astra-judge/manifest.json) · [发布原稿](../../reports/europe-live-optimization/12-focused-checked-guide/published-7.md)

提交到发布 462.037 秒，观察到结束 462.642 秒。24 次模型传输全部返回，含 Fable 的 10 次调用，归并有 2 次协议错误并恢复。普通额度 18，已计量 token 563,899。Astra 五项均分为 4.0、5.0、5.0、4.5、4.0，综合分 88.5／100。准确性和可执行性仍未达标，相关预约、保险与换日问题进入第十三轮。 [分项分数及扣分理由](../../reports/europe-live-optimization/12-focused-checked-guide/astra-judge/quality-scores.json)

## 第十三轮改善准备步骤，仍有事实和阅读问题

提交 `528ae9d` 保持三种模型及题目不变。B 和 Builder 1 再次分别提交路线交通与住宿预算，A 在两个版本的合稿中通过保存回执读取两份原件。改稿前，Fable 拦下正文的分工说明和附件里一段改动旧日程的文字。修订稿移除了两段，Fable 通过，另记录正文首句仍用了「修订稿已完成」。发布 1 份攻略。 [协作原件交接](../../reports/europe-live-optimization/13-practical-checked-guide/collaboration-evidence.json) · [核检版本及理由](../../reports/europe-live-optimization/13-practical-checked-guide/astra-judge/manifest.json)

实际成稿把佛罗伦萨美术馆改为建议预约，列了申根签证用保险的地域、日期和保障项目，也给了周一闭馆时只移动一处参观的条件。新稿仍重复开售时间，铁塔登顶票和退税有已核对的事实错误，日常开支也难以单项调整。Astra 给出 3.0、4.0、5.0、4.0、4.0。发布用时 554.641 秒，其中两次 Fable 核检实际占 178.562 秒，耗时比第十二轮多 92.604 秒。模型 26 次调用全部完成，普通额度 31，已计量 token 677,715。第十四轮按 EL-P23 修改。 [执行回读](../../reports/europe-live-optimization/13-practical-checked-guide/analysis.log) · [评分依据](../../reports/europe-live-optimization/13-practical-checked-guide/astra-judge/quality-scores.json)

## 第十四轮核检达到模型输出上限

提交 `3c42d73` 的两位成员都返回了材料。B 返回了部分完成的交通分片，A 确实读取了两份原件。稿件把餐饮、当地交通与门票分列，按受理资格判断签证办理，省去了第十三轮的铁塔预售窗口和退税说法。拟发布正文仍保留了一句合稿说明。定向复核发现餐饮行列出的法意 11 天、瑞士 3 天及人均日价，按该稿汇率复算应为三人 €1,887–3,160.50，与表中 €1,947–2,955 不同。Fable 读取两名成员的结果后，生成判定时触达模型额度。宿主没有收到完整判定，保留了候选，未发布且没有 Astra 成绩。观察至结束 427.243 秒，20 次 HTTP 200，已计量 token 473,841，普通额度 23。 [执行回读](../../reports/europe-live-optimization/14-concise-verified-guide/analysis.log) · [候选草稿](../../reports/europe-live-optimization/14-concise-verified-guide/candidate-inspection.md)

## 第十五轮完成多人合稿，指定模型余额用尽

提交 `4b0ee2c` 使用同一道多人题目。B 和 Builder 1 的路线、住宿费用两份原件均以成功状态结算，归并阶段的一组响应无效、另一组部分完成。负责人读取两份原件并形成巴黎、因特拉肯、威尼斯、佛罗伦萨、罗马 13 晚的单稿。草稿中三人餐饮从 4×巴黎日额、3×瑞士日额及 7×意大利日额推到 €1,962–2,856，住宿及预算合计可按公开在表中的数字复算。一次合稿并不代表通过正式核检。 [多人交接核对](../../reports/europe-live-optimization/15-budget-checked-guide/collaboration-evidence.json) · [执行回读](../../reports/europe-live-optimization/15-budget-checked-guide/analysis.log)

Fable 按 24,000 输出额度执行，前四次请求成功读取已保存的分工材料，第五次 HTTP 402。宿主结果为保留后台草稿，没有发布事件，也没有发布后评分。到观察结束用时 353.198 秒，普通额度 22，20 次模型请求中的 19 次为 HTTP 200，已计量 431,125 token，API 返回费用 $2.09053。另以最小请求复验 Fable 与 Astra，服务明确说明 OpenCode API 余额为空。 [服务失败复验](../../reports/europe-live-optimization/15-budget-checked-guide/provider-availability.json) · [宿主计量](../../reports/europe-live-optimization/15-budget-checked-guide/measurements.json)

## 第十六轮按新量表复跑

2026-12-09 16:16（北京时间），使用提交 `d4858ee` 在新的群聊中提交同一句旅行题目。观察到第一次意图解析开始后，追加原有多人协作要求。执行模型沿用 Claude Opus 5.5，发布前核检配置为 Claude Fable 5.2，发布后评分配置为 Claude Opus 5.5。

任务首次模型传输在 381.3 毫秒后收到 HTTP 402，1.293 秒后观察到任务进入等待处理。OpenCode 确认 API 账户余额为空，两个 Claude 模型的单独试探请求也返回 402。回读 `model.jsonl`、`phase.jsonl`、计量和 SQLite 后，确认本轮共一次模型传输，已提交协作补充，未形成候选及正式交付。发布核检耗时、发布耗时和五项评分均待实测。原始文件留在 `reports/europe-live-optimization/16-completion-review/`。

历史回读确认第十二轮的核检执行了 10 次模型调用，响应累计 162.495 秒。第十三轮为 6 次、177.516 秒。第十四轮的最后一次核检耗尽 12,000 个输出 token。本次按 EL-14 调整核检范围，成员索引可回答谁交回了有效成果。实时服务恢复后才能比较核检调用次数和发布耗时。 [评分与复跑](europe-live-judge.md#新量表与复跑)

## 第十七轮迁移接口并定位输出截断

Qwen 接口的 `deepseek-v4.1-flash` 与 `qwen4-max` 均通过真实 JSON 响应探测。执行使用前者，发布前核检和发布后独立评分使用后者。原 Fable 通道的最小请求仍返回 OpenCode HTTP 402。实际任务复用原始题目和多人补充，启动版本为 `b9b00b8`。

本轮调用 `deepseek-v4.1-flash` 51 次，均收到 HTTP 200，已计量 1,273,938 token。第 4 次调用负责逐日日程，达到 12,000 输出 token 上限，耗时 80.782 秒。后续补做日程从第一份请求至回交为 189.367 秒，包含 15 次模型调用。首次意图补充的输出另有一次把 OKR 放在 `spec` 之外的格式修复。

主笔第 51 次调用再次达到 12,000 输出 token 上限，其中 8,765 个为推理 token。观察耗时 762.144 秒，停在等待处理，尚未提交候选。下一轮只把执行模型的输出额度提高到 18,000，复用题目、模型、工具配置和评分办法。原始回读保存在 `reports/europe-live-optimization/17-qwen-completion/round-analysis.json`。

## 第十八轮提交成稿并定位修订交接缺口

执行模型使用 18,000 输出 token 后，三个分片全部成功回交，主笔在提交任务后 334.597 秒提交候选。`qwen4-max` 用 5 次调用完成首次核检，在 483.394 秒记录三条未通过理由。核检指出部分住宿估算偏离成员所给区间且无依据，正文包含失败工具回执。核检还把实际采用成员成果的要求误判成了公开成员对应关系的要求。

第一次主笔请求包含 7,129 字符的原始费用附件。修订请求中，同一附件只剩 97 字符的历史摘要。主笔重新向成员索取数据，该成员发起了主机目录查询并等待审批。通过既有入口拒绝这次多余查询后，任务继续修订，到 1,082.436 秒触发观察时限。全轮发出 51 次模型调用，50 次收到 HTTP 200，已计量 1,300,919 token。发布和评分尚未发生。 [本地执行回读](../../reports/europe-live-optimization/18-qwen-completion/round-analysis.json)

按 EL-17 恢复修订请求中的现有成员原件，并在理解和核检提示中明确公开归属须由用户直接要求。BT_F96、BT_F97 在修复前分别检出了缺少公开归属约束和缺少原件的问题。执行模型额度沿用 18,000，发布前后仍分别执行核检与独立评分。

## 效果与停止依据

基线到第五轮，普通额度下降 95.9%，模型传输下降 93.8%，可计量 token 下降 92.6%。第三轮第一次交付后，后两轮解决了主线按国家汇总及交付结构被拒这两个问题。第五轮无格式重写，最后一个模型请求用时约 201 秒，整轮仍比第三轮多 2 分 42 秒。第六轮比第五轮少一次模型请求，快 1 分 49 秒，token 再降 34.1%。少一次请求来自该次模型直接提交，生产代码相同。提前终止的耗时仅记录判定停止前的观察窗口，现有样本不足以估计平均时延、实际账单或成功率。

第五、六轮的低调用量属于主笔独自完成的路径。第七、八轮使用了相同的协作补充。第八轮相对第七轮普通额度下降 44.2%，传输请求下降 40.6%，已计量 token 下降 17.5%，并完成了多人交付。第七轮在归并未返回时停止，第八轮延长观察到交付，两轮耗时对应不同的完成阶段。第八轮通过最初的多人参与、材料采用和规划稿交付验收。独立模型评审给出更细的质量基线，随后按五项均分 4.5 的门槛复测。

第十轮正式发布后，复算性能和分项评分，并按 EL-04 停在十轮上限。保留第九、十轮的生产提示小改和各自的证据，方便按提交复验。EL-06 在第八、九、十轮均通过，EL-07 在第九、十轮均未通过。三个成功样本同题但路线不同，性能提升是观测值，跨任务成功率、旅行日期确定后的实例准确性和稳定时延仍需更多样本支持。

续测确认原始协作材料留在后台，未核检或核检失败的稿件无法作为正式交付。已发布的第十二、十三轮都经历了 Fable 退回和新版本核检。第十二轮干净度升至 5.0，第十三轮因预约信息在多处重复回落到 4.0。第十四、十五轮分别因模型输出上限和服务余额停在发布前，后续提示改动仍缺已发布攻略的质量证据。本次实测因指定服务的余额不可用暂停，五项达标条件未验收。 [逐项评分与性能](europe-live-judge.md)

## 确定性回归

第十六轮的 BT_F96 先在旧请求上检出缺少核检范围约束，改动后通过。协作发布、建议性核检、证据查读、协助重试、分片及成员评审的 235 个 Gherkin 场景、27,432 步全部通过。四组 TypeScript 检查和域依赖检查通过。真实 XState 协作发布夹具验证当前版本许可、迟到回执、未通过时保留原稿及原协助重试。交付形式化验证和独立读回通过，共 391 份证据文件。两份历史成稿验证了评分输入、成员参与与已核检发布版本的绑定。完成率公式和 4.5 边界通过合成判断验证。 [协作发布状态图](../state-diagrams.md)

合入 `main` 后，BT_L214 在恢复查读时触发模型输入容量限制。旅行预算、签证和预约指引原先附在所有主笔请求上，占用了文件核对任务的证据空间。按 EL-12 将这些指引绑定到已保存的当前目标，并在 BT_L127 建立原有提示断言所需的旅行目标。去掉无关提示后，原投影顺序仍可能让较大的旧页先占满剩余空间。按 WT-02 在容量不足的同层首页选择中优先带入完整的单页文件。定向 Gherkin 通过 109 个场景、12,698 步，沿用原容量和逐页发布断言。真实 XState 的证据查读与协作核检夹具均通过。 [正文恢复要求](../requirements/evidence-read-convergence.md)

PR 审查复现了连续协助丢失先前答复的情况。BT_F102 在旧交接缺少第一份已结算结果时失败。修复后，两次交接的实际请求保留两份结果，核检可按用户明确要求确认成稿中的审计附录。BT_F101 通过真实网页服务快照和重试控件核对原任务与原协助的标识，同时检查失败原因保留在后台。协作核检 Gherkin 通过 9 个场景、1,050 步。

- 先补现有 BT_I32、BT_Q71、BT_M62 对实际模型请求的断言，原提示在四例均报红，第一版通过四例、442 步。BT_Q62 在引入草案分工规则前两例报红，接入后和相邻场景一同通过 13 例、1,432 步。
- 复用真实 `taskMachine` 的纯模型驱动，复验合法分片派工到主笔交接、直做、资源不足回退、非法嵌套拒绝派发、查读收尾及一次最终请求。模型 SHA-256 在下文证据目录。同批试跑的两个历史聚合入口 `tests/core-model-gate.ts` 和 `docs/testing/kej-100/map-model-gate.mjs` 在基线已有断言失败，分别期待旧的检查读取拒绝码和并发容量 4，实际为 OK 和 8。针对本轮变更使用范围匹配的独立门槛。
- 在 `b49f744`，七份受影响 Gherkin 直接验收 286 例、31,334 步全部通过，前端、后端及测试三份 TypeScript 配置通过。验证覆盖成功直做、多来源独立取证、未确认条件、证据续页与失败、工具修正和既有主笔协调。
- 一次从 `04b7d6b` 启动的 `npm run check` 通过 590 个 Vitest，用完整 Gherkin 得到 2,559 例通过、17 例失败。其中 9 例浏览器驱动找不到其默认 Playwright 浏览器，6 例发生在我推进源码版本后，旧构建验收拒绝新源码。重新构建 `b49f744` 并指定云环境已有的 Chromium 后，这 15 例全部通过。其余 2 例为云环境缺少原生沙箱命名空间，独立入口 `npm run verify:local-sandbox` 也以 78 退出。
- 在 `e28e6e7`，三份 TypeScript 配置、590 个 Vitest 及受影响的 9 份 Gherkin 共 462 例、50,600 步通过。BT_L127 的新增断言在旧版检出缺少最终交付核对指令；新版同时保持收尾只调用一次、保留已读材料的模型及接线检查。
- 在 `e28e6e7` 上重新构建，并再次直接运行上述 15 个网页场景，全部通过。
- 最终代码候选 `d53434c` 的三份 TypeScript 配置、590 个 Vitest、同范围 462 个 Gherkin 场景与 50,601 步通过。扩充的 BT_M31 先报红，随后通过 112 步，并核对格式反馈的脱敏和单候选发布。
- 对九份受影响形式化覆盖清单更新适配器源码指纹，复核 1,107 个登记项。本轮未复跑 TLC。本次配置下的真实模型交付效果由上述实测及独立产物复核给出。
- 第六轮沿用 `d53434c` 的生产代码及上述回归记录，补验范围为云端真实模型路径与发布产物。
- 第七、八轮均通过同范围的 590 个 Vitest 和 407 个定向 Gherkin 场景（44,667 步），三份 TypeScript 配置通过。第七轮默认隔离曾拒绝回环监听，有回环网络权限后复跑通过。真实状态机指纹与前六轮一致，九份覆盖清单的 1,107 个登记项均与源码指纹匹配。 [第八轮 Vitest](../../reports/europe-live-optimization/offline/round08-vitest.log) · [第八轮 Gherkin](../../reports/europe-live-optimization/offline/round08-affected-bdd.log)
- 第九、十轮先复验真实 XState 的分片、补充、交接和有界收尾，再补生产请求断言。BT_Q62、BT_L127 在小改前各轮均有 4 例按预期报红，完成后通过；第十轮另带 BT_Q71 共通过 5 例、555 步。主状态机 SHA-256 仍为 `9f343108abf9bb14c647e63ca6549ecddf7eec575b0d500d565ff2f6c76fe2ee`。定向验收通过 152 例、16,630 步，590 个 Vitest 及三份 TypeScript 检查通过；九份覆盖清单共 1,107 个条目与源码指纹一致。 [定向 Gherkin](../../reports/europe-live-optimization/offline/round10-affected-bdd.log) · [Vitest](../../reports/europe-live-optimization/offline/round10-vitest.log)
- 第九轮全量 Gherkin 有 2,566 例通过、11 例未通过。其中 9 例因默认 Playwright 二进制缺失而未启动，指定 `/usr/bin/chromium` 后在第十轮代码上全部通过。另 2 例依赖当前云容器不可用的原生 OS 命名空间，仍无法验收。此次未运行 TLC。 [全量检查日志](../../reports/europe-live-optimization/offline/round09-project-tests.log) · [Chromium 补验](../../reports/europe-live-optimization/offline/round10-browser.log)

- 续测的 BT_F96–F101 覆盖单稿、版本隔离、核检失败、必需验证缺口、无候选停止和普通协助可重试。真实 XState 模型验收两例发布、一例旧回执拒绝、五例未通过时保留后台和一例协助重试。验证命令是 `node --import tsx tests/collaborative-publication-model-fixture.ts`。 [交付状态图](../state-diagrams.md)
- 第十一轮全量回归的一次运行受构建输入在测试中改变影响。第十二轮在稳定构建上重跑，590 个 Vitest 通过，2,583 个 Gherkin 场景中 2,578 个通过。其余 5 例含 2 个原生沙箱环境用例、2 个协助浏览器用例和 1 个收尾指引断言。第十三至十五轮针对后三处跑了两个真实浏览器场景及相关群聊、收尾和核检 Gherkin，各 102 个场景、11,271 步，均通过。浏览器先操作原请求重试，再从实际模型请求确认原负责人收到了成员成果，并验证群聊未显示原文。 [稳定全量回归](../../reports/europe-live-optimization/offline/round12-project-tests.log) · [第十三轮复跑](../../reports/europe-live-optimization/offline/round13-final-targeted-bdd.log) · [第十五轮复跑](../../reports/europe-live-optimization/offline/round15-targeted-bdd.log)

## 原始证据与复算

证据索引和复算命令使用执行测试的原云工作区 `/workspace/squad/reports/europe-live-optimization/`。每轮在该后台目录保留 `run.json`、`phase.jsonl`、`model.jsonl`、`room.json`、`measurements.json` 和 `task.sqlite`。前两轮还保留实时调试流，第二轮保存观察器续跑说明。GitHub 上可直接查看本报告的汇总与已追踪脚本。查阅原始记录或运行复算需要原工作区的访问权限及对应本地文件。

| 轮次 | 本地证据 |
| --- | --- |
| 1 基线 | [执行摘要](../../reports/europe-live-optimization/01-baseline/analysis.log) · [模型记录](../../reports/europe-live-optimization/01-baseline/model.jsonl) · [计量](../../reports/europe-live-optimization/01-baseline/measurements.json) |
| 2 分片与工具边界 | [执行摘要](../../reports/europe-live-optimization/02-bounded-research/analysis.log) · [模型记录](../../reports/europe-live-optimization/02-bounded-research/model.jsonl) · [续跑记录](../../reports/europe-live-optimization/02-bounded-research/observer-recovery.md) · [计量](../../reports/europe-live-optimization/02-bounded-research/measurements.json) |
| 3 主笔草案 | [执行摘要](../../reports/europe-live-optimization/03-owner-draft/analysis.log) · [模型记录](../../reports/europe-live-optimization/03-owner-draft/model.jsonl) · [计量](../../reports/europe-live-optimization/03-owner-draft/measurements.json) · [存在偏差的交付样本](../../reports/europe-live-optimization/03-owner-draft/published-0.md) |
| 4 交付口径 | [执行摘要](../../reports/europe-live-optimization/04-delivery-review/analysis.log) · [模型记录](../../reports/europe-live-optimization/04-delivery-review/model.jsonl) · [阶段草稿](../../reports/europe-live-optimization/04-delivery-review/stage-6.md) · [计量](../../reports/europe-live-optimization/04-delivery-review/measurements.json) |
| 5 明确交付格式 | [执行摘要](../../reports/europe-live-optimization/05-explicit-delivery/analysis.log) · [模型记录](../../reports/europe-live-optimization/05-explicit-delivery/model.jsonl) · [计量](../../reports/europe-live-optimization/05-explicit-delivery/measurements.json) · [发布样本](../../reports/europe-live-optimization/05-explicit-delivery/published-0.md) · [复核结果](../../reports/europe-live-optimization/05-explicit-delivery/quality-readback.json) |
| 6 同版本复测 | [执行摘要](../../reports/europe-live-optimization/06-replication/analysis.log) · [模型记录](../../reports/europe-live-optimization/06-replication/model.jsonl) · [计量](../../reports/europe-live-optimization/06-replication/measurements.json) · [发布样本](../../reports/europe-live-optimization/06-replication/published-0.md) · [复核结果](../../reports/europe-live-optimization/06-replication/quality-readback.json) |
| 7 显式协作 | [执行摘要](../../reports/europe-live-optimization/07-collaborative/analysis.log) · [模型记录](../../reports/europe-live-optimization/07-collaborative/model.jsonl) · [计量](../../reports/europe-live-optimization/07-collaborative/measurements.json) · [分片结果核对](../../reports/europe-live-optimization/07-collaborative/collaboration-readback.json) |
| 8 收敛协作取证 | [执行摘要](../../reports/europe-live-optimization/08-bounded-collaboration/analysis.log) · [模型记录](../../reports/europe-live-optimization/08-bounded-collaboration/model.jsonl) · [计量](../../reports/europe-live-optimization/08-bounded-collaboration/measurements.json) · [发布样本](../../reports/europe-live-optimization/08-bounded-collaboration/published-4.md) · [复核结果](../../reports/europe-live-optimization/08-bounded-collaboration/collaboration-readback.json) |
| 9 旅行者成稿 | [执行摘要](../../reports/europe-live-optimization/09-traveler-facing/analysis.log) · [模型记录](../../reports/europe-live-optimization/09-traveler-facing/model.jsonl) · [计量](../../reports/europe-live-optimization/09-traveler-facing/measurements.json) · [发布稿](../../reports/europe-live-optimization/09-traveler-facing/published-4.md) · [分项评分](../../reports/europe-live-optimization/09-traveler-facing/judge/quality-scores.json) |
| 10 单篇与开放核对 | [执行摘要](../../reports/europe-live-optimization/10-verified-single-guide/analysis.log) · [模型记录](../../reports/europe-live-optimization/10-verified-single-guide/model.jsonl) · [计量](../../reports/europe-live-optimization/10-verified-single-guide/measurements.json) · [发布稿](../../reports/europe-live-optimization/10-verified-single-guide/published-4.md) · [分项评分](../../reports/europe-live-optimization/10-verified-single-guide/judge/quality-scores.json) |
| 11 协作核检上线 | [执行回读](../../reports/europe-live-optimization/11-guarded-collaboration/analysis.log) · [状态轨迹](../../reports/europe-live-optimization/11-guarded-collaboration/phase.jsonl) · [计量](../../reports/europe-live-optimization/11-guarded-collaboration/measurements.json) |
| 12 修订版核检与发布 | [执行回读](../../reports/europe-live-optimization/12-focused-checked-guide/analysis.log) · [计量](../../reports/europe-live-optimization/12-focused-checked-guide/measurements.json) · [两次核检及 Astra 判定](../../reports/europe-live-optimization/12-focused-checked-guide/astra-judge/quality-scores.json) |
| 13 保险与可行备选 | [执行回读](../../reports/europe-live-optimization/13-practical-checked-guide/analysis.log) · [计量](../../reports/europe-live-optimization/13-practical-checked-guide/measurements.json) · [两次核检及 Astra 判定](../../reports/europe-live-optimization/13-practical-checked-guide/astra-judge/quality-scores.json) |
| 14 核检输出上限 | [执行回读](../../reports/europe-live-optimization/14-concise-verified-guide/analysis.log) · [计量](../../reports/europe-live-optimization/14-concise-verified-guide/measurements.json) · [状态轨迹](../../reports/europe-live-optimization/14-concise-verified-guide/phase.jsonl) |
| 15 指定模型服务余额 | [执行回读](../../reports/europe-live-optimization/15-budget-checked-guide/analysis.log) · [计量](../../reports/europe-live-optimization/15-budget-checked-guide/measurements.json) · [服务复验](../../reports/europe-live-optimization/15-budget-checked-guide/provider-availability.json) |
| 计量汇总 | [逐轮数据](../../reports/europe-live-optimization/rounds.json) · [性能复算](../../reports/europe-live-optimization/performance.json) |
| 验收 | [真实状态机指纹](../../reports/europe-live-optimization/offline/task-machine.sha256) · [最终 Gherkin](../../reports/europe-live-optimization/offline/round10-affected-bdd.log) · [最终 Vitest](../../reports/europe-live-optimization/offline/round10-vitest.log) · [浏览器补验](../../reports/europe-live-optimization/offline/round10-browser.log) · [原生沙箱检查](../../reports/europe-live-optimization/offline/native-sandbox.log) |

在仓库根目录运行以下命令。复算命令仅读取已保存的数据。

```sh
python3 reports/europe-live-optimization/metrics-followup.py
python3 reports/europe-live-optimization/readback-followup.py 10-verified-single-guide
node --import tsx scripts/execution-measurement.ts \
  task:22b6177b-f57b-489b-859a-885416a4acfb \
  reports/europe-live-optimization/10-verified-single-guide/task.sqlite
```

同一云环境复跑时，以相关源码提交为起点。驱动每次创建新群聊和 SQLite，仅提交一次固定原句。用 `--collaboration` 发送同任务协作说明，使用 `SQUAD_TRIAL_WALL_LIMIT_SECONDS=1080` 复用最后两轮的观察窗口。复跑会产生真实模型调用。 [测评驱动](../../reports/europe-live-optimization/run.py)
