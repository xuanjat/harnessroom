# HarnessRoom基准结果

本页数字全部照抄自[paper/FACTS.md](../paper/FACTS.md)§3–§4，原始数据在`bench/results/`。除特别说明外，单位都是ms，写法为中位数/p95。

## 测量环境（FACTS§2）

| 机器 | 角色 | 系统 | CPU | 内存 | 文件系统 | Node |
|---|---|---|---|---|---|---|
| mixian | 两机实验的成员/host侧；本地微基准 | Windows 11 build 26300（win32 10.0.26300） | AMD Ryzen 5 3600（6C/12T） | 31.9 GB | 系统盘NTFS | v22.23.3 |
| nuomi | 两机实验的hub；本地微基准 | Ubuntu（kernel 7.0.0-44-generic） | Intel Core i5-12400（6C/12T） | 22.8 GB | 根分区ext4；tmpfs挂在/tmp | v24.24.0 |

两机之间是1Gb/s以太网局域网，OpenSSH，ed25519密钥。自测在两台机器上都是35/35通过。

本地微基准的三份数据文件：

| 文件 | 机器 | 文件系统 | 怎么跑的 |
|---|---|---|---|
| `bench/results/mixian.json` | mixian | NTFS | `node bench/local.mjs --label mixian` |
| `bench/results/nuomi-tmpfs.json` | nuomi | tmpfs | `--label nuomi`，一次性数据根在`/tmp`（脚本默认的`os.tmpdir()`） |
| `bench/results/nuomi-ext4.json` | nuomi | ext4 | `--label nuomi-ext4`，`--tmp`指向家目录下的目录；`stat -f %T`把这个ext4报成`ext2/ext3` |

## E1追加延迟随日志长度（每事件415–464 B）

| events | FS | append 1 (med/p95) | append 200 (med) | verifyChain (med) | reduce (med) |
|---|---|---|---|---|---|
| 2 031 | NTFS (mixian) | 15.64 / 19.67 | 20.11 | 24.75 | 0.24 |
| 3 031 | NTFS | 18.25 / 20.02 | 23.53 | 30.99 | 0.38 |
| 6 031 | NTFS | 28.66 / 33.47 | 36.04 | 68.29 | 0.89 |
| 11 031 (4.64 MB) | NTFS | 56.16 / 58.97 | 54.93 | 123.63 | 1.44 |
| 2 031 | ext4 (nuomi) | 3.36 / 4.27 | 5.38 | 10.20 | 0.08 |
| 3 031 | ext4 | 4.54 / 5.65 | 6.41 | 17.01 | 0.25 |
| 6 031 | ext4 | 7.88 / 9.86 | 11.14 | 28.18 | 0.27 |
| 11 031 | ext4 | 14.03 / 16.50 | 17.28 | 49.82 | 0.53 |
| 2 031 | tmpfs (nuomi) | 1.43 / 1.96 | 3.31 | 10.20 | 0.09 |
| 3 031 | tmpfs | 2.18 / 2.92 | 4.36 | 15.69 | 0.13 |
| 6 031 | tmpfs | 5.52 / 6.63 | 8.15 | 28.07 | 0.26 |
| 11 031 | tmpfs | 11.13 / 13.37 | 14.03 | 49.63 | 0.54 |

读法：每次追加都在锁内重读整本日志再reduce，所以单次追加延迟线性增长，i5-12400上约4.5–5µs/事件，Ryzen 3600上verifyChain约11µs/事件，reduce约0.05–0.13µs/事件。NTFS每次追加多付约12ms固定成本（锁文件创建＋fsync＋日志fsync）。200条一批的开销和1条几乎相同，因为只拿一次锁、一次fsync。

## E2消息（进程内，2成员，60轮；send→delivery）

| FS | send | delivery | send→delivery |
|---|---|---|---|
| NTFS | 15.54 / 22.20 | 12.68 / 17.40 | 28.43 / 41.30 |
| ext4 | 4.70 / 5.94 | 2.99 / 3.91 | 7.57 / 9.66 |
| tmpfs | 1.62 / 2.15 | 1.29 / 1.79 | 2.95 / 3.95 |

## E3任务流水线（10轮；一条任务＝add→claim→put 1 KB→put 100 KB→submit→accept）

| FS | add | claim | put1k | put100k | submit | accept | total | p95 |
|---|---|---|---|---|---|---|---|---|
| NTFS | 15.18 | 15.82 | 18.96 | 18.21 | 15.13 | 29.46 | 112.55 | 127.48 |
| ext4 | 3.02 | 3.16 | 3.72 | 3.51 | 3.15 | 4.77 | 20.78 | 26.31 |
| tmpfs | 0.30 | 0.29 | 0.36 | 0.46 | 0.29 | 0.69 | 2.49 | 8.40 |

## E4传输开销（同一台机器、同样的操作）

| path | NTFS | ext4 | tmpfs |
|---|---|---|---|
| in-process status | 2.61 | 0.04 | 0.02 |
| node -e 0 (process start) | 101.99 | 18.70 | 17.94 |
| CLI `hroom status` (spawn) | 198.22 | 46.50 | 44.75 |
| MCP server start-up (spawn + initialize) | 141.39 | 34.58 | 26.15 |
| MCP status call | 4.48 | 0.09 | 0.08 |
| MCP send call | 17.12 | 2.30 | 0.36 |
| MCP task pipeline total | 111.70 | 19.58 | 3.07 |

