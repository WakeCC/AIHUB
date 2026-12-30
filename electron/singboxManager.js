const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

let singboxProc = null;
let lastConfigHash = '';

const PROBE_URLS = [
  'http://www.gstatic.com/generate_204',
  'http://cp.cloudflare.com/generate_204',
  'https://cp.cloudflare.com/generate_204',
];

function findSingboxBin() {
  const candidates = [
    path.join(process.resourcesPath || '', 'bin', 'sing-box.exe'),
    path.join(__dirname, '..', 'bin', 'sing-box.exe'),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return null;
}

function detectPhysicalInterfaceName() {
  try {
    const ifaces = os.networkInterfaces();
    const virtualRe = /clash|meta|mihomo|sing|tun|tap|tailscale|wireguard|zerotier|vethernet|wsl|vmware|virtualbox|hyper-v|loopback/i;
    for (const [name, addrs] of Object.entries(ifaces)) {
      if (!addrs || virtualRe.test(name)) continue;
      const ipv4 = addrs.find((a) => a.family === 'IPv4' && !a.internal && a.address && !a.address.startsWith('169.254.'));
      if (ipv4) return name;
    }
  } catch {}
  return '';
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => { srv.close(() => resolve(true)); });
    srv.listen(port, '127.0.0.1');
  });
}

function allocateFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function waitPortReady(port, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      if (Date.now() > deadline) return resolve(false);
      const sock = net.createConnection({ host: '127.0.0.1', port });
      sock.setTimeout(300);
      sock.once('connect', () => { sock.destroy(); resolve(true); });
      sock.once('error', () => { sock.destroy(); setTimeout(attempt, 80); });
      sock.once('timeout', () => { sock.destroy(); setTimeout(attempt, 80); });
    };
    attempt();
  });
}

function decodeBase64Flexible(str) {
  let s = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64').toString('utf8');
}

