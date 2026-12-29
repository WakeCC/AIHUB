(function initContactsGroupChat() {
  const GROUPS_KEY = 'aihub_contacts_groups_v1';
  const MSGS_KEY = 'aihub_contacts_msgs_v1';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s || '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const toast = (m) => (typeof window.showToast === 'function' ? window.showToast(m) : null);

  let accountsCache = [];
  let groups = [];
  let msgsByGroup = {};
  let activeGroupId = '';
  let mentionIds = new Set();
  let sendMode = 'parallel'; // 'parallel' | 'relay'
  let pendingAttachment = null;
  let modalEl = null;
  let atMenuIdx = 0;
  let atMenuItems = [];

  // Strict natural order: Master first, then Muse-2, Muse-3 ... Muse-10 ... Muse-57
  function sortMuseAccounts(list) {
    return (list || []).slice().sort((a, b) => {
      if (Boolean(a.isMaster) !== Boolean(b.isMaster)) return a.isMaster ? -1 : 1;
      return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true, sensitivity: 'base' });
    });
  }

  function loadStore() {
    try {
      const g = JSON.parse(localStorage.getItem(GROUPS_KEY) || 'null');
      if (Array.isArray(g) && g.length) groups = g;
    } catch {}
    try {
      const m = JSON.parse(localStorage.getItem(MSGS_KEY) || 'null');
      if (m && typeof m === 'object') msgsByGroup = m;
    } catch {}
  }

  function saveStore() {
    try {
      localStorage.setItem(GROUPS_KEY, JSON.stringify(groups));
      localStorage.setItem(MSGS_KEY, JSON.stringify(msgsByGroup));
    } catch {}
  }

  async function refreshAccounts() {
    try {
      const st = await window.musehub?.getState?.();
      accountsCache = sortMuseAccounts((st?.accounts || []).filter((a) => a.platform === 'muse'));
    } catch {
      accountsCache = [];
    }
    if (!groups.length) {
      const defaultMembers = accountsCache.slice(0, 5).map((a) => a.id);
      groups = [{ id: 'grp_default', name: 'Muse 全员协作群', memberIds: defaultMembers, roles: {}, createdAt: Date.now() }];
      saveStore();
    }
    groups.forEach((g) => {
      if (!g.roles || typeof g.roles !== 'object') g.roles = {};
      // Keep group memberIds sorted in natural Muse order
      const orderMap = new Map(accountsCache.map((a, idx) => [a.id, idx]));
      g.memberIds = (g.memberIds || []).slice().sort((x, y) => (orderMap.get(x) ?? 9999) - (orderMap.get(y) ?? 9999));
    });
    if (!activeGroupId || !groups.some((g) => g.id === activeGroupId)) {
      activeGroupId = groups[0]?.id || '';
    }
  }

  const getGroup = (id = activeGroupId) => groups.find((g) => g.id === id) || null;
  const getAcct = (id) => accountsCache.find((a) => a.id === id) || null;

  function ensureStyles() {
    if ($('aihubContactsStyle')) return;
    const st = document.createElement('style');
    st.id = 'aihubContactsStyle';
    st.textContent = `
      #contactsChatOverlay {
        position: fixed; inset: 52px 20px 24px 78px; z-index: 10150;
        background: var(--surface, #faf7f1); color: var(--text, #1c1917);
        border: 1px solid var(--border-strong, rgba(28,25,23,0.14));
        border-radius: 18px; box-shadow: 0 24px 64px rgba(15,23,42,0.24);
        display: flex; flex-direction: column; overflow: hidden;
        -webkit-app-region: no-drag;
      }
      #contactsChatOverlay.hidden, #contactsChatOverlay.is-mw-minimized {
        display: none !important;
      }
      #contactsChatOverlay.is-cc-maximized {
        inset: 44px 6px 6px 6px !important;
        width: auto !important; height: auto !important;
        transform: none !important;
      }
      #contactsChatOverlay.is-popout-full {
        inset: 0 !important; border-radius: 0 !important; border: none !important; box-shadow: none !important;
      }
      .cc-topbar {
        height: 44px; flex-shrink: 0; padding: 0 14px;
        display: flex; align-items: center; justify-content: space-between;
        background: var(--surface-2, #f3efe6); border-bottom: 1px solid var(--hairline, rgba(28,25,23,0.08));
        cursor: grab; user-select: none;
      }
      .cc-topbar:active { cursor: grabbing; }
      .cc-topbar .cc-win-btn {
        width: 30px; height: 28px; border-radius: 8px;
        border: 1px solid var(--border, rgba(28,25,23,0.14));
        background: var(--surface, #fff); color: var(--text, #1c1917);
        font-size: 13px; font-weight: 700; cursor: pointer;
        display: inline-flex; align-items: center; justify-content: center;
        -webkit-app-region: no-drag !important; pointer-events: auto !important;
      }
      .cc-topbar .cc-win-btn:hover { background: rgba(37,99,235,0.12); color: #2563eb; }
      .cc-topbar .cc-win-btn.is-close:hover { background: #fee2e2; color: #dc2626; border-color: #fca5a5; }
      #contactsChatOverlay.is-popout-full .cc-topbar { -webkit-app-region: drag; padding-right: 144px; cursor: default; }
      #contactsChatOverlay.is-popout-full .cc-topbar button { -webkit-app-region: no-drag; }
      .cc-body { flex: 1; min-height: 0; display: flex; }
      .cc-left { width: 268px; flex-shrink: 0; display: flex; flex-direction: column; border-right: 1px solid var(--hairline, rgba(28,25,23,0.08)); background: var(--surface, #fff); }
      .cc-left-bar { padding: 10px; display: flex; gap: 6px; border-bottom: 1px solid var(--hairline, rgba(28,25,23,0.08)); }
      .cc-left-bar input { flex: 1; min-width: 0; height: 30px; border-radius: 9px; padding: 0 10px; border: 1px solid var(--border, rgba(28,25,23,0.12)); background: var(--surface-2, #f8f6f1); color: var(--text, #1c1917); font-size: 12.5px; outline: none; }
      .cc-left-scroll { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 4px; }
      .cc-sec-lbl { font-size: 11px; font-weight: 800; color: var(--muted, #78716c); padding: 6px 6px 2px; display: flex; justify-content: space-between; }
      .cc-grp-item { padding: 9px 10px; border-radius: 11px; cursor: pointer; border: 1px solid transparent; display: flex; flex-direction: column; gap: 3px; }
      .cc-grp-item:hover { background: var(--surface-2, #f5f2eb); }
      .cc-grp-item.is-active { background: rgba(217,70,47,0.09); border-color: rgba(217,70,47,0.32); }
      .cc-grp-name { font-size: 13px; font-weight: 800; display: flex; justify-content: space-between; align-items: center; }
      .cc-grp-sub { font-size: 11px; color: var(--muted, #78716c); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cc-contact-item { padding: 6px 8px; border-radius: 9px; display: flex; align-items: center; gap: 8px; font-size: 12px; cursor: pointer; }
      .cc-contact-item:hover { background: var(--surface-2, #f5f2eb); }
      .cc-av { width: 26px; height: 26px; border-radius: 50%; object-fit: cover; flex-shrink: 0; border: 1px solid rgba(0,0,0,0.08); }
      .cc-right { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--bg, #f6f3ec); position: relative; }
      .cc-chat-hdr { padding: 10px 14px; background: var(--surface, #fff); border-bottom: 1px solid var(--hairline, rgba(28,25,23,0.08)); display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
      .cc-m-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 700; background: var(--surface-2, #f5f2eb); border: 1px solid var(--border, rgba(28,25,23,0.1)); cursor: pointer; }
      .cc-m-pill.is-mentioned { background: #d9462f; color: #fff; border-color: #d9462f; }
      .cc-msgs { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
      .cc-msg { display: flex; gap: 9px; max-width: 84%; }
      .cc-msg.is-me { align-self: flex-end; flex-direction: row-reverse; }
      .cc-msg-col { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .cc-msg-sender { font-size: 11px; font-weight: 700; color: var(--muted, #78716c); }
      .cc-msg.is-me .cc-msg-sender { text-align: right; }
      .cc-bubble { padding: 10px 13px; border-radius: 14px; font-size: 13.5px; line-height: 1.55; word-break: break-word; background: var(--surface, #fff); border: 1px solid var(--hairline, rgba(28,25,23,0.09)); }
      .cc-msg.is-me .cc-bubble { background: #d9462f; color: #fff; border-color: #d9462f; white-space: pre-wrap; }
      .cc-msg-acts { display: flex; gap: 10px; font-size: 11px; color: var(--muted, #78716c); }
      .cc-msg-acts button { border: none; background: transparent; color: inherit; cursor: pointer; padding: 0; font-size: 11px; }
      .cc-msg-acts button:hover { color: #d9462f; text-decoration: underline; }
      .cc-composer { padding: 10px 14px; background: var(--surface, #fff); border-top: 1px solid var(--hairline, rgba(28,25,23,0.08)); display: flex; flex-direction: column; gap: 8px; position: relative; }
      .cc-mention-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11.5px; color: var(--muted, #78716c); }
      .cc-input-row { display: flex; gap: 8px; align-items: flex-end; }
      .cc-input-row textarea { flex: 1; min-height: 44px; max-height: 120px; border-radius: 12px; padding: 9px 12px; border: 1px solid var(--border, rgba(28,25,23,0.14)); background: var(--surface-2, #faf7f1); color: var(--text, #1c1917); font-size: 13.5px; font-family: inherit; resize: none; outline: none; }
      .cc-at-menu { position: absolute; left: 56px; bottom: 64px; width: 250px; max-height: 220px; overflow-y: auto; background: var(--surface, #fff); border: 1px solid var(--border-strong, rgba(28,25,23,0.16)); border-radius: 12px; box-shadow: 0 14px 36px rgba(15,23,42,0.22); z-index: 9700; padding: 4px; }
      .cc-at-item { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px; font-size: 12.5px; cursor: pointer; }
      .cc-at-item.is-sel, .cc-at-item:hover { background: rgba(217,70,47,0.12); color: #d9462f; font-weight: 700; }
      .cc-picker-modal { position: fixed; inset: 0; z-index: 10500; background: rgba(15,23,42,0.48); display: flex; align-items: center; justify-content: center; padding: 20px; -webkit-app-region: no-drag; }
      .cc-picker-card { width: 520px; max-width: 94vw; max-height: 82vh; background: var(--surface, #fff); border-radius: 16px; padding: 16px; display: flex; flex-direction: column; gap: 10px; box-shadow: 0 22px 54px rgba(15,23,42,0.28); }
      .cc-picker-list { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; max-height: 48vh; }
      .cc-picker-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px; background: var(--surface-2, #f8f6f1); font-size: 12.5px; }
      .cc-role-inp { width: 155px; height: 26px; border-radius: 6px; border: 1px solid var(--border); padding: 0 7px; font-size: 11.5px; background: var(--surface, #fff); color: var(--text); }
    `;
    document.head.appendChild(st);
  }

  function extractMediaFromText(txt, resObj) {
    const imgs = new Set(Array.isArray(resObj?.images) ? resObj.images : []);
    const vids = new Set(Array.isArray(resObj?.videos) ? resObj.videos : []);
    const urlRe = /https?:\/\/[^\s"'<>)\]]+/gi;
    let m;
    while ((m = urlRe.exec(String(txt || ''))) !== null) {
      const u = m[0];
      if (/\.(mp4|webm|mov)(\?|$)/i.test(u)) vids.add(u);
      else if (/\.(png|jpe?g|webp|gif)(\?|$)/i.test(u)) imgs.add(u);
    }
    return { imgs: Array.from(imgs), vids: Array.from(vids) };
  }

  function appendMsg(groupId, msg) {
    if (!msgsByGroup[groupId]) msgsByGroup[groupId] = [];
    msgsByGroup[groupId].push(msg);
    if (msgsByGroup[groupId].length > 200) msgsByGroup[groupId] = msgsByGroup[groupId].slice(-200);
    saveStore();
    renderChatArea();
    renderLeftList();
  }

  function openMemberPicker(isNew = false) {
    const grp = isNew ? null : getGroup();
    const sortedAccts = sortMuseAccounts(accountsCache);
    const sel = new Set(grp ? grp.memberIds : sortedAccts.slice(0, 5).map((a) => a.id));
    const roleDraft = Object.assign({}, grp?.roles || {});
    const wrap = document.createElement('div');
    wrap.className = 'cc-picker-modal';
    wrap.innerHTML = `
      <div class="cc-picker-card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>${isNew ? '➕ 新建通讯录群聊（按 Muse 编号顺序排列）' : `👥 管理群成员与角色分工 · ${esc(grp?.name)}`}</strong>
          <button type="button" class="icon-btn" data-pk-close>✕</button>
        </div>
        <input type="text" id="ccGrpNameInp" value="${esc(isNew ? `Muse 群聊 ${groups.length + 1}` : grp?.name)}" placeholder="群聊名称（如：短剧创作铁三角）" style="height:34px;border-radius:9px;padding:0 10px;border:1px solid var(--border);background:var(--surface-2);color:var(--text);" />
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn-ghost btn-xs" id="ccPkAll">全选 (${sortedAccts.length})</button>
          <button type="button" class="btn-ghost btn-xs" id="ccPkTop5">前 5 个</button>
          <button type="button" class="btn-ghost btn-xs" id="ccPkTriad">🎬 预设：创作铁三角分工</button>
          <button type="button" class="btn-ghost btn-xs" id="ccPkNone">清空</button>
        </div>
        <div class="cc-picker-list" id="ccPkList"></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          ${!isNew && groups.length > 1 ? '<button type="button" class="btn-ghost btn-xs" id="ccPkDel" style="color:#dc2626;margin-right:auto;">🗑 删除该群</button>' : ''}
          <button type="button" class="btn-ghost btn-xs" data-pk-close>取消</button>
          <button type="button" class="btn-primary btn-xs" id="ccPkSave">💾 保存群聊</button>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);

    const renderList = () => {
      const box = wrap.querySelector('#ccPkList');
      box.innerHTML = sortedAccts.map((a, idx) => `
        <div class="cc-picker-row">
          <label style="display:flex;align-items:center;gap:8px;flex:1;min-width:0;cursor:pointer;">
            <input type="checkbox" data-cb-id="${esc(a.id)}" ${sel.has(a.id) ? 'checked' : ''} />
            <span style="font-size:11px;color:var(--muted);width:20px;">${idx + 1}.</span>
            <img class="cc-av" src="${esc(a.avatar || '../assets/jolly/Jolly-主图.jpg')}" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" />
            <span style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(a.name)}${a.isMaster ? ' ★' : ''}</span>
          </label>
          <input type="text" class="cc-role-inp" data-role-id="${esc(a.id)}" value="${esc(roleDraft[a.id] || '')}" placeholder="角色分工（选填，如写脚本）" />
        </div>
      `).join('');
      box.querySelectorAll('[data-cb-id]').forEach((cb) => {
        cb.addEventListener('change', () => {
          const id = cb.dataset.cbId;
          if (cb.checked) sel.add(id);
          else sel.delete(id);
        });
      });
      box.querySelectorAll('[data-role-id]').forEach((inp) => {
        inp.addEventListener('input', () => { roleDraft[inp.dataset.roleId] = inp.value.trim(); });
      });
    };
    renderList();

    wrap.querySelectorAll('[data-pk-close]').forEach((b) => b.addEventListener('click', () => wrap.remove()));
    wrap.querySelector('#ccPkAll')?.addEventListener('click', () => { sortedAccts.forEach((a) => sel.add(a.id)); renderList(); });
    wrap.querySelector('#ccPkTop5')?.addEventListener('click', () => { sel.clear(); sortedAccts.slice(0, 5).forEach((a) => sel.add(a.id)); renderList(); });
    wrap.querySelector('#ccPkNone')?.addEventListener('click', () => { sel.clear(); renderList(); });
    wrap.querySelector('#ccPkTriad')?.addEventListener('click', () => {
      sel.clear();
      const presets = ['主笔：负责写高抓力脚本初稿', '主编：负责毒舌挑刺与优化节奏', '导演：负责拆解分镜与视频提示词'];
      sortedAccts.slice(0, 3).forEach((a, i) => { sel.add(a.id); roleDraft[a.id] = presets[i]; });
      sendMode = 'relay';
      renderList();
      toast('🎬 已套用前 3 号「创作铁三角」分工并切换为顺序接力模式');
    });
    wrap.querySelector('#ccPkDel')?.addEventListener('click', () => {
      groups = groups.filter((g) => g.id !== grp.id);
      activeGroupId = groups[0]?.id || '';
      saveStore();
      wrap.remove();
      renderAll();
      toast('已删除群聊');
    });
    wrap.querySelector('#ccPkSave')?.addEventListener('click', () => {
      const name = wrap.querySelector('#ccGrpNameInp').value.trim() || '未命名群聊';
      const orderedIds = sortedAccts.filter((a) => sel.has(a.id)).map((a) => a.id);
      if (!orderedIds.length) return toast('请至少选择 1 个 Muse 成员');
      if (isNew) {
        const ng = { id: 'grp_' + Date.now(), name, memberIds: orderedIds, roles: roleDraft, createdAt: Date.now() };
        groups.unshift(ng);
        activeGroupId = ng.id;
      } else if (grp) {
        grp.name = name;
        grp.memberIds = orderedIds;
        grp.roles = roleDraft;
      }
      mentionIds.clear();
      saveStore();
      wrap.remove();
      renderAll();
      toast(`✅ 已保存群聊「${name}」（${orderedIds.length} 位成员按顺序排列）`);
    });
  }

  async function askSingleMuse(grp, acctId, promptText) {
    const acct = getAcct(acctId);
    const acctName = acct?.name || acctId;
    const roleDesc = grp.roles?.[acctId] || '';
    const finalPrompt = roleDesc ? `【你的群内角色分工：${roleDesc}】\n\n${promptText}` : promptText;
    const placeholderId = 'bot_' + acctId + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    appendMsg(grp.id, {
      id: placeholderId,
      role: 'bot',
      acctId,
      senderName: roleDesc ? `${acctName} (${roleDesc.split('：')[0]})` : acctName,
      avatar: acct?.avatar || '../assets/jolly/Jolly-主图.jpg',
      text: '思考中...',
      imgs: [],
      vids: [],
      ts: Date.now(),
    });
    try {
      const setItem = (patch) => {
        const item = (msgsByGroup[grp.id] || []).find((m) => m.id === placeholderId);
        if (item) { Object.assign(item, patch); saveStore(); renderChatArea(); renderLeftList(); }
      };
      let baseBot = '';
      try {
        const h0 = await window.musehub?.museNoiseHistory?.({ accountId: acctId, limit: 6 });
        const bots0 = (h0?.messages || []).filter((m) => m.role === 'bot' && (m.text || '').trim());
        baseBot = bots0.length ? bots0[bots0.length - 1].text : '';
      } catch {}
      const res = await window.musehub.museNoiseSend({ accountId: acctId, text: finalPrompt });
      if (!res?.ok) {
        setItem({ text: `发送失败：${res?.error || '请确认该号已登录 Muse'}` });
        return '';
      }
      setItem({ text: '📨 已送达 Muse，等待回复...' });
      let replyTxt = '';
      let media = { imgs: [], vids: [] };
      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
          const h = await window.musehub?.museNoiseHistory?.({ accountId: acctId, limit: 6 });
          const bots = (h?.messages || []).filter((m) => m.role === 'bot' && (m.text || '').trim());
          const last = bots.length ? bots[bots.length - 1] : null;
          if (last && last.text !== baseBot) {
            replyTxt = last.text;
            media = extractMediaFromText(replyTxt, last);
            break;
          }
        } catch {}
      }
      setItem({
        text: replyTxt || '（已发送，Muse 仍在生成，稍后重新打开通讯录查看）',
        imgs: media.imgs,
        vids: media.vids,
      });
      return replyTxt;
    } catch (e) {
      const item = (msgsByGroup[grp.id] || []).find((m) => m.id === placeholderId);
      if (item) {
        item.text = `发送异常：${e?.message || '网络错误'}`;
        saveStore();
        renderChatArea();
      }
      return '';
    }
  }

  async function sendGroupMessage() {
    const inp = modalEl?.querySelector('#ccInput');
    let text = (inp?.value || '').trim();
    const grp = getGroup();
    if ((!text && !pendingAttachment) || !grp) return;
    if (pendingAttachment) {
      text = `${text ? text + '\n\n' : ''}【附带文件：${pendingAttachment.name}】\n${pendingAttachment.preview || ''}`.trim();
      pendingAttachment = null;
      const attBadge = modalEl?.querySelector('#ccAttBadge');
      if (attBadge) attBadge.innerHTML = '';
    }

    const targets = mentionIds.size ? grp.memberIds.filter((id) => mentionIds.has(id)) : grp.memberIds.slice();
    if (!targets.length) return toast('群内没有可发送的成员');

    const targetNames = targets.map((id) => getAcct(id)?.name || id);
    const mentionPrefix = mentionIds.size ? `@${targetNames.join(' @')}` : `@所有人 (${targets.length})`;
    inp.value = '';
    hideAtMenu();

    appendMsg(grp.id, {
      id: 'm_' + Date.now(),
      role: 'me',
      senderName: `我 · ${sendMode === 'relay' ? '🔄顺序接力' : '⚡并发'}`,
      text: `${mentionPrefix}\n${text}`,
      ts: Date.now(),
    });

    if (typeof window.musehub?.museNoiseSend !== 'function') return toast('当前未启用 Muse 原生协议通道');

    if (sendMode === 'relay' && targets.length > 1) {
      toast(`🔄 开始顺序接力（共 ${targets.length} 棒）...`);
      let chainContext = `【用户原始任务】\n${text}`;
      for (let i = 0; i < targets.length; i++) {
        const aid = targets[i];
        const nm = getAcct(aid)?.name || aid;
        toast(`🔄 接力第 ${i + 1}/${targets.length} 棒：${nm}...`);
        const stepPrompt = i === 0
          ? text
          : `${chainContext}\n\n请基于上面前序成员的产出，按你的分工继续深化/评审/补充：`;
        const out = await askSingleMuse(grp, aid, stepPrompt);
        if (out) chainContext += `\n\n【第 ${i + 1} 棒 ${nm} 的产出】\n${out.slice(0, 1800)}`;
      }
      toast('✅ 顺序接力全部完成');
    } else {
      toast(`⚡ 正在并发发送给 ${targets.length} 个 Muse...`);
      await Promise.allSettled(targets.map((acctId) => askSingleMuse(grp, acctId, text)));
    }
  }

  function hideAtMenu() {
    modalEl?.querySelector('#ccAtMenu')?.classList.add('hidden');
    atMenuItems = [];
  }

  function updateAtMenu() {
    const inp = modalEl?.querySelector('#ccInput');
    const menu = modalEl?.querySelector('#ccAtMenu');
    const grp = getGroup();
    if (!inp || !menu || !grp) return;
    const before = inp.value.slice(0, inp.selectionStart || 0);
    const m = before.match(/@([^\s@]{0,24})$/);
    if (!m) { hideAtMenu(); return; }
    const kw = m[1].toLowerCase();
    const candidates = [
      { id: 'ALL', label: `@所有人 (${grp.memberIds.length})` },
      ...grp.memberIds.map((id) => {
        const a = getAcct(id);
        const r = grp.roles?.[id] ? ` · ${grp.roles[id].split('：')[0]}` : '';
        return { id, label: `@${a?.name || id}${r}`, name: a?.name || id };
      }),
    ].filter((it) => !kw || it.label.toLowerCase().includes(kw));
    if (!candidates.length) { hideAtMenu(); return; }
    atMenuItems = candidates;
    atMenuIdx = Math.min(atMenuIdx, candidates.length - 1);
    menu.innerHTML = candidates.map((it, i) => `
      <div class="cc-at-item ${i === atMenuIdx ? 'is-sel' : ''}" data-at-pick="${i}">${esc(it.label)}</div>
    `).join('');
    menu.classList.remove('hidden');
  }

  function pickAtItem(idx) {
    const it = atMenuItems[idx];
    const inp = modalEl?.querySelector('#ccInput');
    if (!it || !inp) return;
    const pos = inp.selectionStart || 0;
    const before = inp.value.slice(0, pos).replace(/@([^\s@]{0,24})$/, '');
    const after = inp.value.slice(pos);
    if (it.id === 'ALL') {
      mentionIds.clear();
      inp.value = before + after;
    } else {
      mentionIds.add(it.id);
      inp.value = `${before}@${it.name} ${after}`;
    }
    hideAtMenu();
    renderChatArea();
    inp.focus();
  }

  function renderLeftList() {
    if (!modalEl) return;
    const q = (modalEl.querySelector('#ccSearch')?.value || '').trim().toLowerCase();
    const box = modalEl.querySelector('#ccLeftScroll');
    const matchedGrps = groups.filter((g) => !q || g.name.toLowerCase().includes(q));
    const matchedContacts = sortMuseAccounts(accountsCache).filter((a) => !q || `${a.name} ${a.lastRegion || ''}`.toLowerCase().includes(q));

    box.innerHTML = `
      <div class="cc-sec-lbl"><span>群聊 (${matchedGrps.length})</span></div>
      ${matchedGrps.map((g) => {
        const last = (msgsByGroup[g.id] || []).slice(-1)[0];
        return `
          <div class="cc-grp-item ${g.id === activeGroupId ? 'is-active' : ''}" data-cc-grp="${esc(g.id)}">
            <div class="cc-grp-name"><span>👥 ${esc(g.name)}</span><span style="font-size:11px;color:var(--muted);">${g.memberIds.length}人</span></div>
            <div class="cc-grp-sub">${esc(last ? `${last.senderName}: ${last.text}` : '暂无消息，点击开始群聊')}</div>
          </div>
        `;
      }).join('')}
      <div class="cc-sec-lbl" style="margin-top:8px;"><span>通讯录联系人 · 按序 (${matchedContacts.length})</span></div>
      ${matchedContacts.map((a, idx) => `
        <div class="cc-contact-item" data-cc-contact="${esc(a.id)}" title="点击拉入当前群并 @${esc(a.name)}">
          <span style="font-size:10.5px;color:var(--muted);width:18px;">${idx + 1}</span>
          <img class="cc-av" src="${esc(a.avatar || '../assets/jolly/Jolly-主图.jpg')}" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" />
          <span style="font-weight:700;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(a.name)}</span>
          <span style="font-size:10.5px;color:var(--muted);">${esc(a.quotaRemainText || a.lastRegion || '')}</span>
        </div>
      `).join('')}
    `;
  }

  function renderChatArea() {
    if (!modalEl) return;
    const grp = getGroup();
    const hdr = modalEl.querySelector('#ccChatHdr');
    const msgsEl = modalEl.querySelector('#ccMsgs');
    const mBar = modalEl.querySelector('#ccMentionBar');
    if (!grp) { hdr.innerHTML = '<strong>请选择或新建一个群聊</strong>'; msgsEl.innerHTML = ''; mBar.innerHTML = ''; return; }

    hdr.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;min-width:0;">
        <strong style="font-size:14.5px;">👥 ${esc(grp.name)}</strong>
        <span style="font-size:11.5px;color:var(--muted);">${grp.memberIds.length} 位成员</span>
      </div>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
        <button type="button" class="btn-ghost btn-xs" id="ccBtnMode" title="切换并发群发 / 按顺序自动接力讨论">${sendMode === 'relay' ? '🔄 顺序接力' : '⚡ 并发群发'}</button>
        <button type="button" class="btn-ghost btn-xs" id="ccBtnManage">＋ 成员/分工</button>
        <button type="button" class="btn-ghost btn-xs" id="ccBtnClear">清空记录</button>
      </div>
    `;
    hdr.querySelector('#ccBtnMode')?.addEventListener('click', () => {
      sendMode = sendMode === 'parallel' ? 'relay' : 'parallel';
      renderChatArea();
      toast(sendMode === 'relay' ? '🔄 已切换为「顺序接力」：A 回复完自动喂给 B 继续深化' : '⚡ 已切换为「并发群发」：所有选中 Muse 同时回答');
    });
    hdr.querySelector('#ccBtnManage')?.addEventListener('click', () => openMemberPicker(false));
    hdr.querySelector('#ccBtnClear')?.addEventListener('click', () => { msgsByGroup[grp.id] = []; saveStore(); renderAll(); });

    mBar.innerHTML = `
      <span>发送对象：</span>
      <button type="button" class="cc-m-pill ${mentionIds.size === 0 ? 'is-mentioned' : ''}" data-cc-mention="ALL">@所有人 (${grp.memberIds.length})</button>
      ${grp.memberIds.map((id) => {
        const a = getAcct(id);
        const roleTag = grp.roles?.[id] ? `·${grp.roles[id].split('：')[0]}` : '';
        return `<button type="button" class="cc-m-pill ${mentionIds.has(id) ? 'is-mentioned' : ''}" data-cc-mention="${esc(id)}">@${esc(a?.name || id)}${esc(roleTag)}</button>`;
      }).join('')}
    `;

    const list = msgsByGroup[grp.id] || [];
    if (!list.length) {
      msgsEl.innerHTML = `<div style="margin:auto;text-align:center;color:var(--muted);font-size:13px;">输入 <strong>@</strong> 可实时弹出成员选单；右上角可切换 <strong>⚡并发群发 / 🔄顺序接力</strong> 或配置 <strong>成员角色分工</strong></div>`;
    } else {
      msgsEl.innerHTML = list.map((m) => {
        const isMe = m.role === 'me';
        const richHtml = (!isMe && typeof window.AIHUBProtoRich?.formatBubbleRichHtml === 'function')
          ? window.AIHUBProtoRich.formatBubbleRichHtml(m.text || '')
          : esc(m.text || '');
        const imgsHtml = (m.imgs || []).map((u) => `
          <div class="proto-media-card" style="margin-top:8px;">
            <img class="proto-media-img" src="${esc(u)}" data-cc-zoom="${esc(u)}" style="max-width:260px;border-radius:10px;cursor:zoom-in;" />
            <button type="button" class="proto-save-link" data-cc-save-url="${esc(u)}" data-cc-acct="${esc(m.acctId || '')}">保存</button>
          </div>
        `).join('');
        const vidsHtml = (m.vids || []).map((u) => `
          <div class="proto-media-card" style="margin-top:8px;">
            <video class="proto-media-vid" src="${esc(u)}" controls muted playsinline style="max-width:300px;border-radius:10px;"></video>
            <button type="button" class="proto-save-link" data-cc-save-url="${esc(u)}" data-cc-acct="${esc(m.acctId || '')}">💾 保存</button>
          </div>
        `).join('');
        return `
          <div class="cc-msg ${isMe ? 'is-me' : ''}">
            ${isMe ? '' : `<img class="cc-av" src="${esc(m.avatar || '../assets/jolly/Jolly-主图.jpg')}" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" />`}
            <div class="cc-msg-col">
              <div class="cc-msg-sender">${esc(m.senderName)} · ${new Date(m.ts).toLocaleTimeString()}</div>
              <div class="cc-bubble">${richHtml}${imgsHtml}${vidsHtml}</div>
              <div class="cc-msg-acts">
                <button type="button" data-cc-copy="${esc(m.id)}">复制</button>
                <button type="button" data-cc-note="${esc(m.id)}">存笔记</button>
                <button type="button" data-cc-quote="${esc(m.id)}">引用追问</button>
              </div>
            </div>
          </div>
        `;
      }).join('');
      msgsEl.scrollTop = msgsEl.scrollHeight;
    }
  }

  function renderAll() { renderLeftList(); renderChatArea(); }

  async function openContactsOverlay(opts = {}) {
    ensureStyles();
    loadStore();
    await refreshAccounts();
    const isFull = Boolean(opts.fullscreenPopout);
    if (modalEl) {
      modalEl.classList.toggle('is-popout-full', isFull);
      modalEl.classList.remove('hidden', 'is-mw-minimized');
      window.AIHUBModalWin?.clearMinimized?.('contactsChatOverlay');
      renderAll();
      return;
    }
    modalEl = document.createElement('div');
    modalEl.id = 'contactsChatOverlay';
    modalEl.dataset.mwTitle = '👥 通讯录 · Muse 协议群聊';
    if (isFull) modalEl.classList.add('is-popout-full');
    modalEl.innerHTML = `
      <div class="cc-topbar" id="ccTopDragBar">
        <div style="display:flex;align-items:center;gap:8px;">
          <strong style="font-size:14px;">👥 通讯录 · Muse 协议群聊</strong>
          <span style="font-size:11.5px;color:var(--muted);">按序排列 · 输入 @ 联想 · 角色分工 · 顺序接力</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          ${isFull ? '' : '<button type="button" class="cc-win-btn" id="ccPopoutWin" title="移出为软件外部独立窗口（可拖到副屏）">↗</button>'}
          ${isFull ? '' : '<button type="button" class="cc-win-btn" id="ccMinOverlay" title="缩小到右下角（后台群发继续运行不中断）">−</button>'}
          ${isFull ? '' : '<button type="button" class="cc-win-btn" id="ccMaxOverlay" title="放大 / 还原窗口">⤢</button>'}
          ${isFull ? '' : '<button type="button" class="cc-win-btn is-close" id="ccCloseOverlay" title="关闭通讯录 (Esc)">✕</button>'}
        </div>
      </div>
      <div class="cc-body">
        <aside class="cc-left">
          <div class="cc-left-bar">
            <input type="text" id="ccSearch" placeholder="搜索群聊或联系人..." />
            <button type="button" class="btn-primary btn-xs" id="ccBtnNewGrp">＋ 建群</button>
          </div>
          <div class="cc-left-scroll" id="ccLeftScroll"></div>
        </aside>
        <section class="cc-right">
          <div class="cc-chat-hdr" id="ccChatHdr"></div>
          <div class="cc-msgs" id="ccMsgs"></div>
          <div class="cc-composer">
            <div class="cc-at-menu hidden" id="ccAtMenu"></div>
            <div class="cc-mention-bar" id="ccMentionBar"></div>
            <div id="ccAttBadge" style="font-size:11.5px;color:#2563eb;"></div>
            <div class="cc-input-row">
              <label class="icon-btn" title="添加本地文本/图片附件" style="cursor:pointer;flex-shrink:0;">＋<input type="file" id="ccFileInp" hidden /></label>
              <button type="button" class="icon-btn" id="ccPickNote" title="引用全局笔记本" style="flex-shrink:0;">📒</button>
              <textarea id="ccInput" placeholder="输入群聊消息，键入 @ 弹出成员选单（Enter 发送，Shift+Enter 换行）..."></textarea>
              <button type="button" class="btn-primary" id="ccBtnSend" style="height:44px;padding:0 18px;border-radius:12px;">发送</button>
            </div>
          </div>
        </section>
      </div>
    `;
    document.body.appendChild(modalEl);

    const doCloseContacts = (ev) => {
      if (ev) { ev.preventDefault(); ev.stopPropagation(); }
      modalEl.classList.add('hidden');
      modalEl.classList.remove('is-mw-minimized');
      window.AIHUBModalWin?.clearMinimized?.('contactsChatOverlay');
    };
    const closeBtn = modalEl.querySelector('#ccCloseOverlay');
    closeBtn?.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    closeBtn?.addEventListener('click', doCloseContacts);

    const minBtn = modalEl.querySelector('#ccMinOverlay');
    minBtn?.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    minBtn?.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      if (window.AIHUBModalWin?.minimizeElement) {
        window.AIHUBModalWin.minimizeElement(modalEl, '👥 通讯录群聊');
      } else {
        modalEl.classList.add('hidden');
      }
    });

    const maxBtn = modalEl.querySelector('#ccMaxOverlay');
    maxBtn?.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    maxBtn?.addEventListener('click', (ev) => {
      ev.preventDefault(); ev.stopPropagation();
      modalEl.classList.toggle('is-cc-maximized');
      if (modalEl.classList.contains('is-cc-maximized')) {
        modalEl.style.transform = '';
      }
    });

    if (!isFull) {
      let ccDx = 0, ccDy = 0;
      const topBar = modalEl.querySelector('#ccTopDragBar');
      topBar?.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || ev.target.closest('button, input')) return;
        if (modalEl.classList.contains('is-cc-maximized')) return;
        ev.preventDefault();
        const sx = ev.clientX - ccDx, sy = ev.clientY - ccDy;
        const onMove = (e) => {
          ccDx = e.clientX - sx;
          ccDy = e.clientY - sy;
          modalEl.style.transform = `translate3d(${ccDx}px, ${ccDy}px, 0)`;
        };
        const onUp = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });
    }
    modalEl.querySelector('#ccPopoutWin')?.addEventListener('click', async () => {
      if (typeof window.musehub?.popoutModule === 'function') {
        await window.musehub.popoutModule({ view: 'contacts', title: 'AIHUB · 通讯录群聊', width: 1120, height: 760 });
        modalEl.classList.add('hidden');
        toast('↗ 已将「通讯录群聊」弹出为外部独立窗口（可拖到副屏）');
      }
    });
    modalEl.querySelector('#ccSearch')?.addEventListener('input', renderLeftList);
    modalEl.querySelector('#ccBtnNewGrp')?.addEventListener('click', () => openMemberPicker(true));
    modalEl.querySelector('#ccBtnSend')?.addEventListener('click', sendGroupMessage);

    const inpEl = modalEl.querySelector('#ccInput');
    inpEl?.addEventListener('input', updateAtMenu);
    inpEl?.addEventListener('keydown', (e) => {
      const menu = modalEl.querySelector('#ccAtMenu');
      if (menu && !menu.classList.contains('hidden') && atMenuItems.length) {
        if (e.key === 'ArrowDown') { e.preventDefault(); atMenuIdx = (atMenuIdx + 1) % atMenuItems.length; updateAtMenu(); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); atMenuIdx = (atMenuIdx - 1 + atMenuItems.length) % atMenuItems.length; updateAtMenu(); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickAtItem(atMenuIdx); return; }
        if (e.key === 'Escape') { e.preventDefault(); hideAtMenu(); return; }
      }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendGroupMessage(); }
    });

    modalEl.querySelector('#ccAtMenu')?.addEventListener('click', (e) => {
      const row = e.target.closest('[data-at-pick]');
      if (row) pickAtItem(Number(row.dataset.atPick));
    });

    modalEl.querySelector('#ccFileInp')?.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      let preview = '';
      if (f.size < 120 * 1024 && /\.(txt|md|json|csv|js|py|html)$/i.test(f.name)) {
        try { preview = (await f.text()).slice(0, 3000); } catch {}
      }
      pendingAttachment = { name: f.name, preview };
      const badge = modalEl.querySelector('#ccAttBadge');
      if (badge) badge.textContent = `📎 已附加：${f.name}`;
      e.target.value = '';
    });

    modalEl.querySelector('#ccPickNote')?.addEventListener('click', () => {
      try {
        const notes = JSON.parse(localStorage.getItem('aihub_global_notebooks_v1') || '[]');
        if (!Array.isArray(notes) || !notes.length) return toast('全局笔记本暂无笔记');
        const n = notes[0];
        inpEl.value = `${inpEl.value ? inpEl.value + '\n' : ''}【引用笔记：${n.title}】\n${(n.content || n.body || '').slice(0, 1500)}`;
        inpEl.focus();
        toast(`📒 已引用笔记：${n.title}`);
      } catch { toast('读取笔记本失败'); }
    });

    modalEl.querySelector('#ccLeftScroll')?.addEventListener('click', (e) => {
      const gItem = e.target.closest('[data-cc-grp]');
      if (gItem) { activeGroupId = gItem.dataset.ccGrp; mentionIds.clear(); renderAll(); return; }
      const cItem = e.target.closest('[data-cc-contact]');
      if (cItem) {
        const cid = cItem.dataset.ccContact;
        const grp = getGroup();
        if (grp && !grp.memberIds.includes(cid)) {
          const orderMap = new Map(accountsCache.map((a, idx) => [a.id, idx]));
          grp.memberIds.push(cid);
          grp.memberIds.sort((x, y) => (orderMap.get(x) ?? 9999) - (orderMap.get(y) ?? 9999));
          saveStore();
          toast(`已将 ${getAcct(cid)?.name || cid} 按序加入当前群聊`);
        }
        mentionIds.clear();
        mentionIds.add(cid);
        renderAll();
        inpEl?.focus();
      }
    });

    modalEl.querySelector('#ccMentionBar')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cc-mention]');
      if (!btn) return;
      const val = btn.dataset.ccMention;
      if (val === 'ALL') mentionIds.clear();
      else if (mentionIds.has(val)) mentionIds.delete(val);
      else mentionIds.add(val);
      renderChatArea();
    });

    modalEl.querySelector('#ccMsgs')?.addEventListener('click', async (e) => {
      const saveBtn = e.target.closest('[data-cc-save-url]');
      if (saveBtn) {
        const url = saveBtn.dataset.ccSaveUrl;
        const accountId = saveBtn.dataset.ccAcct || activeGroupId;
        const r = await window.musehub?.saveMuseMedia?.({ accountId, url, prefix: 'group_media' });
        toast(r?.ok ? '✅ 已保存到本地下载目录并打开文件夹' : '保存失败');
        return;
      }
      const zoomImg = e.target.closest('[data-cc-zoom]');
      if (zoomImg) {
        const lb = document.createElement('div');
        lb.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(15,23,42,0.88);display:flex;align-items:center;justify-content:center;cursor:zoom-out;padding:24px;';
        lb.innerHTML = `<img src="${esc(zoomImg.dataset.ccZoom)}" style="max-width:92vw;max-height:90vh;border-radius:12px;" />`;
        lb.addEventListener('click', () => lb.remove());
        document.body.appendChild(lb);
        return;
      }
      const copyBtn = e.target.closest('[data-cc-copy]');
      if (copyBtn) {
        const m = (msgsByGroup[activeGroupId] || []).find((x) => x.id === copyBtn.dataset.ccCopy);
        if (m) { navigator.clipboard?.writeText(m.text); toast('✅ 已复制消息'); }
        return;
      }
      const noteBtn = e.target.closest('[data-cc-note]');
      if (noteBtn) {
        const m = (msgsByGroup[activeGroupId] || []).find((x) => x.id === noteBtn.dataset.ccNote);
        if (m) {
          const notes = JSON.parse(localStorage.getItem('aihub_global_notebooks_v1') || '[]');
          notes.unshift({ id: 'nb_' + Date.now(), title: `群聊摘录 · ${m.senderName}`, content: m.text, tags: ['群聊'], updatedAt: Date.now() });
          localStorage.setItem('aihub_global_notebooks_v1', JSON.stringify(notes));
          toast('📒 已存入全局笔记本');
        }
        return;
      }
      const quoteBtn = e.target.closest('[data-cc-quote]');
      if (quoteBtn) {
        const m = (msgsByGroup[activeGroupId] || []).find((x) => x.id === quoteBtn.dataset.ccQuote);
        if (m) { inpEl.value = `参考 ${m.senderName} 的回复：\n「${m.text.slice(0, 180)}」\n\n请继续：`; inpEl.focus(); }
      }
    });

    renderAll();
  }

  window.AIHUBOpenContactsChat = openContactsOverlay;
})();
