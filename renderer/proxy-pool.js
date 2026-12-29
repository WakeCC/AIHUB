(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m) => { if (typeof window.showToast === 'function') window.showToast(m); };

  const pp = {
    pools: [],
    accounts: [],
    platforms: [],
    activePoolId: null,
    nodeTab: 'sub', // 'sub' | 'manual'
    searchLeft: '',
    nodeFilter: '',
    selectedRegions: [],
    assignPlatform: 'muse',
    stickyRegion: false,
    expandedPlats: { muse: true },
  };

  function decodeNodeName(s) {
    return String(s || '').replace(/\\U([0-9a-fA-F]{8})/g, (_, hex) => {
      try { return String.fromCodePoint(parseInt(hex, 16)); } catch { return ''; }
    }).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => {
      try { return String.fromCharCode(parseInt(hex, 16)); } catch { return ''; }
    });
  }

  const REGION_RULES = [
    ['香港', /香港|hong\s*kong|\bhk\b/i],
    ['台湾', /台湾|台灣|taiwan|\btw\b/i],
    ['日本', /日本|东京|大阪|japan|tokyo|osaka|\bjp\b/i],
    ['美国', /美国|美西|美东|洛杉矶|硅谷|西雅图|纽约|united\s*states|usa|\bus\b/i],
    ['新加坡', /新加坡|狮城|singapore|\bsg\b/i],
    ['韩国', /韩国|首尔|korea|seoul|\bkr\b/i],
    ['英国', /英国|伦敦|united\s*kingdom|london|\buk\b|\bgb\b/i],
    ['马来西亚', /马来西亚|马来|吉隆坡|malaysia|\bmy\b/i],
    ['越南', /越南|胡志明|河内|vietnam|\bvn\b/i],
    ['印度', /印度|孟买|india|\bin\b/i],
    ['德国', /德国|法兰克福|germany|frankfurt|\bde\b/i],
    ['法国', /法国|巴黎|france|paris|\bfr\b/i],
    ['加拿大', /加拿大|多伦多|温哥华|canada|\bca\b/i],
    ['澳洲', /澳大利亚|澳洲|悉尼|australia|sydney|\bau\b/i],
    ['荷兰', /荷兰|阿姆斯特丹|netherlands|\bnl\b/i],
    ['泰国', /泰国|曼谷|thailand|\bth\b/i],
    ['菲律宾', /菲律宾|马尼拉|philippines|\bph\b/i],
    ['印尼', /印尼|印度尼西亚|雅加达|indonesia|\bid\b/i],
    ['土耳其', /土耳其|turkey|\btr\b/i],
    ['阿根廷', /阿根廷|argentina|\bar\b/i],
    ['巴西', /巴西|brazil|\bbr\b/i],
    ['尼日利亚', /尼日利亚|nigeria|\bng\b/i],
  ];

  function extractRegionLabel(name) {
    const clean = decodeNodeName(name);
    for (const [label, re] of REGION_RULES) {
      if (re.test(clean)) return label;
    }
    return '其他';
  }

  function matchNode(n) {
    const cleanName = decodeNodeName(n.name);
    if (pp.selectedRegions.length > 0) {
      const reg = extractRegionLabel(cleanName);
      if (!pp.selectedRegions.includes(reg)) return false;
    }
    return matchKeyword(`${n.protocol} ${cleanName} ${n.server}`, pp.nodeFilter);
  }

  async function loadData() {
    const st = (await window.musehub?.getState?.()) || {};
    pp.accounts = Array.isArray(st.accounts) ? st.accounts : [];
    pp.platforms = Array.isArray(st.platforms) ? st.platforms : [];
    pp.pools = (await window.musehub?.listProxyPools?.()) || [];
    if (!pp.pools.length) {
      const def = await window.musehub?.saveProxyPool?.({
        name: '默认代理池',
        subUrl: '',
        basePort: 43001,
        defaultTimezone: 'auto',
        subNodes: [],
        manualNodes: [],
      });
      if (def) pp.pools = [def];
    }
    if (!pp.activePoolId || !pp.pools.some((p) => p.id === pp.activePoolId)) {
      pp.activePoolId = pp.pools[0]?.id || null;
    }
  }

  function getActivePool() {
    return pp.pools.find((p) => p.id === pp.activePoolId) || pp.pools[0] || null;
  }

  function matchKeyword(text, kw) {
    const q = String(kw || '').trim();
    if (!q) return true;
    const parts = q.split(/[|｜,，\s]+/).filter(Boolean);
    const low = String(text || '').toLowerCase();
    return parts.some((p) => low.includes(p.toLowerCase()));
  }

  async function persistPool(pool) {
    const saved = await window.musehub?.saveProxyPool?.(pool);
    if (saved) {
      const idx = pp.pools.findIndex((p) => p.id === saved.id);
      if (idx >= 0) pp.pools[idx] = saved;
      else pp.pools.push(saved);
    }
    return saved;
  }

  async function render() {
    const root = $('wbViewProxyPool');
    if (!root) return;
    const prevNodeScroll = root.querySelector('.pp-node-list')?.scrollTop || 0;
    const prevAcctScroll = root.querySelector('.pp-acct-list')?.scrollTop || 0;
    await loadData();
    const pool = getActivePool();
    const qLeft = pp.searchLeft.trim().toLowerCase();
    const filteredPools = pp.pools.filter((p) => !qLeft || p.name.toLowerCase().includes(qLeft));
    const filteredAccts = pp.accounts.filter((a) => !qLeft || a.name.toLowerCase().includes(qLeft) || (a.proxy || '').toLowerCase().includes(qLeft));
    const basePort = Number(pool?.basePort) || 43001;
    const subOffset = (pool?.subNodes || []).length;
    const curNodes = pool
      ? (pp.nodeTab === 'sub'
          ? (pool.subNodes || []).map((n, origIdx) => ({ ...n, _origIdx: origIdx, _localPort: basePort + origIdx }))
          : (pool.manualNodes || []).map((n, origIdx) => ({ ...n, _origIdx: origIdx, _localPort: basePort + subOffset + origIdx })))
      : [];
    const exitIpFreq = new Map();
    for (const n of curNodes) {
      if (n.enabled !== false && n.exitIp) {
        exitIpFreq.set(n.exitIp, (exitIpFreq.get(n.exitIp) || 0) + 1);
      }
    }
    const regionCounts = new Map();
    for (const n of curNodes) {
      const reg = extractRegionLabel(n.name);
      regionCounts.set(reg, (regionCounts.get(reg) || 0) + 1);
    }
    const regionList = Array.from(regionCounts.entries()).sort((a, b) => (a[0] === '其他' ? 1 : b[0] === '其他' ? -1 : b[1] - a[1]));
    const shownNodes = curNodes.filter((n) => matchNode(n));
    const enabledCount = (pool?.subNodes || []).filter((n) => n.enabled !== false && !n.localDead).length + (pool?.manualNodes || []).filter((n) => n.enabled !== false && !n.localDead).length;
    const uniqueVerifiedIps = exitIpFreq.size;
    const ipRule = typeof window.AIHUBGetIpAlertRule === 'function' ? window.AIHUBGetIpAlertRule() : { enabled: true, maxPerIp: 3 };
    const museIpCounts = new Map();
    for (const a of pp.accounts.filter((x) => x.platform === 'muse' && x.lastIp)) {
      museIpCounts.set(a.lastIp, (museIpCounts.get(a.lastIp) || 0) + 1);
    }
    const maxSharedNow = museIpCounts.size ? Math.max(...museIpCounts.values()) : 0;
    const collidingGroupsNow = Array.from(museIpCounts.values()).filter((c) => c > ipRule.maxPerIp).length;
    const isAiAgentAcct = (a) => a.platform === 'muse';
    const unassignedAllCount = pp.accounts.filter((a) => isAiAgentAcct(a) && !String(a.proxy || '').trim()).length;
    const unassignedPlatCount = (pp.assignPlatform === 'all' ? pp.accounts.filter(isAiAgentAcct) : pp.accounts.filter((a) => a.platform === pp.assignPlatform)).filter((a) => !String(a.proxy || '').trim()).length;

    root.innerHTML = `
      <div class="pp-shell">
        <aside class="pp-left">
          <div class="pp-search-bar">
            <input id="ppSearchLeft" class="wb-input" type="text" value="${esc(pp.searchLeft)}" placeholder="搜索代理池或账号..." />
            <button id="ppBtnNewPoolTop" class="icon-btn" title="新建代理池">+</button>
          </div>
          <div class="pp-overview-card">
            <div class="pp-ov-title">全局代理池 · 真出口去重防撞</div>
            <div class="pp-ov-sub">
              ${uniqueVerifiedIps ? `已验真 <strong>${uniqueVerifiedIps}</strong> 个独立出口 IP · ` : ''}当前单 IP 最多共用 <strong>${maxSharedNow || 0}</strong> 号${collidingGroupsNow ? ` · <span style="color:#ef4444;font-weight:700;">⚠️ ${collidingGroupsNow} 组超上限(>${ipRule.maxPerIp})</span>` : ' · <span style="color:#10b981;font-weight:700;">0 撞号超标</span>'}
            </div>
            <button id="ppBtnQuickAssignAll" class="btn-primary btn-xs" style="width:100%;">🎲 一键防撞随机重分全部账号</button>
            <div style="display:flex;gap:6px;margin-top:6px;">
              <button id="ppBtnQuickFillUnassigned" class="btn-ghost btn-xs" style="flex:1;" title="已有 IP 的账号保持不动，只给还没配 IP 的账号挑最空闲出口补全">✨ 补全未分配 (${unassignedAllCount})</button>
              <button id="ppBtnProbeAllIps" class="btn-ghost btn-xs" style="flex:1;" title="并发检测全部账号的真实出口 IP、地区与延迟">🌐 一键测账号 IP</button>
            </div>
          </div>
          <div class="pp-pool-list">
            ${filteredPools.map((p) => {
              const cnt = (p.subNodes?.length || 0) + (p.manualNodes?.length || 0);
              const bound = pp.accounts.filter((a) => a.proxyPoolId === p.id).length;
              return `<div class="pp-pool-card ${pool && p.id === pool.id ? 'is-active' : ''}" data-pp-pool="${esc(p.id)}">
                <div class="pp-pool-top">
                  <strong>${esc(p.name)}</strong>
                  <span class="wb-badge info">${cnt} 节点${p.subUrl ? ' · 含订阅' : ''}</span>
                </div>
                <div class="pp-pool-meta">
                  <span>时区：${esc(p.defaultTimezone === 'auto' ? '按节点自动' : (p.defaultTimezone || '跟随系统'))}</span>
                  <span>已绑 ${bound} 账号</span>
                </div>
              </div>`;
            }).join('')}
          </div>
          <div class="pp-acct-hdr">按软件分组账号 (${filteredAccts.length})</div>
          <div class="pp-acct-list">
            ${(() => {
              const groups = new Map();
              for (const a of filteredAccts) {
                const pid = a.platform || 'custom';
                if (!groups.has(pid)) groups.set(pid, []);
                groups.get(pid).push(a);
              }
              return Array.from(groups.entries()).map(([pid, list]) => {
                const plat = pp.platforms.find((p) => p.id === pid) || { id: pid, name: pid, icon: pid.slice(0, 1).toUpperCase() };
                const isOpen = qLeft ? true : Boolean(pp.expandedPlats[pid]);
                const iconHtml = (typeof window.renderPlatformBrandIcon === 'function')
                  ? window.renderPlatformBrandIcon(plat)
                  : `<span class="pp-acct-badge">${esc((plat.name || 'A').slice(0, 1).toUpperCase())}</span>`;
                return `
                  <div class="pp-plat-group ${isOpen ? 'is-open' : ''}">
                    <button type="button" class="pp-plat-hdr" data-pp-toggle-plat="${esc(pid)}">
                      <span class="pp-plat-icon">${iconHtml}</span>
                      <span class="pp-plat-name">${esc(plat.name)}</span>
                      <span class="wb-badge muted">${list.length}</span>
                      <span class="pp-plat-chev">${isOpen ? '▾' : '▸'}</span>
                    </button>
                    <div class="pp-plat-body">
                      ${list.map((a) => {
                        const tzToReg = { 'Asia/Shanghai': 'CN', 'America/Los_Angeles': 'US', 'America/New_York': 'US', 'Asia/Tokyo': 'JP', 'Asia/Singapore': 'SG', 'Europe/London': 'GB' };
                        const reg = a.lastRegion || tzToReg[a.fingerprint?.timezone] || '';
                        const ms = typeof a.lastLatencyMs === 'number' ? a.lastLatencyMs : null;
                        const msCls = ms === null ? 'muted' : (ms < 200 ? 'ok' : (ms < 500 ? 'warn' : 'danger'));
                        return `<div class="pp-acct-row" data-pp-acct="${esc(a.id)}">
                          <div class="pp-acct-info">
                            <div class="pp-acct-top">
                              <span class="pp-acct-name">${esc(a.name)}</span>
                              <span class="wb-dot ${a.proxy ? 'ok' : 'muted'}"></span>
                            </div>
                            <div class="pp-acct-proxy wb-mono">${esc(a.proxy || '系统默认')}</div>
                            <div class="pp-acct-meta">
                              ${a.lastIp ? `<span class="wb-mono pp-acct-ip">${esc(a.lastIp)}</span>` : ''}
                              ${reg ? `<span class="wb-badge info pp-mini-badge">${esc(reg)}</span>` : '<span class="wb-badge muted pp-mini-badge">未查地区</span>'}
                              <span class="wb-badge ${msCls} pp-mini-badge">${ms === null ? '未测' : `${ms}ms`}</span>
                            </div>
                          </div>
                        </div>`;
                      }).join('')}
                    </div>
                  </div>
                `;
              }).join('');
            })()}
          </div>
        </aside>

        <section class="pp-right">
          ${pool ? `
          <div class="pp-right-hdr">
            <div class="pp-pool-pills">
              ${pp.pools.map((p) => `<button class="wb-chip ${p.id === pool.id ? 'is-active' : ''}" data-pp-pool="${esc(p.id)}">${esc(p.name)} (${(p.subNodes?.length || 0) + (p.manualNodes?.length || 0)})</button>`).join('')}
              <button class="wb-chip" id="ppBtnNewPool">+ 新建池</button>
            </div>
            ${pp.pools.length > 1 ? `<button class="btn-danger btn-xs" id="ppBtnDelPool">🗑️ 删除池</button>` : ''}
          </div>

          <div class="pp-field-row">
            <label class="field" style="flex:1;">
              <span>代理池名称</span>
              <input id="ppPoolName" type="text" value="${esc(pool.name)}" />
            </label>
            <label class="field" style="width:155px;">
              <span>本地映射起始端口</span>
              <input id="ppBasePort" type="number" min="1024" max="65000" value="${esc(pool.basePort || 43001)}" title="订阅里的 VLESS/VMess 节点分配给账号时自动映射的本地 Clash/Mihomo 端口起点" />
            </label>
            <label class="field" style="width:180px;">
              <span>联动默认时区</span>
              <select id="ppDefaultTz">
                <option value="auto" ${pool.defaultTimezone === 'auto' ? 'selected' : ''}>🌍 按节点地区自动匹配</option>
                <option value="" ${!pool.defaultTimezone ? 'selected' : ''}>跟随系统</option>
                <option value="Asia/Shanghai" ${pool.defaultTimezone === 'Asia/Shanghai' ? 'selected' : ''}>🇨🇳 中国 (Asia/Shanghai)</option>
                <option value="America/Los_Angeles" ${pool.defaultTimezone === 'America/Los_Angeles' ? 'selected' : ''}>🇺🇸 美西 (Los_Angeles)</option>
                <option value="America/New_York" ${pool.defaultTimezone === 'America/New_York' ? 'selected' : ''}>🇺🇸 美东 (New_York)</option>
                <option value="Asia/Tokyo" ${pool.defaultTimezone === 'Asia/Tokyo' ? 'selected' : ''}>🇯🇵 日本 (Asia/Tokyo)</option>
                <option value="Asia/Singapore" ${pool.defaultTimezone === 'Asia/Singapore' ? 'selected' : ''}>🇸🇬 新加坡 (Singapore)</option>
                <option value="Europe/London" ${pool.defaultTimezone === 'Europe/London' ? 'selected' : ''}>🇬🇧 英国 (Europe/London)</option>
              </select>
            </label>
          </div>

          <div class="pp-toolbar-bar">
            <div class="wb-seg">
              <button class="wb-seg-btn ${pp.nodeTab === 'sub' ? 'is-active' : ''}" data-pp-ntab="sub">订阅节点 (${pool.subNodes?.length || 0})</button>
              <button class="wb-seg-btn ${pp.nodeTab === 'manual' ? 'is-active' : ''}" data-pp-ntab="manual">手动节点 (${pool.manualNodes?.length || 0})</button>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <select id="ppAssignPlat" class="wb-select" style="padding:4px 8px;">
                <option value="all" ${pp.assignPlatform === 'all' ? 'selected' : ''}>全部账号 (${pp.accounts.length})</option>
                ${pp.platforms.filter((pl) => !pl.isLocalDesktop).map((pl) => `<option value="${esc(pl.id)}" ${pp.assignPlatform === pl.id ? 'selected' : ''}>${esc(pl.name)} (${pp.accounts.filter((a) => a.platform === pl.id).length})</option>`).join('')}
              </select>
              <button class="btn-ghost btn-xs" id="ppBtnTestSpeed" title="同时检测本地端口监听与节点连接延迟">⚡ 测速</button>
              <button class="btn-ghost btn-xs" id="ppBtnVerifyExitIps" title="逐个探测代理节点真实落地出口 IP，自动识别并合并多入口同出口节点">🔍 验真出口去重</button>
              <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;cursor:pointer;padding:0 4px;" title="勾选后在均衡不超载的前提下优先保留账号原本地区；不勾选则全池完全打乱均衡防撞重分">
                <input type="checkbox" id="ppChkStickyReg" ${pp.stickyRegion ? 'checked' : ''} /> 保原地区
              </label>
              <button class="btn-primary btn-xs" id="ppBtnAssignRandom" title="自动过滤死端口并按真实出口 IP 去重最小负载均匀分配，彻底杜绝撞 IP">🎲 随机分配节点</button>
              <button class="btn-ghost btn-xs" id="ppBtnAssignMissing" title="已有 IP 的账号不动，只给没有 IP 的 ${unassignedPlatCount} 个账号挑最空闲独立出口补全">✨ 仅补全未分配 (${unassignedPlatCount})</button>
              <button class="btn-ghost btn-xs" id="ppBtnAssignSeq">📌 顺序分配</button>
            </div>
          </div>

          ${pp.nodeTab === 'sub' ? `
            <div class="pp-sub-row">
              <input id="ppSubUrl" class="wb-input" type="text" value="${esc(pool.subUrl || '')}" placeholder="粘贴 Clash / VLESS / VMess / Trojan / HTTP 订阅链接..." />
              <button id="ppBtnFetchSub" class="btn-primary btn-xs">📥 拉取解析</button>
            </div>
          ` : `
            <div class="pp-manual-box">
              <textarea id="ppManualInput" class="wb-textarea" rows="3" placeholder="每行粘贴一条手动代理，支持：&#10;http://127.0.0.1:43001&#10;socks5://user:pass@1.2.3.4:1080&#10;vless://... 或 host:port:user:pass"></textarea>
              <div style="display:flex;justify-content:flex-end;gap:6px;">
                <button id="ppBtnAddManual" class="btn-primary btn-xs">+ 解析并加入手动节点</button>
              </div>
            </div>
          `}

          <div class="pp-filter-row">
            <input id="ppNodeFilter" class="wb-input" type="text" value="${esc(pp.nodeFilter)}" placeholder="按地区/关键词过滤，如：美国|日本|新加坡" />
            <button class="btn-ghost btn-xs" id="ppBtnSelMatch">仅选匹配</button>
            <button class="btn-ghost btn-xs" id="ppBtnSelAll">全选</button>
            <button class="btn-ghost btn-xs" id="ppBtnSelNone">清空</button>
            <button class="btn-ghost btn-xs" id="ppBtnSavePool">💾 保存池</button>
          </div>
          ${regionList.length ? `
          <div class="pp-region-bar" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:-2px 0 8px;">
            <span style="font-size:11px;color:var(--text-dim,#64748b);">地区多选:</span>
            <span class="wb-badge info" style="font-weight:600;">已选 ${shownNodes.length} 个 IP${pp.selectedRegions.length ? ` · ${pp.selectedRegions.length} 地区` : ''}</span>
            ${pp.selectedRegions.length ? `<button type="button" class="btn-primary btn-xs" id="ppBtnAssignByRegion" style="padding:2px 8px;font-size:11px;">🎯 按所选地区分配 (${shownNodes.length} IP)</button>` : ''}
            <button type="button" class="wb-chip ${pp.selectedRegions.length === 0 ? 'is-active' : ''}" data-pp-region="__ALL__">全部 (${curNodes.length})</button>
            ${regionList.map(([reg, cnt]) => `<button type="button" class="wb-chip ${pp.selectedRegions.includes(reg) ? 'is-active' : ''}" data-pp-region="${esc(reg)}">${esc(reg)} (${cnt})</button>`).join('')}
          </div>` : ''}

          <div class="pp-node-list">
            ${shownNodes.length ? shownNodes.map((n) => {
              const dupCnt = n.exitIp ? (exitIpFreq.get(n.exitIp) || 0) : 0;
              return `
              <label class="pp-node-item" style="${n.localDead ? 'opacity:0.55;' : ''}">
                <input type="checkbox" data-pp-node="${esc(n.id)}" ${n.enabled !== false ? 'checked' : ''} />
                <span class="pp-proto-tag">${esc(n.protocol || 'PROXY')}</span>
                <span class="pp-node-name">${esc(decodeNodeName(n.name))}</span>
                <span class="pp-node-addr wb-mono">${esc(n.directProxy || `:${n._localPort} → ${n.server}:${n.port}`)}</span>
                ${n.exitIp ? `<span class="wb-badge ${dupCnt > 1 ? 'warn' : 'info'} wb-mono" title="${dupCnt > 1 ? `有 ${dupCnt} 个节点共享此落地出口 IP，分配时已自动合并去重` : '已验真独立落地出口 IP'}">出口 ${esc(n.exitIp)}${dupCnt > 1 ? ` (${dupCnt}同出口)` : ''}</span>` : ''}
                ${n.localDead ? '<span class="wb-badge danger" title="本地 Clash/Mihomo 未监听此端口，分配时将自动跳过">端口未监听</span>' : (n.latencyMs !== null && n.latencyMs !== undefined ? `<span class="wb-badge ${n.latencyMs < 0 ? 'danger' : (n.latencyMs < 350 ? 'ok' : 'warn')}">${n.latencyMs < 0 ? '超时' : `${n.latencyMs}ms`}</span>` : '')}
                <button type="button" class="wb-room-del" data-pp-delnode="${esc(n.id)}" title="删除该节点">✕</button>
              </label>`;
            }).join('') : `<div class="wb-empty">${pp.nodeTab === 'sub' ? '粘贴上方订阅链接点「拉取解析」即可导入全部节点' : '在上方粘贴手动代理地址点「解析并加入」'}</div>`}
          </div>` : ''}
        </section>
      </div>
    `;

    bindEvents(root, pool);
    const nextNodeList = root.querySelector('.pp-node-list');
    if (nextNodeList && prevNodeScroll > 0) nextNodeList.scrollTop = prevNodeScroll;
    const nextAcctList = root.querySelector('.pp-acct-list');
    if (nextAcctList && prevAcctScroll > 0) nextAcctList.scrollTop = prevAcctScroll;
  }

  function bindEvents(root, pool) {
    const reFocus = (id, pos) => { const el = $(id); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch {} } };
    $('ppSearchLeft')?.addEventListener('input', (e) => {
      if (e.isComposing) return;
      const pos = e.target.selectionStart || 0;
      pp.searchLeft = e.target.value;
      render().then(() => reFocus('ppSearchLeft', pos));
    });
    $('ppNodeFilter')?.addEventListener('input', (e) => {
      if (e.isComposing) return;
      const pos = e.target.selectionStart || 0;
      pp.nodeFilter = e.target.value;
      render().then(() => reFocus('ppNodeFilter', pos));
    });
    root.querySelectorAll('[data-pp-pool]').forEach((el) => el.addEventListener('click', () => {
      pp.activePoolId = el.dataset.ppPool;
      render();
    }));
    root.querySelectorAll('[data-pp-ntab]').forEach((el) => el.addEventListener('click', () => {
      pp.nodeTab = el.dataset.ppNtab;
      render();
    }));
    root.querySelectorAll('[data-pp-toggle-plat]').forEach((btn) => btn.addEventListener('click', () => {
      const pid = btn.dataset.ppTogglePlat;
      pp.expandedPlats[pid] = !pp.expandedPlats[pid];
      render();
    }));
    root.querySelectorAll('[data-pp-acct]').forEach((el) => el.addEventListener('click', () => {
      const acct = pp.accounts.find((a) => a.id === el.dataset.ppAcct);
      if (acct && typeof window.openAccountModal === 'function') window.openAccountModal(acct);
      else toast(`账号 ${acct?.name || ''} 当前代理：${acct?.proxy || '系统默认'}`);
    }));

    const newPool = async () => {
      const created = await persistPool({
        name: `代理池-${pp.pools.length + 1}`,
        subUrl: '',
        basePort: 43001 + pp.pools.length * 50,
        defaultTimezone: 'auto',
        subNodes: [],
        manualNodes: [],
      });
      if (created) { pp.activePoolId = created.id; toast(`✅ 已新建「${created.name}」`); render(); }
    };
    $('ppBtnNewPool')?.addEventListener('click', newPool);
    $('ppBtnNewPoolTop')?.addEventListener('click', newPool);

    if (!pool) return;
    const syncPoolFields = () => {
      pool.name = ($('ppPoolName')?.value || pool.name).trim() || pool.name;
      pool.basePort = Number($('ppBasePort')?.value) || 43001;
      pool.defaultTimezone = $('ppDefaultTz')?.value ?? '';
      if ($('ppSubUrl')) pool.subUrl = $('ppSubUrl').value.trim();
    };
    $('ppBtnSavePool')?.addEventListener('click', async () => {
      syncPoolFields();
      await persistPool(pool);
      toast(`✅ 已保存代理池「${pool.name}」`);
      render();
    });
    $('ppBtnDelPool')?.addEventListener('click', async () => {
      if (pp.pools.length <= 1) return toast('至少保留 1 个代理池');
      await window.musehub?.deleteProxyPool?.(pool.id);
      pp.activePoolId = null;
      toast(`已删除代理池「${pool.name}」`);
      render();
    });

    $('ppBtnFetchSub')?.addEventListener('click', async () => {
      syncPoolFields();
      if (!pool.subUrl) return toast('请先粘贴订阅链接');
      toast('📥 正在拉取并解析订阅节点...');
      const res = await window.musehub?.fetchProxySub?.(pool.subUrl);
      if (!res?.ok) return toast(`解析失败: ${res?.error || '无法连接订阅地址'}`);
      pool.subNodes = res.nodes || [];
      await persistPool(pool);
      toast(`✅ 成功解析 ${res.count} 个订阅节点`);
      render();
    });

    $('ppBtnAddManual')?.addEventListener('click', async () => {
      const raw = ($('ppManualInput')?.value || '').trim();
      if (!raw) return toast('请先粘贴至少一条手动代理');
      const res = await window.musehub?.parseManualProxies?.(raw);
      if (!res?.ok || !res.nodes?.length) return toast('未能识别有效代理格式');
      pool.manualNodes = [...(pool.manualNodes || []), ...res.nodes];
      await persistPool(pool);
      toast(`✅ 已添加 ${res.nodes.length} 个手动节点`);
      render();
    });

    const nodeKey = pp.nodeTab === 'sub' ? 'subNodes' : 'manualNodes';
    root.querySelectorAll('[data-pp-node]').forEach((chk) => chk.addEventListener('change', async () => {
      const target = (pool[nodeKey] || []).find((n) => n.id === chk.dataset.ppNode);
      if (target) target.enabled = chk.checked;
      await persistPool(pool);
    }));
    root.querySelectorAll('[data-pp-delnode]').forEach((btn) => btn.addEventListener('click', async (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      pool[nodeKey] = (pool[nodeKey] || []).filter((n) => n.id !== btn.dataset.ppDelnode);
      await persistPool(pool);
      render();
    }));

    root.querySelectorAll('[data-pp-region]').forEach((btn) => btn.addEventListener('click', () => {
      const reg = btn.dataset.ppRegion;
      if (reg === '__ALL__') {
        pp.selectedRegions = [];
      } else {
        const idx = pp.selectedRegions.indexOf(reg);
        if (idx >= 0) pp.selectedRegions.splice(idx, 1);
        else pp.selectedRegions.push(reg);
      }
      render();
    }));

    $('ppBtnSelMatch')?.addEventListener('click', async () => {
      (pool[nodeKey] || []).forEach((n) => { n.enabled = matchNode(n); });
      await persistPool(pool);
      render();
    });
    $('ppBtnSelAll')?.addEventListener('click', async () => {
      (pool[nodeKey] || []).forEach((n) => { n.enabled = true; });
      await persistPool(pool);
      render();
    });
    $('ppBtnSelNone')?.addEventListener('click', async () => {
      (pool[nodeKey] || []).forEach((n) => { n.enabled = false; });
      await persistPool(pool);
      render();
    });

    $('ppBtnTestSpeed')?.addEventListener('click', async () => {
      syncPoolFields();
      const baseP = Number(pool.basePort) || 43001;
      const offset = pp.nodeTab === 'sub' ? 0 : (pool.subNodes?.length || 0);
      const list = (pool[nodeKey] || []).map((n, idx) => ({ ...n, _origIdx: offset + idx }));
      if (!list.length) return toast('当前没有可测速节点');
      toast(`⚡ 正在并发检测 ${list.length} 个节点的本地监听与连接延迟...`);
      const res = await window.musehub?.testProxyNodes?.({ nodes: list, basePort: baseP });
      if (res?.ok && Array.isArray(res.results)) {
        const map = new Map(res.results.map((r) => [r.id, r]));
        (pool[nodeKey] || []).forEach((n) => {
          const hit = map.get(n.id);
          if (hit) {
            n.latencyMs = hit.latencyMs;
            n.localDead = hit.localListening === false;
          }
        });
        await persistPool(pool);
        const deadCnt = res.results.filter((r) => r.localListening === false).length;
        toast(`✅ 测速完成${deadCnt ? `（已标记 ${deadCnt} 个本地未监听端口，分配时自动跳过）` : ''}`);
        render();
      }
    });

    $('ppBtnVerifyExitIps')?.addEventListener('click', async () => {
      syncPoolFields();
      await persistPool(pool);
      const btn = $('ppBtnVerifyExitIps');
      if (btn) { btn.disabled = true; btn.textContent = '🔍 探测中...'; }
      toast('🔍 正在探测全部节点真实落地出口 IP 并识别重复出口...');
      const res = await window.musehub?.probeProxyPoolExitIps?.(pool.id);
      if (btn) { btn.disabled = false; btn.textContent = '🔍 验真出口去重'; }
      if (!res?.ok) return toast(`探测失败: ${res?.error || '未知错误'}`);
      toast(`✅ 验真完成：可用端口 ${res.reachable} 个 → 真实独立出口 IP ${res.uniqueIpCount} 个（合并同出口 ${res.duplicateMergedCount} 个 · 跳过未监听 ${res.deadLocal} 个）`);
      render();
    });

    $('ppChkStickyReg')?.addEventListener('change', (e) => {
      pp.stickyRegion = Boolean(e.target.checked);
    });

    $('ppAssignPlat')?.addEventListener('change', (e) => { pp.assignPlatform = e.target.value; render(); });
    const doAssign = async (mode, allAccounts = false, onlyUnassigned = false) => {
      syncPoolFields();
      await persistPool(pool);
      let targets = allAccounts || pp.assignPlatform === 'all'
        ? pp.accounts.filter((a) => a.platform === 'muse')
        : pp.accounts.filter((a) => a.platform === pp.assignPlatform);
      if (onlyUnassigned) {
        targets = targets.filter((a) => !String(a.proxy || '').trim());
        if (!targets.length) return toast('✅ 所选范围内所有账号都已有代理 IP，无需补全');
      }
      if (!targets.length) return toast('所选分类下暂无账号');
      const curList = pp.nodeTab === 'sub' ? (pool.subNodes || []) : (pool.manualNodes || []);
      const hasRegionFilter = pp.selectedRegions.length > 0 || Boolean(pp.nodeFilter.trim());
      const allowedNodeIds = hasRegionFilter ? curList.filter((n) => matchNode(n) && n.enabled !== false).map((n) => n.id) : null;
      const alertRule = typeof window.AIHUBGetIpAlertRule === 'function' ? window.AIHUBGetIpAlertRule() : { maxPerIp: 3 };
      toast(`🎲 正在验真出口 IP 并按最小负载防撞分配 ${targets.length} 个账号...`);
      const res = await window.musehub?.assignProxyPoolAccounts?.({
        poolId: pool.id,
        accountIds: targets.map((a) => a.id),
        mode,
        alignTz: pool.defaultTimezone !== '',
        allowedNodeIds,
        stickyRegion: Boolean(pp.stickyRegion),
        verifyExitIps: true,
        maxPerIp: Number(alertRule.maxPerIp) || 3,
      });
      if (!res?.ok) return toast(`分配失败: ${res?.error || '未知错误'}`);
      await window.refreshState?.();
      const details = [
        res.uniqueIpCount ? `独立出口 ${res.uniqueIpCount} 个` : '',
        res.maxLoadPerIp ? `单 IP 最多 ${res.maxLoadPerIp} 号` : '',
        res.dupExitMerged ? `合并同出口 ${res.dupExitMerged} 个` : '',
        res.deadLocalSkipped ? `跳过死端口 ${res.deadLocalSkipped} 个` : '',
      ].filter(Boolean).join(' · ');
      toast(`✅ 已防撞分配 ${res.count} 个${onlyUnassigned ? '未分配' : ''}账号${details ? `（${details}）` : ''}`);
      render();
    };
    $('ppBtnAssignByRegion')?.addEventListener('click', () => doAssign('random', false, false));
    $('ppBtnAssignRandom')?.addEventListener('click', () => doAssign('random', false, false));
    $('ppBtnAssignMissing')?.addEventListener('click', () => doAssign('random', false, true));
    $('ppBtnAssignSeq')?.addEventListener('click', () => doAssign('seq', false, false));
    $('ppBtnQuickAssignAll')?.addEventListener('click', () => doAssign('random', true, false));
    $('ppBtnQuickFillUnassigned')?.addEventListener('click', () => doAssign('random', true, true));
    $('ppBtnProbeAllIps')?.addEventListener('click', async () => {
      const btn = $('ppBtnProbeAllIps');
      const list = pp.accounts.filter((a) => !a.isLocalDesktop);
      if (!list.length) return toast('当前暂无可检测账号');
      if (btn) { btn.disabled = true; btn.textContent = `🌐 测速 0/${list.length}`; }
      toast(`🌐 开始并发检测 ${list.length} 个账号的出口 IP 与延迟...`);
      let done = 0;
      const batchSize = 6;
      for (let i = 0; i < list.length; i += batchSize) {
        const slice = list.slice(i, i + batchSize);
        await Promise.allSettled(slice.map((a) => window.musehub?.probeAccountIp?.(a.id)));
        done += slice.length;
        if (btn) btn.textContent = `🌐 测速 ${done}/${list.length}`;
      }
      await window.refreshState?.();
      toast(`✅ 已完成 ${list.length} 个账号的 IP 与延迟检测`);
      render();
    });
  }

  window.AIHUBProxyPool = { render };
})();
