/* ===== MUSE Studio Fusion Module for AIHUB (MuseHub) =====
 * Adds:
 * 1. 1-Click Cookie Import & Export (bare hatch_sess / Header / Cookie-Editor JSON / Netscape)
 * 2. Multi-Muse Group Relay & Broadcast + {{item}} Shard Dispatch + least_busy selector
 * 3. Prompt Template Center (/调研 /审稿 /润色 /汇总 + custom)
 * 4. 2D Fleet Office Status Board
 * 5. Obsidian Noir (Dark) <-> Alabaster Mecha (Light) Theme Switcher
 */
(function initStudioFeatures() {
  const $ = (id) => document.getElementById(id);

  // ===== 0. 4-Skin Apple & Warm Cream Theme Switcher =====
  const THEME_KEY = 'aihub_studio_theme';
  const SKIN_ORDER = ['dark', 'light', 'spatial', 'warm'];
  const SKIN_BTN_LABELS = {
    dark: '🧊 液态玻璃',
    light: '🫧 空间岛',
    spatial: '📜 暖米白',
    warm: '🌑 钛金暗色',
  };
  function applyTheme(skin) {
    const s = SKIN_ORDER.includes(skin) ? skin : 'dark';
    document.documentElement.setAttribute('data-apple-skin', s);
    document.documentElement.setAttribute('data-theme', s === 'dark' ? 'dark' : 'light');
    localStorage.setItem(THEME_KEY, s);
    const btn = $('btnToggleTheme');
    if (btn) btn.textContent = SKIN_BTN_LABELS[s];
  }
  window.AIHUBApplyTheme = applyTheme;
  applyTheme(localStorage.getItem(THEME_KEY) || 'dark');

  function showStudioToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._studioTimer);
    el._studioTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function openModal(id) {
    const m = $(id);
    if (m) m.classList.remove('hidden');
  }
  function closeModal(id) {
    const m = $(id);
    if (m) m.classList.add('hidden');
  }

  async function getAccounts() {
    const st = await window.musehub.getState();
    return (st && Array.isArray(st.accounts)) ? st.accounts : [];
  }

  // Helper: dispatch prompt into an account's webview via DOM (reusing MuseHub's webview host)
  async function sendToAccountWebview(accountId, text, autoSubmit = true) {
    const wv = document.querySelector(`webview[data-account-id="${accountId}"]`) ||
      document.querySelector(`.wv-cell[data-id="${accountId}"] webview`);
    if (!wv) {
      // Fallback: copy to clipboard and switch
      await window.musehub.copyText(text);
      return { ok: false, error: '该账号页面尚未预热加载，已复制到剪贴板' };
    }
    const payload = JSON.stringify(String(text || ''));
    const doSend = Boolean(autoSubmit);
    const js = `(() => {
      const txt = ${payload};
      const selectors = ['textarea', '[contenteditable="true"][role="textbox"]', 'div[contenteditable="true"]'];
      let el = null;
      for (const sel of selectors) {
        const nodes = [...document.querySelectorAll(sel)].filter(n => n.offsetParent !== null);
        if (nodes.length) { el = nodes[nodes.length - 1]; break; }
      }
      if (!el) return { ok: false, error: '未找到输入框（请确认已登录）' };
      el.focus();
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
        if (setter) setter.call(el, txt); else el.value = txt;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        el.textContent = '';
        document.execCommand('insertText', false, txt);
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: txt }));
      }
      if (${doSend}) {
        setTimeout(() => {
          const btn = document.querySelector('button[type="submit"], button[aria-label*="Send"], button[aria-label*="发送"], button[data-testid*="send"]');
          if (btn && !btn.disabled) btn.click();
          else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
        }, 180);
      }
      return { ok: true };
    })()`;
    try {
      return await wv.executeJavaScript(js, true);
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
  }

  async function readLatestFromWebview(accountId) {
    const wv = document.querySelector(`webview[data-account-id="${accountId}"]`) ||
      document.querySelector(`.wv-cell[data-id="${accountId}"] webview`);
    if (!wv) return '';
    try {
      const text = await wv.executeJavaScript(`(() => {
        const sels = ['[data-message-author-role="assistant"]', '.prose', 'article', '[class*="assistant"]', '[class*="markdown"]'];
        for (const s of sels) {
          const nodes = [...document.querySelectorAll(s)].filter(n => (n.innerText || '').trim().length > 10);
          if (nodes.length) return nodes[nodes.length - 1].innerText.trim().slice(-4000);
        }
        return (document.body.innerText || '').trim().slice(-2500);
      })()`, true);
      return String(text || '');
    } catch {
      return '';
    }
  }

  // ===== 1. 1-Click Cookie Import & Export Modal =====
  async function openCookieModal() {
    const accts = await getAccounts();
    const sel = $('cookieAccountSelect');
    if (sel) {
      const activeName = ($('activeName')?.textContent || '').trim();
      sel.innerHTML = accts.map((a) => `<option value="${a.id}" ${a.name === activeName ? 'selected' : ''}>${a.name} (${a.platform})</option>`).join('');
    }
    if ($('cookieResultBox')) {
      $('cookieResultBox').classList.add('hidden');
      $('cookieResultBox').textContent = '';
    }
    openModal('modalCookies');
  }

  async function doImportCookies() {
    const id = $('cookieAccountSelect')?.value;
    const raw = ($('cookieRawInput')?.value || '').trim();
    const box = $('cookieResultBox');
    if (!id || !raw) {
      showStudioToast('请先选择账号并粘贴 Cookie 内容');
      return;
    }
    try {
      const res = await window.musehub.importCookies(id, raw);
      if (box) {
        box.classList.remove('hidden');
        box.textContent = res.ok
          ? `✅ 成功导入 ${res.imported}/${res.total} 条 Cookie 到独立隔离分区！正在刷新页面...`
          : `⚠️ 导入失败：${(res.errors || []).join('; ')}`;
      }
      if (res.ok) {
        showStudioToast(`✅ 已导入 ${res.imported} 条 Cookie`);
        // Reload matching webview if mounted
        const wv = document.querySelector(`webview[data-account-id="${id}"]`) ||
          document.querySelector(`.wv-cell[data-id="${id}"] webview`);
        if (wv && typeof wv.reload === 'function') wv.reload();
      }
    } catch (err) {
      if (box) {
        box.classList.remove('hidden');
        box.textContent = `❌ 解析或导入失败：${err.message || err}`;
      }
    }
  }

  async function doExportCookies() {
    const id = $('cookieAccountSelect')?.value;
    const box = $('cookieResultBox');
    if (!id) return;
    try {
      const res = await window.musehub.exportCookies(id);
      if ($('cookieRawInput')) $('cookieRawInput').value = res.json || res.header || '';
      await window.musehub.copyText(res.json || res.header || '');
      if (box) {
        box.classList.remove('hidden');
        box.textContent = `📋 已导出 ${res.count} 条 Cookie（JSON 格式）并复制到剪贴板。`;
      }
      showStudioToast(`📋 已导出 ${res.count} 条 Cookie`);
    } catch (err) {
      showStudioToast('导出失败：' + (err.message || err));
    }
  }

  // ===== 2. Fleet Studio Modal (WeChat-Style Group Chat / Shard Dispatch / Prompt Templates) =====
  let relayHistory = [];
  let gcMode = 'free';

  function appendGcMessage({ isMe = false, sender = '我', avatar = '', text = '' }) {
    const stream = $('gcChatStream');
    if (!stream) return;
    const empty = stream.querySelector('.gc-empty-msg');
    if (empty) empty.remove();
    const time = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    const safeText = String(text || '').replace(/</g, '&lt;').replace(/(@[^\s，,。]+)/g, '<span class="gc-mention">$1</span>');
    const row = document.createElement('div');
    row.className = `gc-msg-row ${isMe ? 'me' : ''}`;
    row.innerHTML = isMe
      ? `<div class="gc-msg-me-badge">我</div><div class="gc-msg-body"><div class="gc-msg-meta">${time}</div><div class="gc-bubble">${safeText}</div></div>`
      : `<img class="gc-msg-avatar" src="${avatar || '../assets/jolly/Jolly-主图.jpg'}" /><div class="gc-msg-body"><div class="gc-msg-meta">${sender} · ${time}</div><div class="gc-bubble">${safeText}</div></div>`;
    stream.appendChild(row);
    stream.scrollTop = stream.scrollHeight;
  }

  async function openStudioModal(initialTab = 'relay') {
    const accts = await getAccounts();
    if ($('studioRelayAccounts')) {
      $('studioRelayAccounts').innerHTML = accts.map((a, idx) => {
        const av = a.platform === 'muse' ? '../assets/jolly/Jolly-主图.jpg' : '../assets/jolly/naiwa-front.png';
        return `
          <div class="gc-member-card ${idx < 4 ? 'selected' : ''}" data-id="${a.id}" data-name="${a.name}" data-avatar="${av}">
            <span class="gc-num">#${idx + 1}</span>
            <input type="checkbox" class="gc-cb studio-acct-cb" value="${a.id}" data-name="${a.name}" data-avatar="${av}" ${idx < 4 ? 'checked' : ''} />
            <img src="${av}" alt="${a.name}" />
            <div class="gc-mname" title="${a.name}">${a.name}</div>
            <div class="gc-mrole">${a.isMaster ? '主控' : '成员'}</div>
          </div>
        `;
      }).join('');
      $('studioRelayAccounts').querySelectorAll('.gc-member-card').forEach((card) => {
        const cb = card.querySelector('.gc-cb');
        cb.addEventListener('click', (e) => {
          e.stopPropagation();
          card.classList.toggle('selected', cb.checked);
        });
        card.addEventListener('click', () => {
          const inp = $('studioRelayPrompt');
          if (!inp) return;
          const tag = `@${card.dataset.name} `;
          if (!inp.value.includes(tag)) inp.value = tag + inp.value;
          inp.focus();
          if (!cb.checked) { cb.checked = true; card.classList.add('selected'); }
        });
      });
    }
    const listHtml = accts.map((a, idx) => `
      <label class="studio-acct-chip">
        <input type="checkbox" class="studio-acct-cb" value="${a.id}" data-name="${a.name}" ${idx < 3 ? 'checked' : ''} />
        <span>${a.name}</span>
        <small class="muted">${a.lastIp || a.platform}</small>
      </label>
    `).join('');
    if ($('studioShardAccounts')) $('studioShardAccounts').innerHTML = listHtml;
    await renderTemplates();
    switchStudioTab(initialTab);
    openModal('modalStudioHub');
  }

  function switchStudioTab(tab) {
    document.querySelectorAll('.studio-tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.studio-tab-pane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== tab));
  }

  async function runGroupRelay() {
    const allCbs = [...document.querySelectorAll('#studioRelayAccounts .studio-acct-cb:checked')];
    const inp = $('studioRelayPrompt');
    const prompt = (inp?.value || '').trim();
    if (!allCbs.length || !prompt) {
      showStudioToast('请至少选 1 位群成员并输入消息');
      return;
    }
    if (inp) inp.value = '';
    appendGcMessage({ isMe: true, sender: '我', text: prompt });
    relayHistory.push({ role: '我', text: prompt });

    // In 'free' mode, if @Name is mentioned, target only mentioned members
    let targets = allCbs;
    if (gcMode === 'free' && prompt.includes('@')) {
      const mentioned = allCbs.filter((cb) => prompt.includes('@' + cb.dataset.name));
      if (mentioned.length) targets = mentioned;
    }

    if (gcMode === 'free' || gcMode === 'broadcast' || gcMode === 'commander') {
      for (const cb of targets) {
        const sendTxt = gcMode === 'commander' && cb === targets[0]
          ? `【指挥官模式】请先拆解任务并给出执行方案：\n${prompt}`
          : prompt;
        const r = await sendToAccountWebview(cb.value, sendTxt, true);
        if (!r.ok) {
          appendGcMessage({ sender: cb.dataset.name, avatar: cb.dataset.avatar, text: `⚠️ ${r.error}` });
        } else {
          appendGcMessage({ sender: cb.dataset.name, avatar: cb.dataset.avatar, text: `✅ 已收到指令，正在思考处理中...（10秒后自动拉取最新回复）` });
          setTimeout(async () => {
            const rep = await readLatestFromWebview(cb.value);
            if (rep) {
              appendGcMessage({ sender: cb.dataset.name, avatar: cb.dataset.avatar, text: rep.slice(0, 1200) });
              relayHistory.push({ role: cb.dataset.name, text: rep });
            }
          }, 10000);
        }
      }
    } else {
      // Sequential Relay / Review
      let carry = prompt;
      for (let i = 0; i < targets.length; i++) {
        const cb = targets[i];
        const stepPrompt = i === 0
          ? carry
          : (gcMode === 'review'
            ? `【评审模式】请评审 ${targets[0].dataset.name} 的产出并给出改进意见：\n\n${carry}`
            : `【接力第 ${i + 1} 棒】请承接 ${targets[i - 1].dataset.name} 的产出继续完善：\n\n${carry}`);
        const r = await sendToAccountWebview(cb.value, stepPrompt, true);
        appendGcMessage({ sender: cb.dataset.name, avatar: cb.dataset.avatar, text: r.ok ? `▶ 第 ${i + 1} 棒已接棒处理，等待回复...` : `⚠️ ${r.error}` });
        if (i < targets.length - 1) {
          await new Promise((res) => setTimeout(res, 12000));
          const reply = await readLatestFromWebview(cb.value);
          if (reply) {
            carry = reply;
            relayHistory.push({ role: cb.dataset.name, text: reply });
            appendGcMessage({ sender: cb.dataset.name, avatar: cb.dataset.avatar, text: reply.slice(0, 1200) });
          }
        }
      }
    }
  }

  async function exportRelayMd() {
    if (!relayHistory.length) {
      showStudioToast('暂无可导出的群聊记录');
      return;
    }
    const md = `# AIHUB 多 Muse 协作记录\n\n` + relayHistory.map((h) => `## ${h.role}\n\n${h.text}\n`).join('\n---\n\n');
    await window.musehub.copyText(md);
    showStudioToast('📋 已将完整协作 Markdown 复制到剪贴板');
  }

  async function runShardDispatch(dryRun = false) {
    const cbs = [...document.querySelectorAll('#studioShardAccounts .studio-acct-cb:checked')];
    const tpl = ($('studioShardTemplate')?.value || '').trim();
    const rawItems = ($('studioShardItems')?.value || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const logEl = $('studioShardLog');
    if (!cbs.length || !tpl || !rawItems.length) {
      showStudioToast('请勾选账号、填写含 {{item}} 的模板，并每行输入一个子任务');
      return;
    }
    logEl.classList.remove('hidden');
    logEl.textContent = dryRun
      ? `🧪 [预演 Dry Run] 共 ${rawItems.length} 个子任务 → 分配给 ${cbs.length} 个账号：\n`
      : `⚡ [正式分片派发] 共 ${rawItems.length} 个子任务 → ${cbs.length} 个账号：\n`;

    for (let i = 0; i < rawItems.length; i++) {
      const target = cbs[i % cbs.length];
      const msg = tpl.includes('{{item}}') ? tpl.replace(/\{\{item\}\}/g, rawItems[i]) : `${tpl}\n\n${rawItems[i]}`;
      if (dryRun) {
        logEl.textContent += `  #${i + 1} [${target.dataset.name}] ← ${rawItems[i]}\n`;
      } else {
        const r = await sendToAccountWebview(target.value, msg, true);
        logEl.textContent += `  #${i + 1} [${target.dataset.name}] ← ${rawItems[i]} : ${r.ok ? '✅' : '⚠️ ' + r.error}\n`;
        await new Promise((res) => setTimeout(res, 350));
      }
    }
    if (!dryRun) showStudioToast(`⚡ 已分片派发 ${rawItems.length} 条任务`);
  }

  // ===== 3. Prompt Templates =====
  async function renderTemplates() {
    const wrap = $('studioTemplateList');
    if (!wrap) return;
    const list = await window.musehub.listTemplates();
    wrap.innerHTML = list.map((t) => `
      <div class="tpl-card">
        <div class="tpl-card-hdr">
          <div><span class="badge badge-ok">${t.alias}</span> <strong>${t.name}</strong></div>
          <div class="tpl-card-actions">
            <button class="btn-ghost btn-xs tpl-use-relay" data-id="${t.id}">填入群聊</button>
            <button class="btn-ghost btn-xs tpl-use-shard" data-id="${t.id}">填入分片</button>
            <button class="btn-ghost btn-xs tpl-copy" data-id="${t.id}">复制</button>
            <button class="icon-btn tpl-del" data-id="${t.id}" title="删除">✕</button>
          </div>
        </div>
        <div class="tpl-card-body">${t.content.replace(/</g, '&lt;')}</div>
      </div>
    `).join('');

    const byId = Object.fromEntries(list.map((t) => [t.id, t]));
    wrap.querySelectorAll('.tpl-use-relay').forEach((b) => b.addEventListener('click', () => {
      if ($('studioRelayPrompt')) $('studioRelayPrompt').value = byId[b.dataset.id].content;
      switchStudioTab('relay');
      showStudioToast('已填入拉群指令框');
    }));
    wrap.querySelectorAll('.tpl-use-shard').forEach((b) => b.addEventListener('click', () => {
      if ($('studioShardTemplate')) $('studioShardTemplate').value = byId[b.dataset.id].content;
      switchStudioTab('shard');
      showStudioToast('已填入分片模板框');
    }));
    wrap.querySelectorAll('.tpl-copy').forEach((b) => b.addEventListener('click', async () => {
      await window.musehub.copyText(byId[b.dataset.id].content);
      showStudioToast('📋 已复制模板');
    }));
    wrap.querySelectorAll('.tpl-del').forEach((b) => b.addEventListener('click', async () => {
      await window.musehub.deleteTemplate(b.dataset.id);
      await renderTemplates();
      showStudioToast('已删除模板');
    }));
  }

  async function saveNewTemplate() {
    const alias = ($('tplAliasInput')?.value || '').trim();
    const name = ($('tplNameInput')?.value || '').trim();
    const content = ($('tplContentInput')?.value || '').trim();
    if (!name || !content) {
      showStudioToast('模板名称和内容不能为空');
      return;
    }
    await window.musehub.saveTemplate({ alias, name, content });
    $('tplAliasInput').value = '';
    $('tplNameInput').value = '';
    $('tplContentInput').value = '';
    await renderTemplates();
    showStudioToast('✅ 模板已保存');
  }

  // ===== 4. 2D Fleet Office Status Board (60fps Canvas + Card View) =====
  const AVATARS = ['🤖', '🦊', '🐱', '🦉', '👾', '⚡', '🛰️', '🧠', '🎯', '🔮', '🦾', '🌟'];
  let fleetViewMode = 'canvas';
  async function openFleetBoard() {
    const accts = await getAccounts();
    const grid = $('fleetBoardGrid');
    const cvs = $('fleetOfficeCanvas');
    if (grid) {
      grid.innerHTML = accts.map((a, i) => {
        const hasWv = Boolean(document.querySelector(`webview[data-account-id="${a.id}"], .wv-cell[data-id="${a.id}"] webview`));
        const stLabel = hasWv ? '🟢 在线待命' : '💤 休眠节能';
        const stClass = hasWv ? 'office-online' : 'office-sleep';
        const vidFile = a.isMaster ? 'Jolly-唤醒.mp4' : (hasWv ? ['Jolly-工作中.mp4', 'Jolly-做东西.mp4', 'Jolly-记笔记.mp4'][i % 3] : 'Jolly-待机.mp4');
        return `
          <div class="office-desk ${stClass}" data-acct-id="${a.id}">
            <div class="office-desk-top">
              <video class="office-jolly-vid" src="../assets/jolly/${vidFile}" poster="../assets/jolly/Jolly-深色版.jpg" autoplay loop muted playsinline style="width:42px;height:42px;border-radius:50%;object-fit:cover;border:2px solid var(--border)"></video>
              <span class="office-status">${stLabel}</span>
            </div>
            <div class="office-name">${a.name}</div>
            <div class="office-meta">
              <span>${a.platform.toUpperCase()}</span>
              <span>${a.lastIp || 'IP 未测'}</span>
            </div>
            <div class="office-note">${a.note || (a.proxy ? '独立代理已配置' : '系统代理')}</div>
          </div>
        `;
      }).join('');
      grid.querySelectorAll('.office-desk').forEach((card) => {
        card.addEventListener('click', () => {
          document.querySelector('.studio-nav-btn[data-wb-view="workspace"]')?.click();
          const item = document.querySelector(`.acct-card[data-id="${card.dataset.acctId}"], .acct-item[data-id="${card.dataset.acctId}"]`);
          if (item) item.click();
          else if (typeof window.activateAccount === 'function') window.activateAccount(card.dataset.acctId);
          window.AIHUBOfficeCanvas?.stop();
          closeModal('modalFleetBoard');
        });
      });
    }
    if ($('fleetBoardSummary')) {
      $('fleetBoardSummary').textContent = `共 ${accts.length} 位成员 · 点击任意小人秒切屏`;
    }
    if (cvs && grid) {
      cvs.style.display = fleetViewMode === 'canvas' ? 'block' : 'none';
      grid.classList.toggle('hidden', fleetViewMode === 'canvas');
      if (fleetViewMode === 'canvas' && window.AIHUBOfficeCanvas) {
        window.AIHUBOfficeCanvas.start(cvs, accts, (id) => {
          document.querySelector('.studio-nav-btn[data-wb-view="workspace"]')?.click();
          const item = document.querySelector(`.acct-card[data-id="${id}"], .acct-item[data-id="${id}"]`);
          if (item) item.click();
          else if (typeof window.activateAccount === 'function') window.activateAccount(id);
          window.AIHUBOfficeCanvas?.stop();
          closeModal('modalFleetBoard');
        });
      } else {
        window.AIHUBOfficeCanvas?.stop();
      }
    }
    openModal('modalFleetBoard');
  }
  $('btnFleetViewToggle')?.addEventListener('click', () => {
    fleetViewMode = fleetViewMode === 'canvas' ? 'cards' : 'canvas';
    if ($('btnFleetViewToggle')) {
      $('btnFleetViewToggle').textContent = fleetViewMode === 'canvas' ? '📋 切卡片视图' : '🗺️ 切2D画布';
    }
    openFleetBoard();
  });
  const SKIN_LABELS = { mix: '🐸 混搭(Jolly+奶蛙)', naiwa: '🐸 全员奶蛙', jolly: '🧸 全员Jolly' };
  $('btnFleetSkinToggle')?.addEventListener('click', () => {
    const s = window.AIHUBOfficeCanvas?.cycleSkin() || 'mix';
    if ($('btnFleetSkinToggle')) $('btnFleetSkinToggle').textContent = SKIN_LABELS[s] || '🐸 混搭';
  });

  // ===== Wire Events =====
  $('btnToggleTheme')?.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-apple-skin') || 'dark';
    const next = SKIN_ORDER[(SKIN_ORDER.indexOf(cur) + 1) % SKIN_ORDER.length];
    applyTheme(next);
  });
  $('btnOpenCookies')?.addEventListener('click', openCookieModal);
  $('btnDoImportCookies')?.addEventListener('click', doImportCookies);
  $('btnDoExportCookies')?.addEventListener('click', doExportCookies);

  $('btnOpenStudioHub')?.addEventListener('click', () => openStudioModal('relay'));
  document.querySelectorAll('.studio-tab-btn').forEach((b) => b.addEventListener('click', () => switchStudioTab(b.dataset.tab)));
  $('btnRunGroupRelay')?.addEventListener('click', runGroupRelay);
  $('studioRelayPrompt')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runGroupRelay(); }
  });
  document.querySelectorAll('.gc-mode-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      gcMode = btn.dataset.mode;
      document.querySelectorAll('.gc-mode-pill').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
  $('btnExportRelayMd')?.addEventListener('click', exportRelayMd);
  $('btnShardDryRun')?.addEventListener('click', () => runShardDispatch(true));
  $('btnShardExecute')?.addEventListener('click', () => runShardDispatch(false));
  $('btnSaveTemplate')?.addEventListener('click', saveNewTemplate);

  $('btnOpenFleetBoard')?.addEventListener('click', openFleetBoard);
  $('btnFleetBoardProbe')?.addEventListener('click', async () => {
    showStudioToast('🌐 正在并发检测全部出口 IP...');
    await window.musehub.probeAllIps('');
    await openFleetBoard();
    showStudioToast('✅ IP 巡检完成');
  });

  // Close buttons for newly added modals
  document.querySelectorAll('#modalCookies .close-modal, #modalStudioHub .close-modal, #modalFleetBoard .close-modal').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });

  // ===== 5. Floating Glass Bottom App Dock + Custom Split-Screen (1~9) =====
  const DOCK_SPLIT_KEY = 'aihub_dock_split_v1';
  let dockSplitSlots = [];

  function clampSplit(v) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.max(1, Math.min(9, n)) : 1;
  }

  function getDockSplitCount() {
    const sel = $('dockSplitCount');
    const num = $('dockSplitCustomNum');
    if (!sel) return clampSplit(localStorage.getItem(DOCK_SPLIT_KEY) || 1);
    return sel.value === 'custom' ? clampSplit(num?.value || 3) : clampSplit(sel.value);
  }

  function computeSplitGridDims(count) {
    const n = clampSplit(count);
    if (n <= 1) return [1, 1];
    if (n === 2) return [2, 1];
    if (n === 3) return [3, 1];
    if (n === 4) return [2, 2];
    if (n <= 6) return [3, 2];
    if (n <= 8) return [4, 2];
    return [3, 3];
  }

  function applyDockSplitGrid() {
    const host = $('webviewHost');
    if (!host) return;
    const targetCount = getDockSplitCount();
    const cells = [...host.querySelectorAll('.wv-cell')];
    if (targetCount <= 1 || dockSplitSlots.length === 0) {
      host.classList.remove('custom-split-grid');
      host.style.removeProperty('--split-cols');
      host.style.removeProperty('--split-rows');
      cells.forEach((cell) => {
        cell.classList.remove('wv-custom-tile');
        cell.querySelector('.wv-custom-remove')?.classList.add('hidden');
      });
      return;
    }

    if (dockSplitSlots.length > targetCount) {
      dockSplitSlots = dockSplitSlots.slice(-targetCount);
    }
    const [cols, rows] = computeSplitGridDims(Math.min(dockSplitSlots.length, targetCount));
    host.className = 'webview-host custom-split-grid';
    host.style.setProperty('--split-cols', String(cols));
    host.style.setProperty('--split-rows', String(rows));
    $('emptyHint')?.classList.add('hidden');

    const slotSet = new Set(dockSplitSlots);
    cells.forEach((cell) => {
      const id = cell.dataset.accountId || cell.dataset.id;
      const isMaster = cell.classList.contains('is-master');
      if (cell.classList.contains('wv-float-tile') && (!id || !slotSet.has(id))) {
        return; // Preserve pinned floating windows when switching/adding split-screen tiles
      }
      if (id && slotSet.has(id)) {
        cell.className = `wv-cell wv-wall-tile wv-custom-tile${isMaster ? ' is-master' : ''}`;
        cell.style.left = '';
        cell.style.top = '';
        cell.style.width = '';
        cell.style.height = '';
        cell.style.zIndex = '';
        cell.style.opacity = '';
        cell.style.transform = '';
        const btnWrap = cell.querySelector('.wv-cell-hdr-btns');
        if (btnWrap) {
          let rmBtn = btnWrap.querySelector('.wv-custom-remove');
          if (!rmBtn) {
            rmBtn = document.createElement('button');
            rmBtn.type = 'button';
            rmBtn.className = 'mini-act wv-custom-remove';
            rmBtn.title = '从当前分屏移除（不销毁页面）';
            rmBtn.textContent = '✕';
            rmBtn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              dockSplitSlots = dockSplitSlots.filter((x) => x !== id);
              applyDockSplitGrid();
              if (dockSplitSlots.length === 0) window.applyStageLayout?.();
            });
            btnWrap.appendChild(rmBtn);
          }
          rmBtn.classList.remove('hidden');
        }
      } else {
        cell.className = `wv-cell wv-hidden${isMaster ? ' is-master' : ''}`;
      }
    });
  }

  (function initDockSplitControls() {
    const sel = $('dockSplitCount');
    const num = $('dockSplitCustomNum');
    if (!sel) return;
    const saved = clampSplit(localStorage.getItem(DOCK_SPLIT_KEY) || 1);
    const presets = ['1', '2', '3', '4', '6', '8'];
    if (presets.includes(String(saved))) {
      sel.value = String(saved);
      num?.classList.add('hidden');
    } else {
      sel.value = 'custom';
      if (num) { num.value = String(saved); num.classList.remove('hidden'); }
    }

    const onSplitSettingChanged = () => {
      const n = getDockSplitCount();
      localStorage.setItem(DOCK_SPLIT_KEY, String(n));
      if (n <= 1) {
        dockSplitSlots = [];
        applyDockSplitGrid();
        window.applyStageLayout?.();
        showStudioToast('▢ 已切换为单屏模式');
        return;
      }
      if (dockSplitSlots.length === 0) {
        const activeCell = document.querySelector('#webviewHost .wv-cell:not(.wv-hidden)');
        const activeId = activeCell?.dataset?.accountId || document.querySelector('.acct-card.active')?.dataset?.id;
        if (activeId) dockSplitSlots.push(activeId);
      }
      applyDockSplitGrid();
      showStudioToast(`◫ 底部 Dock 已设为 ${n} 屏模式，点击底部应用图标即可加入分屏`);
    };

    sel.addEventListener('change', () => {
      const isCustom = sel.value === 'custom';
      num?.classList.toggle('hidden', !isCustom);
      if (isCustom && num) num.focus();
      onSplitSettingChanged();
    });
    num?.addEventListener('change', () => {
      num.value = String(clampSplit(num.value));
      onSplitSettingChanged();
    });
  })();

  $('btnDockCollapse')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const dock = $('floatingDock');
    if (!dock) return;
    const isCollapsed = dock.classList.toggle('collapsed');
    document.body.classList.toggle('dock-is-collapsed', isCollapsed);
    const lbl = $('btnDockCollapse')?.querySelector('small');
    const ico = $('btnDockCollapse')?.querySelector('span');
    if (lbl) lbl.textContent = isCollapsed ? '展开' : '收起';
    if (ico) ico.textContent = isCollapsed ? '▴' : '▾';
  });
  $('btnOpenContactsChat')?.addEventListener('click', () => {
    if (typeof window.AIHUBOpenContactsChat === 'function') window.AIHUBOpenContactsChat();
  });

  document.querySelectorAll('#floatingDock .dock-btn').forEach((btn) => {
    if (btn.id === 'btnDockCollapse') return;
    const dockAct = btn.dataset.dockAction || '';
    const dockPlat = btn.dataset.dockPlatform || '';
    const label = btn.querySelector('small')?.textContent?.trim() || btn.dataset.dockName || dockPlat || dockAct;
    if (dockAct === 'group') {
      btn.setAttribute('title', '群聊协作 · 左键打开 · 右键或拖出窗口外弹出独立窗口');
    } else if (dockAct === 'office') {
      btn.setAttribute('title', '2D 办公室看板 · 左键打开 · 右键或拖出窗口外弹出独立窗口');
    } else if (dockPlat) {
      btn.setAttribute('title', `${label} · 左键打开 · 拖动分屏/浮窗 · 右键或拖出窗口外弹出独立窗口`);
    } else {
      const baseTip = btn.getAttribute('title') || label;
      if (!baseTip.includes('右键')) {
        btn.setAttribute('title', `${baseTip ? baseTip + ' · ' : ''}右键直接移出为外部独立窗口`);
      }
    }

    btn.addEventListener('contextmenu', async (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (btn.dataset.popping === '1') return;
      btn.dataset.popping = '1';
      try {
        const act = btn.dataset.dockAction;
        if (act === 'group') {
          if (typeof window.musehub?.popoutModule !== 'function') {
            showStudioToast('当前版本不支持独立窗口弹出');
            return;
          }
          const popW = 1080, popH = 740;
          const sx = Number.isFinite(ev.screenX) ? Math.round(ev.screenX - popW / 2) : undefined;
          const sy = Number.isFinite(ev.screenY) ? Math.max(24, Math.round(ev.screenY - popH + 60)) : undefined;
          await window.musehub.popoutModule({ view: 'collab', title: 'AIHUB · 群聊协作', x: sx, y: sy, width: popW, height: popH });
          showStudioToast('↗ 已将「群聊协作」弹出为外部独立窗口');
          return;
        }
        if (act === 'office') {
          if (typeof window.musehub?.popoutModule !== 'function') {
            showStudioToast('当前版本不支持独立窗口弹出');
            return;
          }
          const popW = 1160, popH = 760;
          const sx = Number.isFinite(ev.screenX) ? Math.round(ev.screenX - popW / 2) : undefined;
          const sy = Number.isFinite(ev.screenY) ? Math.max(24, Math.round(ev.screenY - popH + 60)) : undefined;
          await window.musehub.popoutModule({ view: 'overview', title: 'AIHUB · 办公室看板', x: sx, y: sy, width: popW, height: popH });
          showStudioToast('↗ 已将「办公室看板」弹出为外部独立窗口');
          return;
        }
        const plat = btn.dataset.dockPlatform;
        if (!plat || typeof window.musehub?.popoutAccount !== 'function') return;
        const accts = await getAccounts();
        let found = accts.find((a) => a.platform === plat);
        if (!found) {
          if (!btn.dataset.dockUrl || typeof window.musehub?.addAccount !== 'function') {
            showStudioToast(`该平台（${label}）尚未建号，请先在左侧添加账号`);
            return;
          }
          found = await window.musehub.addAccount({
            platform: plat,
            name: btn.dataset.dockName || label || plat,
            url: btn.dataset.dockUrl,
            proxy: '',
            note: '从底部 Dock 快捷接入',
          });
          if (typeof window.refreshState === 'function') await window.refreshState();
        }
        if (!found?.id) {
          showStudioToast(`创建 ${label} 账号失败，请重试`);
          return;
        }
        const popW = 960, popH = 720;
        const sx = Number.isFinite(ev.screenX) ? Math.round(ev.screenX - popW / 2) : undefined;
        const sy = Number.isFinite(ev.screenY) ? Math.max(24, Math.round(ev.screenY - popH + 60)) : undefined;
        await window.musehub.popoutAccount({
          accountId: found.id,
          url: found.url || btn.dataset.dockUrl,
          title: `AIHUB · ${found.name}`,
          x: sx,
          y: sy,
          width: popW,
          height: popH,
        });
        showStudioToast(`↗ 已将「${found.name}」移出为外部独立窗口（可拖到副屏）`);
      } catch (err) {
        showStudioToast(`弹出独立窗口失败：${err?.message || err}`);
      } finally {
        btn.dataset.popping = '';
      }
    });
    btn.addEventListener('click', async () => {
      const act = btn.dataset.dockAction;
      if (act === 'group') {
        if (typeof window.AIHUBOpenContactsChat === 'function') {
          window.AIHUBOpenContactsChat();
          return;
        }
        const nav = document.querySelector('.studio-nav-btn[data-wb-view="collab"]');
        if (nav) { nav.click(); return; }
        return openStudioModal('relay');
      }
      if (act === 'office') {
        const nav = document.querySelector('.studio-nav-btn[data-wb-view="overview"]');
        if (nav) { nav.click(); return; }
        return openFleetBoard();
      }
      if (act === 'cookie') return openCookieModal();
      const plat = btn.dataset.dockPlatform;
      if (!plat) return;
      document.querySelector('.studio-nav-btn[data-wb-view="workspace"]')?.click();
      const accts = await getAccounts();
      let found = accts.find((a) => a.platform === plat);
      if (!found) {
        found = await window.musehub.addAccount({
          platform: plat,
          name: btn.dataset.dockName || plat,
          url: btn.dataset.dockUrl,
          proxy: '',
          note: '从底部 Dock 快捷接入',
        });
        showStudioToast(`✨ 已自动接入并打开 ${found.name}`);
        if (typeof window.refreshState === 'function') {
          await window.refreshState();
        } else {
          location.reload();
          return;
        }
      }
      const splitCount = getDockSplitCount();
      if (splitCount > 1) {
        if (typeof window.ensureWebview === 'function') {
          try { window.ensureWebview(found); } catch {}
        }
        if (!dockSplitSlots.includes(found.id)) {
          if (dockSplitSlots.length >= splitCount) dockSplitSlots.shift();
          dockSplitSlots.push(found.id);
        }
        applyDockSplitGrid();
        showStudioToast(`◫ 分屏已加入 ${found.name} (${dockSplitSlots.length}/${splitCount} 屏)`);
        return;
      }
      dockSplitSlots = [];
      applyDockSplitGrid();
      const railBtn = document.querySelector(`.rail-item[data-platform="${plat}"]`);
      if (railBtn) railBtn.click();
      setTimeout(() => {
        const item = document.querySelector(`.acct-card[data-id="${found.id}"], .acct-item[data-id="${found.id}"]`);
        if (item) item.click();
        else if (typeof window.activateAccount === 'function') window.activateAccount(found.id);
      }, 60);
    });
  });
})();
