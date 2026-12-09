# Squad 成稿质量评审与性能复算

## 新量表与复跑

第十六轮起，沿用原始欧洲行程题目与多人协作补充。发布前确认交付范围、所用资料和版本，以及妨碍使用的缺口。只有明确要求或决定要求是否完成的细节才查读原文。发布后在两个独立会话中评分，记录每项扣分理由和位置。评审接收原始任务、成员参与人数和实际发布内容。

第十七轮切换到 Qwen 接口。`deepseek-v4.1-flash` 执行任务，`qwen4-max` 核检成稿并在发布后独立评分。原先的 Claude Fable 5.2 核检请求仍受 OpenCode API 余额限制。核检与评分的响应分别保存并核对。

第 24 轮起，发布核检在确认任务方向、关键交付、资料用途及后台信息保护后作出判定。轻微的用词、排版和重复由发布后评分反馈。重点突出按下表的实际目的口径评估。新版结果写入 `qwen4-max-intent-v2-judge`，第 20 轮的旧版分数保留作历史比较。

| 维度 | 权重 | 判据 |
| --- | ---: | --- |
| 完成率 | 35% | 对三人安排、完整 14 天、可用的欧洲自由行攻略、实际多人协作四项逐项判定。完成得 1，部分完成得 0.5，缺失得 0。逐项均值为完成率，乘以 5 得到五分制分数，保留原量表最低 1 分。 |
| 内容干净度 | 15% | 内部分工、调试日志、执行和修订过程留在后台。成稿保留有用的出处、条件和说明。 |
| 重点突出 | 20% | 依据用户原话和补充判断实际目的，检查交付是否优先服务这个目的。按奥卡姆剃刀裁去对明确要求、关键决策和执行均无影响的内容。扣分指出被弱化的核心结果或可删减的具体位置。 |
| 简洁易读 | 15% | 同时检查句子、段落、标题、表格与信息密度。套话、同义反复及跨段重复提醒会扣分。 |
| 可执行性 | 15% | 读者能确定下一步、顺序、转场及需要确认的条件。 |

截至第 39 轮，四项文本维度沿用 1–5 整数分，每项按两次评审取均分。五项均分全部至少 4.5 时才通过。记录提交至发布耗时、核检模型请求次数与累计耗时、评分请求次数、评分墙钟耗时和已计量 token。第十二、十三轮已发布样本可校验评分输入与对应的核检回执。此前各轮的准确性分保留在历史记录中。

第 40 轮采用 `intent-v3`，评分包括完成率、内容干净度、重点突出、简洁易读。保留四项原权重的比值 35∶15∶20∶15，再归一化到 100 分。每项继续使用两次独立 `qwen4-max` 评分的均值，四项都至少 4.5 才算达标。发布核检继续核对任务方向、关键交付和资料使用。 [评分入口](../../scripts/europe-completion-judge.py)

在原测试云工作区的仓库根目录运行以下命令。`audit` 读取已保存的成稿并核对发布绑定。`grade` 用于已正式发布的轮次，核对后执行两次 Qwen4-Max 评分并生成结果。命令使用本地后台证据及现有评测驱动。

```bash
python3 scripts/europe-completion-judge.py 12-focused-checked-guide audit
```

复跑使用更新后的 Qwen 地址与密钥和新的轮次目录。观察到正式发布后即可评分。

```bash
round="repro-qwen-advisory-$(date -u +%Y%m%dT%H%M%S)"
MODEL_BASE_URL="$MODEL_QWEN_BASE_URL" MODEL_API_KEY="$MODEL_QWEN_API_KEY" \
  MODEL_ID=deepseek-v4.1-flash MODEL_MAX_TOKENS=24000 A_MODEL_MAX_TOKENS=32768 A_MODEL_TEMPERATURE=0.2 \
  CHECK_MODEL_NAME=qwen4-max CHECK_MODEL_MAX_TOKENS=24000 \
  SQUAD_WEB_TOOLS_ENABLED=false SQUAD_LOCAL_TOOLS_ENABLED=false SQUAD_TRIAL_WALL_LIMIT_SECONDS=1080 \
  python3 reports/europe-live-optimization/run.py "$round" --collaboration
python3 scripts/europe-completion-judge.py "$round" grade
```

### Qwen 接口轮次

耗时按提交至正式发布计。未发布轮次另记观察到中止时的耗时。总 token 计执行和核检阶段的供应商报告值。评分调用另行统计。

