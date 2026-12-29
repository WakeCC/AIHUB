// Antigravity (反重力) 桥接：让 AIHUB 群聊/面板直接与桌面版 Antigravity 对话
// 原理：Antigravity 桌面端运行着 language_server.exe（守护进程，daemon/hub_<port>.json
// 记录端口与 CSRF token），其自带 `agentapi` 子命令可新建会话/续聊；回答文本写入
// ~/.gemini/antigravity/conversations/<conversationId>.db 的 steps 表（protobuf）。
// 本模块封装：发现 hub → 调 agentapi → 轮询会话 DB 取最终回复。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function agyRootDir() {
  return path.join(os.homedir(), '.gemini', 'antigravity');
}

function findAgentApiExe() {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe'),
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'antigravity', 'resources', 'bin', 'language_server.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Antigravity', 'resources', 'bin', 'language_server.exe'),
  ];
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return '';
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

// 读取最新的、进程仍存活的 hub_<port>.json
function resolveAgyHub() {
  const dir = path.join(agyRootDir(), 'daemon');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => /^hub_\d+\.json$/.test(f)); } catch { return null; }
  const cands = [];
  for (const f of files) {
    const fp = path.join(dir, f);
    try {
      const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
      const port = Number(j.httpPort || 0);
      if (!(port > 0) || !j.pid || !j.csrfToken) continue;
      cands.push({ httpPort: port, pid: Number(j.pid), csrfToken: String(j.csrfToken), mtime: fs.statSync(fp).mtimeMs });
    } catch {}
  }
  cands.sort((a, b) => b.mtime - a.mtime);
  for (const c of cands) {
    if (pidAlive(c.pid)) return c;
  }
  return null;
}

