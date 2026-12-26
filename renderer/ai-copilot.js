/* ===== AIHUB Built-in AI Copilot Drawer (Mode A: Reuse Account | Mode B: OpenAI-Compatible API) ===== */
(function initAiCopilot() {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m) => { if (typeof window.showToast === 'function') window.showToast(m); };
  const CFG_KEY = 'aihub_ai_helper_cfg_v1';

  const loadCfg = () => {
    try {
      return {
        mode: 'api', // 'api' | 'account'
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: '',
        model: 'deepseek-chat',
        accountId: '',
        ...JSON.parse(localStorage.getItem(CFG_KEY) || '{}'),
      };
    } catch {
      return { mode: 'api', baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat', accountId: '' };
    }
  };
  const saveCfg = (cfg) => { try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch {} };

  let cfg = loadCfg();
  let messages = [
    { role: 'assistant', text: '👋 我是 AIHUB 内置 AI 管家。点上方「🔍 一键诊断」我可以自动扫描撞 IP、延迟超时、指纹风险和额度异常；你也可以直接提问让我帮你处理。' },
  ];

  async function buildDiagnosticSummary() {
    const st = (await window.musehub?.getState?.()) || {};
    const accounts = Array.isArray(st.accounts) ? st.accounts : [];
    const ipMap = new Map();
    const unprobed = [];
    const slow = [];
    const fullQuota = [];
    const noFp = [];

    for (const a of accounts) {
      if (a.lastIp && !['tiktok', 'douyin', 'xhs', 'youtube', 'x', 'toutiao', 'bilibili'].includes(String(a.platform || '').toLowerCase())) {
        if (!ipMap.has(a.lastIp)) ipMap.set(a.lastIp, []);
        ipMap.get(a.lastIp).push(a.name);
      } else {
        unprobed.push(a.name);
      }
      if (typeof a.lastLatencyMs === 'number' && a.lastLatencyMs > 600) slow.push(`${a.name}(${a.lastLatencyMs}ms)`);
      if (a.quotaStatus === '额度满') fullQuota.push(a.name);
      if (a.fingerprint && a.fingerprint.enabled === false) noFp.push(a.name);
    }

    const ipRule = typeof window.AIHUBGetIpAlertRule === 'function' ? window.AIHUBGetIpAlertRule() : { enabled: true, maxPerIp: 3 };
    const collisions = ipRule.enabled ? Array.from(ipMap.entries()).filter(([, names]) => names.length > ipRule.maxPerIp) : [];
    const lines = [
      `共检测 ${accounts.length} 个账号：`,
      collisions.length ? `⚠️ 撞 IP (${collisions.length} 组)：${collisions.map(([ip, ns]) => `${ip} [${ns.join('、')}]`).join('；')}` : '✅ 无撞 IP',
      slow.length ? `🐢 高延迟 (>600ms)：${slow.join('、')}` : '✅ 延迟正常',
      unprobed.length ? `❓ 未测 IP/延迟 (${unprobed.length} 个)：${unprobed.slice(0, 6).join('、')}${unprobed.length > 6 ? '...' : ''}` : '✅ 全部账号已测 IP',
      fullQuota.length ? `🚫 额度已满：${fullQuota.join('、')}` : '✅ 额度正常',
      noFp.length ? `🛡️ 未开指纹隔离：${noFp.join('、')}` : '✅ 全部已开指纹隔离',
    ];
    return { text: lines.join('\n'), collisions, unprobed };
  }

  function ensureDrawer() {
    let el = $('aiCopilotDrawer');
    if (el) return el;
    el = document.createElement('aside');
    el.id = 'aiCopilotDrawer';
    el.className = 'ai-drawer hidden';
    document.body.appendChild(el);
    return el;
  }

  async function renderDrawer() {
    const el = ensureDrawer();
    const st = (await window.musehub?.getState?.()) || {};
    const accounts = Array.isArray(st.accounts) ? st.accounts : [];
    if (!cfg.accountId && accounts.length) cfg.accountId = accounts[0].id;

    el.innerHTML = `
      <div class="ai-drawer-hdr">
        <div class="ai-drawer-title">🤖 AI 管家 · 故障助手</div>
        <button class="icon-btn" id="aiDrwClose" title="收起">✕</button>
      </div>
      <div class="ai-drawer-modes">
        <button class="wb-seg-btn ${cfg.mode === 'account' ? 'is-active' : ''}" data-ai-mode="account">方式A 复用账号</button>
        <button class="wb-seg-btn ${cfg.mode === 'api' ? 'is-active' : ''}" data-ai-mode="api">方式B API 直连</button>
      </div>
      <div class="ai-drawer-cfg">
        ${cfg.mode === 'account' ? `
          <div style="display:flex;gap:6px;align-items:center;">
            <select id="aiDrwAcct" class="wb-select" style="flex:1;">
              ${accounts.map((a) => `<option value="${esc(a.id)}" ${cfg.accountId === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
            </select>
            <button class="btn-ghost btn-xs" id="aiDrwPullReply" title="读取该账号最新回复">📥 读回复</button>
          </div>
        ` : `
          <input id="aiDrwBaseUrl" class="wb-input" type="text" value="${esc(cfg.baseUrl)}" placeholder="Base URL（如 https://api.deepseek.com/v1）" />
          <div style="display:flex;gap:6px;">
            <input id="aiDrwModel" class="wb-input" type="text" value="${esc(cfg.model)}" placeholder="模型名" style="flex:1;" />
            <input id="aiDrwKey" class="wb-input" type="password" value="${esc(cfg.apiKey)}" placeholder="API Key（本地Ollama可留空）" style="flex:1.2;" />
          </div>
        `}
      </div>
      <div class="ai-drawer-actions">
        <button class="btn-primary btn-xs" id="aiDrwDiagnose">🔍 一键诊断</button>
        <button class="btn-ghost btn-xs" id="aiDrwProbeAll">🌐 全员测IP</button>
        <button class="btn-ghost btn-xs" id="aiDrwGoPool">🧰 去代理池</button>
      </div>
      <div class="ai-drawer-stream" id="aiDrwStream">
        ${messages.map((m) => `<div class="ai-msg ${m.role === 'user' ? 'is-user' : ''}">${esc(m.text).replace(/\n/g, '<br/>')}</div>`).join('')}
      </div>
      <div class="ai-drawer-input-row">
        <textarea id="aiDrwInput" class="wb-textarea" rows="2" placeholder="描述故障或提问（Ctrl+Enter 发送）..."></textarea>
        <button class="btn-primary btn-sm" id="aiDrwSend">发送</button>
      </div>
    `;

    const stream = $('aiDrwStream');
    if (stream) stream.scrollTop = stream.scrollHeight;

    $('aiDrwClose')?.addEventListener('click', () => el.classList.add('hidden'));
    el.querySelectorAll('[data-ai-mode]').forEach((b) => b.addEventListener('click', () => {
      cfg.mode = b.dataset.aiMode;
      saveCfg(cfg);
      renderDrawer();
    }));
    const syncInputs = () => {
      if ($('aiDrwAcct')) cfg.accountId = $('aiDrwAcct').value;
      if ($('aiDrwBaseUrl')) cfg.baseUrl = $('aiDrwBaseUrl').value.trim();
      if ($('aiDrwModel')) cfg.model = $('aiDrwModel').value.trim();
      if ($('aiDrwKey')) cfg.apiKey = $('aiDrwKey').value.trim();
      saveCfg(cfg);
    };
    ['aiDrwAcct', 'aiDrwBaseUrl', 'aiDrwModel', 'aiDrwKey'].forEach((id) => $(id)?.addEventListener('change', syncInputs));

    $('aiDrwDiagnose')?.addEventListener('click', async () => {
      const diag = await buildDiagnosticSummary();
      messages.push({ role: 'assistant', text: diag.text });
      renderDrawer();
    });
    $('aiDrwProbeAll')?.addEventListener('click', () => { $('btnProbeAllIps')?.click(); toast('🌐 正在并发检测全员 IP 与延迟...'); });
    $('aiDrwGoPool')?.addEventListener('click', () => {
      el.classList.add('hidden');
      document.querySelector('.studio-nav-btn[data-wb-view="proxypool"]')?.click();
    });

    $('aiDrwPullReply')?.addEventListener('click', async () => {
      syncInputs();
      const wv = document.querySelector(`#webviewHost webview[data-account-id="${cfg.accountId}"]`);
      if (!wv) return toast('目标账号窗口尚未启动，请先打开该账号');
      try {
        const txt = await wv.executeJavaScript(`(document.body.innerText || '').trim().slice(-1200)`, true);
        messages.push({ role: 'assistant', text: txt || '未读取到文本' });
        renderDrawer();
      } catch (err) {
        toast(`读取失败: ${err.message}`);
      }
    });

    const doSend = async () => {
      syncInputs();
      const q = ($('aiDrwInput')?.value || '').trim();
      if (!q) return;
      messages.push({ role: 'user', text: q });
      if ($('aiDrwInput')) $('aiDrwInput').value = '';
      renderDrawer();

      const diag = await buildDiagnosticSummary();
      if (cfg.mode === 'account') {
        if (typeof window.injectPromptIntoAccount === 'function') {
          const prompt = `【AIHUB 系统实时诊断】\n${diag.text}\n\n【用户问题】\n${q}\n请给出简明排查步骤与解决方案。`;
          const res = await window.injectPromptIntoAccount(cfg.accountId, prompt, true);
          messages.push({ role: 'assistant', text: res?.ok ? '✅ 已发给所选 AI 账号处理，稍后点上方「📥 读回复」即可拉回结果。' : `⚠️ 发送失败：${res?.error || '请先打开该账号窗口'}` });
        } else {
          messages.push({ role: 'assistant', text: '⚠️ 当前窗口未挂载注入函数，请切到「方式B API 直连」或先打开目标账号。' });
        }
        renderDrawer();
        return;
      }

      if (!window.musehub?.aiChat) {
        messages.push({ role: 'assistant', text: '⚠️ 请先完全重启一次 AIHUB 以加载主进程 API 通道。' });
        renderDrawer();
        return;
      }
      messages.push({ role: 'assistant', text: '⏳ 思考中...' });
      renderDrawer();
      const res = await window.musehub.aiChat({
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model,
        messages: [
          { role: 'system', content: `你是 AIHUB 多账号工作台的内置 AI 故障管家。下面是当前系统实时状态：\n${diag.text}\n请用简洁中文直接回答并给出可执行步骤。` },
          ...messages.slice(0, -1).slice(-8).map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text })),
        ],
      });
      messages.pop();
      messages.push({ role: 'assistant', text: res?.ok ? (res.reply || '（空回复）') : `⚠️ 调用失败：${res?.error || '未知错误'}` });
      renderDrawer();
    };

    $('aiDrwSend')?.addEventListener('click', doSend);
    $('aiDrwInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doSend(); }
    });
  }

  $('btnOpenAiCopilot')?.addEventListener('click', () => {
    const el = ensureDrawer();
    const willOpen = el.classList.contains('hidden');
    el.classList.toggle('hidden');
    if (willOpen) renderDrawer();
  });
})();

