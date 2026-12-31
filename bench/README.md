# bench/：HarnessRoom基准脚本

全部脚本只依赖Node.js标准库，不需要`npm install`。两机实验里hub是POSIX主机（装Node.js 22或更新版本和本仓库），成员可以是Windows。所有数字的出处见[paper/FACTS.md](../paper/FACTS.md)，整理后的表格见[docs/BENCH_RESULTS.md](../docs/BENCH_RESULTS.md)。

## 单机微基准：`local.mjs`

在一台机器上跑完E1到E6（链长度扩展、消息、任务流水线、传输开销、并发追加、关房），全部针对一次性的HROOM_HOME，不碰正式数据。用法取自脚本头部：

```bash
node bench/local.mjs --label mixian [--out bench/results/mixian.json] [--quick] [--tmp <parent-dir>]
```

`--label`是结果文件里的机器标签，默认主机名小写。`--out`指定结果JSON。`--quick`缩小规模。`--tmp`选一次性数据根的父目录，默认`os.tmpdir()`，这样同一台机器可以在不同文件系统上各测一遍。论文里的三次运行对应：

```bash
# Windows 11，NTFS系统盘
node bench/local.mjs --label mixian --out bench/results/mixian.json
# Ubuntu，tmpfs（/tmp就是tmpfs，也是脚本的默认目录）
node bench/local.mjs --label nuomi --out bench/results/nuomi-tmpfs.json
# Ubuntu，ext4（把一次性数据根放到家目录所在的文件系统上）
node bench/local.mjs --label nuomi-ext4 --tmp ~/hroom-bench-tmp --out bench/results/nuomi-ext4.json
```

跑完用`summarize.mjs`打印中位数/p95摘要：

```bash
node bench/summarize.mjs bench/results/mixian.json bench/results/nuomi-tmpfs.json bench/results/nuomi-ext4.json
```

## 两机席位基准

流程是：成员机上的一条命令经ssh在hub上建房、建席位、拉起hub本地的responder，然后本机以host身份经ssh席位跑完整个任务流水线，最后把responder结果、房间日志和REPORT.md取回来做hub时钟分析。

### 1. hub上安装：`remote_install.sh`

以数据根属主身份在hub上运行（用到`python3`），命令取自脚本头部：

```bash
bash remote_install.sh <tarball>      # 解到~/harnessroom，链接进~/bin，修PATH
```

`<tarball>`默认`$HOME/harnessroom_deploy.tgz`，打包时保留单一顶层目录（脚本用`--strip-components=1`解包），例如在仓库上一级目录执行`tar -czf harnessroom_deploy.tgz <仓库目录名>`。脚本会把`hroom`、`hroom-seat`、`hroom-mcp`链接进`~/bin`，并在`~/.bashrc`的非交互守卫之前插一行`export PATH="$HOME/bin:$PATH"`，因为Debian/Ubuntu上非交互ssh命令会在守卫处提前返回，找不到`hroom-seat`。改`.bashrc`前脚本先备份。

### 2. 成员机上一键运行：`remote_run.mjs`

```bash
node bench/remote_run.mjs --hub <user>@<hub> [--key ~/.ssh/id] [--slug seat-bench] [--member <name>] [--rounds 30] [--tasks 5] [--status 30] [--wait-minutes 2] [--hub-home <dir>] [--hroom <path>] [--node <path>] [--out results/<file>.json]
```

`--hub`是成员机ssh配置里能直达hub的目标。脚本依次做五件事：在hub上`up`建房并`seat add`建席位；在hub上以`setsid nohup`拉起`responder.mjs`；本机以host身份运行`seat.mjs`；用scp取回responder结果、`log.jsonl`、`REPORT.md`；最后用`analyze_log.mjs`做hub时钟分析。`--hub-home`、`--hroom`、`--node`分别是hub上的数据根、`hroom`路径和node路径，`--hub-src`是hub上的仓库目录（默认`~/harnessroom`，responder从那里启动）。脚本里这几个选项的默认值是作者机器上的路径，按自己的hub改。

### 3. 其余脚本

- `seat.mjs`：成员侧，经ssh席位说换行分隔的JSON-RPC 2.0，只记录客户端往返。`node bench/seat.mjs --hub <ssh target> [--hub-home <dir>] --room <id> --member <name> --role host|worker [options]`，可选`--key`、`--rounds`、`--tasks`、`--status`、`--wait-minutes`、`--out`。role=host等`--peer`上线，发`--rounds`条定向消息，加`--tasks`个任务并逐个验收，关房并finalize；role=worker收定向消息（wait to:'me'加ack），claim/put/submit任务，然后ack room.closing。
- `responder.mjs`：hub本地worker，与事件日志同一个时钟。`node bench/responder.mjs --room <id> [--member name] [--rounds N] [--tasks N] [--timeout s] [--out file]`。
- `analyze_log.mjs`：hub时钟延迟分析。`node bench/analyze_log.mjs <log.jsonl> [--host H] [--worker W]`，报告链校验、message.posted(host→worker)→member.ack(worker)，以及每个任务的created→claimed→submitted→accepted。
- `mcpclient.mjs`：最小的stdio MCP客户端，供上面几个脚本共用。

`bench/results/`里是论文引用的全部原始结果，文件名与实验的对应关系见[docs/BENCH_RESULTS.md](../docs/BENCH_RESULTS.md)。
