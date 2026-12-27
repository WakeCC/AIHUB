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
  let mentionIds = new Set(); // empty = @所有人
  let modalEl = null;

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
      accountsCache = (st?.accounts || []).filter((a) => a.platform === 'muse');
    } catch {
      accountsCache = [];
    }
    if (!groups.length) {
      const defaultMembers = accountsCache.slice(0, 5).map((a) => a.id);
      groups = [
        { id: 'grp_default', name: 'Muse 全员协作群', memberIds: defaultMembers, createdAt: Date.now() },
      ];
      saveStore();
    }
    if (!activeGroupId || !groups.some((g) => g.id === activeGroupId)) {
      activeGroupId = groups[0]?.id || '';
    }
  }

  function getGroup(id = activeGroupId) {
    return groups.find((g) => g.id === id) || null;
  }

  function getAcct(id) {
    return accountsCache.find((a) => a.id === id) || null;
  }

  function ensureStyles() {
    if ($('aihubContactsStyle')) return;
    const st = document.createElement('style');
    st.id = 'aihubContactsStyle';
    st.textContent = `
      #contactsChatOverlay {
        position: fixed; inset: 48px 18px 24px 78px; z-index: 9500;
        background: var(--surface, #faf7f1); color: var(--text, #1c1917);
        border: 1px solid var(--border-strong, rgba(28,25,23,0.14));
        border-radius: 18px; box-shadow: 0 24px 64px rgba(15,23,42,0.24);
        display: flex; flex-direction: column; overflow: hidden;
      }
      .cc-topbar {
        height: 46px; flex-shrink: 0; padding: 0 14px;
        display: flex; align-items: center; justify-content: space-between;
        background: var(--surface-2, #f3efe6); border-bottom: 1px solid var(--hairline, rgba(28,25,23,0.08));
      }
      .cc-body { flex: 1; min-height: 0; display: flex; }
      .cc-left {
        width: 268px; flex-shrink: 0; display: flex; flex-direction: column;
        border-right: 1px solid var(--hairline, rgba(28,25,23,0.08));
        background: var(--surface, #fff);
      }
      .cc-left-bar { padding: 10px; display: flex; gap: 6px; border-bottom: 1px solid var(--hairline, rgba(28,25,23,0.08)); }
      .cc-left-bar input {
        flex: 1; min-width: 0; height: 30px; border-radius: 9px; padding: 0 10px;
        border: 1px solid var(--border, rgba(28,25,23,0.12)); background: var(--surface-2, #f8f6f1);
        color: var(--text, #1c1917); font-size: 12.5px; outline: none;
      }
      .cc-left-scroll { flex: 1; overflow-y: auto; padding: 8px; display: flex; flex-direction: column; gap: 4px; }
      .cc-sec-lbl { font-size: 11px; font-weight: 800; color: var(--muted, #78716c); padding: 6px 6px 2px; display: flex; justify-content: space-between; }
      .cc-grp-item {
        padding: 9px 10px; border-radius: 11px; cursor: pointer;
        border: 1px solid transparent; display: flex; flex-direction: column; gap: 3px;
        transition: background 120ms ease, border-color 120ms ease;
      }
      .cc-grp-item:hover { background: var(--surface-2, #f5f2eb); }
      .cc-grp-item.is-active { background: rgba(217,70,47,0.09); border-color: rgba(217,70,47,0.32); }
      .cc-grp-name { font-size: 13px; font-weight: 800; display: flex; justify-content: space-between; align-items: center; }
      .cc-grp-sub { font-size: 11px; color: var(--muted, #78716c); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .cc-contact-item {
        padding: 6px 8px; border-radius: 9px; display: flex; align-items: center; gap: 8px;
        font-size: 12px; cursor: pointer;
      }
      .cc-contact-item:hover { background: var(--surface-2, #f5f2eb); }
      .cc-av { width: 26px; height: 26px; border-radius: 50%; object-fit: cover; flex-shrink: 0; border: 1px solid rgba(0,0,0,0.08); }
      .cc-right { flex: 1; min-width: 0; display: flex; flex-direction: column; background: var(--bg, #f6f3ec); }
      .cc-chat-hdr {
        padding: 10px 14px; background: var(--surface, #fff);
        border-bottom: 1px solid var(--hairline, rgba(28,25,23,0.08));
        display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      }
      .cc-members-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
      .cc-m-pill {
        display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px;
        font-size: 11.5px; font-weight: 700; background: var(--surface-2, #f5f2eb);
        border: 1px solid var(--border, rgba(28,25,23,0.1)); cursor: pointer;
      }
      .cc-m-pill.is-mentioned { background: #d9462f; color: #fff; border-color: #d9462f; }
      .cc-msgs { flex: 1; overflow-y: auto; padding: 16px; display: flex; flex-direction: column; gap: 12px; }
      .cc-msg { display: flex; gap: 9px; max-width: 82%; }
      .cc-msg.is-me { align-self: flex-end; flex-direction: row-reverse; }
      .cc-msg-col { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
      .cc-msg-sender { font-size: 11px; font-weight: 700; color: var(--muted, #78716c); }
      .cc-msg.is-me .cc-msg-sender { text-align: right; }
      .cc-bubble {
        padding: 10px 13px; border-radius: 14px; font-size: 13.5px; line-height: 1.55;
        white-space: pre-wrap; word-break: break-word;
        background: var(--surface, #fff); border: 1px solid var(--hairline, rgba(28,25,23,0.09));
      }
      .cc-msg.is-me .cc-bubble { background: #d9462f; color: #fff; border-color: #d9462f; }
      .cc-msg-acts { display: flex; gap: 8px; font-size: 11px; color: var(--muted, #78716c); }
      .cc-msg-acts button { border: none; background: transparent; color: inherit; cursor: pointer; padding: 0; font-size: 11px; }
      .cc-msg-acts button:hover { color: #d9462f; text-decoration: underline; }
      .cc-composer {
        padding: 10px 14px; background: var(--surface, #fff);
        border-top: 1px solid var(--hairline, rgba(28,25,23,0.08));
        display: flex; flex-direction: column; gap: 8px;
      }
      .cc-mention-bar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 11.5px; color: var(--muted, #78716c); }
      .cc-input-row { display: flex; gap: 8px; align-items: flex-end; }
      .cc-input-row textarea {
        flex: 1; min-height: 44px; max-height: 120px; border-radius: 12px; padding: 9px 12px;
        border: 1px solid var(--border, rgba(28,25,23,0.14)); background: var(--surface-2, #faf7f1);
        color: var(--text, #1c1917); font-size: 13.5px; font-family: inherit; resize: none; outline: none;
      }
      .cc-picker-modal {
        position: fixed; inset: 0; z-index: 9600; background: rgba(15,23,42,0.45);
        display: flex; align-items: center; justify-content: center; padding: 20px;
      }
      .cc-picker-card {
        width: 440px; max-width: 92vw; max-height: 80vh; background: var(--surface, #fff);
        border-radius: 16px; padding: 16px; display: flex; flex-direction: column; gap: 10px;
        box-shadow: 0 22px 54px rgba(15,23,42,0.28);
      }
      .cc-picker-list { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; max-height: 46vh; }
      .cc-picker-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px; background: var(--surface-2, #f8f6f1); cursor: pointer; font-size: 13px; }
    `;
    document.head.appendChild(st);
  }

  function appendMsg(groupId, msg) {
    if (!msgsByGroup[groupId]) msgsByGroup[groupId] = [];
    msgsByGroup[groupId].push(msg);
    if (msgsByGroup[groupId].length > 200) msgsByGroup[groupId] = msgsByGroup[groupId].slice(-200);
    saveStore();
    renderChatArea();
  }

  function openMemberPicker(isNew = false) {
    const grp = isNew ? null : getGroup();
    const sel = new Set(grp ? grp.memberIds : accountsCache.slice(0, 5).map((a) => a.id));
    const wrap = document.createElement('div');
    wrap.className = 'cc-picker-modal';
    wrap.innerHTML = `
      <div class="cc-picker-card">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>${isNew ? '➕ 新建通讯录群聊' : `👥 管理群成员 · ${esc(grp?.name)}`}</strong>
          <button type="button" class="icon-btn" data-pk-close>✕</button>
        </div>
        <input type="text" id="ccGrpNameInp" value="${esc(isNew ? `Muse 群聊 ${groups.length + 1}` : grp?.name)}" placeholder="群聊名称（如：选题策划群）" style="height:34px;border-radius:9px;padding:0 10px;border:1px solid var(--border);background:var(--surface-2);color:var(--text);" />
        <div style="display:flex;gap:6px;">
          <button type="button" class="btn-ghost btn-xs" id="ccPkAll">全选 Muse (${accountsCache.length})</button>
          <button type="button" class="btn-ghost btn-xs" id="ccPkTop5">前 5 个</button>
          <button type="button" class="btn-ghost btn-xs" id="ccPkNone">清空</button>
        </div>
        <div class="cc-picker-list" id="ccPkList"></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          ${!isNew && groups.length > 1 ? '<button type="button" class="btn-ghost btn-xs" id="ccPkDel" style="color:#dc2626;margin-right:auto;">🗑 删除该群</button>' : ''}
          <button type="button" class="btn-ghost btn-xs" data-pk-close>取消</button>
          <button type="button" class="btn-primary btn-xs" id="ccPkSave">💾 保存</button>
        </div>
      </div>
    `;
    document.body.appendChild(wrap);

    const renderList = () => {
      const box = wrap.querySelector('#ccPkList');
      box.innerHTML = accountsCache.map((a) => `
        <label class="cc-picker-row">
          <input type="checkbox" value="${esc(a.id)}" ${sel.has(a.id) ? 'checked' : ''} />
          <img class="cc-av" src="${esc(a.avatar || '../assets/jolly/Jolly-主图.jpg')}" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" />
          <span style="font-weight:700;">${esc(a.name)}</span>
          <span style="margin-left:auto;font-size:11px;color:var(--muted);">${esc(a.quotaRemainText || a.lastRegion || '')}</span>
        </label>
      `).join('');
      box.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.addEventListener('change', () => {
          if (cb.checked) sel.add(cb.value);
          else sel.delete(cb.value);
        });
      });
    };
    renderList();

    wrap.querySelectorAll('[data-pk-close]').forEach((b) => b.addEventListener('click', () => wrap.remove()));
    wrap.querySelector('#ccPkAll')?.addEventListener('click', () => { accountsCache.forEach((a) => sel.add(a.id)); renderList(); });
    wrap.querySelector('#ccPkTop5')?.addEventListener('click', () => { sel.clear(); accountsCache.slice(0, 5).forEach((a) => sel.add(a.id)); renderList(); });
    wrap.querySelector('#ccPkNone')?.addEventListener('click', () => { sel.clear(); renderList(); });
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
      const ids = Array.from(sel);
      if (!ids.length) return toast('请至少选择 1 个 Muse 成员');
      if (isNew) {
        const ng = { id: 'grp_' + Date.now(), name, memberIds: ids, createdAt: Date.now() };
        groups.unshift(ng);
        activeGroupId = ng.id;
      } else if (grp) {
        grp.name = name;
        grp.memberIds = ids;
      }
      mentionIds.clear();
      saveStore();
      wrap.remove();
      renderAll();
      toast(`✅ 已保存群聊「${name}」（${ids.length} 位成员）`);
    });
  }

  async function sendGroupMessage() {
    const inp = modalEl?.querySelector('#ccInput');
    const text = (inp?.value || '').trim();
    const grp = getGroup();
    if (!text || !grp) return;

    const targets = mentionIds.size
      ? grp.memberIds.filter((id) => mentionIds.has(id))
      : grp.memberIds.slice();
    if (!targets.length) return toast('群内没有可发送的成员');

    const targetNames = targets.map((id) => getAcct(id)?.name || id);
    const mentionPrefix = mentionIds.size ? `@${targetNames.join(' @')} ` : '@所有人 ';
    inp.value = '';

    appendMsg(grp.id, {
      id: 'm_' + Date.now(),
      role: 'me',
      senderName: '我',
      text: `${mentionPrefix}\n${text}`,
      ts: Date.now(),
    });

    if (typeof window.musehub?.museNoiseSend !== 'function') {
      toast('当前环境未启用 Muse 原生协议通道');
      return;
    }

    toast(`🚀 正在通过原生协议并发发送给 ${targets.length} 个 Muse...`);
    await Promise.allSettled(targets.map(async (acctId) => {
      const acct = getAcct(acctId);
      const acctName = acct?.name || acctId;
      const placeholderId = 'bot_' + acctId + '_' + Date.now();
      appendMsg(grp.id, {
        id: placeholderId,
        role: 'bot',
        acctId,
        senderName: acctName,
        avatar: acct?.avatar || '../assets/jolly/Jolly-主图.jpg',
        text: '思考中...',
        ts: Date.now(),
      });
      try {
        const res = await window.musehub.museNoiseSend({ accountId: acctId, prompt: text });
        const list = msgsByGroup[grp.id] || [];
        const item = list.find((m) => m.id === placeholderId);
        if (item) {
          item.text = res?.ok
            ? (res.reply || res.text || '（已收到协议响应，可切回单聊查看完整附件）')
            : `发送失败：${res?.error || '请确认该号已登录 Muse'}`;
          saveStore();
          renderChatArea();
        }
      } catch (e) {
        const list = msgsByGroup[grp.id] || [];
        const item = list.find((m) => m.id === placeholderId);
        if (item) {
          item.text = `发送异常：${e?.message || '网络错误'}`;
          saveStore();
          renderChatArea();
        }
      }
    }));
  }

  function renderLeftList() {
    if (!modalEl) return;
    const q = (modalEl.querySelector('#ccSearch')?.value || '').trim().toLowerCase();
    const box = modalEl.querySelector('#ccLeftScroll');
    const matchedGrps = groups.filter((g) => !q || g.name.toLowerCase().includes(q));
    const matchedContacts = accountsCache.filter((a) => !q || `${a.name} ${a.lastRegion || ''}`.toLowerCase().includes(q));

    box.innerHTML = `
      <div class="cc-sec-lbl"><span>群聊 (${matchedGrps.length})</span></div>
      ${matchedGrps.map((g) => {
        const last = (msgsByGroup[g.id] || []).slice(-1)[0];
        return `
          <div class="cc-grp-item ${g.id === activeGroupId ? 'is-active' : ''}" data-cc-grp="${esc(g.id)}">
            <div class="cc-grp-name">
              <span>👥 ${esc(g.name)}</span>
              <span style="font-size:11px;color:var(--muted);">${g.memberIds.length}人</span>
            </div>
            <div class="cc-grp-sub">${esc(last ? `${last.senderName}: ${last.text}` : '暂无消息，点击开始群聊')}</div>
          </div>
        `;
      }).join('')}
      <div class="cc-sec-lbl" style="margin-top:8px;"><span>通讯录联系人 (${matchedContacts.length})</span></div>
      ${matchedContacts.map((a) => `
        <div class="cc-contact-item" data-cc-contact="${esc(a.id)}" title="点击在当前群聊中 @${esc(a.name)}">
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
    if (!grp) {
      hdr.innerHTML = '<strong>请选择或新建一个群聊</strong>';
      msgsEl.innerHTML = '';
      mBar.innerHTML = '';
      return;
    }

    hdr.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;min-width:0;">
        <strong style="font-size:14.5px;">👥 ${esc(grp.name)}</strong>
        <span style="font-size:11.5px;color:var(--muted);">${grp.memberIds.length} 位 Muse 成员</span>
      </div>
      <div style="display:flex;gap:6px;">
        <button type="button" class="btn-ghost btn-xs" id="ccBtnManage">＋ 管理成员</button>
        <button type="button" class="btn-ghost btn-xs" id="ccBtnClear">清空记录</button>
      </div>
    `;
    hdr.querySelector('#ccBtnManage')?.addEventListener('click', () => openMemberPicker(false));
    hdr.querySelector('#ccBtnClear')?.addEventListener('click', () => {
      msgsByGroup[grp.id] = [];
      saveStore();
      renderChatArea();
      renderLeftList();
    });

    mBar.innerHTML = `
      <span>发送对象：</span>
      <button type="button" class="cc-m-pill ${mentionIds.size === 0 ? 'is-mentioned' : ''}" data-cc-mention="ALL">@所有人 (${grp.memberIds.length})</button>
      ${grp.memberIds.map((id) => {
        const a = getAcct(id);
        return `<button type="button" class="cc-m-pill ${mentionIds.has(id) ? 'is-mentioned' : ''}" data-cc-mention="${esc(id)}">@${esc(a?.name || id)}</button>`;
      }).join('')}
    `;

    const list = msgsByGroup[grp.id] || [];
    if (!list.length) {
      msgsEl.innerHTML = `<div style="margin:auto;text-align:center;color:var(--muted);font-size:13px;">在下方输入消息，默认发给群内全部 Muse；点击上方 <strong>@成员</strong> 可单独点名对话</div>`;
    } else {
      msgsEl.innerHTML = list.map((m) => `
        <div class="cc-msg ${m.role === 'me' ? 'is-me' : ''}">
          ${m.role === 'me' ? '' : `<img class="cc-av" src="${esc(m.avatar || '../assets/jolly/Jolly-主图.jpg')}" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" />`}
          <div class="cc-msg-col">
            <div class="cc-msg-sender">${esc(m.senderName)} · ${new Date(m.ts).toLocaleTimeString()}</div>
            <div class="cc-bubble">${esc(m.text)}</div>
            <div class="cc-msg-acts">
              <button type="button" data-cc-copy="${esc(m.id)}">复制</button>
              <button type="button" data-cc-quote="${esc(m.id)}">引用追问</button>
            </div>
          </div>
        </div>
      `).join('');
      msgsEl.scrollTop = msgsEl.scrollHeight;
    }
  }

  function renderAll() {
    renderLeftList();
    renderChatArea();
  }

  async function openContactsOverlay() {
    ensureStyles();
    loadStore();
    await refreshAccounts();
    if (modalEl) {
      modalEl.classList.remove('hidden');
      renderAll();
      return;
    }
    modalEl = document.createElement('div');
    modalEl.id = 'contactsChatOverlay';
    modalEl.innerHTML = `
      <div class="cc-topbar">
        <div style="display:flex;align-items:center;gap:8px;">
          <strong style="font-size:14px;">👥 通讯录 · Muse 协议群聊</strong>
          <span style="font-size:11.5px;color:var(--muted);">多号并发直连 · 支持 @点名 / @所有人</span>
        </div>
        <button type="button" class="icon-btn" id="ccCloseOverlay" title="关闭通讯录">✕</button>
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
            <div class="cc-mention-bar" id="ccMentionBar"></div>
            <div class="cc-input-row">
              <textarea id="ccInput" placeholder="输入群聊消息（Enter 发送，Shift+Enter 换行）..."></textarea>
              <button type="button" class="btn-primary" id="ccBtnSend" style="height:44px;padding:0 18px;border-radius:12px;">发送</button>
            </div>
          </div>
        </section>
      </div>
    `;
    document.body.appendChild(modalEl);

    modalEl.querySelector('#ccCloseOverlay')?.addEventListener('click', () => modalEl.classList.add('hidden'));
    modalEl.querySelector('#ccSearch')?.addEventListener('input', renderLeftList);
    modalEl.querySelector('#ccBtnNewGrp')?.addEventListener('click', () => openMemberPicker(true));
    modalEl.querySelector('#ccBtnSend')?.addEventListener('click', sendGroupMessage);
    modalEl.querySelector('#ccInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendGroupMessage();
      }
    });

    modalEl.querySelector('#ccLeftScroll')?.addEventListener('click', (e) => {
      const gItem = e.target.closest('[data-cc-grp]');
      if (gItem) {
        activeGroupId = gItem.dataset.ccGrp;
        mentionIds.clear();
        renderAll();
        return;
      }
      const cItem = e.target.closest('[data-cc-contact]');
      if (cItem) {
        const cid = cItem.dataset.ccContact;
        const grp = getGroup();
        if (grp && !grp.memberIds.includes(cid)) {
          grp.memberIds.push(cid);
          saveStore();
          toast(`已将 ${getAcct(cid)?.name || cid} 加入当前群聊`);
        }
        mentionIds.clear();
        mentionIds.add(cid);
        renderAll();
        modalEl.querySelector('#ccInput')?.focus();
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

    modalEl.querySelector('#ccMsgs')?.addEventListener('click', (e) => {
      const copyBtn = e.target.closest('[data-cc-copy]');
      if (copyBtn) {
        const m = (msgsByGroup[activeGroupId] || []).find((x) => x.id === copyBtn.dataset.ccCopy);
        if (m) { navigator.clipboard?.writeText(m.text); toast('✅ 已复制消息'); }
        return;
      }
      const quoteBtn = e.target.closest('[data-cc-quote]');
      if (quoteBtn) {
        const m = (msgsByGroup[activeGroupId] || []).find((x) => x.id === quoteBtn.dataset.ccQuote);
        if (m) {
          const inp = modalEl.querySelector('#ccInput');
          inp.value = `参考 ${m.senderName} 的回复：\n「${m.text.slice(0, 180)}」\n\n请继续：`;
          inp.focus();
        }
      }
    });

    renderAll();
  }

  window.AIHUBOpenContactsChat = openContactsOverlay;
})();
