import { spawn } from 'node:child_process';
import path from 'node:path';
const node = process.execPath;
const srv = path.join(import.meta.dirname, '..', 'bin', 'hroom-mcp.mjs');
const child = spawn(node, [srv], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, HROOM_MEMBER: 'gemini-1', HROOM_HARNESS: 'gemini' } });
let out = '', err = '';
child.stdout.on('data', (d) => { out += d; });
child.stderr.on('data', (d) => { err += d; });
const reqs = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } } },
  { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'status', arguments: { room: '20261212-140113-waitdemo' } } },
  { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'board', arguments: { room: '20261212-140113-waitdemo' } } },
];
for (const r of reqs) child.stdin.write(JSON.stringify(r) + '\n');
child.stdin.end();
const code = await new Promise((res) => child.on('close', res));
console.log('exit', code);
console.log('stderr', err.trim());
for (const line of out.trim().split('\n')) {
  if (!line) continue;
  const m = JSON.parse(line);
  if (m.id === 2) console.log('tools', m.result.tools.length, m.result.tools.map((t) => t.name).join(','));
  else if (m.id === 3) console.log('status', m.result.content[0].text.slice(0, 300));
  else if (m.id === 4) console.log('board', m.result.content[0].text.slice(0, 200));
  else console.log('resp', m.id, JSON.stringify(m.result).slice(0, 160));
}