function parseNodeToOutbound(node, tag) {
  const uri = String(node.uri || '').trim();
  const proto = String(node.protocol || '').toUpperCase();

  // 1. Direct structured Clash YAML fields (SS / ShadowTLS+SS / VLESS+Reality / Trojan / VMess)
  if (proto === 'SS' && node.server && node.port && node.cipher && node.password) {
    if (String(node.plugin || '').toLowerCase() === 'shadow-tls' && node.pluginOpts) {
      const stlsTag = `${tag}_stls`;
      return [
        {
          type: 'shadowtls',
          tag: stlsTag,
          server: String(node.server),
          server_port: Number(node.port),
          version: Number(node.pluginOpts.version) || 3,
          password: String(node.pluginOpts.password || ''),
          tls: {
            enabled: true,
            server_name: String(node.pluginOpts.host || node.server),
          },
        },
        {
          type: 'shadowsocks',
          tag,
          method: String(node.cipher),
          password: String(node.password),
          detour: stlsTag,
        },
      ];
    }
    return {
      type: 'shadowsocks',
      tag,
      server: String(node.server),
      server_port: Number(node.port),
      method: String(node.cipher),
      password: String(node.password),
    };
  }
  if (proto === 'TROJAN' && node.server && node.port && node.password) {
    return {
      type: 'trojan',
      tag,
      server: String(node.server),
      server_port: Number(node.port),
      password: String(node.password),
      tls: { enabled: true, server_name: String(node.servername || node.server), insecure: true },
    };
  }
  if (proto === 'VLESS' && node.server && node.port && node.uuid) {
    const out = {
      type: 'vless',
      tag,
      server: String(node.server),
      server_port: Number(node.port),
      uuid: String(node.uuid),
    };
    if (node.flow) out.flow = String(node.flow);
    if (node.packetEncoding) out.packet_encoding = String(node.packetEncoding);
    if (node.tls || node.publicKey || node.servername) {
      out.tls = {
        enabled: true,
        server_name: String(node.servername || node.server),
      };
      if (node.skipCertVerify) out.tls.insecure = true;
      if (node.fingerprint || node.publicKey) {
        out.tls.utls = { enabled: true, fingerprint: String(node.fingerprint || 'chrome') };
      }
      if (node.publicKey) {
        out.tls.reality = {
          enabled: true,
          public_key: String(node.publicKey),
          short_id: String(node.shortId || ''),
        };
      }
    }
    if (node.network === 'ws') {
      out.transport = {
        type: 'ws',
        path: String(node.wsPath || '/'),
        ...(node.wsHost ? { headers: { Host: String(node.wsHost) } } : {}),
      };
    } else if (node.network === 'grpc') {
      out.transport = {
        type: 'grpc',
        service_name: String(node.grpcServiceName || ''),
      };
    }
    return out;
  }
  if (proto === 'VMESS' && node.server && node.port && node.uuid) {
    return {
      type: 'vmess',
      tag,
      server: String(node.server),
      server_port: Number(node.port),
      uuid: String(node.uuid),
      security: node.cipher || 'auto',
      alter_id: 0,
    };
  }

  if (!uri) return null;

  // 2. URI fallbacks (ss://, trojan://, vmess://)
  if (proto === 'SS' || uri.startsWith('ss://')) {
    try {
      const noHash = uri.slice(5).split('#')[0];
      let method = '', password = '', server = '', port = 0;
      if (noHash.includes('@')) {
        const atIdx = noHash.lastIndexOf('@');
        const userPart = noHash.slice(0, atIdx);
        const hostPart = noHash.slice(atIdx + 1).split('?')[0].split('/')[0];
        const decodedUser = userPart.includes(':') ? userPart : decodeBase64Flexible(userPart);
        const colonIdx = decodedUser.indexOf(':');
        method = decodedUser.slice(0, colonIdx).trim();
        password = decodedUser.slice(colonIdx + 1);
        const lastColon = hostPart.lastIndexOf(':');
        server = hostPart.slice(0, lastColon).replace(/^\[|\]$/g, '');
        port = Number(hostPart.slice(lastColon + 1));
      } else {
        const decoded = decodeBase64Flexible(noHash.split('?')[0]);
        const atIdx = decoded.lastIndexOf('@');
        if (atIdx > 0) {
          const userPart = decoded.slice(0, atIdx);
          const hostPart = decoded.slice(atIdx + 1);
          const colonIdx = userPart.indexOf(':');
          method = userPart.slice(0, colonIdx).trim();
          password = userPart.slice(colonIdx + 1);
          const lastColon = hostPart.lastIndexOf(':');
          server = hostPart.slice(0, lastColon).replace(/^\[|\]$/g, '');
          port = Number(hostPart.slice(lastColon + 1));
        }
      }
      if (!server || !port || !method) return null;
      return { type: 'shadowsocks', tag, server, server_port: port, method, password };
    } catch {
      return null;
    }
  }
  if (proto === 'TROJAN' || uri.startsWith('trojan://')) {
    try {
      const u = new URL(uri);
      const server = u.hostname;
      const port = Number(u.port) || 443;
      const password = decodeURIComponent(u.username || '');
      if (!server || !password) return null;
      const sni = u.searchParams.get('sni') || u.searchParams.get('peer') || server;
      const insecure = u.searchParams.get('allowInsecure') === '1';
      return { type: 'trojan', tag, server, server_port: port, password, tls: { enabled: true, server_name: sni, insecure } };
    } catch {
      return null;
    }
  }
  if (proto === 'VMESS' || uri.startsWith('vmess://')) {
    try {
      const cfg = JSON.parse(decodeBase64Flexible(uri.slice(8)));
      if (!cfg.add || !cfg.port || !cfg.id) return null;
      const out = { type: 'vmess', tag, server: String(cfg.add), server_port: Number(cfg.port), uuid: String(cfg.id), security: cfg.scy || 'auto', alter_id: Number(cfg.aid || 0) };
      if (cfg.tls === 'tls') out.tls = { enabled: true, server_name: cfg.sni || cfg.host || cfg.add, insecure: true };
      if (cfg.net === 'ws') out.transport = { type: 'ws', path: cfg.path || '/', headers: cfg.host ? { Host: cfg.host } : {} };
      return out;
    } catch {
      return null;
    }
  }

  return null;
}

function decorateOutbounds(rawList, { physIface, defaultResolver, rotateMode }) {
  const arr = Array.isArray(rawList) ? rawList : [rawList];
  return arr.map((rawOb) => {
    const ob = { ...rawOb };
    if (!ob.detour) {
      ob.domain_resolver = defaultResolver;
      if (physIface) ob.bind_interface = physIface;
      if (rotateMode) ob.tcp_fast_open = false;
    }
    return ob;
  });
}

function checkConfigValid(bin, cfgObj, tempDir) {
  const tmpPath = path.join(tempDir, `sb-check-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`);
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(cfgObj), 'utf8');
    execFileSync(bin, ['check', '-c', tmpPath], { stdio: 'pipe', windowsHide: true });
    return true;
  } catch {
    return false;
  } finally {
    try { fs.unlinkSync(tmpPath); } catch {}
  }
}

function stopSingbox() {
  if (singboxProc && !singboxProc.killed) {
    try { singboxProc.kill(); } catch {}
  }
  singboxProc = null;
}

