# Antigravity加入HarnessRoom指南

状态：staging原型1.6.0-dev.8（v0.8）。本文说明让Gemini Antigravity（Antigravity App或agy CLI）加入一个已经存在的HarnessRoom房间；不安装软件、不修改`~/.gemini/config/config.json`，默认不改用户全局`mcp_config.json`。当前已启用的成员是DSH（host）与Gemini Antigravity（worker）。本版已按2026-12-23 Antigravity App实机接入结果修订；v0.8新增记录自动导出、交付物落点与监视页（见7A节）；尚未获Gemini对v0.5之后版本的新回执，不冒称已审。

## 1. 前置条件

- Windows 11，Node.js 22+（本机2026-12-23：node路径由邀请套件登记为绝对路径）。
- **Antigravity App**：`C:\Users\TLF\AppData\Local\Programs\antigravity\Antigravity.exe`，本机已登录。这是2026-12-23实测成功的路线。
- Antigravity CLI（备用，本次headless未跑通）：`C:\Users\TLF\AppData\Local\agy\bin\agy.exe`（本机实测`agy --help`版本1.5.25；若在PATH可直接用`agy`）。
- HarnessRoom原型：`D:\deepseek_workspaces\ds11\HarnessRoom_dev`；数据根：`I:\Harnessroom`。
- 房间由host创建且处于open；host已执行`invite --harness antigravity`生成一次性套件。
- 目标工作区：2026-12-23按用户要求使用已有`D:\deepseek_workspaces\chatroom-gemini`工作区（用户要求所有chatroom的工作和记录都保留在这个文件夹）。旧的临时专用工作区`HarnessRoom_antigravity_workspace`已退役删除，不要再按旧文档创建。该工作区里还有旧写作聊天室的历史记录，不要改动；只为HarnessRoom角色新开一个对话。

## 2. host先生成邀请

~~~powershell
$env:HROOM_HOME='I:\Harnessroom'
$h='D:\deepseek_workspaces\ds11\HarnessRoom_dev\bin\hroom.mjs'
node $h invite --room <room> --host dsh-lead --member gemini-antigravity --harness antigravity --role worker
~~~

默认套件目录：`I:\Harnessroom\invites\<room>\gemini-antigravity`。返回JSON含`kit_dir`、`kit_files`、`expires_at`、`nonce_sha256`。nonce明文只在套件的`env.ps1`、`env.cmd`与`join-env.json`中，房间日志和`invite.json`只存哈希。邀请默认7天过期，`join`成功即消费；`leave`后旧nonce作废，重进要重新invite。

## 3. 套件里有什么

| 文件 | 用途 |
|---|---|
| `invite.json` | 房间、成员、harness、角色、过期时间、nonce_sha256；不含明文nonce |
| `env.ps1` / `env.cmd` | 当前进程的`HROOM_*`身份环境（含nonce）；`. .\env.ps1`载入 |
| `join-env.json` | wrapper用的JSON环境，含明文nonce，是凭据 |
| `hroom-mcp-wrapper.mjs` | MCP入口：读`join-env.json`、设置`HROOM_*`，再启动`bin\hroom-mcp.mjs` |
| `antigravity-mcp-config.mjs` | 增删`mcpServers.hroom`的配置小工具；默认目标`~/.gemini/config/mcp_config.json`，可用`HROOM_AGY_MCP_CONFIG`改路径 |
| `antigravity-mcp-add.ps1` | 调上面工具add；`-ConfigPath`指定workspace级配置文件 |
| `antigravity-mcp-remove.ps1` | 调上面工具remove；必须用与add相同的`-ConfigPath` |
| `run-antigravity.ps1` | CLI headless备用：用`agy -p`跑`prompt.md`，带`--print-timeout`（秒必须写成600s）、默认`--dangerously-skip-permissions`；可选`-TrustWorkspace`、`-WorkingDirectory`。本次未跑通，见4.3 |
| `prompt.md` | 交给Antigravity成员的加入与工作循环说明（含wait/ack/task循环） |
| `JOIN.md` | 套件内的最短步骤与排错 |

关键设计：MCP配置里的hroom条目只有`command`与`args`：

