# 发布修订的自动纠错上限验证

[BT_F121–124 的需求与状态图](../requirements/publication-repair-limit.md)限定了单次主笔修订的纠错次数。在原有准入条件允许时，同类第 3 次或累计第 5 次校验失败就停止，最多授权 4 次额外生成。全局重试额度可以更早耗尽。

## 复验

在仓库根目录安装锁定依赖后运行。使用 Node 24.22.1、Java 21、TLA+ Tools v1.7.4 内的 TLC 2.19 和 Z3 4.13.4。[检查入口](../../specs/smt/publication-repair.mjs)校验 [JAR 的 SHA-256](../formal-verification.md#六个技能与完整入口)，从生产代码读取上限，核对 [TLC 配置](../../specs/tla/PublicationRepair.cfg)并执行真实任务机。复验不调用外部模型。

```sh
tools=$(mktemp -d)
curl -fL https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar -o "$tools/tla2tools.jar"
python3 -m pip install --target "$tools/z3" z3-solver==4.13.4.0
env -u MODEL_API_KEY MODEL_BASE_URL=http://127.0.0.1:1/v1 MODEL_NAME=formal-fixture MODEL_NO_AUTH=true \
  PATH="$tools/z3/bin:$PATH" TLA2TOOLS_JAR="$tools/tla2tools.jar" \
  node --import tsx specs/smt/publication-repair.mjs
```

## 有限范围与结果

[PublicationRepair.tla](../../specs/tla/PublicationRepair.tla) 从一个在途的主笔修订开始，至多恢复一次，允许任意重复消息和迟到的旧尝试。每次新诊断任意选择两种标识之一，覆盖与上次相同或不同的全部组合。同类判定依赖问题类型、规则和规范化字段。模型以归类后的诊断为输入，分别记录失败和授权次数，等待期间允许状态不变。

- `Accounting` 对照独立历史记录检查累计数、末尾连续次数和授权数。`Bounded` 要求首次触顶即退出且不再授权。
- `Progress` 假设 `WF_vars(Advance)`。修订持续可推进时，最终须收到有效结果、校验失败、不确定结果、取消或超时中的一种，才能保证退出这一轮。有效稿进入独立核检，结果不明时退出当前纠错循环。
- 单工作线程广度优先搜索生成 939 个状态，278 个不同状态，最深 7 层，队列剩余 0。未截断。动作覆盖次数为 Fail 94、Recover 24、Duplicate 268、Stale 139，OK、Unknown、Cancelled 和 Timeout 各 47。
- 五个 TLC 负对照均触发不变量。移除连续阈值得到 `1,1,1`，移除累计阈值得到 `1,1,2,1,1`。另三处反例为失败后重启清零、失败后重复授权、重启后旧尝试获准。
- MemoryStore 和 SQLite 分别回放两条阈值反例的输入和一条先停止再收到失败的轨迹，穿插重建引擎、重新领取、旧尝试和重复事件。真实实现均保留候选版本，不发布，触顶后拒绝再生成和消费。重新领取的普通请求费用与纠错重试记账分开检查。

Z3 用 53 位无符号位向量表达 `used ≤ cap` 的重试账本。对可达的 12 个（累计、连续）组合，用真实 XState 在最大安全整数满额和只剩一次额度两处观察准入和实际增量。假设其他条件已通过，重试余额只影响是否尚有空位。将两类结果推广到所有上述账本，询问能否发生回绕、超支或触顶后仍授权，得到 UNSAT。忽略发布上限和忽略全局额度的两个负对照均为 SAT，前者允许累计 5 次且连续 3 次后继续，后者在满额时加一使位向量回绕。对应输入均包含在真实任务机的边界检查中。

本次完整入口耗时约 11.5 秒，无求解器 unknown 或超时。检查器遇到异常结果或超时会失败。以上范围不包含无限重启、外部服务、人工继续后的新工作、网络和工具的独立重试策略，亦不判定稿件质量。双存储回放只检查代表轨迹。场景定义另见 [Gherkin](../../features/93_publication_repair_limit.feature)。
