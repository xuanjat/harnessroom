// Minimal MCP stdio client used by the HarnessRoom benchmarks (newline-delimited JSON-RPC 2.0).
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';

export class McpClient {
  constructor(cmd, args = [], env = {}) {
    this.cmd = cmd;
    this.args = args;
    this.env = env;
    this.id = 0;
    this.pending = new Map();
    this.buf = '';
    this.stderr = '';
  }

  async start(timeoutMs = 30000) {
    const t0 = performance.now();
    this.child = spawn(this.cmd, this.args, { env: { ...process.env, ...this.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.child.stderr.on('data', (d) => { this.stderr += d.toString(); });
    this.child.stdout.on('data', (d) => this._onData(d));
    this.child.on('exit', (code) => {
      this.exitCode = code;
      for (const p of this.pending.values()) p.reject(new Error('mcp server exited ' + code + ' ' + this.stderr.slice(0, 400)));
      this.pending.clear();
    });
    this.child.on('error', (e) => { for (const p of this.pending.values()) p.reject(e); this.pending.clear(); });
    await this.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'hroom-bench', version: '1.0' } }, timeoutMs);
    this.notify('notifications/initialized', {});
    this.startupMs = performance.now() - t0;
    return this.startupMs;
  }

  _onData(d) {
    this.buf += d.toString();
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (_) { continue; }
      const p = this.pending.get(msg.id);
      if (p) { this.pending.delete(msg.id); p.resolve(msg); }
    }
  }

  notify(method, params) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  request(method, params, timeoutMs = 60000) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('timeout ' + method + ' ' + this.stderr.slice(0, 200))); }, timeoutMs);
      this.pending.set(id, { resolve: (m) => { clearTimeout(timer); resolve(m); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async listTools() {
    const r = await this.request('tools/list', {});
    return r.result.tools;
  }

  // Returns { ms, ok, data, raw }. ms = request written -> response parsed.
  async call(name, args) {
    const t0 = performance.now();
    const r = await this.request('tools/call', { name, arguments: args || {} });
    const ms = performance.now() - t0;
    const text = r.result && r.result.content && r.result.content[0] ? r.result.content[0].text : '';
    let data = null;
    try { data = JSON.parse(text); } catch (_) {}
    return { ms, ok: !(r.result && r.result.isError), data, raw: text };
  }

  close() {
    try { this.child.stdin.end(); } catch (_) {}
    try { this.child.kill(); } catch (_) {}
  }
}
