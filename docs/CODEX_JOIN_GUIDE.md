# Codex加入HarnessRoom指南

状态：staging原型1.6.0-dev.8（v0.8）。本文只说明如何让Codex加入一个已经存在的房间；当前按用户2026-12-23口径**Codex未接入**，本篇与Codex套件作为未来入口保留。不包含全局安装，不注册Gemini/DSH，也不改Codex的全局规则文件。

## 1. 前置条件

- Windows 11，Node.js 22+（当前本机CLI 22.23.3，宿主运行时24.21.0）。
- Codex CLI或桌面版，支持mcp add/remove；本机CLI 0.177.1。
- HarnessRoom原型目录：D:\deepseek_workspaces\ds11\HarnessRoom_dev。
- 数据根：I:\Harnessroom；房间必须已经由host创建，且处于open状态。
- 一个成员的邀请套件；不要手工拼nonce。

Codex二进制常见位置：

~~~text
C:\Program Files\WindowsApps\OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0\app\resources\codex.exe
~~~

版本号随Codex更新变化；本机2026-12-23实查可用版本为26.1209.5187.0（旧文档里的2770目录已不存在）。如果不在PATH，在PowerShell里设HROOM_CODEX指向实际codex.exe；套件脚本会按HROOM_CODEX→PATH→WindowsApps通配符的顺序查找。

## 2. host先生成邀请

在host所在会话执行：

~~~powershell
$env:HROOM_HOME='I:\Harnessroom'
$h='D:\deepseek_workspaces\ds11\HarnessRoom_dev\bin\hroom.mjs'
node $h invite --room <room> --host <host-member> --member codex-1 --harness codex
~~~

默认套件目录：I:\Harnessroom\invites\<room>\codex-1。返回里会有kit、invite_record、expires_at、nonce_sha256。nonce明文在套件的env.ps1里，房间日志只存哈希；但codex mcp add会把nonce写入~/.codex/config.toml，这是staging的已知代价。邀请默认7天过期；join成功即消费，不能重复使用。

## 3. 套件里有什么

| 文件 | 用途 |
|---|---|
| invite.json | 房间、成员、harness、角色、过期时间、nonce_sha256；不含明文nonce |
| env.ps1 | 当前进程的身份环境：HROOM_HOME/ROOM/MEMBER/HARNESS/ROLE/TASK/NONCE/SOURCE_ROOT/MCP/NODE |
| env.cmd | 同一套变量的cmd版本 |
| codex-mcp-add.ps1 | 先remove再add全局MCP名hroom，把7个HROOM_*变量传给MCP进程 |
| codex-mcp-remove.ps1 | 注销hroom |
| run-codex.ps1 | 用codex exec --skip-git-repo-check --json -C <房间>跑prompt.md；执行前清HROOM_NONCE |
| prompt.md | 给Codex代表的加入、wait/ack、任务、报告、边界指令 |
| JOIN.md | 面向操作者的最短步骤与排错 |

## 4. 最短加入流程

在PowerShell里进入套件目录：

~~~powershell
Set-Location 'I:\Harnessroom\invites\<room>\codex-1'
Set-ExecutionPolicy -Scope Process Bypass -Force
. .\env.ps1
.\codex-mcp-add.ps1
~~~

注册成功后：

~~~powershell
$codex = $env:HROOM_CODEX
if (-not $codex) { $c = Get-Command codex -ErrorAction SilentlyContinue; if ($c) { $codex = $c.Source } }
if (-not $codex) {
  $cand = Get-ChildItem "C:\Program Files\WindowsApps\OpenAI.Codex_*\app\resources\codex.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cand) { $codex = $cand.FullName }
}
& $codex mcp list
~~~

应看到hroom，命令是node加hroom-mcp.mjs，环境里带HROOM_HOME/ROOM/MEMBER/HARNESS/ROLE/NONCE/SOURCE_ROOT。

然后二选一：

1. 交互式：打开Codex会话，让它读套件目录的prompt.md，按里面的循环工作。
2. 短命代表：执行 .\run-codex.ps1；它清掉进程内的HROOM_NONCE，并-C到房间目录跑一轮，结束即退出，不常驻。

不论哪种，Codex第一步都应调用hroom的join工具，并显式传room=<room>；HROOM_ROOM已锁定，不能传其他房间。加入成功后工具列表里才可正常调用status/board/wait等。

## 5. 手动注册（脚本失败时）

