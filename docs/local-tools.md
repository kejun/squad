# 本地技能与 CLI 运行说明

所有 Bot 默认可用。服务先准备运行时、扫描技能并核对旧执行会话，再恢复和调度任务。技能目录不需要逐 Bot 配置，新增成员自动继承。`TeamConfig.localTools.enabled = false` 全部关闭，`Bot.localTools = false` 只关闭指定成员。

## 目录与配置

| 配置 | 默认/用途 |
| --- | --- |
| `SQUAD_LOCAL_SKILLS_ROOTS` | 默认运行账号 `~/.agents/skills/`；macOS/Linux 用 `:` 分隔额外的受信绝对路径，不自动扫描克隆项目 |
| `SQUAD_LOCAL_DATA_DIR` | 数据库旁的 `.squad-local/`；保存私有快照、命令日志、会话回执、默认任务目录和检查副本 |
| `SQUAD_WORKSPACE_ROOT` | 可选真实工程；不设置时每个群/任务使用独立空目录。必须与服务源码、数据库和运行时目录分开 |
| `SQUAD_LOCAL_TOOLS_ENABLED` | 默认开启；`false` 关闭启动扫描及 Bot 本地能力 |
| `SQUAD_PRIVATE_CLI_USAGE_FILE` | 自动 CLI 目录的可选私有用法文件。下节说明如何绑定并发布 |

`~` 属于服务器服务账号；容器需显式只读映射技能来源。顶层安装链接可用，同一真实来源去重；包内链接不得逃逸。单包默认最多1500个文件、32MiB，单文件2MiB；首轮最多检查200个入口，扫描达到边界明确报告不完整。目录缺失为空，单包损坏不阻止服务启动。目录元数据一次返回所有匹配条目，不再固定20条分页；正文最多48000字符，资源每页24000字符。

启动目录已绑定全包 manifest。首次激活制作并复验只读快照，更新来源不会改变已激活内容；后台刷新会发布新元数据；已绑定任务继续读取原版本。任务级绑定会跨 Bot/续办继承，名称先解析来源 ID 再读取已固定版本；旧任务仍使用已保存的旧快照；版本缺失明确返回 `SKILL_VERSION_UNAVAILABLE`。技能资源过多时先给有界清单，按相对路径继续读取。目录支持后台刷新；不自动下载、安装或执行 setup。

## Bot 的动作协议

```json
{"type":"listSkills","query":"验证"}
{"type":"loadSkill","skillId":"从目录复制的 local:..."}
{"type":"readSkillResource","skillId":"已激活ID","path":"references/guide.md","offset":0}
{"type":"runCli","executable":"node","args":["@skill/scripts/check.mjs"],"skillId":"已激活ID","cwd":".","timeoutMs":120000}
{"type":"runCli","executable":"gh","args":["pr","list"],"execution":"host","reason":"需要使用本机已登录的 GitHub 账号"}
```

每次只返回一个 JSON 动作，工具回执交给原 Bot 后继续模型循环。普通 CLI 可省略 skillId。`@skill/` 指选中技能的只读快照，`@workspace/` 指当前工作区；cwd 必须在工作区内。返回真实退出码、信号、受限 stdout/stderr、工程版本和变更文件清单。长输出及日志截断会明确标记。结果整体也有大小边界，不会因转义后的 JSON 过大留下无法结算的操作。

## 宿主命令授权

命令目录指定 `execution: host`、仅在宿主路径发现可执行文件，或使用宿主账户的 `yuque` 客户端时，执行器在保存调用前选择宿主环境，直接准备该次批准。未登记的命令名可通过宿主和沙箱的 PATH 核对可执行文件，全程无需启动命令。审批展示实际参数。普通双环境程序沿用所选环境，明确的沙箱专用安装继续使用沙箱。

其他命令省略 `execution` 时默认使用沙箱。Bot 确认需要本机登录态、网络、本地服务或系统能力时，可以带 `execution: host` 和具体 `reason` 提出申请。网页自动显示完整参数、真实工作目录、服务机器与账号、原因及权限范围，并提供“允许本次”、“允许本次会话”和“拒绝”。关闭提示不作决定，待处理卡片仍可打开；刷新与重启后仍能看到请求。

