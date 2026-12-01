# 网页工具无进展计数

复现中，每次请求使用不同的分页偏移，网页返回登录页。宿主保存了九条需要登录的回执，通用工具无进展计数却一直是零。页面正文参与了计数，即使凭证表明它不属于请求的原文。

| 编号 | EARS 要求 | 核查 |
| --- | --- | --- |
| WIP-01 | 当网页抓取回执结算为需要登录、访问被拒、资源不匹配、空正文或未核实状态时，系统应将这次工具结算计入无进展。 | 进展观察使用宿主保存的状态。登录正文、偏移变化和错源正文不改变判定。连续八次无进展后，沿用一次收尾流程。BT_L163。 |
| WIP-02 | 当任务成功获取新的、宿主核实的来源或内容版本时，系统应沿用可信进展规则重置计数。 | 单个有效网页回执可以中断失败累计。原来源匹配的可读分页仍可作为已有工具规则下的有用输出。HTTP 工具异常沿用原重选路径。BT_L163。 |

## 验证

改动前，BT_L163 的登录页和错源页两组都执行了第九次请求。有效原文后的下一次登录页也没有增加计数。改动后，六组 BT_L163 场景通过，权限拒绝场景使用带不同分页偏移的请求及宿主完整捕获。真实 XState 夹具分别验证第八次无进展触发收尾，以及新可信回执中断累计。

```sh
node --import tsx tests/tool-loop-model-fixture.ts
TSX_TSCONFIG_PATH=tests/bdd/tsconfig.json node --import tsx node_modules/@cucumber/cucumber/bin/cucumber.js \
  features/86_web_tool_invalid_progress.feature features/85_source_coverage_context.feature features/51_tool_recovery.feature \
  --tags '@BT_L163 or @BT_L160 or @BT_M54 or @BT_M66' --import 'tests/bdd/*.ts' --format summary
```
