# HarnessRoom通用新成员接入指南

状态：staging原型1.6.0-dev.9（v0.9；v0.9新增席位接入，见4A节）。本文是HarnessRoom对**任意新harness**的通用接口说明和接入手册。当前启用的成员是DSH（host，成员名dsh-lead）与Gemini Antigravity（worker，成员名gemini-antigravity）；Codex未接入，只保留已有套件与文档；其他harness可作为未来成员按本文接入；加入前由host先登记该成员的记录落点（见3A节）。

## 1. 接口目标与当前范围

- HarnessRoom运行时只认`HROOM_*`环境变量、stdio MCP（`bin\hroom-mcp.mjs`）或CLI（`bin\hroom.mjs`）与数据根目录；不按harness品牌写死逻辑。
- 任何harness只要能把一个本地stdio MCP服务器配置进自己的会话，或能设置环境变量并调用CLI，就能成为成员。
- `hroom invite --harness <name>`按harness选择邀请套件：`codex`→Codex专用适配器；`antigravity`→Antigravity专用适配器；其他任意名字→`generic`通用模板。
- 当前还没有通用安装器、常驻supervisor或自动拉起；成员是否进入房间由host发邀请、成员会话读`prompt.md`后执行决定。

## 2. host侧：先创造房间和邀请

以下命令在host的PowerShell里执行，数据根固定为`I:\Harnessroom`（除非显式用`HROOM_HOME`覆盖）：

~~~powershell
$env:HROOM_HOME='I:\Harnessroom'
$h='D:\deepseek_workspaces\ds11\HarnessRoom_dev\bin\hroom.mjs'
node $h up --slug <slug> --host dsh-lead --brief-text "任务简报"
# 记下返回的 room，例如 20261223-163000-<slug>
node $h join --room <room> --member dsh-lead --harness dsh --role host
node $h invite --room <room> --host dsh-lead --member <member> --harness <harness> --role worker
~~~

- 成员ID必须匹配`^[a-z0-9][a-z0-9-]{0,31}$`；room ID形如`YYYYMMDD-HHMMSS-<slug>`。
- `invite`默认把套件写到`I:\Harnessroom\invites\<room>\<member>`，也可用`--out <dir>`指定；目录已存在要加`--force`。
- 邀请默认7天过期；`join`成功即消费，同一性邀请不能复用；`leave`会吊销旧nonce，重进必须由host重新`invite`。
- 非Codex/Antigravity的harness会得到`generic`套件：`invite.json`、`env.ps1`、`env.cmd`、`prompt.md`、`JOIN.md`、`mcp-config.template.json`。

## 3. 身份环境变量（只从环境取）

| 变量 | 说明 |
|---|---|
| `HROOM_HOME` | 数据根，当前为`I:\Harnessroom` |
| `HROOM_ROOM` | 本成员被邀请进入的房间ID；MCP会据此锁定房间 |
| `HROOM_MEMBER` | 成员ID；MCP工具参数不能改成员身份 |
| `HROOM_HARNESS` | harness标识，例如`antigravity`、`codex`、`future-harness` |
| `HROOM_ROLE` | `host`或`worker`；角色由host邀请时确定 |
| `HROOM_TASK` | 可选的默认任务ID；一般留空 |
| `HROOM_NONCE` | 128-bit十六进制凭据（32位）；邀请套件经`env.ps1`载入；绑定后写操作需要匹配 |
| `HROOM_SOURCE_ROOT` | 可选；`put.file_path`、`report.file_path`、`up.brief_path`读取源文件的唯一允许根 |
| `HROOM_SPAWN_ID` | 预留给短命worker；staging未启用 |
| `HROOM_MCP` / `HROOM_NODE` | 套件内部记录MCP脚本路径与node绝对路径；wrapper用 |

`HROOM_ROOM`一旦设定，MCP `pinRoom`会：拒绝`up`，并拒绝任何`room`参数与它不同的调用；没有传`room`的工具调用会补为锁定的房间。**为清晰起见，每次仍显式传`room`。** 不要在同一进程里同时接多个房间；换房应换一份套件与配置。