“允许本次”只授权这一条不可替换的命令，不建立永久 CLI 白名单。预备与等待不启动进程、不扣 CLI 执行额度，且释放工程租约；批准后重新领取并扣一次 ordinary。等待不循环请求模型。默认申请10分钟内有效，且不超过父工作期限。批准标识、参数、真实目录、工程内容、可执行文件或环境指纹不匹配时拒绝执行。恢复使未消费批准重新等待；已领取操作先核对日志，即使确定尚未启动也重新批准。已经运行而效果不明的命令不重放。

“允许本次会话”覆盖当前任务内全部 Bot 的后续宿主命令；仅在相同任务轮次、目标版本、工作区、宿主账号和环境内复用。页面刷新保留，任务结束、停止、目标或轮次改变、服务重启后失效。授权期间显示状态，并可点击“撤销会话授权”恢复按次审批；撤销影响尚未启动的命令。每条命令仍准备独立计划并重新校验完整参数、工程内容、可执行文件、环境与租约；不把沙箱命令自动升级为宿主执行。

遇到 `PERM_DENIED`、`Operation not permitted`、`EPERM`、`EACCES`、网络策略拒绝或 `ENOTFOUND localhost` 等签名，且任务确需本机登录态、宿主网络、本地服务或系统权限时，提示词要求 Bot 先申请具体宿主命令，不能直接宣布无法完成或要求粘贴内容。申请不等于执行，仍须用户批准；普通业务失败、参数错误、缺失文件或任意 DNS 错误不适用这一要求。

失败记录会在输入区和对应工作详情中显示“请求在宿主执行”。用户可直接从原始记录提出申请，不依赖模型主动选择；服务固定原命令和参数，弹出按次审批。已结束的当前任务可以同一目标版本续办，批准后的真实回执交给任务负责人继续整理。重复点击只创建一条操作；停止、旧目标、另一任务已活动、撤权或效果不明等情况拒绝申请。原失败记录保留，已记录的文件变更在审批原因中提示。

普通失败不会自动在宿主重试。模型、技能、命令输出及聊天中的“同意”不能批准；只有用户在同源页面提交对应批准标识，经过 TeamEngine 事务和 XState 守卫后，运行器才执行。拒绝与过期作为明确回执交回原 Bot。

宿主使用服务运行账号的真实 HOME、PATH 和认证环境，过滤服务私有配置及已登记的模型密钥，不加载交互式 shell。它能访问该账号的工作区外文件及网络；原 check/讨论目录副本仍存在，但宿主模式没有原沙箱的读写或网络隔离保证。它不会继承另一台机器、另一账号的登录态，也不会自动授予 macOS 辅助功能、录屏权限或提供交互终端。已知环境凭据在命令回执和落盘输出中脱敏，包括跨管道数据块的输出；未知文件凭据或主动编码后的内容不在此脱敏保证内。

专用浏览器验收：先 `npm run build`，再 `node scripts/verify-host-approval.mjs`；浏览器模块和二进制沿用 `SQUAD_PLAYWRIGHT_MODULE` / `SQUAD_CHROMIUM`。增加 `SQUAD_VERIFY_HOST_RETRY=1` 可验证失败记录按钮路径；`SQUAD_VERIFY_HOST_SESSION=1` 验证会话授权、刷新、撤销和重启失效。该脚本使用独立生产服务、模型 HTTP 夹具、浏览器点击与真实宿主命令，证据保存到 `reports/host-approval/`。

元数据查询不扣额度；技能正文、资源读取及 CLI 每次领取扣一次 ordinary。继续模型按原工作 bucket 计费，check 仍扣 checks；子操作不重复走通用请求扣费。保留现有评审、讨论汇总和负责人续办额度。

owner、assistance、facilitator 在授权范围内可使用本地工具。输入解析、讨论汇总和独立检查模型只读已提供的材料。工程验证由宿主从用户明确给出的受支持命令生成意图，领取后在绑定工程版本的隔离副本中执行，并将回执交给检查模型。源文件只读，仅 dist/test-results/reports/coverage 及任务临时目录可写。独立检查通过后，宿主另领取一次计入 ordinary 的 `verifyWorkspace`，同时核对权威工程与副本输入。版本变化会阻止发布。后台讨论也可在副本试验，其结果留在副本中。`Bot.tools` 管理业务权限，OS 写权限由执行沙箱决定。

## 长期读取经验

有可核对访问策略的专用 CLI 可以在 `SQUAD_ACQUISITION_READERS_FILE` 登记 `reading`。管理员只应登记已确认需要认证的单篇文档目录。目录末尾包含斜杠，当前匹配接受该目录下单个文档 slug。混合公开和私有文档时，将无法确认统一权限的目录交给普通读取路径。

