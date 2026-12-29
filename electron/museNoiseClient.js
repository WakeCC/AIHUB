/* ===== Pure Node.js Muse Native Protocol Client (Noise_XX_25519_AESGCM_SHA256 + Protobuf RPC) =====
 * Ported from DieHao (ldjx7/multi-agent-account-manager) protocol_muse.rs:
 *   1. Gateway credentials: /api/hatch/vm/wake -> /api/hatch/lease-vm -> /api/hatch/token
 *   2. WebSocket over optional HTTP proxy CONNECT tunnel -> wss://<gateway>/v1/noise
 *   3. Noise_XX_25519_AESGCM_SHA256 3-message handshake (built-in Node.js crypto)
 *   4. Chunked Protobuf RPC over Noise transport:
 *        - GET  /chat/history?limit=25
 *        - POST /chat/subscribe  {"delta_stream":true}
 *        - POST /chat/stream     {"items":[{"type":"text","text":...}],"node_id":...,"capabilities":{}}
 */
const crypto = require('crypto');
const http = require('http');
const tls = require('tls');
const net = require('net');
const { URL } = require('url');
const WebSocket = require('ws');
const { net: electronNet } = require('electron');

const MUSE_ORIGIN = 'https://muse.ai';
const DEFAULT_NOISE_WS = 'wss://hatch.metaaivm.com/v1/noise';
const NOISE_PROTOCOL_NAME = 'Noise_XX_25519_AESGCM_SHA256';
const MAX_NOISE_CHUNK = 60000;
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

