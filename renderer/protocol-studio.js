/* ===== AIHUB Protocol Studio & Global Notebook (DieHao-style) =====
 * 1. Global Notebook (笔记本) with search, tags, "Allow AI read/write" toggle, save from any bubble
 * 2. Protocol Chat Markdown code blocks (with Copy Code) + Workflow Proposal Card (生成到工作台 / 生成并运行)
 * 3. Per-bubble quick actions: 复制 · 存笔记 · 重发
 * 4. Composer 4-tool bar: + (附件) · ⚡ (提示词) · 📒 (引用笔记) · ✨ (生成工作流提案)
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m) => { if (typeof window.showToast === 'function') window.showToast(m); };

  const NB_KEY = 'aihub_notebook_v1';
  const NB_AI_KEY = 'aihub_notebook_ai_rw_v1';
  const WF_KEY = 'aihub_workflows_v1';

  const nbState = {
    notes: [],
    activeId: null,
    search: '',
    allowAi: localStorage.getItem(NB_AI_KEY) === '1',
  };

  function loadNotes() {
    try {
      const raw = JSON.parse(localStorage.getItem(NB_KEY) || '[]');
      nbState.notes = Array.isArray(raw) ? raw : [];
    } catch { nbState.notes = []; }
    if (!nbState.notes.length) {
      nbState.notes = [{
        id: 'note_welcome',
        title: '你好',
        body: '欢迎使用全局笔记本！在协议对话里点任意消息下方的「存笔记」即可一键收录到这里。',
        tags: ['muse'],
        updatedAt: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
      }];
      saveNotes();
    }
    if (!nbState.activeId || !nbState.notes.some((n) => n.id === nbState.activeId)) {
      nbState.activeId = nbState.notes[0]?.id || null;
    }
  }

  function saveNotes() {
    try { localStorage.setItem(NB_KEY, JSON.stringify(nbState.notes)); } catch {}
  }

  function addNote({ title = '未命名笔记', body = '', tags = ['muse'] }) {
    loadNotes();
    const note = {
      id: `note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: String(title || '未命名笔记').slice(0, 60),
      body: String(body || ''),
      tags: Array.isArray(tags) ? tags : ['muse'],
      updatedAt: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }),
    };
    nbState.notes.unshift(note);
    nbState.activeId = note.id;
    saveNotes();
    toast(`📒 已存入笔记本：「${note.title}」`);
    renderNotebook();
    return note;
  }

  function renderNotebook() {
    const root = $('wbViewNotebook');
    if (!root) return;
    loadNotes();
    const q = nbState.search.trim().toLowerCase();
    const filtered = nbState.notes.filter((n) => !q || n.title.toLowerCase().includes(q) || n.body.toLowerCase().includes(q) || (n.tags || []).some((t) => t.toLowerCase().includes(q)));
    const active = nbState.notes.find((n) => n.id === nbState.activeId) || filtered[0] || null;

    root.innerHTML = `
      <div class="pp-shell">
        <aside class="pp-left">
          <div class="pp-search-bar">
            <input id="nbSearchInput" class="wb-input" type="text" value="${esc(nbState.search)}" placeholder="搜索笔记标题、正文或标签..." />
            <button id="nbBtnAddTop" class="icon-btn" title="新建笔记">+</button>
          </div>
          <div class="pp-overview-card">
            <div class="pp-ov-title">全局笔记本</div>
            <div class="pp-ov-sub">共 ${nbState.notes.length} 篇笔记 · 支持随时引用到 Muse 对话</div>
            <button id="nbBtnAddMain" class="btn-primary btn-xs" style="width:100%;">+ 新建笔记</button>
          </div>
          <label class="pp-pool-card" style="display:flex;align-items:center;justify-content:space-between;cursor:pointer;">
            <div>
              <strong style="font-size:13px;">允许 AI 读写笔记本</strong>
              <div style="font-size:11px;color:var(--text-dim,#64748b);margin-top:2px;">${nbState.allowAi ? '已开启：发送消息可引用笔记上下文' : '已关闭：AI 不会感知或修改你的笔记'}</div>
            </div>
            <input id="nbAllowAiChk" type="checkbox" ${nbState.allowAi ? 'checked' : ''} />
          </label>
          <div class="pp-pool-list">
            ${filtered.map((n) => `
              <div class="pp-pool-card ${active && n.id === active.id ? 'is-active' : ''}" data-nb-id="${esc(n.id)}">
                <div class="pp-pool-top">
                  <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(n.title)}</strong>
                  <span style="font-size:11px;color:var(--text-dim,#64748b);">${esc(n.updatedAt || '')}</span>
                </div>
                <div style="font-size:12px;color:var(--text-dim,#64748b);margin:4px 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(n.body.slice(0, 60))}</div>
                <div style="display:flex;gap:4px;flex-wrap:wrap;">
                  ${(n.tags || []).map((t) => `<span class="wb-badge muted">#${esc(t)}</span>`).join('')}
                </div>
              </div>
            `).join('') || '<div class="wb-empty">暂无匹配笔记</div>'}
          </div>
        </aside>
        <section class="pp-right" style="display:flex;flex-direction:column;gap:12px;">
          ${active ? `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
              <input id="nbEditTitle" class="wb-input" type="text" value="${esc(active.title)}" style="font-size:16px;font-weight:700;flex:1;" placeholder="笔记标题..." />
              <input id="nbEditTags" class="wb-input" type="text" value="${esc((active.tags || []).join(', '))}" style="width:180px;" placeholder="标签（逗号分隔）" />
              <button id="nbBtnSave" class="btn-primary btn-xs">💾 保存</button>
              <button id="nbBtnCopy" class="btn-ghost btn-xs">📋 复制</button>
              <button id="nbBtnDel" class="btn-danger btn-xs">🗑️ 删除</button>
            </div>
            <textarea id="nbEditBody" class="wb-textarea" style="flex:1;min-height:420px;font-size:14px;line-height:1.7;padding:14px;" placeholder="在这里记录提示词、脚本、工作流 JSON 或 Muse 回复...">${esc(active.body)}</textarea>
          ` : '<div class="wb-empty">点击左侧「+ 新建笔记」开始记录</div>'}
        </section>
      </div>
    `;

    $('nbSearchInput')?.addEventListener('input', (e) => {
      if (e.isComposing) return;
      const pos = e.target.selectionStart || 0;
      nbState.search = e.target.value;
      renderNotebook();
      const next = $('nbSearchInput');
      if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch {} }
    });
    const createNew = () => addNote({ title: `新笔记 ${nbState.notes.length + 1}`, body: '', tags: ['muse'] });
    $('nbBtnAddTop')?.addEventListener('click', createNew);
    $('nbBtnAddMain')?.addEventListener('click', createNew);
    $('nbAllowAiChk')?.addEventListener('change', (e) => {
      nbState.allowAi = e.target.checked;
      localStorage.setItem(NB_AI_KEY, nbState.allowAi ? '1' : '0');
      renderNotebook();
    });
    root.querySelectorAll('[data-nb-id]').forEach((el) => el.addEventListener('click', () => {
      nbState.activeId = el.dataset.nbId;
      renderNotebook();
    }));
    if (active) {
      $('nbBtnSave')?.addEventListener('click', () => {
        active.title = ($('nbEditTitle')?.value || '').trim() || '未命名笔记';
        active.body = $('nbEditBody')?.value || '';
        active.tags = ($('nbEditTags')?.value || '').split(/[,，\s]+/).map((s) => s.replace(/^#/, '').trim()).filter(Boolean);
        active.updatedAt = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
        saveNotes();
        toast('✅ 笔记已保存');
        renderNotebook();
      });
      $('nbBtnCopy')?.addEventListener('click', () => {
        navigator.clipboard?.writeText(active.body || '').then(() => toast('📋 已复制笔记正文'));
      });
      $('nbBtnDel')?.addEventListener('click', () => {
        nbState.notes = nbState.notes.filter((n) => n.id !== active.id);
        nbState.activeId = nbState.notes[0]?.id || null;
        saveNotes();
        toast('已删除笔记');
        renderNotebook();
      });
    }
  }

  // ===== Workflow Proposal Parser & Rich Bubble HTML Renderer =====
  function parseWorkflowJson(text) {
    const m = String(text || '').match(/\{[\s\S]*?"nodes"\s*:\s*\[[\s\S]*?\][\s\S]*?\}/);
    if (!m) return null;
    try {
      const obj = JSON.parse(m[0]);
      if (obj && Array.isArray(obj.nodes) && obj.nodes.length) return obj;
    } catch {}
    return null;
  }

  function formatBubbleRichHtml(text) {
    const raw = String(text || '');
    const wf = parseWorkflowJson(raw);
    // Render fenced code blocks ```lang ... ```
    let html = esc(raw).replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
      const label = lang || 'code';
      return `<div class="proto-code-block"><div class="proto-code-hdr"><span>${esc(label)}</span><button type="button" class="proto-code-copy" data-copy-code="1">复制代码</button></div><pre><code>${code}</code></pre></div>`;
    });
    if (wf) {
      const chain = wf.nodes.map((n) => esc(n.title || n.key || '节点')).join(' → ');
      const wfPayload = esc(JSON.stringify(wf));
      html += `
        <div class="proto-wf-card" data-wf-json="${wfPayload}">
          <div class="proto-wf-title">✨ 创意工作台工作流提案 · ${esc(wf.name || '未命名工作流')}</div>
          <div class="proto-wf-chain">${chain}</div>
          <div class="proto-wf-actions">
            <button type="button" class="btn-ghost btn-xs" data-wf-act="save">生成到工作台</button>
            <button type="button" class="btn-primary btn-xs" data-wf-act="run">生成并运行</button>
          </div>
        </div>
      `;
    }
    return html;
  }

  function openWorkflowRunner(wf, autoRun = false) {
    let modal = $('aihubWfRunnerModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'aihubWfRunnerModal';
      modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,0.52);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:24px;';
      document.body.appendChild(modal);
    }
    const nodes = (wf.nodes || []).map((n, idx) => ({
      key: n.key || `n${idx + 1}`,
      kind: n.kind || 'text',
      title: n.title || `节点 ${idx + 1}`,
      prompt: n.prompt || '',
      status: 'pending',
    }));

    const renderModal = () => {
      const kindIcon = { text: '📝', ai_image: '🎨', ai_video: '🎬', export: '📦' };
      modal.innerHTML = `
        <div style="width:min(820px,94vw);max-height:86vh;background:var(--surface,#fff);color:var(--text,#0f172a);border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,0.28);display:flex;flex-direction:column;overflow:hidden;">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid var(--border,rgba(148,163,184,0.2));">
            <div>
              <strong style="font-size:15px;">✨ 创意工作台 · ${esc(wf.name || '工作流流水线')}</strong>
              <span class="wb-badge info" style="margin-left:8px;">${nodes.length} 个串联节点</span>
            </div>
            <div style="display:flex;gap:8px;">
              <button id="wfBtnRunAll" class="btn-primary btn-xs">▶ 一键串联运行</button>
              <button id="wfBtnClose" class="btn-ghost btn-xs">✕ 关闭</button>
            </div>
          </div>
          <div style="flex:1;overflow-y:auto;padding:16px 18px;display:flex;flex-direction:column;gap:10px;">
            ${nodes.map((n, i) => `
              <div style="padding:12px 14px;border-radius:12px;border:1px solid var(--border,rgba(148,163,184,0.25));background:var(--surface-2,rgba(148,163,184,0.06));">
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
                  <strong>${i + 1}. ${kindIcon[n.kind] || '⚡'} ${esc(n.title)}</strong>
                  <span class="wb-badge ${n.status === 'done' ? 'ok' : (n.status === 'running' ? 'warn' : 'muted')}">${n.status === 'done' ? '✅ 已派发' : (n.status === 'running' ? '⏳ 执行中...' : '待执行')}</span>
                </div>
                <textarea class="wb-textarea" data-wf-node-idx="${i}" rows="2" style="width:100%;font-size:12.5px;">${esc(n.prompt)}</textarea>
              </div>
            `).join('')}
          </div>
        </div>
      `;
      $('wfBtnClose')?.addEventListener('click', () => modal.remove());
      modal.querySelectorAll('[data-wf-node-idx]').forEach((ta) => {
        ta.addEventListener('input', () => { nodes[Number(ta.dataset.wfNodeIdx)].prompt = ta.value; });
      });
      $('wfBtnRunAll')?.addEventListener('click', async () => {
        const acctId = window.activeAccountId || (window.state?.accounts || []).find((a) => a.platform === 'muse')?.id;
        if (!acctId) return toast('请先选中一个 Muse 账号');
        for (let i = 0; i < nodes.length; i++) {
          nodes[i].status = 'running';
          renderModal();
          const prompt = `【工作流 ${wf.name || ''} · 第 ${i + 1}/${nodes.length} 步：${nodes[i].title}】\n${nodes[i].prompt || nodes[i].title}`;
          if (typeof window.injectPromptIntoAccount === 'function') {
            await window.injectPromptIntoAccount(acctId, prompt, true);
          }
          nodes[i].status = 'done';
          renderModal();
          if (i < nodes.length - 1) await new Promise((r) => setTimeout(r, 2500));
        }
        toast(`✅ 工作流「${wf.name || '流水线'}」全部 ${nodes.length} 个节点已派发完成`);
      });
    };
    renderModal();
    if (autoRun) setTimeout(() => $('wfBtnRunAll')?.click(), 300);
  }

  function saveWorkflowToStore(wf, autoRun = false) {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(WF_KEY) || '[]'); } catch {}
    const item = { id: `wf_${Date.now()}`, ...wf, createdAt: Date.now() };
    list.unshift(item);
    try { localStorage.setItem(WF_KEY, JSON.stringify(list.slice(0, 50))); } catch {}
    openWorkflowRunner(wf, autoRun);
  }

  // Delegate clicks inside #protoMsgLog for Image Lightbox, Inline Save, Copy Code, Workflow Card, Bubble Actions
  document.addEventListener('click', async (ev) => {
    const inlineSave = ev.target?.closest?.('[data-inline-save="1"]');
    if (inlineSave) {
      inlineSave.disabled = true;
      inlineSave.textContent = '保存中...';
      try {
        const res = await window.musehub?.saveMuseMedia?.({
          accountId: inlineSave.dataset.lbAcct,
          url: inlineSave.dataset.lbRaw || inlineSave.dataset.lbPrev,
          fallbackDataUrl: inlineSave.dataset.lbPrev,
          prefix: (inlineSave.dataset.lbName || 'muse_img').replace(/\.[^.]+$/, ''),
        });
        toast(res && res.ok ? `✅ 已保存：${res.filePath}` : `保存失败: ${res?.error || '未知错误'}`);
      } finally {
        inlineSave.disabled = false;
        inlineSave.textContent = '保存';
      }
      return;
    }
    const lbImg = ev.target?.closest?.('.proto-media-img[data-lb-raw]');
    if (lbImg) {
      openMediaLightbox({
        previewUrl: lbImg.dataset.lbPrev,
        rawUrl: lbImg.dataset.lbRaw,
        accountId: lbImg.dataset.lbAcct,
        fileName: lbImg.dataset.lbName,
      });
      return;
    }
    const copyCodeBtn = ev.target?.closest?.('.proto-code-copy');
    if (copyCodeBtn) {
      const code = copyCodeBtn.closest('.proto-code-block')?.querySelector('code')?.textContent || '';
      navigator.clipboard?.writeText(code).then(() => toast('📋 已复制代码'));
      return;
    }
    const wfBtn = ev.target?.closest?.('[data-wf-act]');
    if (wfBtn) {
      const card = wfBtn.closest('.proto-wf-card');
      try {
        const wf = JSON.parse(card?.dataset?.wfJson || '{}');
        saveWorkflowToStore(wf, wfBtn.dataset.wfAct === 'run');
      } catch { toast('工作流 JSON 解析失败'); }
      return;
    }
    const actBtn = ev.target?.closest?.('[data-proto-act]');
    if (actBtn) {
      const act = actBtn.dataset.protoAct;
      const row = actBtn.closest('.proto-msg-row');
      const txt = row?.dataset?.msgText || '';
      if (act === 'copy') {
        navigator.clipboard?.writeText(txt).then(() => toast('📋 已复制消息'));
      } else if (act === 'note') {
        addNote({ title: txt.split('\n')[0].slice(0, 24) || 'Muse 笔记', body: txt, tags: ['muse'] });
      } else if (act === 'resend') {
        const inp = $('protoInput');
        if (inp) { inp.value = txt; $('btnProtoSend')?.click(); }
      }
    }
  });

  // Wire the 4 composer shortcut tools (+, ⚡, 📒, ✨)
  window.addEventListener('DOMContentLoaded', () => {
    $('btnProtoToolAttach')?.addEventListener('click', () => {
      toast('📎 可直接把图片/文件拖入网页或点右上角「切回网页」上传附件');
    });
    $('btnProtoToolTpl')?.addEventListener('click', () => {
      const inp = $('protoInput');
      if (inp) {
        inp.value = '请帮我按「爆款标题 + 开头钩子 + 核心分镜脚本 + 行动号召」结构输出今日内容方案：';
        inp.focus();
      }
    });
    $('btnProtoToolNote')?.addEventListener('click', () => {
      loadNotes();
      const top = nbState.notes[0];
      if (!top) return toast('笔记本暂无内容');
      const inp = $('protoInput');
      if (inp) {
        inp.value = `${inp.value ? inp.value + '\n' : ''}【参考笔记：${top.title}】\n${top.body}\n\n请基于以上笔记继续：`;
        inp.focus();
        toast(`📒 已引用最新笔记「${top.title}」`);
      }
    });
    $('btnProtoToolWorkflow')?.addEventListener('click', () => {
      const inp = $('protoInput');
      if (inp) {
        inp.value = '请帮我设计一个创意工作台工作流，并用以下格式输出 JSON：\n```diehao-workflow\n{"name":"工作流名称","nodes":[{"key":"n1","kind":"text","title":"脚本与分镜","prompt":"..."},{"key":"n2","kind":"ai_image","title":"定妆图与首帧","prompt":"..."},{"key":"n3","kind":"ai_video","title":"图生视频","prompt":"..."}]}\n```\n我的需求是：';
        inp.focus();
      }
    });
  });

  function openMediaLightbox({ previewUrl, rawUrl, accountId, fileName }) {
    let lb = $('aihubMediaLightbox');
    if (lb) lb.remove();
    const cleanName = fileName || String(rawUrl || '').split('?')[0].split('/').pop() || 'muse-media.png';
    lb = document.createElement('div');
    lb.id = 'aihubMediaLightbox';
    lb.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(241,245,249,0.92);backdrop-filter:blur(10px);display:flex;flex-direction:column;align-items:center;justify-content:space-between;padding:18px 24px;';
    lb.innerHTML = `
      <div style="width:100%;max-width:960px;font-size:13px;font-weight:600;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(cleanName)}</div>
      <div style="flex:1;display:flex;align-items:center;justify-content:center;width:100%;min-height:0;padding:12px 0;">
        <img src="${esc(previewUrl || rawUrl)}" style="max-width:92vw;max-height:76vh;border-radius:14px;box-shadow:0 18px 48px rgba(15,23,42,0.18);object-fit:contain;" />
      </div>
      <div style="width:100%;max-width:960px;display:flex;justify-content:flex-end;gap:10px;">
        <button type="button" id="lbBtnSave" class="btn-primary" style="border-radius:999px;padding:8px 20px;font-size:13px;">保存到下载</button>
        <button type="button" id="lbBtnClose" class="btn-ghost" style="border-radius:999px;padding:8px 18px;font-size:13px;background:#fff;">关闭</button>
      </div>
    `;
    document.body.appendChild(lb);
    const closeLb = () => { lb.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') closeLb(); };
    document.addEventListener('keydown', onKey);
    lb.addEventListener('click', (e) => { if (e.target === lb) closeLb(); });
    $('lbBtnClose')?.addEventListener('click', closeLb);
    $('lbBtnSave')?.addEventListener('click', async () => {
      const btn = $('lbBtnSave');
      if (btn) { btn.disabled = true; btn.textContent = '保存中...'; }
      try {
        const res = await window.musehub?.saveMuseMedia?.({
          accountId,
          url: rawUrl || previewUrl,
          fallbackDataUrl: previewUrl,
          prefix: cleanName.replace(/\.[^.]+$/, ''),
        });
        toast(res && res.ok ? `✅ 已保存：${res.filePath}` : `保存失败: ${res?.error || '未知错误'}`);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '保存到下载'; }
      }
    });
  }

  window.AIHUBNotebook = { render: renderNotebook, addNote };
  window.AIHUBProtoRich = { formatBubbleRichHtml };
  window.AIHUBOpenMediaLightbox = openMediaLightbox;
})();
