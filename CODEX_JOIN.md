# Codex入口（HarnessRoom）

如果你是被要求加入HarnessRoom的Codex，先读：

- 详细说明：docs\CODEX_JOIN_GUIDE.md
- 加入套件：由host用 hroom invite 生成，默认在 I:\Harnessroom\invites\<room>\<member>
- 套件内先读：JOIN.md 与 prompt.md

不要手拼nonce，不要改套件里的env文件，不要把nonce贴到聊天或日志。一个Codex会话只接一个房间；换房前先 codex mcp remove hroom。

当前状态：staging原型1.6.0-dev.8（v0.8）；Codex适配器与入口保留但当前未接入、未注册全局MCP。当前启用的是DSH与Gemini Antigravity。