// ===== 1. Pure Node.js Noise_XX_25519_AESGCM_SHA256 =====
function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest();
}
function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}
function hkdf2(chainingKey, ikm) {
  const tempKey = hmacSha256(chainingKey, ikm);
  const out1 = hmacSha256(tempKey, Buffer.from([0x01]));
  const out2 = hmacSha256(tempKey, Buffer.concat([out1, Buffer.from([0x02])]));
  return [out1, out2];
}
function genX25519() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const pubRaw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  return { publicKey, privateKey, pubRaw };
}
function dhX25519(privKeyObj, remotePubRaw32) {
  const pubKeyObj = crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, remotePubRaw32]),
    format: 'der',
    type: 'spki',
  });
  return crypto.diffieHellman({ privateKey: privKeyObj, publicKey: pubKeyObj });
}
function makeNoiseNonce(n) {
  const buf = Buffer.alloc(12);
  buf.writeBigUInt64BE(BigInt(n), 4);
  return buf;
}
function aeadEncrypt(key, n, ad, plaintext) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, makeNoiseNonce(n));
  if (ad && ad.length) cipher.setAAD(ad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([ct, tag]);
}
function aeadDecrypt(key, n, ad, ciphertextWithTag) {
  if (ciphertextWithTag.length < 16) throw new Error('Noise AEAD ciphertext too short');
  const ct = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16);
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, makeNoiseNonce(n));
  if (ad && ad.length) decipher.setAAD(ad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

class NoiseXXInitiator {
  constructor() {
    this.h = Buffer.alloc(32);
    Buffer.from(NOISE_PROTOCOL_NAME, 'ascii').copy(this.h);
    this.ck = Buffer.from(this.h);
    this.k = null;
    this.n = 0;
    this.mixHash(Buffer.alloc(0)); // empty prologue
    this.s = genX25519();
    this.e = null;
    this.re = null;
    this.rs = null;
  }
  mixHash(data) {
    this.h = sha256(Buffer.concat([this.h, data]));
  }
  mixKey(ikm) {
    const [ck, k] = hkdf2(this.ck, ikm);
    this.ck = ck;
    this.k = k;
    this.n = 0;
  }
  encryptAndHash(pt) {
    const out = this.k ? aeadEncrypt(this.k, this.n++, this.h, pt) : pt;
    this.mixHash(out);
    return out;
  }
  decryptAndHash(ct) {
    const out = this.k ? aeadDecrypt(this.k, this.n++, this.h, ct) : ct;
    this.mixHash(ct);
    return out;
  }
  // Msg 1: -> e
  writeMessage1(payload = Buffer.alloc(0)) {
    this.e = genX25519();
    this.mixHash(this.e.pubRaw);
    const encPayload = this.encryptAndHash(payload);
    return Buffer.concat([this.e.pubRaw, encPayload]);
  }
  // Msg 2: <- e, ee, s, es
  readMessage2(msg) {
    if (msg.length < 32 + 48 + 16) throw new Error(`Noise Msg2 too short (${msg.length})`);
    let pos = 0;
    this.re = msg.subarray(pos, pos + 32); pos += 32;
    this.mixHash(this.re);
    this.mixKey(dhX25519(this.e.privateKey, this.re));
    const encRs = msg.subarray(pos, pos + 48); pos += 48;
    this.rs = this.decryptAndHash(encRs);
    this.mixKey(dhX25519(this.e.privateKey, this.rs));
    const payload = this.decryptAndHash(msg.subarray(pos));
    return payload;
  }
  // Msg 3: -> s, se  => returns { msg3, sendKey, recvKey }
  writeMessage3(payload = Buffer.alloc(0)) {
    const encS = this.encryptAndHash(this.s.pubRaw);
    this.mixKey(dhX25519(this.s.privateKey, this.re));
    const encPayload = this.encryptAndHash(payload);
    const [sendKey, recvKey] = hkdf2(this.ck, Buffer.alloc(0));
    return { msg3: Buffer.concat([encS, encPayload]), sendKey, recvKey };
  }
}

// ===== 2. Minimal Protobuf Writer & Reader =====
function encodeVarint(val) {
  let v = BigInt(val);
  const out = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}
class PbWriter {
  constructor() { this.chunks = []; }
  uint(field, val) {
    this.chunks.push(encodeVarint((field << 3) | 0), encodeVarint(val));
    return this;
  }
  bool(field, val) { return this.uint(field, val ? 1 : 0); }
  bytes(field, buf) {
    const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    this.chunks.push(encodeVarint((field << 3) | 2), encodeVarint(b.length), b);
    return this;
  }
  string(field, str) { return this.bytes(field, Buffer.from(String(str), 'utf8')); }
  finish() { return Buffer.concat(this.chunks); }
}
function pbDecode(buf) {
  const out = [];
  let pos = 0;
  const readVarint = () => {
    let res = 0n, shift = 0n;
    while (pos < buf.length) {
      const b = buf[pos++];
      res |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return Number(res);
      shift += 7n;
    }
    throw new Error('pb: truncated varint');
  };
  while (pos < buf.length) {
    const key = readVarint();
    const field = key >>> 3;
    const wire = key & 7;
    if (field === 0) break;
    if (wire === 0) {
      out.push({ field, int: readVarint(), bytes: null });
    } else if (wire === 2) {
      const len = readVarint();
      out.push({ field, int: null, bytes: buf.subarray(pos, pos + len) });
      pos += len;
    } else if (wire === 1) { pos += 8; }
    else if (wire === 5) { pos += 4; }
    else break;
  }
  return out;
}
function pbGet(fields, n) { return fields.find((f) => f.field === n) || null; }

const https = require('https');

// ===== 3. Direct Node HTTPS JSON Helper (bypasses Electron net.request Cookie-header stripping!) =====
async function buildMuseCookieHeader(accountSession) {
  try {
    const all = await accountSession.cookies.get({});
    const museCookies = (all || []).filter((c) => /muse\.ai|meta\.ai/i.test(c.domain || ''));
    // Deduplicate by cookie name (prefer longest/latest value)
    const map = new Map();
    for (const c of museCookies) map.set(c.name, c.value);
    return Array.from(map.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  } catch {
    return '';
  }
}

function connectProxyTcpSocket(targetHost, targetPort, proxyUrlStr, timeoutMs = 14000) {
  return new Promise((resolve, reject) => {
    if (!proxyUrlStr || !/^https?:\/\//i.test(proxyUrlStr)) {
      const sock = net.connect({ host: targetHost, port: targetPort, timeout: timeoutMs }, () => resolve(sock));
      sock.once('error', reject);
      sock.once('timeout', () => { sock.destroy(); reject(new Error('TCP 直连超时')); });
      return;
    }
    const proxy = new URL(proxyUrlStr);
    const connectHeaders = { Host: `${targetHost}:${targetPort}` };
    if (proxy.username || proxy.password) {
      const auth = Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64');
      connectHeaders['Proxy-Authorization'] = `Basic ${auth}`;
    }
    const req = http.request({
      host: proxy.hostname,
      port: Number(proxy.port) || 8080,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: connectHeaders,
      timeout: timeoutMs,
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error(`代理 CONNECT 失败: HTTP ${res.statusCode}`));
      }
      resolve(socket);
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('代理隧道超时')); });
    req.on('error', reject);
    req.end();
  });
}