function buildDnsAndRoute({ physIface, enableIpv6, rules = [] }) {
  const strategy = enableIpv6 ? 'prefer_ipv4' : 'ipv4_only';
  const defaultResolver = { server: 'direct_dns', strategy };
  const dns = {
    servers: [{ tag: 'direct_dns', type: 'udp', server: '223.5.5.5' }],
    strategy,
  };
  const route = {
    rules,
    final: 'direct',
    default_domain_resolver: defaultResolver,
  };
  if (physIface) route.default_interface = physIface;
  else route.auto_detect_interface = true;
  return { dns, route, defaultResolver, strategy };
}

async function syncSingboxForPools(pools, dataDir) {
  const bin = findSingboxBin();
  if (!bin) return { ok: false, reason: 'sing-box.exe not found', count: 0 };

  stopSingbox();

  const candidates = [];
  const usedPorts = new Set();

  for (const pool of (pools || [])) {
    const basePort = Number(pool.basePort) || 45001;
    const subNodes = Array.isArray(pool.subNodes) ? pool.subNodes : [];
    subNodes.forEach((n, idx) => {
      if (n.enabled === false) return;
      if (n.directProxy) return;
      const port = basePort + idx;
      if (usedPorts.has(port)) return;
      const outTag = `out_${port}`;
      const ob = parseNodeToOutbound(n, outTag);
      if (!ob) return;
      usedPorts.add(port);
      candidates.push({ port, inTag: `in_${port}`, outTag, ob });
    });
  }

  const bypassTun = (pools || []).some((p) => p.bypassTun !== false);
  const enableIpv6 = (pools || []).some((p) => Boolean(p.enableIpv6));
  const rotateMode = (pools || []).some((p) => Boolean(p.rotateMode));
  const physIface = bypassTun ? detectPhysicalInterfaceName() : '';
  const { dns, route, defaultResolver } = buildDnsAndRoute({ physIface, enableIpv6 });

  const freeCandidates = [];
  await Promise.all(candidates.map(async (c) => {
    if (await isPortFree(c.port)) freeCandidates.push(c);
  }));

  if (!freeCandidates.length) {
    lastConfigHash = '';
    return { ok: true, count: 0 };
  }

  const workDir = dataDir || __dirname;
  const makeCfg = (items) => {
    const inbounds = [];
    const outbounds = [];
    const rules = [];
    for (const c of items) {
      inbounds.push({ type: 'mixed', tag: c.inTag, listen: '127.0.0.1', listen_port: c.port });
      outbounds.push(...decorateOutbounds(c.ob, { physIface, defaultResolver, rotateMode }));
      rules.push({ inbound: [c.inTag], outbound: c.outTag });
    }
    outbounds.push({ type: 'direct', tag: 'direct', domain_resolver: defaultResolver });
    return { log: { level: 'error' }, dns, inbounds, outbounds, route: { ...route, rules } };
  };

  // Pre-flight check & automatic bad-node isolation (Diehao pattern)
  let validItems = freeCandidates;
  let config = makeCfg(validItems);
  if (!checkConfigValid(bin, config, workDir)) {
    validItems = freeCandidates.filter((c) => checkConfigValid(bin, makeCfg([c]), workDir));
    if (!validItems.length) return { ok: true, count: 0 };
    config = makeCfg(validItems);
  }

  const jsonText = JSON.stringify(config, null, 2);
  if (jsonText === lastConfigHash && singboxProc && !singboxProc.killed) {
    return { ok: true, count: validItems.length, reused: true };
  }

  const cfgPath = path.join(workDir, 'singbox-pool.json');
  fs.writeFileSync(cfgPath, jsonText, 'utf8');
  lastConfigHash = jsonText;

  try {
    singboxProc = spawn(bin, ['run', '-c', cfgPath], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    singboxProc.on('exit', () => { singboxProc = null; });
    return { ok: true, count: validItems.length, cfgPath };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), count: 0 };
  }
}

function clashApiDelayOnce(clashPort, tag, targetUrl, timeoutMs = 3500) {
  return new Promise((resolve) => {
    const reqPath = `/proxies/${encodeURIComponent(tag)}/delay?url=${encodeURIComponent(targetUrl)}&timeout=${timeoutMs}`;
    let settled = false;
    const done = (ms) => { if (!settled) { settled = true; resolve(ms); } };
    const req = http.request({
      host: '127.0.0.1',
      port: clashPort,
      method: 'GET',
      path: reqPath,
      timeout: timeoutMs + 1200,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode !== 200) return done(-1);
        try {
          const parsed = JSON.parse(body);
          const d = Number(parsed?.delay);
          done(Number.isFinite(d) && d > 0 ? Math.round(d) : -1);
        } catch {
          done(-1);
        }
      });
    });
    req.on('timeout', () => { try { req.destroy(); } catch {} done(-1); });
    req.on('error', () => done(-1));
    req.end();
  });
}