下面的例子要求部署方已有 `yuque-reader document <URL>`。它输出唯一匹配文档记录，包含 `slug`、`book_id`、`body` 和布尔值 `complete`。只有确认书库、正文完整性及输出契约后才能登记。已有 CLI 的命令和响应如果不同，需要使用对应可信读取器。

```json
[
  {
    "id": "yuque-book-reader",
    "version": "1",
    "command": "yuque-reader",
    "argsPrefix": ["document"],
    "format": "json-document",
    "resource": { "kind": "url-argument", "index": 1 },
    "fields": { "ids": ["slug"], "bodies": ["body"] },
    "reading": {
      "urlPrefix": "https://www.yuque.com/team/book/",
      "namespaceField": "book_id",
      "namespaceValue": "expected-book-id",
      "completeField": "complete",
      "accountEnvironment": "SQUAD_YUQUE_ACCOUNT_SCOPE"
    }
  }
]
```

给服务进程设置非秘密的 `SQUAD_YUQUE_ACCOUNT_SCOPE`，例如 `team-reader.g1`。该值标识管理员确认的当前账号和认证版本。切换账号或认证范围时同时更新标识，无法确认时留空，系统按普通路径读取。环境变量只用于匹配，对模型提供的工具建议仅传递本轮参数。专用工具仍走正常授权和执行。只提供 `slug` 与 `body` 的输出还需要正文完整性证据。

如果专用读取器能用固定错误码确认整个认证范围失效，可以用 `credentialErrorCode` 登记该值。可信失败回执须在顶层 JSON 的 `error.code` 返回相同值。单篇正文返回登录页或资源不符按文档级反证处理。经核实在读取前会触发 `/bin/ps` 边界错误的专用调用可设置 `sandboxStartupPs: true`。原生命令出现同类错误时也可保留事实。只有已有可比对条件的观察才提示跳过。

普通协助成员默认可以在与负责人共享的任务工作区实现和验证具体改动。负责人用 `help` 说明改动范围和验收要求，协助成员用 `runCli` 查看、编辑和运行测试，回传相对路径、测试结果和回执标识。需要交付文件正文时，用产物提交。指定 `SQUAD_WORKSPACE_ROOT` 时使用绑定工程，否则使用任务自己的目录。

## 执行边界

生产后端固定 `@anthropic-ai/sandbox-runtime@0.0.81`，支持 macOS 与 Linux。macOS 需 `/usr/bin/sandbox-exec`、`/usr/bin/python3` 和 SRT 的依赖；系统 Python 以隔离模式调用 libproc，使用微秒启动时间和开机UUID核对服务/命令身份，不读取用户 Python 配置。Linux 需 bubblewrap、socat、ripgrep 和内核命名空间能力。`npm run verify:local-sandbox` 在真实后端验证边界，不可用退出78，不降级为宿主执行。Windows 后端尚未接入。

服务先探测自身身份再原子创建锁；活跃锁和未知平台/身份锁均不接管。Linux 旧版持久回执继续识别为 Linux 身份。macOS 的系统目录别名在技能边界与沙箱策略中先规范为真实路径；`@skill/` 和 `@workspace/` 展开为受检验的真实路径。沙箱使用系统 `/bin/bash` 包装结构化参数，macOS 的系统运行依赖包含 `/System/Library`、`/Library/Apple` 和 Homebrew 的 `/opt/homebrew`；子进程 PATH 可发现 `/opt/homebrew/bin`。

默认拒绝网络，文件读取从根目录拒绝后只开放系统运行依赖、任务目录和选中快照；服务目录、环境文件、数据库保持不可读，技能快照不可写。子进程只收到最小环境，不继承模型密钥、宿主代理或 `SRT_*` 私有环境；固定 SRT 的 Linux wrapper 已自行编码沙箱代理设置，不能把它返回的 `process.env` 合回子进程。需要凭据的 CLI 只能由可信宿主通过 `LocalRuntimeOptions.commandEnv` 明确配置，输出中的配置密钥会脱敏。

公共接口使用 executable + argv，outer spawn 为 shell:false；SRT 内部要求的命令文本逐参数做宿主转义，模型文本不能直接拼成 shell 程序。默认命令期限120秒，且不超过父工作剩余期限。单路模型输出16000字符、落盘日志128000字节，JSON 总回执也有上限。工程副本保留包内相对工具链接；逃逸或循环被拒绝。首次工程扫描最多50000个文件/链接、单文件64MiB、合计1GiB，每轮扫描10秒；达到边界明确失败，不制作部分工程的成功快照。此版本没有硬性 cgroup CPU/RAM/总磁盘配额，不应把文件/网络隔离当作完整资源配额或多租户隔离。