async function resolveEffectiveProxy(accountSession, explicitProxy) {
  if (explicitProxy && /^https?:\/\//i.test(explicitProxy)) return explicitProxy;
  try {
    const res = await accountSession.resolveProxy('https://muse.ai');
    // Format: "PROXY 127.0.0.1:1080; DIRECT" or "HTTPS ..."
    const m = String(res || '').match(/PROXY\s+([^\s;]+)/i);
    if (m && m[1]) return `http://${m[1]}`;
  } catch {}
  return explicitProxy || '';
}

async function sessionPostJson(accountSession, urlStr, bodyObj, proxyUrlStr = '', timeoutMs = 15000) {
  // Electron 35 native session.fetch: uses real Chromium BoringSSL TLS + partition Cookie jar + account proxy!
  if (typeof accountSession.fetch === 'function') {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await accountSession.fetch(urlStr, {
        method: 'POST',
        credentials: 'include',
        signal: ctrl.signal,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Origin: MUSE_ORIGIN,
          Referer: `${MUSE_ORIGIN}/`,
        },
        body: JSON.stringify(bodyObj || {}),
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { status: res.status, text, json };
    } finally {
      clearTimeout(timer);
    }
  }
  // Fallback for older Electron (clean single-layer TLS via https.Agent)
  const cookieHeader = await buildMuseCookieHeader(accountSession);
  if (!cookieHeader) {
    return { status: 401, text: 'NO_COOKIES_IN_PARTITION', json: null, cookieCount: 0 };
  }
  const effProxy = await resolveEffectiveProxy(accountSession, proxyUrlStr);
  const u = new URL(urlStr);
  const bodyStr = JSON.stringify(bodyObj || {});
  const rawSock = await connectProxyTcpSocket(u.hostname, Number(u.port) || 443, effProxy, timeoutMs);
  const agent = new https.Agent({ keepAlive: false });
  agent.createConnection = (_opts, cb) => {
    const s = tls.connect({ socket: rawSock, servername: u.hostname }, () => cb && cb(null, s));
    return s;
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks = [];
    const finish = (fn, val) => { if (!settled) { settled = true; clearTimeout(timer); fn(val); } };
    const timer = setTimeout(() => { try { rawSock.destroy(); } catch {} finish(reject, new Error('HTTPS 超时')); }, timeoutMs);
    const req = https.request({
      hostname: u.hostname,
      port: Number(u.port) || 443,
      path: u.pathname + u.search,
      method: 'POST',
      agent,
      headers: {
        Host: u.host,
        Cookie: cookieHeader,
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr),
        Origin: MUSE_ORIGIN,
        Referer: `${MUSE_ORIGIN}/`,
        'sec-ch-ua': '"Chromium";v="136", "Google Chrome";v="136", "Not.A/Brand";v="99"',
        'sec-ch-ua-mobile': '?0',
        'sec-ch-ua-platform': '"Windows"',
        'sec-fetch-dest': 'empty',
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-origin',
      },
    }, (res) => {
      res.on('data', (c) => chunks.push(c));
      res.on('error', (e) => finish(reject, e));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        finish(resolve, { status: res.statusCode, text, json });
      });
    });
    req.on('error', (e) => finish(reject, e));
    req.write(bodyStr);
    req.end();
  });
}

function resolveNoiseWsUrl(gatewayUrl) {
  const trimmed = String(gatewayUrl || '').trim();
  if (trimmed) {
    const norm = /^wss?:\/\//i.test(trimmed) ? trimmed
      : trimmed.startsWith('https://') ? `wss://${trimmed.slice(8)}`
      : trimmed.startsWith('http://') ? `ws://${trimmed.slice(7)}`
      : trimmed.includes('.') ? `wss://${trimmed}` : '';
    if (norm) {
      try {
        const u = new URL(norm);
        const low = u.hostname.toLowerCase();
        if (low === 'hatch.metaaivm.com' || low.endsWith('.metaaivm.com') || low.endsWith('.muse.ai') || low.endsWith('.meta.ai')) {
          if (!u.pathname.replace(/\/+$/, '').endsWith('/v1/noise')) u.pathname = '/v1/noise';
          u.search = '';
          return u;
        }
      } catch {}
    }
  }
  return new URL(DEFAULT_NOISE_WS);
}