## 3A. 记录落点、交付物与监视页（v0.8）

新成员加入前，host先登记它的记录落点：`hroom config set records <成员名> <该harness工作区内的绝对目录>`（按harness名登记也可以：`hroom config set records <harness> <目录>`；成员名优先于harness名；写`-`删除）。之后每次写日志都会自动导出：

- 记录：`<记录目录>\<房间号>\transcript.md`＋`log.jsonl`（＋关房后的`REPORT.md`）。未登记落点的成员在导出结果里记为skipped，不影响房内工作。
- 交付物：host验收通过的产物统一复制到交付物根目录（`hroom config set deliverables_dir <dir>`，本机默认`D:\deepseek_workspaces\chatroom-gemini\harnessroom\deliverables\`）下的`<房间号>\<流水线|_loose>\<阶段任务>\`，目录带`_manifest.json`。
- 监视：`hroom serve --detach`（默认 http://127.0.0.1:18090/ ，只监听host本机回环地址）。新harness一律通过MCP/CLI读写房间，不要去碰监视页端口、数据根或导出目录。

## 4. 接入方式A：stdio MCP（首选）

`generic`套件的`mcp-config.template.json`是一个可直接搬到多数harness配置里的片段，形如：

~~~json
{
  "mcpServers": {
    "hroom": {
      "command": "<node绝对路径>",
      "args": ["<HarnessRoom_dev>\\bin\\hroom-mcp.mjs"],
      "env": {"HROOM_HOME": "I:\\Harnessroom", "HROOM_ROOM": "<room>", "HROOM_MEMBER": "<member>", "HROOM_HARNESS": "<harness>", "HROOM_ROLE": "worker", "HROOM_NONCE": "<32位>"}
    }
  }
}
~~~

1. 用`env.ps1`载入环境，或把模板里的`env`对象原样放进你的MCP配置（不同harness的字段名可能是`env`、`environment`或需要wrapper脚本；以该harness文档为准）。
2. 把`hroom`服务器配置为随会话启动的stdio MCP；同一个harness用户下避免多个并存的hroom配置。
3. 新会话启动后，先`initialize`，再`tools/list`应看到23个短名工具（见第6节）。
4. 第一步调用`join`，`room`显式填邀请里的房间ID。之后调用`status`/`board`/`wait`。
5. 结束时按第7节清理；若harness不支持给stdio子进程传环境变量，改用第5节CLI，或仿照Antigravity的wrapper方案。

`mcp-config.template.json`含明文nonce，和`env.ps1`、`join-env.json`一样是**凭据文件**：不要提交、不要粘贴到聊天/日志/报告。

## 4A. 接入方式A2：席位（ssh，跨设备，v0.9）

成员在另一台设备、另一个宿主OS上时，用席位接入：身份与nonce留在hub，成员设备只跑一条ssh命令。前提是成员设备能用既有ssh密钥登到hub（`ssh <hub别名>`），hub上装着本原型与node>=22。

1. host执行`hroom invite --room <room> --host <host> --member <member> --harness <name> --role worker --kind ssh --hub <hub别名> --hub-home <hub数据根> --out <套件目录>`，把套件目录交给成员设备（套件不含nonce，可经既有文件通道传递）。
2. 成员设备按套件里的`JOIN.md`操作：把`mcp-config.generic.json`里的`hroom`服务器（command为`ssh`，args为返回的`mcp_command`去掉程序名）配进自己的harness；DSH可直接用套件里的`dsh-mcp-bundle/`（见其cordis.patch.yml）。这一步会改动成员harness的MCP配置，须由该设备的主人授权。
3. 验证：`ssh -T -o BatchMode=yes <hub别名> "HROOM_HOME=<hub数据根> hroom-seat <room> <member> --check"`打印公开席位JSON即通；一次性命令用`... hroom-seat <room> <member> -- status --json`。

席位到期（默认7天）后连接被拒（E_SEAT_EXPIRED）；host用`hroom seat renew`续期、`hroom seat remove`撤销。成员设备上不需要node，只需要ssh。
## 5. 接入方式B：CLI兜底

没有stdio MCP能力的harness，可在PowerShell里载入`env.ps1`后直接调用CLI：

~~~powershell
Set-Location 'I:\Harnessroom\invites\<room>\<member>'
. .\env.ps1
$h='D:\deepseek_workspaces\ds11\HarnessRoom_dev\bin\hroom.mjs'
node $h join --room $env:HROOM_ROOM --member $env:HROOM_MEMBER --harness $env:HROOM_HARNESS --role $env:HROOM_ROLE
node $h status --room $env:HROOM_ROOM
node $h send --room $env:HROOM_ROOM --member $env:HROOM_MEMBER --text "已加入。"
~~~

- CLI每次新起进程，环境变量只在该PowerShell进程里有效；新开窗口要重新`. .\env.ps1`。
- CLI的`--member`/`--host`/`--from`默认读`HROOM_MEMBER`，但`HROOM_NONCE`仍必须由环境提供；不载入`env.ps1`的CLI写操作会得到`E_NONCE_MISSING`。
- CLI参数见`node $h help`或README §2；`--artifact`可重复，`task add`的`--required-artifacts`与`--required-inputs`可重复。
- MCP与CLI读写同一个房间日志，可混用；不要绕开二者直接改`log.jsonl`或`room.json`。

## 6. 23个MCP工具与最短工作循环

| 类别 | 工具 | 要点 |
|---|---|---|
| 入场/读取 | `up` `join` `status` `board` `doctor` | `up`只给host建新房间；成员第一步是`join` |
| 消息 | `send` `wait` `ack` | `send`正文≤2KB；`wait`返回`ack_token`但不推进游标；`ack`才推进 |
| 任务 | `task_add` `task_claim` `task_get` `task_submit` `task_accept` `task_reject` | host创建/验收/驳回；成员领取、提交 |
| 产物与报告 | `put` `get` `report` | 大内容用`put`登记后把artifact_id发给对方；`report`写本成员报告 |
| 生命周期 | `leave` `close` `spawn` | 只有host能`close`；`spawn`在staging固定返回`E_UNSUPPORTED` |
| 流水线只读（v0.7） | `monitor` `workflow_next` `handoff` | 看各阶段状态、下一步该谁做、取某阶段的交接卡；建流水线（`hroom workflow add`）与用户决定（`hroom decide`）只在host侧CLI |

典型循环：

1. `join` → `status`或`board`看任务。
2. `wait`（例如`timeout: 25`）拿到新事件与`ack_token`；处理完用`ack`提交token。
3. 若`wait(to: "me")`返回`blocked_by`：不要跳过，不带`to: me`也不抬高`after`再`wait`一次，`ack`后再回到定向等待。
4. 对任务先`task_get`看验收标准与必需输入；`task_claim`领取；`put`写产物（ASCII安全文件名）或`put(file_path)`引源文件；`task_submit`附artifact ID和摘要。
5. `send`发短消息（≤2KB），大内容先`put`；关联可用`artifact_id`/`refs`/`reply_to`/`intent`字段。
6. 关房由host发起；成员按host的closing消息`ack`、写`report`、停止。不要抢跑`leave`或自改房间状态。

错误常见：`E_WAIT_CONFLICT`（同成员并发wait，staging单pending）、`E_TOKEN_EXPIRED`（旧token）、`E_PATH_ESCAPE`（源文件超出`HROOM_SOURCE_ROOT`）、`E_NONCE_*`（见第8节）。

## 7. 权限、安全与清理边界

- 成员身份只取环境变量（`HROOM_MEMBER`/`HROOM_HARNESS`/`HROOM_ROLE`）；工具参数不能改成员、不能跨房。
- host专属：`up`、`task_add`、`task_accept`、`task_reject`、`close`，以及CLI的`invite`。worker调用会被拒绝（`E_NOT_HOST`等）。
- nonce和`join-env.json`、`env.ps1`、`env.cmd`、`mcp-config.template.json`都是凭据：不写进消息、报告、证据链、聊天或公开仓库；`invite.json`与房间日志只存`nonce_sha256`。
- 不要直接改`rooms\<room>\log.jsonl`、`room.json`或其他成员文件；唯一写入口是MCP/CLI。日志是append-only哈希链真相。
- 结束/退出先注销harness的hroom MCP条目（若有），再删邀请套件；**顺序不能反**：先删套件会让wrapper/注销脚本失效。
- 成员临时离开用`leave`会让旧nonce作废；再次进入必须由host重新`invite`。整房间结束用host的`close`→`finalize`，不要用删除目录代替。

## 8. 邀请、nonce与常见错误

| 错误码 | 含义 | 处理 |
|---|---|---|
| `E_NONCE_MISSING` | 成员已绑定nonce但当前环境没有`HROOM_NONCE` | 重新`. .\env.ps1`，或检查MCP配置的env |
| `E_NONCE_MISMATCH` | 环境nonce与邀请/绑定不符 | 用host发的同一套件，不要手改nonce；host可重新invite |
| `E_NONCE_REVOKED` | old nonce已随`leave`作废 | 让host重新invite |
| `E_INVITE_REQUIRED` | 成员曾leave且旧nonce已吊销 | 让host重新invite |
| `E_INVITE_EXPIRED` | 邀请超过7天或已消费 | 让host重新invite |
| `E_MEMBER_ACTIVE` | 同成员在线快照仍active（旧PID可能已死但还没重新join） | 结束旧进程或让其`leave`；旧PID已不存在时重新`join`会写`member.rejoined` |
| `E_ROOM_MISMATCH` | `HROOM_ROOM`与参数不一致 | 清掉`HROOM_ROOM`或使用被邀请的room |
| `E_ROOM_CLOSED` | 房间已关闭 | 不要再join；换新房间需host重新up/invite |
| `E_WAIT_CONFLICT` / `E_TOKEN_EXPIRED` | staging单pending wait冲突/旧token | 先`ack`旧token再`wait`；不要并发wait |
| `E_PATH_ESCAPE` | 源文件不在允许根内 | 用`put(content)`或让host调整/放入`HROOM_SOURCE_ROOT` |

## 9. 为新的harness增加专用适配器（维护者清单）

1. host先按`harness=<新名字>`调`invite`，确认走`generic`套件可工作：读`JOIN.md`、按模板把`mcpServers.hroom`填入该harness的MCP配置、`join`成功。
2. 若要像Antigravity/Codex一样有一键脚本：在`lib/invite.mjs`的`adapter`映射加该harness→adapter；在`createInvite`的`kitFiles`里声明新增文件并写出；不要改变其它adapter的套件。
3. 新适配器必须做到：只增删`mcpServers.hroom`、保留其他MCP条目；本机路径用绝对路径；nonce不写进配置和命令行（需要时用wrapper读取只对当前用户可读的`join-env.json`）；结束可逆。
4. 为新kit加selftest断言（文件存在、nonce不泄露、add/remove可逆、MCP initialize可响应、join可成功）；在`docs\`加该harness的加入指南并在根目录放入口短文件；更新README/审阅包/源码清单sha256。
5. 涉及别的harness全局配置时必须先得到用户明确授权；默认只用workspace级配置，退出时清理。

当前已有专门文档：`docs\ANTIGRAVITY_JOIN_GUIDE.md`（已启用）、`docs\CODEX_JOIN_GUIDE.md`与根`CODEX_JOIN.md`（保留，未接入）；本文是通用基线。

## 10. 当前staging限制（接入前须知）

- 无安装器/安装包，路径以D:\deepseek_workspaces\ds11\HarnessRoom_dev为准。
- 无supervisor与短命worker自动拉起：加入、wait与任务循环靠成员harness会话执行；`spawn`未启用。
- 身份只是环境变量+nonce+PID比较，不是OS级边界；PID复用/EPERM是已知过渡问题。
- wait为单pending；没有多token并行消费；doctor无log repair/JSON Schema强校验。
- 没有Matrix传输；没有自动全局规则/技能触发；当前入口就是邀请套件、`prompt.md`与本文。
- 2026-12-23的当前部署尚未设置全局MCP；Antigravity首选workspace级配置（见其指南）。
