const crypto = require('crypto');
const net = require('net');
const { net: electronNet } = require('electron');

function inferRegionTz(name = '') {
  const s = String(name || '').toUpperCase();
  if (/美国|美西|洛杉矶|硅谷|西雅图|US|USA|LAX|SJC|SEA/.test(s)) return 'America/Los_Angeles';
  if (/纽约|美东|NYC|IAD|JFK/.test(s)) return 'America/New_York';
  if (/日本|东京|大阪|JP|JPN|NRT|TYO|KIX/.test(s)) return 'Asia/Tokyo';
  if (/新加坡|狮城|SG|SGP|SIN/.test(s)) return 'Asia/Singapore';
  if (/英国|伦敦|UK|GB|LON/.test(s)) return 'Europe/London';
  if (/香港|台湾|HK|TW|中国|CN/.test(s)) return 'Asia/Shanghai';
  return '';
}

function parseProxyUri(line) {
  const raw = String(line || '').trim();
  if (!raw || raw.startsWith('#')) return null;

  // VMess JSON base64
  if (raw.startsWith('vmess://')) {
    try {
      const json = JSON.parse(Buffer.from(raw.slice(8), 'base64').toString('utf-8'));
      const name = json.ps || `${json.add}:${json.port}`;
      return {
        id: `n_${crypto.createHash('sha1').update(`${name}|${json.add}|${json.port}`).digest('hex').slice(0, 12)}`,
        protocol: 'VMESS',
        name,
        server: String(json.add || ''),
        port: Number(json.port) || 443,
        uri: raw,
        directProxy: '',
        regionTz: inferRegionTz(name),
        enabled: true,
        latencyMs: null,
      };
    } catch { return null; }
  }

  // Standard URI: vless://, trojan://, ss://, hysteria2://, hy2://, http://, https://, socks5://
  const m = raw.match(/^(vless|trojan|ss|ssr|hysteria2|hy2|http|https|socks5|socks5h):\/\/(.+)$/i);
  if (m) {
    const proto = m[1].toUpperCase();
    try {
      const hashIdx = raw.indexOf('#');
      const name = hashIdx >= 0 ? decodeURIComponent(raw.slice(hashIdx + 1)) : '';
      const cleanRaw = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
      const u = new URL(cleanRaw.replace(/^(vless|trojan|ss|ssr|hysteria2|hy2):/i, 'http:'));
      const server = u.hostname || '';
      const port = Number(u.port) || (proto === 'HTTP' ? 80 : 443);
      const displayName = name || `${proto} ${server}:${port}`;
      const isDirect = /^(HTTP|HTTPS|SOCKS5|SOCKS5H)$/i.test(proto);
      return {
        id: `n_${crypto.createHash('sha1').update(`${displayName}|${server}|${port}`).digest('hex').slice(0, 12)}`,
        protocol: proto === 'SOCKS5H' ? 'SOCKS5' : proto,
        name: displayName,
        server,
        port,
        uri: raw,
        directProxy: isDirect ? cleanRaw : '',
        regionTz: inferRegionTz(displayName),
        enabled: true,
        latencyMs: null,
      };
    } catch { return null; }
  }

  // Plain host:port or host:port:user:pass
  const parts = raw.split(':');
  if (parts.length >= 2 && /^\d+$/.test(parts[1])) {
    const server = parts[0].trim();
    const port = Number(parts[1]);
    const auth = parts.length >= 4 ? `${encodeURIComponent(parts[2])}:${encodeURIComponent(parts[3])}@` : '';
    const directProxy = `http://${auth}${server}:${port}`;
    return {
      id: `n_${Buffer.from(directProxy).toString('hex').slice(0, 10)}`,
      protocol: 'HTTP',
      name: `${server}:${port}`,
      server,
      port,
      uri: directProxy,
      directProxy,
      regionTz: inferRegionTz(raw),
      enabled: true,
      latencyMs: null,
    };
  }
  return null;
}