async function fetchGatewayCreds(accountSession, proxyUrlStr = '') {
  // 1) Wake & lease VM
  let leased = null;
  for (let round = 0; round < 6; round++) {
    if (round % 2 === 0) {
      await sessionPostJson(accountSession, `${MUSE_ORIGIN}/api/hatch/vm/wake`, { retry_count: round }, proxyUrlStr, 5000).catch(() => {});
    }
    for (const vmType of ['standard', 'hatch_vm']) {
      try {
        const r = await sessionPostJson(accountSession, `${MUSE_ORIGIN}/api/hatch/lease-vm`, { vmType }, proxyUrlStr, 12000);
        if (r.status === 401) throw new Error(`Muse 未登录(401: ${r.text.slice(0, 60)})`);
        if (r.status === 403) {
          const looksWaf = /<html|cloudflare|just a moment/i.test(r.text || '');
          throw new Error(looksWaf ? '节点触发站点风控(403)，请换代理节点' : `Muse 登录已过期(403)`);
        }
        const v = r.json;
        if (v && v.status === 'assigned' && v.gatewayUrl && (v.vmId || v.vmName)) {
          leased = { vmId: v.vmId || v.vmName, vmName: v.vmName || v.vmId, gatewayUrl: v.gatewayUrl };
          break;
        }
      } catch (e) {
        if (/过期|未登录|风控/.test(e.message)) throw e;
      }
    }
    if (leased) break;
    await new Promise((r) => setTimeout(r, 1500));
  }
  if (!leased) throw new Error('Muse 云端 VM 唤醒超时，请检查代理是否畅通');

  // 2) Fetch gateway auth token
  const tokRes = await sessionPostJson(accountSession, `${MUSE_ORIGIN}/api/hatch/token`, {
    vmAddress: leased.gatewayUrl,
    vmName: leased.vmName,
  }, proxyUrlStr, 15000);
  if (tokRes.status === 401 || tokRes.status === 403) throw new Error(`Muse token 鉴权失败(${tokRes.status})`);
  const authToken = tokRes.json?.token;
  if (!authToken) throw new Error('获取 Muse 网关 token 失败');

  let notaryToken = tokRes.json?.notary_token || null;
  if (!notaryToken) {
    try {
      const nr = await sessionPostJson(accountSession, `${MUSE_ORIGIN}/api/hatch/noise-notary-token`, {
        vmAddress: leased.gatewayUrl,
        vmName: leased.vmName,
      }, proxyUrlStr, 8000);
      notaryToken = nr.json?.notary_token || nr.json?.token || null;
    } catch {}
  }
  return { ...leased, authToken, notaryToken };
}

// ===== 4. Proxied WebSocket Connector (supports direct + HTTP proxy CONNECT) =====
function openProxiedWebSocket(wsUrlStr, proxyUrlStr, timeoutMs = 14000) {
  return new Promise((resolve, reject) => {
    const target = new URL(wsUrlStr);
    const targetHost = target.hostname;
    const targetPort = Number(target.port) || (target.protocol === 'wss:' ? 443 : 80);

    if (!proxyUrlStr || !/^https?:\/\//i.test(proxyUrlStr)) {
      const ws = new WebSocket(wsUrlStr, { handshakeTimeout: timeoutMs });
      ws.once('open', () => resolve(ws));
      ws.once('error', reject);
      return;
    }

    const proxy = new URL(proxyUrlStr);
    const connectHeaders = { Host: `${targetHost}:${targetPort}` };
    if (proxy.username || proxy.password) {
      const auth = Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64');
      connectHeaders['Proxy-Authorization'] = `Basic ${auth}`;
    }
    const req = http.request({
      host: proxy.hostname,
      port: Number(proxy.port) || 8080,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: connectHeaders,
      timeout: timeoutMs,
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return reject(new Error(`代理 CONNECT 失败: HTTP ${res.statusCode}`));
      }
      const agent = target.protocol === 'wss:'
        ? new https.Agent({ keepAlive: false })
        : new http.Agent({ keepAlive: false });
      agent.createConnection = (_opts, cb) => {
        if (target.protocol !== 'wss:') {
          if (cb) cb(null, socket);
          return socket;
        }
        const s = tls.connect({ socket, servername: targetHost }, () => cb && cb(null, s));
        s.once('error', (err) => { try { s.destroy(); } catch {} if (cb) cb(err); });
        return s;
      };
      const ws = new WebSocket(wsUrlStr, { agent, handshakeTimeout: timeoutMs });
      ws.once('open', () => resolve(ws));
      ws.once('error', reject);
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('代理隧道超时')); });
    req.on('error', reject);
    req.end();
  });
}

