import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  VERSION, PROTOCOL, fail, homeDir, roomDir, assertRoomId, assertMember,
  nowIso, sha256, ensureDir, readState, within, roomFile, writeJsonAtomic,
} from './core.mjs';
import { requireBoundNonce } from './ops.mjs';
import { createSshInvite } from './seat.mjs';

function psQuote(s) { return String(s).replace(/'/g, "''"); }
function cmdQuote(s) { return String(s).replace(/"/g, '""'); }

function writeText(p, text) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, text, 'utf8');
}

function envPs(room, member, harness, role, nonce, roomAbs, mcpPath, nodePath) {
  return [
    '# HarnessRoom join environment. Source this file: . .\\env.ps1',
    "$env:HROOM_HOME = '" + psQuote(homeDir()) + "'",
    "$env:HROOM_ROOM = '" + psQuote(room) + "'",
    "$env:HROOM_MEMBER = '" + psQuote(member) + "'",
    "$env:HROOM_HARNESS = '" + psQuote(harness) + "'",
    "$env:HROOM_ROLE = '" + psQuote(role) + "'",
    "$env:HROOM_TASK = ''",
    "$env:HROOM_NONCE = '" + psQuote(nonce) + "'",
    "$env:HROOM_SOURCE_ROOT = '" + psQuote(roomAbs) + "'",
    "$env:HROOM_MCP = '" + psQuote(mcpPath) + "'",
    "$env:HROOM_NODE = '" + psQuote(nodePath) + "'",
    '',
  ].join('\n');
}

function envCmd(room, member, harness, role, nonce, roomAbs, mcpPath) {
  return [
    '@echo off',
    'set "HROOM_HOME=' + cmdQuote(homeDir()) + '"',
    'set "HROOM_ROOM=' + cmdQuote(room) + '"',
    'set "HROOM_MEMBER=' + cmdQuote(member) + '"',
    'set "HROOM_HARNESS=' + cmdQuote(harness) + '"',
    'set "HROOM_ROLE=' + cmdQuote(role) + '"',
    'set "HROOM_TASK="',
    'set "HROOM_NONCE=' + cmdQuote(nonce) + '"',
    'set "HROOM_SOURCE_ROOT=' + cmdQuote(roomAbs) + '"',
    'set "HROOM_MCP=' + cmdQuote(mcpPath) + '"',
    '',
  ].join('\r\n');
}

function codexAddPs() {
  return [
    "$ErrorActionPreference = 'Stop'",
    '. (Join-Path $PSScriptRoot "env.ps1")',
    '$codex = $env:HROOM_CODEX',
    'if (-not $codex) { $c = Get-Command codex -ErrorAction SilentlyContinue; if ($c) { $codex = $c.Source } }',
    'if (-not $codex) {',
    '  $cand = Get-ChildItem "C:\\Program Files\\WindowsApps\\OpenAI.Codex_*\\app\\resources\\codex.exe" -ErrorAction SilentlyContinue | Select-Object -First 1',
    '  if ($cand) { $codex = $cand.FullName }',
    '}',
    'if (-not $codex -or -not (Test-Path $codex)) { throw "codex.exe not found; set HROOM_CODEX to its full path" }',
    '$node = $env:HROOM_NODE',
    '$mcp = $env:HROOM_MCP',
    'if (-not (Test-Path $node)) { throw "node not found: $node" }',
    'if (-not (Test-Path $mcp)) { throw "hroom-mcp.mjs not found: $mcp" }',
    '& $codex mcp remove hroom 2>$null | Out-Null',
    '$a = @("mcp","add","hroom")',
    'foreach ($k in @("HROOM_HOME","HROOM_ROOM","HROOM_MEMBER","HROOM_HARNESS","HROOM_ROLE","HROOM_NONCE","HROOM_SOURCE_ROOT")) {',
    '  $a += @("--env", ($k + "=" + (Get-Item ("env:" + $k)).Value))',
    '}',
    '$a += @("--", $node, $mcp)',
    '& $codex @a',
    'if ($LASTEXITCODE -ne 0) { throw "codex mcp add failed with exit $LASTEXITCODE" }',
    'Write-Host "registered MCP server hroom for room $env:HROOM_ROOM"',
    'Write-Warning "HROOM_NONCE已写入Codex全局config.toml；结束先运行 codex mcp remove hroom，再删除套件目录。"',
    '',
  ].join('\n');
}

function codexRemovePs() {
  return [
    "$ErrorActionPreference = 'Stop'",
    '. (Join-Path $PSScriptRoot "env.ps1")',
    '$codex = $env:HROOM_CODEX',
    'if (-not $codex) { $c = Get-Command codex -ErrorAction SilentlyContinue; if ($c) { $codex = $c.Source } }',
    'if (-not $codex) {',
    '  $cand = Get-ChildItem "C:\\Program Files\\WindowsApps\\OpenAI.Codex_*\\app\\resources\\codex.exe" -ErrorAction SilentlyContinue | Select-Object -First 1',
    '  if ($cand) { $codex = $cand.FullName }',
    '}',
    'if (-not $codex -or -not (Test-Path $codex)) { throw "codex.exe not found; set HROOM_CODEX" }',
    '& $codex mcp remove hroom',
    '',
  ].join('\n');
}

function codexRunPs() {
  return [
    "$ErrorActionPreference = 'Stop'",
    '. (Join-Path $PSScriptRoot "env.ps1")',
    '$codex = $env:HROOM_CODEX',
    'if (-not $codex) { $c = Get-Command codex -ErrorAction SilentlyContinue; if ($c) { $codex = $c.Source } }',
    'if (-not $codex) {',
    '  $cand = Get-ChildItem "C:\\Program Files\\WindowsApps\\OpenAI.Codex_*\\app\\resources\\codex.exe" -ErrorAction SilentlyContinue | Select-Object -First 1',
    '  if ($cand) { $codex = $cand.FullName }',
    '}',
    'if (-not $codex -or -not (Test-Path $codex)) { throw "codex.exe not found; set HROOM_CODEX" }',
    '$prompt = Get-Content (Join-Path $PSScriptRoot "prompt.md") -Raw -Encoding UTF8',
    '$roomDir = Join-Path $env:HROOM_HOME ("rooms\\" + $env:HROOM_ROOM)',
    'if (-not (Test-Path $roomDir)) { throw "room directory not found: $roomDir" }',
    'Remove-Item Env:HROOM_NONCE -ErrorAction SilentlyContinue',
    '& $codex exec --skip-git-repo-check --json -C $roomDir $prompt',
    '',
  ].join('\n');
}

function promptMd(room, member, harness) {
  return [
    '# HarnessRoom 代表任务',
    '',
    '你是 ' + member + '，代表 ' + harness + ' 加入 HarnessRoom 房间 ' + room + '。',
    '',
    '## 第一步',
    '',
    '调用 hroom MCP 服务器的 join 工具加入房间，room 必须显式填 ' + room + '；HROOM_ROOM 已锁定，不能填其他房间。',
    '',
    '## 工作循环',
    '',
    '1. 用 wait 工具等待新事件，timeout 25，to 填 me 只取定向消息；如果返回 blocked_by，调用不带 to=me、也不抬高 after 的普通 wait 消费并 ack，然后再 wait(to=me)。',
    '2. 读到任务后，用 task_get 看验收标准，用 task_claim 领取；按任务要求把产物用 put 写入，再用 task_submit 提交。',
    '3. 需要别人配合时用 send 发短消息（不超过2KB），大内容用 put 登记后把 artifact_id 发给对方。',
    '4. 每次处理完一批事件用 ack 确认 token；不要跳过未消费的广播消息。',
    '5. 收到 room.closing 后完成手头工作，report 写本成员报告，再 ack closing。',
    '',
    '## 边界',
    '',
    '- 只通过 hroom MCP 读写房间；不要猜路径、不要改房间外的文件。',
    '- 不把 HROOM_NONCE、token、本机凭据写进消息或报告。',
    '- 不替其他成员做决定；有歧义先 send 问 host。',
    '- 工作结束或收到 close 后停止循环；不要常驻值守。',
    '',
  ].join('\n');
}

function joinMd(room, member, harness, kitDir, mcpPath, nodePath, expiresAt) {
  return [
    '# 加入 HarnessRoom：' + room,
    '',
    '- 成员：' + member,
    '- harness：' + harness,
    '- 数据根：' + homeDir(),
    '- 套件目录：' + kitDir,
    '- 有效期：' + expiresAt,
    '',
    '## 这个套件是什么',
    '',
    '它把加入房间所需的身份、房间号、nonce 和 MCP 启动参数放在一个目录里。nonce 是凭据：不要贴到聊天、日志或报告里。codex mcp add 会把 nonce 写入 ~/.codex/config.toml；工作结束先注销 hroom，再删除套件目录。',
    '',
    '## Codex 加入步骤（PowerShell）',
    '',
    '1. 打开 PowerShell，进入本目录。',
    '2. 执行 . .\\env.ps1 载入环境变量。',
    '3. 执行 .\\codex-mcp-add.ps1 注册 hroom MCP 服务器；如果 Codex 会话已经开着，重启该会话让 MCP 生效。',
    '4. 让 Codex 读取 prompt.md，按里面的 join/wait/ack 循环工作；也可以执行 .\\run-codex.ps1 跑一个短命代表。',
    '5. 结束后先执行 .\\codex-mcp-remove.ps1 注销 hroom；如果脚本已删，直接运行 codex mcp remove hroom；确认 codex mcp list 不再有 hroom 后，再删除本目录。',
    '',
    '注意：codex mcp add --env 会把 HROOM_NONCE 持久化到 ~/.codex/config.toml；这是 staging 的已知代价，注销 hroom 后才会移除。',
    '',
    '## 手动核对',
    '',
    '- 运行 codex mcp list，应出现 hroom。',
    '- MCP 命令：' + nodePath + ' ' + mcpPath + '。',
    '- 房间目录：' + roomDir(room) + '。',
    '- 体检：node "' + path.resolve(import.meta.dirname, '..', 'bin', 'hroom.mjs') + '" doctor --room ' + room + '。',
    '',
    '## 常见问题',
    '',
    '- 工具列表里没有 hroom：重启 Codex 会话；MCP 只在会话启动时加载。',
    '- join 报 E_NONCE_MISMATCH：套件里的 nonce 与房间绑定不符；leave 后旧 nonce 已作废，让 host 重新 invite，不要手改 nonce。',
    '- join 报 E_NONCE_REVOKED：该 nonce 已随 leave 作废；让 host 重新 invite。',
    '- join 报 E_MEMBER_ACTIVE：旧 PID 仍存活；先结束旧进程或让它 leave。旧 PID 已退出时 join 会写 member.rejoined。',
    '- join 报 E_ROOM_CLOSED：房间已关闭；不要再加入。',
    '- wait 返回 blocked_by：用不带 to=me、也不抬高 after 的普通 wait 消费并 ack，不要直接 ack 跳过。',
    '',
  ].join('\n');
}


const REPO_DIR = path.resolve(import.meta.dirname, '..');
const HROOM_BIN = path.join(REPO_DIR, 'bin', 'hroom.mjs');
const ANTIGRAVITY_GUIDE_PATH = path.join(REPO_DIR, 'docs', 'ANTIGRAVITY_JOIN_GUIDE.md');
const NEW_MEMBER_GUIDE_PATH = path.join(REPO_DIR, 'docs', 'NEW_MEMBER_GUIDE.md');

function joinEnvObject(room, member, harness, role, nonce, roomAbs, mcpPath, nodePath) {
  return {
    HROOM_HOME: homeDir(),
    HROOM_ROOM: room,
    HROOM_MEMBER: member,
    HROOM_HARNESS: harness,
    HROOM_ROLE: role,
    HROOM_TASK: '',
    HROOM_NONCE: nonce,
    HROOM_SOURCE_ROOT: roomAbs,
    HROOM_MCP: mcpPath,
    HROOM_NODE: nodePath,
  };
}

function antigravityWrapper() {
  return [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import { fileURLToPath, pathToFileURL } from 'node:url';",
    '',
    'const here = path.dirname(fileURLToPath(import.meta.url));',
    "const envPath = path.join(here, 'join-env.json');",
    "const env = JSON.parse(fs.readFileSync(envPath, 'utf8'));",
    "for (const [k, v] of Object.entries(env)) if (typeof v === 'string') process.env[k] = v;",
    "if (!process.env.HROOM_MCP) throw new Error('join-env.json missing HROOM_MCP');",
    'await import(pathToFileURL(process.env.HROOM_MCP).href);',
    '',
  ].join('\n');
}

function antigravityConfigScript() {
  return [
    "import fs from 'node:fs';",
    "import os from 'node:os';",
    "import path from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    '',
    'const here = path.dirname(fileURLToPath(import.meta.url));',
    "const action = String(process.argv[2] || 'status');",
    "const cfgPath = process.env.HROOM_AGY_MCP_CONFIG || path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');",
    "const wrapper = path.join(here, 'hroom-mcp-wrapper.mjs');",
    '',
    'function readCfg() {',
    "  if (!fs.existsSync(cfgPath)) return { exists: false, root: {}, text: '' };",
    "  const text = fs.readFileSync(cfgPath, 'utf8');",
    "  if (!text.trim()) return { exists: true, root: {}, text };",
    '  let root;',
    "  try { root = JSON.parse(text); } catch (e) { console.error('mcp_config.json is not valid JSON: ' + cfgPath + ' :: ' + e.message); process.exit(2); }",
    "  if (!root || typeof root !== 'object' || Array.isArray(root)) { console.error('mcp_config.json root must be an object: ' + cfgPath); process.exit(2); }",
    '  return { exists: true, root, text };',
    '}',
    '',
    'function writeCfg(root) {',
    '  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });',
    "  const temp = cfgPath + '.tmp-' + process.pid + '-' + Date.now();",
    "  fs.writeFileSync(temp, JSON.stringify(root, null, 2) + '\\n', 'utf8');",
    '  fs.renameSync(temp, cfgPath);',
    '}',
    '',
    'function add() {',
    "  if (!fs.existsSync(wrapper)) { console.error('wrapper not found: ' + wrapper); process.exit(2); }",
    '  const { exists, root, text } = readCfg();',
    "  if (root.mcpServers === undefined) root.mcpServers = {};",
    "  if (!root.mcpServers || typeof root.mcpServers !== 'object' || Array.isArray(root.mcpServers)) { console.error('mcpServers must be an object'); process.exit(2); }",
    "  const backup = cfgPath + '.hroom-backup';",
    "  if (exists && text.trim() && !fs.existsSync(backup)) fs.writeFileSync(backup, text, 'utf8');",
    "  root.mcpServers.hroom = { command: process.env.HROOM_NODE || process.execPath, args: [wrapper] };",
    '  writeCfg(root);',
    "  console.log('added mcpServers.hroom -> ' + cfgPath);",
    "  console.log('wrapper -> ' + wrapper);",
    "  console.log('backup -> ' + (fs.existsSync(backup) ? backup : '(none; file was missing or empty)'));",
    '}',
    '',
    'function remove() {',
    '  const { exists, root } = readCfg();',
    "  if (!exists) { console.log('no config: ' + cfgPath); return; }",
    "  if (!root.mcpServers || !root.mcpServers.hroom) { console.log('mcpServers.hroom not present: ' + cfgPath); return; }",
    '  delete root.mcpServers.hroom;',
    '  writeCfg(root);',
    "  console.log('removed mcpServers.hroom from ' + cfgPath);",
    '}',
    '',
    'function status() {',
    '  const { exists, root } = readCfg();',
    '  const entry = exists && root.mcpServers && root.mcpServers.hroom;',
    "  console.log(JSON.stringify({ config: cfgPath, exists, hroom: Boolean(entry), entry: entry || null }, null, 2));",
    '}',
    '',
    "if (action === 'add') add();",
    "else if (action === 'remove') remove();",
    'else status();',
    '',
  ].join('\n');
}

function antigravityAddPs() {
  return [
    "param([string]$ConfigPath = '')",
    "$ErrorActionPreference = 'Stop'",
    ". (Join-Path $PSScriptRoot 'env.ps1')",
    'if ($ConfigPath) { $env:HROOM_AGY_MCP_CONFIG = $ConfigPath }',
    '$node = $env:HROOM_NODE',
    'if (-not (Test-Path -LiteralPath $node)) { throw "node not found: $node" }',
    "& $node (Join-Path $PSScriptRoot 'antigravity-mcp-config.mjs') add",
    'if ($LASTEXITCODE -ne 0) { throw "antigravity MCP config add failed with exit $LASTEXITCODE" }',
    "$cfg = if ($env:HROOM_AGY_MCP_CONFIG) { $env:HROOM_AGY_MCP_CONFIG } else { Join-Path $env:USERPROFILE '.gemini\\config\\mcp_config.json' }",
    'Write-Host "registered MCP server hroom in $cfg"',
    "Write-Warning 'HROOM_NONCE stays in join-env.json inside this kit; it is NOT written into the MCP config. Do not share or publish the kit.'",
    "Write-Warning 'Before cleanup run antigravity-mcp-remove.ps1, then delete this kit directory.'",
    '',
  ].join('\n');
}

function antigravityRemovePs() {
  return [
    "param([string]$ConfigPath = '')",
    "$ErrorActionPreference = 'Stop'",
    ". (Join-Path $PSScriptRoot 'env.ps1')",
    'if ($ConfigPath) { $env:HROOM_AGY_MCP_CONFIG = $ConfigPath }',
    '$node = $env:HROOM_NODE',
    'if (-not (Test-Path -LiteralPath $node)) { throw "node not found: $node" }',
    "& $node (Join-Path $PSScriptRoot 'antigravity-mcp-config.mjs') remove",
    'if ($LASTEXITCODE -ne 0) { throw "antigravity MCP config remove failed with exit $LASTEXITCODE" }',
    "Write-Host 'mcpServers.hroom removed; other MCP servers are preserved.'",
    "Write-Host 'You can now delete this kit directory. The backup of the pre-add config, if any, is mcp_config.json.hroom-backup.'",
    '',
  ].join('\n');
}

function antigravityRunPs() {
  return [
    "param([switch]$NoSkipPermissions, [int]$TimeoutSeconds = 600, [string]$PromptFile = 'prompt.md', [string]$TrustWorkspace = '', [string]$WorkingDirectory = '')",
    "$ErrorActionPreference = 'Stop'",
    ". (Join-Path $PSScriptRoot 'env.ps1')",
    '$agy = $env:HROOM_AGY',
    'if (-not $agy) { $c = Get-Command agy -ErrorAction SilentlyContinue; if ($c) { $agy = $c.Source } }',
    "if (-not $agy) { $cand = Join-Path $env:LOCALAPPDATA 'agy\\bin\\agy.exe'; if (Test-Path -LiteralPath $cand) { $agy = $cand } }",
    "if (-not $agy -or -not (Test-Path -LiteralPath $agy)) { throw 'agy.exe not found; set HROOM_AGY to its full path' }",
    '$promptPath = if ([System.IO.Path]::IsPathRooted($PromptFile)) { $PromptFile } else { Join-Path $PSScriptRoot $PromptFile }',
    'if (-not (Test-Path -LiteralPath $promptPath)) { throw "prompt file not found: $promptPath" }',
    '$prompt = Get-Content -LiteralPath $promptPath -Raw -Encoding UTF8',
    "$agyArgs = @('-p', $prompt, '--print-timeout', ($TimeoutSeconds.ToString() + 's'), '--output-format', 'text')",
    "if (-not $NoSkipPermissions) { $agyArgs += '--dangerously-skip-permissions' }",
    '$settingsPath = $null',
    'if ($TrustWorkspace) {',
    "  $settingsPath = Join-Path ([System.IO.Path]::GetTempPath()) ('hroom-agy-settings-' + [guid]::NewGuid().ToString('N') + '.json')",
    '  $settingsJson = @{ trustedWorkspaces = @($TrustWorkspace) } | ConvertTo-Json -Compress',
    '  [System.IO.File]::WriteAllText($settingsPath, $settingsJson, [System.Text.UTF8Encoding]::new($false))',
    "  $agyArgs += @('--settings', $settingsPath)",
    '}',
    '$cwd = if ($WorkingDirectory) { $WorkingDirectory } else { $PSScriptRoot }',
    'Push-Location -LiteralPath $cwd',
    'try {',
    '  & $agy @agyArgs',
    '  if ($LASTEXITCODE -ne 0) { throw "agy exited with code $LASTEXITCODE" }',
    '} finally { Pop-Location; if ($settingsPath) { Remove-Item -LiteralPath $settingsPath -Force -ErrorAction SilentlyContinue } }',
    '',
  ].join('\n');
}

const ANTIGRAVITY_JOIN_TEMPLATE = [
  '# 加入 HarnessRoom（Antigravity）：@@ROOM@@',
  '',
  '- 成员：@@MEMBER@@',
  '- harness：@@HARNESS@@',
  '- 数据根：@@HOME@@',
  '- 套件目录：@@KITDIR@@',
  '- 有效期：@@EXPIRES@@',
  '',
  '## 这个套件是什么',
  '',
  'Antigravity套件的身份、房间号、nonce与MCP启动参数都放在本目录。join-env.json含明文nonce，是凭据：不要贴到聊天、日志或报告，也不要公开本目录。',
  '',
  'hroom条目登记在工作区 .agents/mcp_config.json 或用户全局 ~/.gemini/config/mcp_config.json 的mcpServers下，command指向本套件的hroom-mcp-wrapper.mjs；wrapper启动时读取join-env.json，再启动hroom-mcp.mjs。nonce不写进config。',
  '',
  '## 加入步骤（2026-12-23实测：Antigravity App + workspace级配置）',
  '',
  '1. 进入本目录，执行 . .\\env.ps1 载入环境变量。',
  '2. 选定目标工作区（本次 D:\\deepseek_workspaces\\chatroom-gemini），运行 .\\antigravity-mcp-add.ps1 -ConfigPath "<工作区>\\.agents\\mcp_config.json"。它只往该workspace文件写hroom条目并保留其他MCP server；原文件非空时首次写入前备份为 mcp_config.json.hroom-backup。',
  '3. 在Antigravity App里：Create New Project → This Computer → Add Folder → 选该工作区 → Next → 新会话。确认顶栏项目就是该工作区（不要用 ge01/remote-work 等旧项目）；App会加载workspace级MCP配置。本次没有额外Trust弹窗；若弹Trust就选信任。',
  '4. 把本套件 prompt.md（或一次性first_join_prompt）发给Antigravity。若首轮回复未发现hroom MCP工具：等几秒后在同一会话重发「请重新检查当前工具列表并继续 join→status→send」，本次第二轮即可见到20个hroom工具（首轮时MCP尚在注册）。',
  '5. 每个工具第一次调用会弹「Allow using this MCP tool?」：选2 Yes, and always allow in this conversation，再Submit（本次分别允许join/status/send；只授权本对话）。',
  '6. CLI headless备用（本次因Google OAuth超时未跑通）：.\\run-antigravity.ps1 -TrustWorkspace "<工作区>" -WorkingDirectory "<工作区>" --dangerously-skip-permissions。脚本已把trustedWorkspaces写到临时JSON文件再传--settings（PowerShell 5.1不要把inline JSON直接放命令行）。',
  '7. agy mcp list 主要显示全局配置，没列出hroom不代表workspace配置失效；以实际会话工具列表与 host status 为准。',
  '8. 也支持用户全局配置：不加-ConfigPath时，.\\antigravity-mcp-add.ps1写 ~/.gemini/config/mcp_config.json；默认不推荐，因为会影响该用户所有workspace。',
  '9. 结束后先注销hroom：workspace级执行 .\\antigravity-mcp-remove.ps1 -ConfigPath "<同一个config路径>"；全局级执行 .\\antigravity-mcp-remove.ps1。确认条目移除后再删除本目录；不要先删目录，config里还指向本套件的wrapper。',
  '',
  '',
  '## 手动核对',
  '',
  '- MCP command：@@NODE@@ @@WRAPPER@@。',
  '- 直接MCP命令：@@NODE@@ @@MCP@@（由wrapper设置环境）。',
  '- 房间目录：@@ROOMDIR@@。',
  '- 体检：node "@@HROOMBIN@@" doctor --room @@ROOM@@。',
  '- 完整说明：@@GUIDE@@',
  '',
  '## 常见问题',
  '',
  '- agy mcp list里没有hroom：若用全局配置，确认antigravity-mcp-add已运行且新起进程；若用workspace配置，以会话里的hroom工具名为准。',
  '- 首轮没有hroom工具：可能MCP尚未加载完；等几秒在同一会话重发重试，或在该workspace下新开会话。不要用shell/CLI绕过MCP。',
  '- workspace配置未生效：先确认会话顶栏在目标workspace项目（曾因会话绑在ge01→不加载），再确认config在.agents\\mcp_config.json；App若弹Trust选信任。CLI可用run-antigravity.ps1传会话级trust。',
  '- MCP工具调用被拒或停在确认：App选2「Yes, and always allow in this conversation」再Submit；headless用--dangerously-skip-permissions。',
  '- --settings报JSON解析错或信任不生效：PowerShell 5.1的inline JSON引号会被剥；用run-antigravity.ps1的临时JSON文件，或自己ConvertTo-Json写UTF-8临时文件再传该文件路径。',
  '- join 报 E_NONCE_MISMATCH：套件nonce与房间绑定不符；leave后旧nonce已作废，让host重新invite，不要手改nonce。',
  '- join 报 E_NONCE_REVOKED：该nonce已随leave作废；让host重新invite。',
  '- join 报 E_MEMBER_ACTIVE：旧PID仍存活；先结束旧进程或让它leave。旧PID已退出时join会写member.rejoined。',
  '- join 报 E_ROOM_CLOSED：房间已关闭；不要再加入。',
  '- 套件目录被移动或删除导致hroom启动失败：用同一ConfigPath运行antigravity-mcp-remove.ps1，或手动从mcp_config.json删除hroom；再用新invite重建套件。',
  '',
].join('\n');

function antigravityJoinMd(room, member, harness, kitDir, mcpPath, nodePath, expiresAt) {
  const replacements = {
    '@@ROOM@@': room,
    '@@MEMBER@@': member,
    '@@HARNESS@@': harness,
    '@@HOME@@': homeDir(),
    '@@KITDIR@@': kitDir,
    '@@EXPIRES@@': expiresAt,
    '@@NODE@@': nodePath,
    '@@WRAPPER@@': path.join(kitDir, 'hroom-mcp-wrapper.mjs'),
    '@@MCP@@': mcpPath,
    '@@ROOMDIR@@': roomDir(room),
    '@@HROOMBIN@@': HROOM_BIN,
    '@@GUIDE@@': ANTIGRAVITY_GUIDE_PATH,
  };
  let out = ANTIGRAVITY_JOIN_TEMPLATE;
  for (const [k, v] of Object.entries(replacements)) out = out.split(k).join(v);
  return out;
}

function genericJoinMd(room, member, harness, kitDir, expiresAt) {
  return [
    '# 加入 HarnessRoom（通用新成员入口）：' + room,
    '',
    '- 成员：' + member,
    '- harness：' + harness,
    '- 套件目录：' + kitDir,
    '- 有效期：' + expiresAt,
    '',
    '本套件是 generic 适配器的加入材料：invite.json、env.ps1、env.cmd、prompt.md、JOIN.md 与 mcp-config.template.json。当前版本没有为这个harness内置自动注册脚本。',
    '',
    '请先读通用新成员手册：' + NEW_MEMBER_GUIDE_PATH,
    '',
    '最短路径：',
    '1. 执行 . .\\env.ps1 载入 HROOM_* 身份变量。',
    '2. 按你的harness的MCP配置格式，把 mcp-config.template.json 里的 mcpServers.hroom 复制进去（command/args/env 三件；env里nonce是凭据）。',
    '3. 让新成员读 prompt.md，第一步调用hroom MCP的join，room必须显式填 ' + room + '。',
    '4. 结束后按你的harness方式注销hroom并删除本目录。',
    '',
    '如果该harness没有MCP能力，也可以用同目录env.ps1设好环境后调用 CLI：node "' + HROOM_BIN + '" join --room ' + room + ' --member ' + member + ' --harness ' + harness + ' --role worker。更多细节见通用新成员手册与README的MCP约定。',
    '',
  ].join('\n');
}

export async function createInvite(opts) {
  const room = assertRoomId(opts.room);
  const host = assertMember(opts.host);
  const member = assertMember(opts.member);
  const harness = String(opts.harness || 'unknown');
  const role = String(opts.role || 'worker');
  const { state } = readState(room);
  if (!state.room.id) fail('E_ROOM_NOT_FOUND', '房间不存在: ' + room);
  if (state.room.host !== host) fail('E_NOT_HOST', '只有host可以生成邀请', 'host是' + state.room.host);
  requireBoundNonce(room, host);
  if (state.room.state !== 'open') fail('E_ROOM_STATE', '房间不在open状态，不能生成加入邀请', '等房间重新open或换房间');
  // 席位（ssh）套件由 seat.mjs 按进程存活判定成员是否在线；下面按日志标志的检查只约束本机 nonce 套件
  if (opts.kind === 'ssh') return createSshInvite({ ...opts, room, host, member, harness, role });
  if (state.members[member] && state.members[member].active) fail('E_MEMBER_ACTIVE', '成员已在线: ' + member, '换一个成员ID，或等其leave后再邀请');

  const nonce = crypto.randomBytes(16).toString('hex');
  const expires = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  const home = homeDir();
  const defaultDir = path.join(home, 'invites', room, member);
  let kitDir = opts.out ? path.resolve(String(opts.out)) : defaultDir;
  if (within(roomDir(room), kitDir)) fail('E_INVITE_PATH', '邀请套件不能放进房间目录', 'nonce是凭据，放在房间外的invites目录');
  if (kitDir === path.resolve(home) || kitDir === path.parse(kitDir).root) fail('E_INVITE_PATH', '邀请套件目录不能是数据根或盘根');
  if (fs.existsSync(kitDir)) {
    if (!opts.force) fail('E_INVITE_EXISTS', '邀请套件目录已存在: ' + kitDir, '换目录，或加--force覆盖');
    fs.rmSync(kitDir, { recursive: true, force: true });
  }
  ensureDir(kitDir);

  const mcpPath = path.resolve(import.meta.dirname, '..', 'bin', 'hroom-mcp.mjs');
  const nodePath = process.execPath;
  const roomAbs = roomDir(room);
  const adapter = harness === 'codex' ? 'codex' : (harness === 'antigravity' ? 'antigravity' : 'generic');
  const kitFiles = ['invite.json', 'env.ps1', 'env.cmd', 'prompt.md', 'JOIN.md'];
  if (adapter === 'codex') kitFiles.push('codex-mcp-add.ps1', 'codex-mcp-remove.ps1', 'run-codex.ps1');
  else if (adapter === 'antigravity') kitFiles.push('join-env.json', 'hroom-mcp-wrapper.mjs', 'antigravity-mcp-config.mjs', 'antigravity-mcp-add.ps1', 'antigravity-mcp-remove.ps1', 'run-antigravity.ps1');
  else kitFiles.push('mcp-config.template.json');

  const info = {
    protocol: PROTOCOL,
    version: VERSION,
    room,
    member,
    harness,
    role,
    host,
    adapter,
    created_at: nowIso(),
    expires_at: expires,
    nonce_sha256: sha256(nonce),
    mcp_server: 'hroom',
    mcp_command: [nodePath, mcpPath],
    kit_dir: kitDir,
    kit_files: kitFiles,
  };
  const envObject = joinEnvObject(room, member, harness, role, nonce, roomAbs, mcpPath, nodePath);

  writeText(path.join(kitDir, 'invite.json'), JSON.stringify(info, null, 2) + '\n');
  writeText(path.join(kitDir, 'env.ps1'), envPs(room, member, harness, role, nonce, roomAbs, mcpPath, nodePath));
  writeText(path.join(kitDir, 'env.cmd'), envCmd(room, member, harness, role, nonce, roomAbs, mcpPath));
  writeText(path.join(kitDir, 'prompt.md'), promptMd(room, member, harness));
  writeText(path.join(kitDir, 'JOIN.md'), adapter === 'antigravity'
    ? antigravityJoinMd(room, member, harness, kitDir, mcpPath, nodePath, expires)
    : (adapter === 'codex' ? joinMd(room, member, harness, kitDir, mcpPath, nodePath, expires) : genericJoinMd(room, member, harness, kitDir, expires)));

  if (adapter === 'codex') {
    writeText(path.join(kitDir, 'codex-mcp-add.ps1'), codexAddPs());
    writeText(path.join(kitDir, 'codex-mcp-remove.ps1'), codexRemovePs());
    writeText(path.join(kitDir, 'run-codex.ps1'), codexRunPs());
  } else if (adapter === 'antigravity') {
    writeText(path.join(kitDir, 'join-env.json'), JSON.stringify(envObject, null, 2) + '\n');
    writeText(path.join(kitDir, 'hroom-mcp-wrapper.mjs'), antigravityWrapper());
    writeText(path.join(kitDir, 'antigravity-mcp-config.mjs'), antigravityConfigScript());
    writeText(path.join(kitDir, 'antigravity-mcp-add.ps1'), antigravityAddPs());
    writeText(path.join(kitDir, 'antigravity-mcp-remove.ps1'), antigravityRemovePs());
    writeText(path.join(kitDir, 'run-antigravity.ps1'), antigravityRunPs());
  } else {
    const template = { mcpServers: { hroom: { command: nodePath, args: [mcpPath], env: envObject } } };
    writeText(path.join(kitDir, 'mcp-config.template.json'), JSON.stringify(template, null, 2) + '\n');
  }

  const inviteRecord = {
    member, harness, role, host, room,
    nonce_sha256: info.nonce_sha256,
    created_at: info.created_at,
    expires_at: expires,
    kit_dir: kitDir,
  };
  writeJsonAtomic(roomFile(room, path.join('invites', member + '.json')), inviteRecord);
  return {
    ok: true, room, member, harness, role, adapter,
    kit_dir: kitDir,
    kit_files: kitFiles,
    join_doc: path.join(kitDir, 'JOIN.md'),
    prompt: path.join(kitDir, 'prompt.md'),
    nonce_sha256: info.nonce_sha256,
    expires_at: expires,
    mcp_server: 'hroom',
    mcp_command: info.mcp_command,
    invite_record: roomFile(room, path.join('invites', member + '.json')),
  };
}