同一 canonical 工程在一个服务实例、同一数据库内串行领取，租约和领取在同一存储事务提交；排队不扣子操作预算。默认目录和副本按群/任务隔离。服务持有运行时锁；不能用不同数据库/运行时目录启动多个写同一工程的实例来获得跨实例互斥保证。

服务仍仅监听127.0.0.1。经隧道对外提供时，需要已具备身份校验的访问网关；Origin 检查不是账号认证。首期是一个受信服务账号的运行环境。

## 停止、重启与核对

停止先取消父会话，等待实际进程和后代结算；无法确认退出时保留 uncertain。取消/超时可能已写入，进程退出不等于效果已核对。租约不会因超时或重启自动释放。恢复先检查 fsync 的宿主日志：确认尚未启动可重新领取，已有确定回执可补交；启动和回执之间存在缺口时不重放写入。进程身份包含启动时间、boot ID、PID 命名空间及 /proc 映射，不能拿裸 PID 重启后直接发信号。

回执与模型检查点原子保存，格式修复及模型重试会继续读取已有证据。后台成员操作不确定时，方案师返回的草稿仍保存；等待讨论核对完成后再汇总，不会开始最终检查。

人工核对入口为宿主命令，先停止服务，使用同一 `.env`、数据库和运行时目录：

```sh
npm run local:operations -- --database /path/team.sqlite
```

输出未决操作的 room、task、operationId、真实回执、当前工作区文件摘要及 reviewDigest。检查命令实际影响，确认进程已退出后，使用刚读到的精确标识和摘要：

```sh
npm run local:operations -- --database /path/team.sqlite \
  --room ROOM --task TASK --operation OPERATION --confirm REVIEW_DIGEST
```

该命令不执行 CLI，只把操作者确认转成 `LOCAL_RECONCILE(receipt)`。文件或回执变化使摘要失效；进程未退出或身份不明时拒绝确认。停止任务完成结算；仍有效的活动任务下次启动从检查点续办。若进程已退出但退出码遗失，确认效果仍不会伪造命令成功。

## 验证命令

```sh
npm run simulate:local-tools
npm run check
npm run build
npm run verify:local-sandbox
```

前3项覆盖真实 XState、事务、技能目录、受控 HTTP 模型协议和真实子进程夹具；进程夹具明确不宣称 OS 隔离。最后一项必须在支持该后端的部署宿主另行通过。具体场景、模型摘要和执行结果见 [local-tools-verification.md](local-tools-verification.md)。

## 按用途或域名查找宿主 CLI

服务默认根据宿主及沙盒的有效 PATH 自动生成 CLI 目录，无需人工配置。它读取可执行文件的静态安装包说明和本机手册，提供用途、适用场景、资料来源及各环境的发现位置；缺少资料时保留命令并明确用途未知。服务不运行 `--help`、登录探测或安装命令来生成目录。目录会在后台刷新，成员决策只读取已发布的一致快照。

兼容嵌入仍可使用 `LocalRuntimeOptions.cliCatalog`，或通过 `SQUAD_CLI_CATALOG_FILE` 提供受信 JSON 元数据；显式空数组表示空目录。此方式不是正常启动的前提。目录不再限制200条、单条2000字符、总字节量或20条分页；未知字段、重复裸命令和无效参数仍会被拒绝。文件不得包含认证值、账号秘密或环境变量值。以下仅示例兼容格式：

```json
[
  {
    "command": "gh",
    "description": "Read GitHub repositories, issues and pull requests",
    "domains": ["github.com"],
    "helpArgs": ["--help"],
    "examples": [
      { "description": "Read repository issues as JSON", "args": ["issue", "list", "--repo", "OWNER/REPO", "--json", "number,title"] }
    ],
    "execution": "host",
    "requirements": ["GitHub CLI must already be installed; host authentication and network access are required"]
  }
]
```