// ===== 5. Muse Noise Connection (Unary RPC + Stream Subscribe) =====
class MuseNoiseClient {
  constructor(ws, sendKey, recvKey) {
    this.ws = ws;
    this.sendKey = sendKey;
    this.recvKey = recvKey;
    this.sendNonce = 0;
    this.recvNonce = 0;
    this.nextStreamId = 2;
    this.assemblies = new Map();
    this.streamWaiters = new Map(); // streamId -> { chunks: Buffer[], status, resolve, reject, onChunk }
    this.onSubLine = null; // live stream-1 delta_stream callback
    this.subLineBuf = '';
    this.closed = false;

    this.ws.on('message', (data, isBinary) => {
      if (!isBinary) return;
      this._handleIncoming(Buffer.isBuffer(data) ? data : Buffer.from(data));
    });
    this.ws.on('close', () => {
      this.closed = true;
      for (const [, w] of this.streamWaiters) w.reject(new Error('Muse Noise 连接已关闭'));
      this.streamWaiters.clear();
    });
    this.ws.on('error', () => { this.closed = true; });
  }

  _handleIncoming(rawWs) {
    try {
      const plain = aeadDecrypt(this.recvKey, this.recvNonce++, Buffer.alloc(0), rawWs);
      const nf = pbDecode(plain);
      const chunkId = pbGet(nf, 1)?.int || 0;
      const idx = pbGet(nf, 2)?.int || 0;
      const total = pbGet(nf, 3)?.int || 1;
      const part = pbGet(nf, 4)?.bytes || Buffer.alloc(0);

      let whole = part;
      if (total > 1) {
        let map = this.assemblies.get(chunkId);
        if (!map) { map = new Map(); this.assemblies.set(chunkId, map); }
        map.set(idx, part);
        if (map.size < total) return;
        const parts = [];
        for (let i = 0; i < total; i++) if (map.has(i)) parts.push(map.get(i));
        this.assemblies.delete(chunkId);
        whole = Buffer.concat(parts);
      }

      const sr = pbDecode(whole);
      const sfBytes = pbGet(sr, 1)?.bytes;
      if (!sfBytes) return;
      const sf = pbDecode(sfBytes);
      const streamId = pbGet(sf, 1)?.int || 0;
      const rBytes = pbGet(sf, 3)?.bytes;
      const bcBytes = pbGet(sf, 4)?.bytes;
      const rstBytes = pbGet(sf, 5)?.bytes;

      // Live stream-1 (/chat/subscribe) delta_stream push!
      if (streamId === 1 && (rBytes || bcBytes)) {
        const chunk = rBytes ? (pbGet(pbDecode(rBytes), 3)?.bytes || Buffer.alloc(0))
          : (pbGet(pbDecode(bcBytes), 1)?.bytes || Buffer.alloc(0));
        if (chunk.length && this.onSubLine) {
          this.subLineBuf += chunk.toString('utf8');
          const lines = this.subLineBuf.split(/\r?\n/);
          this.subLineBuf = lines.pop() || '';
          for (const rawLine of lines) {
            const line = rawLine.replace(/^data:\s*/i, '').trim();
            if (line) { try { this.onSubLine(line); } catch {} }
          }
        }
        return;
      }

      const waiter = this.streamWaiters.get(streamId);
      if (!waiter) return;

      if (rBytes) {
        const rf = pbDecode(rBytes);
        waiter.status = pbGet(rf, 1)?.int || 200;
        const body = pbGet(rf, 3)?.bytes || Buffer.alloc(0);
        const endBody = (pbGet(rf, 4)?.int || 0) !== 0;
        if (body.length) {
          waiter.chunks.push(body);
          if (waiter.onChunk) waiter.onChunk(body);
        }
        if (endBody) {
          this.streamWaiters.delete(streamId);
          waiter.resolve({ status: waiter.status, body: Buffer.concat(waiter.chunks) });
        }
      } else if (bcBytes) {
        const bf = pbDecode(bcBytes);
        const data = pbGet(bf, 1)?.bytes || Buffer.alloc(0);
        const endBody = (pbGet(bf, 2)?.int || 0) !== 0;
        if (data.length) {
          waiter.chunks.push(data);
          if (waiter.onChunk) waiter.onChunk(data);
        }
        if (endBody) {
          this.streamWaiters.delete(streamId);
          waiter.resolve({ status: waiter.status || 200, body: Buffer.concat(waiter.chunks) });
        }
      } else if (rstBytes) {
        const rst = pbDecode(rstBytes);
        const reason = pbGet(rst, 2)?.bytes?.toString('utf8') || 'stream reset';
        this.streamWaiters.delete(streamId);
        waiter.reject(new Error(`Muse stream reset: ${reason}`));
      }
    } catch {}
  }

