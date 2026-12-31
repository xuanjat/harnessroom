# HarnessRoom staging原型

状态：**staging原型**（1.6.0-dev.9，v0.9）。当前按用户2026-12-23口径，只启用DSH（host，成员名dsh-lead）与Gemini Antigravity（worker）两方；**Codex不接入**，但Codex适配器、手册与future harness通用入口保留。仍是staging：没有安装器、没有默认注册全局MCP、没有启用自动拉起。v0.8（2026-12-25）新增本地监视网页、写日志后自动导出、每个harness的记录落在各自工作区、审核通过的交付物集中存放（见3A节）。

2026-12-23首次实机接入：正式房`20261223-163050-harnessroom`已open，`dsh-lead`（host）与`gemini-antigravity`（worker）均active；房内首条流水线WF-OPCARD（产出《HarnessRoom工作流操作卡》，每阶段用户审核）：S1起章已验收（gemini-antigravity），S2按用户意见定稿待dsh-lead领取，S3照卡实测等上游；截至2026-12-25 last_seq 23，已验收交付物1件。所有chatroom工作与记录留在`D:\deepseek_workspaces\chatroom-gemini\harnessroom\`；证据与审阅材料见`docs\REVIEW_PACKET_v0.8.md`。

默认数据根为 **I:\Harnessroom**（用户2026-12-12指令：聊天记录与需要存储的信息全部放这里）；测试可用HROOM_HOME临时覆盖。CLI和MCP都只读写这个目录；测试数据放在I:\Harnessroom\_selftest，正式房间放在I:\Harnessroom\rooms。

v0.9（2026-12-28）新增**席位（seat）**：成员身份留在hub，设备只凭既有ssh密钥接入，同一房间可横跨Windows、Ubuntu与多台设备（见5A节）。

## 1. 这个原型已经能做什么

- 文件系统单一真相：每个房间一个append-only的log.jsonl，事件带prev/hash哈希链；room.json只是可重建缓存。
- 房间生命周期：up、join、send、wait、ack、report、leave、close、finalize；close --finalize只有带--force时才允许从open一步关房，默认必须显式两步。
- 任务流水线：task_add、task_claim、task_get、task_submit、task_accept、task_reject；验收产物固定复制到files/final/<task>/<id>_<base>，同哈希幂等、异哈希冲突。
- 公共文件区：put/get，按任务和成员分目录；ASCII文件名、扩展名白名单、路径守卫、sha256校验；验收时复制到files/final。
- 身份与写保护：成员身份只取HROOM_*环境变量；join可把128-bit nonce的sha256写入presence/<member>.json，后续写操作校验HROOM_NONCE；明文nonce不写日志。join带PID校验，已在线且未绑nonce的成员不能事后补绑。
- 邀请与吊销：host用invite命令生成一次性加入套件；**Antigravity**套件含join-env.json、hroom-mcp-wrapper.mjs、antigravity-mcp-config.mjs、antigravity-mcp-add/remove.ps1、run-antigravity.ps1、prompt.md和JOIN.md；**generic**套件含mcp-config.template.json；**Codex**套件保留。nonce只出现在env/join-env文件，invite记录只存哈希；join成功后邀请记录被消费。leave把旧nonce写入吊销列表，旧nonce再join返回E_NONCE_REVOKED。
- 定向消息：send --to <member>只对收件人和发送者可见；wait支持--kinds与--to me；ack先写member.ack到日志，再原子更新cursors/<member>.json，游标丢失后可从日志恢复。to=me的wait遇到未定向的广播会返回blocked_by，不会越过未消费消息签发token。
- 关房：所有任务accepted/cancelled、且已验收artifact的final文件存在并与日志sha256一致，才允许closing；REPORT.md先写临时文件并fsync，再落room.closed(report_sha256)，最后原子rename；closed后REPORT.md缺失或哈希不符可幂等重建。
- 无值守等待：wait做有界长轮询，fs.watch加500ms兜底，不靠常驻进程，也不靠端口；支持AbortSignal，supervisor退出时可以立刻中止等待。
- MCP：stdio JSON-RPC，20个短名工具；initialize/ping/tools/list不排在写队列后面，wait调用可以与ping并发；stdin结束后先中止wait再退出。
- 源码路径守卫：词法检查（空字节、盘符相对路径、UNC/设备前缀、NTFS ADS、Windows非法字符、段尾点/空格、CON等保留名）和within检查，再做existsSync/realpath/lstat，越界路径返回E_PATH_ESCAPE。
- 自测：tests/selftest.mjs跑完整闭环，当前27条通过；新增Antigravity wrapper套件与generic未来成员模板两条检查。

## 2. 快速开始

~~~powershell
$env:HROOM_HOME='I:\Harnessroom'
$h='D:\deepseek_workspaces\ds11\HarnessRoom_dev\bin\hroom.mjs'

node $h up --slug demo --host dsh-lead --brief-text "演示任务：调研并写一页报告"
# 记下返回的 room，例如 20261223-163000-demo

node $h join --room 20261223-163000-demo --member dsh-lead --harness dsh --role host
node $h join --room 20261223-163000-demo --member gemini-antigravity --harness antigravity --role worker

node $h task add --room 20261223-163000-demo --host dsh-lead --id T1 --title "调研" --required-artifacts report.md
node $h task claim --room 20261223-163000-demo --member gemini-antigravity --task T1
node $h put --room 20261223-163000-demo --member gemini-antigravity --task T1 --content "# 报告" --name report.md
node $h task submit --room 20261223-163000-demo --member gemini-antigravity --task T1 --artifact A-... --summary "完成"
node $h task accept --room 20261223-163000-demo --host dsh-lead --task T1
node $h wait --room 20261223-163000-demo --member gemini-antigravity --timeout 5
node $h close --room 20261223-163000-demo --host dsh-lead
node $h close --room 20261223-163000-demo --host dsh-lead --finalize --force
~~~

给Gemini Antigravity生成加入套件：

~~~powershell
node $h invite --room <room> --host dsh-lead --member gemini-antigravity --harness antigravity --role worker
# 默认套件目录：I:\Harnessroom\invites\<room>\gemini-antigravity
# 再按套件里的JOIN.md操作；完整说明见 docs\ANTIGRAVITY_JOIN_GUIDE.md
~~~

未来新harness（非Codex、非Antigravity）用generic套件：

~~~powershell
node $h invite --room <room> --host dsh-lead --member <member> --harness <harness> --role worker
# 得到mcp-config.template.json；先读 docs\NEW_MEMBER_GUIDE.md 和 JOIN.md
~~~

Codex适配器与 docs\CODEX_JOIN_GUIDE.md 保留，但本轮不接入Codex。自测：

~~~powershell
node D:\deepseek_workspaces\ds11\HarnessRoom_dev\tests\selftest.mjs
~~~

监视与导出（v0.8）：`hroom serve --detach`后打开 http://127.0.0.1:18090/ 看实时动态；每个harness的对话记录在各自工作区的记录目录里自动生成（见3A节），`hroom transcript --room <id> --member <m>`随时取用。

## 3. 目录与文件

~~~text
I:\Harnessroom\
  rooms\<room>\
    room.json              缓存，可重建
    log.jsonl              唯一真相，append-only，哈希链
    brief.v1.md            任务简报
    board.md               可选快照
    REPORT.md              finalize 后生成
    files\input\<task>\    host 预置输入
    files\work\<member>\   成员工作区
    files\final\<task>\    验收后冻结副本
    files\quarantine\      隔离区
    cursors\<member>.json  每成员游标与pending ack_token
    presence\<member>.json 成员在线快照与非明文nonce_sha256
    invites\<member>.json  待消费的加入邀请（只存哈希）
    reports\<member>.md    成员报告
    reports\.history\      旧报告归档
    spawns\<spawn_id>\     预留给短命worker的身份目录
    locks\log.lock         单写者锁
    locks\finalize.lock    关房报告互斥锁
    exports.json           最近一次导出快照（v0.8，可重建）
  invites\<room>\<member>\  默认邀请套件（nonce明文只在env/join-env文件）
  _selftest\                自测临时目录，成功后自动删除
  config.json               可选，落点配置（hroom config set，v0.8）
  monitor.pid               监视网页在跑时的pid/url/token（v0.8）
  export-errors.log         自动导出失败记录（v0.8，出错才会有）
~~~

命名规则：产物名只允许ASCII安全字符，扩展名白名单为md/txt/json/jsonl/csv/pdf/png/jpg/jpeg/svg/zip/py/js/ts/ps1/docx/xlsx/pptx；任务ID大小写折叠后唯一；所有路径必须落在房间内。

## 3A. 监视网页、自动导出与记录落点（v0.8新增）

- **监视网页**：`hroom serve --detach`后打开 http://127.0.0.1:18090/ （只监听本机回环地址）。首页列出全部房间；房间页实时显示每个harness的往来消息与全部事件（长轮询，写入后通常1秒内出现）、成员、流水线各阶段状态（plan_hold/waiting_upstream/ready/running/awaiting_user/awaiting_accept/rework/done/paused）、等用户审核的黄色横幅、已验收交付物、记录导出落点。`hroom serve --stop`停止；`hroom serve`不加`--detach`时前台运行，Ctrl+C停止。没有配置开机自启。
- **自动导出**：每次有事件写入log.jsonl后自动导出一次（关房finalize时再导一次）；监视页进程每秒巡检补漏。导出失败不影响房间主操作，错误写`<home>\export-errors.log`。`hroom export --all`手动重导全部房间，`hroom export --room <id>`重导单房间。
- **记录落点**（每个harness一份，落在各自工作区）：`<records根>\<成员>\<房间号>\transcript.md`（对话记录，以该成员为视角）＋`log.jsonl`（完整日志副本，哈希链不变）＋关房后的`REPORT.md`。本机默认：dsh-lead→`D:\deepseek_workspaces\ds11\HarnessRoom_records\<房间号>\`，gemini-antigravity→`D:\deepseek_workspaces\chatroom-gemini\harnessroom\records\<房间号>\`；其他成员或harness用`hroom config set records <member|harness> <绝对目录>`登记（成员名优先于harness名，写`-`删除）；环境变量`HROOM_RECORDS_DIR`整体覆盖（各成员各占一个子目录）。未登记落点的成员导出时记为skipped。
- **交付物落点**（只收host验收通过的产物）：`<交付根>\<房间号>\<流水线|_loose>\<阶段任务>\`，目录内带`_manifest.json`（路径、sha256、字节数、workflow、task、accepted_seq）；同名不同内容不覆盖，后到的记为`<名>.r<N>.<扩展名>`。本机默认`D:\deepseek_workspaces\chatroom-gemini\harnessroom\deliverables\`；`hroom config set deliverables_dir <dir>`或环境变量`HROOM_DELIVERABLES_DIR`可改。
- 随时取用：`hroom transcript --room <id> --member <m> [--out <f>]`输出某成员视角的对话记录；`hroom config get`查看当前落点。

## 4. MCP约定

启动：

~~~powershell
$env:HROOM_HOME='I:\Harnessroom'
$env:HROOM_MEMBER='gemini-antigravity'
$env:HROOM_HARNESS='antigravity'
$env:HROOM_ROOM='20261223-163000-demo'   # 可选：锁定单房，up会被拒绝
$env:HROOM_NONCE='0123456789abcdef0123456789abcdef' # 成员已绑定nonce时必填
$env:HROOM_SOURCE_ROOT='D:\some\allowed\dir'      # 可选：文件类工具唯一允许的源根
node D:\deepseek_workspaces\ds11\HarnessRoom_dev\bin\hroom-mcp.mjs
~~~

stdio，按行一个JSON-RPC消息；initialize/ping/tools/list立即处理，wait并发处理，其他工具串行执行；stdin结束后中止wait并退出。工具名是23个短名（v0.7新增只读的monitor、workflow_next、handoff；建流水线与用户决定只走host侧CLI）：

~~~text
up join status board send wait ack
task_add task_claim task_get task_submit task_accept task_reject
put get report leave close spawn doctor
monitor workflow_next handoff
~~~

身份只从环境变量取：HROOM_MEMBER（必填）、HROOM_HARNESS、HROOM_ROLE、HROOM_TASK、HROOM_SPAWN_ID；HROOM_ROOM锁定房间；HROOM_SOURCE_ROOT限制brief_path/report.file_path/put.file_path的读取范围。工具参数不能改成员身份，也不能跨房。spawn在staging中固定返回E_UNSUPPORTED。

## 5. 加入入口

### 5.1 Gemini Antigravity（当前）

host用`invite --harness antigravity`生成套件。套件里的`antigravity-mcp-add.ps1 -ConfigPath <workspace>\.agents\mcp_config.json`只增删`mcpServers.hroom`（command=node，args=[套件wrapper]），保留其他MCP条目；wrapper从套件`join-env.json`读取身份与nonce，nonce不写入配置。

**2026-12-23实测成功路线（Antigravity App，本地已登录）**：

1. 在Antigravity App：Create New Project → This Computer → Add Folder → 选择目标工作区（本次为`D:\deepseek_workspaces\chatroom-gemini`）→ Next → 在该项目开新会话。确认会话顶栏的项目就是目标工作区（不是其他旧项目）。
2. 把`prompt.md`（或本次的一次性`first_join_prompt.md`）发给Antigravity；它会通过workspace级`.agents\mcp_config.json`加载hroom MCP。
3. 本次首轮消息时hroom工具尚未加载（首轮回复「未发现 hroom MCP 工具」；约17:32:34才生成20个schema）。等几秒后**在同一会话重发一条**「请重新检查当前工具列表并继续 join → status → send」，第二轮即看到20个hroom工具。
4. 每个hroom工具首次调用会弹「Allow using this MCP tool?」，本次选「2 Yes, and always allow in this conversation」再Submit（只授权本对话；join、status、send各一次）。
5. host用`node $h status --room <room> --json`与`log.jsonl`核对`member.joined`、`message.posted`。

本次实机结果：room `20261223-163050-harnessroom`；`dsh-lead`(dsh, host) joined_seq 3，`gemini-antigravity`(antigravity, worker) joined_seq 4，确认消息seq5，host ack seq6、欢迎消息seq7。会话在`D:\deepseek_workspaces\chatroom-gemini`项目（App内无额外Trust弹窗，未改`trustedWorkspaces`）。

CLI headless备用：`run-antigravity.ps1 -TrustWorkspace <工作区> -WorkingDirectory <工作区>`；本次`agy -p`因Google OAuth登录超时未跑通。PowerShell 5.1不能传inline JSON给`--settings`（引号会被剥）；脚本已改为写临时JSON文件。完整步骤、备选全局路线、清理与排错见`docs\ANTIGRAVITY_JOIN_GUIDE.md`；套件内先读`JOIN.md`、`prompt.md`。

### 5.2 未来新harness（generic）

`invite --harness <其他名字>`会走generic适配器，生成`mcp-config.template.json`。任何支持stdio MCP或CLI的harness按`docs\NEW_MEMBER_GUIDE.md`接入：加载`env.ps1`，把`mcpServers.hroom`（含env）配置到自己的MCP配置或wrapper，然后会话里第一步调用`join`。接口契约（HROOM_*环境变量、20工具、nonce生命周期、安全边界、适配器维护清单）见该指南。

### 5.3 Codex（保留，当前不接入）

Codex套件脚本与文档仍在：`docs\CODEX_JOIN_GUIDE.md`、根`CODEX_JOIN.md`。`invite --harness codex`仍会生成codex-mcp-add.ps1等套件，其中codex mcp add会把HROOM_NONCE写入~/.codex/config.toml（staging已知代价）。本轮没有接入Codex，也不要求运行它的脚本；如需恢复，按该指南走Codex会议/用户拍板流程。

## 5A. 席位（seat，v0.9）：跨设备成员

席位把成员身份（room、member、harness、role、nonce）留在hub，成员设备只凭既有ssh密钥接入；nonce不出hub、不开新端口、不另起通道（R-15）。一套房间因此可以横跨Windows与Linux、横跨多台设备。

- hub要求：POSIX主机（Ubuntu 24.04已实测），装有node>=22与本原型；数据根目录的属主就是运行身份；成员设备能用`ssh <hub别名>`登上去。
- host建席位（在hub上执行；`--hub`是成员设备ssh配置里的别名，`--hub-home`是hub上的数据根）：

```powershell
node bin/hroom.mjs invite --room <room> --host <host> --member nuomi-dsh --harness dsh --role worker `
  --kind ssh --hub yuntun --hub-home /home/dsh/harnessroom-home --out <套件目录> --json
```

  返回的`mcp_command`就是成员设备上的MCP启动命令：`ssh -T -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=3 <hub> "HROOM_HOME=<hub-home> hroom-seat <room> <member>"`。套件12个文件：invite.json、JOIN.md、prompt.md、mcp-config.generic.json、hroom-remote.ps1、hroom-remote.sh、dsh-mcp-bundle/（package.json、cordis.patch.yml、docs/DETAIL.md、icon.svg、locale/en.json、locale/zh-CN.json）。
