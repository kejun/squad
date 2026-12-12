# 业务属性复核

基线为 `87588ff`。本次只核查现有可执行契约和扩充测试，不改变产品行为、状态机或形式化验证的假设。下列条目均已对照场景和当前实现核查，可独立验证。反例单独登记，语义未定的输入不作为验收要求。

| 编号 | 已核查的要求 | 现有保护与缺口 |
| --- | --- | --- |
| PROP-01 | 当两个分片补试争用一个槽时，应只领取一个，过期回执不应推进，两个补试及其依赖应各结算一次。 | BT_L215 双存储有独立模型，但随机命令可能全部被前置条件过滤。 |
| PROP-02 | 当成员重复读取证据时，应按授权来源、流和快照延续完整原文，只对新页计费。恢复不应重新授予已消费的收尾机会。 | BT_L126、L135、L137、L186 存在重叠的手写种子和可收缩输入，恢复位置与输出流联动。 |
| PROP-03 | 当只读调用仅重排对象键时，应在第二次结算后收尾，改变调用范围、顺序或事实应能区分。 | BT_L141、L144、L145 的指纹断言未直接判断是否收尾。 |
| PROP-04 | 当用户明确要求、撤销或重新指定交付文件时，应按当前有效要求与实交文件报告缺失项。 | BT_A75、A77 只列举了有限的指令组合。 |
| PROP-05 | 当目标替换或协作稿修订时，应隔离旧工作，按当前版本的全部标准核检，根据实际改动确定复核范围。 | BT_S19、S20、S21、S22、F96、F115 固定样例未覆盖不同标准、交付变化与旧回执组合。 |
| PROP-06 | 当用户重复提交同一消息时，应只创建一次任务和群消息。 | BT_K05 覆盖同轮交错。这里补充 TeamEngine 重放、同身份异内容和跨群隔离。BT_D01 要求 Pi Durable，继续保留验收缺口。 |

## 验证结果

直接运行 16 条业务属性，每条 1,000 组输入，共 16,000 组，不含收缩与重放。14 条通过，2 条失败。原有相关测试基线为 10 个文件、135 个用例通过。扩展前的直接场景覆盖典型写法，未覆盖下列两种组合。

| 范围 | 属性数 | 关键断言 |
| --- | ---: | --- |
| [单槽补试](../../tests/shard-retry-composition.test.ts) | 1 | 4 个种子各 250 条。每条先产生有效竞争，随后随机撤销、重开、交回，在内存和 SQLite 上逐步比对独立调度模型。 |
| [证据分页](../../tests/evidence-pagination-generated.property.test.ts)及[收尾](../../tests/evidence-read-convergence.property.test.ts) | 3 | Unicode 原文、读页计费及进度，跨来源、流和快照的游标拒绝，重开后收尾只计一次且停止后拒收。 |
| [工具循环](../../tests/tool-loop-generated.property.test.ts) | 5 | 合并 4 条只比较指纹的属性，直接检查第二次结算是否收尾。另检查第 8 次无进展、金额、否定范围与来源版本。 |
| [交付文件](../../tests/delivery-files.property.test.ts) | 3 | 澄清、引用、撤销和新增要求的顺序通过。并列文件名及格式分别发现缺口。 |
| [协作验收](../../tests/shared-acceptance.property.test.ts) | 3 | 分片只接收指定标准，替换目标隔离旧稿，复核区分摘要与全文。遗漏、重复、未知判据或旧检查都不能发布。私下说明不进入群聊、候选和文件。 |
| [消息重放](../../tests/submission-replay.property.test.ts) | 1 | 同群同身份保持原提交，改写冲突不覆盖，跨群独立，恢复后只有一项待执行工作。 |

将原来 20 个固定分页种子覆盖的检查并入可收缩的生成器，保留原文拼接、末页、无效游标、跨来源读取、复读反馈、存储内容及额度检查。原来 12 个收尾种子把输出流和恢复阶段绑定，现在分别生成。固定的授权、调度、工具决策和适配器矩阵覆盖了不同层面的行为，继续保留，不把重复跑相同矩阵算作随机样例。

