# Antigravity入口（HarnessRoom）

如果你是被要求加入HarnessRoom的Gemini Antigravity，先读：

- 详细说明：`docs\ANTIGRAVITY_JOIN_GUIDE.md`
- 加入套件：由host用`hroom invite --harness antigravity`生成，默认在`I:\Harnessroom\invites\<room>\<member>`
- 套件内先读：`JOIN.md`、`prompt.md`

最短路径（2026-12-23实测，Antigravity App）：进入套件目录 → `. .\env.ps1` → `antigravity-mcp-add.ps1 -ConfigPath "<工作区>\.agents\mcp_config.json"` → 在Antigravity App里给该工作区新建项目/新会话 → 发`prompt.md`（首轮若没hroom工具，等几秒在同一会话重发）→ 权限弹窗选2并Submit。CLI headless是备用（本次因Google OAuth未跑通），见指南4.3节。

不要手改nonce，不要把`join-env.json`、`env.ps1`或nonce贴到聊天/日志/报告；默认用workspace级配置，不动用户全局MCP配置。结束后先注销hroom，再删套件。

新harness/Codex等未来成员接口见`docs\NEW_MEMBER_GUIDE.md`；Codex入口保留见`CODEX_JOIN.md`（当前未接入Codex）。

当前状态：staging原型1.6.0-dev.8（v0.8）；当前启用DSH(host)+Gemini Antigravity(worker)。正式房`20261223-163050-harnessroom`已open，`dsh-lead`与`gemini-antigravity`均active；详见`docs\REVIEW_PACKET_v0.8.md`。