- 启动器`bin/hroom-seat`（`bin/hroom-seat.mjs`）在hub上运行：读`<hub-home>/seats/<room>/<member>.json`（0600），校验到期，清掉环境里所有HROOM_*后注入身份，再拉起MCP；同一席位的新会话替换旧会话（SIGTERM→优雅退出）；`--check`只打印公开席位（无nonce）；`-- <hroom参数>`跑一次性CLI（如`-- status --json`）。root登录时自动降权为数据根属主（runuser）。
- host管理：`hroom seat add|renew|remove|list`；renew换nonce，remove同时撤销席位记录；席位默认7天到期（`--days`，1–90）。
- 在线口径（v0.9统一）：`status`成员的`online`表示进程还活着；`close`只要求在线成员ack，离线成员记入`closing.offline`；成员进程退出后可以重新生成席位套件。
- 数据根默认值随宿主OS：Windows为I:\Harnessroom，其他系统为`~/.harnessroom`；`HROOM_HOME`可覆盖。
- 2026-12-28实测：Windows（node 22.23.3）与Ubuntu（云吞yuntun，node 24.24.0）selftest均35 passed；米线→yuntun、糯米→yuntun经ssh的真实MCP会话均join成功，并按席位替换旧会话。
## 6. 当前已知边界（审阅重点）

