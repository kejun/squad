# 可委派容量与独立工作包的意图分析评测

用户要求验证把可委派成员数明确发给模型后，各类任务能否更准确地选择分工。使用 `605bdad` 上配置的 `deepseek-v4.1-flash`，覆盖 31 个场景，共 100 次解析试验，其中 11 次是未收到 HTTP 响应后的补测。模型实际请求 103 次，另外 3 次请求用于同一次解析内的格式修复。

此记录核对 [GA-10 的独立开工要求](../../requirements/goal-aligned-handoffs.md#从实测偏差迭代意图分析) 和现有容量语义。测试只领取隔离内存库中的意图解析。待派工项目保存在内存中供核对。澄清续答先通过固定的合成回复建立真实澄清门，再让真实模型解析「按默认方案」。

## 对照结果

| 有效的配对样本 | 原提示 | 只强调容量 | 加入独立工作包检查 |
| --- | ---: | ---: | ---: |
| 三组共同有效的 12 条 | 8/12 | 10/12 | 12/12 |
| 原提示与工作包组共同有效的 31 条 | 27/31 | | 31/31 |

配对包括传输补测。两条工作包组样本在补测后仍无 HTTP 响应，分别是点名 B 的短评审和固定路线的博物馆调研，未计入有效配对。未经补测的 33 条原提示样本中，30 条一次请求即通过协议。工作包组为 27 条。样本含同一输入的重复试验。

同一句欧洲 15 天攻略在工作包组中，提供 2 位或 4 位并发时，两轮都产生了分工，只有 1 位时两轮都选择负责人。八种数据库候选的研究任务产生八个独立分片，四位并发可按批安排。覆盖明确单人、短任务、串行修改、引用中的角色、资料缺失及默认方案续答。

## 计划质量复核

- **共同输入须足以支持分片开工。** 有的旅游结果让一个分片确定路线，同时要求另一个分片交付完整的逐日行程。两者可以使用同一候选城市池形成可核对材料，最终城市和天数由负责人在收齐结果后确定。
- **来源编号须存在于宿主列表。** 两次无宿主来源的旅游解析都在四个分片中写入 `[1]`，分别来自容量组和工作包组。隔离回放中协议接受并派生了四个来源范围为空的待领取分片。仅校验编号形状会漏过这类错误。
- **缺失的规则须随可完成部分交接。** 一个顺序计算样本在工作包组漏记了缺失的达标方向。定向增强版保留了缺口，又在仍可先完成计算时要求澄清。定向增强版九条来源绑定检查通过，分类符合预期八条。该组规模只够核对针对性风险。

评测支持保留工作包提示为候选。进入生产前还要核对独立开工、来源有效、原条件保留和可归并性。

## 证据复核

- [cases.json](cases.json) 保存合成用例、预期和各变体的实际提示增量。容量句中的变量来自请求的 `maxConcurrentPartitions` 和 `maxPartitions`，用户正文在组间一致。对照只改变系统提示，仍使用真实适配器和状态机。
- [trials.ndjson](trials.ndjson) 保存阶段、用例、变体、实际容量、响应状态、协议、派工数量和必要的来源编号。补测用 `retryOf` 关联原阶段。记录使用合成用例，不包含真实房间数据、供应商请求头或完整模型回复。
- 运行 `python3 docs/testing/intent-capacity-evaluation/verify.py` 可离线复算分类、样本配对及来源边界指标。该命令读取评测证据，无模型调用。
- 意图解析和派工的直接 Gherkin 回归共 137 个场景通过，覆盖顺序、派工配额、明确指派、澄清续答及归并。可执行命令如下。

```sh
TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx \
  node_modules/@cucumber/cucumber/bin/cucumber.js \
  features/21_input_intent.feature features/26_map_reduce.feature \
  --import 'tests/bdd/*.ts' --format summary
```

这轮验证限于意图解析、派生派工和离线路由回归。真实成员执行、归并质量和可长期复现的供应商结果仍需另验。

## 按空闲成员分工的复验（GA-10，BT_Q08、BT_Q62）

以 `634b0cc` 为基线，沿用[分片容量状态图](../../state-diagrams.md#mapreduce-分片容量kej-99)和真实 taskMachine。变更只调整意图提示，成员选择、分批、额度和协议均沿用原逻辑。实现前以下三条模型路径通过，覆盖四人交回后归并续办、单人直做、并行派发。实现后复跑通过，两个 feature 直接执行 143 个场景均通过。

```sh
node --import tsx --input-type=module -e "import {completeCapacityModelGate} from './tests/map-capacity-model-fixture.ts'; import {ordinaryMapModelGate,parallelMapModelGate} from './tests/map-model-gate-fixture.ts'; completeCapacityModelGate(); ordinaryMapModelGate(); parallelMapModelGate(); console.log('3 gates passed')"
TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx node_modules/@cucumber/cucumber/bin/cucumber.js features/21_input_intent.feature features/26_map_reduce.feature --import 'tests/bdd/*.ts' --format summary
```

默认模型接口返回 HTTP 402，改用项目配置的 qwen4-max。两版分别以空的内存房间提交同一批合成请求，每题每版一次，只执行首轮理解，按已保存的计划和实际待领取成员计数。关闭本地工具和技能搜索，通过调整成员名单控制并发。每格为总分片数 / 首批协助人数。

| 请求 | 可并发 | 基线 | 本次 |
| --- | ---: | ---: | ---: |
| 根据四周周报链接写月报，总结成果、进度和风险 | 4 | 4 / 4 | 4 / 4 |
| 总结本周科技、财经、体育领域的重要新闻，各列三条并附出处 | 4 | 3 / 3 | 3 / 3 |
| 制定一份欧洲 15 天自由行攻略 | 4 | 2 / 2 | 4 / 4 |
| 同一攻略 | 2 | 2 / 2 | 5 / 2 |
| 同一攻略 | 1 | 0 / 0 | 0 / 0 |
| 只由你独自制定一份欧洲 15 天自由行攻略 | 4 | 0 / 0 | 0 / 0 |
| 把 hello 翻译成中文 | 4 | 0 / 0 | 0 / 0 |

两人时新版将景点按区域拆成两份，另有交通、住宿和餐饮，首批两人，其余排队。样本仅验证首轮计划及派发，未测完成耗时、实际归并质量或重复采样稳定性。

## 任务规划验证（GA-10-V1）

在 `af6386b` 上用 qwen4-max、合成输入和隔离的 MemoryStore 采集 12 次意图解析。每次只执行理解请求，读取待派工队列。[样本](planning.ndjson)保存经协议接收的计划、容量、请求状态及已识别的问题。两人攻略重复一次，保留两次不同结果。waves 在同一次解析内请求了两次。未抓取周报网页。

在仓库根目录执行下列命令。离线回放用固定响应经过真实适配器和 TeamEngine。首列为用例名，之后为分片总数、首批成员和问题。没有分片时显示负责人。

```sh
node --import tsx docs/testing/intent-capacity-evaluation/planning.mjs
node --import tsx docs/testing/intent-capacity-evaluation/planning.mjs --strict
```

- 默认执行检查新增偏差，打印所有发现。每次另用七个单一改动核对检出能力，包括周报重复、周报缺失、成员重复、并发闲置、来源越界、显式等待依赖和新闻主题重复。
- 严格检查遇到任一问题返回非零。当前 9/12 无发现，3/12 有来源问题。分片职责按本组合成任务核对，短语检查只筛出部分明显的依赖，不能证明任意自然语言计划都能独立执行。
- 配置模型后用 `node --import tsx docs/testing/intent-capacity-evaluation/planning.mjs --live` 实时重新采样。此命令调用付费模型，逐题输出 JSON 行到标准输出，检查摘要写入标准错误。实时结果始终严格检查，模型不可用也计为失败。离线回放不会重新评估提示词对模型选择的影响。

| 用例 | 可复验的偏差 |
| --- | --- |
| month、waves | 分片能由正文定位四份独立周报，但宿主必读来源集合为空。原句中的“根据”“总结”“独立分析”没有触发 `requestedSourceLinks` 的读取意图。read 明示逐份阅读并提取，四个来源正确绑定。 |
| two | 无输入来源，四个分片均给出 `sourceIndices: [1]`。协议接受后没有对应资源。two-repeat 使用相同输入和容量，六片均未引用虚构编号。 |

真实状态机沿用[分片容量图](../../state-diagrams.md#mapreduce-分片容量kej-99)。原三条模型路径及以下队列回放通过。BT_Q83 在可用协作者为 2、3、4 人时逐次核对补位、来源唯一性和归并时机，使用受控回答。连同 BT_Q08、BT_Q62 等直接运行 146 个场景全部通过。未改变生产识别或派工逻辑。

```sh
node --import tsx --input-type=module -e "import {queueWaveGate} from './tests/map-queue-fixture.ts'; queueWaveGate()"
TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx node_modules/@cucumber/cucumber/bin/cucumber.js features/21_input_intent.feature features/26_map_reduce.feature --import 'tests/bdd/*.ts' --format summary
```
