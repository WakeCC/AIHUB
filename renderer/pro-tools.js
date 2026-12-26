/* ===== AIHUB Pro Tools (Fingerprint Audit / Geo-IP Locale Sync / Split Presets / Encrypted Backup / Desktop Notify) ===== */
(function initProTools() {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lsGet = (k, fb) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch { return fb; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

  const PRESETS_KEY = 'aihub_split_presets_v1';
  const NOTIFY_KEY = 'aihub_notify_cfg_v1';
  const BACKUP_LS_KEYS = [
    'aihub_wb_rooms_v1', 'aihub_wb_chat_v1', 'aihub_wb_batches_v1',
    'aihub_wb_approvals_v1', 'aihub_rail_order_v1', 'aihub_split_presets_v1', 'aihub_dock_split_v1',
  ];
  const PLATFORM_URLS = {
    muse: 'https://muse.ai', xhs: 'https://www.xiaohongshu.com', douyin: 'https://www.douyin.com',
    tiktok: 'https://www.tiktok.com', x: 'https://x.com', chatgpt: 'https://chatgpt.com',
    claude: 'https://claude.ai', gemini: 'https://gemini.google.com', deepseek: 'https://chat.deepseek.com',
  };
  const BUILTIN_PRESETS = [
    { id: 'builtin-video4', name: '🎬 视频生产 4屏', desc: '4 个 Muse 账号同屏并行出片与监控', targets: ['muse', 'muse', 'muse', 'muse'], builtin: true },
    { id: 'builtin-dist4', name: '📢 全平台分发 4屏', desc: '小红书 / 抖音 / TikTok / X 一键四屏发布', targets: ['xhs', 'douyin', 'tiktok', 'x'], builtin: true },
    { id: 'builtin-ai4', name: '🤖 AI 对比 4屏', desc: 'ChatGPT / Claude / Gemini / DeepSeek 同屏对照', targets: ['chatgpt', 'claude', 'gemini', 'deepseek'], builtin: true },
  ];

  let activeTab = 'audit';
  let notifyTimer = null;
  let lastAlertSig = '';

  function toast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._ptTimer);
    el._ptTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function appendLog(id, msg, reset = false) {
    const el = $(id);
    if (!el) return;
    const t = new Date().toTimeString().slice(0, 8);
    el.textContent = reset ? `[${t}] ${msg}` : `${el.textContent}\n[${t}] ${msg}`;
    el.scrollTop = el.scrollHeight;
  }

  function getWebview(accountId) {
    return document.querySelector(`webview[data-account-id="${accountId}"]`) ||
      document.querySelector(`.wv-cell[data-id="${accountId}"] webview`);
  }

  async function getAccounts() {
    const st = await window.musehub?.getState?.();
    return Array.isArray(st?.accounts) ? st.accounts : [];
  }

  function setTab(tab) {
    activeTab = tab;
    document.querySelectorAll('#modalProTools .pt-tab-btn').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.ptTab === tab);
    });
    const map = { audit: 'ptPaneAudit', locale: 'ptPaneLocale', presets: 'ptPanePresets', backup: 'ptPaneBackup', notify: 'ptPaneNotify' };
    Object.entries(map).forEach(([k, id]) => $(id)?.classList.toggle('hidden', k !== tab));
    if (tab === 'audit') runAudit();
    else if (tab === 'locale') renderLocaleTab();
    else if (tab === 'presets') renderPresetsTab();
  }

  // ===== Tab 1: Fingerprint & Leak Audit =====
  async function runAudit() {
    const body = $('ptAuditBody');
    if (!body) return;
    body.innerHTML = '<div class="wb-empty">正在扫描账号指纹与在线窗口...</div>';
    const accts = await getAccounts();
    if (!accts.length) { body.innerHTML = '<div class="wb-empty">暂无账号</div>'; return; }

    const rows = [];
    for (const a of accts) {
      const fp = a.fingerprint || {};
      let live = null;
      const wv = getWebview(a.id);
      if (wv) {
        try {
          live = await wv.executeJavaScript(`(() => {
            const c = document.createElement('canvas'); c.width = 64; c.height = 16;
            const g = c.getContext('2d'); g.fillText('aihub', 2, 12);
            const raw = c.toDataURL(); let h = 0;
            for (let i = 0; i < raw.length; i++) h = ((h << 5) - h + raw.charCodeAt(i)) | 0;
            let gl = '-';
            try { const ctx = c.getContext('webgl'); const ext = ctx && ctx.getExtension('WEBGL_debug_renderer_info'); gl = ext ? ctx.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '-'; } catch {}
            return { ua: navigator.userAgent, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, canvas: (h >>> 0).toString(16), webgl: String(gl).slice(0, 32) };
          })()`, true);
        } catch {}
      }
      rows.push({
        id: a.id, name: a.name, ip: a.lastIp || '未测',
        tz: live?.tz || fp.timezone || '未设',
        ua: live?.ua || fp.userAgent || '-',
        canvas: live?.canvas || (fp.seed ? `seed:${String(fp.seed).slice(0, 6)}` : '无'),
        webgl: live?.webgl || fp.webglRenderer || '-',
        online: Boolean(live),
      });
    }

    const countBy = (key) => {
      const m = {};
      rows.forEach((r) => { const v = r[key]; if (v && v !== '-' && v !== '未测' && v !== '无') m[v] = (m[v] || 0) + 1; });
      return m;
    };
    const ipCnt = countBy('ip'), uaCnt = countBy('ua'), cvCnt = countBy('canvas');

    body.innerHTML = `<table class="pt-audit-table">
      <thead><tr><th>账号</th><th>状态</th><th>出口 IP</th><th>时区</th><th>Canvas 哈希</th><th>WebGL</th><th>风险诊断</th></tr></thead>
      <tbody>${rows.map((r) => {
        const flags = [];
        const ipRule = typeof window.AIHUBGetIpAlertRule === 'function' ? window.AIHUBGetIpAlertRule() : { enabled: true, maxPerIp: 3 };
        if (ipRule.enabled && ipCnt[r.ip] > ipRule.maxPerIp) flags.push('撞IP');
        if (cvCnt[r.canvas] > 1) flags.push('撞Canvas');
        if (uaCnt[r.ua] > 12) flags.push('撞UA');
        const cls = flags.length ? 'pt-status-err' : (r.online ? 'pt-status-ok' : 'pt-status-warn');
        return `<tr>
          <td><strong>${esc(r.name)}</strong></td>
          <td><span class="${r.online ? 'pt-status-ok' : 'pt-status-warn'}">${r.online ? '实时已检' : '离线配置'}</span></td>
          <td class="wb-mono">${esc(r.ip)}</td>
          <td class="wb-mono">${esc(r.tz)}</td>
          <td class="wb-mono">${esc(r.canvas)}</td>
          <td>${esc(String(r.webgl).slice(0, 24))}</td>
          <td><span class="${cls}">${flags.length ? `⚠️ ${flags.join(' / ')}` : '✅ 独立安全'}</span></td>
        </tr>`;
      }).join('')}</tbody></table>`;
  }

  // ===== Tab 2: Geo-IP Locale Sync =====
  async function renderLocaleTab() {
    const body = $('ptLocaleBody');
    if (!body) return;
    const accts = await getAccounts();
    if (!accts.length) { body.innerHTML = '<div class="wb-empty">暂无账号</div>'; return; }
    body.innerHTML = `<table class="pt-audit-table">
      <thead><tr><th>账号</th><th>当前出口 IP</th><th>当前时区</th><th>语言</th><th>操作</th></tr></thead>
      <tbody>${accts.map((a) => `<tr>
        <td><strong>${esc(a.name)}</strong></td>
        <td class="wb-mono">${esc(a.lastIp || '未测')}</td>
        <td class="wb-mono">${esc(a.fingerprint?.timezone || 'Asia/Shanghai')}</td>
        <td class="wb-mono">${esc((a.fingerprint?.languages || ['zh-CN']).join(','))}</td>
        <td><button type="button" class="btn-ghost btn-xs" data-pt-sync-id="${esc(a.id)}">🌍 对齐</button></td>
      </tr>`).join('')}</tbody></table>`;
    body.querySelectorAll('[data-pt-sync-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        const r = await window.musehub?.syncLocaleFromIp?.(btn.dataset.ptSyncId);
        if (r?.ok) toast(`✅ 已对齐：${r.ip} -> ${r.timezone}`);
        else toast(`⚠️ 对齐失败：${r?.error || '未知错误'}`);
        await window.refreshState?.();
        renderLocaleTab();
      });
    });
  }

  // ===== Tab 3: Split-Screen Presets =====
  async function launchSplitPreset(preset) {
    let accts = await getAccounts();
    const usedIds = new Set();
    const resolved = [];
    for (const token of preset.targets || []) {
      const low = String(token).trim().toLowerCase();
      let found = accts.find((a) => !usedIds.has(a.id) && (a.id === token || a.name.toLowerCase() === low || a.platform === low));
      if (!found && PLATFORM_URLS[low]) {
        found = await window.musehub.addAccount({ platform: low, name: `${low.toUpperCase()}-${usedIds.size + 1}`, url: PLATFORM_URLS[low], proxy: '', note: `分屏预设 ${preset.name}` });
        accts.push(found);
      }
      if (found) { usedIds.add(found.id); resolved.push(found); }
    }
    if (!resolved.length) return toast('未找到可启动的分屏账号');
    await window.refreshState?.();
    document.querySelector('.studio-nav-btn[data-wb-view="workspace"]')?.click();
    resolved.forEach((a) => { if (typeof window.ensureWebview === 'function') try { window.ensureWebview(a); } catch {} });

    const n = Math.min(9, Math.max(1, resolved.length));
    const sel = $('dockSplitCount');
    const num = $('dockSplitCustomNum');
    if (sel) {
      const presets = ['1', '2', '3', '4', '6', '8'];
      sel.value = presets.includes(String(n)) ? String(n) : 'custom';
      if (num) { num.value = String(n); num.classList.toggle('hidden', sel.value !== 'custom'); }
      localStorage.setItem('aihub_dock_split_v1', String(n));
    }
    const host = $('webviewHost');
    if (host) {
      const cols = n <= 1 ? 1 : n === 2 ? 2 : n === 3 ? 3 : n === 4 ? 2 : n <= 6 ? 3 : n <= 8 ? 4 : 3;
      const rows = n <= 3 ? 1 : n <= 8 ? 2 : 3;
      host.className = 'webview-host custom-split-grid';
      host.style.setProperty('--split-cols', String(cols));
      host.style.setProperty('--split-rows', String(rows));
      $('emptyHint')?.classList.add('hidden');
      const idSet = new Set(resolved.map((a) => a.id));
      host.querySelectorAll('.wv-cell').forEach((cell) => {
        const cid = cell.dataset.accountId || cell.dataset.id;
        if (cell.classList.contains('wv-float-tile') && !idSet.has(cid)) return;
        const m = cell.classList.contains('is-master') ? ' is-master' : '';
        cell.className = idSet.has(cid) ? `wv-cell wv-wall-tile wv-custom-tile${m}` : `wv-cell wv-hidden${m}`;
      });
    }
    $('modalProTools')?.classList.add('hidden');
    toast(`⚡ 已启动分屏预设「${preset.name}」(${resolved.length} 屏)`);
  }

  function renderPresetsTab() {
    const grid = $('ptPresetsGrid');
    if (!grid) return;
    const custom = lsGet(PRESETS_KEY, []);
    const all = [...BUILTIN_PRESETS, ...custom];
    grid.innerHTML = all.map((p) => `<div class="pt-preset-card">
      <div class="pt-preset-title">${esc(p.name)}</div>
      <div class="pt-preset-desc">${esc(p.desc || (p.targets || []).join(' · '))}</div>
      <div class="pt-row">
        <button type="button" class="btn-primary btn-xs" data-pt-run-preset="${esc(p.id)}">⚡ 一键启动分屏</button>
        ${p.builtin ? '' : `<button type="button" class="btn-ghost btn-xs" data-pt-del-preset="${esc(p.id)}">删除</button>`}
      </div>
    </div>`).join('');
    grid.querySelectorAll('[data-pt-run-preset]').forEach((b) => {
      b.addEventListener('click', () => {
        const p = all.find((x) => x.id === b.dataset.ptRunPreset);
        if (p) launchSplitPreset(p);
      });
    });
    grid.querySelectorAll('[data-pt-del-preset]').forEach((b) => {
      b.addEventListener('click', () => {
        lsSet(PRESETS_KEY, lsGet(PRESETS_KEY, []).filter((x) => x.id !== b.dataset.ptDelPreset));
        renderPresetsTab();
      });
    });
  }

  // ===== Tab 5: Web Audio Chime & Auto-Patrol Watcher =====
  function playChime() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      [[660, 0, 0.16], [880, 0.14, 0.24]].forEach(([freq, start, dur]) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'sine'; osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, ctx.currentTime + start);
        gain.gain.exponentialRampToValueAtTime(0.14, ctx.currentTime + start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + start + dur);
        osc.connect(gain); gain.connect(ctx.destination);
        osc.start(ctx.currentTime + start); osc.stop(ctx.currentTime + start + dur + 0.02);
      });
    } catch {}
  }

  function getNotifyCfg() {
    return Object.assign({ enabled: true, intervalSec: 120, sound: true }, lsGet(NOTIFY_KEY, {}));
  }

  async function runNotifyCheck(forceTest = false) {
    const cfg = getNotifyCfg();
    if (!forceTest && !cfg.enabled) return;
    if (forceTest) {
      if (cfg.sound) playChime();
      await window.musehub?.notifyDesktop?.({ title: 'AIHUB 巡检提醒测试', body: '桌面原生通知与提示音工作正常！', silent: !cfg.sound });
      appendLog('ptNotifyLog', '🔔 已发送测试弹窗与双音提示音');
      return;
    }
    const accts = await getAccounts();
    const byIp = {};
    accts.forEach((a) => { if (a.lastIp && a.lastIp !== 'IP 未测') (byIp[a.lastIp] = byIp[a.lastIp] || []).push(a.name); });
    const ipRule = typeof window.AIHUBGetIpAlertRule === 'function' ? window.AIHUBGetIpAlertRule() : { enabled: true, maxPerIp: 3 };
    const dupIps = ipRule.enabled ? Object.entries(byIp).filter(([, list]) => list.length > ipRule.maxPerIp).map(([ip, l]) => `撞IP ${ip}(${l.join('/')})`) : [];
    const pendingBadge = parseInt($('wbApprovalBadge')?.textContent || '0', 10) || 0;
    const issues = [...dupIps];
    if (pendingBadge > 0) issues.push(`待审批 ${pendingBadge} 项`);
    if (!issues.length) { lastAlertSig = ''; return; }
    const sig = issues.join('|');
    if (sig === lastAlertSig) return;
    lastAlertSig = sig;
    if (cfg.sound) playChime();
    await window.musehub?.notifyDesktop?.({ title: 'AIHUB 运营预警', body: issues.join(' · '), silent: !cfg.sound });
    appendLog('ptNotifyLog', `🔔 触发预警：${issues.join(' · ')}`);
  }

  function restartNotifyWatcher() {
    clearInterval(notifyTimer);
    const cfg = getNotifyCfg();
    if (!cfg.enabled) return;
    notifyTimer = setInterval(() => runNotifyCheck(false), Math.max(30, cfg.intervalSec) * 1000);
  }

  function init() {
    $('btnOpenProTools')?.addEventListener('click', () => {
      $('modalProTools')?.classList.remove('hidden');
      setTab(activeTab);
    });
    document.querySelectorAll('#modalProTools .close-modal').forEach((b) => {
      b.addEventListener('click', () => $('modalProTools')?.classList.add('hidden'));
    });
    document.querySelectorAll('#modalProTools .pt-tab-btn').forEach((b) => {
      b.addEventListener('click', () => setTab(b.dataset.ptTab));
    });
    $('btnPtRunAudit')?.addEventListener('click', runAudit);
    $('btnPtOpenLeakTest')?.addEventListener('click', () => {
      const wv = document.querySelector('#webviewHost .wv-cell:not(.wv-hidden) webview');
      if (!wv) return toast('请先在工作台打开至少 1 个账号窗口');
      wv.loadURL('https://browserleaks.com/webrtc');
      $('modalProTools')?.classList.add('hidden');
      document.querySelector('.studio-nav-btn[data-wb-view="workspace"]')?.click();
      toast('🌐 已在当前窗口打开 WebRTC 泄漏检测页');
    });
    $('btnPtSyncAllLocale')?.addEventListener('click', async () => {
      const accts = await getAccounts();
      toast(`🌍 开始为 ${accts.length} 个账号按出口 IP 对齐时区/语言...`);
      let ok = 0;
      for (const a of accts) {
        const r = await window.musehub?.syncLocaleFromIp?.(a.id);
        if (r?.ok) ok++;
      }
      await window.refreshState?.();
      renderLocaleTab();
      toast(`✅ IP 时区对齐完成：${ok}/${accts.length} 成功`);
    });
    $('btnPtSavePreset')?.addEventListener('click', () => {
      const name = ($('ptPresetName')?.value || '').trim();
      const targets = ($('ptPresetIds')?.value || '').split(/[,，\s]+/).map((s) => s.trim()).filter(Boolean);
      if (!name || !targets.length) return toast('请填写预设名称和至少 1 个账号/平台');
      const next = [...lsGet(PRESETS_KEY, []), { id: `preset_${Date.now()}`, name, desc: targets.join(' · '), targets }];
      lsSet(PRESETS_KEY, next);
      if ($('ptPresetName')) $('ptPresetName').value = '';
      if ($('ptPresetIds')) $('ptPresetIds').value = '';
      renderPresetsTab();
      toast(`✅ 已保存分屏预设「${name}」`);
    });
    $('btnPtExportBackup')?.addEventListener('click', async () => {
      const password = ($('ptBackupPwd')?.value || '').trim();
      const clientExtras = {};
      BACKUP_LS_KEYS.forEach((k) => { const v = localStorage.getItem(k); if (v !== null) clientExtras[k] = v; });
      const res = await window.musehub?.exportBackup?.({ password, clientExtras });
      if (res?.ok) {
        appendLog('ptBackupLog', `✅ 已导出${res.encrypted ? '加密' : '明文'}备份：${res.filePath}`);
        toast('✅ 全局备份导出成功');
      } else if (!res?.canceled) {
        appendLog('ptBackupLog', `⚠️ 导出失败：${res?.error || '未知错误'}`);
      }
    });
    $('btnPtImportBackup')?.addEventListener('click', async () => {
      const password = ($('ptBackupPwd')?.value || '').trim();
      const res = await window.musehub?.importBackup?.({ password });
      if (res?.ok) {
        Object.entries(res.clientExtras || {}).forEach(([k, v]) => { try { localStorage.setItem(k, String(v)); } catch {} });
        appendLog('ptBackupLog', `✅ 恢复成功（共 ${res.accountCount} 个账号），正在刷新应用...`);
        toast('✅ 备份已恢复，正在重载');
        setTimeout(() => location.reload(), 600);
      } else if (!res?.canceled) {
        appendLog('ptBackupLog', `⚠️ 恢复失败：${res?.error || '密码错误或文件无效'}`);
        toast(res?.error || '恢复失败');
      }
    });

    const cfg = getNotifyCfg();
    if ($('ptNotifyEnabled')) $('ptNotifyEnabled').checked = Boolean(cfg.enabled);
    if ($('ptNotifyInterval')) $('ptNotifyInterval').value = String(cfg.intervalSec || 120);
    if ($('ptNotifySound')) $('ptNotifySound').checked = Boolean(cfg.sound);
    const saveNotifyCfg = () => {
      lsSet(NOTIFY_KEY, {
        enabled: Boolean($('ptNotifyEnabled')?.checked),
        intervalSec: parseInt($('ptNotifyInterval')?.value || '120', 10) || 120,
        sound: Boolean($('ptNotifySound')?.checked),
      });
      restartNotifyWatcher();
    };
    $('ptNotifyEnabled')?.addEventListener('change', saveNotifyCfg);
    $('ptNotifyInterval')?.addEventListener('change', saveNotifyCfg);
    $('ptNotifySound')?.addEventListener('change', saveNotifyCfg);
    $('btnPtTestNotify')?.addEventListener('click', () => runNotifyCheck(true));
    restartNotifyWatcher();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