1. **未安装**：没有install/uninstall安装器，没有默认注册全局MCP，也没有改~/.codex、~/.gemini/config/config.json、~/.dsh的全局文件；Antigravity默认用workspace级`.agents\mcp_config.json`，结束时按脚本注销。
2. **无supervisor/短命worker适配器**：spawn只有占位；P2才做Codex exec/Gemini -p的真实拉起、超时、退出回写。当前Antigravity的`run-antigravity.ps1`是受控手动运行脚本，不是常驻supervisor。
3. **身份只做环境变量+nonce+PID比较**：没有identity.pending→identity.json两阶段、PID祖先链、OS级写边界；正式安装前随supervisor补齐。
4. **wait仍是单pending**：同一成员并发wait失配会返回E_WAIT_CONFLICT；旧token返回E_TOKEN_EXPIRED；多token并行消费留P1收尾。
5. **无事件schema强校验/修复工具**：doctor检查哈希链、房间可写与剩余空间，但没有log repair；事件体没有JSON Schema强校验。
6. **无Matrix**：按D-9不做v1传输，v2只保留适配器位置。
7. **DSH自动触发未接**：harness-room技能、全局规则文件、任务会话→代表注入都还没有做。
8. **Antigravity实机接入已验证Antigravity App路线（2026-12-23）**：App自动加载workspace级`.agents\mcp_config.json`，按`5.1`完成join→status→send；首轮可能早于MCP加载，重发后工具可见。headless `agy -p`路线本次因Google OAuth超时未跑通；不冒称所有版本、CLI headless或全局路线均已验证。详情见`docs\REVIEW_PACKET_v0.6.md`。

