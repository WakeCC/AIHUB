/* ===== AIHUB Studio 6-Module Workbench Views (Overview / Collab / Batches / Review / Approvals) ===== */
(function initWorkbenchViews() {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const todayKey = () => new Date().toISOString().slice(0, 10);
  const fmtTime = (ts) => {
    const d = ts ? new Date(ts) : new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  };
  const lsGet = (k, fb) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch { return fb; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

  const KEYS = {
    ROOMS: 'aihub_wb_rooms_v1',
    CHAT: 'aihub_wb_chat_v1',
    BATCHES: 'aihub_wb_batches_v1',
    APPROVALS: 'aihub_wb_approvals_v1',
    APPROVAL_LOGS: 'aihub_wb_approval_logs_v1',
    APPROVAL_DELETED: 'aihub_wb_approval_deleted_v1',
    TICKER: 'aihub_wb_ticker_v1',
  };

  const DEFAULT_ROOMS = [
    { id: 'room-main', name: '主控协同群', desc: '全员广播与并行任务派发', members: [] },
    { id: 'room-video', name: '成片制作群', desc: '分镜 / 剪辑 / 审核接力', members: [] },
    { id: 'room-qa', name: '质检复盘群', desc: '防撞车检查与日报汇总', members: [] },
  ];

  const COLLAB_MODES = [
    { id: 'free', label: '自由', prefix: '' },
    { id: 'parallel', label: '并行', prefix: '【并行执行】请独立完成以下任务并直接输出结论：\n' },
    { id: 'review', label: '评审', prefix: '【交叉评审】请严格审查以下内容，指出问题并给出修改建议：\n' },
    { id: 'relay', label: '接力', prefix: '【接力协作】请基于上一步产出继续完善：\n' },
    { id: 'commander', label: '指挥官', prefix: '【主控指令】请拆解执行步骤并回报当前进度：\n' },
  ];

  const BUILTIN_TPLS = [
    { id: 'tpl-research', name: '/调研', body: '请围绕主题《{{item}}》输出 3 个差异化切入点、目标受众与核心钩子。' },
    { id: 'tpl-review', name: '/审稿', body: '请从节奏、信息密度、合规风险 3 个维度审校以下内容，并列出必改项：\n{{item}}' },
    { id: 'tpl-polish', name: '/润色', body: '请将以下文案润色为更具传播力的口播稿，保留核心事实：\n{{item}}' },
    { id: 'tpl-summary', name: '/汇总', body: '请汇总当前各账号进度，标出已完成、进行中与潜在撞车选题。' },
  ];

  const wb = {
    activeView: 'workspace',
    accounts: [],
    tasks: [],
    templates: [],
    lastSync: fmtTime(),
    wallWasVisible: false,
    overviewFilter: 'all',
    overviewMode: 'matrix',
    overviewStyle: localStorage.getItem('aihub_ov_style_v1') || 'A', // 'A' | 'B' | 'C'
    overviewPage: 1,
    overviewSearch: '',
    collabTab: 'room',
    collabMode: 'parallel',
    activeRoomId: 'room-main',
    collabSelectedIds: [],
    collabDraft: '',
    batchViewMode: 'kanban',
    activeBatchId: null,
    batchSearch: '',
    batchStateFilter: 'all',
    showBatchCreator: false,
    batchDryRunText: '',
    batchDraft: {
      name: '',
      tpl: '请围绕选题《{{item}}》生成完整脚本与分镜，注意防撞车并直接输出成片大纲。',
      items: '',
      assign: 'round-robin',
    },
    reviewDate: todayKey(),
    reviewOnlyActive: false,
    approvalFilter: 'all',
    selectedApprovalId: null,
    showApprovalCreator: false,
  };

  function toast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._wbTimer);
    el._wbTimer = setTimeout(() => el.classList.add('hidden'), 3000);
  }

  function pushTicker(text, tone = 'info') {
    const list = lsGet(KEYS.TICKER, []);
    list.unshift({ id: `tk_${Date.now()}`, time: fmtTime(), text, tone });
    lsSet(KEYS.TICKER, list.slice(0, 30));
  }

  function getWebview(accountId) {
    return document.querySelector(`webview[data-account-id="${accountId}"]`) ||
      document.querySelector(`.wv-cell[data-id="${accountId}"] webview`);
  }

  function isOnline(acc) {
    return Boolean(getWebview(acc.id));
  }

  const SOCIAL_PLAT_SET = new Set(['tiktok', 'douyin', 'xhs', 'youtube', 'x', 'toutiao', 'bilibili']);
  function getIpCollisions(accounts) {
    const rule = typeof window.AIHUBGetIpAlertRule === 'function' ? window.AIHUBGetIpAlertRule() : { enabled: true, maxPerIp: 3 };
    if (!rule.enabled) return {};
    // Only check AI Agent accounts (social apps use system proxy and never count as IP collisions)
    const byPlatIp = {};
    accounts.forEach((a) => {
      const plat = String(a.platform || '').toLowerCase();
      if (SOCIAL_PLAT_SET.has(plat) || /今日头条/.test(String(a.name || ''))) return;
      const ip = (a.lastIp || '').trim();
      if (!ip || ip === 'IP 未测' || ip === '检测失败') return;
      const key = `${plat || 'default'}::${ip}`;
      (byPlatIp[key] = byPlatIp[key] || []).push(a);
    });
    const dup = {};
    Object.entries(byPlatIp).forEach(([key, list]) => {
      if (list.length > rule.maxPerIp) {
        const ip = key.split('::')[1];
        dup[ip] = (dup[ip] || []).concat(list);
      }
    });
    return dup;
  }

  function getDuplicateTopics(tasks) {
    const byTopic = {};
    tasks.forEach((t) => {
      const key = String(t.topic || '').trim().toLowerCase();
      if (!key) return;
      (byTopic[key] = byTopic[key] || []).push(t);
    });
    return Object.values(byTopic).filter((arr) => arr.length > 1);
  }

  async function sendToWebview(accountId, text, autoSubmit = true) {
    const wv = getWebview(accountId);
    if (!wv) {
      if (window.musehub?.copyText) await window.musehub.copyText(text);
      return { ok: false, error: '窗口未预热，已复制到剪贴板' };
    }
    const payload = JSON.stringify(String(text || ''));
    const js = `(() => {
      const txt = ${payload};
      const sels = ['textarea', '[contenteditable="true"][role="textbox"]', 'div[contenteditable="true"]'];
      let el = null;
      for (const s of sels) {
        const nodes = [...document.querySelectorAll(s)].filter(n => n.offsetParent !== null);
        if (nodes.length) { el = nodes[nodes.length - 1]; break; }
      }
      if (!el) return { ok: false, error: '未找到输入框' };
      el.focus();
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
        const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
        if (set) set.call(el, txt); else el.value = txt;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        el.textContent = '';
        document.execCommand('insertText', false, txt);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: txt }));
      }
      if (${Boolean(autoSubmit)}) {
        setTimeout(() => {
          const btn = document.querySelector('button[type="submit"], button[aria-label*="Send"], button[aria-label*="发送"], button[data-testid*="send"]');
          if (btn && !btn.disabled) btn.click();
          else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
        }, 180);
      }
      return { ok: true };
    })()`;
    try { return await wv.executeJavaScript(js, true); }
    catch (e) { return { ok: false, error: e.message || String(e) }; }
  }

  async function readWebviewReply(accountId) {
    const wv = getWebview(accountId);
    if (!wv) return '';
    try {
      const out = await wv.executeJavaScript(`(() => {
        const sels = ['[data-message-author-role="assistant"]', '.prose', 'article', '[class*="assistant"]', '[class*="markdown"]'];
        for (const s of sels) {
          const nodes = [...document.querySelectorAll(s)].filter(n => (n.innerText || '').trim().length > 8);
          if (nodes.length) return nodes[nodes.length - 1].innerText.trim().slice(-2400);
        }
        return (document.body.innerText || '').trim().slice(-1500);
      })()`, true);
      return String(out || '');
    } catch { return ''; }
  }

  function switchToAccount(accountId) {
    setActiveView('workspace');
    const acct = wb.accounts.find((a) => a.id === accountId);
    if (acct && acct.platform) {
      const railBtn = document.querySelector(`.rail-item[data-platform="${acct.platform}"]`);
      if (railBtn) railBtn.click();
    }
    setTimeout(() => {
      const item = document.querySelector(`.acct-card[data-id="${accountId}"], .acct-item[data-id="${accountId}"]`);
      if (item) item.click();
      else if (typeof window.activateAccount === 'function') window.activateAccount(accountId);
    }, 45);
  }

  async function refreshData() {
    try {
      const st = await window.musehub?.getState?.();
      wb.state = st || {};
      wb.accounts = Array.isArray(st?.accounts) ? st.accounts : [];
      const tasks = await window.musehub?.listTasks?.();
      wb.tasks = Array.isArray(tasks) ? tasks : [];
      const tpls = await window.musehub?.listTemplates?.();
      wb.templates = Array.isArray(tpls) ? tpls : [];
      wb.lastSync = fmtTime();
      if (!wb.collabSelectedIds.length && wb.accounts.length) {
        wb.collabSelectedIds = wb.accounts.slice(0, 4).map((a) => a.id);
      }
      updateApprovalBadge();
    } catch {}
  }

  function setActiveView(view) {
    const valid = ['workspace', 'overview', 'collab', 'batches', 'review', 'approvals', 'proxypool', 'notebook', 'creative', 'settings'];
    const target = valid.includes(view) ? view : 'workspace';
    if (wb.activeView === 'overview' && target !== 'overview') {
      window.AIHUBOfficeCanvas?.stop?.();
    }
    wb.activeView = target;
    document.querySelectorAll('.studio-nav-btn[data-wb-view], #btnRailSettings[data-wb-view]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.wbView === target);
    });
    const stage = $('stageGrid');
    const subbar = $('workspaceSubbar');
    const wall = $('wallControlBar');
    const views = $('workbenchViews');
    if (target === 'workspace') {
      stage?.classList.remove('hidden');
      subbar?.classList.remove('hidden');
      if (wb.wallWasVisible) wall?.classList.remove('hidden');
      views?.classList.add('hidden');
      views?.classList.remove('wb-float-win', 'is-maximized', 'is-minimized');
      document.querySelectorAll('#workbenchViews .wb-panel').forEach((p) => p.classList.add('hidden'));
      return;
    }
    const VIEW_TITLES = {
      overview: '📊 运行总览',
      collab: '👥 协作',
      batches: '📦 批次任务',
      review: '📈 复盘',
      approvals: '✅ 审批',
      proxypool: '🌐 代理池',
      notebook: '📒 笔记本',
      creative: '✨ 创作工作台',
      settings: '⚙️ 设置',
    };
    const isPopoutSelf = document.body.classList.contains('is-popout-win');
    // Directly open every module as a REAL native OS BrowserWindow so you can drag it freely anywhere on your desktop!
    if (!isPopoutSelf && typeof window.musehub?.popoutModule === 'function') {
      window.musehub.popoutModule({
        view: target,
        title: `AIHUB · ${VIEW_TITLES[target] || target}`,
        width: 1120,
        height: 760,
      });
      return;
    }
    wb.wallWasVisible = Boolean(wall && !wall.classList.contains('hidden'));
    // Keep workspace live underneath and pop module as a draggable/resizable macOS-style floating window!
    stage?.classList.remove('hidden');
    subbar?.classList.remove('hidden');
    if (views) {
      views.classList.remove('hidden', 'is-minimized');
      views.classList.add('wb-float-win');
      ensureWbFloatChrome(views);
      const tEl = views.querySelector('#wbFloatTitle');
      if (tEl) tEl.textContent = VIEW_TITLES[target] || target;
      if (!views._posInit) {
        views._posInit = true;
        resetWbFloatRect(views);
      }
    }
    document.querySelectorAll('#workbenchViews .wb-panel').forEach((p) => {
      p.classList.toggle('hidden', p.dataset.wbPanel !== target);
    });
    refreshData().then(() => renderActiveView());
  }

  function resetWbFloatRect(views) {
    views.classList.remove('is-maximized', 'is-minimized');
    views.style.left = '6%';
    views.style.top = '58px';
    views.style.width = '88%';
    views.style.height = 'calc(100% - 130px)';
    views.style.transform = '';
  }

  function ensureWbFloatChrome(views) {
    if (views.querySelector('#wbFloatChrome')) return;
    const bar = document.createElement('div');
    bar.id = 'wbFloatChrome';
    bar.className = 'wb-float-chrome';
    bar.innerHTML = `
      <div class="wb-float-title-wrap">
        <span class="wb-float-dots"><i></i><i></i><i></i></span>
        <strong id="wbFloatTitle">功能窗口</strong>
      </div>
      <div class="wb-float-btns">
        <button type="button" id="wbFloatPopout" title="弹出为系统独立窗口（可拖出主界面、在全电脑桌面任意移动）">↗</button>
        <button type="button" id="wbFloatMin" title="缩小">−</button>
        <button type="button" id="wbFloatMax" title="放大 / 全屏">⤢</button>
        <button type="button" id="wbFloatRestore" title="一键还原正常大小">↺</button>
        <button type="button" id="wbFloatClose" title="关闭窗口">✕</button>
      </div>
    `;
    views.insertBefore(bar, views.firstChild);

    bar.querySelector('#wbFloatPopout')?.addEventListener('click', async () => {
      const title = bar.querySelector('#wbFloatTitle')?.textContent || 'AIHUB 独立窗口';
      if (typeof window.musehub?.popoutModule === 'function') {
        await window.musehub.popoutModule({ view: wb.activeView, title });
        setActiveView('workspace');
        toast('↗ 已弹出系统独立窗口，可在全电脑桌面或副屏任意拖动');
      } else {
        toast('请先重启 AIHUB 启用系统独立窗口');
      }
    });
    bar.querySelector('#wbFloatMin')?.addEventListener('click', () => {
      views.classList.remove('is-maximized');
      views.classList.toggle('is-minimized');
    });
    bar.querySelector('#wbFloatMax')?.addEventListener('click', () => {
      views.classList.remove('is-minimized');
      views.classList.toggle('is-maximized');
      if (views.classList.contains('is-maximized')) {
        views.style.left = '0px';
        views.style.top = '0px';
        views.style.width = '100%';
        views.style.height = '100%';
        views.style.transform = '';
      } else {
        resetWbFloatRect(views);
      }
    });
    bar.querySelector('#wbFloatRestore')?.addEventListener('click', () => resetWbFloatRect(views));
    bar.querySelector('#wbFloatClose')?.addEventListener('click', () => setActiveView('workspace'));

    // Smooth 60fps GPU drag by title bar
    bar.addEventListener('mousedown', (ev) => {
      if (ev.target.closest('button')) return;
      if (views.classList.contains('is-maximized')) return;
      ev.preventDefault();
      const rect = views.getBoundingClientRect();
      const parentRect = views.parentElement.getBoundingClientRect();
      const sx = ev.clientX, sy = ev.clientY;
      const ox = rect.left - parentRect.left, oy = rect.top - parentRect.top;
      views.style.left = `${ox}px`;
      views.style.top = `${oy}px`;
      document.body.classList.add('is-float-dragging');
      let dx = 0, dy = 0, raf = 0;
      const flush = () => { raf = 0; views.style.transform = `translate3d(${dx}px, ${dy}px, 0)`; };
      const onMove = (e) => { dx = e.clientX - sx; dy = e.clientY - sy; if (!raf) raf = requestAnimationFrame(flush); };
      const onUp = async (ue) => {
        if (raf) cancelAnimationFrame(raf);
        const curRect = views.getBoundingClientRect();
        views.style.transform = '';
        document.body.classList.remove('is-float-dragging');
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);

        // Dragged outside main window edge? Automatically pop out as a real OS window at exact cursor position!
        const outOfBounds = ue.clientX < 24 || ue.clientX > window.innerWidth - 24 || ue.clientY < 24 || ue.clientY > window.innerHeight - 24;
        if (outOfBounds && typeof window.musehub?.popoutModule === 'function') {
          const title = bar.querySelector('#wbFloatTitle')?.textContent || 'AIHUB 独立窗口';
          await window.musehub.popoutModule({
            view: wb.activeView,
            title,
            x: ue.screenX - 240,
            y: Math.max(0, ue.screenY - 24),
            width: Math.round(curRect.width),
            height: Math.round(curRect.height),
          });
          setActiveView('workspace');
          toast('↗ 已拖出为系统独立窗口，可在全电脑桌面任意移动');
          return;
        }
        views.style.left = `${Math.max(0, ox + dx)}px`;
        views.style.top = `${Math.max(0, oy + dy)}px`;
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  function renderActiveView() {
    if (wb.activeView === 'overview') renderOverview();
    else if (wb.activeView === 'collab') renderCollab();
    else if (wb.activeView === 'batches') renderBatches();
    else if (wb.activeView === 'review') renderReview();
    else if (wb.activeView === 'approvals') renderApprovals();
    else if (wb.activeView === 'proxypool') window.AIHUBProxyPool?.render?.();
    else if (wb.activeView === 'notebook') window.AIHUBNotebook?.render?.();
    else if (wb.activeView === 'creative') window.AIHUBCreativeStudio?.render?.();
    else if (wb.activeView === 'settings') renderSettings();
  }

  // ===== VIEW 1: 运行总览 (Overview) =====
  function renderOverview() {
    const root = $('wbViewOverview');
    if (!root) return;
    window.AIHUBOfficeCanvas?.stop?.();
    const accts = wb.accounts;
    const onlineCount = accts.filter(isOnline).length;
    const idleCount = Math.max(0, accts.length - onlineCount);
    const ipDup = getIpCollisions(accts);
    const dupCount = Object.values(ipDup).reduce((n, l) => n + l.length, 0);
    const pendingApprovals = getAllApprovals().filter((a) => a.status === 'pending');
    const runningTasks = wb.tasks.filter((t) => t.status === '进行中').length;
    const doneToday = wb.tasks.filter((t) => t.status === '已完成' || t.status === '已推草稿').length;
    const segOn = accts.length ? Math.round((onlineCount / accts.length) * 10) : 0;

    const filtered = accts.filter((a) => {
      const on = isOnline(a);
      const hasDup = Boolean(a.lastIp && ipDup[a.lastIp]);
      if (wb.overviewFilter === 'online' && !on) return false;
      if (wb.overviewFilter === 'idle' && on) return false;
      if (wb.overviewFilter === 'alert' && !hasDup) return false;
      if (wb.overviewSearch && !(`${a.name} ${a.platform} ${a.lastIp || ''} ${a.note || ''}`).toLowerCase().includes(wb.overviewSearch.toLowerCase())) return false;
      return true;
    });

    const batches = lsGet(KEYS.BATCHES, []);
    const ticker = lsGet(KEYS.TICKER, []);

    root.innerHTML = `
      <div class="wb-head">
        <div class="wb-head-left">
          <h1 class="wb-title">运行总览</h1>
          <span class="wb-subtitle">同步于 ${esc(wb.lastSync)} · 共 ${accts.length} 个隔离节点</span>
        </div>
        <div class="wb-head-actions">
          <button class="btn-ghost btn-xs" id="wbOvSkin">🎭 切换角色皮肤</button>
          <button class="btn-ghost btn-xs" id="wbOvProbeAll">🌐 全员测 IP</button>
          <button class="btn-primary btn-xs" id="wbOvAddAcc">+ 新增账号</button>
        </div>
      </div>

      <div class="wb-kpi-ribbon">
        <div class="wb-kpi-cell">
          <div class="wb-kpi-label">在线节点</div>
          <div class="wb-kpi-val wb-tone-ok">${onlineCount}<small>/${accts.length}</small></div>
          <div class="wb-kpi-segs">${Array.from({ length: 10 }, (_, i) => `<span class="wb-kpi-seg ${i < segOn ? 'is-on' : ''}"></span>`).join('')}</div>
        </div>
        <div class="wb-kpi-cell">
          <div class="wb-kpi-label">执行中任务</div>
          <div class="wb-kpi-val wb-tone-info">${runningTasks}</div>
          <div class="wb-kpi-sub">台账进行中</div>
        </div>
        <div class="wb-kpi-cell">
          <div class="wb-kpi-label">休眠空闲</div>
          <div class="wb-kpi-val wb-tone-muted">${idleCount}</div>
          <div class="wb-kpi-sub">待唤醒分区</div>
        </div>
        <div class="wb-kpi-cell">
          <div class="wb-kpi-label">待审批事项</div>
          <div class="wb-kpi-val ${pendingApprovals.length ? 'wb-tone-warn' : 'wb-tone-ok'}">${pendingApprovals.length}</div>
          <div class="wb-kpi-sub">风控与确认队列</div>
        </div>
        <div class="wb-kpi-cell">
          <div class="wb-kpi-label">异常 / 撞 IP</div>
          <div class="wb-kpi-val ${dupCount ? 'wb-tone-danger' : 'wb-tone-ok'}">${dupCount}</div>
          <div class="wb-kpi-sub">${Object.keys(ipDup).length} 组共享出口</div>
        </div>
        <div class="wb-kpi-cell">
          <div class="wb-kpi-label">累计产出</div>
          <div class="wb-kpi-val wb-tone-ok">${doneToday}</div>
          <div class="wb-kpi-sub">已完成 / 已推草稿</div>
        </div>
      </div>

      <div class="wb-hero-grid">
        <div class="wb-card">
          <div class="wb-card-hdr">
            <div class="wb-card-title">实时舰队工位</div>
            <div class="wb-toolbar">
              <div class="wb-seg">
                <button class="wb-seg-btn ${wb.overviewMode === 'matrix' ? 'is-active' : ''}" data-ov-mode="matrix">分页工位</button>
                <button class="wb-seg-btn ${wb.overviewMode === 'canvas' ? 'is-active' : ''}" data-ov-mode="canvas">2D画布</button>
              </div>
              ${wb.overviewMode === 'matrix' ? `<label class="wb-scene-picker" title="切换办公场景风格" style="display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:10px;background:var(--surface-2,rgba(148,163,184,0.12));border:1px solid var(--border,rgba(148,163,184,0.22));font-size:12px;color:var(--text-dim,#64748b);cursor:pointer;">
                <span>办公场景</span>
                <select id="wbOvStyleSelect" style="border:none;background:transparent;color:var(--text,#0f172a);font-size:12px;font-weight:600;outline:none;cursor:pointer;padding-right:2px;">
                  <option value="A" ${(wb.overviewStyle || 'A') === 'A' ? 'selected' : ''}>俯视办公</option>
                  <option value="B" ${wb.overviewStyle === 'B' ? 'selected' : ''}>2.5D立体</option>
                  <option value="C" ${wb.overviewStyle === 'C' ? 'selected' : ''}>液态玻璃</option>
                </select>
              </label>` : ''}
              <div class="wb-chip-bar">
                ${[['all', '全部'], ['online', '在线'], ['idle', '空闲'], ['alert', '撞IP']].map(([k, l]) =>
                  `<button class="wb-chip ${wb.overviewFilter === k ? 'is-active' : ''}" data-ov-filter="${k}">${l}</button>`
                ).join('')}
              </div>
              <input id="wbOvSearch" class="wb-search" type="text" placeholder="搜索账号/IP..." value="${esc(wb.overviewSearch)}" />
            </div>
          </div>
          <div class="wb-card-body">
            ${wb.overviewMode === 'canvas'
              ? `<div class="wb-canvas-wrap"><canvas id="wbOverviewCanvas" class="wb-office-canvas"></canvas></div>`
              : (() => {
                  const perPage = 12;
                  const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
                  const curPage = Math.max(1, Math.min(totalPages, wb.overviewPage || 1));
                  wb.overviewPage = curPage;
                  const slice = filtered.slice((curPage - 1) * perPage, curPage * perPage);
                  const style = wb.overviewStyle || 'A';
                  const tzToReg = { 'Asia/Shanghai': 'CN', 'America/Los_Angeles': 'US', 'America/New_York': 'US', 'Asia/Tokyo': 'JP', 'Asia/Singapore': 'SG', 'Europe/London': 'GB' };
                  const cardsHtml = slice.length ? slice.map((a) => {
                    const on = isOnline(a);
                    const dup = Boolean(a.lastIp && ipDup[a.lastIp]);
                    const reg = a.lastRegion || tzToReg[a.fingerprint?.timezone] || '';
                    const ms = typeof a.lastLatencyMs === 'number' ? a.lastLatencyMs : null;
                    const msCls = ms === null ? 'muted' : (ms < 200 ? 'ok' : (ms < 500 ? 'warn' : 'danger'));
                    const avSrc = a.avatar || '../assets/jolly/Jolly-主图.jpg';
                    const deskImg = style === 'A' ? '../assets/desks/desk-a.jpg' : (style === 'B' ? '../assets/desks/desk-b.jpg' : '../assets/desks/desk-c.jpg');
                    return `<div class="desk-photo desk-photo-${style} ${on ? 'is-on' : 'is-off'}" data-jump-acc="${esc(a.id)}">
                      <img class="desk-photo-bg" src="${deskImg}" alt="" loading="lazy" />
                      <div class="desk-photo-scrim"></div>
                      <div class="desk-photo-top">
                        <span class="wb-badge ${on ? 'ok' : 'muted'} pp-mini-badge">${on ? '● 在线' : '○ 休眠'}</span>
                        ${dup ? '<span class="wb-badge danger pp-mini-badge">撞IP</span>' : ''}
                      </div>
                      <div class="desk-photo-bottom">
                        <img class="desk-av ${on ? 'is-on' : ''}" src="${esc(avSrc)}" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" />
                        <div class="desk-photo-info">
                          <div class="desk-photo-name">${esc(a.name)}${a.isMaster ? ' ★' : ''}</div>
                          <div class="desk-photo-meta">
                            ${reg ? `<span class="wb-badge info pp-mini-badge">${esc(reg)}</span>` : ''}
                            <span class="wb-badge ${msCls} pp-mini-badge">${ms === null ? '未测' : `${ms}ms`}</span>
                          </div>
                        </div>
                      </div>
                    </div>`;
                  }).join('') : '<div class="wb-empty">无匹配账号</div>';

                  const pagesHtml = Array.from({ length: totalPages }, (_, i) => i + 1)
                    .map((p) => `<button class="ov-page-btn ${p === curPage ? 'is-active' : ''}" data-ov-page="${p}">${p}</button>`)
                    .join('');
                  return `
                    <div class="desk-grid desk-style-${style}">${cardsHtml}</div>
                    <div class="ov-pagination">
                      <button class="ov-page-btn" data-ov-page="${Math.max(1, curPage - 1)}" ${curPage <= 1 ? 'disabled' : ''}>‹</button>
                      ${pagesHtml}
                      <button class="ov-page-btn" data-ov-page="${Math.min(totalPages, curPage + 1)}" ${curPage >= totalPages ? 'disabled' : ''}>›</button>
                      <span class="ov-page-info">第 ${curPage}/${totalPages} 页 · 共 ${filtered.length} 个工位</span>
                    </div>
                  `;
                })()}
          </div>
        </div>

        <aside class="wb-ops-rail">
          <div class="wb-card">
            <div class="wb-card-hdr">
              <div class="wb-card-title">需要处理</div>
              <button class="btn-ghost btn-xs" data-go-view="approvals">全部 →</button>
            </div>
            <div class="wb-rail-list">
              ${pendingApprovals.length ? pendingApprovals.slice(0, 5).map((item) => `
                <div class="wb-rail-item" data-go-approval="${esc(item.id)}">
                  <div class="wb-rail-item-title"><span class="wb-badge ${esc(item.severity || 'warn')}">${esc(item.typeLabel || '待审')}</span> ${esc(item.title)}</div>
                  <div class="wb-rail-item-meta">${esc(item.accountName || '全局')} · ${esc(item.time)}</div>
                </div>`).join('') : '<div class="wb-empty">当前无待处理风控项</div>'}
            </div>
          </div>

          <div class="wb-card">
            <div class="wb-card-hdr">
              <div class="wb-card-title">近期批次 / 台账</div>
              <button class="btn-ghost btn-xs" data-go-view="batches">进入 →</button>
            </div>
            <div class="wb-rail-list">
              ${batches.length ? batches.slice(0, 4).map((b) => {
                const done = (b.items || []).filter((x) => x.state === 'done').length;
                return `<div class="wb-rail-item" data-go-batch="${esc(b.id)}">
                  <div class="wb-rail-item-title">${esc(b.name)}</div>
                  <div class="wb-rail-item-meta">${done}/${(b.items || []).length} 完成 · ${esc(b.createdAt || '')}</div>
                </div>`;
              }).join('') : (wb.tasks.slice(0, 4).map((t) => `
                <div class="wb-rail-item" data-go-view="batches">
                  <div class="wb-rail-item-title">${esc(t.topic || '未命名任务')}</div>
                  <div class="wb-rail-item-meta">${esc(t.accountName || '')} · ${esc(t.status || '')}</div>
                </div>`).join('') || '<div class="wb-empty">暂无批次与台账</div>')}
            </div>
          </div>
        </aside>
      </div>

      <div class="wb-card">
        <div class="wb-card-hdr"><div class="wb-card-title">最近动态</div></div>
        <div class="wb-ticker">
          ${ticker.length ? ticker.slice(0, 6).map((t) => `<div class="wb-ticker-item"><span class="wb-dot ${esc(t.tone)}"></span><span class="wb-mono">${esc(t.time)}</span><span>${esc(t.text)}</span></div>`).join('')
            : '<div class="wb-ticker-item"><span class="wb-dot ok"></span><span>工作台就绪，点击任意工位或切换上方模块开始协同。</span></div>'}
        </div>
      </div>
    `;

    if (wb.overviewMode === 'canvas') {
      const cvs = $('wbOverviewCanvas');
      if (cvs && window.AIHUBOfficeCanvas?.start) {
        window.AIHUBOfficeCanvas.start(cvs, filtered.length ? filtered : accts, (accOrId) => switchToAccount(typeof accOrId === 'string' ? accOrId : accOrId?.id));
      }
    }
    $('wbOvAddAcc')?.addEventListener('click', () => $('btnAddAccount')?.click());
    $('wbOvSkin')?.addEventListener('click', () => {
      const skin = window.AIHUBOfficeCanvas?.cycleSkin?.();
      toast(`已切换办公室形象：${skin || '默认'}`);
    });
    $('wbOvProbeAll')?.addEventListener('click', async () => {
      toast('正在全员并发检测出口 IP...');
      await window.musehub?.probeAllIps?.();
      pushTicker('完成全员出口 IP 检测', 'ok');
      await refreshData();
      renderOverview();
    });
    const ovSearchEl = $('wbOvSearch');
    if (ovSearchEl) {
      const applyOvSearch = () => {
        const pos = ovSearchEl.selectionStart ?? ovSearchEl.value.length;
        wb.overviewSearch = ovSearchEl.value;
        renderOverview();
        const next = $('wbOvSearch');
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch {} }
      };
      ovSearchEl.addEventListener('input', (e) => { if (!e.isComposing) applyOvSearch(); });
      ovSearchEl.addEventListener('compositionend', applyOvSearch);
    }
    root.querySelectorAll('[data-ov-mode]').forEach((b) => b.addEventListener('click', () => { wb.overviewMode = b.dataset.ovMode; renderOverview(); }));
    const ovStyleSel = root.querySelector('#wbOvStyleSelect');
    if (ovStyleSel) {
      ovStyleSel.addEventListener('change', () => {
        wb.overviewStyle = ovStyleSel.value || 'A';
        try { localStorage.setItem('aihub_ov_style_v1', wb.overviewStyle); } catch {}
        renderOverview();
      });
    }
    root.querySelectorAll('[data-ov-page]').forEach((b) => b.addEventListener('click', () => {
      if (b.disabled) return;
      wb.overviewPage = Number(b.dataset.ovPage) || 1;
      renderOverview();
    }));
    root.querySelectorAll('[data-ov-filter]').forEach((b) => b.addEventListener('click', () => { wb.overviewFilter = b.dataset.ovFilter; renderOverview(); }));
    root.querySelectorAll('[data-jump-acc]').forEach((el) => el.addEventListener('click', () => switchToAccount(el.dataset.jumpAcc)));
    root.querySelectorAll('[data-go-view]').forEach((el) => el.addEventListener('click', () => setActiveView(el.dataset.goView)));
    root.querySelectorAll('[data-go-approval]').forEach((el) => el.addEventListener('click', () => { wb.selectedApprovalId = el.dataset.goApproval; setActiveView('approvals'); }));
    root.querySelectorAll('[data-go-batch]').forEach((el) => el.addEventListener('click', () => { wb.activeBatchId = el.dataset.goBatch; setActiveView('batches'); }));
  }

  // ===== VIEW 2: 协作 (Collab) =====
  function getRooms() {
    const rooms = lsGet(KEYS.ROOMS, null);
    return Array.isArray(rooms) && rooms.length ? rooms : DEFAULT_ROOMS;
  }

  function renderCollab() {
    const root = $('wbViewCollab');
    if (!root) return;
    const prevInput = $('wbChatInput');
    if (prevInput) wb.collabDraft = prevInput.value;
    const rooms = getRooms();
    const activeRoom = rooms.find((r) => r.id === wb.activeRoomId) || rooms[0];
    wb.activeRoomId = activeRoom.id;
    const chatMap = lsGet(KEYS.CHAT, {});
    const msgs = Array.isArray(chatMap[activeRoom.id]) ? chatMap[activeRoom.id] : [];
    const allTpls = [...BUILTIN_TPLS, ...wb.templates.map((t) => ({ id: t.id || t.name, name: t.name, body: t.body || t.content || '' }))];
    const SOCIAL_PLATS = new Set(['tiktok', 'douyin', 'xhs', 'youtube', 'x', 'toutiao']);
    const aiAccounts = wb.accounts
      .filter((a) => !SOCIAL_PLATS.has(String(a.platform || '').toLowerCase()) && !/今日头条|抖音|小红书|tiktok|youtube/i.test(String(a.name || '')))
      .sort((a, b) => {
        const am = /主控/.test(a.name || '') ? 0 : 1;
        const bm = /主控/.test(b.name || '') ? 0 : 1;
        if (am !== bm) return am - bm;
        return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true, sensitivity: 'base' });
      });
    const PLAT_LABELS = { muse: 'Muse', chatgpt: 'ChatGPT', deepseek: 'DeepSeek', gemini: 'Gemini', grok: 'Grok', doubao: '豆包', claude: 'Claude', custom: '其他AI' };
    const aiGroups = new Map();
    aiAccounts.forEach((a) => {
      const k = a.platform || 'custom';
      if (!aiGroups.has(k)) aiGroups.set(k, []);
      aiGroups.get(k).push(a);
    });
    if (!wb.collabPlatFilter || (wb.collabPlatFilter !== 'all' && !aiGroups.has(wb.collabPlatFilter))) {
      wb.collabPlatFilter = 'muse';
      if (!aiGroups.has('muse')) wb.collabPlatFilter = 'all';
    }
    const shownMentions = wb.collabPlatFilter === 'all' ? aiAccounts : (aiGroups.get(wb.collabPlatFilter) || []);
    const aiIdSet = new Set(aiAccounts.map((a) => a.id));
    wb.collabSelectedIds = wb.collabSelectedIds.filter((id) => aiIdSet.has(id));

    root.innerHTML = `
      <div class="wb-head">
        <div class="wb-head-left">
          <h1 class="wb-title">多号协作室</h1>
          <span class="wb-subtitle">群聊协同 · @点名派发 · 5 种协作模式 · 提示词模板</span>
        </div>
        <div class="wb-head-actions">
          <div class="wb-seg">
            <button class="wb-seg-btn ${wb.collabTab === 'room' ? 'is-active' : ''}" data-cl-tab="room">拉群干活</button>
            <button class="wb-seg-btn ${wb.collabTab === 'templates' ? 'is-active' : ''}" data-cl-tab="templates">提示词模板</button>
          </div>
          <button class="btn-hub btn-xs" id="wbCollabWarmup" title="后台批量启动当前勾选成员的隔离窗口，方便直接派发">⚡ 预热已选</button>
          <button class="btn-ghost btn-xs" id="wbCollabExport">📋 导出记录 MD</button>
        </div>
      </div>

      ${wb.collabTab === 'room' ? `
      <div class="wb-collab-layout">
        <aside class="wb-collab-sidebar wb-card">
          <div class="wb-card-hdr">
            <div class="wb-card-title">协作频道</div>
            <button class="btn-ghost btn-xs" id="wbAddRoom">+ 建群</button>
          </div>
          <div id="wbNewRoomRow" class="wb-new-room-row hidden">
            <input id="wbNewRoomName" class="wb-input" type="text" placeholder="输入群名（回车创建）..." />
            <button class="btn-primary btn-xs" id="wbConfirmAddRoom">创建</button>
          </div>
          <div class="wb-room-list">
            ${rooms.map((r) => `<div class="wb-room-item ${r.id === activeRoom.id ? 'is-active' : ''}" data-room-id="${esc(r.id)}">
              <div class="wb-room-info">
                <strong>${esc(r.name)}</strong><small>${esc(r.desc || '')}</small>
              </div>
              ${rooms.length > 1 ? `<button class="wb-room-del" data-del-room="${esc(r.id)}" title="删除该频道">✕</button>` : ''}
            </div>`).join('')}
          </div>
          <div class="wb-card-hdr">
            <div class="wb-card-title">参与成员 (${wb.collabSelectedIds.length})</div>
            <button class="btn-ghost btn-xs" id="wbCollabWarmupSide" title="一键预热勾选成员窗口">⚡ 预热</button>
          </div>
          <div class="wb-member-check-list">
            ${Array.from(aiGroups.entries()).map(([pid, list]) => {
              const label = PLAT_LABELS[pid] || pid.toUpperCase();
              const isOpen = pid === (wb.collabPlatFilter === 'all' ? 'muse' : wb.collabPlatFilter);
              return `<details class="wb-ai-group" ${isOpen ? 'open' : ''} style="margin-bottom:6px;border:1px solid var(--border,rgba(148,163,184,0.22));border-radius:10px;padding:4px 6px;">
                <summary style="cursor:pointer;font-size:12px;font-weight:700;padding:4px 2px;display:flex;align-items:center;justify-content:space-between;list-style:none;">
                  <span>${esc(label)}</span>
                  <span class="wb-badge muted">${list.length}</span>
                </summary>
                <div style="display:flex;flex-direction:column;gap:2px;margin-top:4px;max-height:220px;overflow-y:auto;">
                  ${list.map((a) => `<label class="wb-member-check">
                    <input type="checkbox" data-cl-mem="${esc(a.id)}" ${wb.collabSelectedIds.includes(a.id) ? 'checked' : ''} />
                    <span class="wb-dot ${isOnline(a) ? 'ok' : 'muted'}"></span>
                    <span>${esc(a.name)}</span>
                  </label>`).join('')}
                </div>
              </details>`;
            }).join('') || '<div class="wb-empty">请先添加 AI Agent 账号</div>'}
          </div>
        </aside>

        <section class="wb-collab-main wb-card">
          <div class="wb-card-hdr" style="flex-direction:column;align-items:stretch;gap:8px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <div class="wb-chip-bar" style="flex-wrap:wrap;">
                <button class="wb-chip ${wb.collabPlatFilter === 'all' ? 'is-active' : ''}" data-cl-pfilter="all">全部 AI (${aiAccounts.length})</button>
                ${Array.from(aiGroups.entries()).map(([pid, list]) => `<button class="wb-chip ${wb.collabPlatFilter === pid ? 'is-active' : ''}" data-cl-pfilter="${esc(pid)}">${esc(PLAT_LABELS[pid] || pid.toUpperCase())} (${list.length})</button>`).join('')}
              </div>
              <div class="wb-seg">
                ${COLLAB_MODES.map((m) => `<button class="wb-seg-btn ${wb.collabMode === m.id ? 'is-active' : ''}" data-cl-mode="${m.id}">${m.label}</button>`).join('')}
              </div>
            </div>
            <div class="wb-member-strip" style="max-height:84px;overflow-y:auto;">
              ${shownMentions.map((a) => `<button class="wb-member-pill ${wb.collabSelectedIds.includes(a.id) ? 'is-selected' : ''}" data-mention-id="${esc(a.id)}" data-mention-name="${esc(a.name)}">@${esc(a.name)}</button>`).join('')}
            </div>
          </div>
          <div id="wbChatStream" class="wb-chat-stream">
            ${msgs.length ? msgs.map((m) => `<div class="wb-chat-msg ${m.sender === 'me' ? 'is-me' : ''}">
              <div class="wb-chat-avatar">${esc((m.author || 'AI').slice(0, 2))}</div>
              <div class="wb-chat-bubble">
                <div class="wb-chat-meta"><strong>${esc(m.author)}</strong><span>${esc(m.mode || '')}</span><span class="wb-mono">${esc(m.time)}</span></div>
                <div>${esc(m.text).replace(/@([^\s@]+)/g, '<span class="wb-chat-mention">@$1</span>').replace(/\n/g, '<br/>')}</div>
              </div>
            </div>`).join('') : '<div class="wb-empty">在下方输入指令，点击 @成员 快速点名，支持并行 / 评审 / 接力 / 指挥官模式直接派发到各账号窗口。</div>'}
          </div>
          <div class="wb-chat-composer">
            <textarea id="wbChatInput" class="wb-textarea" rows="3" placeholder="输入协同指令（Ctrl+Enter 发送）...">${esc(wb.collabDraft || '')}</textarea>
            <div class="wb-toolbar">
              <button class="btn-hub btn-xs" id="wbCollabWarmupBar" title="后台启动未预热的选中窗口">⚡ 预热未启动成员</button>
              <button class="btn-ghost btn-xs" id="wbCollabPull">📥 抓取成员最新回复</button>
              <button class="btn-ghost btn-xs" id="wbCollabClear">🗑️ 清空频道</button>
              <button class="btn-primary btn-xs" id="wbCollabSend">🚀 发送给已选成员 (${wb.collabSelectedIds.length})</button>
            </div>
          </div>
        </section>
      </div>` : `
      <div class="wb-card">
        <div class="wb-card-hdr"><div class="wb-card-title">提示词模板库</div></div>
        <div class="wb-card-body">
          <div class="wb-tpl-grid">
            ${allTpls.map((t) => `<div class="wb-tpl-card">
              <div class="wb-card-title">${esc(t.name)}</div>
              <p class="wb-subtitle">${esc(t.body)}</p>
              <button class="btn-ghost btn-xs" data-use-tpl="${esc(t.body)}">填入协作室</button>
            </div>`).join('')}
          </div>
          <div class="wb-tpl-form">
            <input id="wbTplName" class="wb-input" type="text" placeholder="新模板名称（如 /脚本大纲）" />
            <textarea id="wbTplBody" class="wb-textarea" rows="2" placeholder="模板正文，支持 {{item}} 占位符..."></textarea>
            <button class="btn-primary btn-xs" id="wbTplSave">+ 保存模板</button>
          </div>
        </div>
      </div>`}
    `;

    const stream = $('wbChatStream');
    if (stream) stream.scrollTop = stream.scrollHeight;
    root.querySelectorAll('[data-cl-tab]').forEach((b) => b.addEventListener('click', () => { wb.collabTab = b.dataset.clTab; renderCollab(); }));
    root.querySelectorAll('[data-room-id]').forEach((b) => b.addEventListener('click', () => { wb.activeRoomId = b.dataset.roomId; renderCollab(); }));
    root.querySelectorAll('[data-cl-mode]').forEach((b) => b.addEventListener('click', () => { wb.collabMode = b.dataset.clMode; renderCollab(); }));
    root.querySelectorAll('[data-cl-pfilter]').forEach((b) => b.addEventListener('click', () => { wb.collabPlatFilter = b.dataset.clPfilter; renderCollab(); }));
    root.querySelectorAll('[data-cl-mem]').forEach((chk) => chk.addEventListener('change', () => {
      const id = chk.dataset.clMem;
      wb.collabSelectedIds = chk.checked ? [...new Set([...wb.collabSelectedIds, id])] : wb.collabSelectedIds.filter((x) => x !== id);
      renderCollab();
    }));
    root.querySelectorAll('[data-mention-id]').forEach((btn) => btn.addEventListener('click', () => {
      const inp = $('wbChatInput');
      if (inp) { inp.value = `${inp.value ? inp.value + ' ' : ''}@${btn.dataset.mentionName} `; wb.collabDraft = inp.value; inp.focus(); }
    }));
    const warmupCollabSelected = () => {
      const targets = wb.accounts.filter((a) => wb.collabSelectedIds.includes(a.id));
      if (!targets.length) return toast('请先在左侧勾选要预热的成员');
      if (typeof window.ensureWebview !== 'function') return toast('预热接口未就绪，请先切换到工作台');
      const cold = targets.filter((a) => !isOnline(a));
      if (!cold.length) return toast(`✅ 已选 ${targets.length} 个成员窗口均已在线`);
      let started = 0;
      for (const acc of cold) {
        try {
          window.ensureWebview(acc);
          started++;
        } catch {}
      }
      toast(`⚡ 正在后台预热 ${started} 个成员窗口（约 3~5 秒就绪）`);
      setTimeout(() => { if (wb.activeView === 'collab') renderCollab(); }, 1000);
      setTimeout(() => { if (wb.activeView === 'collab') renderCollab(); }, 3500);
    };
    $('wbCollabWarmup')?.addEventListener('click', warmupCollabSelected);
    $('wbCollabWarmupSide')?.addEventListener('click', warmupCollabSelected);
    $('wbCollabWarmupBar')?.addEventListener('click', warmupCollabSelected);
    root.querySelectorAll('[data-del-room]').forEach((delBtn) => delBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const delId = delBtn.dataset.delRoom;
      if (rooms.length <= 1) return toast('至少保留 1 个协作频道');
      const targetRoom = rooms.find((r) => r.id === delId);
      const next = rooms.filter((r) => r.id !== delId);
      lsSet(KEYS.ROOMS, next);
      const cm = lsGet(KEYS.CHAT, {});
      delete cm[delId];
      lsSet(KEYS.CHAT, cm);
      if (wb.activeRoomId === delId) wb.activeRoomId = next[0].id;
      toast(`已删除频道「${targetRoom ? targetRoom.name : delId}」`);
      renderCollab();
    }));
    const createRoom = () => {
      const inp = $('wbNewRoomName');
      const customName = (inp?.value || '').trim();
      const name = customName || `协同群-${rooms.length + 1}`;
      const next = [...rooms, { id: `room_${Date.now()}`, name, desc: '自定义协作频道', members: [] }];
      lsSet(KEYS.ROOMS, next);
      wb.activeRoomId = next[next.length - 1].id;
      toast(`已创建频道「${name}」`);
      renderCollab();
    };
    $('wbAddRoom')?.addEventListener('click', () => {
      const row = $('wbNewRoomRow');
      if (!row) return createRoom();
      row.classList.toggle('hidden');
      if (!row.classList.contains('hidden')) $('wbNewRoomName')?.focus();
    });
    $('wbConfirmAddRoom')?.addEventListener('click', createRoom);
    $('wbNewRoomName')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); createRoom(); }
      if (ev.key === 'Escape') $('wbNewRoomRow')?.classList.add('hidden');
    });
    const doSend = async () => {
      const raw = ($('wbChatInput')?.value || '').trim();
      if (!raw) return toast('请输入协同指令');
      const modeObj = COLLAB_MODES.find((m) => m.id === wb.collabMode) || COLLAB_MODES[0];
      const targets = wb.accounts.filter((a) => wb.collabSelectedIds.includes(a.id));
      if (!targets.length) return toast('请至少勾选 1 个参与成员');
      const cm = lsGet(KEYS.CHAT, {});
      const list = cm[activeRoom.id] || [];
      list.push({ sender: 'me', author: '指挥官', mode: modeObj.label, time: fmtTime(), text: raw });
      let relayContext = raw;
      for (const acc of targets) {
        const res = await sendToWebview(acc.id, modeObj.prefix + relayContext, true);
        list.push({ sender: 'bot', author: acc.name, mode: modeObj.label, time: fmtTime(), text: res.ok ? '✅ 已直发至窗口并提交执行' : `⚠️ ${res.error}` });
        if (wb.collabMode === 'relay' && res.ok) relayContext = `[来自 ${acc.name} 的接力环节]\n${raw}`;
      }
      cm[activeRoom.id] = list.slice(-80);
      lsSet(KEYS.CHAT, cm);
      wb.collabDraft = '';
      if ($('wbChatInput')) $('wbChatInput').value = '';
      pushTicker(`协作室「${activeRoom.name}」以${modeObj.label}模式派发给 ${targets.length} 个账号`, 'info');
      renderCollab();
    };
    $('wbCollabSend')?.addEventListener('click', doSend);
    $('wbChatInput')?.addEventListener('input', (e) => { wb.collabDraft = e.target.value; });
    $('wbChatInput')?.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') doSend(); });
    $('wbCollabPull')?.addEventListener('click', async () => {
      const targets = wb.accounts.filter((a) => wb.collabSelectedIds.includes(a.id));
      if (!targets.length) return toast('请先勾选成员');
      const cm = lsGet(KEYS.CHAT, {});
      const list = cm[activeRoom.id] || [];
      let pulled = 0;
      for (const acc of targets) {
        const reply = await readWebviewReply(acc.id);
        if (reply) { list.push({ sender: 'bot', author: acc.name, mode: '回传', time: fmtTime(), text: reply.slice(0, 600) }); pulled++; }
      }
      cm[activeRoom.id] = list.slice(-80);
      lsSet(KEYS.CHAT, cm);
      toast(pulled ? `已抓取 ${pulled} 条最新回复` : '暂无可抓取的已加载窗口回复');
      renderCollab();
    });
    $('wbCollabClear')?.addEventListener('click', () => {
      const cm = lsGet(KEYS.CHAT, {});
      cm[activeRoom.id] = [];
      lsSet(KEYS.CHAT, cm);
      renderCollab();
    });
    $('wbCollabExport')?.addEventListener('click', async () => {
      const md = `# ${activeRoom.name} 协作记录\n\n` + msgs.map((m) => `### ${m.author} (${m.time} · ${m.mode || '自由'})\n${m.text}\n`).join('\n');
      await window.musehub?.copyText?.(md);
      toast('✅ 已复制协作记录 Markdown');
    });
    root.querySelectorAll('[data-use-tpl]').forEach((b) => b.addEventListener('click', () => {
      wb.collabDraft = b.dataset.useTpl || '';
      wb.collabTab = 'room';
      renderCollab();
      const inp = $('wbChatInput');
      if (inp) { inp.value = wb.collabDraft; inp.focus(); }
    }));
    $('wbTplSave')?.addEventListener('click', async () => {
      const name = ($('wbTplName')?.value || '').trim();
      const body = ($('wbTplBody')?.value || '').trim();
      if (!name || !body) return toast('请填写模板名称和正文');
      if (window.musehub?.saveTemplate) await window.musehub.saveTemplate({ name, body });
      toast(`✅ 已保存模板 ${name}`);
      await refreshData();
      renderCollab();
    });
  }

  // ===== VIEW 3: 批次任务 (Batches) =====
  const LANES = [
    { id: 'queued', label: '排队中', tone: 'muted' },
    { id: 'running', label: '执行中', tone: 'info' },
    { id: 'review', label: '待审批', tone: 'warn' },
    { id: 'done', label: '已完成', tone: 'ok' },
    { id: 'failed', label: '失败 / 待核查', tone: 'danger' },
  ];

  function getBatches() {
    const saved = lsGet(KEYS.BATCHES, []);
    if (saved.length) return saved;
    if (!wb.tasks.length) return [];
    const mapState = (s) => (s === '已完成' || s === '已推草稿' ? 'done' : s === '进行中' ? 'running' : 'queued');
    return [{
      id: 'batch-ledger-sync',
      name: '共享台账任务镜像',
      template: '{{item}}',
      createdAt: todayKey(),
      items: wb.tasks.map((t) => ({
        id: `it_${t.id || Math.random().toString(36).slice(2, 8)}`,
        title: t.topic || '未命名任务',
        prompt: t.topic || '',
        accountId: t.accountId || '',
        accountName: t.accountName || '未指派',
        state: mapState(t.status),
        updatedAt: fmtTime(t.updatedAt),
        output: t.note || '',
      })),
    }];
  }

  function saveBatches(list) {
    lsSet(KEYS.BATCHES, list);
  }

  function renderBatches() {
    const root = $('wbViewBatches');
    if (!root) return;
    const batches = getBatches();
    const active = batches.find((b) => b.id === wb.activeBatchId) || batches[0] || null;
    if (active) wb.activeBatchId = active.id;
    const allItems = active ? (active.items || []) : [];
    const filtered = allItems.filter((it) => {
      if (wb.batchStateFilter !== 'all' && it.state !== wb.batchStateFilter) return false;
      if (wb.batchSearch && !(`${it.title} ${it.accountName} ${it.output || ''}`).toLowerCase().includes(wb.batchSearch.toLowerCase())) return false;
      return true;
    });
    const doneCnt = allItems.filter((x) => x.state === 'done').length;
    const pct = allItems.length ? Math.round((doneCnt / allItems.length) * 100) : 0;

    root.innerHTML = `
      <div class="wb-head">
        <div class="wb-head-left">
          <h1 class="wb-title">批次任务看板</h1>
          <span class="wb-subtitle">{{item}} 分片派单 · 5 泳道状态流转 · Dry Run 预检</span>
        </div>
        <div class="wb-head-actions">
          <select id="wbBatchSelect" class="wb-select">
            ${batches.length ? batches.map((b) => `<option value="${esc(b.id)}" ${active && b.id === active.id ? 'selected' : ''}>${esc(b.name)} (${(b.items || []).length})</option>`).join('')
              : '<option value="">暂无批次</option>'}
          </select>
          <button class="btn-primary btn-xs" id="wbToggleBatchCreator">${wb.showBatchCreator ? '收起新建' : '+ 新建分片批次'}</button>
          <button class="btn-ghost btn-xs" id="wbBatchExportMd">📋 导出 MD</button>
          <button class="btn-ghost btn-xs" id="wbBatchExportCsv">⬇️ 导出 CSV</button>
        </div>
      </div>

      ${wb.showBatchCreator ? `
      <div class="wb-card wb-batch-creator">
        <div class="wb-card-hdr"><div class="wb-card-title">新建 {{item}} 分片批次</div></div>
        <div class="wb-card-body">
          <div class="wb-toolbar">
            <input id="wbNewBatchName" class="wb-input" type="text" placeholder="批次名称（如：本周短视频分片-01）" value="${esc(wb.batchDraft.name || `分片批次-${todayKey()}`)}" />
            <select id="wbNewBatchAssign" class="wb-select">
              <option value="round-robin" ${wb.batchDraft.assign === 'round-robin' ? 'selected' : ''}>自动轮询分配给全部账号</option>
              ${wb.accounts.map((a) => `<option value="${esc(a.id)}" ${wb.batchDraft.assign === a.id ? 'selected' : ''}>全部指派给：${esc(a.name)}</option>`).join('')}
            </select>
          </div>
          <textarea id="wbNewBatchTpl" class="wb-textarea" rows="2" placeholder="指令模板（用 {{item}} 代表每行分片内容）">${esc(wb.batchDraft.tpl)}</textarea>
          <textarea id="wbNewBatchItems" class="wb-textarea" rows="4" placeholder="每行 1 个分片条目，例如：&#10;闻鸡起舞&#10;破釜沉舟&#10;卧薪尝胆">${esc(wb.batchDraft.items)}</textarea>
          <pre id="wbBatchDryRunBox" class="wb-md-preview ${wb.batchDryRunText ? '' : 'hidden'}">${esc(wb.batchDryRunText)}</pre>
          <div class="wb-toolbar">
            <button class="btn-ghost btn-xs" id="wbBatchDryRun">🧪 Dry Run 预检</button>
            <button class="btn-primary btn-xs" id="wbBatchCreateRun">🚀 创建批次并立即派发</button>
          </div>
        </div>
      </div>` : ''}

      ${active ? `
      <div class="wb-card wb-batch-summary">
        <div class="wb-card-hdr">
          <div class="wb-card-title">${esc(active.name)} · 进度 ${doneCnt}/${allItems.length} (${pct}%)</div>
          <div class="wb-toolbar">
            <button class="btn-accent btn-xs" id="wbBatchDispatchQueued">⚡ 派发排队项</button>
            <button class="btn-ghost btn-xs" id="wbBatchDelete">🗑️ 删除批次</button>
          </div>
        </div>
        <div class="wb-card-body">
          <div class="wb-subtitle">模板：${esc(active.template || '{{item}}')}</div>
          <div class="wb-progress-bar"><div class="wb-progress-fill" style="width:${pct}%"></div></div>
        </div>
      </div>` : ''}

      <div class="wb-toolbar">
        <div class="wb-seg">
          <button class="wb-seg-btn ${wb.batchViewMode === 'kanban' ? 'is-active' : ''}" data-bv-mode="kanban">状态看板</button>
          <button class="wb-seg-btn ${wb.batchViewMode === 'table' ? 'is-active' : ''}" data-bv-mode="table">结果对比</button>
        </div>
        <input id="wbBatchSearch" class="wb-search" type="text" placeholder="搜索分片/账号..." value="${esc(wb.batchSearch)}" />
        <select id="wbBatchStateSel" class="wb-select">
          <option value="all" ${wb.batchStateFilter === 'all' ? 'selected' : ''}>全部状态</option>
          ${LANES.map((l) => `<option value="${l.id}" ${wb.batchStateFilter === l.id ? 'selected' : ''}>${l.label}</option>`).join('')}
        </select>
      </div>

      ${wb.batchViewMode === 'kanban' ? `
      <div class="wb-kanban">
        ${LANES.map((lane) => {
          const cards = filtered.filter((x) => x.state === lane.id);
          return `<div class="wb-lane">
            <div class="wb-lane-hdr">
              <span><span class="wb-dot ${lane.tone}"></span>${lane.label}</span>
              <span class="wb-lane-count">${cards.length}</span>
            </div>
            <div class="wb-lane-body">
              ${cards.length ? cards.map((c) => `<div class="wb-kanban-card">
                <div class="wb-kanban-card-title">${esc(c.title)}</div>
                <div class="wb-kanban-card-meta">${esc(c.accountName || '未指派')} · <span class="wb-mono">${esc(c.updatedAt || '')}</span></div>
                ${c.output ? `<div class="wb-kanban-card-meta">${esc(c.output.slice(0, 60))}</div>` : ''}
                <div class="wb-kanban-card-actions">
                  ${c.state !== 'done' ? `<button class="btn-ghost btn-xs" data-card-next="${esc(c.id)}">→ 推进</button>` : ''}
                  ${c.state === 'failed' || c.state === 'queued' ? `<button class="btn-ghost btn-xs" data-card-send="${esc(c.id)}">⚡ 派发</button>` : ''}
                  ${c.accountId ? `<button class="btn-ghost btn-xs" data-card-jump="${esc(c.accountId)}">窗口</button>` : ''}
                </div>
              </div>`).join('') : '<div class="wb-empty">空</div>'}
            </div>
          </div>`;
        }).join('')}
      </div>` : `
      <div class="wb-table-wrap wb-card">
        <table class="wb-table">
          <thead><tr><th>分片条目</th><th>指派账号</th><th>状态</th><th>更新时间</th><th>执行结果 / 备注</th><th>操作</th></tr></thead>
          <tbody>
            ${filtered.length ? filtered.map((c) => `<tr>
              <td>${esc(c.title)}</td>
              <td>${esc(c.accountName)}</td>
              <td><span class="wb-badge ${LANES.find((l) => l.id === c.state)?.tone || 'muted'}">${LANES.find((l) => l.id === c.state)?.label || c.state}</span></td>
              <td class="wb-mono">${esc(c.updatedAt || '')}</td>
              <td>${esc((c.output || '-').slice(0, 80))}</td>
              <td>${c.accountId ? `<button class="btn-ghost btn-xs" data-card-jump="${esc(c.accountId)}">切窗口</button>` : '-'}</td>
            </tr>`).join('') : '<tr><td colspan="6" class="wb-empty">暂无匹配条目</td></tr>'}
          </tbody>
        </table>
      </div>`}
    `;

    $('wbToggleBatchCreator')?.addEventListener('click', () => { wb.showBatchCreator = !wb.showBatchCreator; wb.batchDryRunText = ''; renderBatches(); });
    $('wbBatchSelect')?.addEventListener('change', (e) => { wb.activeBatchId = e.target.value; renderBatches(); });
    const batchSearchEl = $('wbBatchSearch');
    if (batchSearchEl) {
      const applyBatchSearch = () => {
        const pos = batchSearchEl.selectionStart ?? batchSearchEl.value.length;
        wb.batchSearch = batchSearchEl.value;
        renderBatches();
        const next = $('wbBatchSearch');
        if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch {} }
      };
      batchSearchEl.addEventListener('input', (e) => { if (!e.isComposing) applyBatchSearch(); });
      batchSearchEl.addEventListener('compositionend', applyBatchSearch);
    }
    $('wbBatchStateSel')?.addEventListener('change', (e) => { wb.batchStateFilter = e.target.value; renderBatches(); });
    root.querySelectorAll('[data-bv-mode]').forEach((b) => b.addEventListener('click', () => { wb.batchViewMode = b.dataset.bvMode; renderBatches(); }));

    const syncBatchDraft = () => {
      if ($('wbNewBatchName')) wb.batchDraft.name = $('wbNewBatchName').value;
      if ($('wbNewBatchTpl')) wb.batchDraft.tpl = $('wbNewBatchTpl').value;
      if ($('wbNewBatchItems')) wb.batchDraft.items = $('wbNewBatchItems').value;
      if ($('wbNewBatchAssign')) wb.batchDraft.assign = $('wbNewBatchAssign').value;
    };
    $('wbNewBatchName')?.addEventListener('input', syncBatchDraft);
    $('wbNewBatchTpl')?.addEventListener('input', syncBatchDraft);
    $('wbNewBatchItems')?.addEventListener('input', syncBatchDraft);
    $('wbNewBatchAssign')?.addEventListener('change', syncBatchDraft);

    const buildDraftItems = () => {
      syncBatchDraft();
      const tpl = (wb.batchDraft.tpl || '{{item}}').trim();
      const lines = (wb.batchDraft.items || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const assign = wb.batchDraft.assign || 'round-robin';
      return lines.map((line, idx) => {
        const acc = assign === 'round-robin' ? (wb.accounts[idx % Math.max(1, wb.accounts.length)] || null) : wb.accounts.find((a) => a.id === assign);
        return {
          id: `it_${Date.now()}_${idx}`,
          title: line,
          prompt: tpl.includes('{{item}}') ? tpl.replace(/\{\{item\}\}/g, line) : `${tpl}\n${line}`,
          accountId: acc?.id || '',
          accountName: acc?.name || '未指派',
          state: 'queued',
          updatedAt: fmtTime(),
          output: '',
        };
      });
    };

    $('wbBatchDryRun')?.addEventListener('click', () => {
      const items = buildDraftItems();
      if (!items.length) return toast('请至少输入 1 行分片条目');
      wb.batchDryRunText = items.map((it, i) => `#${i + 1} [${it.accountName}] ${it.title}\n   => ${it.prompt.slice(0, 120)}`).join('\n');
      const box = $('wbBatchDryRunBox');
      if (box) {
        box.textContent = wb.batchDryRunText;
        box.classList.remove('hidden');
      }
    });

    $('wbBatchCreateRun')?.addEventListener('click', async () => {
      syncBatchDraft();
      const name = (wb.batchDraft.name || '').trim() || `批次-${fmtTime()}`;
      const tpl = (wb.batchDraft.tpl || '{{item}}').trim();
      const items = buildDraftItems();
      if (!items.length) return toast('请至少输入 1 行分片条目');
      const newBatch = { id: `batch_${Date.now()}`, name, template: tpl, createdAt: todayKey(), items };
      for (const it of newBatch.items) {
        if (!it.accountId) continue;
        const res = await sendToWebview(it.accountId, it.prompt, true);
        it.state = res.ok ? 'running' : 'failed';
        it.output = res.ok ? '已派发至窗口' : (res.error || '派发失败');
        it.updatedAt = fmtTime();
      }
      const next = [newBatch, ...lsGet(KEYS.BATCHES, [])];
      saveBatches(next);
      wb.activeBatchId = newBatch.id;
      wb.showBatchCreator = false;
      wb.batchDryRunText = '';
      wb.batchDraft = {
        name: '',
        tpl: '请围绕选题《{{item}}》生成完整脚本与分镜，注意防撞车并直接输出成片大纲。',
        items: '',
        assign: 'round-robin',
      };
      pushTicker(`创建并派发批次「${name}」(${items.length} 项)`, 'ok');
      updateApprovalBadge();
      renderBatches();
    });

    const mutateActive = (fn) => {
      const list = lsGet(KEYS.BATCHES, []);
      const idx = list.findIndex((b) => b.id === wb.activeBatchId);
      if (idx < 0) return toast('当前为只读台账镜像，请先新建分片批次');
      fn(list[idx]);
      saveBatches(list);
      updateApprovalBadge();
      renderBatches();
    };

    $('wbBatchDispatchQueued')?.addEventListener('click', async () => {
      const list = lsGet(KEYS.BATCHES, []);
      const idx = list.findIndex((b) => b.id === wb.activeBatchId);
      if (idx < 0) return toast('请先选择可编辑的分片批次');
      let sent = 0;
      for (const it of list[idx].items || []) {
        if (it.state !== 'queued' || !it.accountId) continue;
        const res = await sendToWebview(it.accountId, it.prompt, true);
        it.state = res.ok ? 'running' : 'failed';
        it.output = res.ok ? '已派发' : (res.error || '派发失败');
        it.updatedAt = fmtTime();
        sent++;
      }
      saveBatches(list);
      toast(sent ? `已派发 ${sent} 条排队任务` : '没有可派发的排队任务');
      renderBatches();
    });

    $('wbBatchDelete')?.addEventListener('click', () => {
      const list = lsGet(KEYS.BATCHES, []).filter((b) => b.id !== wb.activeBatchId);
      saveBatches(list);
      wb.activeBatchId = list[0]?.id || null;
      toast('已删除当前批次');
      renderBatches();
    });

    const order = ['queued', 'running', 'review', 'done'];
    root.querySelectorAll('[data-card-next]').forEach((b) => b.addEventListener('click', () => mutateActive((batch) => {
      const it = batch.items.find((x) => x.id === b.dataset.cardNext);
      if (!it) return;
      const ni = order.indexOf(it.state);
      it.state = ni >= 0 && ni < order.length - 1 ? order[ni + 1] : 'done';
      it.updatedAt = fmtTime();
    })));
    root.querySelectorAll('[data-card-send]').forEach((b) => b.addEventListener('click', async () => {
      const list = lsGet(KEYS.BATCHES, []);
      const batch = list.find((x) => x.id === wb.activeBatchId);
      const it = batch?.items?.find((x) => x.id === b.dataset.cardSend);
      if (!it || !it.accountId) return toast('未绑定账号');
      const res = await sendToWebview(it.accountId, it.prompt, true);
      it.state = res.ok ? 'running' : 'failed';
      it.output = res.ok ? '已重新派发' : (res.error || '失败');
      it.updatedAt = fmtTime();
      saveBatches(list);
      renderBatches();
    }));
    root.querySelectorAll('[data-card-jump]').forEach((b) => b.addEventListener('click', () => switchToAccount(b.dataset.cardJump)));

    $('wbBatchExportMd')?.addEventListener('click', async () => {
      if (!active) return;
      const md = `# 批次任务：${active.name}\n\n| 分片 | 账号 | 状态 | 备注 |\n|---|---|---|---|\n` +
        allItems.map((c) => `| ${c.title} | ${c.accountName} | ${c.state} | ${(c.output || '').replace(/\n/g, ' ')} |`).join('\n');
      await window.musehub?.copyText?.(md);
      toast('✅ 已复制批次 Markdown');
    });
    $('wbBatchExportCsv')?.addEventListener('click', async () => {
      if (!active) return;
      const csv = '分片,账号,状态,更新时间,备注\n' + allItems.map((c) => [c.title, c.accountName, c.state, c.updatedAt, c.output].map((v) => `"${String(v || '').replace(/"/g, '""')}"`).join(',')).join('\n');
      await window.musehub?.copyText?.(csv);
      toast('✅ 已复制 CSV 到剪贴板');
    });
  }

  // ===== VIEW 4: 复盘 (Review) =====
  function buildDailyRetroMd(rows, metrics, alerts) {
    return [
      `# AIHUB 每日运营复盘 (${wb.reviewDate})`,
      '',
      `- 当日完成：${metrics.done}`,
      `- 成功率：${metrics.rate}%`,
      `- 失败/异常：${metrics.failed}`,
      `- 撞IP / 撞车预警：${metrics.alerts}`,
      `- 活跃节点：${metrics.activeNodes}/${wb.accounts.length}`,
      '',
      '## 异常与待关注',
      ...(alerts.length ? alerts.map((a) => `- ${a}`) : ['- 今日无异常预警']),
      '',
      '## 各账号产出明细',
      '| 账号 | 平台 | 状态 | 完成 | 异常 | 出口 IP | 重点产出 |',
      '|---|---|---|---|---|---|---|',
      ...rows.map((r) => `| ${r.name} | ${r.platform} | ${r.stage} | ${r.done} | ${r.fail} | ${r.ip} | ${r.highlight} |`),
    ].join('\n');
  }

  function renderReview() {
    const root = $('wbViewReview');
    if (!root) return;
    const batches = lsGet(KEYS.BATCHES, []);
    const batchItems = batches.flatMap((b) => b.items || []);
    const ipDup = getIpCollisions(wb.accounts);
    const dupTopics = getDuplicateTopics(wb.tasks);

    const rows = wb.accounts.map((a) => {
      const aTasks = wb.tasks.filter((t) => t.accountId === a.id || t.accountName === a.name);
      const aBatch = batchItems.filter((it) => it.accountId === a.id || it.accountName === a.name);
      const done = aTasks.filter((t) => t.status === '已完成' || t.status === '已推草稿').length + aBatch.filter((x) => x.state === 'done').length;
      const fail = aBatch.filter((x) => x.state === 'failed').length + (a.lastIp && ipDup[a.lastIp] ? 1 : 0);
      const highlight = (aTasks[0]?.topic || aBatch[0]?.title || '-');
      return { id: a.id, name: a.name, platform: (a.platform || '').toUpperCase(), stage: isOnline(a) ? '在线运行' : '休眠', done, fail, ip: a.lastIp || '未测', highlight };
    });
    const visibleRows = wb.reviewOnlyActive ? rows.filter((r) => r.done > 0 || r.fail > 0) : rows;
    const totalDone = rows.reduce((s, r) => s + r.done, 0);
    const totalFail = rows.reduce((s, r) => s + r.fail, 0);
    const rate = totalDone + totalFail ? Math.round((totalDone / (totalDone + totalFail)) * 100) : 100;
    const alerts = [
      ...Object.entries(ipDup).map(([ip, list]) => `撞 IP (${ip}): ${list.map((a) => a.name).join(' / ')}`),
      ...dupTopics.map((arr) => `疑似撞车选题《${arr[0].topic}》(${arr.length} 条)`),
    ];
    const metrics = { done: totalDone, rate, failed: totalFail, alerts: alerts.length, activeNodes: wb.accounts.filter(isOnline).length };
    const md = buildDailyRetroMd(visibleRows, metrics, alerts);

    root.innerHTML = `
      <div class="wb-head">
        <div class="wb-head-left">
          <h1 class="wb-title">每日复盘与巡检</h1>
          <span class="wb-subtitle">产出统计 · 撞车与 IP 异常诊断 · 一键生成 Markdown 日报</span>
        </div>
        <div class="wb-head-actions">
          <input id="wbRevDate" class="wb-input" type="date" value="${esc(wb.reviewDate)}" />
          <label class="hub-opt-chk"><input id="wbRevOnly" type="checkbox" ${wb.reviewOnlyActive ? 'checked' : ''} /><span>仅看有产出</span></label>
          <button class="btn-ghost btn-xs" id="wbRevRefresh">🔍 立即刷新</button>
          <button class="btn-primary btn-xs" id="wbRevCopyMd">📋 复制日报 MD</button>
        </div>
      </div>

      <div class="wb-kpi-ribbon cols-5">
        <div class="wb-kpi-cell"><div class="wb-kpi-label">当日完成</div><div class="wb-kpi-val wb-tone-ok">${metrics.done}</div><div class="wb-kpi-sub">台账 + 批次产出</div></div>
        <div class="wb-kpi-cell"><div class="wb-kpi-label">执行成功率</div><div class="wb-kpi-val wb-tone-info">${metrics.rate}%</div><div class="wb-kpi-sub">完成占比</div></div>
        <div class="wb-kpi-cell"><div class="wb-kpi-label">当日失败 / 异常</div><div class="wb-kpi-val ${metrics.failed ? 'wb-tone-danger' : 'wb-tone-ok'}">${metrics.failed}</div><div class="wb-kpi-sub">需核查项</div></div>
        <div class="wb-kpi-cell"><div class="wb-kpi-label">撞 IP / 撞车预警</div><div class="wb-kpi-val ${metrics.alerts ? 'wb-tone-warn' : 'wb-tone-ok'}">${metrics.alerts}</div><div class="wb-kpi-sub">风控检测</div></div>
        <div class="wb-kpi-cell"><div class="wb-kpi-label">在线活跃节点</div><div class="wb-kpi-val wb-tone-ok">${metrics.activeNodes}</div><div class="wb-kpi-sub">共 ${wb.accounts.length} 个账号</div></div>
      </div>

      ${alerts.length ? `<div class="wb-alert-strip">${alerts.map((a) => `<span class="wb-badge warn">⚠️ ${esc(a)}</span>`).join('')}</div>` : ''}

      <div class="wb-review-grid">
        <div class="wb-table-wrap wb-card">
          <div class="wb-card-hdr"><div class="wb-card-title">账号产出明细 (${visibleRows.length})</div></div>
          <table class="wb-table">
            <thead><tr><th>账号</th><th>平台</th><th>阶段</th><th>完成</th><th>异常</th><th>出口 IP</th><th>重点产出</th></tr></thead>
            <tbody>
              ${visibleRows.length ? visibleRows.map((r) => `<tr>
                <td><button class="btn-ghost btn-xs" data-rev-jump="${esc(r.id)}">${esc(r.name)}</button></td>
                <td>${esc(r.platform)}</td>
                <td><span class="wb-badge ${r.stage === '在线运行' ? 'ok' : 'muted'}">${r.stage}</span></td>
                <td class="wb-mono">${r.done}</td>
                <td class="wb-mono ${r.fail ? 'wb-tone-danger' : ''}">${r.fail}</td>
                <td class="wb-mono">${esc(r.ip)}</td>
                <td>${esc(r.highlight)}</td>
              </tr>`).join('') : '<tr><td colspan="7" class="wb-empty">暂无记录</td></tr>'}
            </tbody>
          </table>
        </div>

        <div class="wb-card">
          <div class="wb-card-hdr"><div class="wb-card-title">Markdown 日报预览</div></div>
          <div class="wb-card-body"><pre class="wb-md-preview">${esc(md)}</pre></div>
        </div>
      </div>
    `;

    $('wbRevDate')?.addEventListener('change', (e) => { wb.reviewDate = e.target.value; renderReview(); });
    $('wbRevOnly')?.addEventListener('change', (e) => { wb.reviewOnlyActive = e.target.checked; renderReview(); });
    $('wbRevRefresh')?.addEventListener('click', async () => { await refreshData(); toast('已更新复盘数据'); renderReview(); });
    $('wbRevCopyMd')?.addEventListener('click', async () => { await window.musehub?.copyText?.(md); toast('✅ 已复制复盘日报 Markdown'); });
    root.querySelectorAll('[data-rev-jump]').forEach((b) => b.addEventListener('click', () => switchToAccount(b.dataset.revJump)));
  }

  // ===== VIEW 5: 审批 (Approvals) =====
  function appendApprovalLog(title, action, comment = '') {
    const logs = lsGet(KEYS.APPROVAL_LOGS, []);
    logs.unshift({
      id: `alog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: fmtTime(),
      date: new Date().toLocaleDateString(),
      title: String(title || '未命名审批'),
      action: String(action || ''),
      comment: String(comment || '').trim(),
    });
    lsSet(KEYS.APPROVAL_LOGS, logs.slice(0, 200));
  }

  function getAllApprovals() {
    const deletedSet = new Set(lsGet(KEYS.APPROVAL_DELETED, []));
    const manual = lsGet(KEYS.APPROVALS, []).filter((m) => !deletedSet.has(m.id) && !(m.autoKey && deletedSet.has(m.autoKey)));
    const handledMap = {};
    manual.forEach((m) => { if (m.autoKey) handledMap[m.autoKey] = m; });
    const autoList = [];
    Object.entries(getIpCollisions(wb.accounts)).forEach(([ip, list]) => {
      const key = `auto_ip_${ip}`;
      if (handledMap[key] || deletedSet.has(key)) return;
      autoList.push({
        id: key, autoKey: key, typeLabel: '撞IP风控', severity: 'danger', status: 'pending',
        title: `出口 IP 冲突：${ip}`, accountId: list[0]?.id || '', accountName: list.map((a) => a.name).join(' / '),
        time: wb.lastSync, detail: `检测到 ${list.length} 个账号共用同一出口 IP (${ip})，建议立即调整 Clash 端口或切换独立节点。`, comment: '',
      });
    });
    getDuplicateTopics(wb.tasks).forEach((arr) => {
      const key = `auto_dup_${arr[0].topic}`;
      if (handledMap[key] || deletedSet.has(key)) return;
      autoList.push({
        id: key, autoKey: key, typeLabel: '选题撞车', severity: 'warn', status: 'pending',
        title: `重复选题预警：《${arr[0].topic}》`, accountId: arr[0].accountId || '', accountName: arr.map((x) => x.accountName || '未知').join(' / '),
        time: wb.lastSync, detail: `台账中存在 ${arr.length} 条相同选题记录，请确认是否合并或改题。`, comment: '',
      });
    });
    lsGet(KEYS.BATCHES, []).forEach((b) => (b.items || []).filter((x) => x.state === 'failed' || x.state === 'review').forEach((it) => {
      const key = `auto_batch_${it.id}`;
      if (handledMap[key] || deletedSet.has(key)) return;
      autoList.push({
        id: key, autoKey: key, typeLabel: it.state === 'failed' ? '执行异常' : '批次待审', severity: it.state === 'failed' ? 'danger' : 'warn', status: 'pending',
        title: `${b.name} · ${it.title}`, accountId: it.accountId || '', accountName: it.accountName || '未指派',
        time: it.updatedAt || wb.lastSync, detail: it.output || '该分片处于待审批或失败状态，请复核后放行。', comment: '',
      });
    }));
    return [...autoList, ...manual];
  }

  function updateApprovalBadge() {
    const badge = $('wbApprovalBadge');
    if (!badge) return;
    const pending = getAllApprovals().filter((a) => a.status === 'pending').length;
    badge.textContent = String(pending);
    badge.classList.toggle('hidden', pending === 0);
  }

  function decideApproval(item, nextStatus, comment) {
    const manual = lsGet(KEYS.APPROVALS, []);
    const idx = manual.findIndex((m) => m.id === item.id || (item.autoKey && m.autoKey === item.autoKey));
    const updated = { ...item, status: nextStatus, comment: comment ?? item.comment ?? '', decidedAt: fmtTime() };
    if (idx >= 0) manual[idx] = updated;
    else manual.unshift(updated);
    lsSet(KEYS.APPROVALS, manual);
    const actText = nextStatus === 'approved' ? '通过' : nextStatus === 'rejected' ? '拒绝' : '忽略';
    appendApprovalLog(item.title, actText, comment);
    pushTicker(`审批「${item.title}」已标记为 ${actText}`, nextStatus === 'approved' ? 'ok' : 'warn');
    updateApprovalBadge();
    renderApprovals();
  }

  function deleteApproval(item, comment = '') {
    const manual = lsGet(KEYS.APPROVALS, []).filter((m) => m.id !== item.id && !(item.autoKey && m.autoKey === item.autoKey));
    lsSet(KEYS.APPROVALS, manual);
    if (item.autoKey) {
      const del = lsGet(KEYS.APPROVAL_DELETED, []);
      if (!del.includes(item.autoKey)) {
        del.push(item.autoKey);
        lsSet(KEYS.APPROVAL_DELETED, del);
      }
    }
    if (wb.selectedApprovalId === item.id) wb.selectedApprovalId = null;
    appendApprovalLog(item.title, '删除', comment);
    pushTicker(`已删除审批项「${item.title}」`, 'muted');
    updateApprovalBadge();
    toast(`🗑️ 已删除「${item.title}」`);
    renderApprovals();
  }

  function renderApprovals() {
    const root = $('wbViewApprovals');
    if (!root) return;
    const all = getAllApprovals();
    const list = all.filter((a) => wb.approvalFilter === 'all' || (wb.approvalFilter === 'pending' ? a.status === 'pending' : a.status !== 'pending'));
    const selected = list.find((a) => a.id === wb.selectedApprovalId) || list[0] || null;
    wb.selectedApprovalId = selected ? selected.id : null;
    const logs = lsGet(KEYS.APPROVAL_LOGS, []);
    const statusLabel = (s) => ({ pending: '待审批', approved: '已通过', rejected: '已拒绝', ignored: '已忽略' }[s] || s);

    root.innerHTML = `
      <div class="wb-head">
        <div class="wb-head-left">
          <h1 class="wb-title">审批收件箱</h1>
          <span class="wb-subtitle">自动捕获撞 IP / 撞车 / 批次异常 · 支持人工审批单、删除与审计日志留痕</span>
        </div>
        <div class="wb-head-actions">
          <div class="wb-chip-bar">
            ${[['all', '全部'], ['pending', '待审批'], ['handled', '已处理']].map(([k, l]) =>
              `<button class="wb-chip ${wb.approvalFilter === k ? 'is-active' : ''}" data-ap-filter="${k}">${l}</button>`
            ).join('')}
          </div>
          <button class="btn-ghost btn-xs" id="wbApClearHandled">🧹 清空已处理</button>
          <button class="btn-primary btn-xs" id="wbApToggleCreate">${wb.showApprovalCreator ? '收起表单' : '+ 新建审批单'}</button>
        </div>
      </div>

      ${wb.showApprovalCreator ? `
      <div class="wb-card wb-approval-create-form">
        <div class="wb-card-hdr"><div class="wb-card-title">发起人工审批</div></div>
        <div class="wb-card-body">
          <div class="wb-toolbar">
            <input id="wbApNewTitle" class="wb-input" type="text" placeholder="审批事项标题（如：Muse-3 高额度批量发送确认）" />
            <select id="wbApNewAcc" class="wb-select">
              <option value="">全局 / 不指定账号</option>
              ${wb.accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
            </select>
            <select id="wbApNewSev" class="wb-select">
              <option value="warn">中等风险</option><option value="danger">高风险</option><option value="info">普通确认</option>
            </select>
          </div>
          <textarea id="wbApNewDetail" class="wb-textarea" rows="2" placeholder="说明风险点、上下文或需要核准的动作..."></textarea>
          <button class="btn-primary btn-xs" id="wbApCreateBtn">提交至审批箱</button>
        </div>
      </div>` : ''}

      <div class="wb-approval-split">
        <div class="wb-approval-list wb-card">
          ${list.length ? list.map((item) => `<div class="wb-approval-item ${selected && selected.id === item.id ? 'is-selected' : ''}" data-ap-id="${esc(item.id)}">
            <div class="wb-approval-item-hdr">
              <span class="wb-badge ${esc(item.severity || 'warn')}">${esc(item.typeLabel || '审批')}</span>
              <span class="wb-badge ${item.status === 'pending' ? 'warn' : item.status === 'approved' ? 'ok' : 'muted'}">${statusLabel(item.status)}</span>
            </div>
            <div class="wb-approval-item-title">${esc(item.title)}</div>
            <div class="wb-approval-item-meta">${esc(item.accountName || '全局')} · <span class="wb-mono">${esc(item.time)}</span></div>
          </div>`).join('') : '<div class="wb-empty">当前筛选下暂无审批项</div>'}
        </div>

        <div class="wb-approval-detail wb-card">
          ${selected ? `
            <div class="wb-card-hdr">
              <div>
                <div class="wb-card-title">${esc(selected.title)}</div>
                <div class="wb-subtitle">关联节点：${esc(selected.accountName || '全局')} · ${esc(selected.time)}</div>
              </div>
              <span class="wb-badge ${selected.status === 'pending' ? 'warn' : 'ok'}">${statusLabel(selected.status)}</span>
            </div>
            <div class="wb-card-body">
              <div class="wb-risk-box">
                <strong>风险与执行上下文</strong>
                <p>${esc(selected.detail)}</p>
              </div>
              <textarea id="wbApComment" class="wb-textarea wb-comment-box" rows="3" placeholder="填写审批批注（可选）...">${esc(selected.comment || '')}</textarea>
              <div class="wb-approval-actions">
                ${selected.accountId ? `<button class="btn-ghost btn-xs" id="wbApJump">🪟 切到原生窗口</button>` : ''}
                <button class="btn-primary btn-xs" id="wbApApprove">✅ 通过</button>
                <button class="btn-danger btn-xs" id="wbApReject">❌ 拒绝</button>
                <button class="btn-ghost btn-xs" id="wbApIgnore">⏭️ 忽略</button>
                <button class="btn-danger btn-xs" id="wbApDelete">🗑️ 删除</button>
              </div>
            </div>
          ` : '<div class="wb-empty">选择左侧审批项查看详情与操作</div>'}
        </div>
      </div>

      <div class="wb-card">
        <div class="wb-card-hdr">
          <div class="wb-card-title">📜 审批操作日志 (${logs.length})</div>
          <div class="wb-toolbar">
            <button class="btn-ghost btn-xs" id="wbApLogExport">📋 导出日志 MD</button>
            <button class="btn-ghost btn-xs" id="wbApLogClear">🧹 清空日志</button>
          </div>
        </div>
        <div class="wb-ticker">
          ${logs.length ? logs.slice(0, 30).map((lg) => `<div class="wb-ticker-item">
            <span class="wb-badge ${lg.action === '通过' ? 'ok' : lg.action === '拒绝' || lg.action === '删除' ? 'danger' : 'info'}">${esc(lg.action)}</span>
            <span class="wb-mono">${esc(lg.date)} ${esc(lg.time)}</span>
            <strong>${esc(lg.title)}</strong>
            ${lg.comment ? `<span class="wb-subtitle">· 批注：${esc(lg.comment)}</span>` : ''}
          </div>`).join('') : '<div class="wb-empty">暂无审批操作日志</div>'}
        </div>
      </div>
    `;

    root.querySelectorAll('[data-ap-filter]').forEach((b) => b.addEventListener('click', () => { wb.approvalFilter = b.dataset.apFilter; renderApprovals(); }));
    root.querySelectorAll('[data-ap-id]').forEach((el) => el.addEventListener('click', () => { wb.selectedApprovalId = el.dataset.apId; renderApprovals(); }));
    $('wbApToggleCreate')?.addEventListener('click', () => { wb.showApprovalCreator = !wb.showApprovalCreator; renderApprovals(); });
    $('wbApClearHandled')?.addEventListener('click', () => {
      const manual = lsGet(KEYS.APPROVALS, []);
      const handled = manual.filter((m) => m.status !== 'pending');
      if (!handled.length) return toast('当前没有已处理的审批项');
      const del = lsGet(KEYS.APPROVAL_DELETED, []);
      handled.forEach((m) => { if (m.autoKey && !del.includes(m.autoKey)) del.push(m.autoKey); });
      lsSet(KEYS.APPROVAL_DELETED, del);
      lsSet(KEYS.APPROVALS, manual.filter((m) => m.status === 'pending'));
      appendApprovalLog(`批量清空已处理 (${handled.length} 项)`, '删除', '');
      wb.selectedApprovalId = null;
      updateApprovalBadge();
      toast(`🧹 已清空 ${handled.length} 条已处理审批`);
      renderApprovals();
    });
    $('wbApCreateBtn')?.addEventListener('click', () => {
      const title = ($('wbApNewTitle')?.value || '').trim();
      if (!title) return toast('请填写审批标题');
      const accId = $('wbApNewAcc')?.value || '';
      const acc = wb.accounts.find((a) => a.id === accId);
      const next = [{
        id: `ap_${Date.now()}`, typeLabel: '人工审批', severity: $('wbApNewSev')?.value || 'warn', status: 'pending',
        title, accountId: accId, accountName: acc?.name || '全局', time: fmtTime(),
        detail: ($('wbApNewDetail')?.value || '').trim() || '人工发起的审批确认单。', comment: '',
      }, ...lsGet(KEYS.APPROVALS, [])];
      lsSet(KEYS.APPROVALS, next);
      appendApprovalLog(title, '新建', '');
      wb.showApprovalCreator = false;
      wb.selectedApprovalId = next[0].id;
      updateApprovalBadge();
      toast('✅ 已创建审批单');
      renderApprovals();
    });
    $('wbApLogExport')?.addEventListener('click', async () => {
      const md = `# AIHUB 审批操作日志\n\n| 日期 | 时间 | 操作 | 事项 | 批注 |\n|---|---|---|---|---|\n` +
        logs.map((lg) => `| ${lg.date} | ${lg.time} | ${lg.action} | ${lg.title} | ${lg.comment || '-'} |`).join('\n');
      await window.musehub?.copyText?.(md);
      toast('✅ 已复制审批日志 Markdown');
    });
    $('wbApLogClear')?.addEventListener('click', () => {
      lsSet(KEYS.APPROVAL_LOGS, []);
      toast('🧹 已清空审批操作日志');
      renderApprovals();
    });
    if (selected) {
      $('wbApJump')?.addEventListener('click', () => switchToAccount(selected.accountId));
      $('wbApApprove')?.addEventListener('click', () => decideApproval(selected, 'approved', $('wbApComment')?.value));
      $('wbApReject')?.addEventListener('click', () => decideApproval(selected, 'rejected', $('wbApComment')?.value));
      $('wbApIgnore')?.addEventListener('click', () => decideApproval(selected, 'ignored', $('wbApComment')?.value));
      $('wbApDelete')?.addEventListener('click', () => deleteApproval(selected, $('wbApComment')?.value));
    }
  }

  // ===== VIEW 6: 设置 (Settings) =====
  function renderSettings() {
    const root = $('wbViewSettings');
    if (!root) return;
    const st = wb.state || {};
    const mcp = st.mcp || {};
    const sec = st.security || {};
    const customPlats = Array.isArray(st.customPlatforms) ? st.customPlatforms : [];
    const curSkin = document.documentElement.getAttribute('data-apple-skin') || 'dark';
    const curSplit = localStorage.getItem('aihub_dock_split_v1') || '1';
    const notifyCfg = lsGet('aihub_notify_cfg_v1', { enabled: true, intervalSec: 120, sound: true });
    wb.settingsTab = wb.settingsTab || 'general';

    const TABS = [
      { id: 'general', label: '常规' },
      { id: 'appearance', label: '外观' },
      { id: 'isolation', label: '指纹与隔离' },
      { id: 'notify', label: '消息提醒' },
      { id: 'mcp', label: 'MCP 与安全' },
      { id: 'backup', label: '备份与技能' },
    ];
    const activeTabObj = TABS.find((t) => t.id === wb.settingsTab) || TABS[0];

    const openProToolsTab = (tab) => {
      $('btnOpenProTools')?.click();
      setTimeout(() => document.querySelector(`#modalProTools .pt-tab-btn[data-pt-tab="${tab}"]`)?.click(), 30);
    };

    let paneHtml = '';
    if (wb.settingsTab === 'general') {
      paneHtml = `
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">默认分屏数量</div><div class="set-row-desc">从底部 Dock 打开应用时默认使用的分屏数（1~9 屏）</div></div>
          <select id="wbSetDefaultSplit" class="set-select">
            ${['1','2','3','4','6','8'].map((n) => `<option value="${n}" ${String(curSplit) === n ? 'selected' : ''}>${n === '1' ? '单屏（默认）' : `${n} 屏`}</option>`).join('')}
          </select>
        </div>
        <div class="set-group">
          <div class="set-group-hdr"><div class="set-row-title">数据存储目录（支持换盘）</div><div class="set-row-desc wb-mono" style="word-break:break-all;">${esc(st.userDataPath || '本地隔离目录')}</div></div>
          <div class="set-sub-row">
            <div class="set-row-title">迁移或切换数据目录到 D / E 盘</div>
            <button class="btn-primary btn-xs" id="wbSetChangeDataDir">💾 更改目录</button>
          </div>
          <div class="set-sub-row">
            <div class="set-row-title">在资源管理器中查看隔离分区与配置</div>
            <div style="display:flex;gap:6px;">
              <button class="btn-ghost btn-xs" id="wbSetOpenDataDir">📁 数据目录</button>
              <button class="btn-ghost btn-xs" id="wbSetOpenSkillsDir">📁 技能目录</button>
            </div>
          </div>
        </div>
        <div class="set-group">
          <div class="set-group-hdr" style="display:flex;justify-content:space-between;align-items:center;">
            <div><div class="set-row-title">左侧栏自定义网站</div><div class="set-row-desc">已添加到最左侧栏的自定义内置网页图标</div></div>
            <button class="btn-primary btn-xs" id="wbSetAddCustomPlat">+ 添加网站</button>
          </div>
          ${customPlats.length ? customPlats.map((p) => `<div class="set-sub-row">
            <div><div class="set-row-title">${esc(p.icon || '🌐')} ${esc(p.name || p.id)}</div><div class="set-row-desc wb-mono">${esc(p.defaultUrl || p.url || '')}</div></div>
            <button class="btn-danger btn-xs" data-del-cplat="${esc(p.id)}">删除</button>
          </div>`).join('') : '<div class="set-sub-row"><span class="set-row-desc">暂无自定义网站，点右上角「+ 添加网站」即可加入左侧栏</span></div>'}
        </div>`;
    } else if (wb.settingsTab === 'appearance') {
      paneHtml = `
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">Apple 风格皮肤</div><div class="set-row-desc">三套 macOS / visionOS 风格皮肤实时切换，即时生效</div></div>
          <div class="wb-seg">
            <button class="wb-seg-btn ${curSkin === 'dark' ? 'is-active' : ''}" id="wbSetThemeDark">macOS 钛金暗</button>
            <button class="wb-seg-btn ${curSkin === 'light' ? 'is-active' : ''}" id="wbSetThemeLight">macOS 液态玻璃</button>
            <button class="wb-seg-btn ${curSkin === 'spatial' ? 'is-active' : ''}" id="wbSetThemeSpatial">visionOS 空间岛</button>
            <button class="wb-seg-btn ${curSkin === 'warm' ? 'is-active' : ''}" id="wbSetThemeWarm">📜 暖米白护眼</button>
          </div>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">底部快捷应用 Dock</div><div class="set-row-desc">快速折叠或展开底部悬浮应用栏</div></div>
          <button class="btn-ghost btn-xs" id="wbSetToggleDock">▾ 展开 / 收起 Dock</button>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">面板宽度与分栏比例</div><div class="set-row-desc">恢复左侧账号栏与右侧监控墙的默认宽度</div></div>
          <button class="btn-ghost btn-xs" id="wbSetResetLayout">↺ 恢复默认宽度</button>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">左侧平台栏排序与隐藏</div><div class="set-row-desc">重置拖拽顺序，并恢复所有右键隐藏的内置软件图标</div></div>
          <button class="btn-ghost btn-xs" id="wbSetResetRail">↺ 重置排序并恢复图标</button>
        </div>`;
    } else if (wb.settingsTab === 'isolation') {
      paneHtml = `
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">同 IP 告警开关与阈值</div><div class="set-row-desc">超过设定数量才提示撞 IP（如设为 3 表示允许最多 3 个号共用 1 个 IP）</div></div>
          <div style="display:flex;align-items:center;gap:8px;">
            <input id="wbSetIpAlertMax" type="number" min="1" max="50" class="set-select" style="width:68px;text-align:center;" value="${(typeof window.AIHUBGetIpAlertRule === 'function' ? window.AIHUBGetIpAlertRule().maxPerIp : 3)}" />
            <input id="wbSetIpAlertEnabled" type="checkbox" class="set-chk" ${(typeof window.AIHUBGetIpAlertRule === 'function' ? window.AIHUBGetIpAlertRule().enabled : true) ? 'checked' : ''} />
          </div>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">一键指纹 & WebRTC 防泄漏体检</div><div class="set-row-desc">扫描全员 UA / Canvas 哈希 / WebGL / 时区并对比撞指纹与撞 IP</div></div>
          <button class="btn-primary btn-xs" id="wbSetGoAudit">🔍 打开体检</button>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">代理地区自动对齐时区与语言</div><div class="set-row-desc">按各号代理池真实出口 IP 归属地，一键同步浏览器时区和语言</div></div>
          <button class="btn-ghost btn-xs" id="wbSetGoLocale">🌍 一键对齐</button>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">一键分屏场景预设</div><div class="set-row-desc">管理「视频生产 / 全平台分发 / AI 对比」等 4 屏工作流预设</div></div>
          <button class="btn-ghost btn-xs" id="wbSetGoPresets">⚡ 管理预设</button>
        </div>`;
    } else if (wb.settingsTab === 'notify') {
      paneHtml = `
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">启用定时后台巡检提醒</div><div class="set-row-desc">检测到撞 IP、额度满或新审批待办时发送 Windows 系统通知</div></div>
          <input id="wbSetNotifyEnabled" type="checkbox" class="set-chk" ${notifyCfg.enabled !== false ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">巡检间隔</div><div class="set-row-desc">自动检查状态与待办的频率</div></div>
          <select id="wbSetNotifyInterval" class="set-select">
            <option value="60" ${Number(notifyCfg.intervalSec) === 60 ? 'selected' : ''}>每 60 秒</option>
            <option value="120" ${Number(notifyCfg.intervalSec) === 120 ? 'selected' : ''}>每 120 秒</option>
            <option value="300" ${Number(notifyCfg.intervalSec) === 300 ? 'selected' : ''}>每 5 分钟</option>
          </select>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">柔和声音提示</div><div class="set-row-desc">弹出桌面通知时伴随轻柔双音提示</div></div>
          <input id="wbSetNotifySound" type="checkbox" class="set-chk" ${notifyCfg.sound !== false ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">通知测试</div><div class="set-row-desc">立即发送一条测试桌面通知并播放提示音</div></div>
          <button class="btn-ghost btn-xs" id="wbSetGoNotify">🔔 打开提醒设置</button>
        </div>`;
    } else if (wb.settingsTab === 'mcp') {
      paneHtml = `
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">本地 MCP 服务状态</div><div class="set-row-desc">供外部 Agent / IDE 双向连接本工作台</div></div>
          <span class="wb-badge ${st.mcpRunning ? 'ok' : 'muted'}">${st.mcpRunning ? `运行中 :${esc(mcp.port || '')}` : '未运行'}</span>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">访问凭证（Token）</div><div class="set-row-desc wb-mono">${esc(mcp.token || '未生成')}</div></div>
          <div style="display:flex;gap:6px;">
            <button class="btn-ghost btn-xs" id="wbSetCopyToken">📋 复制</button>
            <button class="btn-ghost btn-xs" id="wbSetRotateToken">🔄 轮换</button>
          </div>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">MCP 桌面联动前要求人工确认</div><div class="set-row-desc">外部调用本地桌面 AI 窗口时弹出安全确认框</div></div>
          <input id="wbSetSecConfirm" type="checkbox" class="set-chk" ${sec.requireConfirmOnMcpDesktopHandoff !== false ? 'checked' : ''} />
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">允许 MCP 自动提交发送指令</div><div class="set-row-desc">关闭时仅填入输入框，由人工确认发送</div></div>
          <input id="wbSetSecAutoSubmit" type="checkbox" class="set-chk" ${sec.allowAutoSubmitFromMcp ? 'checked' : ''} />
        </div>`;
    } else {
      const appVer = st.appVersion || st.version || 'v2.x';
      paneHtml = `
        <div class="set-group">
          <div class="set-group-hdr">
            <div class="set-row-title">🗄️ 本地数据库与备份 (SQLite)</div>
            <div id="wbSetDbSummary" class="set-row-desc wb-mono">正在读取数据库状态...</div>
          </div>
          <div class="set-sub-row">
            <div id="wbSetDbCounts" class="set-row-desc">账号 / 代理 / 台账 / 笔记 / 聊天记录实时统计</div>
            <div style="display:flex;gap:6px;">
              <button class="btn-primary btn-xs" id="wbSetDbBackup">💾 一键备份数据库</button>
              <button class="btn-ghost btn-xs" id="wbSetDbRestore">♻️ 从备份恢复</button>
            </div>
          </div>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">📦 版本与更新</div><div id="wbSetUpdateDesc" class="set-row-desc">当前版本：${esc(appVer)} · 点击检查最新安装包更新</div></div>
          <button class="btn-ghost btn-xs" id="wbSetCheckUpdates">🔍 检查更新</button>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">全局加密备份 / 一键恢复</div><div class="set-row-desc">打包导出全部账号、指纹种子、模板、台账与协作频道（支持 AES-256 加密）</div></div>
          <button class="btn-primary btn-xs" id="wbSetGoBackup">☁️ 备份 / 恢复</button>
        </div>
        <div class="set-row">
          <div class="set-row-info"><div class="set-row-title">批量给 Muse 装技能</div><div class="set-row-desc">从本机 .gemini/config/skills 或 GitHub 链接批量下发技能到多个 Muse 号</div></div>
          <button class="btn-ghost btn-xs" id="wbSetGoSkills">🧩 装技能</button>
        </div>`;
    }

    root.innerHTML = `
      <div class="set-shell">
        <aside class="set-nav">
          <div class="set-nav-title">设置</div>
          <div class="set-nav-list">
            ${TABS.map((t) => `<button class="set-nav-item ${wb.settingsTab === t.id ? 'is-active' : ''}" data-set-tab="${t.id}">
              <span class="set-nav-dot"></span><span>${t.label}</span>
            </button>`).join('')}
          </div>
          <div class="set-nav-footer">
            <button class="set-nav-link" id="wbSetNavDataDir">📁 打开数据目录</button>
            <button class="set-nav-link" id="wbSetRefresh">↻ 刷新状态</button>
          </div>
        </aside>

        <section class="set-main">
          <div class="set-main-hdr">
            <h2>${esc(activeTabObj.label)}</h2>
            <button class="icon-btn" id="wbSetCloseX" title="关闭设置并返回工作台">✕</button>
          </div>
          <div class="set-main-body">${paneHtml}</div>
          <div class="set-main-ftr">
            <span class="set-ftr-hint">外观与主题即时生效；其余选项点「保存」应用</span>
            <div style="display:flex;gap:8px;">
              <button class="btn-ghost btn-sm" id="wbSetCloseBtn">关闭</button>
              <button class="btn-primary btn-sm" id="wbSetSaveBtn">保存</button>
            </div>
          </div>
        </section>
      </div>
    `;

    root.querySelectorAll('[data-set-tab]').forEach((b) => b.addEventListener('click', () => {
      wb.settingsTab = b.dataset.setTab;
      renderSettings();
    }));
    const closeSettings = () => setActiveView('workspace');
    $('wbSetCloseX')?.addEventListener('click', closeSettings);
    $('wbSetCloseBtn')?.addEventListener('click', closeSettings);
    $('wbSetNavDataDir')?.addEventListener('click', () => window.musehub?.openDataDir?.());
    $('wbSetRefresh')?.addEventListener('click', async () => { await refreshData(); renderSettings(); toast('已刷新设置状态'); });

    $('wbSetThemeDark')?.addEventListener('click', () => { window.AIHUBApplyTheme?.('dark'); renderSettings(); });
    $('wbSetThemeLight')?.addEventListener('click', () => { window.AIHUBApplyTheme?.('light'); renderSettings(); });
    $('wbSetThemeSpatial')?.addEventListener('click', () => { window.AIHUBApplyTheme?.('spatial'); renderSettings(); });
    $('wbSetThemeWarm')?.addEventListener('click', () => { window.AIHUBApplyTheme?.('warm'); renderSettings(); });
    $('wbSetToggleDock')?.addEventListener('click', () => $('btnDockCollapse')?.click());
    $('wbSetResetLayout')?.addEventListener('click', () => {
      ['aihub_sidebar_w', 'aihub_monitor_w', 'aihub_split_ratio', 'musehub_sidebar_w', 'musehub_monitor_w'].forEach((k) => localStorage.removeItem(k));
      document.documentElement.style.removeProperty('--sidebar-w');
      document.documentElement.style.removeProperty('--monitor-w');
      toast('↺ 已重置侧栏与监控墙宽度');
    });
    $('wbSetResetRail')?.addEventListener('click', () => {
      localStorage.removeItem('aihub_rail_order_v1');
      localStorage.removeItem('aihub_hidden_plats_v1');
      if (typeof window.renderRail === 'function') window.renderRail();
      else if (typeof window.refreshState === 'function') window.refreshState();
      toast('↺ 已重置左侧平台排序并恢复全部隐藏图标');
    });
    $('wbSetCopyToken')?.addEventListener('click', async () => {
      if (!mcp.token) return toast('当前无 MCP Token');
      await window.musehub?.copyText?.(mcp.token);
      toast('✅ 已复制 MCP Token');
    });
    $('wbSetRotateToken')?.addEventListener('click', async () => {
      await window.musehub?.rotateMcpToken?.();
      await refreshData();
      renderSettings();
      toast('🔄 已轮换 MCP Token');
    });
    $('wbSetSaveBtn')?.addEventListener('click', async () => {
      if ($('wbSetDefaultSplit')) {
        const val = $('wbSetDefaultSplit').value;
        localStorage.setItem('aihub_dock_split_v1', val);
        const dockSel = $('dockSplitCount');
        if (dockSel) { dockSel.value = val; dockSel.dispatchEvent(new Event('change')); }
      }
      if ($('wbSetSecConfirm') || $('wbSetSecAutoSubmit')) {
        await window.musehub?.updateSecurity?.({
          requireConfirmOnMcpDesktopHandoff: Boolean($('wbSetSecConfirm')?.checked),
          allowAutoSubmitFromMcp: Boolean($('wbSetSecAutoSubmit')?.checked),
        });
      }
      if ($('wbSetNotifyEnabled') || $('wbSetNotifyInterval') || $('wbSetNotifySound')) {
        lsSet('aihub_notify_cfg_v1', {
          enabled: Boolean($('wbSetNotifyEnabled')?.checked),
          intervalSec: Number($('wbSetNotifyInterval')?.value || 120),
          sound: Boolean($('wbSetNotifySound')?.checked),
        });
      }
      await refreshData();
      toast('✅ 设置已保存');
    });
    $('wbSetChangeDataDir')?.addEventListener('click', async () => {
      const res = await window.musehub?.changeDataDir?.();
      if (res?.ok) toast(`✅ 数据目录已切换至 ${res.newDir}，正在自动重启...`);
      else if (res && !res.canceled) toast(`切换失败: ${res.error || '未知错误'}`);
    });
    $('wbSetOpenDataDir')?.addEventListener('click', () => window.musehub?.openDataDir?.());
    $('wbSetOpenSkillsDir')?.addEventListener('click', () => window.musehub?.openLocalSkillsDir?.());
    $('wbSetAddCustomPlat')?.addEventListener('click', () => $('btnAddCustomPlatform')?.click());
    root.querySelectorAll('[data-del-cplat]').forEach((b) => b.addEventListener('click', async () => {
      await window.musehub?.deleteCustomPlatform?.(b.dataset.delCplat);
      await window.refreshState?.();
      await refreshData();
      renderSettings();
      toast('已删除自定义网站');
    }));
    $('wbSetGoAudit')?.addEventListener('click', () => openProToolsTab('audit'));
    const saveIpAlertRule = () => {
      const enabled = Boolean($('wbSetIpAlertEnabled')?.checked);
      const maxPerIp = Math.max(1, Math.min(50, Number($('wbSetIpAlertMax')?.value) || 3));
      try { localStorage.setItem('aihub_ip_alert_cfg', JSON.stringify({ enabled, maxPerIp })); } catch {}
      window.refreshState?.();
      toast(enabled ? `✅ 同 IP 告警已更新：超过 ${maxPerIp} 个号才提示撞 IP` : '已关闭同 IP 撞车告警');
    };
    $('wbSetIpAlertEnabled')?.addEventListener('change', saveIpAlertRule);
    $('wbSetIpAlertMax')?.addEventListener('change', saveIpAlertRule);
    $('wbSetGoLocale')?.addEventListener('click', () => openProToolsTab('locale'));
    $('wbSetGoPresets')?.addEventListener('click', () => openProToolsTab('presets'));
    $('wbSetGoBackup')?.addEventListener('click', () => openProToolsTab('backup'));
    $('wbSetGoNotify')?.addEventListener('click', () => openProToolsTab('notify'));
    $('wbSetGoSkills')?.addEventListener('click', () => $('btnOpenBatchSkills')?.click());

    if (wb.settingsTab === 'backup') {
      const loadDbStats = async () => {
        const sumEl = $('wbSetDbSummary');
        const cntEl = $('wbSetDbCounts');
        if (!sumEl) return;
        if (typeof window.musehub?.dbStats !== 'function') {
          sumEl.textContent = 'SQLite 接口将在重启应用后生效（当前使用 JSON 兼容存储）';
          return;
        }
        try {
          const res = await window.musehub.dbStats();
          if (res?.ok) {
            const fmtB = window.AIHUBUtils?.formatBytes || ((b) => `${Math.round((b || 0) / 1024)} KB`);
            const c = res.counts || {};
            sumEl.textContent = `引擎：${res.engine || 'SQLite'} · 体积：${fmtB(res.sizeBytes)} · 路径：${res.dbPath || ''}`;
            if (cntEl) {
              cntEl.textContent = `账号 ${c.accounts ?? 0} · 代理 ${c.proxies ?? 0} · 台账 ${c.ledger ?? 0} · 笔记 ${c.notebooks ?? 0} · 对话 ${c.chatMessages ?? 0}${res.lastBackupAt ? ` · 上次备份 ${res.lastBackupAt}` : ''}`;
            }
          } else {
            sumEl.textContent = `读取状态失败：${res?.error || '未知错误'}`;
          }
        } catch (e) {
          sumEl.textContent = `读取状态失败：${e.message || e}`;
        }
      };
      loadDbStats();

      $('wbSetDbBackup')?.addEventListener('click', async () => {
        if (typeof window.musehub?.dbBackup !== 'function') return toast('请重启应用以启用 SQLite 一键备份');
        const res = await window.musehub.dbBackup();
        if (res?.ok) {
          toast(`✅ 数据库已备份：${res.backupPath || res.filePath || '已保存到 backups 目录'}`);
          loadDbStats();
        } else if (!res?.canceled) {
          toast(`⚠️ 备份失败：${res?.error || res?.message || '未知错误'}`);
        }
      });

      $('wbSetDbRestore')?.addEventListener('click', async () => {
        if (typeof window.musehub?.dbRestore !== 'function') return toast('请重启应用以启用 SQLite 备份恢复');
        const res = await window.musehub.dbRestore();
        if (res?.ok) {
          toast(`✅ ${res.message || '数据库恢复成功，正在重载...'}`);
          setTimeout(() => location.reload(), 600);
        } else if (!res?.canceled) {
          toast(`⚠️ 恢复失败：${res?.error || res?.message || '未知错误'}`);
        }
      });

      $('wbSetCheckUpdates')?.addEventListener('click', async () => {
        if (typeof window.musehub?.checkUpdates !== 'function') return toast('更新模块将在重启应用后生效');
        const desc = $('wbSetUpdateDesc');
        if (desc) desc.textContent = '正在检查更新...';
        try {
          const res = await window.musehub.checkUpdates();
          const msg = res?.message || (res?.updateAvailable ? `发现新版本 ${res.version || ''}` : '当前已是最新版本');
          if (desc) desc.textContent = msg;
          toast(msg);
        } catch (e) {
          const msg = `检查更新失败：${e.message || e}`;
          if (desc) desc.textContent = msg;
          toast(msg);
        }
      });
    }
  }

  // ===== Init & Event Wiring =====
  function init() {
    document.querySelectorAll('.studio-nav-btn[data-wb-view], #btnRailSettings[data-wb-view]').forEach((btn) => {
      btn.addEventListener('click', () => setActiveView(btn.dataset.wbView));
    });
    document.addEventListener('keydown', (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const map = { '1': 'workspace', '2': 'overview', '3': 'collab', '4': 'batches', '5': 'review', '6': 'approvals', '7': 'proxypool', '8': 'settings' };
      if (map[e.key]) { e.preventDefault(); setActiveView(map[e.key]); }
    });
    const restartCanvasIfOverview = () => {
      if (wb.activeView === 'overview' && wb.overviewMode === 'canvas') {
        setTimeout(() => {
          if (wb.activeView === 'overview' && wb.overviewMode === 'canvas') renderOverview();
        }, 60);
      }
    };
    $('btnOpenFleetBoard')?.addEventListener('click', () => window.AIHUBOfficeCanvas?.stop?.());
    const fleetModal = $('modalFleetBoard');
    if (fleetModal) {
      fleetModal.querySelectorAll('.close-modal').forEach((btn) => btn.addEventListener('click', restartCanvasIfOverview));
      let wasOpen = !fleetModal.classList.contains('hidden');
      const obs = new MutationObserver(() => {
        const isOpen = !fleetModal.classList.contains('hidden');
        if (wasOpen && !isOpen) restartCanvasIfOverview();
        wasOpen = isOpen;
      });
      obs.observe(fleetModal, { attributes: true, attributeFilter: ['class'] });
    }
    window.AIHUBWorkbench = { setView: setActiveView, refresh: refreshData, restartCanvasIfOverview };
    const popView = new URLSearchParams(location.search).get('popout');
    if (popView) {
      const titles = { overview: '运行总览', collab: '协作', batches: '批次任务', review: '复盘', approvals: '审批', proxypool: '代理池', notebook: '笔记本', creative: '创作工作台', settings: '设置', contacts: '通讯录群聊' };
      document.body.classList.add('is-popout-win');
      document.body.setAttribute('data-popout-title', `AIHUB · ${titles[popView] || popView}`);
      document.title = `AIHUB · ${titles[popView] || popView}`;
      if (popView === 'contacts') {
        refreshData().then(() => window.AIHUBOpenContactsChat?.({ fullscreenPopout: true }));
        return;
      }
      setActiveView(popView);
      refreshData().then(() => setActiveView(popView));
      return;
    }
    refreshData();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