function runAgentApi(exe, hub, args, timeoutMs) {
  return new Promise((resolve) => {
    let child = null;
    let done = false;
    let timer = null;
    const finish = (res) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { child && child.kill(); } catch {}
      resolve(res);
    };
    try {
      child = spawn(exe, ['agentapi', ...args], {
        env: {
          ...process.env,
          ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${hub.httpPort}`,
          ANTIGRAVITY_CSRF_TOKEN: hub.csrfToken,
          ANTIGRAVITY_HUB_HTTP_PORT: String(hub.httpPort),
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      return resolve({ ok: false, error: e?.message || String(e) });
    }
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString('utf8'); });
    child.stderr.on('data', (d) => { err += d.toString('utf8'); });
    child.on('error', (e) => finish({ ok: false, error: e?.message || String(e) }));
    child.on('close', () => {
      const raw = out.trim();
      let json = null;
      try { json = JSON.parse(raw); } catch {}
      if (!json && !raw) {
        return finish({ ok: false, error: (err || '').trim().slice(0, 200) || 'agentapi 无输出' });
      }
      finish({ ok: true, json, raw, stderr: (err || '').trim() });
    });
    timer = setTimeout(() => finish({ ok: false, error: 'agentapi 调用超时' }), Math.max(5000, timeoutMs || 20000));
  });
}

// ---- 极简 protobuf 解析（只读 wire 格式，用于从 step_payload 中取回复文本）----
function readVarint(buf, pos) {
  let result = 0;
  let shift = 0;
  let i = pos;
  while (i < buf.length) {
    const b = buf[i++];
    result += (b & 0x7f) * Math.pow(2, shift);
    if (!(b & 0x80)) return [result, i];
    shift += 7;
    if (shift > 63) throw new Error('varint too long');
  }
  throw new Error('truncated varint');
}

function walkProto(buf) {
  const out = [];
  let i = 0;
  while (i < buf.length) {
    let key;
    [key, i] = readVarint(buf, i);
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (!field) break;
    if (wire === 0) {
      let v; [v, i] = readVarint(buf, i);
      out.push({ field, wire, value: v });
    } else if (wire === 1) {
      if (i + 8 > buf.length) break;
      out.push({ field, wire, value: buf.subarray(i, i + 8) });
      i += 8;
    } else if (wire === 2) {
      let len; [len, i] = readVarint(buf, i);
      if (len < 0 || i + len > buf.length) break;
      out.push({ field, wire, value: buf.subarray(i, i + len) });
      i += len;
    } else if (wire === 5) {
      if (i + 4 > buf.length) break;
      out.push({ field, wire, value: buf.subarray(i, i + 4) });
      i += 4;
    } else break;
  }
  return out;
}

// step_payload 顶层 field 20 为 assistant 文本消息，其中 field 1 为文本片段
function extractAssistantText(payload) {
  let text = '';
  let top = [];
  try { top = walkProto(payload); } catch { return ''; }
  for (const f of top) {
    if (f.field !== 20 || f.wire !== 2) continue;
    let sub = [];
    try { sub = walkProto(f.value); } catch { continue; }
    const t = sub.find((x) => x.field === 1 && x.wire === 2);
    if (t) text += Buffer.from(t.value).toString('utf8');
  }
  return text;
}

function readAgySteps(dbPath) {
  if (!DatabaseSync) return null;
  if (!fs.existsSync(dbPath)) return null;
  let db = null;
  try {
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
    } catch {
      db = new DatabaseSync(dbPath);
    }
    const rows = db.prepare('SELECT idx, step_type, status, step_payload FROM steps ORDER BY idx').all();
    return rows.map((r) => ({
      idx: Number(r.idx),
      stepType: Number(r.step_type),
      status: Number(r.status),
      text: Number(r.step_type) === 15 ? extractAssistantText(Buffer.from(r.step_payload || [])) : '',
    }));
  } catch {
    return null;
  } finally {
    try { db && db.close(); } catch {}
  }
}

function convDbPath(conversationId) {
  return path.join(agyRootDir(), 'conversations', `${conversationId}.db`);
}

/**
 * 给 Antigravity 发一条消息并等待最终回复。
 * @param {{conversationId?: string, prompt: string, waitMs?: number}} opts
 * @returns {Promise<{ok: boolean, conversationId?: string, reply?: string, error?: string, partial?: boolean}>}
 */
async function agyAgentChat({ conversationId = '', prompt = '', waitMs = 120000 } = {}) {
  const text = String(prompt || '').trim();
  if (!text) return { ok: false, error: '发送内容为空' };
  const hub = resolveAgyHub();
  if (!hub) return { ok: false, error: 'Antigravity 未运行（未找到 language_server 守护进程，请先打开反重力）' };
  const exe = findAgentApiExe();
  if (!exe) return { ok: false, error: '未找到 Antigravity agentapi（language_server.exe）' };

  let cid = String(conversationId || '').trim();
  let baseline = -1;
  if (cid) {
    const prev = readAgySteps(convDbPath(cid));
    if (prev && prev.length) {
      baseline = prev.reduce((m, s) => Math.max(m, s.idx), -1);
    } else {
      cid = '';
    }
  }
  if (cid) {
    const r = await runAgentApi(exe, hub, ['send-message', cid, text], 20000);
    if (!r.ok || (r.json && r.json.error)) cid = '';
  }
  if (!cid) {
    const r = await runAgentApi(exe, hub, ['new-conversation', text], 30000);
    if (!r.ok) return { ok: false, error: r.error };
    if (r.json && r.json.error) return { ok: false, error: String(r.json.error) };
    cid = r.json?.response?.newConversation?.conversationId || '';
    if (!cid) return { ok: false, error: 'Antigravity 未返回会话 ID' };
    baseline = -1;
  }

  const dbPath = convDbPath(cid);
  const started = Date.now();
  let last = '';
  let lastChange = 0;
  while (Date.now() - started < Math.max(5000, waitMs)) {
    await sleep(900);
    const steps = readAgySteps(dbPath);
    if (!steps) continue;
    const finals = steps.filter((s) => s.idx > baseline && s.stepType === 15 && s.status === 3 && (s.text || '').trim());
    if (!finals.length) continue;
    const txt = finals[finals.length - 1].text.trim();
    if (txt !== last) {
      last = txt;
      lastChange = Date.now();
    } else if (Date.now() - lastChange >= 1600) {
      return { ok: true, conversationId: cid, reply: last };
    }
  }
  if (last) return { ok: true, conversationId: cid, reply: last, partial: true };
  return { ok: false, conversationId: cid, error: '等待 Antigravity 回复超时' };
}

module.exports = { agyAgentChat, resolveAgyHub, readAgySteps };