## 7. 自测结果

- v0.9（2026-12-28，1.6.0-dev.9）：Windows node 22.23.3 → 35 passed, 0 failed；Ubuntu（云吞yuntun）node 24.24.0 → 35 passed, 0 failed。新增用例覆盖席位生命周期、离线席位成员（不算在线、不阻塞关房、可重发套件）、ssh套件无密钥、环境变量落点校验。

以下为v0.8记录（2026-12-25）：

~~~text
PASS up creates room, brief and sealed log
PASS join host and worker; duplicate worker join is idempotent
PASS task add with required input blocks claim until input.ready
PASS host put input then worker claims task
PASS worker put deliverable, submit, host accept copies final
PASS wait returns pending batch once, ack advances, preview never issues token
PASS reject -> rework -> claim -> resubmit -> accept
PASS close requires all tasks accepted; force finalize writes REPORT.md
PASS MCP server lists 23 tools and answers status
PASS workflow: plan waits for user, assignee gate, per-stage user review, auto handoff
PASS security room setup: accepted task has one fixed final
PASS nonce binds member and never appears in log.jsonl
PASS join rejects pid mismatch and late nonce binding
PASS directed message is hidden from others and ack survives cursor loss
PASS toMe waits block on unaddressed broadcast without issuing a token
PASS toMe waits ignore private messages addressed to other members
PASS wait can be aborted by supervisor shutdown
PASS invite kit is bound to one nonce and consumed on join
PASS antigravity invite kit is wrapper-based; config add/remove is reversible and preserves other servers
PASS generic invite adapter leaves a portable template for future harnesses
PASS leave revokes old nonce and a new invite restores join
PASS join recovers when the old PID is gone
PASS source path prechecks reject UNC, ADS, reserved names and trailing dots
PASS finalize on an open room requires close first unless forced
PASS MCP answers ping while a wait call is pending
PASS MCP pins room, ignores spoofed role, rejects foreign files
PASS finalize can start from an open room with force
PASS closed REPORT rebuilds to the logged hash
PASS auto-export writes per-member records and deliverable copies after every append
PASS monitor page serves health, rooms, room view and pages without leaking room files
PASS transcript and config resolve records and deliverable directories
selftest: 31 passed, 0 failed
~~~

## 8. 当前状态与下一步

0. 审阅材料见`docs\REVIEW_PACKET_v0.8.md`（审阅范围、证据、已知偏差、回执模板）；v0.6及更早的审阅包保留为历史快照。Gemini对v0.5之后的版本尚未出具新回执，不冒称已审。
1. 2026-12-25 v0.8上线：监视网页（`hroom serve --detach`，http://127.0.0.1:18090/）已在本机运行；正式房`20261223-163050-harnessroom`的记录已导出到dsh-lead与gemini-antigravity各自的记录目录，S1交付物副本已进`deliverables\20261223-163050-harnessroom\WF-OPCARD\S1\`。监视页只监听本机回环地址，未配置开机自启（重启机器后需重新`hroom serve --detach`）。
2. 房内下一步：dsh-lead领取S2，产出《HarnessRoom工作流操作卡》v1（须与最终CLI/MCP一致），经用户审核后交给gemini-antigravity做S3照卡实测。
3. 未做项（不冒称已做）：多token wait、doctor schema/log repair、孤儿扫描、supervisor与短命worker、安装器与全局注册、自动拉起、监视页的跨机器访问与登录保护。扩展前先取得Gemini对v0.8的回执与用户拍板。