function parseClashYamlProxies(text) {
  const nodes = [];
  const lines = text.split(/\r?\n/);
  let inProxies = false;
  let cur = null;
  const flush = () => {
    if (cur && cur.server && cur.port) {
      const proto = String(cur.type || 'PROXY').toUpperCase();
      const isDirect = /^(HTTP|HTTPS|SOCKS5)$/i.test(proto);
      const auth = cur.username ? `${encodeURIComponent(cur.username)}:${encodeURIComponent(cur.password || '')}@` : '';
      const directProxy = isDirect ? `${proto.toLowerCase()}://${auth}${cur.server}:${cur.port}` : '';
      const name = cur.name || `${cur.server}:${cur.port}`;
      // 过滤机场塞在 proxies 里的「剩余流量/套餐到期」等提示型伪节点
      if (/^(剩余流量|距离下次重置|套餐到期|到期时间|过期时间|官网地址|流量重置)/.test(String(name).trim())) { cur = null; return; }
      nodes.push({
        id: `n_${crypto.createHash('sha1').update(`${name}|${cur.server}|${cur.port}`).digest('hex').slice(0, 12)}`,
        protocol: proto,
        name,
        server: String(cur.server),
        port: Number(cur.port),
        cipher: cur.cipher ? String(cur.cipher) : '',
        password: cur.password ? String(cur.password) : '',
        uuid: cur.uuid ? String(cur.uuid) : '',
        flow: cur.flow ? String(cur.flow) : '',
        tls: cur.tls === true || String(cur.tls || '').toLowerCase() === 'true',
        skipCertVerify: cur['skip-cert-verify'] === true || String(cur['skip-cert-verify'] || '').toLowerCase() === 'true',
        servername: cur.servername ? String(cur.servername) : (cur.sni ? String(cur.sni) : ''),
        fingerprint: cur['client-fingerprint'] ? String(cur['client-fingerprint']) : '',
        publicKey: cur['public-key'] ? String(cur['public-key']) : '',
        shortId: cur['short-id'] !== undefined && cur['short-id'] !== null ? String(cur['short-id']) : '',
        network: cur.network ? String(cur.network).toLowerCase() : '',
        wsPath: cur.wsPath ? String(cur.wsPath) : '',
        wsHost: cur.wsHost ? String(cur.wsHost) : '',
        grpcServiceName: cur.grpcServiceName ? String(cur.grpcServiceName) : '',
        packetEncoding: cur['packet-encoding'] ? String(cur['packet-encoding']) : '',
        plugin: cur.plugin ? String(cur.plugin) : '',
        pluginOpts: cur.pluginOpts || null,
        uri: directProxy || `${proto.toLowerCase()}://${cur.server}:${cur.port}#${encodeURIComponent(name)}`,
        directProxy,
        regionTz: inferRegionTz(name),
        enabled: true,
        latencyMs: null,
      });
    }
    cur = null;
  };

  for (const rawLine of lines) {
    if (/^proxies:\s*$/i.test(rawLine.trim())) { inProxies = true; continue; }
    if (inProxies && /^[a-zA-Z0-9_-]+:\s*/.test(rawLine) && !/^\s/.test(rawLine)) { flush(); inProxies = false; continue; }
    if (!inProxies) continue;

    // Inline JSON-like YAML item: - { name: xxx, type: vless, server: a.com, port: 443, reality-opts: { ... } }
    const inline = rawLine.match(/^\s*-\s*\{(.+)\}\s*$/);
    if (inline) {
      flush();
      const obj = {};
      const body = inline[1];
      const pluginOptsM = body.match(/plugin-opts:\s*\{([^}]+)\}/i);
      const realityOptsM = body.match(/reality-opts:\s*\{([^}]+)\}/i);
      const wsOptsM = body.match(/ws-opts:\s*\{((?:[^{}]|\{[^}]*\})*)\}/i);
      const grpcOptsM = body.match(/grpc-opts:\s*\{([^}]+)\}/i);
      let bodyWithoutOpts = body;
      if (pluginOptsM) bodyWithoutOpts = bodyWithoutOpts.replace(pluginOptsM[0], '');
      if (realityOptsM) bodyWithoutOpts = bodyWithoutOpts.replace(realityOptsM[0], '');
      if (wsOptsM) bodyWithoutOpts = bodyWithoutOpts.replace(wsOptsM[0], '');
      if (grpcOptsM) bodyWithoutOpts = bodyWithoutOpts.replace(grpcOptsM[0], '');

      const pickVal = (keyRe) => {
        const m = bodyWithoutOpts.match(new RegExp(`(?:^|[,\\s])${keyRe}:\\s*(?:"([^"]*)"|'([^']*)'|([^,}\\r\\n]+))`, 'i'));
        if (!m) return '';
        return String(m[1] ?? m[2] ?? m[3] ?? '').trim();
      };
      const nameV = pickVal('name');
      const typeV = pickVal('type');
      const srvV = pickVal('server');
      const portV = pickVal('port');
      const userV = pickVal('username');
      const passV = pickVal('password');
      const cipherV = pickVal('cipher');
      const uuidV = pickVal('uuid');
      const flowV = pickVal('flow');
      const tlsV = pickVal('tls');
      const sniV = pickVal('servername') || pickVal('sni');
      const fpV = pickVal('client-fingerprint');
      const netV = pickVal('network');
      const skipV = pickVal('skip-cert-verify');
      const peV = pickVal('packet-encoding');
      const pluginV = pickVal('plugin');

      if (nameV) obj.name = nameV;
      if (typeV) obj.type = typeV;
      if (srvV) obj.server = srvV;
      if (portV && /^\d+$/.test(portV)) obj.port = Number(portV);
      if (userV) obj.username = userV;
      if (passV) obj.password = passV;
      if (cipherV) obj.cipher = cipherV;
      if (uuidV) obj.uuid = uuidV;
      if (flowV) obj.flow = flowV;
      if (tlsV) obj.tls = tlsV.toLowerCase() === 'true';
      if (sniV) obj.servername = sniV;
      if (fpV) obj['client-fingerprint'] = fpV;
      if (netV) obj.network = netV;
      if (skipV) obj['skip-cert-verify'] = skipV.toLowerCase() === 'true';
      if (peV) obj['packet-encoding'] = peV;
      if (pluginV) obj.plugin = pluginV;

      if (realityOptsM) {
        const rb = realityOptsM[1];
        const pkM = rb.match(/public-key:\s*(?:"([^"]*)"|'([^']*)'|([^,}\s]+))/i);
        const sidM = rb.match(/short-id:\s*(?:"([^"]*)"|'([^']*)'|([^,}\s]+))/i);
        if (pkM) obj['public-key'] = String(pkM[1] ?? pkM[2] ?? pkM[3] ?? '').trim();
        if (sidM) obj['short-id'] = String(sidM[1] ?? sidM[2] ?? sidM[3] ?? '').trim();
      }
      if (wsOptsM) {
        const wb = wsOptsM[1];
        const pathM = wb.match(/path:\s*(?:"([^"]*)"|'([^']*)'|([^,}\s]+))/i);
        const hostM = wb.match(/host:\s*(?:"([^"]*)"|'([^']*)'|([^,}\s]+))/i);
        if (pathM) obj.wsPath = String(pathM[1] ?? pathM[2] ?? pathM[3] ?? '').trim();
        if (hostM) obj.wsHost = String(hostM[1] ?? hostM[2] ?? hostM[3] ?? '').trim();
      }
      if (grpcOptsM) {
        const gb = grpcOptsM[1];
        const svcM = gb.match(/grpc-service-name:\s*(?:"([^"]*)"|'([^']*)'|([^,}\s]+))/i);
        if (svcM) obj.grpcServiceName = String(svcM[1] ?? svcM[2] ?? svcM[3] ?? '').trim();
      }
      if (pluginOptsM) {
        const opts = {};
        const ob = pluginOptsM[1];
        const hM = ob.match(/host:\s*['"]?([^,'"}]+)['"]?/i);
        const pM = ob.match(/password:\s*['"]?([^,'"}]+)['"]?/i);
        const vM = ob.match(/version:\s*(\d+)/i);
        const mM = ob.match(/mode:\s*['"]?([^,'"}]+)['"]?/i);
        if (hM) opts.host = hM[1].trim();
        if (pM) opts.password = pM[1].trim();
        if (vM) opts.version = Number(vM[1]);
        if (mM) opts.mode = mM[1].trim();
        obj.pluginOpts = opts;
      }
      cur = obj;
      flush();
      continue;
    }

    const startItem = rawLine.match(/^\s*-\s+([a-zA-Z0-9_-]+):\s*(.+)$/);
    if (startItem) {
      flush();
      cur = {};
      cur[startItem[1].trim()] = startItem[2].trim().replace(/^['"]|['"]$/g, '');
      continue;
    }
    const kv = rawLine.match(/^\s+([a-zA-Z0-9_-]+):\s*(.+)$/);
    if (kv && cur) {
      const k = kv[1].trim();
      const v = kv[2].trim().replace(/^['"]|['"]$/g, '');
      if (k === 'path' && cur.network === 'ws') cur.wsPath = v;
      else if (k === 'Host' && cur.network === 'ws') cur.wsHost = v;
      else if (k === 'grpc-service-name') cur.grpcServiceName = v;
      else cur[k] = v;
    }
  }
  flush();
  return nodes;
}

function parseSubscriptionText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return [];
  if (/^proxies:/m.test(text)) {
    const yamlNodes = parseClashYamlProxies(text);
    if (yamlNodes.length) return yamlNodes;
  }
  let decoded = text;
  if (!/:\/\//.test(text) && /^[A-Za-z0-9+/=_\-\r\n]+$/.test(text)) {
    try {
      const buf = Buffer.from(text.replace(/\s+/g, ''), 'base64').toString('utf-8');
      if (/:\/\//.test(buf)) decoded = buf;
    } catch {}
  }
  const nodes = [];
  for (const line of decoded.split(/\r?\n/)) {
    const n = parseProxyUri(line);
    if (n) nodes.push(n);
  }
  return nodes;
}

function fetchSubscriptionText(url, userAgent) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let body = '';
    let req;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      try { req?.abort(); } catch {}
      finish(reject, new Error('拉取订阅超时（12s）'));
    }, 12000);
    try {
      req = electronNet.request({ method: 'GET', url });
      req.setHeader('User-Agent', userAgent);
      req.setHeader('Accept', '*/*');
      req.on('response', (res) => {
        if (res.statusCode < 200 || res.statusCode >= 400) {
          finish(reject, new Error(`订阅 HTTP 状态码 ${res.statusCode}`));
          return;
        }
        res.on('data', (c) => { body += c.toString('utf-8'); });
        res.on('error', (e) => finish(reject, e));
        res.on('end', () => finish(resolve, body));
      });
      req.on('error', (e) => finish(reject, e));
      req.end();
    } catch (err) {
      finish(reject, err);
    }
  });
}