/* ===== Global Quick Translator Popup (Free, Zero-Config EN <-> ZH) ===== */
(function initQuickTranslator() {
  const $ = (id) => document.getElementById(id);
  const toast = (m) => { if (typeof window.showToast === 'function') window.showToast(m); };

  function ensureModal() {
    let m = $('modalQuickTranslate');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'modalQuickTranslate';
    m.className = 'modal hidden';
    m.innerHTML = `
      <div class="modal-card">
        <div class="modal-hdr">
          <h3>🌐 全局快捷翻译（免配置）</h3>
          <button class="icon-btn" id="qtCloseX">✕</button>
        </div>
        <div class="modal-body">
          <div style="display:flex;align-items:center;gap:8px;">
            <span class="muted">目标语言：</span>
            <select id="qtTargetLang" class="wb-select" style="flex:1;">
              <option value="zh-CN">简体中文 (zh-CN)</option>
              <option value="en">English (en)</option>
              <option value="ja">日本語 (ja)</option>
            </select>
            <button type="button" id="qtPasteBtn" class="btn-ghost btn-xs">📋 粘贴</button>
          </div>
          <textarea id="qtSrc" class="wb-textarea" rows="4" placeholder="粘贴任意英文/中文内容，按 Ctrl+Enter 或点「立即翻译」..."></textarea>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" id="qtRunBtn" class="btn-primary btn-xs">🌐 立即翻译</button>
          </div>
          <textarea id="qtOut" class="wb-textarea" rows="4" readonly placeholder="翻译结果会显示在这里..."></textarea>
        </div>
        <div class="modal-ftr">
          <button type="button" id="qtCopyOut" class="btn-ghost btn-sm">📋 复制结果</button>
          <button type="button" id="qtCloseBtn" class="btn-primary btn-sm">关闭</button>
        </div>
      </div>
    `;
    document.body.appendChild(m);

    const close = () => m.classList.add('hidden');
    $('qtCloseX')?.addEventListener('click', close);
    $('qtCloseBtn')?.addEventListener('click', close);
    $('qtPasteBtn')?.addEventListener('click', async () => {
      try {
        const txt = await navigator.clipboard.readText();
        if ($('qtSrc')) $('qtSrc').value = txt;
      } catch { toast('无法读取剪贴板，请直接按 Ctrl+V 粘贴'); }
    });
    const doTranslate = async () => {
      const text = ($('qtSrc')?.value || '').trim();
      if (!text) return toast('请先输入或粘贴要翻译的内容');
      if ($('qtOut')) $('qtOut').value = '⏳ 翻译中...';
      if (!window.musehub?.translateText) {
        if ($('qtOut')) $('qtOut').value = '⚠️ 请先完全重启一次 AIHUB 以加载主进程翻译通道';
        return;
      }
      const res = await window.musehub.translateText({ text, targetLang: $('qtTargetLang')?.value || 'zh-CN' });
      if ($('qtOut')) $('qtOut').value = res?.ok ? (res.translated || '') : `翻译失败：${res?.error || '网络错误'}`;
    };
    $('qtRunBtn')?.addEventListener('click', doTranslate);
    $('qtSrc')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doTranslate(); }
    });
    $('qtCopyOut')?.addEventListener('click', async () => {
      const val = $('qtOut')?.value || '';
      if (!val) return;
      await window.musehub?.copyText?.(val);
      toast('✅ 已复制翻译结果');
    });
    return m;
  }

  $('btnQuickTranslate')?.addEventListener('click', () => {
    const m = ensureModal();
    m.classList.remove('hidden');
    $('qtSrc')?.focus();
  });
})();