## E5并发追加（4个MCP服务器进程×50次send）

| FS | 事件 | 链 | 墙钟 | 吞吐 | 每次send median / p95 |
|---|---|---|---|---|---|
| NTFS | 207/207 | chain_ok | 3 199 ms | 62.5 events/s | 17.36 / 321.8 ms |
| ext4 | 207/207 | chain_ok | 964 ms | 207.5 events/s | 5.04 / 97.7 ms |
| tmpfs | 207/207 | chain_ok | 158 ms | 1 262 events/s | 0.56 / 3.59 ms |

## E6关房（2成员）

| FS | closing | ack | finalize | REPORT.md |
|---|---|---|---|---|
| NTFS | 19.04 | 19.94 | 31.91 | 476 B |
| ext4 | 5.50 | 4.67 | 8.61 | 476 B |
| tmpfs | 3.34 | 1.23 | 1.53 | 476 B |

## 两机席位实验（mixian host↔nuomi hub，局域网，OpenSSH席位）

采用run 2、3、5；run 4因为基准脚本里的peer-ack竞争被排除，脚本已修。文件对应关系（都在`bench/results/`）：

| run | 成员侧往返 | responder | 房间日志 | REPORT.md | hub时钟分析 | 汇总 |
|---|---|---|---|---|---|---|
| 2 | `seat-run2-mixian-host.json` | `responder-run2.json` | `log-run2.jsonl` | `REPORT-run2.md` | 未单独落盘 | 未单独落盘 |
| 3 | `seat-run3-mixian-host.json` | `seat-run3-mixian-host-responder.json` | `seat-run3-mixian-host-log.jsonl` | `seat-run3-mixian-host-REPORT.md` | `seat-run3-mixian-host-analysis.json` | `seat-run3-mixian-host-summary.json` |
| 4（排除） | `seat-run4-mixian-host.json` | `seat-run4-mixian-host-responder.json` | `seat-run4-mixian-host-log.jsonl` | `seat-run4-mixian-host-REPORT.md` | `seat-run4-mixian-host-analysis.json` | `seat-run4-mixian-host-summary.json` |
| 5 | `seat-run5-mixian-host.json` | `seat-run5-mixian-host-responder.json` | `seat-run5-mixian-host-log.jsonl` | `seat-run5-mixian-host-REPORT.md` | `seat-run5-mixian-host-analysis.json` | `seat-run5-mixian-host-summary.json` |

`seat-mixian-host.json`是更早的一次运行（默认slug），`mixian.stderr.txt`是mixian那次的原始stderr，两者未进入FACTS。

成员侧经ssh席位的往返（JSON-RPC调用→响应），run 2＋3＋5合并统计（与论文图4、表III一致）：

- 经ssh启动MCP（拉起ssh＋hroom-seat＋initialize）：524 / 1616 / 597 ms（run 2/3/5；run 3那一次ssh连接偏慢）；列出23个工具；join 12.3 / 16.2 / 20.5 ms。
- status：median 4.82 ms，p95 10.97，min 2.84，max 33.97（n=90）。
- 定向send：median 13.54，p95 31.11，min 10.47，max 49.53（n=90）。
- task_add：median 14.23 / p95 35.78（n=15）；task_accept：median 14.73 / p95 97.52（n=15）。
- close（room.closing）：10.3 / 12.6 / 14.6 ms；finalize（REPORT.md）：24.4 / 24.7 / 43.2 ms；每次都以peer_closing_ack = true、unacked = []收尾。
- 仅run 2＋3（n=60）的旧口径：status median 5.48 / p95 11.07；send median 13.72 / p95 31.11。

hub时钟时间线（`analyze_log.mjs`读`log.jsonl`，hub墙钟；run 2/3/5）：

- message.posted（host→worker）→ worker member.ack：run 5 median 8 ms，mean 7.5，p95 9，min 6，max 9（n=30）；run 2/3 median 8 ms，p95 9 ms。
- task.created → claimed：run 5 median 106 ms，p95 145（responder轮询唤醒主导；run 2/3约94–98 ms）；claimed → submitted：run 5 median 31 ms，p95 67（run 2/3为15 ms）；submitted → accepted：run 5 median 147 ms，p95 161（run 2/3为176–238 ms）；created → accepted端到端：run 5 median 269 ms，p95 272，min 247；run 2/3 median 269–368 ms，p95 ≤ 424 ms（每run 5个任务，全部accepted）。
- room.closing → room.closed：86 ms（run 2），346 ms（run 5）；run 5两位成员的closing ack分别在closing事件后11 ms与30 ms到达；report_sha256记在room.closed里并校验通过（run 5：34e49c19…）。
- 日志完整性：每次verifyChain通过（run 2为120个事件，run 3/5各125个，每run约53 KB）；REPORT.md列出全部5个任务accepted，带产物sha256与files/final路径。

示例房间：20261230-202925-seat-run5（125个事件：room.created 1、brief.posted 1、member.joined 2、message.posted 30、member.ack 49、task.created/claimed/submitted/accepted各5、artifact.registered/verified/accepted各5、verification.report 5、room.closing 1、room.closed 1）。论文图1/图2用的日志尾段：seq 119 room.closing（host）、120 member.ack{ack_upto 119}（worker）、121 member.ack{closing_seq 119}（host）、122 member.ack{closing_seq 119}（worker），每条prev等于前一条的hash。