  sendRawRequest(streamId, service, verb, reqPath, bodyBuf = Buffer.alloc(0)) {
    const app = new PbWriter()
      .string(1, verb)
      .string(2, reqPath)
      .bytes(3, new PbWriter().string(1, 'Accept-Encoding').string(2, 'identity').finish());
    if (verb !== 'GET' || bodyBuf.length) {
      app.bytes(3, new PbWriter().string(1, 'content-type').string(2, 'application/json').finish());
    }
    if (bodyBuf.length) app.bytes(4, bodyBuf);
    const appBytes = app.bool(5, true).finish();
    const serviceFrame = new PbWriter().uint(1, streamId).bytes(2, appBytes).finish();
    const srWriter = new PbWriter();
    if (service !== 0) srWriter.uint(1, service);
    const serviceReq = srWriter.bytes(2, serviceFrame).finish();

    const total = Math.max(1, Math.ceil(serviceReq.length / MAX_NOISE_CHUNK));
    const chunkId = crypto.randomInt(1, 2147483647);
    for (let i = 0; i < total; i++) {
      const slice = serviceReq.subarray(i * MAX_NOISE_CHUNK, (i + 1) * MAX_NOISE_CHUNK);
      const plain = new PbWriter().uint(1, chunkId).uint(2, i).uint(3, total).bytes(4, slice).finish();
      const ct = aeadEncrypt(this.sendKey, this.sendNonce++, Buffer.alloc(0), plain);
      this.ws.send(ct, { binary: true });
    }
  }

  unaryRaw(verb, reqPath, bodyBuf = Buffer.alloc(0), timeoutMs = 25000) {
    const streamId = this.nextStreamId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.streamWaiters.delete(streamId);
        reject(new Error(`Muse RPC 超时: ${reqPath}`));
      }, timeoutMs);
      this.streamWaiters.set(streamId, {
        chunks: [],
        status: 200,
        resolve: ({ status, body }) => { clearTimeout(timer); resolve({ status, body }); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      try {
        this.sendRawRequest(streamId, 0, verb, reqPath, bodyBuf);
      } catch (e) {
        clearTimeout(timer);
        this.streamWaiters.delete(streamId);
        reject(e);
      }
    });
  }

  unaryJson(verb, reqPath, bodyObj = null, timeoutMs = 15000) {
    const streamId = this.nextStreamId++;
    const bodyBuf = bodyObj ? Buffer.from(JSON.stringify(bodyObj), 'utf8') : Buffer.alloc(0);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.streamWaiters.delete(streamId);
        reject(new Error(`Muse RPC 超时: ${reqPath}`));
      }, timeoutMs);
      this.streamWaiters.set(streamId, {
        chunks: [],
        status: 200,
        resolve: ({ status, body }) => {
          clearTimeout(timer);
          const text = body.toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({ status, text, json });
        },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      try {
        this.sendRawRequest(streamId, 0, verb, reqPath, bodyBuf);
      } catch (e) {
        clearTimeout(timer);
        this.streamWaiters.delete(streamId);
        reject(e);
      }
    });
  }

  close() {
    this.closed = true;
    try { this.ws.close(); } catch {}
  }
}

async function connectNoiseClient(accountSession, proxyUrlStr) {
  const effProxy = await resolveEffectiveProxy(accountSession, proxyUrlStr);
  const creds = await fetchGatewayCreds(accountSession, effProxy);

  // Try DEFAULT_NOISE_WS (hatch.metaaivm.com) first — regional subdomains like us-east.metaaivm.com drop TLS on proxy tunnels!
  const candidateUrls = [new URL(DEFAULT_NOISE_WS)];
  const gwUrl = resolveNoiseWsUrl(creds.gatewayUrl);
  if (gwUrl.hostname !== candidateUrls[0].hostname) candidateUrls.push(gwUrl);

  let ws = null;
  let lastErr = null;
  for (const baseUrl of candidateUrls) {
    const wsUrl = new URL(baseUrl.toString());
    wsUrl.searchParams.set('vm_id', creds.vmId);
    wsUrl.searchParams.set('auth_token', creds.authToken);
    if (creds.notaryToken) wsUrl.searchParams.set('notary_token', creds.notaryToken);
    wsUrl.searchParams.set('app_id', 'hatch-web');
    wsUrl.searchParams.set('request_id', crypto.randomUUID());
    try {
      ws = await openProxiedWebSocket(wsUrl.toString(), effProxy, 15000);
      break;
    } catch (e) {
      lastErr = e;
    }
  }
  if (!ws) throw (lastErr || new Error('Muse Noise WS 连接失败'));
  const hs = new NoiseXXInitiator();

  // Send Msg 1 (-> e)
  const msg1 = hs.writeMessage1();
  ws.send(msg1, { binary: true });

  // Wait for Msg 2 (<- e, ee, s, es)
  const msg2 = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Noise Msg2 握手超时')), 14000);
    const onMsg = (data, isBinary) => {
      if (!isBinary) return;
      clearTimeout(timer);
      ws.off('message', onMsg);
      resolve(Buffer.isBuffer(data) ? data : Buffer.from(data));
    };
    ws.on('message', onMsg);
    ws.once('close', () => { clearTimeout(timer); reject(new Error('Noise Msg2 连接提前关闭')); });
    ws.once('error', (e) => { clearTimeout(timer); reject(e); });
  });

  hs.readMessage2(msg2);
  const { msg3, sendKey, recvKey } = hs.writeMessage3();
  ws.send(msg3, { binary: true });

  return new MuseNoiseClient(ws, sendKey, recvKey);
}