## 两个反例

两项都通过真实 XState 的摘要交付路径重放。每次使用新任务，发送用户原话，主笔提交非空短结论和表中唯一的非空附件。依据 BT_A75，应保留正文和已交文件，将状态标为 `partial` 并在执行摘要说明缺项。实际状态均为 `complete`，执行摘要只说已交付一个文件。两项独立测试先跑完整的 1,000 例，再用原种子收缩。计数仅描述这些输入分布。

| 请求 | 唯一附件 | 漏报 | 失败数 | seed / path |
| --- | --- | --- | ---: | --- |
| 保存为a.md、保存为a.html | a.html | 缺少 a.md | 378 / 1,000 | 42833 / `1:0:0:0` |
| 提供HTML文件并附上Markdown文件 | a.md | 缺少 HTML 文件 | 228 / 1,000 | 42834 / `0:0:0` |

1. [文件要求解析](../../src/artifact-request.ts#L79-L92)没有用顿号划分指令，截取首个参数时只移除少数连接词。`a.md、` 的后缀校验失败，首项被丢弃。换成“再”也会触发，换成“并”或逗号则能正确报告。
2. “提供”属于整句文件要求识别范围，未进入逐个命令的提取范围。同句的“附上”先登记 Markdown，导致整句识别被跳过，漏掉 HTML。单独要求“提供HTML文件”、用逗号分隔，或把“提供”换成“附上”，都会正确报告缺少 HTML。

两条路径中，[交付预检](../../src/delivery-acceptance.ts#L278-L282)收到的要求已经不全，[摘要发布](../../src/task/reducer.ts#L402)因此按完整交付结算。本轮保留失败的断言及实现原状。

## 尚待明确

- 单个动词后有多个并列名词时，是否要求逐个交付？只附上 `a.html` 时，“附上HTML和Markdown文件”会被判为完成。只附上 `b.md` 时，“保存为a.md和b.md”会提示缺少名为 `a.md和b.md` 的文件。现有场景没有确定这种简写的拆分方式，未把它写成硬性断言。
- 单独给出 `requiredArtifacts` 数量时，缺少文件会显示严重问题并保留 `complete`，与明确点名文件时的 `partial` 不同。现有执行摘要模型明确覆盖前一种行为，本轮未推定两者必须一致。

## 重放

```sh
export MODEL_BASE_URL=http://127.0.0.1:1/v1 MODEL_NAME=fixture MODEL_NO_AUTH=true
node node_modules/vitest/vitest.mjs run --maxWorkers=1 --silent=true tests/delivery-files.property.test.ts -t BT_A75
node node_modules/vitest/vitest.mjs run --maxWorkers=1 --silent=true tests/*property.test.ts tests/shard-retry-composition.test.ts
node node_modules/typescript/bin/tsc -p tests/tsconfig.json --noEmit
TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx node_modules/@cucumber/cucumber/bin/cucumber.js features --import 'tests/bdd/*.ts' --tags '@BT_L126 or @BT_L135 or @BT_L137 or @BT_L186 or @BT_L215 or @BT_L141 or @BT_L144 or @BT_L145 or @BT_A75 or @BT_A77 or @BT_K05 or @BT_S19 or @BT_S20 or @BT_S21 or @BT_S22 or @BT_F115 or @BT_F96' --format summary
```

模型配置仅用作测试占位，未向模型服务发出请求。直接运行 Vitest 默认每条千例。单独重放双存储时可用 `-t '种子 4655'`，其余种子为 4656 至 4658。综合检查的时间预算和抽样说明见[测试入口](../../tests/README.md)。测试类型检查通过。定向执行 17 个 Gherkin 标签，展开 53 个场景全部通过。快速配置下另跑 14 个相关 Vitest 文件，115 个用例通过，仅上述 2 个反例失败。未将有限样本、普通内存存储或脚本模型响应扩大为真实服务、Pi Durable 或所有输入上的证明。