参数示例依据 [GitHub CLI 官方帮助](https://cli.github.com/manual/gh_issue_list)。宿主维护者应按安装版本核对说明；目录不会自动运行帮助、验证登录或安装依赖。用途、域名、环境要求、帮助 argv 和示例全部作为资料交给成员。元数据已足以确定参数时，成员可直接选择工具和执行环境；具体用法缺失时再针对该缺口读取帮助。`execution: host` 仍需现有宿主批准，不能先执行再补授权。

```json
{"type":"discoverHost","query":"GitHub issues"}
{"type":"discoverHost","query":"github.com","commands":["gh"]}
```

目录按命令、说明、适用场景、域名和环境要求进行多词检索，每个词都须命中；本地技能按名称、说明、来源和兼容要求使用相同规则。所有匹配条目一次返回，`nextCursor` 为 null。兼容的旧游标仍绑定原查询和目录版本；错误、伪造或跨版本游标明确拒绝。

`discoverHost.commands` 接受任意数量的有效裸命令名，查询与目录中的重复命令只检查一次。自动发现的存在性来自对应环境的静态文件观察，认证和网络可用性仍保持未知；目录之外的未查询命令也仍属未知。显式配置条目可能尚未安装，实际执行重新解析。目录不会授予执行、联网、凭据或 MCP 权限。

`discoverHost` 给模型的技能候选只含 `skillId`、`name` 和 `description`。宿主持有完整目录，`loadSkill` 成功时绑定实际版本，旧目录回执在续办时使用同一候选投影。

### 登记私有 CLI 用法

管理员可把已核准的工具说明或事先取得的帮助文本写入 JSON。下例的 `realPath` 应替换为所选执行环境中该命令实际解析到的规范绝对路径。

```json
{
  "version": 1,
  "entries": [
    {
      "command": "document-reader",
      "execution": "host",
      "realPath": "/opt/team/bin/document-reader",
      "description": "按文档 ID 读取团队知识库文档",
      "aliases": ["团队知识库", "knowledge base"],
      "examples": [{ "description": "按 ID 读取文档", "command": "document-reader get DOC_ID" }],
      "help": "用法\n  document-reader get DOC_ID"
    }
  ]
}
```

使用与服务相同的运行账号和搜索路径执行导入。导入器核对所选环境的安装，计算可执行文件的 SHA-256，并以原子替换写入指定文件。输入可预先指定 `sha256`，此时导入器会核对该值。导入和后台刷新仅读取文件，均无需运行工具帮助。

```sh
node --import tsx scripts/import-private-cli-usage.ts /path/approved.json /path/private-cli-usage.json
```

将生成文件的路径配置到 `SQUAD_PRIVATE_CLI_USAGE_FILE`。自动目录按命令、环境、规范路径和可执行文件摘要核对每条用途。可执行文件变更后，重新核对资料并导入即可在后续目录刷新中更新。文件损坏、行格式不符或命令及环境组合重复时，服务继续使用已有的公共与本机资料。

文件上限为 256 KiB，每份最多 64 条。每条描述最多 512 字节，可有最多 8 个别名、3 条示例和 4 KiB 帮助文本。帮助文本允许换行和制表符。参与核对的可执行文件大小须在 16 MiB 以内。首轮检索使用描述与别名，详细用法由获准的成员按需查询。填写前将凭据、账号和私有文档正文从资料中移除。用法资料不会授予工具执行权限。

`system.describeCli` 按实际命令和环境查询。它依次选用公共 Clidex 用法、已核验的私有用法或本机说明。安装路径、可执行文件摘要和本机资料路径留在宿主。若沙箱请求指向宿主专属命令，回包提供 `CLI_REQUIRES_HOST` 及 `requiredExecution: "host"`。查询不启动进程，也不创建审批。相同用法的反复查询受通用循环检测约束。[目录与查询流程](state-diagrams.md#私有-cli-用法与查询路由)

## 中间产物、标准输入与经验

将后续调用要用的文件放在当前工作区。`runCli` 可以使用 `stdin:{"path":".tmp/input.pgm"}` 传递工作区文件的原始字节；路径相对工作区根目录，与 `cwd` 无关。只有工具文档确认支持标准输入时才使用。例如 tesseract 的 `args:["stdin","stdout"]` 从输入读取图片并输出文字，所需语言包和格式仍须核实。宿主批准计划包含输入路径、大小和SHA-256；输入改变需要重新核对，越界或私有输入在进程启动前拒绝。

`shared_tool_experiences` 用条件、行动、预期结果和验证来源指导下一步。内置工作区与OCR配方在新任务首轮即可使用；同会话历史能力事实只有配置与目录仍匹配才可复用。重复元数据以可核对版本引用当前完整目录，保留来源；进程退出成功、历史读取和配方本身不能证明当前文档已取得，也不能代替宿主批准。