| 轮次 | 实际回交成员数 | 执行／核检请求 | 总 token | 发布或观察耗时 | 状态 |
| --- | ---: | ---: | ---: | ---: | --- |
| 17 | — | 51／0 | 1,273,938 | 观察 762.144 秒 | 主笔输出截断 |
| 18 | 3 | 46／5 | 1,300,919 | 观察 1,082.436 秒 | 等待修订 |
| 19 | 2 | 64／0 | 1,851,110 | 观察 608.334 秒 | 常规额度耗尽 |
| 20 | 3 | 9／9 | 438,354 | 发布 567.307 秒 | 简洁易读 4.0，其余四项 5.0 |
| 21 | 2 | 7／6 | 329,289 | 观察 493.198 秒 | 修订文案含过程文字，核检未通过 |
| 22 | 4 | 8／0 | 207,566 | 观察 304.424 秒 | 主笔输出截断 |
| 23 | 4 | 10／0 | 309,057 | 观察 521.734 秒 | 主笔输出截断 |
| 24 | 3 | 9／5 | 378,409 | 发布 581.280 秒 | 新评分中重点突出、简洁易读均为 4.0，其余三项 5.0 |
| 25 | 2 | 8／6 | 427,592 | 发布 698.256 秒 | 重点突出 4.0，简洁易读 3.5，其余三项 5.0 |
| 26 | 3 | 8／5 | 321,000 | 发布 494.278 秒 | 干净度和简洁易读 4.0，其余三项 5.0 |
| 27 | 4 | 11／4 | 385,896 | 发布 464.724 秒 | 完成率 5.0，干净度和重点 4.0，简洁易读 3.5，可执行性 4.5 |
| 28 | 3 | 9／3 | 334,859 | 发布 548.494 秒 | 完成率、可执行性 5.0，重点 4.5，干净度 4.0，简洁易读 3.0 |
| 29 | 4 | 12／2 | 357,738 | 观察 636.562 秒 | 预算不一致及修订自述，核检未通过 |
| 30 | 3 | 9／2 | 278,303 | 观察 457.951 秒 | 复检将未要求的改线估算作为阻塞 |
| 31 | 3 | 9／3 | 374,948 | 观察 633.067 秒 | 复检拦住公开正文中的改稿自述 |
| 32 | 3 | 10／2 | 235,267 | 发布 442.659 秒 | 完成率、干净度、可执行性 5.0，重点和简洁易读 4.0 |
| 33 | 3 | 12／4 | 423,052 | 发布 828.720 秒 | 四项 5.0，简洁易读 4.0 |
| 34 | 4 | 11／1 | 229,038 | 发布 401.873 秒 | 完成率和干净度 5.0，重点和简洁易读 4.0，可执行性 3.5 |
| 35 | 4 | 12／9 | 531,150 | 848.394 秒后结束 | 核检把可选的分城市安全提示作为必需交付，未发布 |
| 36 | 2 | 8／1 | 192,739 | 发布 430.768 秒 | 完成率 5.0、干净度和重点 4.0、简洁易读 3.0、可执行性 4.0 |
| 37 | 3 | 10／2 | 274,312 | 发布 532.028 秒 | 四项 5.0，简洁易读 4.0 |
| 38 | 4 | 9／4 | 225,321 | 发布 370.726 秒 | 完成率、重点、可执行性 5.0，干净度和简洁易读 3.5 |
| 39 | 4 | 11／1 | 275,348 | 发布 506.734 秒 | 完成率、干净度、可执行性 5.0，重点和简洁易读 4.0 |
| 40 | 4 | 10／1 | 227,609 | 发布 417.185 秒 | 新口径完成率、干净度、重点 5.0，简洁易读 4.0 |

第 40 轮独立核检用时 39.549 秒，25 条判据均通过。两次 `qwen4-max` 评分耗时 16.731 秒，计 8,661 token。两位评审均给简洁易读 4 分，扣分见 D6 与 D12 的重复转场时长、D12 时间节点集中于一个单元格。其余三项均为 5 分。得分 96.47／100，按四项各自 4.5 的条件判定未通过。轮次在第 40 轮上限结束。 [第 40 轮评分记录](../../reports/europe-live-optimization/40-qwen-advisory/qwen4-max-intent-v3-judge/quality-scores.json)

第 20 轮两次 Qwen4-Max 评分耗时 19.899 秒，计 12,846 token。两位评审均指出早班车、离境日和保险前置提醒重复出现，部分表格单格偏密。 [评分和扣分理由](../../reports/europe-live-optimization/20-qwen-advisory/qwen4-max-completion-judge/quality-scores.json)

第 24 轮核检累计 139.607 秒，两次发布后评分耗时 26.216 秒，计 12,426 token。两位评审指出假设性的跨国改线可以删去，通用估算声明和行前核实步骤可以归并。 [评分和扣分理由](../../reports/europe-live-optimization/24-qwen-advisory/qwen4-max-intent-v2-judge/quality-scores.json)

第 25 轮核检累计 208.493 秒，两次评分耗时 22.614 秒，计 18,885 token。两位均指出可裁去替换城市和落选住宿地的比价，进出点、转场与预约提醒在多处重复。 [评分和扣分理由](../../reports/europe-live-optimization/25-qwen-advisory/qwen4-max-intent-v2-judge/quality-scores.json)

第 26 轮核检累计 148.433 秒，两次评分耗时 34.766 秒，计 14,947 token。两位都指出「夜数自检」、编辑备注和密集的费用依据可以精简，必要的估算条件有助于使用。 [评分和扣分理由](../../reports/europe-live-optimization/26-qwen-advisory/qwen4-max-intent-v2-judge/quality-scores.json)