// Per-account connection pool + anti-storm backoff on auth/WAF failure (DieHao v0.9.15 style)
const connPool = new Map(); // accountId -> { client, expiresAt }
const authBackoffMap = new Map(); // accountId -> { until, error }

async function getOrConnectNoise(accountId, accountSession, proxyUrlStr, forceRefresh = false) {
  const bo = authBackoffMap.get(accountId);
  if (!forceRefresh && bo && Date.now() < bo.until) {
    throw new Error(bo.error);
  }
  const cached = connPool.get(accountId);
  if (!forceRefresh && cached && !cached.client.closed && Date.now() < cached.expiresAt) {
    return cached.client;
  }
  if (cached) { cached.client.close(); connPool.delete(accountId); }
  try {
    const client = await connectNoiseClient(accountSession, proxyUrlStr);
    authBackoffMap.delete(accountId);
    connPool.set(accountId, { client, expiresAt: Date.now() + 220000 });
    return client;
  } catch (err) {
    const msg = err?.message || String(err);
    if (/401|403|过期|未登录|风控/.test(msg)) {
      authBackoffMap.set(accountId, { until: Date.now() + 25000, error: msg });
    }
    throw err;
  }
}

const mediaDataUrlCache = new Map(); // accountId::path -> dataUrl

function detectMimeFromMagic(buf, fallbackPath = '') {
  if (buf && buf.length >= 12) {
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'image/webp';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
    if (buf.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
  }
  const low = String(fallbackPath || '').toLowerCase();
  if (low.endsWith('.webp')) return 'image/webp';
  if (low.endsWith('.png')) return 'image/png';
  if (low.endsWith('.jpg') || low.endsWith('.jpeg')) return 'image/jpeg';
  if (low.endsWith('.mp4')) return 'video/mp4';
  if (low.endsWith('.webm')) return 'video/webm';
  return 'image/png';
}

async function fetchDaemonFileDataUrl(accountId, client, rawPath) {
  const clean = String(rawPath || '').replace(/^\/+/, '').trim();
  if (!clean) return null;
  const cacheKey = `${accountId}::${clean}`;
  if (mediaDataUrlCache.has(cacheKey)) return mediaDataUrlCache.get(cacheKey);
  const cands = [clean];
  if (!clean.startsWith('workspace/')) cands.push(`workspace/${clean}`);
  else cands.push(clean.slice('workspace/'.length));

  for (const rel of cands) {
    const encoded = rel.split('/').filter(Boolean).map(encodeURIComponent).join('/');
    if (!encoded) continue;
    try {
      const { status, body } = await client.unaryRaw('GET', `/fs/raw/${encoded}`, Buffer.alloc(0), 22000);
      if (status >= 200 && status < 300 && body && body.length > 64 && body.length <= 15 * 1024 * 1024) {
        const mime = detectMimeFromMagic(body, rel);
        const dataUrl = `data:${mime};base64,${body.toString('base64')}`;
        mediaDataUrlCache.set(cacheKey, dataUrl);
        if (mediaDataUrlCache.size > 120) {
          const firstKey = mediaDataUrlCache.keys().next().value;
          mediaDataUrlCache.delete(firstKey);
        }
        return dataUrl;
      }
    } catch {}
  }
  return null;
}

function collectMediaUrlsDeep(node, imgs, vids, vmPaths, depth = 0) {
  if (!node || depth > 7) return;
  if (typeof node === 'string') {
    const matches = node.match(/https?:\/\/[^\s"'<>)]+/g) || [];
    for (const u of matches) {
      if (/\.(mp4|webm|mov)(\?|$)/i.test(u)) { if (!vids.includes(u)) vids.push(u); }
      else if (/\.(png|jpe?g|webp|gif)(\?|$)|\/media\/raw\/|media_grant=/i.test(u)) { if (!imgs.includes(u)) imgs.push(u); }
    }
    // Also detect VM daemon relative paths (e.g. workspace/media-generation-xxx.webp or [media:...])
    const relMatches = node.match(/(?:workspace\/)?[a-zA-Z0-9._\-\/]+\.(?:webp|png|jpe?g|gif|mp4|webm)/gi) || [];
    for (const rp of relMatches) {
      if (!/^https?:/i.test(rp) && !vmPaths.includes(rp)) vmPaths.push(rp);
    }
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectMediaUrlsDeep(item, imgs, vids, vmPaths, depth + 1);
    return;
  }
  if (typeof node === 'object') {
    for (const v of Object.values(node)) collectMediaUrlsDeep(v, imgs, vids, vmPaths, depth + 1);
  }
}

function normalizeHistoryMessages(histJson) {
  const list = Array.isArray(histJson) ? histJson
    : Array.isArray(histJson?.messages) ? histJson.messages
    : Array.isArray(histJson?.result?.messages) ? histJson.result.messages
    : Array.isArray(histJson?.result) ? histJson.result
    : Array.isArray(histJson?.data) ? histJson.data : [];

  const out = [];
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    const roleRaw = String(m.role || m.author || m.sender || '').toLowerCase();
    const role = /user|human|self/.test(roleRaw) ? 'user' : 'bot';
    const texts = [];
    const imgs = [];
    const vids = [];
    const vmPaths = [];
    if (typeof m.text === 'string' && m.text.trim()) texts.push(m.text.trim());
    if (typeof m.content === 'string' && m.content.trim()) texts.push(m.content.trim());
    const items = Array.isArray(m.items) ? m.items : (Array.isArray(m.content) ? m.content : []);
    for (const it of items) {
      if (!it || typeof it !== 'object') continue;
      if (typeof it.text === 'string' && it.text.trim()) texts.push(it.text.trim());
    }
    collectMediaUrlsDeep(m, imgs, vids, vmPaths, 0);
    const text = texts.join('\n').trim();
    if (text || imgs.length || vids.length || vmPaths.length) {
      out.push({ role, text, imgs: imgs.slice(0, 4), vids: vids.slice(0, 2), vmPaths: vmPaths.slice(0, 4) });
    }
  }
  return out;
}

async function fetchMuseHistoryDirect(accountId, accountSession, proxyUrlStr, limit = 25, onSubLine = null) {
  const client = await getOrConnectNoise(accountId, accountSession, proxyUrlStr);
  if (onSubLine) client.onSubLine = onSubLine;
  const res = await client.unaryJson('GET', `/chat/history?limit=${limit}`, null, 14000);
  const messages = normalizeHistoryMessages(res.json);
  // Resolve VM daemon media paths (workspace/...webp|png|mp4) directly over Noise /fs/raw/!
  const recent = messages.slice(-6);
  for (const m of recent) {
    if (!m.vmPaths || !m.vmPaths.length) continue;
    for (const vp of m.vmPaths.slice(0, 2)) {
      const dataUrl = await fetchDaemonFileDataUrl(accountId, client, vp);
      if (dataUrl) {
        if (/\.(mp4|webm)$/i.test(vp)) m.vids.push(dataUrl);
        else m.imgs.push({ preview: dataUrl, rawUrl: dataUrl, name: vp.split('/').pop() });
      }
    }
  }
  return { ok: true, status: res.status, messages };
}

async function sendMusePromptDirect(accountId, accountSession, proxyUrlStr, promptText, onSubLine = null) {
  let client;
  try {
    client = await getOrConnectNoise(accountId, accountSession, proxyUrlStr);
  } catch (e) {
    client = await getOrConnectNoise(accountId, accountSession, proxyUrlStr, true);
  }
  if (onSubLine) client.onSubLine = onSubLine;
  const promptTrim = String(promptText || '').trim();
  if (!promptTrim) throw new Error('发送内容为空');
  const nodeId = crypto.randomUUID();
  const body = {
    items: [{ type: 'text', text: promptTrim }],
    node_id: nodeId,
    capabilities: {},
  };
  try { client.sendRawRequest(1, 0, 'POST', '/chat/subscribe', Buffer.from('{"delta_stream":true}')); } catch {}
  const sendRes = await client.unaryJson('POST', '/chat/stream', body, 18000);
  if (sendRes.status >= 400) {
    throw new Error(`Muse 协议发送被拒 (HTTP ${sendRes.status}): ${sendRes.text.slice(0, 120)}`);
  }
  return { ok: true, nodeId, status: sendRes.status };
}

module.exports = {
  NoiseXXInitiator,
  fetchMuseHistoryDirect,
  sendMusePromptDirect,
};