// Diehao-style single-port clash_api streaming batch speed test (3-URL fallback, zero port collisions)
async function testNodesWithClashApi(nodes, { bypassTun = true, enableIpv6 = false, dataDir, onProgress } = {}) {
  const bin = findSingboxBin();
  if (!bin) return { ok: false, error: 'sing-box.exe not found', results: [] };

  const physIface = bypassTun ? detectPhysicalInterfaceName() : '';
  const { dns, route, defaultResolver } = buildDnsAndRoute({ physIface, enableIpv6 });
  const workDir = dataDir || os.tmpdir();

  const parsedEntries = [];
  const skippedResults = [];
  nodes.forEach((n, idx) => {
    const tag = `out_${idx}`;
    const ob = parseNodeToOutbound(n, tag);
    if (!ob) {
      skippedResults.push({ id: n.id, latencyMs: -1, localListening: true });
      return;
    }
    parsedEntries.push({ node: n, tag, ob });
  });

  if (!parsedEntries.length) {
    skippedResults.forEach((r, i) => onProgress && onProgress({ done: i + 1, total: nodes.length, result: r }));
    return { ok: true, results: skippedResults };
  }

  const clashPort = await allocateFreePort();
  const makeTestCfg = (items) => {
    const outbounds = [];
    for (const item of items) {
      outbounds.push(...decorateOutbounds(item.ob, { physIface, defaultResolver, rotateMode: false }));
    }
    outbounds.push({ type: 'direct', tag: 'direct', domain_resolver: defaultResolver });
    return {
      log: { level: 'error' },
      dns,
      inbounds: [],
      outbounds,
      route,
      experimental: { clash_api: { external_controller: `127.0.0.1:${clashPort}` } },
    };
  };

  let validEntries = parsedEntries;
  let cfgObj = makeTestCfg(validEntries);
  if (!checkConfigValid(bin, cfgObj, workDir)) {
    const kept = [];
    for (const item of parsedEntries) {
      if (checkConfigValid(bin, makeTestCfg([item]), workDir)) kept.push(item);
      else skippedResults.push({ id: item.node.id, latencyMs: -1, localListening: true });
    }
    validEntries = kept;
    if (!validEntries.length) {
      skippedResults.forEach((r, i) => onProgress && onProgress({ done: i + 1, total: nodes.length, result: r }));
      return { ok: true, results: skippedResults };
    }
    cfgObj = makeTestCfg(validEntries);
  }

  const cfgPath = path.join(workDir, `singbox-test-${Date.now()}.json`);
  fs.writeFileSync(cfgPath, JSON.stringify(cfgObj), 'utf8');
  let child = null;
  const results = [...skippedResults];
  let doneCount = 0;
  const emit = (r) => {
    doneCount++;
    if (onProgress) onProgress({ done: doneCount, total: nodes.length, result: r });
  };
  skippedResults.forEach(emit);

  try {
    child = spawn(bin, ['run', '-c', cfgPath], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const ready = await waitPortReady(clashPort, 3000);
    if (!ready) {
      for (const item of validEntries) {
        const r = { id: item.node.id, latencyMs: -1, localListening: true };
        results.push(r);
        emit(r);
      }
      return { ok: true, results };
    }

    // Concurrent worker pool (10 workers, 3-URL fallback matching Diehao)
    let cursor = 0;
    const concurrency = Math.min(10, validEntries.length);
    const workers = Array.from({ length: concurrency }, async () => {
      while (cursor < validEntries.length) {
        const item = validEntries[cursor++];
        let ms = -1;
        for (const probeUrl of PROBE_URLS) {
          ms = await clashApiDelayOnce(clashPort, item.tag, probeUrl, 3500);
          if (ms > 0) break;
        }
        const r = { id: item.node.id, latencyMs: ms, localListening: true };
        results.push(r);
        emit(r);
      }
    });
    await Promise.all(workers);
    return { ok: true, results };
  } finally {
    if (child && !child.killed) {
      try { child.kill(); } catch {}
    }
    try { fs.unlinkSync(cfgPath); } catch {}
  }
}

module.exports = { syncSingboxForPools, stopSingbox, testNodesWithClashApi };