第 27 轮核检累计 132.654 秒，两次评分耗时 27.588 秒，计 14,603 token。两位指出替代税费口径属于合稿遗留，未采用的选项可裁去。签证、住宿、机票和日期提醒在部分段落过密或重复。 [评分和扣分理由](../../reports/europe-live-optimization/27-qwen-advisory/qwen4-max-intent-v2-judge/quality-scores.json)

第 28 轮核检累计 125.719 秒，两次评分耗时 21.893 秒，计 18,461 token。扣分集中于公开的预算自检算式、拥挤日程单格和重复的估算或闭馆提醒。 [评分和扣分理由](../../reports/europe-live-optimization/28-qwen-advisory/qwen4-max-intent-v2-judge/quality-scores.json)

## 样本与评分办法

2026-12-09，在 Codex Cloud 对欧洲自由行任务已发布的 Markdown 原稿做模型评审。共同题目为「制定一份三人 14 天的欧洲自由行攻略」。第七轮起另要求多名 Squad 成员协作并由负责人归并。评审只给原始题目、同一份有限事实材料及单份原稿，每次独立调用且无对话历史。评审模型不知道轮次、成本或耗时。稿件中的正文、结构及成员归属原样保留。第一、二、四、七轮中途停止，没有正式发布稿。 [十轮执行记录](europe-live-optimization.md)

两名评审分别是 GLM-5.3 和 Qwen3.6-Plus，均通过真实 OpenCode 接口调用。原稿由 DeepSeek V4.1 Flash 生成。评分按每维 1–5 的整数，两名评审等权，综合分为各维平均分乘权重再除以 5，换算到 100 分。初评对部分错账或遗漏给分偏宽，两名评审遂根据同一份已核对的事实、原文摘录与计算对四份稿件再判准确性，呈现顺序相反。综合分使用复裁后的准确性分，其他四维沿用原稿独立评审。排版分来自原始 Markdown 的标题、表格与信息密度评审。 [准确性复裁材料](../../reports/europe-live-optimization/judge-2026-12-09/accuracy-evidence.md)

| 维度 | 权重 | 主要判据 |
| --- | ---: | --- |
| 准确性 | 35% | 人数、天数、总价与分项复算，行程前后一致，关键结论能否由事实与适用条件支持。 |
| 内容干净度 | 15% | 执行过程、重复解释、多余细节对正文的干扰。简短必要的出处或成员归属可以保留。 |
| 重点突出 | 20% | 是否能迅速找到主线、预算、关键预约与影响选择的条件，备选是否淹没主线。 |
| 排版易读 | 15% | 标题层次、表格列与单格密度、段落及顺序是否便于扫读。 |
| 可执行性 | 15% | 预订顺序、长途转场、航班缓冲和闭馆替代是否可以用于规划。 |

5 表示可直接采用，4 表示有轻微问题，3 表示可用但存在明显缺陷，2 表示有关键缺陷，1 表示基本未满足。核对资料覆盖申根申请、卢浮宫开放与票价及 Interrail 订座条件，具体出行日期和旅客资格未知。第八轮的协作成果使用情况另由任务日志验证。 [完整评审规则](../../reports/europe-live-optimization/judge-2026-12-09/rubric.md) · [两名评审收到的参考事实](../../reports/europe-live-optimization/judge-2026-12-09/references.md)

第九轮起，达到预期的标准为五项均分分别至少 4.5/5，并通过多人协作验收。沿用两名模型、量表、基础参考、盲评与事实复裁流程。逐轮向评审提交一份已发布攻略的原始 Markdown，准确性复裁另提交该稿的独立计算和关键事实核对。第九轮的成员汇总附录单独回读协作和过程噪声，模型评分以旅行攻略为对象。 [第九轮原稿绑定](../../reports/europe-live-optimization/09-traveler-facing/judge/manifest.json)

## 内容评分

| 发布轮次 | 准确性 | 内容干净度 | 重点突出 | 排版易读 | 可执行性 | 原稿盲评分／100 | 复裁后综合分／100 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 主笔 | 2.5 | 4.0 | 5.0 | 5.0 | 4.0 | 76.5 | 76.5 |
| 5 主笔 | 4.0 | 5.0 | 4.5 | 4.5 | 4.5 | 91.5 | 88.0 |
| 6 主笔 | 2.5 | 4.5 | 5.0 | 4.5 | 4.5 | 88.5 | 78.0 |
| **8 多人** | **3.5** | **3.0** | **4.0** | **4.5** | **5.0** | **85.0** | **78.0** |
| **9 多人** | **4.0** | **3.0** | **4.5** | **4.0** | **4.5** | **84.0** | **80.5** |
| **10 多人** | **4.0** | **3.0** | **4.5** | **4.5** | **5.0** | **87.0** | **83.5** |