~~~powershell
$codex=(Get-ChildItem 'C:\Program Files\WindowsApps\OpenAI.Codex_*\app\resources\codex.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
$node='C:\Program Files\nodejs\node.exe'
$mcp='D:\deepseek_workspaces\ds11\HarnessRoom_dev\bin\hroom-mcp.mjs'

& $codex mcp remove hroom
& $codex mcp add hroom --env HROOM_HOME=I:\Harnessroom --env HROOM_ROOM=<room> --env HROOM_MEMBER=codex-1 --env HROOM_HARNESS=codex --env HROOM_ROLE=worker --env HROOM_NONCE=<从env.ps1复制> --env HROOM_SOURCE_ROOT=I:\Harnessroom\rooms\<room> -- $node $mcp
& $codex mcp list
~~~

注意：--env只对stdio MCP有效；--前是Codex参数，--后是MCP启动命令。不要把nonce写进命令行历史或聊天；手动注册只用于排错，正常走env.ps1。

## 6. Codex代表的工作循环

| 步骤 | 工具 | 说明 |
|---|---|---|
| 入房 | join | 显式传room=<room>；HROOM_ROOM已锁定，不能跨房 |
| 看板 | board/status | 看任务、成员、未读 |
| 等事件 | wait | timeout 25；to=me只看定向；blocked_by用普通wait消费并ack，不要抬高after |
| 领任务 | task_get→task_claim | 先看验收标准与required_inputs |
| 写产物 | put | name用ASCII，内容≤2MB；返回artifact_id与sha256 |
| 提交 | task_submit | 至少一个artifact |
| 协作 | send | 短消息≤2KB；大内容用put后发artifact_id |
| 确认 | ack | 每批处理完ack token；不要跳过广播 |
| 报告 | report | 关房前写本成员报告 |
| 关房 | close/ack closing | 只有host能close；成员ack closing后退出 |
| 退出 | leave | 清理在线状态 |

23个MCP工具短名：up join status board send wait ack task_add task_claim task_get task_submit task_accept task_reject put get report leave close spawn doctor monitor workflow_next handoff。spawn在staging固定返回E_UNSUPPORTED。

## 7. 安全边界

- nonce是凭据：落在env.ps1/env.cmd，并且codex mcp add --env会把它持久化到~/.codex/config.toml；不要贴到聊天、报告、日志、提交信息。
- 清理顺序：先注销hroom，再删除套件目录。加入成功就删套件会导致codex-mcp-remove.ps1不可用；此时直接运行codex mcp remove hroom。
- Codex只通过hroom MCP读写房间；不要绕过MCP直接改rooms目录。
- HROOM_SOURCE_ROOT只允许房间或host显式给出的源根；put的file_path、report的file_path、up的brief_path都受它约束。
- 一个Codex会话只接一个房间：全局MCP名固定hroom，换房先codex mcp remove hroom，再对新套件执行add。
- 不把HROOM_NONCE、token、本机凭据写进任何消息或报告；不替其他成员做决定。

## 8. 排错

| 现象 | 处理 |
|---|---|
| codex mcp list没有hroom | 重启Codex会话；MCP只在会话启动时加载 |
| E_MEMBER_ACTIVE | 旧PID仍存活；先结束旧进程或让它leave。旧PID已退出时join会写member.rejoined |
| E_NONCE_MISMATCH | leave后旧nonce已作废；让host重新invite并用新nonce，不要手改 |
| E_NONCE_REVOKED | 该nonce已随leave作废；让host重新invite |
| E_INVITE_EXPIRED | 邀请过期；host重新invite |
| E_INVITE_EXISTS | 套件目录已存在；加--force覆盖，或换目录 |
| E_ROOM_MISMATCH | HROOM_ROOM锁定房间与参数不一致；清掉HROOM_ROOM或改参数 |
| E_PATH_ESCAPE | 源文件在HROOM_SOURCE_ROOT之外；让host把文件放进房间，或调source root |
| E_WAIT_CONFLICT | 同一成员并发wait；staging单pending，先ack旧token再wait |
| codex mcp add失败 | 检查node与hroom-mcp.mjs绝对路径、空格引号、HROOM_CODEX；用脚本而不是手拼 |
| run-codex.ps1立即退出 | 看它输出的JSON；常见是MCP未注册、join失败、nonce缺失 |

## 9. 清理

~~~powershell
.\codex-mcp-remove.ps1
Set-Location ..
Remove-Item -Recurse -Force 'I:\Harnessroom\invites\<room>\codex-1'
~~~

如果套件脚本已经删除，用Codex绝对路径独立注销：

~~~powershell
$codex=(Get-ChildItem 'C:\Program Files\WindowsApps\OpenAI.Codex_*\app\resources\codex.exe' -ErrorAction SilentlyContinue | Select-Object -First 1).FullName
& $codex mcp remove hroom
~~~

如果Codex已经join但没有leave，host可在board里看到该成员；关房时按closing流程处理。不要直接删房间日志来“清理”，日志是唯一真相。

## 10. staging限制

- 没有安装器，所有路径都是绝对路径。
- 没有supervisor：join、wait、任务循环由Codex会话或run-codex.ps1驱动，不自动拉起。
- 没有PID祖先链和OS写边界；nonce+PID比较只是过渡层。
- 没有全局规则/技能触发；本文和套件prompt.md就是当前入口。
- 真实Codex exec探针尚未跑；第一轮加入后请把结果回执给DSH，作为P2验收证据。
