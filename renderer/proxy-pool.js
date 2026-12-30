(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m) => { if (typeof window.showToast === 'function') window.showToast(m); };

  const pp = {
    pools: [],
    accounts: [],
    platforms: [],
    activePoolId: null,
    nodeTab: 'import', // 'import' | 'pool' | 'manual'
    draftSubUrl: '',
    draftSubNodes: [],
    saveTargetPoolId: '', // '' = activePool, '__NEW__' = create new pool, or existing pool.id
    newPoolNameDraft: '',
    searchLeft: '',
    nodeFilter: '',
    selectedRegions: [],
    assignPlatform: 'muse',
    stickyRegion: false,
    expandedPlats: { muse: true },
    selectedAcctIds: new Set(),
    batchNodeAddr: '',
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
    const prevLeftScroll = root.querySelector('.pp-left')?.scrollTop || 0;
    const prevRightScroll = root.querySelector('.pp-right')?.scrollTop || 0;
    const prevBatchScroll = root.querySelector('.pp-batch-acct-list')?.scrollTop || 0;
    await loadData();
    const pool = getActivePool();
    const qLeft = pp.searchLeft.trim().toLowerCase();
    const filteredPools = pp.pools.filter((p) => !qLeft || p.name.toLowerCase().includes(qLeft));
    const filteredAccts = pp.accounts.filter((a) => !qLeft || a.name.toLowerCase().includes(qLeft) || (a.proxy || '').toLowerCase().includes(qLeft));
    const basePort = Number(pool?.basePort) || 45001;
    const subOffset = (pool?.subNodes || []).length;
    const curNodes = pp.nodeTab === 'import'
      ? (pp.draftSubNodes || []).map((n, origIdx) => ({ ...n, _origIdx: origIdx, _localPort: basePort + origIdx }))
      : (pool
          ? (pp.nodeTab === 'pool'
              ? (pool.subNodes || []).map((n, origIdx) => ({ ...n, _origIdx: origIdx, _localPort: basePort + origIdx }))
              : (pool.manualNodes || []).map((n, origIdx) => ({ ...n, _origIdx: origIdx, _localPort: basePort + subOffset + origIdx })))
          : []);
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
              ${uniqueVerifiedIps ? `已验真 <strong>${uniqueVerifiedIps}</strong> 个独立出口 IP · ` : ''}当前单 IP 最多共用 <strong>${maxSharedNow || 0}</strong> 号${collidingGroupsNow ? ` · <button type="button" id="ppBtnShowCollisions" style="border:none;background:rgba(239,68,68,0.12);color:#dc2626;font-weight:700;padding:1px 6px;border-radius:6px;cursor:pointer;text-decoration:underline;" title="点击查看具体撞 IP 的账号并直接改绑节点">⚠️ ${collidingGroupsNow} 组超上限(>${ipRule.maxPerIp})</button>` : ' · <span style="color:#10b981;font-weight:700;">0 撞号超标</span>'}
            </div>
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

          <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
            <span style="font-size:12px;color:var(--text-dim,#64748b);font-weight:600;white-space:nowrap;">代理池名称</span>
            <input id="ppPoolName" class="wb-input" type="text" value="${esc(pool.name)}" style="width:220px;height:30px;padding:4px 10px;font-size:13px;" />
            <input id="ppBasePort" type="hidden" value="${esc(pool.basePort || 45001)}" />
          </div>

          <div class="pp-toolbar-bar">
            <div class="wb-seg">
              <button class="wb-seg-btn ${pp.nodeTab === 'import' ? 'is-active' : ''}" data-pp-ntab="import">📥 订阅拉取测速 (${pp.draftSubNodes.length})</button>
              <button class="wb-seg-btn ${pp.nodeTab === 'pool' ? 'is-active' : ''}" data-pp-ntab="pool">📦 已入池节点 (${pool.subNodes?.length || 0})</button>
              <button class="wb-seg-btn ${pp.nodeTab === 'manual' ? 'is-active' : ''}" data-pp-ntab="manual">手动节点 (${pool.manualNodes?.length || 0})</button>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <select id="ppAssignPlat" class="wb-select" style="padding:4px 8px;">
                <option value="all" ${pp.assignPlatform === 'all' ? 'selected' : ''}>全部账号 (${pp.accounts.length})</option>
                ${pp.platforms.filter((pl) => !pl.isLocalDesktop).map((pl) => `<option value="${esc(pl.id)}" ${pp.assignPlatform === pl.id ? 'selected' : ''}>${esc(pl.name)} (${pp.accounts.filter((a) => a.platform === pl.id).length})</option>`).join('')}
              </select>
              <button class="btn-ghost btn-xs" id="ppBtnTestSpeed" title="一键并发检测当前列表节点的延迟并按快慢排序">⚡ 一键测延迟</button>
              ${pp.nodeTab !== 'import' ? `<button class="btn-ghost btn-xs" id="ppBtnVerifyExitIps" title="逐个探测代理节点真实落地出口 IP，自动识别并合并多入口同出口节点">🔍 验真出口去重</button>
              <button class="btn-ghost btn-xs" id="ppBtnAssignMissing" title="已有 IP 的账号不动，只给没有 IP 的 ${unassignedPlatCount} 个账号挑最空闲独立出口补全">✨ 仅补全未分配 (${unassignedPlatCount})</button>` : ''}
            </div>
          </div>

          ${pp.nodeTab === 'import' ? `
            <div class="pp-sub-row">
              <input id="ppSubUrl" class="wb-input" type="text" value="${esc(pp.draftSubUrl || '')}" placeholder="粘贴机场 Clash / VLESS / VMess / Trojan / HTTP 订阅链接（清空链接即清空下方暂存列表）..." />
              ${pp.draftSubUrl ? `<button id="ppBtnClearSubUrl" class="btn-ghost btn-xs" title="清空订阅链接与下方暂存节点">✕ 清空</button>` : ''}
              <button id="ppBtnFetchSub" class="btn-primary btn-xs">📥 拉取解析</button>
            </div>
            <div class="pp-filter-row" style="margin-top:6px;">
              <input id="ppNodeFilter" class="wb-input" type="text" value="${esc(pp.nodeFilter)}" placeholder="按地区/关键词过滤暂存节点，如：美国|日本|新加坡" />
              <button class="btn-ghost btn-xs" id="ppBtnSelMatch">仅选匹配</button>
              <button class="btn-ghost btn-xs" id="ppBtnSelAll">全选有效</button>
              <button class="btn-ghost btn-xs" id="ppBtnSelNone">全不选</button>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:6px 0 8px;padding:7px 10px;border:1px solid var(--border,#e2e8f0);border-radius:10px;background:var(--surface-2,#f8fafc);">
              <span style="font-size:12px;color:var(--text-dim,#64748b);font-weight:600;white-space:nowrap;">保存有效节点到：</span>
              <select id="ppSaveTargetPool" class="wb-select" style="height:28px;padding:2px 8px;font-size:12px;min-width:170px;">
                ${pp.pools.map((p) => `<option value="${esc(p.id)}" ${(pp.saveTargetPoolId || pool.id) === p.id ? 'selected' : ''}>${p.id === pool.id ? `当前池：${esc(p.name)}` : `追加到：${esc(p.name)}`} (${(p.subNodes?.length || 0) + (p.manualNodes?.length || 0)})</option>`).join('')}
                <option value="__NEW__" ${pp.saveTargetPoolId === '__NEW__' ? 'selected' : ''}>➕ 新建代理池并保存...</option>
              </select>
              ${pp.saveTargetPoolId === '__NEW__' ? `<input id="ppNewPoolNameDraft" class="wb-input" type="text" value="${esc(pp.newPoolNameDraft)}" placeholder="输入新代理池名称（如：悦通 / 飞兔云）" style="width:200px;height:28px;padding:2px 8px;font-size:12px;" />` : ''}
              <button class="btn-primary btn-xs" id="ppBtnSaveDraftToPool" ${pp.draftSubNodes.length ? '' : 'disabled'}>💾 保存有效节点 (${pp.draftSubNodes.filter((n) => n.enabled !== false && !n.localDead && !(typeof n.latencyMs === 'number' && n.latencyMs < 0)).length})</button>
              <span style="font-size:11px;color:var(--text-dim,#64748b);">保存后自动清空订阅框与下方列表，方便继续粘贴下一个机场</span>
            </div>
          ` : (pp.nodeTab === 'pool' ? `
            <div class="pp-filter-row">
              <input id="ppNodeFilter" class="wb-input" type="text" value="${esc(pp.nodeFilter)}" placeholder="按地区/关键词过滤已入池节点，如：美国|日本|新加坡" />
              <button class="btn-ghost btn-xs" id="ppBtnSelMatch">仅选匹配</button>
              <button class="btn-ghost btn-xs" id="ppBtnSelAll">全选有效</button>
              <button class="btn-ghost btn-xs" id="ppBtnSelNone">清空勾选</button>
              <button class="btn-ghost btn-xs" id="ppBtnSavePool">💾 清理并保存池</button>
            </div>
          ` : `
            <div class="pp-manual-box">
              <textarea id="ppManualInput" class="wb-textarea" rows="3" placeholder="每行粘贴一条手动代理，支持：&#10;http://127.0.0.1:43001&#10;socks5://user:pass@1.2.3.4:1080&#10;vless://... 或 host:port:user:pass"></textarea>
              <div style="display:flex;justify-content:flex-end;gap:6px;">
                <button id="ppBtnAddManual" class="btn-primary btn-xs">+ 解析并加入手动节点</button>
              </div>
            </div>
            <div class="pp-filter-row" style="margin-top:6px;">
              <input id="ppNodeFilter" class="wb-input" type="text" value="${esc(pp.nodeFilter)}" placeholder="按地区/关键词过滤手动节点..." />
              <button class="btn-ghost btn-xs" id="ppBtnSelAll">全选有效</button>
              <button class="btn-ghost btn-xs" id="ppBtnSelNone">清空勾选</button>
              <button class="btn-ghost btn-xs" id="ppBtnSavePool">💾 清理并保存池</button>
            </div>
          `)}
          ${regionList.length ? `
          <div class="pp-region-bar" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:-2px 0 8px;">
            <span style="font-size:11px;color:var(--text-dim,#64748b);">地区多选:</span>
            <span class="wb-badge info" style="font-weight:600;">已选 ${shownNodes.length} 个 IP${pp.selectedRegions.length ? ` · ${pp.selectedRegions.length} 地区` : ''}</span>
            ${pp.nodeTab !== 'import' ? `<button type="button" class="btn-primary btn-xs" id="ppBtnAssignByRegion" style="padding:2px 8px;font-size:11px;" title="优先保持已有 Muse 账号的原绑定节点/出口 IP 不变，只给未分配、失效或撞号超标的账号重新分配">🎲 一键防撞随机分配给 Muse (${shownNodes.length} IP · 记忆保原IP)</button>` : ''}
            <button type="button" class="wb-chip ${pp.selectedRegions.length === 0 ? 'is-active' : ''}" data-pp-region="__ALL__">全部 (${curNodes.length})</button>
            ${regionList.map(([reg, cnt]) => `<button type="button" class="wb-chip ${pp.selectedRegions.includes(reg) ? 'is-active' : ''}" data-pp-region="${esc(reg)}">${esc(reg)} (${cnt})</button>`).join('')}
          </div>` : ''}

          <div id="ppTestProgressWrap" style="display:none;margin:0 0 8px;padding:8px 10px;border:1px solid var(--border,#e2e8f0);border-radius:10px;background:var(--surface,#fff);">
            <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;margin-bottom:5px;">
              <strong id="ppTestProgText">测速中 0/0</strong>
              <span id="ppTestFastest" class="wb-badge ok" style="display:none;"></span>
            </div>
            <div style="height:5px;border-radius:999px;background:#e2e8f0;overflow:hidden;">
              <div id="ppTestProgBar" style="height:100%;width:0%;background:#2563eb;transition:width 0.12s ease;"></div>
            </div>
          </div>

          <div class="pp-node-list">
            ${shownNodes.length ? [...shownNodes].sort((a, b) => {
              const rank = (x) => {
                if (x.localDead) return 300000;
                if (typeof x.latencyMs === 'number' && x.latencyMs > 0) return x.latencyMs;
                if (typeof x.latencyMs === 'number' && x.latencyMs < 0) return 200000;
                return 100000;
              };
              return rank(a) - rank(b);
            }).map((n) => {
              const dupCnt = n.exitIp ? (exitIpFreq.get(n.exitIp) || 0) : 0;
              return `
              <label class="pp-node-item" style="${n.localDead ? 'opacity:0.55;' : ''}">
                <input type="checkbox" data-pp-node="${esc(n.id)}" ${n.enabled !== false ? 'checked' : ''} />
                <span class="pp-proto-tag">${esc(n.protocol || 'PROXY')}</span>
                <span class="pp-node-name">${esc(decodeNodeName(n.name))}</span>
                <span class="pp-node-addr wb-mono">${esc(n.directProxy || `:${n._localPort} → ${n.server}:${n.port}`)}</span>
                ${n.exitIp ? `<span class="wb-badge ${dupCnt > 1 ? 'warn' : 'info'} wb-mono" title="${dupCnt > 1 ? `有 ${dupCnt} 个节点共享此落地出口 IP，分配时已自动合并去重` : '已验真独立落地出口 IP'}">出口 ${esc(n.exitIp)}${dupCnt > 1 ? ` (${dupCnt}同出口)` : ''}</span>` : ''}
                ${n.localDead ? '<span class="wb-badge danger" data-pp-lat="' + esc(n.id) + '" title="本地 Clash/Mihomo 未监听此端口，分配时将自动跳过">端口未监听</span>' : (n.latencyMs !== null && n.latencyMs !== undefined ? `<span class="wb-badge ${n.latencyMs < 0 ? 'danger' : (n.latencyMs < 350 ? 'ok' : 'warn')}" data-pp-lat="${esc(n.id)}">${n.latencyMs < 0 ? '超时' : `${n.latencyMs}ms`}</span>` : `<span class="wb-badge muted" data-pp-lat="${esc(n.id)}" style="display:none;"></span>`)}
                <button type="button" class="wb-room-del" data-pp-delnode="${esc(n.id)}" title="删除该节点">✕</button>
              </label>`;
            }).join('') : `<div class="wb-empty">${pp.nodeTab === 'import' ? '粘贴上方机场订阅链接点「拉取解析」→「一键测延迟」→「保存有效节点」；清空订阅链接后此处自动保持干净' : (pp.nodeTab === 'pool' ? '当前代理池暂无已保存节点，请切到「📥 订阅拉取测速」导入并保存有效节点' : '在上方粘贴手动代理地址点「解析并加入」')}</div>`}
          </div>
          <div style="margin-top:10px;padding:10px 12px;border:1px solid var(--border,#e2e8f0);border-radius:10px;background:var(--surface-2,#f8fafc);display:flex;flex-direction:column;gap:6px;font-size:12px;">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" id="ppOptBypassTun" ${pool.bypassTun !== false ? 'checked' : ''} />
              <span>直连物理网卡（绕过本机 Clash / TUN 虚拟网卡，防止双层代理套娃）</span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" id="ppOptRotateMode" ${pool.rotateMode ? 'checked' : ''} />
              <span>按连接自动切换出口（适配动态住宅代理，避免同节点长连接撞车）</span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" id="ppOptIpv6" ${pool.enableIpv6 ? 'checked' : ''} />
              <span>启用 IPv4 / IPv6 双栈解析（对全部订阅池生效，关闭则仅走 IPv4 更稳）</span>
            </label>
          </div>
          <div style="margin-top:8px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <span style="font-size:11.5px;color:var(--text-dim,#64748b);font-weight:600;">联动默认时区：</span>
            ${[
              ['auto', '按节点自动'],
              ['', '跟随系统'],
              ['America/New_York', '纽约'],
              ['America/Los_Angeles', '洛杉矶'],
              ['Europe/London', '伦敦'],
              ['Asia/Tokyo', '东京'],
              ['Asia/Singapore', '新加坡'],
              ['Asia/Shanghai', '上海'],
            ].map(([val, lbl]) => `<button type="button" class="wb-chip ${(pool.defaultTimezone || '') === val ? 'is-active' : ''}" data-pp-tz="${esc(val)}">${esc(lbl)}</button>`).join('')}
          </div>
          ${(() => {
            const batchAccts = pp.assignPlatform === 'all'
              ? pp.accounts.filter((a) => !a.isLocalDesktop)
              : pp.accounts.filter((a) => a.platform === pp.assignPlatform);
            const allEnabledNodes = [
              ...(pool.manualNodes || []).map((n, i) => ({ ...n, _addr: n.directProxy || `http://127.0.0.1:${basePort + subOffset + i}` })),
              ...(pool.subNodes || []).map((n, i) => ({ ...n, _addr: n.directProxy || `http://127.0.0.1:${basePort + i}` })),
            ].filter((n) => n.enabled !== false && !n.localDead).sort((a, b) => {
              const rank = (x) => {
                if (typeof x.latencyMs === 'number' && x.latencyMs > 0) return x.latencyMs;
                if (typeof x.latencyMs === 'number' && x.latencyMs < 0) return 200000;
                return 100000;
              };
              return rank(a) - rank(b);
            });
            const boundCounts = new Map();
            const boundNames = new Map();
            for (const a of pp.accounts) {
              if (!a.proxy) continue;
              boundCounts.set(a.proxy, (boundCounts.get(a.proxy) || 0) + 1);
              if (!boundNames.has(a.proxy)) boundNames.set(a.proxy, []);
              boundNames.get(a.proxy).push(a.name);
            }
            const selCount = batchAccts.filter((a) => pp.selectedAcctIds.has(a.id)).length;
            return `
            <div style="margin-top:12px;padding:10px 12px;border:1px solid var(--border,#e2e8f0);border-radius:10px;background:var(--card-bg,#fff);">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                <strong id="ppBatchHdrCount" style="font-size:12.5px;">手动分配账号节点（已选 ${selCount} / ${batchAccts.length}）</strong>
                <div style="display:flex;gap:8px;font-size:12px;">
                  <button type="button" class="btn-ghost btn-xs" id="ppBatchSelAll">全选</button>
                  <button type="button" class="btn-ghost btn-xs" id="ppBatchSelUnassigned">仅未配代理</button>
                  <button type="button" class="btn-ghost btn-xs" id="ppBatchSelNone" title="清空当前全部账号已绑定的代理节点（会自动记住原节点与出口 IP，下次随机分配优先恢复原 IP）">清空</button>
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;">
                <select id="ppBatchNodePick" class="wb-select" style="flex:1;padding:6px 8px;">
                  ${allEnabledNodes.length ? allEnabledNodes.map((n) => {
                    const cname = decodeNodeName(n.name).replace(/\s*\(\d{4,5}\)\s*$/, '');
                    const lat = typeof n.latencyMs === 'number' ? n.latencyMs : null;
                    const latTxt = lat === null ? ' · 未测' : (lat > 0 ? ` · ${lat}ms` : ' · 超时');
                    const owners = boundNames.get(n._addr) || [];
                    const ownerPrev = owners.length <= 2 ? owners.join(', ') : `${owners.slice(0, 2).join(', ')} 等`;
                    const suffix = owners.length ? ` （绑 ${owners.length}：${ownerPrev}）` : '';
                    const sel = pp.batchNodeAddr === n._addr ? 'selected' : '';
                    return `<option value="${esc(n._addr)}" data-tz="${esc(n.regionTz || '')}" ${sel}>${esc(cname)}${latTxt}${suffix}</option>`;
                  }).join('') : '<option value="">暂无可用节点，请先同步 Clash 或拉取订阅</option>'}
                </select>
                <button type="button" class="btn-primary btn-xs" id="ppBtnBatchPin">📌 批量指定</button>
              </div>
              <div class="pp-batch-acct-list" style="max-height:220px;overflow-y:auto;display:flex;flex-direction:column;gap:5px;border-top:1px solid var(--border,#f1f5f9);padding-top:6px;">
                ${batchAccts.map((a) => {
                  const curProxy = String(a.proxy || '').trim();
                  const hasMatch = allEnabledNodes.some((n) => n._addr === curProxy);
                  return `
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 6px;border-radius:7px;font-size:12px;border:1px solid ${pp.selectedAcctIds.has(a.id) ? '#60a5fa' : 'transparent'};background:${pp.selectedAcctIds.has(a.id) ? 'rgba(59,130,246,0.06)' : 'transparent'};">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer;min-width:110px;">
                      <input type="checkbox" data-pp-batch-acct="${esc(a.id)}" ${pp.selectedAcctIds.has(a.id) ? 'checked' : ''} />
                      <span class="wb-badge muted" style="font-size:10.5px;">${esc(a.platform)}</span>
                      <span style="font-weight:500;">${esc(a.name)}</span>
                    </label>
                    <select class="wb-select" data-pp-row-pick="${esc(a.id)}" style="max-width:280px;flex:1;padding:3px 6px;font-size:11.5px;height:28px;">
                      <option value="">${curProxy && !hasMatch ? `当前：${esc(curProxy)}` : '未配代理（点此选择）'}</option>
                      ${allEnabledNodes.map((n) => {
                        const cname = decodeNodeName(n.name).replace(/\s*\(\d{4,5}\)\s*$/, '');
                        const lat = typeof n.latencyMs === 'number' ? n.latencyMs : null;
                        const latTxt = lat === null ? ' · 未测' : (lat > 0 ? ` · ${lat}ms` : ' · 超时');
                        const cnt = boundCounts.get(n._addr) || 0;
                        const suffix = cnt ? ` (${cnt})` : '';
                        return `<option value="${esc(n._addr)}" data-tz="${esc(n.regionTz || '')}" ${curProxy === n._addr ? 'selected' : ''}>${esc(cname)}${latTxt}${suffix}</option>`;
                      }).join('')}
                    </select>
                  </div>`;
                }).join('')}
              </div>
            </div>`;
          })()}` : ''}
        </section>
      </div>
    `;

    bindEvents(root, pool);
    const restoreScroll = () => {
      const nextNodeList = root.querySelector('.pp-node-list');
      if (nextNodeList && prevNodeScroll > 0) nextNodeList.scrollTop = prevNodeScroll;
      const nextAcctList = root.querySelector('.pp-acct-list');
      if (nextAcctList && prevAcctScroll > 0) nextAcctList.scrollTop = prevAcctScroll;
      const nextLeft = root.querySelector('.pp-left');
      if (nextLeft && prevLeftScroll > 0) nextLeft.scrollTop = prevLeftScroll;
      const nextRight = root.querySelector('.pp-right');
      if (nextRight && prevRightScroll > 0) nextRight.scrollTop = prevRightScroll;
      const nextBatchList = root.querySelector('.pp-batch-acct-list');
      if (nextBatchList && prevBatchScroll > 0) nextBatchList.scrollTop = prevBatchScroll;
    };
    restoreScroll();
    requestAnimationFrame(restoreScroll);
  }

  function openCollisionFixModal(activePool) {
    let overlay = document.getElementById('ppCollisionModal');
    if (overlay) overlay.remove();
    const maxPerIp = 3;
    const ipGroups = new Map();
    for (const a of (pp.accounts || [])) {
      if (a.platform !== 'muse') continue;
      const ip = String(a.lastIp || '').trim();
      if (!ip) continue;
      if (!ipGroups.has(ip)) ipGroups.set(ip, []);
      ipGroups.get(ip).push(a);
    }
    const overGroups = Array.from(ipGroups.entries())
      .filter(([, arr]) => arr.length > maxPerIp)
      .sort((a, b) => b[1].length - a[1].length);

    const allNodes = [];
    const boundCounts = new Map();
    for (const a of (pp.accounts || [])) {
      if (a.proxy) boundCounts.set(a.proxy, (boundCounts.get(a.proxy) || 0) + 1);
    }
    for (const p of (pp.pools || [])) {
      const baseP = Number(p.basePort) || 45001;
      const subs = Array.isArray(p.subNodes) ? p.subNodes : [];
      subs.forEach((n, i) => {
        if (n.enabled === false || n.localDead) return;
        allNodes.push({ ...n, _addr: n.directProxy || `http://127.0.0.1:${baseP + i}` });
      });
      (p.manualNodes || []).forEach((n, i) => {
        if (n.enabled === false || n.localDead) return;
        allNodes.push({ ...n, _addr: n.directProxy || `http://127.0.0.1:${baseP + subs.length + i}` });
      });
    }
    allNodes.sort((a, b) => {
      const rank = (x) => (typeof x.latencyMs === 'number' && x.latencyMs > 0) ? x.latencyMs : ((typeof x.latencyMs === 'number' && x.latencyMs < 0) ? 200000 : 100000);
      return rank(a) - rank(b);
    });

    overlay = document.createElement('div');
    overlay.id = 'ppCollisionModal';
    overlay.className = 'modal';
    overlay.innerHTML = `
      <div class="modal-card" style="width:min(720px,94vw);max-height:84vh;display:flex;flex-direction:column;">
        <div class="modal-hdr">
          <span>⚠️ 撞 IP 超上限详情（共 ${overGroups.length} 组 · 直接下拉改绑节点）</span>
          <button type="button" class="icon-btn" id="ppColCloseX">✕</button>
        </div>
        <div class="modal-body" style="overflow-y:auto;display:flex;flex-direction:column;gap:12px;">
          ${overGroups.length ? overGroups.map(([ip, accts]) => `
            <div style="border:1px solid rgba(239,68,68,0.28);border-radius:10px;padding:10px 12px;background:rgba(254,242,242,0.45);">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                <strong class="wb-mono" style="font-size:13px;color:#b91c1c;">🌐 出口 IP：${esc(ip)}</strong>
                <span class="wb-badge danger">共用 ${accts.length} 号（上限 ${maxPerIp}）</span>
              </div>
              <div style="display:flex;flex-direction:column;gap:6px;">
                ${accts.map((a) => {
                  const curP = String(a.proxy || '').trim();
                  return `
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--surface,#fff);padding:6px 8px;border-radius:8px;border:1px solid var(--border,#e2e8f0);">
                    <span style="font-size:12.5px;font-weight:600;min-width:110px;">${esc(a.name)} <span class="wb-badge muted" style="font-size:10px;">${esc(a.platform)}</span></span>
                    <select class="wb-select" data-col-pick="${esc(a.id)}" style="flex:1;max-width:420px;height:30px;font-size:12px;">
                      <option value="">-- 选择新节点 --</option>
                      ${allNodes.map((n) => {
                        const cname = decodeNodeName(n.name).replace(/\s*\(\d{4,5}\)\s*$/, '');
                        const lat = typeof n.latencyMs === 'number' ? n.latencyMs : null;
                        const latTxt = lat === null ? ' · 未测' : (lat > 0 ? ` · ${lat}ms` : ' · 超时');
                        const cnt = boundCounts.get(n._addr) || 0;
                        const ipTag = n.exitIp ? ` [${n.exitIp}]` : '';
                        return `<option value="${esc(n._addr)}" data-tz="${esc(n.regionTz || '')}" data-exit-ip="${esc(n.exitIp || '')}" ${curP === n._addr ? 'selected' : ''}>${esc(cname)}${latTxt}${ipTag}${cnt ? ` (绑${cnt})` : ''}</option>`;
                      }).join('')}
                    </select>
                  </div>`;
                }).join('')}
              </div>
            </div>
          `).join('') : '<div class="wb-empty">🎉 当前所有账号均无撞 IP 超上限！</div>'}
        </div>
        <div class="modal-ftr">
          <button type="button" class="btn-primary" id="ppColCloseBtn">完成</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('#ppColCloseX')?.addEventListener('click', close);
    overlay.querySelector('#ppColCloseBtn')?.addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelectorAll('[data-col-pick]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const acctId = sel.getAttribute('data-col-pick');
        const nextProxy = sel.value || '';
        const opt = sel.options[sel.selectedIndex];
        const tz = opt?.dataset?.tz || '';
        const nextExitIp = opt?.dataset?.exitIp || '';
        const acct = pp.accounts.find((a) => a.id === acctId);
        if (!acct || !nextProxy) return;
        const patch = { proxy: nextProxy };
        if (tz) patch.fingerprint = { timezone: tz };
        if (nextExitIp) patch.lastIp = nextExitIp;
        await window.musehub?.updateAccount?.(acctId, patch);
        toast(`✅ 已将 ${acct.name} 改绑至新节点`);
        await loadData();
        render();
        openCollisionFixModal(activePool);
      });
    });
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
    $('ppBtnShowCollisions')?.addEventListener('click', () => {
      openCollisionFixModal(pool);
    });

    $('ppOptBypassTun')?.addEventListener('change', async (e) => {
      pool.bypassTun = e.target.checked;
      await persistPool(pool);
      toast(pool.bypassTun ? '✅ 已开启直连物理网卡（自动绕过系统 TUN）' : '已关闭直连物理网卡');
    });
    $('ppOptRotateMode')?.addEventListener('change', async (e) => {
      pool.rotateMode = e.target.checked;
      await persistPool(pool);
      toast(pool.rotateMode ? '✅ 已开启按连接自动切换出口' : '已关闭按连接切换');
    });
    $('ppOptIpv6')?.addEventListener('change', async (e) => {
      pool.enableIpv6 = e.target.checked;
      await persistPool(pool);
      toast(pool.enableIpv6 ? '✅ 已启用 IPv4/IPv6 双栈解析' : '已切换为纯 IPv4 解析');
    });

    root.querySelectorAll('[data-pp-row-pick]').forEach((sel) => {
      sel.addEventListener('change', async () => {
        const acctId = sel.getAttribute('data-pp-row-pick');
        const nextProxy = sel.value || '';
        const opt = sel.options[sel.selectedIndex];
        const tz = opt?.dataset?.tz || '';
        const acct = pp.accounts.find((a) => a.id === acctId);
        if (!acct) return;
        const patch = { proxy: nextProxy };
        if (tz) patch.fingerprint = { timezone: tz };
        try {
          await window.musehub?.updateAccount?.(acctId, patch);
          toast(nextProxy ? `✅ 已为 ${acct.name} 绑定节点` : `已清空 ${acct.name} 的代理`);
          await loadData();
          render();
        } catch (err) {
          toast(`绑定失败：${err?.message || err}`);
        }
      });
    });

    root.querySelectorAll('[data-pp-pool]').forEach((el) => el.addEventListener('click', () => {
      pp.activePoolId = el.dataset.ppPool;
      if (pp.saveTargetPoolId !== '__NEW__') pp.saveTargetPoolId = el.dataset.ppPool;
      const picked = pp.pools.find((p) => p.id === pp.activePoolId);
      if (!pp.draftSubNodes.length && picked && ((picked.subNodes?.length || 0) > 0)) {
        pp.nodeTab = 'pool';
      }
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
      const maxPort = pp.pools.reduce((m, p) => Math.max(m, Number(p.basePort) || 45001), 45001);
      const created = await persistPool({
        name: `代理池-${pp.pools.length + 1}`,
        subUrl: '',
        basePort: maxPort + 100,
        defaultTimezone: 'auto',
        subNodes: [],
        manualNodes: [],
      });
      if (created) {
        pp.activePoolId = created.id;
        pp.saveTargetPoolId = created.id;
        toast(`✅ 已新建「${created.name}」`);
        render();
      }
    };
    $('ppBtnNewPool')?.addEventListener('click', newPool);
    $('ppBtnNewPoolTop')?.addEventListener('click', newPool);

    if (!pool) return;
    const syncPoolFields = () => {
      pool.name = ($('ppPoolName')?.value || pool.name).trim() || pool.name;
      pool.basePort = Number($('ppBasePort')?.value) || 45001;
      if ($('ppDefaultTz')) pool.defaultTimezone = $('ppDefaultTz').value ?? '';
    };
    $('ppPoolName')?.addEventListener('change', async () => {
      syncPoolFields();
      await persistPool(pool);
      render();
    });
    $('ppBtnSavePool')?.addEventListener('click', async () => {
      syncPoolFields();
      const isCleanKeep = (n) => n.enabled !== false && !n.localDead && !(typeof n.latencyMs === 'number' && n.latencyMs < 0);
      const beforeSub = (pool.subNodes || []).length;
      const beforeMan = (pool.manualNodes || []).length;
      pool.subNodes = (pool.subNodes || []).filter(isCleanKeep);
      pool.manualNodes = (pool.manualNodes || []).filter(isCleanKeep);
      const kept = pool.subNodes.length + pool.manualNodes.length;
      const dropped = (beforeSub + beforeMan) - kept;
      await persistPool(pool);
      toast(`✅ 已保存代理池「${pool.name}」：保留 ${kept} 个有效节点${dropped ? `，已清除 ${dropped} 个超时/未勾选节点` : ''}`);
      render();
    });
    $('ppBtnDelPool')?.addEventListener('click', async () => {
      if (pp.pools.length <= 1) return toast('至少保留 1 个代理池');
      await window.musehub?.deleteProxyPool?.(pool.id);
      pp.activePoolId = null;
      if (pp.saveTargetPoolId === pool.id) pp.saveTargetPoolId = '';
      toast(`已删除代理池「${pool.name}」`);
      render();
    });

    $('ppSubUrl')?.addEventListener('input', (e) => {
      const val = e.target.value;
      const prevEmpty = !pp.draftSubUrl.trim();
      pp.draftSubUrl = val;
      if (!val.trim() && pp.draftSubNodes.length > 0) {
        pp.draftSubNodes = [];
        pp.selectedRegions = [];
        render().then(() => reFocus('ppSubUrl', 0));
      } else if (prevEmpty !== !val.trim()) {
        const pos = e.target.selectionStart || 0;
        render().then(() => reFocus('ppSubUrl', pos));
      }
    });
    $('ppBtnClearSubUrl')?.addEventListener('click', () => {
      pp.draftSubUrl = '';
      pp.draftSubNodes = [];
      pp.selectedRegions = [];
      toast('已清空订阅链接与暂存列表，已保存节点保留在代理池中');
      render();
    });
    $('ppSaveTargetPool')?.addEventListener('change', (e) => {
      pp.saveTargetPoolId = e.target.value;
      render();
    });
    $('ppNewPoolNameDraft')?.addEventListener('input', (e) => {
      pp.newPoolNameDraft = e.target.value;
    });

    $('ppBtnFetchSub')?.addEventListener('click', async () => {
      const url = ($('ppSubUrl')?.value || pp.draftSubUrl || '').trim();
      pp.draftSubUrl = url;
      if (!url) return toast('请先粘贴订阅链接');
      toast('📥 正在拉取并解析机场订阅节点...');
      const res = await window.musehub?.fetchProxySub?.(url);
      if (!res?.ok) return toast(`解析失败: ${res?.error || '无法连接订阅地址'}`);
      pp.draftSubNodes = Array.isArray(res.nodes) ? res.nodes : [];
      pp.selectedRegions = [];
      const hashIdx = url.indexOf('#');
      if (hashIdx >= 0 && !pp.newPoolNameDraft) {
        try { pp.newPoolNameDraft = decodeURIComponent(url.slice(hashIdx + 1)).trim(); } catch {}
      }
      const skipNote = res.skippedUnsupported ? `，已自动过滤 ${res.skippedUnsupported} 个不支持地区` : '';
      toast(`✅ 拉取到 ${pp.draftSubNodes.length} 个暂存节点${skipNote}，请点「⚡ 一键测延迟」后保存有效节点`);
      render();
    });

    $('ppBtnSaveDraftToPool')?.addEventListener('click', async () => {
      const isCleanKeep = (n) => n.enabled !== false && !n.localDead && !(typeof n.latencyMs === 'number' && n.latencyMs < 0);
      const validNodes = (pp.draftSubNodes || []).filter(isCleanKeep);
      if (!validNodes.length) {
        return toast('没有可保存的有效节点（请先勾选有效节点，超时节点不会保存）');
      }
      let targetPool = null;
      const targetId = pp.saveTargetPoolId || pool.id;
      if (targetId === '__NEW__') {
        const maxPort = pp.pools.reduce((m, p) => Math.max(m, Number(p.basePort) || 45001), 45001);
        const newName = (pp.newPoolNameDraft || '').trim() || `代理池-${pp.pools.length + 1}`;
        targetPool = await persistPool({
          name: newName,
          subUrl: '',
          basePort: maxPort + 100,
          defaultTimezone: 'auto',
          subNodes: [],
          manualNodes: [],
        });
        if (!targetPool) return toast('新建代理池失败');
        pp.activePoolId = targetPool.id;
      } else {
        targetPool = pp.pools.find((p) => p.id === targetId) || pool;
      }

      const existing = Array.isArray(targetPool.subNodes) ? [...targetPool.subNodes] : [];
      const keyOf = (n) => n.directProxy || `${n.server || ''}:${n.port || ''}:${n.name || ''}`;
      const seenMap = new Map(existing.map((n) => [keyOf(n), n]));
      let added = 0;
      let updated = 0;
      for (const n of validNodes) {
        const k = keyOf(n);
        const prev = seenMap.get(k);
        if (prev) {
          Object.assign(prev, n, { id: prev.id, enabled: true, localDead: false });
          updated++;
        } else {
          const copy = { ...n, enabled: true, localDead: false };
          seenMap.set(k, copy);
          existing.push(copy);
          added++;
        }
      }
      targetPool.subNodes = existing;
      targetPool.subUrl = '';
      await persistPool(targetPool);

      const skipped = (pp.draftSubNodes || []).length - validNodes.length;
      pp.draftSubUrl = '';
      pp.draftSubNodes = [];
      pp.newPoolNameDraft = '';
      pp.selectedRegions = [];
      pp.saveTargetPoolId = targetPool.id;
      toast(`✅ 已保存到「${targetPool.name}」：新增 ${added} 个${updated ? `、更新 ${updated} 个` : ''}（池内共 ${targetPool.subNodes.length} 个${skipped ? `，已剔除 ${skipped} 个超时/未勾选` : ''}），订阅框已清空`);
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

    const isImportTab = pp.nodeTab === 'import';
    const nodeKey = pp.nodeTab === 'manual' ? 'manualNodes' : 'subNodes';
    const getCurListRef = () => (isImportTab ? pp.draftSubNodes : (pool[nodeKey] || []));
    const setCurListRef = async (nextArr) => {
      if (isImportTab) {
        pp.draftSubNodes = nextArr;
      } else {
        pool[nodeKey] = nextArr;
        await persistPool(pool);
      }
    };

    root.querySelectorAll('[data-pp-node]').forEach((chk) => chk.addEventListener('change', async () => {
      const target = getCurListRef().find((n) => n.id === chk.dataset.ppNode);
      if (target) target.enabled = chk.checked;
      if (isImportTab) {
        const saveBtn = $('ppBtnSaveDraftToPool');
        if (saveBtn) {
          const cnt = pp.draftSubNodes.filter((n) => n.enabled !== false && !n.localDead && !(typeof n.latencyMs === 'number' && n.latencyMs < 0)).length;
          saveBtn.textContent = `💾 保存有效节点 (${cnt})`;
        }
      } else {
        await persistPool(pool);
      }
    }));
    root.querySelectorAll('[data-pp-delnode]').forEach((btn) => btn.addEventListener('click', async (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      await setCurListRef(getCurListRef().filter((n) => n.id !== btn.dataset.ppDelnode));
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
      getCurListRef().forEach((n) => {
        const isBad = Boolean(n.localDead) || (typeof n.latencyMs === 'number' && n.latencyMs < 0);
        n.enabled = !isBad && matchNode(n);
      });
      if (!isImportTab) await persistPool(pool);
      render();
    });
    $('ppBtnSelAll')?.addEventListener('click', async () => {
      getCurListRef().forEach((n) => {
        const isBad = Boolean(n.localDead) || (typeof n.latencyMs === 'number' && n.latencyMs < 0);
        n.enabled = !isBad;
      });
      if (!isImportTab) await persistPool(pool);
      render();
    });
    $('ppBtnSelNone')?.addEventListener('click', async () => {
      getCurListRef().forEach((n) => { n.enabled = false; });
      if (!isImportTab) await persistPool(pool);
      render();
    });

    $('ppBtnSyncClash')?.addEventListener('click', async () => {
      syncPoolFields();
      const btn = $('ppBtnSyncClash');
      if (btn) { btn.disabled = true; btn.textContent = '🔄 同步中...'; }
      const res = await window.musehub?.syncClashProxyPool?.();
      if (btn) { btn.disabled = false; btn.textContent = '🔄 同步本机 Clash'; }
      if (!res?.ok || !res.nodes?.length) {
        return toast(`同步失败: ${res?.error || '未读取到 Clash 监听端口'}`);
      }
      pool.subNodes = res.nodes;
      await persistPool(pool);
      await window.refreshState?.();
      toast(`✅ 已从本机 Clash 同步 ${res.count} 个真实端口节点`);
      render();
    });

    root.querySelectorAll('[data-pp-tz]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        pool.defaultTimezone = btn.dataset.ppTz ?? '';
        const sel = $('ppDefaultTz');
        if (sel) sel.value = pool.defaultTimezone;
        await persistPool(pool);
        toast(`✅ 联动默认时区已设为：${btn.textContent}`);
        render();
      });
    });

    root.querySelectorAll('[data-pp-batch-acct]').forEach((chk) => {
      chk.addEventListener('change', () => {
        if (chk.checked) pp.selectedAcctIds.add(chk.dataset.ppBatchAcct);
        else pp.selectedAcctIds.delete(chk.dataset.ppBatchAcct);
        const row = chk.closest('div');
        if (row) {
          row.style.borderColor = chk.checked ? '#60a5fa' : 'transparent';
          row.style.background = chk.checked ? 'rgba(59,130,246,0.06)' : 'transparent';
        }
        const hdr = $('ppBatchHdrCount');
        if (hdr) {
          const total = root.querySelectorAll('[data-pp-batch-acct]').length;
          const checkedCnt = root.querySelectorAll('[data-pp-batch-acct]:checked').length;
          hdr.textContent = `手动分配账号节点（已选 ${checkedCnt} / ${total}）`;
        }
      });
    });
    $('ppBatchNodePick')?.addEventListener('change', (e) => {
      pp.batchNodeAddr = e.target.value;
    });
    $('ppBatchSelAll')?.addEventListener('click', () => {
      const list = pp.assignPlatform === 'all' ? pp.accounts.filter((a) => !a.isLocalDesktop) : pp.accounts.filter((a) => a.platform === pp.assignPlatform);
      list.forEach((a) => pp.selectedAcctIds.add(a.id));
      render();
    });
    $('ppBatchSelUnassigned')?.addEventListener('click', () => {
      pp.selectedAcctIds.clear();
      const list = pp.assignPlatform === 'all' ? pp.accounts.filter((a) => !a.isLocalDesktop) : pp.accounts.filter((a) => a.platform === pp.assignPlatform);
      list.filter((a) => !String(a.proxy || '').trim()).forEach((a) => pp.selectedAcctIds.add(a.id));
      render();
    });
    $('ppBatchSelNone')?.addEventListener('click', async () => {
      pp.selectedAcctIds.clear();
      const list = pp.assignPlatform === 'all'
        ? pp.accounts.filter((a) => a.platform === 'muse')
        : pp.accounts.filter((a) => a.platform === pp.assignPlatform);
      const boundList = list.filter((a) => String(a.proxy || '').trim());
      if (!boundList.length) {
        toast('当前列表账号均已未绑定节点');
        return render();
      }
      let cleared = 0;
      for (const a of boundList) {
        const patch = {
          proxy: '',
          proxyPoolId: '',
          proxyNodeName: '',
          rememberedProxy: String(a.proxy || a.rememberedProxy || '').trim(),
          rememberedNodeName: String(a.proxyNodeName || a.rememberedNodeName || '').trim(),
          rememberedExitIp: String(a.lastIp || a.rememberedExitIp || '').trim(),
        };
        await window.musehub?.updateAccount?.(a.id, patch);
        cleared++;
      }
      await window.refreshState?.();
      toast(`✅ 已清空 ${cleared} 个账号的代理绑定（已记住原节点/IP，下次随机分配优先恢复原 IP）`);
      render();
    });
    $('ppBtnBatchPin')?.addEventListener('click', async () => {
      const sel = $('ppBatchNodePick');
      const addr = sel?.value || '';
      if (!addr) return toast('请先在下拉框选择一个可用节点');
      const ids = Array.from(pp.selectedAcctIds);
      if (!ids.length) return toast('请先勾选至少一个要分配的账号');
      const optTz = sel?.options?.[sel.selectedIndex]?.dataset?.tz || '';
      const tzToUse = pool.defaultTimezone === 'auto' ? optTz : (pool.defaultTimezone || '');
      let okCnt = 0;
      for (const id of ids) {
        const acct = pp.accounts.find((a) => a.id === id);
        if (!acct) continue;
        const patch = { proxy: addr, proxyPoolId: pool.id };
        if (tzToUse && acct.fingerprint) {
          patch.fingerprint = { ...acct.fingerprint, timezone: tzToUse };
        }
        await window.musehub?.updateAccount?.(id, patch);
        okCnt++;
      }
      pp.batchNodeAddr = addr;
      await window.refreshState?.();
      toast(`✅ 已将 ${okCnt} 个账号批量指定到所选节点`);
      render();
    });

    $('ppBtnTestSpeed')?.addEventListener('click', async () => {
      syncPoolFields();
      const baseP = Number(pool.basePort) || 45001;
      const offset = pp.nodeTab === 'manual' ? (pool.subNodes?.length || 0) : 0;
      const srcList = getCurListRef();
      const list = srcList.map((n, idx) => ({ ...n, _origIdx: offset + idx }));
      if (!list.length) return toast('当前没有可测速节点');
      const wrap = $('ppTestProgressWrap');
      const txt = $('ppTestProgText');
      const bar = $('ppTestProgBar');
      const fastEl = $('ppTestFastest');
      if (wrap) wrap.style.display = 'block';
      if (txt) txt.textContent = `测速中 0/${list.length}`;
      if (bar) bar.style.width = '0%';
      if (fastEl) fastEl.style.display = 'none';

      let bestNode = null;
      const nodeById = new Map(srcList.map((n) => [n.id, n]));
      const unsub = window.musehub?.onProxyTestProgress?.((ev) => {
        if (!ev) return;
        const pct = ev.total ? Math.round((ev.done / ev.total) * 100) : 0;
        if (txt) txt.textContent = `测速中 ${ev.done}/${ev.total}`;
        if (bar) bar.style.width = `${pct}%`;
        const hit = ev.result;
        if (hit) {
          const target = nodeById.get(hit.id);
          if (target) {
            target.latencyMs = hit.latencyMs;
            target.localDead = hit.localListening === false;
            const badge = root.querySelector(`[data-pp-lat="${CSS.escape(hit.id)}"]`);
            if (badge) {
              badge.style.display = '';
              if (target.localDead) {
                badge.className = 'wb-badge danger';
                badge.textContent = '端口未监听';
              } else if (typeof hit.latencyMs === 'number' && hit.latencyMs > 0) {
                badge.className = `wb-badge ${hit.latencyMs < 350 ? 'ok' : 'warn'}`;
                badge.textContent = `${hit.latencyMs}ms`;
              } else {
                badge.className = 'wb-badge danger';
                badge.textContent = '超时';
              }
            }
            if (!target.localDead && typeof hit.latencyMs === 'number' && hit.latencyMs > 0) {
              if (!bestNode || hit.latencyMs < bestNode.ms) {
                bestNode = { name: decodeNodeName(target.name), ms: hit.latencyMs };
                if (fastEl) {
                  fastEl.style.display = 'inline-flex';
                  fastEl.textContent = `⚡ 最快: ${bestNode.name} · ${bestNode.ms}ms`;
                }
              }
            }
          }
        }
      });

      const res = await window.musehub?.testProxyNodes?.({
        nodes: list,
        basePort: baseP,
        bypassTun: pool.bypassTun !== false,
        enableIpv6: Boolean(pool.enableIpv6),
      });
      if (typeof unsub === 'function') unsub();
      if (res?.ok && Array.isArray(res.results)) {
        const map = new Map(res.results.map((r) => [r.id, r]));
        srcList.forEach((n) => {
          const hit = map.get(n.id);
          if (hit) {
            n.latencyMs = hit.latencyMs;
            n.localDead = hit.localListening === false;
            if (n.localDead || (typeof hit.latencyMs === 'number' && hit.latencyMs < 0)) {
              n.enabled = false;
            } else if (typeof hit.latencyMs === 'number' && hit.latencyMs > 0) {
              n.enabled = true;
            }
          }
        });
        if (!isImportTab) await persistPool(pool);
        const okCnt = res.results.filter((r) => r.localListening !== false && r.latencyMs > 0).length;
        toast(`✅ 测速完成：可用 ${okCnt}/${res.results.length}${bestNode ? ` · 最快 ${bestNode.ms}ms` : ''}${isImportTab ? '（已自动只勾选有效节点，点击「💾 保存有效节点」入池）' : ''}`);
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
      const curList = pp.nodeTab === 'manual' ? (pool.manualNodes || []) : (pool.subNodes || []);
      const hasRegionFilter = pp.selectedRegions.length > 0 || Boolean(pp.nodeFilter.trim());
      const allowedNodeIds = hasRegionFilter ? curList.filter((n) => matchNode(n) && n.enabled !== false).map((n) => n.id) : null;
      const alertRule = typeof window.AIHUBGetIpAlertRule === 'function' ? window.AIHUBGetIpAlertRule() : { maxPerIp: 3 };
      const assignBtn = $('ppBtnAssignByRegion');
      const prevBtnTxt = assignBtn ? assignBtn.textContent : '';
      if (assignBtn) { assignBtn.disabled = true; assignBtn.textContent = `⏳ 正在验真并分配 ${targets.length} 号...`; }
      toast(`🎲 正在验真出口 IP 并按最小负载防撞分配 ${targets.length} 个账号（约 3~8 秒）...`);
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
      if (assignBtn) { assignBtn.disabled = false; assignBtn.textContent = prevBtnTxt; }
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
    $('ppBtnAssignByRegion')?.addEventListener('click', () => {
      pp.assignPlatform = 'muse';
      doAssign('random', false, false);
    });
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
