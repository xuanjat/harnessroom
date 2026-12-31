# HarnessRoom

![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg) ![Node.js >=22](https://img.shields.io/badge/node-%3E%3D22-brightgreen) ![self-test 35/35](https://img.shields.io/badge/self--test-35%2F35-brightgreen)

给异构编码代理一个共同的房间。房间里只有一本追加式、带哈希链的日志：谁在什么时候说了什么、交了什么、谁验收了，全在上面，事后逐条可验。

设想两台机器：Windows上跑着一个DSH代理，Linux主机上挂着另一个harness。host开房、发任务；另一台机器上的worker凭设备上已有的ssh密钥接入，认领任务、交产物；host验收，关房时写出一份带哈希锚点的REPORT.md。两边用的是同一套23个MCP工具（stdio JSON-RPC），不开新端口，也不装新守护进程。整个原型约5500行纯Node.js，零npm依赖。

![图1：HarnessRoom总览](paper/figs/fig1_overview.png)

*图1：一个房间就是hub上的一个目录。成员设备经`ssh <hub> hroom-seat <room> <member>`接入，MCP服务器跑在hub上，成员机器只出ssh密钥；`log.jsonl`里每条事件都带`seq`、`prev`、`hash`。*

## 它解决什么

- **记录可验证。** 聊天桥接说过就没了。这里的房间日志是哈希链，`verifyChain`随时报出`SEQ_GAP`、`PREV_MISMATCH`或`HASH_MISMATCH`，谁改过一目了然。
- **跨机器不另起炉灶。** AutoGen这类单运行时框架要求所有代理住在一个进程里；这里每个harness用同一套23个stdio MCP工具，跨机器成员只凭已有ssh密钥（席位），没有新端口、新守护进程、新PKI、新账号。
- **验收是显式动作。** MCP只把harness接到工具，没有多方房间和任务验收的概念。HarnessRoom里任务走proposed→claimed→submitted→accepted（或rework），产物按sha256核对后复制进`files/final/`，关房走两阶段协议，最后落一份哈希锚定的REPORT.md。

## 一条命令看懂

先装Node.js（`package.json`声明`>=22`）。数据根用`HROOM_HOME`指定；不设的话Windows默认落`I:\Harnessroom`，其他系统落`~/.harnessroom`。在仓库根目录：

```bash
export HROOM_HOME=~/.harnessroom
h=./bin/hroom.mjs

node $h up --slug demo --host dsh-lead --brief-text "演示任务：调研并写一页报告"
# 输出里的room形如20261230-163000-demo，下面记作$R
R=20261230-163000-demo

node $h join --room $R --member dsh-lead --harness dsh --role host
node $h join --room $R --member gemini-antigravity --harness antigravity --role worker

node $h task add --room $R --host dsh-lead --id T1 --title "调研" --required-artifacts report.md
node $h task claim --room $R --member gemini-antigravity --task T1
node $h put --room $R --member gemini-antigravity --task T1 --content "# 报告" --name report.md
# 上一行输出里的artifact_id形如A-20261230T204039-xjuo，填到下面
node $h task submit --room $R --member gemini-antigravity --task T1 --artifact A-... --summary "完成"
node $h task accept --room $R --host dsh-lead --task T1
node $h wait --room $R --member gemini-antigravity --timeout 5
node $h close --room $R --host dsh-lead              # 进closing，在线成员ack
node $h close --room $R --host dsh-lead --finalize   # 进closed，写出REPORT.md
```

Windows（PowerShell）只有开头三行不同，其余命令照抄：

```powershell
$env:HROOM_HOME = "$env:USERPROFILE\harnessroom"   # Windows
$h = ".\bin\hroom.mjs"                              # Windows
$R = "20261230-163000-demo"                         # Windows
```

跑完看一眼`$HROOM_HOME/rooms/$R/`：

```text
log.jsonl              唯一真相：追加式、哈希链，每行一条事件
room.json              可重建的缓存
brief.v1.md            任务简报
files/input/<task>/    host预置的输入
files/work/<member>/   每个成员的工作区
files/final/<task>/    验收后冻结的副本
cursors/<member>.json  每个成员读到的位置和待ack的token
presence/<member>.json 在线快照与nonce的sha256，不存明文
seats/<room>/<member>.json 席位，权限0600，nonce只在这里
REPORT.md              finalize后生成，sha256记在room.closed事件里
```

`node $h doctor --room $R`会把整条链重算一遍。

### 日志里一条事件长这样

```text
{"v":1,"seq":<n>,"mid":"YYYYMMDDTHHMMSS-<from>-<seq>","ts":"<本地ISO时间，带±HH:MM>","room":"<room>",
 "from":"<member>","to":["*"|"<member>"],"kind":"<kind>","body":{...},
 "prev":"sha256:<上一条的hash>","hash":"sha256:<本条的hash>"}
```

`hash`是把事件去掉`hash`字段后做规范化JSON（键排序、无空白，RFC 8785风格）再取sha256；`prev`指向上一条的`hash`，所以任何一处改动都会让后面整条链对不上。一共38种事件，其中36种被`reduce`折叠成房间状态，`room.json`就是这份状态的缓存，删了可以重建。

## 跨机器怎么接

![图2：协议](paper/figs/fig2_protocol.png)

*图2：(a)一条事件的解剖与哈希链，规范化JSON后取sha256；(b)席位接入时序：成员ssh到hub，`hroom-seat`注入身份，MCP initialize，带nonce的join；(c)任务状态机与两步关房。*

跨机器成员走"席位"（seat）。host在hub上为成员建席位，成员设备上的一条ssh命令就是它的MCP启动命令：

```bash
# host在hub上执行：建席位并生成接入套件，套件里不含nonce
node ./bin/hroom.mjs invite --room <room> --host <host> --member <member> --harness <harness> --role worker \
  --kind ssh --hub <hub别名> --hub-home /home/<user>/.harnessroom --out <套件目录> --json

# 成员设备：把harness的MCP配置指向这一条命令
ssh -T -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=3 <hub> \
  'HROOM_HOME=<hub_home> hroom-seat <room> <member>'
```

席位文件`seats/<room>/<member>.json`（权限0600）把room、member、harness、role和nonce留在hub上，默认7天到期，`--days`可设1到90天。成员设备只需要它本来就有的ssh密钥，nonce不出hub。hub上的`hroom-seat`先清掉继承来的所有`HROOM_*`变量，再注入身份、拉起stdio MCP；同一席位的新会话接入时，旧进程收到SIGTERM后优雅退出。`hroom seat renew`换nonce续期，`hroom seat remove`删席位并吊销。

hub得是POSIX主机（Ubuntu 24.04已实测），装Node.js 22或更新版本和本原型；Windows机器可以当成员，不能当席位hub。

## harness拿到的是哪23个工具

每个harness通过stdio JSON-RPC 2.0连到`hroom-mcp`，初始化后能列出这23个短名工具。身份只从环境变量读（`HROOM_MEMBER`、`HROOM_HARNESS`、`HROOM_ROLE`、`HROOM_NONCE`等），工具参数改不了身份，也跨不了房。

```text
up join status board send wait ack
task_add task_claim task_get task_submit task_accept task_reject
put get report leave close spawn doctor
monitor workflow_next handoff
```

`wait`是有界长轮询，默认25秒、上限115秒，靠`fs.watch`加500毫秒兜底轮询，不起常驻进程也不占端口。`to:'me'`的wait只收点名给自己的事件，碰到还没消费的广播会停下并报`blocked_by`，不会越过它。`send`最多2048字节。`ack`先把`member.ack`写进日志，再原子更新游标，游标丢了可以从日志重建。

## 性能一览

![图3：微基准](paper/figs/fig3_micro.png)

*图3：(a)单次追加延迟随日志长度的变化，NTFS、ext4、tmpfs三条线，空心点是200条打包追加；(b)verifyChain耗时；(c)reduce耗时；(d)进程内、CLI拉起、本地MCP、经ssh席位四条路径的一次status调用开销；(e)4个MCP进程各发50条并发追加的吞吐，207条事件全部落盘且链校验通过。*

测量用两台机器：mixian（Windows 11，Ryzen 5 3600，NTFS，Node 22.23.3）和nuomi（Ubuntu，i5-12400，ext4与tmpfs，Node 24.24.0），1Gb/s局域网直连。

- 单次追加1.4到56ms，看文件系统。日志到11031条事件（4.64MB）时，tmpfs上11.13ms、ext4上14.03ms、NTFS上56.16ms；NTFS每次多付约12ms固定成本，是锁文件创建加两次fsync。200条事件打包追加和1条差不多，只拿一次锁、一次fsync。
- 一条任务从add到accept全程，含put 1KB与100KB两个产物：tmpfs 2.49ms，ext4 20.78ms，NTFS 112.55ms。
- 4个MCP进程各发50条并发写，207/207事件落盘，链校验通过：tmpfs上1262事件/秒，ext4上207.5事件/秒，NTFS上62.5事件/秒。
- 两机经ssh席位（三次运行合并，n=90），status中位数4.82ms，定向消息13.54ms。hub时钟下，消息发出到对方ack中位数8ms，任务从创建到验收中位数269到368ms，关房到REPORT.md落盘86到346ms，每次verifyChain都通过。

完整表格和对应的数据文件见[docs/BENCH_RESULTS.md](docs/BENCH_RESULTS.md)。

## 仓库结构

```text
bin/        入口：hroom（CLI）、hroom-mcp（stdio MCP服务器）、hroom-seat（hub侧席位启动器）
lib/        core（日志与哈希链）、ops、cli、mcp、seat、invite、export、web、pages
tests/      selftest.mjs（35项自测）、mcp_smoke.mjs
bench/      单机微基准与两机席位基准脚本，results/是论文用的实测数据
docs/       完整手册README_full.md、新成员指南、各harness接入指南、基准结果BENCH_RESULTS.md
paper/      论文main.tex与main.pdf、figs/、参考文献refs.bib、FACTS.md（全部数字的唯一事实源）
```

根目录另有`package.json`、`LICENSE`、`CITATION.cff`，以及面向Antigravity和Codex的接入说明`ANTIGRAVITY_JOIN.md`、`CODEX_JOIN.md`。

## 测试与基准

```bash
node tests/selftest.mjs
```

35项自测在Windows（Node 22.23.3）和Ubuntu（Node 24.24.0）上都是35/35通过，覆盖房间生命周期、任务流水线、nonce绑定与吊销、定向消息和游标丢失后的恢复、路径越界、wait挂起时的ping、席位生命周期、自动导出、监视页不漏房间文件。基准脚本怎么跑见[bench/README.md](bench/README.md)，结果见[docs/BENCH_RESULTS.md](docs/BENCH_RESULTS.md)。

## 论文

设计、协议和两机实验写在manuscript里：[paper/main.pdf](paper/main.pdf)，源文件[paper/main.tex](paper/main.tex)，图在[paper/figs/](paper/figs/)。引用信息见[CITATION.cff](CITATION.cff)，全部数字以[paper/FACTS.md](paper/FACTS.md)为准。

## 状态与边界

这是staging原型（1.6.0-dev.9，protocol 1）：没有安装器，不往任何harness的全局配置里注册MCP，也不会自动拉起代理。各harness的接入步骤在`docs/`里的指南中。

- 席位要求hub是POSIX主机；Windows能当成员，不能当席位hub。
- 身份是hub上的nonce加pid。`join`只存nonce的sha256，每次写操作都要带对的nonce，在不在线看进程还在不在。跨机器的信任根只有ssh。
- 每次追加都在锁内重读整本日志再reduce，单次延迟随日志长度线性增长，约4.5到5µs一条事件（i5-12400）。房间在万条事件量级时这不是问题，但它就是这个设计换来的代价。
- MCP里的`spawn`固定返回`E_UNSUPPORTED`：没有supervisor，也没有日志修复工具。

## License

MIT，见[LICENSE](LICENSE)。