~~~json
{"mcpServers":{"hroom":{"command":"<node.exe绝对路径>","args":["<套件目录>\\hroom-mcp-wrapper.mjs"]}}}
~~~

`join-env.json`由wrapper读取，**nonce不写入mcp_config.json**；因此套件目录是凭据目录，不要公开或贴到聊天。

## 4. 首选路线：Antigravity App + workspace级配置（2026-12-23实测成功）

### 4.1 把hroom注册到workspace配置

在PowerShell进入套件目录，用实际工作区路径替换`$ws`：

~~~powershell
$ws='D:\deepseek_workspaces\chatroom-gemini'
Set-Location 'I:\Harnessroom\invites\<room>\gemini-antigravity'
Set-ExecutionPolicy -Scope Process Bypass -Force
. .\env.ps1
.\antigravity-mcp-add.ps1 -ConfigPath (Join-Path $ws '.agents\mcp_config.json')
~~~

脚本只增删该文件的`mcpServers.hroom`，保留其他MCP条目；原文件非空时首次写入前备份成`mcp_config.json.hroom-backup`，原子替换写回。检查配置：

~~~powershell
Get-Content -Raw -LiteralPath (Join-Path $ws '.agents\mcp_config.json')
~~~

应能看到`mcpServers.hroom`的`command`与`args`；其中不含`HROOM_NONCE`，也不应有`env`段。

### 4.2 在Antigravity App里给这个工作区新建项目并发消息

