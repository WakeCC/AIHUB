(function initSlimWorkspace() {
  const AGENTS_KEY = 'aihub_custom_agents_v1';
  const BRAIN_KEY = 'aihub_active_brain_v1';
  const SLIM_PREF_KEY = 'aihub_slim_prefs_v1';
  const DUP_DESK_IDS = new Set(['deepseek_harness', 'chatgpt_app', 'claude_app']);

  const esc = (s) => String(s || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const toast = (m) => (typeof window.showToast === 'function' ? window.showToast(m) : null);

  let appState = { accounts: [], platforms: [], desktopTargets: [] };
  let customAgents = [];
  let prefs = { enabled: true, light: false, layout: 'dual', leftPct: 52, sideFilter: 'all', openGroups: { running: true, muse: true, other: false, agent: true } };
  let activeBrainId = 'desk:antigravity';

  // Tabbed slots: tab = { id, kind: 'desktop'|'account'|'groupchat'|'api-agent'|'web-agent', title, refId, data }
  let pane1Tabs = [];
  let pane2Tabs = [{ id: 'tab_groupchat', kind: 'groupchat', title: '💬 AI 协作群聊' }];
  let activePane1 = '';
  let activePane2 = 'tab_groupchat';
  let focusedPane = 1;
  const webviewPool = new Map(); // tabId -> <webview>

  function loadLocal() {
    try {
      const a = JSON.parse(localStorage.getItem(AGENTS_KEY) || 'null');
      if (Array.isArray(a)) customAgents = a;
    } catch {}
    try {
      const p = JSON.parse(localStorage.getItem(SLIM_PREF_KEY) || 'null');
      if (p && typeof p === 'object') prefs = Object.assign(prefs, p);
    } catch {}
    activeBrainId = localStorage.getItem(BRAIN_KEY) || 'desk:antigravity';
  }

  function saveLocal() {
    try {
      localStorage.setItem(AGENTS_KEY, JSON.stringify(customAgents));
      localStorage.setItem(SLIM_PREF_KEY, JSON.stringify(prefs));
      localStorage.setItem(BRAIN_KEY, activeBrainId);
    } catch {}
  }

  function sortMuse(list) {
    return (list || []).slice().sort((a, b) => {
      if (Boolean(a.isMaster) !== Boolean(b.isMaster)) return a.isMaster ? -1 : 1;
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true, sensitivity: 'base' });
    });
  }

  function getCleanDesktopAgents() {
    const desks = (appState.desktopTargets || []).filter((d) => d && !DUP_DESK_IDS.has(d.id));
    if (!desks.some((d) => d.id === 'antigravity')) {
      desks.unshift({ id: 'antigravity', name: 'Antigravity', keyword: 'Antigravity', exePath: '', note: '主控桌面智能体' });
    }
    return [
      ...desks.map((d) => ({ uid: `desk:${d.id}`, kind: 'desktop', id: d.id, name: d.name.replace(/\s*\(反重力\)/, ''), keyword: d.keyword || d.name, exePath: d.exePath || '' })),
      ...customAgents.map((c) => ({ uid: `cust:${c.id}`, ...c })),
    ];
  }

  function getActiveBrain() {
    const all = getCleanDesktopAgents();
    return all.find((x) => x.uid === activeBrainId) || all[0] || { uid: 'desk:antigravity', name: 'Antigravity', kind: 'desktop', keyword: 'Antigravity' };
  }

  function syncDockedWindows(focusNow = false) {
    if (!document.body.classList.contains('slim-mode')) {
      window.musehub?.hideAllWindowSlots?.();
      return;
    }
    const checkPane = (paneNum, tabs, activeId, vpId) => {
      const vp = document.getElementById(vpId);
      const activeTab = tabs.find((t) => t.id === activeId);
      const isPaneShown = paneNum === 1 || prefs.layout === 'dual';
      for (const t of tabs) {
        if (t.kind !== 'desktop') continue;
        const shouldShow = isPaneShown && activeTab?.id === t.id && vp && vp.offsetParent !== null;
        if (shouldShow) {
          const r = vp.getBoundingClientRect();
          window.musehub?.dockWindowSlot?.({
            key: t.id,
            keyword: t.data?.keyword || t.title,
            exePath: t.data?.exePath || '',
            relX: r.left,
            relY: r.top,
            w: r.width,
            h: r.height,
            visible: true,
            focus: focusNow,
          });
        } else {
          window.musehub?.dockWindowSlot?.({ key: t.id, keyword: t.data?.keyword || t.title, relX: 0, relY: 0, w: 400, h: 300, visible: false });
        }
      }
    };
    checkPane(1, pane1Tabs, activePane1, 'slViewport1');
    checkPane(2, pane2Tabs, activePane2, 'slViewport2');

    // Mute any hidden webviews so background tabs NEVER leak ghost audio!
    for (const [tid, wv] of webviewPool.entries()) {
      const visibleInP1 = activePane1 === tid;
      const visibleInP2 = prefs.layout === 'dual' && activePane2 === tid;
      const shown = visibleInP1 || visibleInP2;
      wv.style.display = shown ? 'flex' : 'none';
      try { wv.setAudioMuted(!shown); } catch {}
    }
  }

  function openTab(tabSpec, targetPane = focusedPane) {
    const paneTabs = targetPane === 2 && prefs.layout === 'dual' ? pane2Tabs : pane1Tabs;
    const otherTabs = paneTabs === pane1Tabs ? pane2Tabs : pane1Tabs;
    const inOther = otherTabs.find((t) => t.id === tabSpec.id);
    if (inOther) {
      if (otherTabs === pane1Tabs) activePane1 = inOther.id;
      else activePane2 = inOther.id;
      renderWorkspace();
      return;
    }
    if (!paneTabs.some((t) => t.id === tabSpec.id)) paneTabs.push(tabSpec);
    if (paneTabs === pane1Tabs) activePane1 = tabSpec.id;
    else activePane2 = tabSpec.id;
    renderWorkspace();
  }

  function closeTab(tabId) {
    const wv = webviewPool.get(tabId);
    if (wv) {
      try { wv.setAudioMuted(true); wv.stop(); wv.remove(); } catch {}
      webviewPool.delete(tabId);
    }
    const t1 = pane1Tabs.find((t) => t.id === tabId);
    const t2 = pane2Tabs.find((t) => t.id === tabId);
    if ((t1 || t2)?.kind === 'desktop') window.musehub?.undockWindowSlot?.(tabId);
    pane1Tabs = pane1Tabs.filter((t) => t.id !== tabId);
    pane2Tabs = pane2Tabs.filter((t) => t.id !== tabId);
    if (activePane1 === tabId) activePane1 = pane1Tabs[pane1Tabs.length - 1]?.id || '';
    if (activePane2 === tabId) activePane2 = pane2Tabs[pane2Tabs.length - 1]?.id || '';
    renderWorkspace();
  }

  function openAddAgentModal() {
    window.musehub?.hideAllWindowSlots?.();
    const m = document.createElement('div');
    m.style.cssText = 'position:fixed;inset:0;z-index:9950;background:rgba(0,0,0,0.65);display:flex;align-items:center;justify-content:center;padding:20px;';
    m.innerHTML = `
      <div style="width:460px;max-width:94vw;background:var(--sl-panel,#131824);color:var(--sl-text,#fff);border:1px solid var(--sl-border);border-radius:15px;padding:18px;display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>➕ 添加自定义 AI Agent（可作为主控大脑）</strong>
          <button type="button" class="sl-pill-btn" data-ag-close>✕</button>
        </div>
        <div class="sl-seg" id="agTypeSeg" style="grid-template-columns:repeat(3,1fr);">
          <button type="button" class="is-active" data-t="desktop">🖥️ 本地软件嵌入</button>
          <button type="button" data-t="api">🧠 API 大脑直连</button>
          <button type="button" data-t="web">🌐 网页 Agent</button>
        </div>
        <input id="agName" class="sl-search" style="height:34px;" placeholder="Agent 名称（如：Claude Code / WorkBuddy / DeepSeek大脑）" />
        <div id="agFields" style="display:flex;flex-direction:column;gap:8px;"></div>
        <label style="display:flex;align-items:center;gap:7px;font-size:12px;cursor:pointer;">
          <input type="checkbox" id="agSetBrain" checked /> 设为整个软件的「全局主控指挥官大脑」
        </label>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
          <button type="button" class="sl-pill-btn" data-ag-close>取消</button>
          <button type="button" class="sl-send-btn" id="agSaveBtn" style="height:34px;">➕ 添加并打开</button>
        </div>
      </div>
    `;
    document.body.appendChild(m);
    let curType = 'desktop';
    const close = () => { m.remove(); syncDockedWindows(); };
    const drawFields = () => {
      const box = m.querySelector('#agFields');
      if (curType === 'desktop') {
        box.innerHTML = `
          <input id="agKeyword" class="sl-search" style="height:34px;" placeholder="窗口标题匹配关键字（如：Antigravity / Cursor / 微信）" />
          <div style="display:flex;gap:6px;">
            <input id="agExe" class="sl-search" style="height:34px;flex:1;" placeholder="可选：本地程序 .exe 路径（未启动时自动拉起）" />
            <button type="button" class="sl-pill-btn" id="agPickExe" style="height:34px;">选择.exe</button>
          </div>
        `;
        box.querySelector('#agPickExe')?.addEventListener('click', async () => {
          const p = await window.musehub?.pickExeFile?.();
          if (p) box.querySelector('#agExe').value = p;
        });
      } else if (curType === 'api') {
        box.innerHTML = `
          <input id="agApiBase" class="sl-search" style="height:34px;" value="https://api.deepseek.com/v1" placeholder="OpenAI 兼容 Base URL（如 https://api.openai.com/v1）" />
          <input id="agApiKey" type="password" class="sl-search" style="height:34px;" placeholder="API Key (sk-...)" />
          <input id="agApiModel" class="sl-search" style="height:34px;" value="deepseek-chat" placeholder="模型名称（如 deepseek-chat / gpt-4o / claude-3-7-sonnet）" />
        `;
      } else {
        box.innerHTML = `<input id="agWebUrl" class="sl-search" style="height:34px;" placeholder="Agent 网页或本地端口地址（如 http://127.0.0.1:3000 或 https://...）" />`;
      }
    };
    drawFields();
    m.querySelectorAll('#agTypeSeg button').forEach((b) => b.addEventListener('click', () => {
      curType = b.dataset.t;
      m.querySelectorAll('#agTypeSeg button').forEach((x) => x.classList.toggle('is-active', x === b));
      drawFields();
    }));
    m.querySelectorAll('[data-ag-close]').forEach((b) => b.addEventListener('click', close));
    m.querySelector('#agSaveBtn')?.addEventListener('click', () => {
      const name = m.querySelector('#agName').value.trim();
      if (!name) return toast('请填写 Agent 名称');
      const item = { id: 'ag_' + Date.now(), kind: curType, name };
      if (curType === 'desktop') {
        item.keyword = m.querySelector('#agKeyword').value.trim() || name;
        item.exePath = m.querySelector('#agExe').value.trim();
      } else if (curType === 'api') {
        item.apiBase = m.querySelector('#agApiBase').value.trim();
        item.apiKey = m.querySelector('#agApiKey').value.trim();
        item.apiModel = m.querySelector('#agApiModel').value.trim();
      } else {
        item.url = m.querySelector('#agWebUrl').value.trim();
        if (!item.url) return toast('请填写 Agent 网址');
      }
      customAgents.push(item);
      if (m.querySelector('#agSetBrain').checked) activeBrainId = `cust:${item.id}`;
      saveLocal();
      close();
      openAgentInSlot({ uid: `cust:${item.id}`, ...item }, 1);
      toast(`✅ 已添加「${name}」`);
    });
  }

  function openAgentInSlot(ag, pane = 1) {
    if (ag.kind === 'web' || ag.url) {
      openTab({ id: `tab_${ag.uid}`, kind: 'web-agent', title: `🌐 ${ag.name}`, data: ag }, pane);
    } else if (ag.kind === 'api') {
      activeBrainId = ag.uid;
      saveLocal();
      openTab({ id: `tab_${ag.uid}`, kind: 'api-agent', title: `🧠 ${ag.name}`, data: ag }, pane);
    } else {
      openTab({ id: `tab_${ag.uid}`, kind: 'desktop', title: `⚡ ${ag.name}`, data: ag }, pane);
    }
  }

  function ensureTabViewportContent(vpEl, activeTab) {
    Array.from(vpEl.querySelectorAll('.sl-dynamic-panel')).forEach((el) => el.remove());
    if (!activeTab) {
      const empty = document.createElement('div');
      empty.className = 'sl-dock-host sl-dynamic-panel';
      empty.innerHTML = `<div style="color:var(--sl-muted);font-size:13px;">从左侧点击任意 <strong>桌面 Agent（如 Antigravity）</strong> 或 <strong>Muse / AI 账号</strong> 即可在此屏打开</div>`;
      vpEl.appendChild(empty);
      return;
    }
    if (activeTab.kind === 'groupchat') {
      let chatHost = vpEl.querySelector('.sl-groupchat-mount');
      if (!chatHost) {
        chatHost = document.createElement('div');
        chatHost.className = 'sl-groupchat-mount';
        chatHost.style.cssText = 'position:absolute;inset:0;';
        vpEl.appendChild(chatHost);
        window.AIHUBSlimChat?.mount(chatHost);
      } else {
        chatHost.style.display = 'block';
      }
      return;
    }
    const existingChat = vpEl.querySelector('.sl-groupchat-mount');
    if (existingChat) existingChat.style.display = 'none';

    if (activeTab.kind === 'desktop') {
      const host = document.createElement('div');
      host.className = 'sl-dock-host sl-dynamic-panel';
      const isBrain = activeBrainId === activeTab.data?.uid;
      host.innerHTML = `
        <div style="font-size:28px;">⚡</div>
        <div style="font-size:15px;font-weight:800;">已将本地「${esc(activeTab.data?.name || activeTab.title)}」嵌入当前屏幕槽位</div>
        <div style="font-size:12px;color:var(--sl-muted);max-width:420px;line-height:1.7;">若本机已打开 ${esc(activeTab.data?.name)}，其原生窗口已自动贴合到此区域；如尚未启动或被最小化，点击下方按钮立即唤醒并对齐。</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
          <button type="button" class="sl-send-btn" id="slReDockBtn" style="height:34px;">🧲 立即唤醒并贴合槽位</button>
          <button type="button" class="sl-pill-btn ${isBrain ? 'is-on' : ''}" id="slSetBrainBtn" style="height:34px;">${isBrain ? '★ 当前全局主控大脑' : '🧠 设为全局主控大脑'}</button>
          <button type="button" class="sl-pill-btn" id="slCopyMcpBtn" style="height:34px;">🔌 复制 MCP 总线配置</button>
        </div>
      `;
      vpEl.appendChild(host);
      host.querySelector('#slReDockBtn')?.addEventListener('click', () => syncDockedWindows(true));
      host.querySelector('#slSetBrainBtn')?.addEventListener('click', () => {
        activeBrainId = activeTab.data?.uid || 'desk:antigravity';
        saveLocal(); renderWorkspace(); window.AIHUBSlimChat?.refresh();
        toast(`🧠 已将「${activeTab.data?.name}」设为整个软件的主控指挥官`);
      });
      host.querySelector('#slCopyMcpBtn')?.addEventListener('click', () => document.getElementById('btnOpenMcp')?.click());
      return;
    }

    if (activeTab.kind === 'api-agent') {
      const host = document.createElement('div');
      host.className = 'sl-dock-host sl-dynamic-panel';
      host.innerHTML = `
        <div style="font-size:28px;">🧠</div>
        <div style="font-size:15px;font-weight:800;">API 主控大脑：${esc(activeTab.data?.name)} (${esc(activeTab.data?.apiModel)})</div>
        <div style="font-size:12.5px;color:var(--sl-muted);max-width:420px;">已设为全局指挥官大脑！直接在右侧「AI 协作群聊」以【指挥官拆单】模式发总需求，它将自动拆解任务并并发派给 Muse 号池。</div>
      `;
      vpEl.appendChild(host);
      return;
    }

    // Account or web-agent -> persistent <webview>
    let wv = webviewPool.get(activeTab.id);
    if (!wv) {
      wv = document.createElement('webview');
      const part = activeTab.kind === 'account' ? `persist:${activeTab.data.id}` : `persist:${activeTab.data.id || 'agent'}`;
      wv.setAttribute('partition', part);
      wv.setAttribute('allowpopups', '');
      wv.setAttribute('webpreferences', 'contextIsolation=no');
      if (appState.fpPreloadUrl) wv.setAttribute('preload', appState.fpPreloadUrl);
      wv.src = activeTab.data?.url || 'https://muse.ai';
      const isOAuthUrl = (u) => /accounts\.google\.com|\/gsi\/|appleid\.apple\.com|api\.twitter\.com\/oauth|api\.x\.com\/oauth|twitter\.com\/i\/oauth|x\.com\/i\/(?:oauth|flow)|facebook\.com\/.*oauth|login\.microsoftonline\.com|login\.live\.com|github\.com\/login\/oauth|discord\.com\/(?:api\/)?oauth2|auth0\.com|clerk\.|open\.weixin\.qq\.com|oauth2|\/oauth\/|\/sso\/|\/authorize\b|\/auth\/(?:google|apple|github|login|callback)/i.test(String(u || ''));
      wv.addEventListener('new-window', (ev) => {
        if (ev.url && /^https?:\/\//i.test(ev.url) && !isOAuthUrl(ev.url)) {
          try { wv.loadURL(ev.url); } catch {}
        }
      });
      vpEl.appendChild(wv);
      webviewPool.set(activeTab.id, wv);
    } else if (wv.parentElement !== vpEl) {
      vpEl.appendChild(wv);
    }
  }

  function renderWorkspace() {
    let root = document.getElementById('slimRoot');
    if (!root) {
      root = document.createElement('div');
      root.id = 'slimRoot';
      root.innerHTML = `
        <header class="sl-topbar">
          <div class="sl-brand">
            <button type="button" class="sl-pill-btn" id="slToggleSide" style="padding:0 7px;">☰</button>
            <span class="sl-logo">A</span>
            <span>AIHUB 工作台</span>
            <span class="sl-engine-tag">AI 协同引擎</span>
          </div>
          <div class="sl-status-pill">
            <span><i class="sl-dot-green"></i> 多智能体协同中</span>
            <span style="opacity:0.35;">|</span>
            <span id="slBrainBadge">⚡ 指挥官在线</span>
          </div>
          <div class="sl-top-right">
            <button type="button" class="sl-pill-btn" id="slBtnAi" title="内置 AI 管家：调用本地工具直接控号">🤖 AI 管家</button>
            <button type="button" class="sl-pill-btn" id="slBtnLayout">◫ 双屏</button>
            <button type="button" class="sl-pill-btn" id="slBtnProxy">🌐 代理池</button>
            <button type="button" class="sl-pill-btn" id="slBtnTheme">🎨 主题</button>
            <button type="button" class="sl-pill-btn is-on" id="slBtnRunCnt">🟢 运行 0</button>
            <button type="button" class="sl-pill-btn" id="slBtnClassic" title="切换回传统多栏视图">经典版</button>
          </div>
        </header>
        <div class="sl-body">
          <aside class="sl-sidebar" id="slSidebar">
            <div class="sl-side-top">
              <div class="sl-seg" id="slSideSeg">
                <button type="button" class="is-active" data-f="all" id="slSegAll">账号列表</button>
                <button type="button" data-f="muse" id="slSegMuse">Muse 号池</button>
              </div>
              <input class="sl-search" id="slSideSearch" placeholder="🔍 搜索账号或 Agent..." />
            </div>
            <div class="sl-tree" id="slTree"></div>
            <div class="sl-side-chat-card" id="slOpenGroupCard">
              <div>
                <div style="font-size:12.5px;font-weight:800;">💬 AI 协作群聊</div>
                <div style="font-size:10.5px;color:var(--sl-text-2);">多智能体协同 · 指挥官拆单</div>
              </div>
              <span class="sl-slot-tag p2">屏2</span>
            </div>
          </aside>
          <div class="sl-stage" id="slStage">
            <section class="sl-pane" id="slPane1" style="flex:0 0 52%;">
              <div class="sl-tabbar" id="slTabs1"></div>
              <div class="sl-viewport" id="slViewport1"></div>
            </section>
            <div class="sl-splitter" id="slSplitter"></div>
            <section class="sl-pane" id="slPane2" style="flex:1;">
              <div class="sl-tabbar" id="slTabs2"></div>
              <div class="sl-viewport" id="slViewport2"></div>
            </section>
          </div>
        </div>
      `;
      document.body.appendChild(root);

      root.querySelector('#slToggleSide')?.addEventListener('click', () => {
        root.querySelector('#slSidebar')?.classList.toggle('is-collapsed');
        setTimeout(() => syncDockedWindows(), 30);
      });
      root.querySelector('#slBtnAi')?.addEventListener('click', () => {
        if (window.AIHUBAgentPanel?.toggle) window.AIHUBAgentPanel.toggle('slim');
      });
      root.querySelector('#slBtnLayout')?.addEventListener('click', () => {
        prefs.layout = prefs.layout === 'dual' ? 'single' : 'dual';
        saveLocal(); renderWorkspace();
      });
      root.querySelector('#slBtnProxy')?.addEventListener('click', () => {
        window.musehub?.hideAllWindowSlots?.();
        window.musehub?.popoutModule?.({ view: 'proxypool', title: 'AIHUB · 全局代理池', width: 1120, height: 760 });
      });
      root.querySelector('#slBtnTheme')?.addEventListener('click', () => {
        prefs.light = !prefs.light;
        saveLocal(); renderWorkspace();
      });
      root.querySelector('#slBtnClassic')?.addEventListener('click', () => {
        prefs.enabled = false; saveLocal();
        document.body.classList.remove('slim-mode');
        window.musehub?.hideAllWindowSlots?.();
      });
      root.querySelector('#slSideSearch')?.addEventListener('input', () => renderTree());
      root.querySelectorAll('#slSideSeg button').forEach((b) => b.addEventListener('click', () => {
        prefs.sideFilter = b.dataset.f;
        root.querySelectorAll('#slSideSeg button').forEach((x) => x.classList.toggle('is-active', x === b));
        renderTree();
      }));
      root.querySelector('#slOpenGroupCard')?.addEventListener('click', () => {
        prefs.layout = 'dual';
        openTab({ id: 'tab_groupchat', kind: 'groupchat', title: '💬 AI 协作群聊' }, 2);
      });
      root.querySelector('#slPane1')?.addEventListener('mousedown', () => { focusedPane = 1; });
      root.querySelector('#slPane2')?.addEventListener('mousedown', () => { focusedPane = 2; });

      // Drag splitter between Pane 1 & Pane 2
      const sp = root.querySelector('#slSplitter');
      sp?.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        window.musehub?.hideAllWindowSlots?.();
        const stg = root.querySelector('#slStage');
        const onMove = (e) => {
          const r = stg.getBoundingClientRect();
          prefs.leftPct = Math.max(25, Math.min(75, Math.round(((e.clientX - r.left) / r.width) * 100)));
          root.querySelector('#slPane1').style.flex = `0 0 ${prefs.leftPct}%`;
        };
        const onUp = () => {
          saveLocal();
          window.removeEventListener('mousemove', onMove);
          window.removeEventListener('mouseup', onUp);
          syncDockedWindows();
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
      });
    }

    document.body.classList.toggle('slim-mode', Boolean(prefs.enabled));
    if (prefs.light) document.body.setAttribute('data-slim-light', '1');
    else document.body.removeAttribute('data-slim-light');

    const brain = getActiveBrain();
    root.querySelector('#slBrainBadge').textContent = `⚡ ${brain.name} 指挥官在线`;
    root.querySelector('#slBtnLayout').textContent = prefs.layout === 'dual' ? '◫ 双屏' : '▢ 单屏';
    root.querySelector('#slBtnRunCnt').textContent = `🟢 运行 ${pane1Tabs.length + pane2Tabs.length}`;

    const p1 = root.querySelector('#slPane1');
    const p2 = root.querySelector('#slPane2');
    const sp = root.querySelector('#slSplitter');
    if (prefs.layout === 'single') {
      p1.style.flex = '1';
      p2.classList.add('is-hidden');
      sp.style.display = 'none';
    } else {
      p1.style.flex = `0 0 ${prefs.leftPct}%`;
      p2.classList.remove('is-hidden');
      sp.style.display = 'block';
    }

    const drawTabs = (barId, tabs, activeId, paneNum) => {
      const bar = root.querySelector('#' + barId);
      bar.innerHTML = tabs.map((t) => `
        <div class="sl-tab ${t.id === activeId ? 'is-active' : ''}" data-tid="${esc(t.id)}">
          <span>${esc(t.title)}</span>
          ${t.id === 'tab_groupchat' ? '' : `<span class="sl-tab-x" data-close="${esc(t.id)}">✕</span>`}
        </div>
      `).join('');
      bar.querySelectorAll('[data-tid]').forEach((el) => el.addEventListener('click', (e) => {
        const cls = e.target.closest('[data-close]');
        if (cls) { e.stopPropagation(); closeTab(cls.dataset.close); return; }
        focusedPane = paneNum;
        if (paneNum === 1) activePane1 = el.dataset.tid;
        else activePane2 = el.dataset.tid;
        renderWorkspace();
      }));
    };
    drawTabs('slTabs1', pane1Tabs, activePane1, 1);
    drawTabs('slTabs2', pane2Tabs, activePane2, 2);

    ensureTabViewportContent(root.querySelector('#slViewport1'), pane1Tabs.find((t) => t.id === activePane1));
    if (prefs.layout === 'dual') {
      ensureTabViewportContent(root.querySelector('#slViewport2'), pane2Tabs.find((t) => t.id === activePane2));
    }

    renderTree();
    setTimeout(() => syncDockedWindows(), 40);
  }

  function renderTree() {
    const box = document.getElementById('slTree');
    if (!box) return;
    const kw = (document.getElementById('slSideSearch')?.value || '').trim().toLowerCase();
    const accts = appState.accounts || [];
    const muses = sortMuse(accts.filter((a) => a.platform === 'muse' && (!kw || a.name.toLowerCase().includes(kw))));
    const others = accts.filter((a) => a.platform !== 'muse' && (!kw || `${a.name} ${a.platform}`.toLowerCase().includes(kw)));
    const agents = getCleanDesktopAgents().filter((a) => !kw || a.name.toLowerCase().includes(kw));

    document.getElementById('slSegAll').textContent = `账号列表 ${accts.length}`;
    document.getElementById('slSegMuse').textContent = `Muse 号池 ${muses.length}`;

    const allRunning = [
      ...pane1Tabs.map((t) => ({ ...t, slot: t.id === activePane1 ? '屏1' : '后台', cls: t.id === activePane1 ? '' : 'bg' })),
      ...(prefs.layout === 'dual' ? pane2Tabs.map((t) => ({ ...t, slot: t.id === activePane2 ? '屏2' : '后台', cls: t.id === activePane2 ? 'p2' : 'bg' })) : []),
    ];

    box.innerHTML = `
      <div>
        <div class="sl-group-hdr" data-grp="running"><span>▸ 运行中 (${allRunning.length})</span></div>
        ${prefs.openGroups.running ? `<div class="sl-run-list" style="max-height:176px;overflow-y:auto;padding-right:3px;scrollbar-width:thin;">${allRunning.map((t) => `
          <div class="sl-run-row" data-focus-tab="${esc(t.id)}">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(t.title)}</span>
            <span class="sl-slot-tag ${t.cls}">${t.slot}</span>
            ${t.id === 'tab_groupchat' ? '' : `<span class="sl-tab-x" data-kill-tab="${esc(t.id)}">✕</span>`}
          </div>
        `).join('')}</div>` : ''}
      </div>

      <div>
        <div class="sl-group-hdr" data-grp="agent">
          <span>⚡ 桌面 & 主控 Agent (${agents.length})</span>
          <span id="slAddAgentInline" style="color:#60a5fa;font-size:12px;" title="添加自定义 AI Agent">＋ 添加</span>
        </div>
        ${prefs.openGroups.agent ? agents.map((ag) => `
          <div class="sl-acct-item ${activeBrainId === ag.uid ? 'is-open' : ''}" data-open-ag="${esc(ag.uid)}">
            <div class="sl-logo" style="border-radius:8px;width:28px;height:28px;">${esc(ag.name.slice(0, 1).toUpperCase())}</div>
            <div class="sl-acct-info">
              <div class="sl-acct-r1"><span>${esc(ag.name)}</span><span style="color:#34d399;font-size:10.5px;">${activeBrainId === ag.uid ? '★ 主控大脑' : '点此打开'}</span></div>
              <div class="sl-acct-r2"><span>${ag.kind === 'api' ? 'API大脑' : (ag.kind === 'web' ? 'Web智能体' : '原生嵌入')}</span>${ag.uid.startsWith('cust:') ? `<span data-del-ag="${esc(ag.id)}" style="color:#f87171;">移除</span>` : ''}</div>
            </div>
          </div>
        `).join('') : ''}
      </div>

      <div>
        <div class="sl-group-hdr" data-grp="muse">
          <span>🤖 Muse 号池 (${muses.length})</span>
          <span id="slAddMuseInline" style="color:#60a5fa;font-size:12px;" title="添加新账号">＋ 加号</span>
        </div>
        ${prefs.openGroups.muse ? muses.map((a) => `
          <div class="sl-acct-item ${pane1Tabs.some((t) => t.id === 'acct_' + a.id) ? 'is-open' : ''}" data-open-acct="${esc(a.id)}">
            <img class="sl-av" src="${esc(a.avatar || '../assets/jolly/Jolly-主图.jpg')}" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" />
            <div class="sl-acct-info">
              <div class="sl-acct-r1"><span>${esc(a.name)}${a.isMaster ? ' ★' : ''}</span><span style="font-size:10px;padding:1px 5px;border-radius:4px;background:var(--sl-bg);">${esc(a.lastRegion || 'NET')}</span></div>
              <div class="sl-acct-r2"><span style="color:#34d399;">${esc(a.quotaPct || '可用 100%')}</span><span>${esc(a.quotaRemainText || '')}</span></div>
            </div>
          </div>
        `).join('') : ''}
      </div>

      ${prefs.sideFilter === 'all' ? `
      <div>
        <div class="sl-group-hdr" data-grp="other">
          <span>🌐 其他 AI & 社媒矩阵 (${others.length})</span>
          <span id="slAddOtherInline" style="color:#60a5fa;font-size:12px;" title="添加其他平台账号">＋ 加号</span>
        </div>
        ${prefs.openGroups.other ? others.map((a) => `
          <div class="sl-acct-item" data-open-acct="${esc(a.id)}">
            <div class="sl-logo" style="background:#334155;width:26px;height:26px;font-size:11px;">${esc((a.platform || 'W').slice(0, 1).toUpperCase())}</div>
            <div class="sl-acct-info">
              <div class="sl-acct-r1"><span>${esc(a.name)}</span><span style="font-size:10px;color:var(--sl-muted);">${esc(a.platform)}</span></div>
            </div>
          </div>
        `).join('') : ''}
      </div>` : ''}
    `;

    box.querySelectorAll('[data-grp]').forEach((h) => h.addEventListener('click', (e) => {
      if (e.target.id === 'slAddAgentInline') { e.stopPropagation(); openAddAgentModal(); return; }
      if (e.target.id === 'slAddMuseInline' || e.target.id === 'slAddOtherInline') {
        e.stopPropagation();
        document.getElementById('btnAddAccount')?.click();
        return;
      }
      const g = h.dataset.grp;
      prefs.openGroups[g] = !prefs.openGroups[g];
      saveLocal(); renderTree();
    }));
    box.querySelectorAll('[data-focus-tab]').forEach((r) => r.addEventListener('click', (e) => {
      const k = e.target.closest('[data-kill-tab]');
      if (k) { e.stopPropagation(); closeTab(k.dataset.killTab); return; }
      const tid = r.dataset.focusTab;
      if (pane1Tabs.some((t) => t.id === tid)) activePane1 = tid;
      else if (pane2Tabs.some((t) => t.id === tid)) activePane2 = tid;
      renderWorkspace();
    }));
    box.querySelectorAll('[data-open-ag]').forEach((el) => el.addEventListener('click', (e) => {
      const del = e.target.closest('[data-del-ag]');
      if (del) {
        e.stopPropagation();
        customAgents = customAgents.filter((c) => c.id !== del.dataset.delAg);
        saveLocal(); renderTree(); return;
      }
      const ag = getCleanDesktopAgents().find((x) => x.uid === el.dataset.openAg);
      if (ag) openAgentInSlot(ag, 1);
    }));
    box.querySelectorAll('[data-open-acct]').forEach((el) => el.addEventListener('click', () => {
      const a = (appState.accounts || []).find((x) => x.id === el.dataset.openAcct);
      if (a) openTab({ id: 'acct_' + a.id, kind: 'account', title: a.name, data: a }, focusedPane === 2 && activePane2 !== 'tab_groupchat' ? 2 : 1);
    }));
  }

  async function boot() {
    if (new URLSearchParams(location.search).get('popout')) return;
    loadLocal();
    try {
      appState = (await window.musehub?.getState?.()) || appState;
    } catch {}
    const ag = getCleanDesktopAgents()[0];
    if (!pane1Tabs.length) {
      // Do NOT auto-open a desktop agent tab on boot: it makes syncDockedWindows()
      // dock (and even launch) that external app's native window, which pops up
      // Antigravity every time AIHUB starts. Open a Muse account instead; desktop
      // agents stay available from the sidebar on demand.
      const m1 = sortMuse((appState.accounts || []).filter((a) => a.platform === 'muse'))[0];
      if (m1) {
        pane1Tabs.push({ id: `acct_${m1.id}`, kind: 'account', title: m1.name, data: m1 });
        activePane1 = pane1Tabs[0].id;
      }
      void ag;
    }
    window.musehub?.onSlotHostBoundsChanged?.(() => syncDockedWindows());
    window.addEventListener('resize', () => syncDockedWindows());
    // Classic view entry point back into the slim workspace. Without this, clicking
    // 「经典版」was a one-way trip: it persists prefs.enabled=false and leaves no
    // visible control to return, so the new workspace looked like it had vanished.
    document.getElementById('btnBackToSlim')?.addEventListener('click', async () => {
      prefs.enabled = true; saveLocal();
      try {
        const st = await window.musehub?.getState?.();
        if (st && typeof st === 'object') appState = st;
      } catch {}
      renderWorkspace();
    });
    renderWorkspace();
  }

  window.AIHUBSlim = {
    getActiveBrain,
    syncDockedWindows,
    openAddAgentModal,
    async openAccount(accountId) {
      let list = appState.accounts || [];
      try {
        const st = await window.musehub?.getState?.();
        if (st && Array.isArray(st.accounts)) {
          appState = st;
          list = st.accounts;
        }
      } catch {}
      const a = list.find((x) => x.id === accountId);
      if (!a) return false;
      openTab({ id: `acct_${a.id}`, kind: 'account', title: a.name, data: a }, focusedPane === 2 && prefs.layout === 'dual' ? 2 : 1);
      return true;
    },
    async refresh() {
      try {
        const st = await window.musehub?.getState?.();
        if (st && typeof st === 'object') appState = st;
      } catch {}
      renderWorkspace();
    },
    async enterSlim() {
      prefs.enabled = true; saveLocal();
      try {
        const st = await window.musehub?.getState?.();
        if (st && typeof st === 'object') appState = st;
      } catch {}
      renderWorkspace();
    },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(boot, 120));
  else setTimeout(boot, 120);
})();