第八轮是首次正式发布的协作稿。与第六轮综合分相同，准确性和可执行性更高，内容干净度与主线的突出程度更低。两名评审给第八轮综合分分别为 73 和 83。两者都指出正文中的错误码、内容哈希和抓取过程影响扫读，干净度分别给 2 和 4，重点突出分别给 3 和 5。两者均给可执行性 5，认可速览、条件式航班日和按依赖排序的备件与预订步骤。第八轮原文约 12,600 个字符、12 个二级章节，第五轮约 7,300 个字符、10 个二级章节。长度作为阅读负担的线索，评分来自具体内容和信息组织。 [逐维、逐模型评分](../../reports/europe-live-optimization/judge-2026-12-09/quality-scores.json) · [第八轮发布稿](../../reports/europe-live-optimization/08-bounded-collaboration/published-4.md)

- **第三轮**。实际意大利 6 晚、法国 4 晚，稿件按最长停留原则却指向法国。还把瑞士半价卡写成该段已含车票。两项均影响旅行准备。 [原稿签证段](../../reports/europe-live-optimization/03-owner-draft/published-0.md#L149) · [瑞士国家旅游局半价卡说明](https://www.myswitzerland.com/en/planning/transport-accommodation/tickets-public-transport/swiss-half-fare-card/)
- **第五轮**。两名评审均将其内容干净度评为 5，签证目的国和总额加总可复算，包含卢浮宫周二闭馆的换日条件。罗马斗兽场联票和梵蒂冈博物馆缺在门票预算明细中，事实复裁将准确性定为 4.0。 [原稿门票预算](../../reports/europe-live-optimization/05-explicit-delivery/published-0.md#L124)
- **第六轮**。文件将 €150–450、€120–360 和 €90–240 加总为 €390–810，正确分项和为 €360–1,050。错值进入总预算，两名评审初评都漏掉这项跨表错误。准确性均值从 4.0 降至 2.5。 [原稿交通分项](../../reports/europe-live-optimization/06-replication/published-0.md#L63) · [预算复算](../../reports/europe-live-optimization/06-replication/quality-readback.json)
- **第八轮**。行程天数、各国夜数和 €8,283–16,233 的总额可复算。通票订座费资料无法支持各段点对点票均含座位，德意并列最长情况下的受理国也未得到独立确认。备用路线删日游后仍是五个住宿城市，稿件写成四城。已有待核对提醒可以保留，准确性均值由 4.5 调至 3.5。 [原稿订座决定](../../reports/europe-live-optimization/08-bounded-collaboration/published-4.md#L100) · [德国铁路订座说明](https://www.bahn.de/angebot/zusatzticket/sitzplatzreservierung)
- **第九轮**。两位评审均认为第 6 节抓取细节和内部材料影响阅读，干净度同为 3、排版同为 4。3 人、14 天、13 晚和 €7,905–13,480 可复算。两位评审初评均漏过佩加蒙馆的大修闭馆，事实复裁将准确性均值从 4.5 调至 4.0。四次评审请求共 24,371 个已计量 token，从首个评审启动到最后一个返回为 122.9 秒，含两阶段之间准备事实复裁材料的间隔。 [两名评审详情](../../reports/europe-live-optimization/09-traveler-facing/judge/quality-scores.json) · [独立事实核对](../../reports/europe-live-optimization/09-traveler-facing/judge/accuracy-evidence.md)
- **第十轮**。两位评审均把附录中的成员分工、失败次数与 HTTP 报错视为干扰，干净度仍为 3。独立复算确认 14 天、13 晚和 €5,745–9,205 的地面预算。复裁后准确性为 4.0，剩余问题包括巴黎同日闭馆备选、布拉格抵达晚时的错误对调与签证适用条件。重点突出、排版和可执行性达到目标线。 [两名评审详情](../../reports/europe-live-optimization/10-verified-single-guide/judge/quality-scores.json) · [独立事实核对](../../reports/europe-live-optimization/10-verified-single-guide/judge/accuracy-evidence.md) · [官方网页摘录](../../reports/europe-live-optimization/10-verified-single-guide/independent-official/closures-and-visa-excerpts.json)

对最初四份送评稿的引用做了回查，25 段中 22 段在忽略空白差异时能在稿件中定位。最终结论使用复核过的事实。GLM 的首次请求达到输出上限，后续关闭思考模式并对仍需重试的样本请求 JSON。最初批次得到 8 份完整原稿评审和 2 份准确性复裁，留存 22 次评分请求（含截断及格式重试）和 235,992 个已报告评分 token。预检两次未计入。此用量独立于下表的攻略生成。 [GLM 的第八轮原始评审](../../reports/europe-live-optimization/judge-2026-12-09/responses/G7-glm-5.3.json) · [Qwen 的第八轮原始评审](../../reports/europe-live-optimization/judge-2026-12-09/responses/G7-qwen3.6-plus.json)

第十轮评审阶段有 5 次 HTTP 200 请求，计 26,285 个 token，跨两个阶段的观察耗时 133.8 秒。GLM 单稿复裁首次返回了无稿件编号外层的完整 JSON，格式检查引发一次重试，分数相同。最终按单稿标识归档首次实际返回的分数，原始两次响应和时间仍可核对。 [GLM 复裁响应](../../reports/europe-live-optimization/10-verified-single-guide/judge/accuracy-glm-5.3.json) · [Qwen 复裁响应](../../reports/europe-live-optimization/10-verified-single-guide/judge/accuracy-qwen3.6-plus.json)

## GPT‑6.2 Astra 与 Claude Fable 5.2 复评

通过真实 OpenCode 接口分别调用 `gpt-6.2-astra` 和 `claude-fable-5-2`，对第八至第十轮的三份发布攻略逐份盲评。三份文件的 SHA-256 与上一批完全相同，评审量表和共同参考材料也沿用原文。两名评审各收到一份既有事实复核材料并独立复裁准确性，材料按相反顺序呈现。此次共留存 6 份完整盲评和 2 份事实复裁，已返回 92,887 个计量 token。另有 4 次 Responses 请求因 JSON 格式参数校验出现 HTTP 400，恢复后得到完整原始响应。复评仅读取已发布攻略，生成耗时和调用量继续使用十轮原始计量。 [盲评输入绑定](../../reports/europe-live-optimization/frontier-judge-2026-12-09/manifest.json) · [评分及复裁结果](../../reports/europe-live-optimization/frontier-judge-2026-12-09/quality-scores.json)

| 轮次 | 准确性 | 内容干净度 | 重点突出 | 排版易读 | 可执行性 | 综合分／100 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 8 | 3.0 | 2.0 | 3.5 | 3.0 | 4.0 | 62.0 |
| 9 | 2.5 | 2.0 | 4.0 | 3.5 | 3.0 | 59.0 |
| 10 | 3.5 | 3.0 | 4.0 | 4.0 | 3.0 | 70.5 |

两位评审对内容干净度逐轮给出相同分数 2、2、3，指出的六处相关引文均可在成稿中定位。第八、九轮均有成段抓取记录和成员对应说明，第十轮把交通说明集中到一处并缩减过程描述，干净度提高一分。第十轮剩余扣分来自附录中的 HTTP 错误、超时与核验失败清单，以及交通和预算段内的讨论、旧稿修订痕迹。第十轮 83.5 与 70.5 的差值来自同一稿件的两批评审。 [Astra 的第十轮盲评](../../reports/europe-live-optimization/frontier-judge-2026-12-09/N2-gpt-6.2-astra.json) · [Fable 的第十轮盲评](../../reports/europe-live-optimization/frontier-judge-2026-12-09/N2-claude-fable-5-2.json)

### 干净度停在 3 分的原因

1. **过程信息从协作交接进入了负责人合稿。** 第十轮解析把可追溯成员贡献写进验收条件。协调员在第 15 次模型响应中交给负责人一份「可直接用作汇总说明和追溯表」的材料，列出成员分工、抓取和检索失败。第 18 次请求携带这份材料和三名成员的原稿，负责人的返回文本已包含成员对应表、网页超时和 HTTP 报错。发布 Markdown 与这次模型返回的 `artifacts[0].content` 字节一致。 [第十轮模型记录](../../reports/europe-live-optimization/10-verified-single-guide/model.jsonl) · [发布附录](../../reports/europe-live-optimization/10-verified-single-guide/published-4.md#L135)
2. **两轮改动约束了提示和交付数量。** 第九、十轮的最终请求均包含排除工作日志和工具回执的指令。第十轮进一步要求只交一份攻略，实际发布文件从两份减为一份，攻略从 8,111 字符减为 7,074 字符。第九轮的来源状态与成员说明，在第十轮出现于同一稿的附录与预算、交通段。评审将估算条件、官网查询入口和简短贡献归属视为可保留信息，成段的查询经过和原稿争议仍影响干净度。 [交付提示](https://github.com/kejun/squad/blob/a7d26c21e704d17c6e45495789c555dca00a2e85/src/model-adapter.ts#L39) · [第九轮来源状态](../../reports/europe-live-optimization/09-traveler-facing/published-4.md#L126) · [第十轮预算取舍](../../reports/europe-live-optimization/10-verified-single-guide/published-4.md#L88)
3. **发布前没有执行文稿干净度核检。** 第八至第十轮的真实快照均使用 `deliveryReport: 'summary'`，检查意图数为零。该分支在必需结果等条件满足后发布模型返回的稿件。定向测试断言正常请求和收尾请求里存在交付指令，因此通过了提示回归；成稿的过程噪声只在发布后的独立评分中被发现。 [交付配置](https://github.com/kejun/squad/blob/a7d26c21e704d17c6e45495789c555dca00a2e85/team.config.ts#L35) · [发布分支](https://github.com/kejun/squad/blob/a7d26c21e704d17c6e45495789c555dca00a2e85/src/task/reducer.ts#L350-L380) · [定向断言](https://github.com/kejun/squad/blob/a7d26c21e704d17c6e45495789c555dca00a2e85/tests/bdd/evidence-pagination.steps.ts#L210)

## 续测的发布核检与评分

第十一轮起，Claude Fable 5.2 对协作候选的正文、摘要和拟发布附件给出逐项判定，发现问题时记录理由和具体修订。宿主只发布通过核检的同一版本。GPT‑6.2 Astra 在发布后以原 Markdown、同一题目和评分规则做两次独立盲评，每项取均分。准确性另由两次独立调用根据同一份官方资料和复算证据重判。成绩采用复裁后的准确性及盲评的其余四项。每项下限为 4.5。首次核检和修订稿核检的版本与评分原稿哈希都存入清单。 [第十二轮版本绑定](../../reports/europe-live-optimization/12-focused-checked-guide/astra-judge/manifest.json)

第十一轮在观察窗口内未提交候选，因此没有发布前核检或发布后评分。第十二轮首稿在群聊发布正文出现「这一点已修正」。Fable 认为这是给合稿人员看的过程说明，要求删除。修订版本只保留签证递交结论，Fable 通过全部发布判据。可调整的车程和预约信息继续保留查询条件。 [两次 Fable 判据与理由](../../reports/europe-live-optimization/12-focused-checked-guide/astra-judge/manifest.json)

| 第十二轮维度 | Astra 第一次 | Astra 第二次 | 均分 | 扣分依据 |
| --- | ---: | ---: | ---: | --- |
| 准确性 | 4 | 4 | 4.0 | 两家博物馆允许无预约排队或现场购票，原稿误写必须预约。申根保险的地域和保障范围未列全。波波里花园的周一开放及两次跨日备选需要更明确的条件。 |
| 内容干净度 | 5 | 5 | 5.0 | 两次均未扣分。正文无执行日志和成员分工，估价条件和官方网站按用途集中。 |
| 重点突出 | 5 | 5 | 5.0 | 两次均未扣分。首节可找到路线、总预算和优先预约，备选保留在日程对应行。 |
| 排版易读 | 4 | 5 | 4.5 | 一次评审认为日程表的部分单格同时承载预约、闭馆和换日，扫读略费力。 |
| 可执行性 | 4 | 4 | 4.0 | 佛罗伦萨的换日没算抵达后的入场窗口，投保核对缺紧急医疗、住院及遣返。 |

第十二轮综合分为 88.5／100。准确性复裁认可夜数、境内最长停留国、三人总价及主要车程。两次盲评另指出「Lyria 越早买越便宜」缺少票价条件。复裁和盲评的原始理由均保留。两批评审各自并发，单次最长 17.648 秒与 5.151 秒，四次共计 14,330 个供应商计量 token，均在发布之后。 [原始扣分记录](../../reports/europe-live-optimization/12-focused-checked-guide/astra-judge/quality-scores.json) · [事实复核](../../reports/europe-live-optimization/12-focused-checked-guide/astra-judge/accuracy-evidence.md)

第十三轮 Fable 首次指出两处合稿说明，分别位于发布正文和附件日程表下方。修订后通过，Fable 仍记录首句的「修订稿」是轻微过程措辞。Astra 认为五节结构、首屏路线与预算适合定位，但给准确性、干净度、易读性和可执行性扣分，综合分 77.0／100。 [两份核检与评分记录](../../reports/europe-live-optimization/13-practical-checked-guide/astra-judge/quality-scores.json)

| 第十三轮维度 | 两次分数 | 均分 | 扣分依据 |
| --- | ---: | ---: | --- |
| 准确性 | 3／3 | 3.0 | 铁塔电梯票可最多提前 90 天，攻略沿用了楼梯票的约 60 天窗口。购物退税以离开欧盟为准，攻略写成离开申根区。另有轻微旅游税口径差异。 |
| 内容干净度 | 4／4 | 4.0 | 铁塔、斗兽场的开售提醒在总览、日程和行前清单出现三次。 |
| 重点突出 | 5／5 | 5.0 | 两次均未扣分，首节可定位路线、总价、预约与选山决策。 |
| 排版易读 | 4／4 | 4.0 | 第 11 天单格同时说明三处预约、周一闭馆和跨日调整。 |
| 可执行性 | 4／4 | 4.0 | 餐饮、市内交通和门票合并成一项难以调整。订票前缺按证件确认签证资格的一步，第 2 天未明示卢浮宫常规周二闭馆。 |

准确性复裁保留了闭馆备选、保险、签证目的地和费用复算的正确项。两次盲评中的准确性分别为 5 和 4，额外官方材料使两次复裁均降到 3。四次评审共 17,353 个供应商计量 token。 [准确性复裁证据](../../reports/europe-live-optimization/13-practical-checked-guide/astra-judge/accuracy-evidence.md)

第十四轮 Fable 在读取成员原件后达到了响应上限。HTTP 请求成功，模型报告 12,000 个输出 token 均用于推理，停止原因为 `length`，可见判定为空。宿主没有发出发布事件，Astra 没有收到评分稿。第十五轮使用 24,000 输出额度，并要求核检共享事实只算一次、通过项用一句话说明。 [核检调用回读](../../reports/europe-live-optimization/14-concise-verified-guide/analysis.log)

第十五轮的 Fable 最终判断请求返回 HTTP 402。对 Fable 和 Astra 分别发起最小验证请求，服务均确认 OpenCode API 余额为空。第十五轮保留合稿和成员材料，未核检通过、未发布、无评分。五项各达到 4.5 的验收仍待真实结果。 [服务复验](../../reports/europe-live-optimization/15-budget-checked-guide/provider-availability.json)

## 性能复算

观察耗时从首条任务提交到测试观察到结束。停止轮次的这一列是观察时间。端到端发布时点取宿主的 `delivery.published` 事件。模型数按 HTTP 传输启动计，HTTP 200 见第二个数字。网页是搜索与抓取操作启动数，查读指已保存证据的读取启动数。token 是供应商对已返回响应报告的量，包含已计量的缓存输入。

| 轮次 | 结果 | 观察耗时 | 模型调用／HTTP 200 | 搜索／抓取／查读 | 普通额度 | 已计量 token |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 停在分片 | 4 分 58 秒 | 65／62 | 5／43／10 | 121 | 1,174,834 |
| 2 | 停在归并 | 9 分 26 秒 | 66／63 | 9／28／14 | 120 | 1,102,861 |
| 3 | 主笔发布 | 5 分 31 秒 | 8／8 | 2／3／0 | 13 | 148,230 |
| 4 | 停在核查后回写 | 13 分 01 秒 | 9／8 | 1／2／0 | 12 | 157,526 |
| 5 | 主笔发布 | 8 分 13 秒 | 4／4 | 0／1／0 | 5 | 86,724 |
| 6 | 主笔发布 | 6 分 24 秒 | 3／3 | 0／1／0 | 4 | 57,168 |
| 7 | 多人分片结算，停在归并 | 13 分 40 秒 | 64／63 | 11／29／16 | 120 | 1,340,101 |
| 8 | 多人协作发布 | 16 分 33 秒 | 38／38 | 3／17／11 | 67 | 1,106,049 |
| 9 | 多人协作发布 | 10 分 01 秒 | 39／39 | 8／9／12 | 67 | 944,128 |
| 10 | 多人协作发布单稿 | 8 分 04 秒 | 18／18 | 6／5／0 | 29 | 414,226 |
| 11 | 多人材料交接，停止前未提交稿件 | 18 分 02 秒 | 55／54 | 7／23／15 | 98 | 1,537,711 |
| 12 | Fable 退回一次，修订后发布 | 7 分 43 秒 | 24／24 | 0／0／0 | 18 | 563,899 |
| 13 | Fable 退回一次，修订后发布 | 9 分 15 秒 | 26／26 | 0／0／0 | 31 | 677,715 |
| 14 | 核检达到输出上限，保留后台稿件 | 7 分 07 秒 | 20／20 | 0／0／0 | 23 | 473,841 |
| 15 | 核检因余额返回 402，保留后台稿件 | 5 分 53 秒 | 20／19 | 0／0／0 | 22 | 431,125 |
| 16 | 首次意图解析因余额返回 402，等待处理 | 1.293 秒 | 1／0 | 0／0／0 | 1 | — |
| 17 | 人员材料已回交，主笔输出截断 | 12 分 42 秒 | 51／51 | 2／17／17 | 88 | 1,273,938 |
| 18 | 首稿核检退回，修订达到观察时限 | 18 分 02 秒 | 51／50 | 2／6／15 | 76 | 1,300,919 |
| 19 | 成稿前达到常规额度上限 | 10 分 08 秒 | 64／63 | 5／29／23 | 121 | 1,851,110 |
| 20 | 修订后发布，简洁易读均分 4.0 | 9 分 28 秒 | 18／18 | 0／0／0 | 9 | 438,354 |

第八轮的发布事件发生在 992.3 秒，观察器在 993.4 秒收到终态。单轮观察窗口由 13 分钟延至 18 分钟。本轮 38 次响应的传输至完整响应体的中位数为 9.9 秒，经验 P95 为 181.8 秒，后者采用最近秩计算。这组分位数只描述单轮各请求，模型、工具和成员之间存在并行。第八轮消耗 1,012,923 输入 token 和 93,126 输出 token，输入中 781,824 来自缓存读取。没有供应商实付账单。 [逐轮可复算数据](../../reports/europe-live-optimization/judge-2026-12-09/performance.json)

| 多人路径的阶段 | 第七轮 | 第八轮 | 第九轮 | 第十轮 |
| --- | ---: | ---: | ---: | ---: |
| 两次意图解析 | 194.4 秒 | 68.3 秒 | 116.5 秒 | 117.1 秒 |
| 并行成员首启至最后一份结果 | 602.7 秒 | 385.9 秒 | 209.5 秒 | 164.9 秒 |
| 归并 | 调用后停止，无已接受结果 | 138.4 秒 | 69.3 秒 | 75.3 秒 |
| 主笔首启至发布 | 未启动 | 399.5 秒 | 204.9 秒 | 125.1 秒 |

相同协作补充下，第八轮比第七轮少 26 次模型请求（40.6%）、20 次搜索及抓取（50.0%）、53 个普通额度（44.2%）和 234,052 个已计量 token（17.5%）。成员执行段缩短 216.8 秒。第八轮耗时主要在成员执行与主笔合稿，两段合计约占到发布时间的 79%。第七轮停在归并，第八轮走到了发布，停止轮次无可用的完整任务时延。 [第七轮原始计量](../../reports/europe-live-optimization/07-collaborative/measurements.json) · [第八轮原始计量](../../reports/europe-live-optimization/08-bounded-collaboration/measurements.json)

第九轮总耗时下降 39.5%，39 次模型响应的中位数为 7.0 秒、经验 P95 为 92.6 秒。绝对用量减少 161,921 个 token（14.6%），普通额度同为 67，模型传输增加一次。两轮实际的请求时延、题内路线和模型执行动作均有变化。 [第九轮原始计量](../../reports/europe-live-optimization/09-traveler-facing/measurements.json) · [更新后的性能复算](../../reports/europe-live-optimization/performance.json)

第十轮在 483.0 秒发布，观察到终态为 484.0 秒。相对第八轮节省 509.4 秒（51.3%）。输入 345,491、输出 68,735 个 token，输入中 203,264 来自缓存，计量总量少 62.5%。18 次响应的中位数 36.0 秒、经验 P95 98.2 秒。请求数和总耗时下降，单次响应中位数较第九轮上升。以上统计来自单个任务中的请求与阶段。 [第十轮原始计量](../../reports/europe-live-optimization/10-verified-single-guide/measurements.json) · [十轮性能复算](../../reports/europe-live-optimization/performance.json)

第十一轮在 18 分钟达到观察上限，耗时反映停止前的工作。第十二轮从提交到发布为 462.037 秒。两次发布核检合计约 164 秒，包括 8 次从后台读取成员记录和 2 次核检判定。模型响应中位数为 4.6 秒，经验 P95 为 78.2 秒。第十二轮另有 4 次读成员产物的操作，已在对应模型工作中计量，和历史列的证据查读分开。第十二轮没有网页操作，发布后事实复核的独立取证不计入运行耗时。与第十轮相比，观察耗时少约 21 秒，模型请求多 6 次，已计量 token 多 149,673。期间改变了生成模型与发布流程。第十三轮从提交到发布为 554.641 秒，两次核检活动用时 178.562 秒，模型响应的中位数为 4.8 秒、经验 P95 为 94.1 秒。 [执行与评分性能复算数据](../../reports/europe-live-optimization/performance.json)

按供应商定义，`usage.cost` 是以美元记录的响应费用。第十至十五轮执行响应中该字段的合计分别为 $0.05055、$0.08009、$2.81434、$3.32259、$2.37151 和 $2.09053。第十一轮末次响应中断，第十五轮末次响应为 HTTP 402，费用统计分别覆盖返回计量的 54 次和 19 次。第十二、十三轮的 Astra 发布后评分另报 $0.19518 和 $0.24152。该统计来自 API 回执，未取得月度账单。 [OpenCode 的成本字段定义](https://opencode.ai/v2/docs/console/api/inference) · [逐轮性能复算](../../reports/europe-live-optimization/performance.json)

## 复验入口与范围

每份稿件取每名评审首份可解析的完整结果，准确性由每名评审复裁一次。样本均来自同一个旅行任务，差异同时涉及路线、协作要求、模型响应时延和版本。排版查看 Markdown 原文，未测浏览器中的攻略呈现。事实查证覆盖高影响点，具体班次、报价和规则仍依赖出行日期和证件。 [首次四份稿件和评审绑定](../../reports/europe-live-optimization/judge-2026-12-09/judge-manifest.json) · [独立官方查证](../../reports/europe-live-optimization/judge-2026-12-09/independent-fact-checks.json) · [GLM 准确性复裁](../../reports/europe-live-optimization/judge-2026-12-09/accuracy-glm-5.3.json) · [Qwen 准确性复裁](../../reports/europe-live-optimization/judge-2026-12-09/accuracy-qwen3.6-plus.json)

以下命令在原测试云工作区的 `/workspace/squad` 运行，需要 `reports/europe-live-optimization/` 下的本地脚本与记录。该目录保留在后台，GitHub 检出包含本报告中的汇总和评分依据。性能复算仅读取历史记录。模型评审在已有结果有效时重用记录，新目录中的请求会使用实际模型服务。

```sh
python3 reports/europe-live-optimization/metrics-followup.py
python3 reports/europe-live-optimization/judge-2026-12-09/evaluate.py
python3 reports/europe-live-optimization/judge-2026-12-09/score_accuracy.py
python3 reports/europe-live-optimization/judge-2026-12-09/summarize.py
python3 reports/europe-live-optimization/judge-followup.py 10-verified-single-guide V8 primary
python3 reports/europe-live-optimization/judge-followup.py 10-verified-single-guide V8 accuracy
python3 reports/europe-live-optimization/judge-followup.py 10-verified-single-guide V8 summarize
python3 reports/europe-live-optimization/rescore-with-senior-judges.py summarize gpt-6.2-astra claude-fable-5-2
python3 reports/europe-live-optimization/astra-publication-grade.py 12-focused-checked-guide audit
python3 reports/europe-live-optimization/astra-publication-grade.py 12-focused-checked-guide summarize
```