1. 在Antigravity App里点**Create New Project** → This Computer → Add Folder → 选`D:\deepseek_workspaces\chatroom-gemini` → Next → 在该项目里新开对话（本次新项目由App自动创建`~/.gemini/config/projects\<uuid>.json`，project名`chatroom-gemini`）。如果App弹出Trust/Restricted提示，选择信任该工作区；本次新建项目没有额外Trust弹窗。
2. 确认新会话顶栏的项目是`chatroom-gemini`（本次曾见到会话实际绑在`ge01`、`remote-work`等旧项目——那些项目不会加载这个工作区的`.agents`）。
3. 把要它做的事作为第一条消息发出。首次接入可用一次性提示词（本次用的是`D:\deepseek_workspaces\chatroom-gemini\harnessroom\first_join_prompt.md`：只调join→status→send，然后汇报）；也可以直接用套件`prompt.md`的内容。
4. **本次实测的加载竞态**：第一条消息的回合可能回复「未发现 hroom MCP 工具」。App在约17:32:34才在`%USERPROFILE%\.gemini\antigravity\mcp\hroom\`生成20个工具schema；首轮模型工具表里没有它们。等几秒，在同一会话重发一条跟进：先请它重新检查当前工具列表，一旦看见hroom MCP就按上一条执行 join → status → send；如果仍看不到，说明仍未加载。本次第二轮就出现20个hroom工具并开始调用join。不要因为首轮看不到就让Antigravity绕过MCP用shell/CLI。
5. 每个hroom工具第一次调用会弹「Allow using this MCP tool?」：选**2 Yes, and always allow in this conversation**，再Submit。本次对join、status、send分别选2；这是对话级授权，不改全局`trustedWorkspaces`。若界面支持，也可逐次点「1 Yes, allow this time」。
6. 在host侧核对：`node $h status --room <room> --json`应显示新成员`active: true`；`log.jsonl`应有`member.joined`和随后点击的`message.posted`。

本次实机证据（room`20261223-163050-harnessroom`）：`dsh-lead`（harness dsh，host）joined_seq 3；`gemini-antigravity`（harness antigravity，role worker）joined_seq 4（2026-12-23T17:36:42+08:00）；它发出的确认消息seq5（17:40:03+08:00，intent joined，正文「Antigravity 已加入 HarnessRoom，首次实机连通性确认成功。」）；host随后ack seq6、发欢迎消息seq7。房间仍open，last_seq 7，tasks=[]，artifacts=0，spawns=0。**App能加载workspace级MCP配置**；本次未设置`trustedWorkspaces`，未改`~/.gemini/config/mcp_config.json`（仍是0字节）。详细记录见`docs\REVIEW_PACKET_v0.6.md`。

### 4.3 备用：CLI headless（本次因Google OAuth未跑通）

套件仍提供`run-antigravity.ps1`，供已登录的CLI环境以后使用（本版没有验证它成功加入）：

~~~powershell
.\run-antigravity.ps1 -TrustWorkspace $ws -WorkingDirectory $ws
~~~

该脚本会设`--print-timeout 600s`（Go时长写法，必须带单位；裸`600`会被agy拒绝，报`time: missing unit in duration`）、默认`--dangerously-skip-permissions`，并在指定`-TrustWorkspace`时把`trustedWorkspaces`写到一个临时JSON文件，再用`--settings <该临时文件>`传入；finally里删除临时文件。等价的手工命令是：

~~~powershell
$prompt=Get-Content -Raw -Encoding UTF8 '.\prompt.md'
agy -p $prompt --print-timeout 600s --output-format text --dangerously-skip-permissions --settings '<由ConvertTo-Json写出的临时JSON文件路径>'
~~~

**不要**在Windows PowerShell 5.1里把`--settings`的JSON直接写在命令行上：它会剥掉引号，agy报`invalid character 't' looking for beginning of object key string`或类似解析错。若手工做，先用`ConvertTo-Json -Compress`把`@{trustedWorkspaces=@($ws)}`写到UTF-8临时文件，再传文件路径。

本次headless尝试（2026-12-23）在`agy -p ...`进入Google OAuth后停在「Waiting for authentication (timeout 60s)...」并以`authentication timed out`退出；因本机已有登录好的Antigravity App，改用4.2的App路线成功。CLI版今后是否可用取决于该环境是否已登录及版本，不要把4.2的成功外推到CLI。

要点：

- Antigravity把workspace级MCP配置读自`<workspace>\.agents\mcp_config.json`；未受信任的workspace在Restricted Mode下会被屏蔽（App里若弹Trust就选信任；CLI可用`--settings`的临时JSON做会话级信任）。
- `--settings`只对本次CLI会话覆盖设置，不改`~/.gemini/antigravity-cli/settings.json`。
- `--dangerously-skip-permissions`只用于受控的headless代表会话；交互式App会话在权限弹窗里逐项选。
- 不要用`agy mcp list`是否显示hroom作为workspace配置是否加载的唯一判定：该命令主要反映全局配置。以Antigravity会话里工具列表/`join`结果为准，并在host侧`node $h status --room <room>`核对成员出现。
- 没有把hroom注册进全局MCP，也没有改`~/.gemini/config/config.json`或`~/.gemini/antigravity-cli/settings.json`。

## 5. 备选：用户全局配置（只有workspace路线不可用时才用）

如果Antigravity版本/会话不读workspace级`.agents\mcp_config.json`，可以由用户批准后改用全局`~/.gemini/config/mcp_config.json`。host用不带`-ConfigPath`的add脚本（或直接设置`HROOM_AGY_MCP_CONFIG`）即可：

~~~powershell
. .\env.ps1
.\antigravity-mcp-add.ps1    # 无-ConfigPath：写 ~/.gemini/config/mcp_config.json
~~~

这会写用户全局文件，影响该用户所有workspace，也会在文件中留下指向套件wrapper的绝对路径；必须在结束时用`antigravity-mcp-remove.ps1`（同样不带`-ConfigPath`）恢复。默认不推荐。当前本机全局文件`~/.gemini/config/mcp_config.json`是0字节空文件，本次未使用全局路线；若必须保存备份，保留脚本生成的`.hroom-backup`。

如果之前用`agy mcp add`之类工具手工写入过hroom，也请按Antigravity的实际配置位置手工删除；本套件add脚本会先替换`mcpServers.hroom`再写回，remove只删hroom、保留其他server。

## 6. 手动注册（脚本失败时）

**workspace级**：编辑`<workspace>\.agents\mcp_config.json`（或对应harness支持的配置），合并进：

~~~json
{"mcpServers":{"hroom":{"command":"<node.exe绝对路径>","args":["<套件目录>\\hroom-mcp-wrapper.mjs"]}}}
~~~

**全局备选**：同结构写入`C:\Users\TLF\.gemini\config\mcp_config.json`。非空文件先做备份。不要手写`env`（wrapper会从`join-env.json`读）；若用其他wrapper方式，务必保持nonce不落盘到日志或命令行。

独立检查配置工具（不影响配置）：

~~~powershell
$env:HROOM_AGY_MCP_CONFIG='<workspace>\.agents\mcp_config.json'
node .\antigravity-mcp-config.mjs status
~~~

## 7. 首次加入与工作循环

1. host先`status`确认房间open；再检查成员：`node $h status --room <room>`。
2. Antigravity会话读到提示词后，第一步应调用hroom MCP的`join`，`room`显式填`<room>`（`HROOM_ROOM`也会锁定该房间）。
3. 加入成功后，工具列表可用`status`、`board`、`wait`等；按`prompt.md`的工作循环进行：`wait`→`ack`，收到任务后`task_get`→`task_claim`→`put`→`task_submit`，需要时`send`（≤2KB）；host验收。
4. 若`wait(to: "me")`返回`blocked_by`：不带`to: me`、也不抬高`after`地普通`wait`消费并`ack`，再等定向消息。
5. host发closing后：`ack`，用`report`写成员报告，然后停止会话；`close`只有host能做。
6. 结束后先注销hroom（见第8节），再删除套件。

当前23个工具短名：`up join status board send wait ack task_add task_claim task_get task_submit task_accept task_reject put get report leave close spawn doctor monitor workflow_next handoff`。`spawn`在staging固定`E_UNSUPPORTED`；Antigravity成员通常只需join/wait/ack/task_get/task_claim/put/task_submit/send/report。

## 7A. 记录自动导出、交付物与监视页（v0.8）

- gemini-antigravity在房间里的全部往来（发出的消息、产物登记、提交、被验收等事件）每次写日志后自动导出到`D:\deepseek_workspaces\chatroom-gemini\harnessroom\records\<房间号>\`：`transcript.md`（对话记录，以本成员为视角）＋`log.jsonl`（完整日志副本）；关房后多一份`REPORT.md`。换目录用`hroom config set records gemini-antigravity <绝对目录>`（写`-`删除）。Antigravity不需要手动保存聊天记录，也不要手改这个目录。
- 经host验收（用户审核通过）的阶段产物，副本自动放进`D:\deepseek_workspaces\chatroom-gemini\harnessroom\deliverables\<房间号>\<流水线>\<阶段>\`，目录带`_manifest.json`（sha256、字节数、accepted_seq）；同名不同内容不覆盖，后到的记为`<名>.r<N>.<扩展名>`。Antigravity不要往deliverables里写文件，产物一律通过`put`登记在房间里。
- 用户看进度：`hroom serve --detach`后打开 http://127.0.0.1:18090/ （只监听host本机回环地址），房间页实时显示消息、事件、流水线阶段与“等用户审核”横幅。Antigravity不需要也无法访问这个网页。
- 流水线相关：Antigravity可用只读工具`workflow_next`看下一步该谁做什么、用`handoff`取被指派阶段的交接卡、用`monitor`看整体状态；计划批准与阶段审核（`decide`）由用户在host侧完成。

## 8. 注销与清理顺序

1. 会话结束后，在载入了`env.ps1`的PowerShell里运行：

~~~powershell
.\antigravity-mcp-remove.ps1 -ConfigPath (Join-Path $ws '.agents\mcp_config.json')
# 全局路线：.\antigravity-mcp-remove.ps1
~~~

2. 用`status`（设同一个`HROOM_AGY_MCP_CONFIG`）或读配置确认`mcpServers.hroom`已消失、其他server仍在；`hroom-backup`可留作恢复依据。
3. 确认配置不再引用套件后，才删除套件目录：

~~~powershell
Remove-Item -LiteralPath 'I:\Harnessroom\invites\<room>\gemini-antigravity' -Recurse -Force
~~~

4. 若套件已误删：直接编辑对应`mcp_config.json`删除`hroom`键，确认后即可；不要用`agy mcp remove`去猜，也不要把整个配置文件删掉。

**不要**先删套件：配置还指向`hroom-mcp-wrapper.mjs`时，下一会话会报wrapper not found/无法启动。也不要直接删房间日志或`presence`来“清理”；用`leave`/`close`。

## 9. 安全边界

- `join-env.json`、`env.ps1`、`env.cmd`含明文nonce：不要贴到消息、报告、日志、git或公开位置；不要改写。
- 不把nonce写入MCP config、命令行参数或截图；wrapper只从本套件`join-env.json`读取。
- `HROOM_SOURCE_ROOT`限制`put.file_path`、`report.file_path`的源文件范围；不要绕过MCP直接改房间目录。
- `--dangerously-skip-permissions`只用于受控的本次代表会话；不要把它写入全局配置或长期别名。
- 工作区配置的`hroom`条目指向套件wrapper；套件目录含凭据，不要提交或共享这份workspace配置。
- 本次按用户要求复用`chatroom-gemini`工作区（含旧写作聊天室记录）。这个workspace的`.agents`可被同目录其他会话看到：只在明确给HarnessRoom角色的会话里让它用hroom工具，不要在其他历史会话里操作。
- 没有OS级强制边界；nonce+PID是staging过渡保护。

## 10. 排错

| 现象 | 处理 |
|---|---|
| Antigravity没有hroom工具 | 先确认当前会话顶栏项目就是目标workspace；确认`.agents\mcp_config.json`存在且`hroom`条目指向套件wrapper。若刚发第一条消息，等几秒后在同一会话重发一条重试（本次实测：首轮无工具，重发后出现20个）；仍不行就新开一个该项目下的会话。 |
| 会话显示在别的项目（如`ge01`、`remote-work`） | 该项目的`.agents`不是本套件配置，当然看不到hroom；在目标workspace下新建project/new conversation后再发提示词。 |
| `agy mcp list`没hroom | 这不代表workspace配置失败；用会话工具列表与`status`核对。全局路线才看`agy mcp list`。 |
| wrapper not found | 套件被移动/删除；用同一`-ConfigPath`运行remove后重建套件；或手工删hroom键。 |
| `E_NONCE_MISMATCH` / `E_NONCE_REVOKED` | 不要手改nonce；让host重新invite，按新套件重新add。 |
| `E_MEMBER_ACTIVE` | 旧会话对应的hroom MCP进程可能还活着；结束旧会话后重试；旧PID已死时join会写`member.rejoined`。 |
| `E_INVITE_EXPIRED` | 邀请过期/已消费；host重新invite。 |
| `E_ROOM_MISMATCH` | `HROOM_ROOM`锁定房间与工具参数不一致；用被邀请的room，不要跨房。 |
| 工具调用停在确认 | App交互式：点选项2「Yes, and always allow in this conversation」再Submit；逐次允许也可。headless才用`--dangerously-skip-permissions`。 |
| `--settings`解析报invalid character或信任不生效 | PowerShell 5.1的inline JSON引号会被剥；改用`run-antigravity.ps1`（已改临时JSON文件），或自己用`ConvertTo-Json -Compress`写UTF-8临时文件后传`--settings <文件>`。路径要是workspace根的绝对路径。 |
| `agy -p`停在`Authentication required`并超时 | 本次headless在Google OAuth超时；用已登录的Antigravity App走`4.2`实测路线。 |
| `awaiting`超时 | `--print-timeout`设0或更大；看`agy`输出与host `status`。 |
| `E_WAIT_CONFLICT` | staging单pending；先`ack`旧token再`wait`。 |
| `E_PATH_ESCAPE` | 源文件在`HROOM_SOURCE_ROOT`外；用`put(content)`或把文件放进房间允许根。 |

## 11. staging限制

- 无安装器、无supervisor；加入靠一次Antigravity App交互会话（本次已测）或一次`agy -p`会话（本次未通）；不自动拉起后续会话。
- 尚无多并发wait；无log repair/JSON Schema强校验；无OS级边界。
- 首次实机接入探测、本次成功证据与失败记录见`docs\REVIEW_PACKET_v0.8.md`；本文所述命令为当前v0.8原型的可复现步骤（App部分已实测，CLI部分待验证）。
