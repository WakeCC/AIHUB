/* ===== AIHUB Built-in AI Agent Panel (tool-calling over the local MCP tool set) =====
 * Slim mode: docked right column inside #slimRoot .sl-body (so embedded native windows never overlap it).
 * Classic mode: floating right drawer.
 * Backend: window.musehub.aiPanelChat -> electron/aiAgent.js -> local tools (list_accounts, send_prompt, ...).
 */
(function initAiAgentPanel() {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m) => { if (typeof window.showToast === 'function') window.showToast(m); };

  const HISTORY_KEY = 'aihub_ai_agent_history_v1';
  const VIS_SLIM_KEY = 'aihub_ai_agent_open_slim_v1';
  const VIS_CLASSIC_KEY = 'aihub_ai_agent_open_classic_v1';

  let cfg = { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '', allowAutoSubmit: false, externalAutoSubmitAllowed: false };
  let cfgLoaded = false;
  let history = loadHistory();
  let busy = false;
  let showSettings = false;
  let vis = {
    slim: localStorage.getItem(VIS_SLIM_KEY) === '1',
    classic: localStorage.getItem(VIS_CLASSIC_KEY) === '1',
  };
  const drafts = { slim: '', classic: '' };

  const QUICK = [
    { label: '📋 列出账号', send: '列出当前配置的所有账号（ID、名称、平台、是否主控、出口 IP）。' },
    { label: '🩺 体检状态', send: '检查所有 Muse 账号的实时状态，汇总异常和额度情况。' },
    { label: '🎬 视频巡检', send: '运行一次跨号视频巡检，汇总各 Muse 的视频进度与撞题情况。' },
    { label: '📒 任务台账', send: '查看当前共享任务台账（进行中与已完成的都列一下）。' },
  ];

  function loadHistory() {
    try {
      const arr = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
      return Array.isArray(arr) ? arr.filter((m) => m && (m.role === 'user' || m.role === 'assistant')).slice(-60) : [];
    } catch { return []; }
  }
  function saveHistory() {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(-60))); } catch {}
  }

  function injectStyle() {
    if ($('aiAgentPanelStyle')) return;
    const st = document.createElement('style');
    st.id = 'aiAgentPanelStyle';
    st.textContent = `
#aiAgentSlim {
  width: 382px; flex: 0 0 382px; min-width: 330px; display: flex; flex-direction: column; min-height: 0;
  background: var(--sl-panel, #131824); border-left: 1px solid var(--sl-border, rgba(148,163,184,.14));
  color: var(--sl-text, #e6edf7); font-family: "Microsoft YaHei", "Segoe UI", system-ui, sans-serif;
}
#aiAgentSlim.is-hidden { display: none; }
.ai-agent-drawer {
  position: fixed; top: 56px; right: 16px; bottom: 16px; width: 394px; display: flex; flex-direction: column;
  z-index: 1150; background: #131824; color: #e6edf7; overflow: hidden;
  border: 1px solid rgba(148,163,184,.22); border-radius: 14px; box-shadow: 0 18px 60px rgba(0,0,0,.5);
  font-family: "Microsoft YaHei", "Segoe UI", system-ui, sans-serif;
}
.ai-agent-drawer.hidden { display: none; }
#aiAgentSlim .aia-hdr, .ai-agent-drawer .aia-hdr {
  flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 10px 12px; background: var(--sl-card, #192030); border-bottom: 1px solid var(--sl-border, rgba(148,163,184,.16));
}
.aia-title { font-size: 13px; font-weight: 800; line-height: 1.2; }
.aia-sub { font-size: 10.5px; color: var(--sl-muted, #7b8ca6); margin-top: 2px; }
.aia-hdr-btns { display: flex; align-items: center; gap: 4px; }
.aia-icon-btn {
  width: 28px; height: 28px; border-radius: 8px; border: 1px solid transparent; background: transparent;
  color: var(--sl-text-2, #9fb0c7); cursor: pointer; font-size: 14px; display: inline-flex; align-items: center; justify-content: center;
}
.aia-icon-btn:hover { background: var(--sl-card-hover, #212a3e); color: var(--sl-text, #e6edf7); }
#aiAgentSlim .aia-settings, .ai-agent-drawer .aia-settings {
  flex-shrink: 0; padding: 10px 12px; display: flex; flex-direction: column; gap: 7px;
  background: var(--sl-bg, #0d111a); border-bottom: 1px solid var(--sl-border, rgba(148,163,184,.16));
  font-size: 11.5px; color: var(--sl-text-2, #9fb0c7);
}
.aia-settings label { display: flex; flex-direction: column; gap: 3px; }
.aia-settings input[type="text"], .aia-settings input[type="password"] {
  height: 28px; border-radius: 7px; padding: 0 8px; font-size: 12px;
  border: 1px solid var(--sl-border, rgba(148,163,184,.22)); background: var(--sl-panel, #131824);
  color: var(--sl-text, #e6edf7); outline: none;
}
.aia-check { flex-direction: row !important; align-items: center; gap: 6px !important; cursor: pointer; }
.aia-settings-ftr { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 2px; }
.aia-hint { font-size: 10.5px; color: var(--sl-muted, #7b8ca6); line-height: 1.35; }
.aia-btn-primary {
  height: 28px; padding: 0 12px; border-radius: 8px; border: none; cursor: pointer; flex-shrink: 0;
  background: linear-gradient(135deg, #2563eb, #3b82f6); color: #fff; font-size: 12px; font-weight: 800;
}
#aiAgentSlim .aia-quick, .ai-agent-drawer .aia-quick {
  flex-shrink: 0; display: flex; gap: 5px; flex-wrap: wrap; padding: 8px 10px;
  border-bottom: 1px solid var(--sl-border, rgba(148,163,184,.12));
}
.aia-chip {
  height: 24px; padding: 0 9px; border-radius: 999px; font-size: 11px; font-weight: 700; cursor: pointer;
  border: 1px solid var(--sl-border, rgba(148,163,184,.22)); background: var(--sl-card, #192030); color: var(--sl-text-2, #9fb0c7);
}
.aia-chip:hover { border-color: #3b82f6; color: #93c5fd; }
#aiAgentSlim .aia-stream, .ai-agent-drawer .aia-stream {
  flex: 1; min-height: 0; overflow-y: auto; padding: 10px 10px 6px; display: flex; flex-direction: column; gap: 10px;
}
.aia-empty { margin: auto; text-align: center; color: var(--sl-muted, #7b8ca6); font-size: 12px; line-height: 1.8; padding: 12px; }
.aia-empty strong { color: #60a5fa; }
.aia-msg { display: flex; flex-direction: column; max-width: 96%; }
.aia-msg.is-user { align-self: flex-end; align-items: flex-end; }
.aia-msg.is-ai { align-self: flex-start; align-items: flex-start; }
.aia-bubble {
  padding: 8px 11px; border-radius: 11px; font-size: 12.5px; line-height: 1.58; word-break: break-word;
  background: var(--sl-card, #192030); border: 1px solid var(--sl-border, rgba(148,163,184,.16)); color: var(--sl-text, #e6edf7);
}
.aia-msg.is-user .aia-bubble { background: rgba(37, 99, 235, 0.22); border-color: rgba(59, 130, 246, 0.4); }
.aia-meta { font-size: 10px; color: var(--sl-muted, #7b8ca6); margin: 2px 4px 0; }
.aia-pending { color: var(--sl-muted, #7b8ca6); font-style: italic; }
.aia-trace { margin-bottom: 6px; }
.aia-trace summary { cursor: pointer; font-size: 11px; font-weight: 700; color: #93c5fd; outline: none; user-select: none; }
.aia-steps { margin-top: 6px; display: flex; flex-direction: column; gap: 6px; }
.aia-step { border-radius: 8px; padding: 6px 8px; background: rgba(0,0,0,.18); border: 1px solid rgba(148,163,184,.14); }
body.slim-mode[data-slim-light="1"] #aiAgentSlim .aia-step { background: rgba(28,25,23,.05); }
.aia-step.is-err { border-color: rgba(248,113,113,.4); }
.aia-step-hd { font-size: 10.5px; font-weight: 700; margin-bottom: 4px; display: flex; flex-wrap: wrap; gap: 5px; align-items: baseline; }
.aia-step-hd code { font-family: Consolas, monospace; font-size: 10.5px; color: #fbbf24; }
.aia-args { color: var(--sl-muted, #7b8ca6); font-family: Consolas, monospace; font-size: 10px; word-break: break-all; }
.aia-step pre {
  margin: 0; max-height: 150px; overflow: auto; font-size: 10.5px; line-height: 1.45; white-space: pre-wrap; word-break: break-word;
  color: var(--sl-text-2, #9fb0c7); font-family: Consolas, monospace;
}
#aiAgentSlim .aia-composer, .ai-agent-drawer .aia-composer {
  flex-shrink: 0; padding: 8px 10px 10px; display: flex; gap: 7px; align-items: flex-end;
  border-top: 1px solid var(--sl-border, rgba(148,163,184,.16)); background: var(--sl-panel, #131824);
}
#aiAgentSlim .aia-composer textarea, .ai-agent-drawer .aia-composer textarea {
  flex: 1; min-height: 40px; max-height: 110px; resize: none; border-radius: 9px; padding: 8px 10px;
  font-size: 12.5px; font-family: inherit; line-height: 1.45; outline: none;
  border: 1px solid var(--sl-border, rgba(148,163,184,.22)); background: var(--sl-bg, #0d111a); color: var(--sl-text, #e6edf7);
}
.aia-send {
  height: 40px; padding: 0 14px; border-radius: 9px; border: none; cursor: pointer; flex-shrink: 0;
  background: linear-gradient(135deg, #2563eb, #3b82f6); color: #fff; font-weight: 800; font-size: 12.5px;
}
.aia-send:disabled { opacity: .55; cursor: default; }
`;
    document.head.appendChild(st);
  }

  async function loadCfg() {
    try {
      const res = await window.musehub?.aiPanelGetConfig?.();
      if (res && res.ok && res.config) cfg = { ...cfg, ...res.config };
    } catch {}
    cfgLoaded = true;
  }

  async function saveCfgFromHost(host) {
    const val = (k) => host.querySelector(`[data-cfg="${k}"]`);
    const patch = {
      baseUrl: val('baseUrl') ? val('baseUrl').value.trim() : cfg.baseUrl,
      model: val('model') ? val('model').value.trim() : cfg.model,
      apiKey: val('apiKey') ? val('apiKey').value.trim() : cfg.apiKey,
      allowAutoSubmit: val('allowAutoSubmit') ? Boolean(val('allowAutoSubmit').checked) : cfg.allowAutoSubmit,
    };
    const res = await window.musehub?.aiPanelSaveConfig?.(patch);
    if (res && res.ok) {
      cfg = { ...cfg, ...patch, ...(res.config || {}) };
      showSettings = false;
      render();
      toast('✅ AI 管家设置已保存');
    } else {
      toast(`保存失败：${res?.error || '未知错误'}`);
    }
  }

  function renderMsg(m) {
    if (m.role === 'user') {
      return `<div class="aia-msg is-user"><div class="aia-bubble">${esc(m.content).replace(/\n/g, '<br/>')}</div></div>`;
    }
    const steps = Array.isArray(m.steps) ? m.steps : [];
    let trace = '';
    if (steps.length) {
      const items = steps.map((s) => {
        let resTxt = '';
        try { resTxt = typeof s.result === 'string' ? s.result : JSON.stringify(s.result, null, 1); } catch { resTxt = String(s.result); }
        return `<div class="aia-step ${s.ok ? 'is-ok' : 'is-err'}">
          <div class="aia-step-hd">${s.ok ? '✅' : '⚠️'} <code>${esc(s.name)}</code><span class="aia-args">${esc(JSON.stringify(s.args || {}).slice(0, 150))}</span></div>
          <pre>${esc(String(resTxt || '').slice(0, 1400))}</pre>
        </div>`;
      }).join('');
      trace = `<details class="aia-trace"><summary>🛠 已调用 ${steps.length} 个工具：${esc(steps.map((s) => s.name).join(' → '))}</summary><div class="aia-steps">${items}</div></details>`;
    }
    return `<div class="aia-msg is-ai"><div class="aia-bubble">${trace}<div class="aia-text">${esc(m.content || '').replace(/\n/g, '<br/>')}</div></div>${m.ts ? `<div class="aia-meta">${esc(new Date(m.ts).toLocaleTimeString())}</div>` : ''}</div>`;
  }

  function buildHtml(mode) {
    const draft = drafts[mode] || '';
    const msgs = history.length
      ? history.map(renderMsg).join('')
      : `<div class="aia-empty">👋 我是 AIHUB 内置 AI 管家。<br/>直接说「把 Muse-2 切出来并让它查一下今天热点」或「读取 Muse-2 最新回复」，我会调用本地工具去执行。<br/><strong>发送类操作请先在 ⚙ 里配置模型并决定是否允许自动点击发送。</strong></div>`;
    const autoNote = cfg.allowAutoSubmit ? '✅ 允许自动发送' : '⚠️ 仅填入输入框';
    const settings = showSettings ? `
      <div class="aia-settings">
        <label>模型接口地址（OpenAI 兼容）<input type="text" data-cfg="baseUrl" value="${esc(cfg.baseUrl)}" placeholder="https://api.deepseek.com/v1" /></label>
        <label>模型名称<input type="text" data-cfg="model" value="${esc(cfg.model)}" placeholder="deepseek-chat / gpt-4o-mini / qwen-plus" /></label>
        <label>API Key<input type="password" data-cfg="apiKey" value="${esc(cfg.apiKey)}" placeholder="本地 Ollama 可留空" /></label>
        <label class="aia-check"><input type="checkbox" data-cfg="allowAutoSubmit" ${cfg.allowAutoSubmit ? 'checked' : ''} /> 允许 AI 自动点击发送（关闭时只会把内容填入账号输入框）</label>
        <div class="aia-settings-ftr"><span class="aia-hint">支持 DeepSeek / OpenAI / 硅基流动 / Ollama 等 OpenAI 兼容接口</span><button type="button" class="aia-btn-primary" data-aia="save-cfg">保存</button></div>
      </div>` : '';
    return `
      <div class="aia-hdr">
        <div>
          <div class="aia-title">🤖 AI 管家</div>
          <div class="aia-sub">内置智能体 · ${esc(cfg.model || '未配置模型')} · ${autoNote}</div>
        </div>
        <div class="aia-hdr-btns">
          <button type="button" class="aia-icon-btn" data-aia="settings" title="模型与权限设置">⚙</button>
          <button type="button" class="aia-icon-btn" data-aia="clear" title="清空对话">🧹</button>
          <button type="button" class="aia-icon-btn" data-aia="close" title="收起">✕</button>
        </div>
      </div>
      ${settings}
      <div class="aia-quick">${QUICK.map((q, i) => `<button type="button" class="aia-chip" data-quick="${i}">${esc(q.label)}</button>`).join('')}</div>
      <div class="aia-stream" data-aia-stream>${msgs}${busy ? '<div class="aia-msg is-ai"><div class="aia-bubble aia-pending">⏳ AI 正在思考并调用工具…</div></div>' : ''}</div>
      <div class="aia-composer">
        <textarea data-aia-input rows="2" placeholder="告诉 AI 要做什么（Enter 发送，Shift+Enter 换行）" ${busy ? 'disabled' : ''}>${esc(draft)}</textarea>
        <button type="button" class="aia-send" data-aia="send" ${busy ? 'disabled' : ''}>${busy ? '执行中…' : '发送'}</button>
      </div>`;
  }

  function getHost(mode) {
    if (mode === 'slim') {
      if (!document.body.classList.contains('slim-mode')) return null;
      const body = document.querySelector('#slimRoot .sl-body');
      if (!body) return null;
      let el = $('aiAgentSlim');
      if (!el) {
        el = document.createElement('aside');
        el.id = 'aiAgentSlim';
        el.className = 'ai-agent-panel is-hidden';
        body.appendChild(el);
      }
      return el;
    }
    let el = $('aiAgentClassic');
    if (!el) {
      el = document.createElement('aside');
      el.id = 'aiAgentClassic';
      el.className = 'ai-agent-drawer hidden';
      document.body.appendChild(el);
    }
    return el;
  }

  function bindHost(host, mode) {
    host.onclick = (ev) => {
      const chip = ev.target.closest('[data-quick]');
      if (chip) {
        const q = QUICK[Number(chip.dataset.quick)];
        if (q) send(q.send);
        return;
      }
      const btn = ev.target.closest('[data-aia]');
      if (!btn) return;
      const act = btn.dataset.aia;
      if (act === 'close') { setVisible(mode, false); return; }
      if (act === 'settings') { showSettings = !showSettings; render(); return; }
      if (act === 'clear') {
        if (busy) return toast('AI 正在执行，请稍候再清空');
        history = []; saveHistory(); render(); return;
      }
      if (act === 'save-cfg') { saveCfgFromHost(host); return; }
      if (act === 'send') {
        const ta = host.querySelector('[data-aia-input]');
        const text = (ta ? ta.value : '').trim();
        if (ta) ta.value = '';
        send(text);
      }
    };
    host.onkeydown = (ev) => {
      if (!ev.target.matches('[data-aia-input]')) return;
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        const text = ev.target.value.trim();
        ev.target.value = '';
        send(text);
      }
    };
    host.oninput = (ev) => {
      if (ev.target.matches('[data-aia-input]')) drafts[mode] = ev.target.value;
    };
  }

  function render() {
    injectStyle();
    for (const mode of ['slim', 'classic']) {
      if (!vis[mode]) { hideHost(mode); continue; }
      const host = getHost(mode);
      if (!host) continue;
      if (mode === 'slim') host.classList.remove('is-hidden');
      else host.classList.remove('hidden');
      host.innerHTML = buildHtml(mode);
      bindHost(host, mode);
      const stream = host.querySelector('[data-aia-stream]');
      if (stream) stream.scrollTop = stream.scrollHeight;
    }
    const slimBtn = $('slBtnAi');
    if (slimBtn) slimBtn.classList.toggle('is-on', vis.slim);
    const classicBtn = $('btnOpenAiCopilot');
    if (classicBtn) classicBtn.classList.toggle('is-on', vis.classic);
  }

  function hideHost(mode) {
    const el = mode === 'slim' ? $('aiAgentSlim') : $('aiAgentClassic');
    if (!el) return;
    if (mode === 'slim') el.classList.add('is-hidden');
    else el.classList.add('hidden');
  }

  function setVisible(mode, open) {
    vis[mode] = Boolean(open);
    try { localStorage.setItem(mode === 'slim' ? VIS_SLIM_KEY : VIS_CLASSIC_KEY, open ? '1' : '0'); } catch {}
    if (!open) hideHost(mode);
    render();
    if (mode === 'slim') {
      // Layout width of the stage changed -> re-sync docked native windows (Antigravity etc.)
      setTimeout(() => {
        try { window.dispatchEvent(new Event('resize')); } catch {}
        try { window.AIHUBSlim?.syncDockedWindows?.(); } catch {}
      }, 60);
    }
  }

  function toggle(mode) {
    if (!cfgLoaded) loadCfg().then(() => {}).catch(() => {});
    setVisible(mode, !vis[mode]);
  }

  async function send(rawText) {
    const text = String(rawText ?? '').trim();
    if (busy) return toast('上一条指令仍在执行中，请稍候…');
    if (!text) return;
    if (!cfgLoaded) await loadCfg();
    if (!cfg.baseUrl) { showSettings = true; render(); toast('请先在 ⚙ 设置里填写模型接口地址'); return; }
    const isLocal = /^(https?:\/\/)?(localhost|127\.0\.0\.1|0\.0\.0\.0)(:|\/|$)/i.test(cfg.baseUrl);
    if (!cfg.apiKey && !isLocal) { showSettings = true; render(); toast('请先在 ⚙ 设置里填写 API Key'); return; }

    history.push({ role: 'user', content: text, ts: Date.now() });
    history = history.slice(-60);
    saveHistory();
    busy = true;
    render();

    let res;
    try {
      res = await window.musehub.aiPanelChat({
        messages: history
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .map((m) => ({ role: m.role, content: m.content })),
      });
    } catch (err) {
      res = { ok: false, error: err && err.message ? err.message : String(err) };
    }
    busy = false;
    if (res && res.ok) {
      history.push({ role: 'assistant', content: res.reply || '（空回复）', steps: res.steps || [], ts: Date.now() });
    } else {
      history.push({ role: 'assistant', content: `⚠️ 调用失败：${(res && res.error) || '未知错误'}`, ts: Date.now() });
    }
    history = history.slice(-60);
    saveHistory();
    render();
  }

  function init() {
    injectStyle();
    document.getElementById('btnOpenAiCopilot')?.addEventListener('click', () => toggle('classic'));
    // Re-render when switching between classic (多栏) and slim (双栏) views so the right host appears.
    document.addEventListener('click', (ev) => {
      const t = ev.target;
      if (t && t.closest && (t.closest('#slBtnClassic') || t.closest('#btnBackToSlim'))) {
        setTimeout(() => render(), 80);
      }
    });
    loadCfg().then(() => {
      if (document.body.classList.contains('slim-mode')) render();
      else render();
    }).catch(() => {});
    // Slim mode root is created asynchronously by slim-workspace.js; restore panel if it was open.
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (document.body.classList.contains('slim-mode') && document.querySelector('#slimRoot .sl-body')) {
        clearInterval(timer);
        render();
      } else if (tries > 40) clearInterval(timer);
    }, 150);
  }

  window.AIHUBAgentPanel = {
    toggle,
    open(mode) { setVisible(mode, true); },
    close(mode) { setVisible(mode, false); },
    isOpen(mode) { return Boolean(vis[mode]); },
    refresh() { render(); },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
