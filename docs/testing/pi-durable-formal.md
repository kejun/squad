# Pi Durable 接纳和恢复验证

对应[持久执行需求](../requirements/durable-and-cost.md)中 PD-03、PD-08 至 PD-13 的派发和恢复边界，以及[状态图](../state-diagrams.md#持久派发恢复和费用)。本检查只回答同一个意图在重投、故障、重开、停止和唤醒后能否重复执行，及何时可以补记写入结果。各业务场景的验收另见 [BT_D01–D13](../../features/06_durability.feature)。

## 复验

在仓库根目录运行 `npm ci` 后，使用 Node 24.22.1、Java 21 和 TLA+ Tools v1.7.4 内的 TLC 2.19。[检查脚本](../../specs/tla/pi-durable.mjs)核对 [JAR 的 SHA-256](../formal-verification.md#六个技能与完整入口)，在临时目录中运行 TLC 和真实 Pi SQLite 后端。外部工具由测试适配器代替。CI 在 `formal-composition` 的 `local-effects` 作业中执行相同命令。

```sh
tools=$(mktemp -d)
curl -fL https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar -o "$tools/tla2tools.jar"
env -u MODEL_API_KEY MODEL_BASE_URL=http://127.0.0.1:1/v1 MODEL_NAME=formal-fixture MODEL_NO_AUTH=true \
  TLA2TOOLS_JAR="$tools/tla2tools.jar" node --import tsx specs/tla/pi-durable.mjs
```

## 有限模型

[PiDurable.tla](../../specs/tla/PiDurable.tla) 和[配置](../../specs/tla/PiDurable.cfg)从一条已保存的意图和一个已登记的唤醒期限开始。模型允许任意重投，至多一次进程退出或存储故障，安全读允许一次瞬态补试和中断后的恢复。写入结果未知时，允许一直没有回执、收到其他尝试的回执或收到匹配的回执。模型把群、任务、意图和尝试号的核对抽象为是否完全匹配。

| 性质 | 检查的边界 |
| --- | --- |
| `UniqueTicket` | 同一群、任务和意图最多有一个在途 Pi 任务。Pi 事务同时创建任务和记录身份，任务结束时原子释放身份。 |
| `PermitRequired` | 开始执行必须有本次宿主的绑定、领取及一次性执行许可。重启丢失旧绑定，唤醒只触发重读。 |
| `NoBlindReplay` | 同一不安全写入至多启动一次。即使在保存回执前退出，也只能核对结果。 |
| `ReceiptBound` | 只有核对成功的同一尝试可以将结果未知改为已确认。 |
| `Progress` | 对推进、恢复、到期唤醒分别假设弱公平。宿主最终持续在线，工作已结束或处于安全等待，在途身份已释放，唤醒已处理。无须假设外部提供方一定返回回执。 |

一次启动按许可提交计，许可之后可能尚未发出外部请求。模型假设单宿主、身份摘要无碰撞、单库事务原子提交、到期时间最终到达。未穷举多个群或意图间的竞争、跨主机并行、任意多次故障、真实时钟、费用或外部服务行为。

## 结果与负对照

单工作线程广度优先搜索生成 1,402 个状态，其中 456 个不同状态，最深 19 层，队列剩余 0。动作覆盖次数为 Duplicate 182、Fail 10、Timeout 10、Unknown 4、Cancelled 82、Retry 4、Wake 132、Reopen 192。含负对照和实现回放的一次完整运行约 14.4 秒，未截断，无超时或结果不明的检查。

六个模型负对照分别在重复接纳、重启后调用旧动作、恢复后重写、接受其他尝试的回执、唤醒已停止的工作、丢失唤醒时产生预期反例。最后一项违反活性，其余违反安全性。

另在实现回放中模拟超过 Pi 的连续重启上限。关闭后将临时 Pi 库中未决任务的 `restarts` 设为 5，验证再次打开时拒绝启动、保留原意图、没有外部调用。此项检验超出了单次中断的模型范围，独立于 TLC 状态统计。

实现回放在 MemoryStore 和重开的业务 SQLite 上各运行一遍，Pi 均使用独立 SQLite。通过[真实宿主](../../src/pi-durable.ts)、WorkRunner 和 TeamEngine 检查并发接纳、重开后的身份复用、安全读重新领取、写入回执丢失、停止后重投、未重新绑定时唤醒。用[回执核对器](../../src/pi-reconciliation.ts)先核对错误尝试，再核对原尝试，外部写只发生一次。在隔离的源码副本分别去掉在途身份复用和尝试号核对，两种业务存储都检出对应错误，恢复原实现后复验通过。回放只覆盖代表轨迹。
