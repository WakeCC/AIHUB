/* ===== AIHUB Creative Studio (创作工作台 · DieHao-style 1:1 Replica) =====
 * Sidebar: 我的应用 / 最近项目 / 能力池 / 素材库 / 任务中心
 * Hero: 无限画布工作流 (DAG node editor + sequential Muse runner) + 多屏协同工作台
 * Templates: 新建空白画布 / 短片模板 / 图生视频模板 / 30s 竖屏多镜头模板
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m) => { if (typeof window.showToast === 'function') window.showToast(m); };

  const WF_KEY = 'aihub_workflows_v1';
  const cs = { tab: 'apps' }; // 'apps' | 'projects' | 'caps' | 'assets' | 'tasks'

  const TEMPLATES = {
    blank: { name: '空白画布', nodes: [] },
    short: {
      name: '短片故事工作流',
      nodes: [
        { key: 'n1', kind: 'text', title: '脚本与分镜', prompt: '根据题材写一个60秒竖屏故事短片脚本，包含开头3秒强钩子、3个反转镜头和结尾金句。' },
        { key: 'n2', kind: 'ai_image', title: '定妆图与首帧', prompt: '根据脚本生成主角定妆图和第1镜高清竖屏9:16首帧图。' },
        { key: 'n3', kind: 'ai_video', title: '图生视频第一段', prompt: '基于首帧生成5秒自然动态视频，电影感运镜。' },
        { key: 'n4', kind: 'ai_video', title: '图生视频续接段', prompt: '衔接上一段动作继续生成5秒情绪推近镜头。' },
        { key: 'n5', kind: 'export', title: '导出成片清单', prompt: '汇总全部镜头文案、标题、封面建议与发布标签。' },
      ],
    },
    i2v: {
      name: '图生视频工作流',
      nodes: [
        { key: 'n1', kind: 'text', title: '画面与运镜提示词', prompt: '写出适合图生视频的高质量英文提示词（包含主体动作、镜头移动、光线氛围）。' },
        { key: 'n2', kind: 'ai_image', title: '生成高清首帧', prompt: '生成1张构图干净的高清首帧参考图。' },
        { key: 'n3', kind: 'ai_video', title: '生成动态视频', prompt: '基于首帧图生成5秒丝滑视频。' },
      ],
    },
    vertical30: {
      name: '30s 竖屏多镜头工作流',
      nodes: [
        { key: 'n1', kind: 'text', title: '30s 节奏拆解', prompt: '将主题拆成6个5秒竖屏镜头（共30秒），标出每镜台词、画面与情绪。' },
        { key: 'n2', kind: 'ai_image', title: '镜头1-3 首帧图', prompt: '生成前3个镜头的竖屏首帧视觉图，保持角色与风格统一。' },
        { key: 'n3', kind: 'ai_image', title: '镜头4-6 首帧图', prompt: '生成后3个镜头的竖屏首帧视觉图，保持角色与风格统一。' },
        { key: 'n4', kind: 'ai_video', title: '批量图生视频', prompt: '依次把6张首帧转为5秒动态视频片段。' },
        { key: 'n5', kind: 'export', title: '成片剪辑脚本', prompt: '输出配音稿、字幕时间轴与BGM情绪建议。' },
      ],
    },
  };

  function loadProjects() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(WF_KEY) || '[]'); } catch {}
    if (!Array.isArray(list)) list = [];
    if (!list.length) {
      list = [
        { id: 'wf_demo_1', name: '竖屏故事视频工作流', version: 'v1', nodes: [...TEMPLATES.short.nodes], updatedAt: new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) },
      ];
      saveProjects(list);
    }
    return list;
  }
  function saveProjects(list) {
    try { localStorage.setItem(WF_KEY, JSON.stringify(list.slice(0, 60))); } catch {}
  }

  function createFromTemplate(tplKey) {
    const tpl = TEMPLATES[tplKey] || TEMPLATES.blank;
    const nowStr = new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const proj = {
      id: `wf_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      name: tplKey === 'blank' ? `空白画布 ${nowStr}` : tpl.name,
      version: 'v1',
      nodes: JSON.parse(JSON.stringify(tpl.nodes)),
      updatedAt: nowStr,
    };
    const list = loadProjects();
    list.unshift(proj);
    saveProjects(list);
    toast(`✅ 已创建「${proj.name}」`);
    openCanvasEditor(proj);
    render();
  }

  function openCanvasEditor(proj) {
    let modal = $('csCanvasModal');
    if (modal) modal.remove();
    const kindIcon = { text: '📝', ai_image: '🎨', ai_video: '🎬', export: '📦' };
    const kindLabel = { text: '文本脚本', ai_image: 'AI 生图', ai_video: '图生视频', export: '汇总导出' };
    const nodes = Array.isArray(proj.nodes) ? proj.nodes : [];

    modal = document.createElement('div');
    modal.id = 'csCanvasModal';
    modal.dataset.mwTitle = `✨ 无限画布 · ${proj.name}`;
    modal.style.cssText = 'position:fixed;inset:0;z-index:10300;background:rgba(15,23,42,0.45);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;padding:18px;-webkit-app-region:no-drag;';
    document.body.appendChild(modal);

    // Ensure every node has canvas coordinates (x, y)
    nodes.forEach((n, i) => {
      if (typeof n.x !== 'number') n.x = 60 + (i % 3) * 310;
      if (typeof n.y !== 'number') n.y = 70 + Math.floor(i / 3) * 230;
    });

    const persist = () => {
      proj.name = ($('csEditName')?.value || proj.name).trim() || proj.name;
      proj.updatedAt = new Date().toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
      const list = loadProjects();
      const idx = list.findIndex((x) => x.id === proj.id);
      if (idx >= 0) list[idx] = proj;
      else list.unshift(proj);
      saveProjects(list);
    };

    const runSingleNode = async (i) => {
      const museAccts = (window.state?.accounts || []).filter((a) => a.platform === 'muse');
      const n = nodes[i];
      if (!n) return;
      const acctId = (n.accountId && n.accountId !== 'auto')
        ? n.accountId
        : (museAccts[i % Math.max(1, museAccts.length)]?.id || window.activeAccountId);
      if (!acctId) return toast('请先选中一个 Muse 账号');
      const acctName = museAccts.find((a) => a.id === acctId)?.name || acctId;
      n.status = 'running';
      n.lastAssignee = acctName;
      draw();
      const prompt = `【创作工作台 · ${proj.name} · 节点 ${i + 1}/${nodes.length}：${n.title}】\n${n.prompt || n.title}`;
      let ok = false;
      if (typeof window.musehub?.museNoiseSend === 'function') {
        const nr = await window.musehub.museNoiseSend({ accountId: acctId, text: prompt }).catch(() => null);
        ok = Boolean(nr && nr.ok);
      }
      if (!ok && typeof window.injectPromptIntoAccount === 'function') {
        const ir = await window.injectPromptIntoAccount(acctId, prompt, true).catch(() => null);
        ok = Boolean(ir && ir.ok);
      }
      n.status = ok ? 'done' : 'pending';
      n.lastRunAt = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      persist();
      draw();
    };

    const drawWires = () => {
      const svg = modal.querySelector('#csWireSvg');
      if (!svg) return;
      let paths = '';
      for (let i = 0; i < nodes.length - 1; i++) {
        const a = nodes[i], b = nodes[i + 1];
        const x1 = a.x + 260, y1 = a.y + 82;
        const x2 = b.x, y2 = b.y + 82;
        const cx = Math.max(48, Math.abs(x2 - x1) * 0.45);
        paths += `<path d="M ${x1} ${y1} C ${x1 + cx} ${y1}, ${x2 - cx} ${y2}, ${x2} ${y2}" fill="none" stroke="#3b82f6" stroke-width="2.2" stroke-opacity="0.72" marker-end="url(#csArrow)" />`;
      }
      svg.innerHTML = `<defs><marker id="csArrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#3b82f6" opacity="0.85"/></marker></defs>${paths}`;
    };

    // Build persistent modal shell ONCE so live node updates NEVER replace the top bar or swallow clicks on — / ✕!
    modal.innerHTML = `
      <div id="csModalCard" style="width:min(1260px,96vw);height:min(88vh,840px);background:var(--surface,#fff);color:var(--text,#0f172a);border-radius:18px;box-shadow:0 24px 64px rgba(15,23,42,0.28);display:flex;flex-direction:column;overflow:hidden;-webkit-app-region:no-drag;">
        <div id="csModalHdr" style="display:flex;align-items:center;justify-content:space-between;padding:12px 18px;border-bottom:1px solid var(--border,rgba(148,163,184,0.2));gap:10px;background:var(--surface,#fff);cursor:grab;user-select:none;">
          <div style="display:flex;align-items:center;gap:10px;flex:1;">
            <input id="csEditName" class="wb-input" type="text" value="${esc(proj.name)}" style="font-size:15px;font-weight:700;max-width:300px;" />
            <span class="wb-badge info" id="csNodeCountBadge">无限画布 · ${nodes.length} 节点 · ${esc(proj.version || 'v1')}</span>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button type="button" id="csBtnAddNode" class="btn-ghost btn-xs">+ 加节点</button>
            <button type="button" id="csBtnAutoLayout" class="btn-ghost btn-xs">⊞ 自动排版</button>
            <button type="button" id="csBtnSaveProj" class="btn-ghost btn-xs">💾 保存</button>
            <button type="button" id="csBtnRunProj" class="btn-primary btn-xs">▶ 一键串联运行</button>
            <button type="button" id="csBtnMinModal" class="btn-ghost btn-xs" title="缩小到右下角（后台执行不中断）">− 缩小</button>
            <button type="button" id="csBtnCloseModal" class="btn-ghost btn-xs" title="关闭画布 (Esc)">✕ 关闭</button>
          </div>
        </div>
        <div id="csCanvasBoard" style="position:relative;flex:1;overflow:auto;background-color:var(--surface-2,#f8fafc);background-image:radial-gradient(rgba(100,116,139,0.24) 1.2px, transparent 1.2px);background-size:20px 20px;">
          <div id="csCanvasInner" style="position:relative;min-width:1280px;min-height:760px;"></div>
        </div>
      </div>
    `;

    $('csBtnCloseModal')?.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      persist();
      window.AIHUBModalWin?.clearMinimized?.('csCanvasModal');
      modal.remove();
      render();
    });
    $('csBtnMinModal')?.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      persist();
      if (window.AIHUBModalWin?.minimizeElement) {
        window.AIHUBModalWin.minimizeElement(modal, `✨ 画布 · ${proj.name}`);
      } else {
        modal.classList.add('hidden');
      }
    });
    $('csBtnSaveProj')?.addEventListener('click', () => { persist(); toast('✅ 画布工作流已保存'); render(); });
    $('csBtnAutoLayout')?.addEventListener('click', () => {
      nodes.forEach((n, i) => { n.x = 60 + (i % 3) * 320; n.y = 70 + Math.floor(i / 3) * 240; });
      persist(); draw();
    });
    $('csBtnAddNode')?.addEventListener('click', () => {
      const i = nodes.length;
      nodes.push({ key: `n${i + 1}`, kind: 'text', title: `新节点 ${i + 1}`, prompt: '', x: 60 + (i % 3) * 320, y: 70 + Math.floor(i / 3) * 240 });
      persist(); draw();
    });
    $('csBtnRunProj')?.addEventListener('click', async () => {
      persist();
      if (!nodes.length) return toast('请先至少添加 1 个节点');
      for (let i = 0; i < nodes.length; i++) {
        await runSingleNode(i);
        if (i < nodes.length - 1) await new Promise((r) => setTimeout(r, 2000));
      }
      toast(`✅ 工作流「${proj.name}」全部 ${nodes.length} 个节点已串联派发`);
    });

    const draw = () => {
      const museAccts = (window.state?.accounts || []).filter((a) => a.platform === 'muse');
      const badge = $('csNodeCountBadge');
      if (badge) badge.textContent = `无限画布 · ${nodes.length} 节点 · ${proj.version || 'v1'}`;
      const inner = modal.querySelector('#csCanvasInner');
      if (!inner) return;
      inner.innerHTML = `
        <svg id="csWireSvg" style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible;"></svg>
        ${nodes.length ? nodes.map((n, i) => `
          <div class="cs-dag-node" data-cs-node="${i}" style="position:absolute;left:${n.x}px;top:${n.y}px;width:260px;background:var(--surface,#fff);border:1.5px solid ${n.status === 'running' ? '#f59e0b' : (n.status === 'done' ? '#10b981' : 'rgba(148,163,184,0.34)')};border-radius:14px;box-shadow:0 8px 22px rgba(15,23,42,0.08);overflow:hidden;">
            <div class="cs-dag-hdr" data-cs-drag="${i}" style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:8px 10px;background:var(--surface-2,rgba(148,163,184,0.08));cursor:grab;user-select:none;">
              <div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1;">
                <span class="wb-badge muted" style="font-size:10px;">${i + 1}</span>
                <span>${kindIcon[n.kind] || '⚡'}</span>
                <input type="text" data-cs-title="${i}" value="${esc(n.title)}" style="border:none;background:transparent;font-weight:700;font-size:12.5px;color:var(--text,#0f172a);width:100%;outline:none;" />
              </div>
              <button type="button" class="wb-room-del" data-cs-delnode="${i}" title="删除节点">✕</button>
            </div>
            <div style="padding:10px;display:flex;flex-direction:column;gap:8px;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                <select class="wb-select" data-cs-kind="${i}" style="padding:2px 6px;font-size:11px;">
                  ${Object.entries(kindLabel).map(([k, l]) => `<option value="${k}" ${n.kind === k ? 'selected' : ''}>${l}</option>`).join('')}
                </select>
                <span class="wb-badge ${n.status === 'done' ? 'ok' : (n.status === 'running' ? 'warn' : 'muted')}" style="font-size:10.5px;">${n.status === 'done' ? `✅ ${n.lastRunAt || '已派发'}` : (n.status === 'running' ? '⏳ 执行中' : '待执行')}</span>
              </div>
              <textarea class="wb-textarea" data-cs-prompt="${i}" rows="3" style="width:100%;font-size:12px;resize:vertical;" placeholder="输入该节点指令...">${esc(n.prompt || '')}</textarea>
              <div style="display:flex;align-items:center;gap:6px;">
                <select class="wb-select" data-cs-acct="${i}" title="选择负责该节点的 Muse 账号" style="flex:1;padding:3px 6px;font-size:11px;">
                  <option value="auto" ${(!n.accountId || n.accountId === 'auto') ? 'selected' : ''}>🤖 自动轮询分工</option>
                  ${museAccts.map((a) => `<option value="${esc(a.id)}" ${n.accountId === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
                </select>
                <button type="button" class="btn-primary btn-xs" data-cs-runnode="${i}" style="padding:3px 10px;font-size:11px;flex-shrink:0;">▶ 运行</button>
              </div>
            </div>
            <div style="position:absolute;left:-5px;top:77px;width:10px;height:10px;border-radius:50%;background:#fff;border:2px solid #3b82f6;"></div>
            <div style="position:absolute;right:-5px;top:77px;width:10px;height:10px;border-radius:50%;background:#3b82f6;border:2px solid #fff;"></div>
          </div>
        `).join('') : '<div class="wb-empty" style="padding-top:160px;">当前为空白画布，点击右上角「+ 加节点」开始编排 DAG 节点工作流</div>'}
      `;
      drawWires();

      inner.querySelectorAll('[data-cs-title]').forEach((el) => el.addEventListener('input', () => { nodes[Number(el.dataset.csTitle)].title = el.value; }));
      inner.querySelectorAll('[data-cs-kind]').forEach((el) => el.addEventListener('change', () => { nodes[Number(el.dataset.csKind)].kind = el.value; persist(); draw(); }));
      inner.querySelectorAll('[data-cs-acct]').forEach((el) => el.addEventListener('change', () => { nodes[Number(el.dataset.csAcct)].accountId = el.value; persist(); }));
      inner.querySelectorAll('[data-cs-prompt]').forEach((el) => el.addEventListener('input', () => { nodes[Number(el.dataset.csPrompt)].prompt = el.value; }));
      inner.querySelectorAll('[data-cs-delnode]').forEach((el) => el.addEventListener('click', () => { nodes.splice(Number(el.dataset.csDelnode), 1); persist(); draw(); }));
      inner.querySelectorAll('[data-cs-runnode]').forEach((el) => el.addEventListener('click', () => runSingleNode(Number(el.dataset.csRunnode))));

      // Drag any DAG node freely across the dotted canvas while SVG wires follow live!
      inner.querySelectorAll('[data-cs-drag]').forEach((hdr) => {
        hdr.addEventListener('mousedown', (ev) => {
          if (ev.target.closest('input, button, select')) return;
          ev.preventDefault();
          const idx = Number(hdr.dataset.csDrag);
          const n = nodes[idx];
          const card = inner.querySelector(`.cs-dag-node[data-cs-node="${idx}"]`);
          const sx = ev.clientX, sy = ev.clientY, ox = n.x, oy = n.y;
          hdr.style.cursor = 'grabbing';
          const onMove = (e) => {
            n.x = Math.max(12, ox + (e.clientX - sx));
            n.y = Math.max(12, oy + (e.clientY - sy));
            if (card) { card.style.left = `${n.x}px`; card.style.top = `${n.y}px`; }
            drawWires();
          };
          const onUp = () => {
            hdr.style.cursor = 'grab';
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
            persist();
          };
          window.addEventListener('mousemove', onMove);
          window.addEventListener('mouseup', onUp);
        });
      });
    };
    draw();
  }

  function render() {
    const root = $('wbViewCreative');
    if (!root) return;
    const projects = loadProjects();
    const accts = window.state?.accounts || [];
    const museCnt = accts.filter((a) => a.platform === 'muse').length;
    const onlineCnt = accts.filter((a) => a.platform === 'muse' && a.lastIp).length;
    const latest = projects[0];

    const navItems = [
      ['apps', '我的应用'],
      ['projects', '最近项目'],
      ['caps', '能力池'],
      ['assets', '素材库'],
      ['tasks', '任务中心'],
    ];

    let bodyHtml = '';
    if (cs.tab === 'apps') {
      bodyHtml = `
        <div class="cs-hdr">
          <div>
            <h1 class="cs-title">创作工作台</h1>
            <p class="cs-sub">统一编排文本创作、多图筛选、图生视频与多端多Agent协作能力（可用 Muse ${onlineCnt}/${museCnt} · 模板 ${Object.keys(TEMPLATES).length} 个）</p>
          </div>
        </div>
        <div class="cs-tpl-bar">
          <button type="button" class="btn-ghost btn-xs cs-pill-btn" data-cs-tpl="blank">+ 新建空白画布</button>
          <button type="button" class="btn-ghost btn-xs cs-pill-btn" data-cs-tpl="short">+ 短片模板</button>
          <button type="button" class="btn-ghost btn-xs cs-pill-btn" data-cs-tpl="i2v">+ 图生视频模板</button>
          <button type="button" class="btn-primary btn-xs cs-pill-btn" data-cs-tpl="vertical30">+ 30s 竖屏多镜头模板</button>
        </div>
        <div class="cs-hero-grid">
          <div class="cs-hero-card">
            <div class="cs-hero-top">
              <strong>无限画布工作流</strong>
              <span class="wb-badge info">Pro 工作台</span>
            </div>
            <p class="cs-hero-desc">以节点 DAG 编排脚本扩写、并发候选出图、并排选图确认与图生视频合成，支持一键串联派发至 Muse 协议通道。</p>
            <div class="cs-hero-btns">
              ${latest ? `<button type="button" class="btn-primary btn-xs" data-cs-open="${esc(latest.id)}">继续：${esc(latest.name)}</button>` : ''}
              <button type="button" class="btn-ghost btn-xs" data-cs-tpl="short">新建短片项目</button>
              <button type="button" class="btn-ghost btn-xs" data-cs-tpl="vertical30">30s 竖屏多镜头</button>
            </div>
          </div>
          <div class="cs-hero-card">
            <div class="cs-hero-top">
              <strong>多屏协同工作台</strong>
              <span class="wb-badge ok">分屏协同</span>
            </div>
            <p class="cs-hero-desc">同屏并行操作多个 AI Agent（协议/网页）、群聊接力与社交指纹账号，适合实时人工对话、接管浏览与对比测试。</p>
            <div class="cs-hero-btns">
              <button type="button" class="btn-primary btn-xs" id="csBtnOpenMulti">打开多屏工作台</button>
            </div>
          </div>
        </div>
        <div class="cs-sec-hdr">
          <strong>最近画布项目 (${projects.length})</strong>
          <button type="button" class="btn-ghost btn-xs" data-cs-tab="projects">查看全部</button>
        </div>
        <div class="cs-proj-grid">
          ${projects.slice(0, 6).map((p) => `
            <div class="cs-proj-card">
              <div class="cs-proj-top">
                <strong>${esc(p.name)}</strong>
                <span class="wb-badge muted">${esc(p.version || 'v1')}</span>
              </div>
              <div class="cs-proj-meta">${(p.nodes || []).length} 个节点 · 更新于 ${esc(p.updatedAt || '刚刚')}</div>
              <div class="cs-proj-actions">
                <button type="button" class="btn-primary btn-xs" data-cs-open="${esc(p.id)}">打开画布</button>
                <button type="button" class="btn-ghost btn-xs" data-cs-del="${esc(p.id)}">删除</button>
              </div>
            </div>
          `).join('')}
        </div>
      `;
    } else if (cs.tab === 'projects') {
      bodyHtml = `
        <div class="cs-hdr"><div><h1 class="cs-title">最近项目 (${projects.length})</h1><p class="cs-sub">全部本地画布工作流，点击即可编辑节点或串联运行</p></div>
          <button type="button" class="btn-primary btn-xs" data-cs-tpl="blank">+ 新建画布</button>
        </div>
        <div class="cs-proj-grid">
          ${projects.map((p) => `
            <div class="cs-proj-card">
              <div class="cs-proj-top"><strong>${esc(p.name)}</strong><span class="wb-badge muted">${esc(p.version || 'v1')}</span></div>
              <div class="cs-proj-meta">${(p.nodes || []).length} 个节点 · 更新于 ${esc(p.updatedAt || '刚刚')}</div>
              <div class="cs-proj-actions">
                <button type="button" class="btn-primary btn-xs" data-cs-open="${esc(p.id)}">打开画布</button>
                <button type="button" class="btn-ghost btn-xs" data-cs-del="${esc(p.id)}">删除</button>
              </div>
            </div>
          `).join('')}
        </div>
      `;
    } else if (cs.tab === 'caps') {
      bodyHtml = `<div class="cs-hdr"><div><h1 class="cs-title">能力池</h1><p class="cs-sub">已接入的文本 / 生图 / 图生视频能力节点</p></div></div>
        <div class="cs-proj-grid">
          <div class="cs-proj-card"><strong>📝 文本扩写 & 分镜</strong><div class="cs-proj-meta">驱动：Muse 协议直连 · 支持批量发号</div></div>
          <div class="cs-proj-card"><strong>🎨 AI 文生图 / 首帧图</strong><div class="cs-proj-meta">驱动：Muse 图像引擎 · 自动转 PNG 下载</div></div>
          <div class="cs-proj-card"><strong>🎬 图生视频</strong><div class="cs-proj-meta">驱动：Muse 视频队列 · 多账号并行轮询</div></div>
        </div>`;
    } else if (cs.tab === 'assets') {
      bodyHtml = `<div class="cs-hdr"><div><h1 class="cs-title">素材库</h1><p class="cs-sub">在协议对话或网页版右键保存的图片与视频会自动写入系统「下载」目录</p></div>
        <button type="button" class="btn-primary btn-xs" id="csBtnOpenDownloads">📂 打开下载目录</button></div>`;
    } else {
      bodyHtml = `<div class="cs-hdr"><div><h1 class="cs-title">任务中心</h1><p class="cs-sub">查看与管理批量工作流执行状态</p></div>
        <button type="button" class="btn-primary btn-xs" id="csBtnGoBatches">前往批次任务</button></div>`;
    }

    root.innerHTML = `
      <div class="cs-shell">
        <aside class="cs-side">
          <div class="cs-side-title">创作工作台</div>
          ${navItems.map(([k, label]) => `<button type="button" class="cs-side-item ${cs.tab === k ? 'is-active' : ''}" data-cs-tab="${k}">${label}</button>`).join('')}
        </aside>
        <section class="cs-main">${bodyHtml}</section>
      </div>
    `;

    root.querySelectorAll('[data-cs-tab]').forEach((b) => b.addEventListener('click', () => { cs.tab = b.dataset.csTab; render(); }));
    root.querySelectorAll('[data-cs-tpl]').forEach((b) => b.addEventListener('click', () => createFromTemplate(b.dataset.csTpl)));
    root.querySelectorAll('[data-cs-open]').forEach((b) => b.addEventListener('click', () => {
      const proj = loadProjects().find((p) => p.id === b.dataset.csOpen);
      if (proj) openCanvasEditor(proj);
    }));
    root.querySelectorAll('[data-cs-del]').forEach((b) => b.addEventListener('click', () => {
      const list = loadProjects().filter((p) => p.id !== b.dataset.csDel);
      saveProjects(list);
      toast('已删除项目');
      render();
    }));
    $('csBtnOpenMulti')?.addEventListener('click', () => document.querySelector('.studio-nav-btn[data-wb-view="workspace"]')?.click());
    $('csBtnGoBatches')?.addEventListener('click', () => document.querySelector('.studio-nav-btn[data-wb-view="batches"]')?.click());
    $('csBtnOpenDownloads')?.addEventListener('click', () => window.musehub?.openLocalSkillsDir?.());
  }

  window.AIHUBCreativeStudio = { render, openCanvasEditor, createFromTemplate };
})();