// 部分机场按 UA 下发不同订阅：旧版 ClashForWindows UA 会被返回空模板（proxies: []），
// 现代 Clash 内核 / 通用 UA 才有节点。按顺序尝试，首个能解析出节点的即采用。
const SUB_USER_AGENTS = ['clash-verge/v1.6.6', 'ClashMeta/1.18', 'v2rayN/6.23'];

async function fetchSubscription(url) {
  let lastErr = null;
  for (const ua of SUB_USER_AGENTS) {
    try {
      const text = await fetchSubscriptionText(url, ua);
      const nodes = parseSubscriptionText(text);
      if (nodes.length) return nodes;
      lastErr = new Error(`订阅返回 0 个节点（UA: ${ua}，可能订阅已失效或该链接不含节点）`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('订阅拉取失败');
}

function tcpPing(host, port, timeoutMs = 2800) {
  return new Promise((resolve) => {
    if (!host || !port) return resolve(-1);
    const t0 = Date.now();
    const sock = net.createConnection({ host, port: Number(port) });
    let done = false;
    const finish = (ms) => {
      if (done) return;
      done = true;
      try { sock.destroy(); } catch {}
      resolve(ms);
    };
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => finish(Date.now() - t0));
    sock.on('timeout', () => finish(-1));
    sock.on('error', () => finish(-1));
  });
}

module.exports = {
  inferRegionTz,
  parseProxyUri,
  parseSubscriptionText,
  fetchSubscription,
  tcpPing,
};
