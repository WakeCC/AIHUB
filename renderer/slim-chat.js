(function initSlimCommanderChat() {
  const GROUPS_KEY = 'aihub_contacts_groups_v1';
  const MSGS_KEY = 'aihub_contacts_msgs_v1';

  const esc = (s) => String(s || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const toast = (m) => (typeof window.showToast === 'function' ? window.showToast(m) : null);

  let hostEl = null;
  let subTab = 'chat'; // 'chat' | 'contacts'
  let groups = [];
  let msgsByGroup = {};
  let activeGroupId = '';
  let mentionIds = new Set();
  let chatMode = 'commander'; // 'commander' | 'parallel' | 'relay'
  let museList = [];

  function sortMuse(list) {
    return (list || []).slice().sort((a, b) => {
      if (Boolean(a.isMaster) !== Boolean(b.isMaster)) return a.isMaster ? -1 : 1;
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true, sensitivity: 'base' });
    });
  }

  function loadData() {
    try {
      const g = JSON.parse(localStorage.getItem(GROUPS_KEY) || 'null');
      if (Array.isArray(g) && g.length) groups = g;
    } catch {}
    try {
      const m = JSON.parse(localStorage.getItem(MSGS_KEY) || 'null');
      if (m && typeof m === 'object') msgsByGroup = m;
    } catch {}
  }

  function saveData() {
    try {
      localStorage.setItem(GROUPS_KEY, JSON.stringify(groups));
      localStorage.setItem(MSGS_KEY, JSON.stringify(msgsByGroup));
    } catch {}
  }

  async function syncAccounts() {
    try {
      const st = await window.musehub?.getState?.();
      museList = sortMuse((st?.accounts || []).filter((a) => a.platform === 'muse'));
    } catch {
      museList = [];
    }
    if (!groups.length) {
      const ids = museList.slice(0, 5).map((a) => a.id);
      groups = [
        { id: 'grp_cmd', name: '指挥官总控项目组', memberIds: ids, roles: {}, createdAt: Date.now() },
        { id: 'grp_video', name: '无限画布短剧项目组', memberIds: ids.slice(0, 3), roles: {}, createdAt: Date.now() },
      ];
      saveData();
    }
    const orderMap = new Map(museList.map((a, i) => [a.id, i]));
    groups.forEach((g) => {
      if (!g.roles) g.roles = {};
      g.memberIds = (g.memberIds || []).slice().sort((x, y) => (orderMap.get(x) ?? 9999) - (orderMap.get(y) ?? 9999));
    });
    if (!activeGroupId || !groups.some((g) => g.id === activeGroupId)) activeGroupId = groups[0]?.id || '';
  }

  const getGrp = () => groups.find((g) => g.id === activeGroupId) || groups[0] || null;
  const getAcct = (id) => museList.find((a) => a.id === id) || null;

  function extractMedia(txt, res) {
    const imgs = new Set(Array.isArray(res?.images) ? res.images : []);
    const vids = new Set(Array.isArray(res?.videos) ? res.videos : []);
    const re = /https?:\/\/[^\s"'<>)\]]+/gi;
    let m;
    while ((m = re.exec(String(txt || ''))) !== null) {
      const u = m[0];
      if (/\.(mp4|webm|mov)(\?|$)/i.test(u)) vids.add(u);
      else if (/\.(png|jpe?g|webp|gif)(\?|$)/i.test(u)) imgs.add(u);
    }
    return { imgs: Array.from(imgs), vids: Array.from(vids) };
  }

  function pushMsg(gid, msg) {
    if (!msgsByGroup[gid]) msgsByGroup[gid] = [];
    msgsByGroup[gid].push(msg);
    if (msgsByGroup[gid].length > 200) msgsByGroup[gid] = msgsByGroup[gid].slice(-200);
    saveData();
    render();
  }

  async function askMuse(grp, acctId, promptText, badgeRole = '') {
    const acct = getAcct(acctId);
    const name = acct?.name || acctId;
    const role = badgeRole || grp.roles?.[acctId] || '';
    const fullPrompt = role ? `【角色分工：${role}】\n\n${promptText}` : promptText;
    const mid = 'm_' + acctId + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
    pushMsg(grp.id, {
      id: mid,
      role: 'bot',
      acctId,
      senderName: name,
      roleLabel: role ? role.split('：')[0] : '执行专员',
      avatar: acct?.avatar || '../assets/jolly/Jolly-主图.jpg',
      text: '⚡ 正在通过原生协议执行中...',
      imgs: [],
      vids: [],
      ts: Date.now(),
    });
    try {
      const setItem = (patch) => {
        const item = (msgsByGroup[grp.id] || []).find((x) => x.id === mid);
        if (item) { Object.assign(item, patch); saveData(); render(); }
      };
      // 记录发送前的最后一条 Muse 回复作为基线，用于识别新回复
      let baseBot = '';
      try {
        const h0 = await window.musehub?.museNoiseHistory?.({ accountId: acctId, limit: 6 });
        const bots0 = (h0?.messages || []).filter((m) => m.role === 'bot' && (m.text || '').trim());
        baseBot = bots0.length ? bots0[bots0.length - 1].text : '';
      } catch {}
      const res = await window.musehub.museNoiseSend({ accountId: acctId, text: fullPrompt });
      if (!res?.ok) {
        setItem({ text: `执行失败：${res?.error || '请确认该号已登录'}` });
        return '';
      }
      setItem({ text: '📨 已送达 Muse，等待回复...' });
      let reply = '';
      let media = { imgs: [], vids: [] };
      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
          const h = await window.musehub?.museNoiseHistory?.({ accountId: acctId, limit: 6 });
          const bots = (h?.messages || []).filter((m) => m.role === 'bot' && (m.text || '').trim());
          const last = bots.length ? bots[bots.length - 1] : null;
          if (last && last.text !== baseBot) {
            reply = last.text;
            media = extractMedia(reply, last);
            break;
          }
        } catch {}
      }
      const txt = reply || '（已发送，Muse 仍在生成，稍后重新进入群聊查看）';
      const item = (msgsByGroup[grp.id] || []).find((x) => x.id === mid);
      if (item) {
        item.text = txt;
        item.imgs = media.imgs;
        item.vids = media.vids;
        saveData();
        render();
      }
      return reply;
    } catch (e) {
      const item = (msgsByGroup[grp.id] || []).find((x) => x.id === mid);
      if (item) { item.text = `通信异常：${e?.message || e}`; saveData(); render(); }
      return '';
    }
  }

  async function askCustomApiBrain(agent, promptText) {
    if (!agent?.apiBase || !agent?.apiKey) return null;
    const endpoint = agent.apiBase.replace(/\/+$/, '') + '/chat/completions';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${agent.apiKey}` },
      body: JSON.stringify({
        model: agent.apiModel || 'gpt-4o-mini',
        messages: [
          { role: 'system', content: agent.systemPrompt || '你是 AIHUB 总指挥官。请将用户需求拆解为清晰的可执行子任务（每行一个独立任务，不要多余编号废话）。' },
          { role: 'user', content: promptText },
        ],
      }),
    });
    const data = await res.json();
    return data?.choices?.[0]?.message?.content || '';
  }

  // 真正把消息交给 Antigravity 桌面端（经 electron/antigravityBridge.js → agentapi → 会话 DB 取回复）
  async function askAntigravityBrain(grp, brain, promptText) {
    const convoKey = 'aihub_agy_convo_v1';
    let map = {};
    try { map = JSON.parse(localStorage.getItem(convoKey) || '{}') || {}; } catch {}
    const mapKey = `${grp.id}::${brain.uid || brain.id || 'antigravity'}`;
    const mid = 'agy_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
    pushMsg(grp.id, {
      id: mid,
      role: 'bot',
      acctId: 'antigravity',
      senderName: brain.name || 'Antigravity',
      roleLabel: '总负责人',
      avatar: '../assets/icon.png',
      text: '⚡ 已把消息交给 Antigravity（反重力桌面端），等待回复...',
      imgs: [],
      vids: [],
      ts: Date.now(),
    });
    try {
      const r = await window.musehub?.agyAgentChat?.({ conversationId: map[mapKey] || '', prompt: promptText, waitMs: 150000 });
      const item = (msgsByGroup[grp.id] || []).find((x) => x.id === mid);
      if (!r || !r.ok) {
        const err = r?.error || '未知错误';
        if (item) { item.text = `⚠️ 反重力桥接失败：${err}`; saveData(); render(); }
        return { ok: false, error: err };
      }
      if (r.conversationId) {
        map[mapKey] = r.conversationId;
        try { localStorage.setItem(convoKey, JSON.stringify(map)); } catch {}
      }
      const media = extractMedia(r.reply || '', r);
      if (item) {
        item.text = r.reply || '（Antigravity 已响应）';
        item.convoId = r.conversationId || '';
        item.imgs = media.imgs;
        item.vids = media.vids;
        saveData();
        render();
      }
      return { ok: true, reply: r.reply || '' };
    } catch (e) {
      const item = (msgsByGroup[grp.id] || []).find((x) => x.id === mid);
      if (item) { item.text = `⚠️ 反重力桥接异常：${e?.message || e}`; saveData(); render(); }
      return { ok: false, error: e?.message || String(e) };
    }
  }

  async function handleSend() {
    const inp = hostEl?.querySelector('#slChatInput');
    const text = (inp?.value || '').trim();
    const grp = getGrp();
    if (!text || !grp) return;
    inp.value = '';

    const targets = mentionIds.size ? grp.memberIds.filter((id) => mentionIds.has(id)) : grp.memberIds.slice();
    if (!targets.length) return toast('请先点击「+ 成员」把 Muse 加入项目组');

    const brain = window.AIHUBSlim?.getActiveBrain?.() || { name: 'Antigravity 指挥官', kind: 'desktop' };
    pushMsg(grp.id, {
      id: 'me_' + Date.now(),
      role: 'me',
      senderName: '我',
      roleLabel: chatMode === 'commander' ? `交由 ${brain.name}` : (chatMode === 'relay' ? '顺序接力' : '并发群发'),
      text,
      ts: Date.now(),
    });

    if (chatMode === 'commander') {
      // 1. If text already has multiple lines, auto-split 1-to-1 with anti-collision ledger!
      const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (lines.length > 1) {
        pushMsg(grp.id, {
          id: 'cmd_' + Date.now(),
          role: 'bot',
          senderName: `${brain.name}`,
          roleLabel: '总负责人',
          avatar: '../assets/icon.png',
          text: `⚡ 已识别 ${lines.length} 条独立子任务，正在按防撞车规则一对一拆单派发给 ${Math.min(lines.length, targets.length)} 个 Muse 专员...`,
          ts: Date.now(),
        });
        await Promise.allSettled(lines.map((line, idx) => {
          const aid = targets[idx % targets.length];
          window.musehub?.addTask?.({ topic: line.slice(0, 80), assignee: getAcct(aid)?.name || aid, status: 'doing' }).catch?.(() => {});
          return askMuse(grp, aid, line);
        }));
        return;
      }
      // 2. Single goal -> ask API Brain or Master Muse to plan & dispatch
      if (brain.kind === 'api' && brain.apiKey) {
        const planTxt = await askCustomApiBrain(brain, `请把以下总任务拆解成 ${Math.min(3, targets.length)} 条可直接发给视频/内容专员执行的指令（每行一条）：\n${text}`).catch(() => '');
        if (planTxt) {
          pushMsg(grp.id, { id: 'br_' + Date.now(), role: 'bot', senderName: brain.name, roleLabel: '总负责人', avatar: '../assets/icon.png', text: `🧠 大脑拆单方案：\n${planTxt}`, ts: Date.now() });
          const subLines = planTxt.split(/\r?\n/).map((s) => s.replace(/^\d+[\.\、\)\s]+/, '').trim()).filter(Boolean).slice(0, targets.length);
          await Promise.allSettled(subLines.map((sl, i) => askMuse(grp, targets[i % targets.length], sl)));
          return;
        }
      }
      // 2.5 桌面大脑 Antigravity：直接桥接到反重力桌面端对话（真·把反重力接进群聊）
      const brainTag = `${brain.uid || ''} ${brain.id || ''} ${brain.name || ''}`;
      const isAgyBrain = brain.kind === 'desktop' && /antigravity|反重力/i.test(brainTag);
      if (isAgyBrain && typeof window.musehub?.agyAgentChat === 'function') {
        const r = await askAntigravityBrain(grp, brain, text);
        if (r.ok) return;
        toast(`Antigravity 桥接失败：${r.error}，已回退 Muse 主控`);
      }
      // Fallback: Master Muse acts as commander or handoff notice for Antigravity MCP
      const master = museList.find((a) => a.isMaster) || museList[0];
      if (master) {
        await askMuse(grp, master.id, text, '总负责人');
      }
    } else if (chatMode === 'relay' && targets.length > 1) {
      let ctx = `【原始需求】\n${text}`;
      for (let i = 0; i < targets.length; i++) {
        const out = await askMuse(grp, targets[i], i === 0 ? text : `${ctx}\n\n请基于上一棒结果继续深化/审片：`);
        if (out) ctx += `\n\n【第 ${i + 1} 棒产出】\n${out.slice(0, 1500)}`;
      }
    } else {
      await Promise.allSettled(targets.map((aid) => askMuse(grp, aid, text)));
    }
  }

  function openGroupModal(isNew = false) {
    loadData();
    if (typeof window.AIHUBOpenContactsChat === 'function') {
      // Reuse full-featured natural-sorted member & role picker from contacts-chat or inline light picker
    }
    const grp = isNew ? null : getGrp();
    const sel = new Set(grp ? grp.memberIds : museList.slice(0, 5).map((a) => a.id));
    const roles = Object.assign({}, grp?.roles || {});
    const modal = document.createElement('div');
    modal.style.cssText = 'position:fixed;inset:0;z-index:9900;background:rgba(0,0,0,0.62);display:flex;align-items:center;justify-content:center;padding:20px;';
    window.musehub?.hideAllWindowSlots?.();
    modal.innerHTML = `
      <div style="width:480px;max-width:94vw;max-height:80vh;background:var(--sl-panel,#131824);color:var(--sl-text,#fff);border:1px solid var(--sl-border);border-radius:14px;padding:16px;display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>${isNew ? '➕ 新建项目群（按 Muse 编号顺序）' : `👥 管理成员与分工 · ${esc(grp?.name)}`}</strong>
          <button type="button" class="sl-pill-btn" data-m-close>✕</button>
        </div>
        <input id="slGmName" value="${esc(isNew ? `新项目组 ${groups.length + 1}` : grp?.name)}" placeholder="项目群名称" class="sl-search" style="height:34px;" />
        <div style="display:flex;gap:6px;">
          <button type="button" class="sl-pill-btn" id="slGmAll">全选 (${museList.length})</button>
          <button type="button" class="sl-pill-btn" id="slGmTop5">前 5 号</button>
          <button type="button" class="sl-pill-btn" id="slGmClear">清空</button>
        </div>
        <div id="slGmList" style="flex:1;overflow-y:auto;max-height:44vh;display:flex;flex-direction:column;gap:5px;"></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          ${!isNew && groups.length > 1 ? '<button type="button" class="sl-pill-btn" id="slGmDel" style="color:#f87171;margin-right:auto;">🗑 删除项目群</button>' : ''}
          <button type="button" class="sl-pill-btn" data-m-close>取消</button>
          <button type="button" class="sl-send-btn" id="slGmSave" style="height:32px;">保存</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    const close = () => { modal.remove(); window.AIHUBSlim?.syncDockedWindows?.(); };
    const drawList = () => {
      const box = modal.querySelector('#slGmList');
      box.innerHTML = museList.map((a, i) => `
        <div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;background:var(--sl-card);">
          <label style="display:flex;align-items:center;gap:7px;flex:1;min-width:0;cursor:pointer;font-size:12.5px;font-weight:700;">
            <input type="checkbox" data-id="${esc(a.id)}" ${sel.has(a.id) ? 'checked' : ''} />
            <span style="color:var(--sl-muted);font-size:11px;width:20px;">${i + 1}.</span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(a.name)}${a.isMaster ? ' ★' : ''}</span>
          </label>
          <input data-role="${esc(a.id)}" value="${esc(roles[a.id] || '')}" placeholder="角色分工(选填)" class="sl-search" style="width:140px;height:25px;font-size:11px;" />
        </div>
      `).join('');
      box.querySelectorAll('[data-id]').forEach((cb) => cb.addEventListener('change', () => cb.checked ? sel.add(cb.dataset.id) : sel.delete(cb.dataset.id)));
      box.querySelectorAll('[data-role]').forEach((inp) => inp.addEventListener('input', () => { roles[inp.dataset.role] = inp.value.trim(); }));
    };
    drawList();
    modal.querySelectorAll('[data-m-close]').forEach((b) => b.addEventListener('click', close));
    modal.querySelector('#slGmAll')?.addEventListener('click', () => { museList.forEach((a) => sel.add(a.id)); drawList(); });
    modal.querySelector('#slGmTop5')?.addEventListener('click', () => { sel.clear(); museList.slice(0, 5).forEach((a) => sel.add(a.id)); drawList(); });
    modal.querySelector('#slGmClear')?.addEventListener('click', () => { sel.clear(); drawList(); });
    modal.querySelector('#slGmDel')?.addEventListener('click', () => {
      groups = groups.filter((g) => g.id !== grp.id);
      activeGroupId = groups[0]?.id || '';
      saveData(); close(); render();
    });
    modal.querySelector('#slGmSave')?.addEventListener('click', () => {
      const ordered = museList.filter((a) => sel.has(a.id)).map((a) => a.id);
      if (!ordered.length) return toast('请至少选 1 个成员');
      const nm = modal.querySelector('#slGmName').value.trim() || '未命名项目组';
      if (isNew) { const ng = { id: 'grp_' + Date.now(), name: nm, memberIds: ordered, roles, createdAt: Date.now() }; groups.unshift(ng); activeGroupId = ng.id; }
      else if (grp) { grp.name = nm; grp.memberIds = ordered; grp.roles = roles; }
      saveData(); close(); render();
    });
  }

  function render() {
    if (!hostEl) return;
    const grp = getGrp();
    const msgs = (grp && msgsByGroup[grp.id]) || [];
    const brain = window.AIHUBSlim?.getActiveBrain?.() || { name: 'Antigravity' };

    hostEl.innerHTML = `
      <div class="sl-chat-wrap">
        <aside class="sl-chat-rail">
          <div class="sl-logo" style="margin-bottom:4px;">A</div>
          <button type="button" class="sl-crail-btn ${subTab === 'chat' ? 'is-active' : ''}" data-crail="chat"><span>💬</span>消息</button>
          <button type="button" class="sl-crail-btn ${subTab === 'contacts' ? 'is-active' : ''}" data-crail="contacts"><span>👥</span>通讯录</button>
          <button type="button" class="sl-crail-btn" data-crail="canvas"><span>🎨</span>画布</button>
          <button type="button" class="sl-crail-btn" data-crail="proxy"><span>🌐</span>代理</button>
          <button type="button" class="sl-crail-btn" data-crail="skills"><span>🧩</span>技能</button>
          <button type="button" class="sl-crail-btn" data-crail="settings" style="margin-top:auto;"><span>⚙️</span>设置</button>
        </aside>
        <div class="sl-chat-main">
          <div class="sl-proj-tabs">
            <span style="font-size:11px;font-weight:800;color:var(--sl-muted);flex-shrink:0;">☰ 全部群 (${groups.length})</span>
            <button type="button" class="sl-ptab is-add" id="slBtnNewGrp">+ 建群</button>
            ${groups.map((g) => `<button type="button" class="sl-ptab ${g.id === grp?.id ? 'is-active' : ''}" data-grp-tab="${esc(g.id)}">📁 ${esc(g.name)}</button>`).join('')}
          </div>
          ${subTab === 'contacts' ? `
            <div class="sl-msgs">
              <div style="font-size:13px;font-weight:800;margin-bottom:4px;">👥 通讯录 · 全部 Muse 专员（严格按编号顺序 1~${museList.length}）</div>
              ${museList.map((a, idx) => `
                <div class="sl-acct-item" data-contact-pick="${esc(a.id)}">
                  <span style="font-size:11px;color:var(--sl-muted);width:22px;">${idx + 1}.</span>
                  <img class="sl-av" src="${esc(a.avatar || '../assets/jolly/Jolly-主图.jpg')}" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" />
                  <div class="sl-acct-info">
                    <div class="sl-acct-r1"><span>${esc(a.name)}${a.isMaster ? ' ★' : ''}</span><span style="color:#34d399;font-size:11px;">${esc(a.quotaPct || '可用 100%')}</span></div>
                    <div class="sl-acct-r2"><span>地区: ${esc(a.lastRegion || '独立节点')}</span><span>${esc(a.quotaRemainText || '点击拉入当前群并 @TA')}</span></div>
                  </div>
                </div>
              `).join('')}
            </div>
          ` : `
            <div class="sl-chat-hdr">
              <div style="display:flex;align-items:center;gap:8px;">
                <strong style="font-size:14px;">${esc(grp?.name || '项目组')}</strong>
                <button type="button" class="sl-pill-btn" id="slBtnMembers" style="height:22px;font-size:11px;">👥 ${grp?.memberIds?.length || 0} 成员/分工</button>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="sl-action-pill purple" id="slGoCanvas">🎨 无限画布</button>
                <button type="button" class="sl-action-pill green" id="slGoPatrol">🎬 视频巡检</button>
                <button type="button" class="sl-action-pill amber" id="slGoLedger">👁 防撞车台账</button>
              </div>
            </div>
            <div class="sl-msgs" id="slMsgScroll">
              ${!msgs.length ? `<div style="margin:auto;text-align:center;color:var(--sl-muted);font-size:12.5px;line-height:1.8;">当前大脑指挥官：<strong style="color:#60a5fa;">${esc(brain.name)}</strong><br/>直接发总需求或多行选题，自动防撞车拆单给群内 Muse 并在此实时汇总视频与成片</div>` : msgs.map((m) => `
                <div class="sl-msg-card ${m.role === 'me' ? 'is-me' : ''}">
                  <div class="sl-msg-hdr">
                    <span>${esc(m.senderName)}</span>
                    ${m.roleLabel ? `<span class="sl-role-tag">${esc(m.roleLabel)}</span>` : ''}
                    <span style="margin-left:auto;color:var(--sl-muted);font-weight:400;font-size:10.5px;">${new Date(m.ts).toLocaleTimeString()}</span>
                  </div>
                  <div class="sl-msg-body">${esc(m.text)}</div>
                  ${(m.imgs || []).map((u) => `<div style="margin-top:6px;"><img src="${esc(u)}" style="max-width:260px;border-radius:9px;" /></div>`).join('')}
                  ${(m.vids || []).map((u) => `<div style="margin-top:6px;"><video src="${esc(u)}" controls playsinline style="max-width:100%;max-height:240px;border-radius:10px;background:#000;"></video></div>`).join('')}
                  <div class="sl-msg-ftr">
                    <button type="button" data-m-copy="${esc(m.id)}">📋 复制</button>
                    ${(m.vids?.length || m.imgs?.length) ? `<button type="button" data-m-save="${esc((m.vids?.[0] || m.imgs?.[0]))}" data-m-acct="${esc(m.acctId || '')}">📂 保存并打开文件夹</button>` : ''}
                    <button type="button" data-m-quote="${esc(m.id)}">↩ 引用回复</button>
                    <button type="button" data-m-note="${esc(m.id)}">⭐ 收藏笔记</button>
                  </div>
                </div>
              `).join('')}
            </div>
            <div class="sl-composer">
              <div class="sl-cmd-bar">
                <button type="button" class="sl-chip is-on" id="slBtnCycleMode">模式：${chatMode === 'commander' ? '⚡ 指挥官拆单' : (chatMode === 'relay' ? '🔄 顺序接力' : '📢 并发群发')} ▾</button>
                <button type="button" class="sl-chip ${mentionIds.size === 0 ? 'is-on' : ''}" data-m-pick="ALL">@全员</button>
                ${(grp?.memberIds || []).map((id) => `<button type="button" class="sl-chip ${mentionIds.has(id) ? 'is-on' : ''}" data-m-pick="${esc(id)}">@${esc(getAcct(id)?.name || id)}</button>`).join('')}
                <button type="button" class="sl-chip" data-tpl="请围绕主题制作 40 秒分段短视频脚本与提示词：">⚡ 40秒分段视频</button>
                <button type="button" class="sl-chip" data-tpl="请对上方方案进行毒舌交叉评审并指出优化点：">⚡ 方案交叉评审</button>
              </div>
              <div class="sl-input-box">
                <textarea id="slChatInput" placeholder="在「${esc(grp?.name || '')}」发消息（支持多行自动拆单 / @点名，Enter 发送）..."></textarea>
                <button type="button" class="sl-send-btn" id="slBtnSend">🚀 发送</button>
              </div>
            </div>
          `}
        </div>
      </div>
    `;

    const sc = hostEl.querySelector('#slMsgScroll');
    if (sc) sc.scrollTop = sc.scrollHeight;

    hostEl.querySelectorAll('[data-crail]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.crail;
      if (k === 'chat' || k === 'contacts') { subTab = k; render(); return; }
      window.musehub?.hideAllWindowSlots?.();
      if (k === 'canvas') window.musehub?.popoutModule?.({ view: 'creative', title: 'AIHUB · 无限画布创作工作台', width: 1200, height: 800 });
      if (k === 'proxy') window.musehub?.popoutModule?.({ view: 'proxypool', title: 'AIHUB · 全局代理池', width: 1120, height: 760 });
      if (k === 'skills') document.getElementById('btnOpenBatchSkills')?.click();
      if (k === 'settings') window.musehub?.popoutModule?.({ view: 'settings', title: 'AIHUB · 设置与数据库备份', width: 1020, height: 740 });
    }));
    hostEl.querySelector('#slBtnNewGrp')?.addEventListener('click', () => openGroupModal(true));
    hostEl.querySelector('#slBtnMembers')?.addEventListener('click', () => openGroupModal(false));
    hostEl.querySelectorAll('[data-grp-tab]').forEach((b) => b.addEventListener('click', () => { activeGroupId = b.dataset.grpTab; mentionIds.clear(); subTab = 'chat'; render(); }));
    hostEl.querySelectorAll('[data-contact-pick]').forEach((el) => el.addEventListener('click', () => {
      const cid = el.dataset.contactPick;
      if (grp && !grp.memberIds.includes(cid)) { grp.memberIds.push(cid); saveData(); }
      mentionIds.clear(); mentionIds.add(cid); subTab = 'chat'; render();
    }));
    hostEl.querySelector('#slGoCanvas')?.addEventListener('click', () => window.musehub?.popoutModule?.({ view: 'creative', title: 'AIHUB · 无限画布创作工作台', width: 1200, height: 800 }));
    hostEl.querySelector('#slGoPatrol')?.addEventListener('click', () => window.musehub?.popoutModule?.({ view: 'batches', title: 'AIHUB · 批次任务与巡检', width: 1100, height: 740 }));
    hostEl.querySelector('#slGoLedger')?.addEventListener('click', () => window.musehub?.popoutModule?.({ view: 'approvals', title: 'AIHUB · 防撞车台账与风控', width: 1100, height: 740 }));
    hostEl.querySelector('#slBtnCycleMode')?.addEventListener('click', () => {
      const order = ['commander', 'parallel', 'relay'];
      chatMode = order[(order.indexOf(chatMode) + 1) % order.length];
      render();
    });
    hostEl.querySelectorAll('[data-m-pick]').forEach((b) => b.addEventListener('click', () => {
      const v = b.dataset.mPick;
      if (v === 'ALL') mentionIds.clear();
      else if (mentionIds.has(v)) mentionIds.delete(v);
      else mentionIds.add(v);
      render();
    }));
    hostEl.querySelectorAll('[data-tpl]').forEach((b) => b.addEventListener('click', () => {
      const inp = hostEl.querySelector('#slChatInput');
      if (inp) { inp.value = b.dataset.tpl + inp.value; inp.focus(); }
    }));
    hostEl.querySelector('#slBtnSend')?.addEventListener('click', handleSend);
    hostEl.querySelector('#slChatInput')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); } });
    hostEl.querySelectorAll('[data-m-copy]').forEach((b) => b.addEventListener('click', () => {
      const m = msgs.find((x) => x.id === b.dataset.mCopy);
      if (m) { navigator.clipboard?.writeText(m.text); toast('✅ 已复制'); }
    }));
    hostEl.querySelectorAll('[data-m-save]').forEach((b) => b.addEventListener('click', async () => {
      const r = await window.musehub?.saveMuseMedia?.({ accountId: b.dataset.mAcct || '', url: b.dataset.mSave, prefix: 'aihub_group' });
      toast(r?.ok ? '✅ 已保存并打开所在文件夹' : '保存失败');
    }));
    hostEl.querySelectorAll('[data-m-quote]').forEach((b) => b.addEventListener('click', () => {
      const m = msgs.find((x) => x.id === b.dataset.mQuote);
      const inp = hostEl.querySelector('#slChatInput');
      if (m && inp) { inp.value = `引用 ${m.senderName}：「${m.text.slice(0, 140)}」\n继续：`; inp.focus(); }
    }));
    hostEl.querySelectorAll('[data-m-note]').forEach((b) => b.addEventListener('click', () => {
      const m = msgs.find((x) => x.id === b.dataset.mNote);
      if (m) {
        const notes = JSON.parse(localStorage.getItem('aihub_global_notebooks_v1') || '[]');
        notes.unshift({ id: 'nb_' + Date.now(), title: `项目群收藏 · ${m.senderName}`, content: m.text, tags: ['项目群'], updatedAt: Date.now() });
        localStorage.setItem('aihub_global_notebooks_v1', JSON.stringify(notes));
        toast('⭐ 已收藏至全局笔记本');
      }
    }));
  }

  window.AIHUBSlimChat = {
    async mount(el) {
      hostEl = el;
      loadData();
      await syncAccounts();
      render();
    },
    async refresh() {
      await syncAccounts();
      render();
    },
  };
})();
