/* ===== Batch Skills Installer for AIHUB (Chat Mode + Skills Page Import Mode) ===== */
(function initBatchSkills() {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const bs = {
    mode: 'chat', // 'chat' | 'page'
    skills: [],
    selectedSkillFiles: new Set(),
    accounts: [],
    selectedAcctIds: new Set(),
    search: '',
  };

  function toast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(el._bsTimer);
    el._bsTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function logLine(text, reset = false) {
    const el = $('bsLog');
    if (!el) return;
    const now = new Date();
    const t = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    const line = `[${t}] ${text}`;
    el.textContent = reset ? line : `${el.textContent}\n${line}`;
    el.scrollTop = el.scrollHeight;
  }

  function getWebview(accountId) {
    return document.querySelector(`webview[data-account-id="${accountId}"]`) ||
      document.querySelector(`.wv-cell[data-id="${accountId}"] webview`);
  }

  async function sendPromptToAccount(acc, text) {
    if (typeof window.injectPromptIntoAccount === 'function') {
      try {
        const r = await window.injectPromptIntoAccount(acc.id, text, true);
        if (r && r.ok !== false) return { ok: true };
      } catch {}
    }
    const wv = getWebview(acc.id);
    if (!wv) return { ok: false, error: '窗口未预热（请先点击「⚡ 预热已选」）' };
    const payload = JSON.stringify(String(text || ''));
    const js = `(() => {
      const txt = ${payload};
      const sels = ['textarea', '[contenteditable="true"][role="textbox"]', 'div[contenteditable="true"]'];
      let el = null;
      for (const s of sels) {
        const nodes = [...document.querySelectorAll(s)].filter(n => n.offsetParent !== null);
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
      setTimeout(() => {
        const btn = document.querySelector('button[type="submit"], button[aria-label*="Send"], button[aria-label*="发送"], button[data-testid*="send"]');
        if (btn && !btn.disabled) btn.click();
        else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      }, 180);
      return { ok: true };
    })()`;
    try { return await wv.executeJavaScript(js, true); }
    catch (e) { return { ok: false, error: e.message || String(e) }; }
  }

  function switchTopTab(tab) {
    document.querySelectorAll('[data-bs-top]').forEach((b) => b.classList.toggle('is-active', b.dataset.bsTop === tab));
    $('bsPaneInstall')?.classList.toggle('hidden', tab !== 'install');
    $('bsPaneLibrary')?.classList.toggle('hidden', tab !== 'library');
    if (tab === 'library') renderLibrary();
  }

  const SKILL_ZH_MAP = {
    'animate': '从零设计和实现网页动画：确定该不该动、用什么曲线和时长、怎么打断和退出。',
    'animate-expo': 'React Native / Expo 移动端动画与手势交互开发指南（Reanimated / 触觉反馈）。',
    'animation-performance': '保持动画 60fps 不掉帧：仅动画合成属性、避免主线程卡顿、排查动画性能瓶颈。',
    'animation-vocabulary': '动效术语反查词典：把口语描述的动画效果翻译成专业动效术语。',
    'apple-design': 'Apple（macOS / iOS）风格界面设计：毛玻璃材质、弹簧物理手感、字体与留白规范。',
    'ask-emil': '不知道用哪个设计技能？向它提问，自动为你推荐最适合的技能组合。',
    'ask-sonner': 'Sonner 轻提示组件（Toast）使用与排错指南（弹窗层级、暗黑模式、样式等）。',
    'banner-design': '社交媒体、广告、官网首屏和印刷海报 Banner 设计方案与艺术方向指导。',
    'brand': '品牌视觉规范、语气调性、营销文案与品牌一致性管理。',
    'break-ui': '界面极限压测：用超长昵称、空数据、多语言和极大数字找出撑破布局的 Bug 并修复。',
    'choreograph': '编排多个元素的联动进场动画与节奏顺序。',
    'design': '综合设计技能：品牌标识、设计 Token、Logo、演示文稿与社媒配图。',
    'design-system': '三层设计 Token 架构、CSS 变量规范、组件规格与字体间距体系。',
    'emil-design-eng': 'Emil Kowalski 的界面打磨哲学：按压反馈、弹窗原点、悬停与微交互细节。',
    'find-animation-opportunities': '只读扫描代码，找出界面里适合补加微交互动画的地方并给出具体参数。',
    'fix-layout-shift': '排查并修复页面加载或切换时的布局抖动与跳变（CLS）。',
    'gestures': '丝滑跟手的拖拽、滑动、抽屉、下拉刷新等手势交互开发。',
    'impeccable': '62 条界面质量评审与精修规则：审查视觉层级、对比度、排版、留白与可用性。',
    'improve-animations': '全面体检现有项目的动画代码，输出分优先级的优化改造清单。',
    'interrupt-ui': '确保所有弹窗、菜单、抽屉动画都能在半途中随时打断不卡死、不闪烁。',
    'learn-taste': '总结和沉淀你的个人审美偏好，让后续生成的界面更符合你的品味。',
    'mobile-native': '让网页/应用拥有原生 App 般的手感与移动端适配细节。',
    'pick-ui-library': '根据项目需求帮你挑选最合适的 UI 组件库。',
    'prototype': '快速制作多个交互原型方案用于对比挑选。',
    'remove-animations': '删掉界面里多余、拖慢操作节奏的装饰性动画。',
    'review-animations': '审查现有动画的缓动曲线、时长和交互手感，输出前后对比改进建议。',
    'slides': '制作高颜值交互式 HTML 演示文稿与图表幻灯片。',
    'taste-copywriting': '写出自然、克制、像真人一样的网站与产品界面文案。',
    'taste-skill': '高品味前端设计约束：防止 AI 生成千篇一律的廉价模板页面。',
    'ui-research': '开发前调研优秀产品的组件状态、键盘交互与动效做法并给出推荐方案。',
    'ui-styling': '使用 shadcn/ui + Tailwind CSS 快速构建美观且无障碍的现代界面。',
    'ui-ux-pro-max': '按行业和产品风格生成整套配色、字体搭配、组件与页面 UX 规范。',
    'write-swift': '现代 Swift / Swift 6 并发安全与 Apple 原生应用开发最佳实践。',
  };

  function getSkillZhDesc(s) {
    if (SKILL_ZH_MAP[s.name]) return SKILL_ZH_MAP[s.name];
    return s.description || '本地 SKILL.md 技能包（暂无中文说明）';
  }

  function renderLibrary() {
    const grid = $('bsLibGrid');
    const badge = $('bsLibCountBadge');
    if (badge) badge.textContent = String(bs.skills.length);
    if (!grid) return;
    const q = ($('bsLibSearch')?.value || '').trim().toLowerCase();
    const list = bs.skills.filter((s) => !q || `${s.name} ${getSkillZhDesc(s)} ${s.description || ''}`.toLowerCase().includes(q));
    if (!list.length) {
      grid.innerHTML = '<div class="wb-empty">未找到匹配的本地技能</div>';
      return;
    }
    grid.innerHTML = list.map((s) => {
      const zh = getSkillZhDesc(s);
      return `
      <div class="bs-lib-card">
        <div class="bs-lib-hdr">
          <strong class="bs-lib-name">${esc(s.name)}</strong>
          <div style="display:flex;gap:4px;">
            ${!SKILL_ZH_MAP[s.name] && s.description ? `<button type="button" class="btn-ghost btn-xs" data-lib-trans="${esc(s.name)}" data-lib-orig="${esc(s.description)}">译</button>` : ''}
            <button type="button" class="btn-ghost btn-xs" data-lib-copy="${esc(s.name)}">复制名</button>
          </div>
        </div>
        <div class="bs-lib-desc" data-lib-desc="${esc(s.name)}">${esc(zh)}</div>
        <div class="bs-lib-ftr">
          <span class="wb-mono bs-lib-path" title="${esc(s.dir || '')}">${esc(s.dir ? s.dir.split(/[\\/]/).slice(-2).join('/') : '')}</span>
          <button type="button" class="btn-primary btn-xs" data-lib-pick="${esc(s.skillFile)}">勾选去安装</button>
        </div>
      </div>`;
    }).join('');
    grid.querySelectorAll('[data-lib-trans]').forEach((b) => b.addEventListener('click', async () => {
      const res = await window.musehub?.translateText?.({ text: b.dataset.libOrig, targetLang: 'zh-CN' });
      if (res?.ok && res.translated) {
        const descEl = grid.querySelector(`[data-lib-desc="${CSS.escape(b.dataset.libTrans)}"]`);
        if (descEl) descEl.textContent = res.translated;
        toast('✅ 已翻译成中文');
      } else {
        toast(`翻译失败: ${res?.error || '网络不可用'}`);
      }
    }));
    grid.querySelectorAll('[data-lib-copy]').forEach((b) => b.addEventListener('click', async () => {
      await window.musehub?.copyText?.(b.dataset.libCopy);
      toast(`已复制技能名：${b.dataset.libCopy}`);
    }));
    grid.querySelectorAll('[data-lib-pick]').forEach((b) => b.addEventListener('click', () => {
      bs.selectedSkillFiles.add(b.dataset.libPick);
      renderSkillList();
      switchTopTab('install');
      toast('已勾选该技能，选择目标 Muse 号即可安装');
    }));
  }

  function renderSkillList() {
    const badge = $('bsLibCountBadge');
    if (badge) badge.textContent = String(bs.skills.length);
    const box = $('bsLocalSkillList');
    if (!box) return;
    const q = bs.search.trim().toLowerCase();
    const list = bs.skills.filter((s) => !q || `${s.name} ${s.description || ''}`.toLowerCase().includes(q));
    if (!list.length) {
      box.innerHTML = `<div class="wb-empty">${bs.skills.length ? '无匹配的本地技能' : '未扫描到本地 SKILL.md 文件'}</div>`;
      return;
    }
    box.innerHTML = list.map((s) => {
      const checked = bs.selectedSkillFiles.has(s.skillFile);
      return `<label class="bs-skill-item">
        <input type="checkbox" data-bs-skill="${esc(s.skillFile)}" ${checked ? 'checked' : ''} />
        <div>
          <strong>${esc(s.name)}</strong>
          <small>${esc((s.description || s.dir || '').slice(0, 90))}</small>
        </div>
      </label>`;
    }).join('');
    box.querySelectorAll('[data-bs-skill]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const f = chk.dataset.bsSkill;
        if (chk.checked) bs.selectedSkillFiles.add(f);
        else bs.selectedSkillFiles.delete(f);
      });
    });
  }

  function renderAccountList() {
    const box = $('bsAccountList');
    if (!box) return;
    if (!bs.accounts.length) {
      box.innerHTML = '<div class="wb-empty">暂无账号，请先添加 Muse 账号</div>';
      return;
    }
    box.innerHTML = bs.accounts.map((a) => {
      const checked = bs.selectedAcctIds.has(a.id);
      const online = Boolean(getWebview(a.id));
      return `<label class="bs-acct-chip ${checked ? 'checked' : ''}">
        <input type="checkbox" data-bs-acct="${esc(a.id)}" ${checked ? 'checked' : ''} />
        <span class="wb-dot ${online ? 'ok' : 'muted'}"></span>
        <span>${esc(a.name)}</span>
      </label>`;
    }).join('');
    box.querySelectorAll('[data-bs-acct]').forEach((chk) => {
      chk.addEventListener('change', () => {
        const id = chk.dataset.bsAcct;
        if (chk.checked) bs.selectedAcctIds.add(id);
        else bs.selectedAcctIds.delete(id);
        chk.closest('.bs-acct-chip')?.classList.toggle('checked', chk.checked);
      });
    });
  }

  function setMode(mode) {
    bs.mode = mode === 'page' ? 'page' : 'chat';
    document.querySelectorAll('#modalBatchSkills .bs-mode-btn').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.bsMode === bs.mode);
    });
    $('bsPageUrlWrap')?.classList.toggle('hidden', bs.mode !== 'page');
    const runBtn = $('btnBsRun');
    if (runBtn) runBtn.textContent = bs.mode === 'chat' ? '🚀 对话式批量发送安装' : '📂 打开技能页并复制技能包';
  }

  async function buildBundle() {
    const urls = ($('bsGithubUrls')?.value || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const files = Array.from(bs.selectedSkillFiles);
    const localDocs = files.length ? await window.musehub?.readLocalSkills?.(files) : [];
    if (!urls.length && !localDocs.length) return null;

    const parts = [
      '请学习并安装以下技能规范（Skills），完成后回复「已安装技能：名称列表」以便主控确认：',
    ];
    if (urls.length) {
      parts.push('\n## GitHub 技能链接\n' + urls.map((u, i) => `${i + 1}. ${u}`).join('\n'));
    }
    if (localDocs.length) {
      parts.push('\n## 本地技能定义 (SKILL.md)');
      localDocs.forEach((doc, i) => {
        const snippet = String(doc.content || '').trim().slice(0, 2200);
        parts.push(`\n### 技能 ${i + 1}: ${doc.name}\n${snippet}`);
      });
    }
    return {
      prompt: parts.join('\n'),
      urls,
      localDocs,
      summary: `${localDocs.length} 个本地技能 + ${urls.length} 个 GitHub 链接`,
    };
  }

  async function openModal() {
    $('modalBatchSkills')?.classList.remove('hidden');
    setMode(bs.mode);
    try {
      const [skills, st] = await Promise.all([
        window.musehub?.listLocalSkills?.(),
        window.musehub?.getState?.(),
      ]);
      bs.skills = Array.isArray(skills) ? skills : [];
      bs.accounts = Array.isArray(st?.accounts) ? st.accounts : [];
      if (!bs.selectedAcctIds.size) {
        const muses = bs.accounts.filter((a) => a.platform === 'muse');
        (muses.length ? muses : bs.accounts).forEach((a) => bs.selectedAcctIds.add(a.id));
      }
      renderSkillList();
      renderAccountList();
      logLine(`已扫描 ${bs.skills.length} 个本地技能，加载 ${bs.accounts.length} 个账号。`, true);
    } catch (e) {
      logLine(`加载失败：${e.message || e}`, true);
    }
  }

  async function runInstall() {
    const targets = bs.accounts.filter((a) => bs.selectedAcctIds.has(a.id));
    if (!targets.length) return toast('请至少勾选 1 个目标账号');
    const bundle = await buildBundle();
    if (!bundle) return toast('请至少勾选 1 个本地技能或填写 1 个 GitHub 链接');

    if (bs.mode === 'chat') {
      logLine(`开始对话式批量安装（${bundle.summary}）-> ${targets.length} 个账号...`, true);
      let okCnt = 0;
      for (const acc of targets) {
        if (!getWebview(acc.id) && typeof window.ensureWebview === 'function') {
          try { window.ensureWebview(acc); } catch {}
        }
        const res = await sendPromptToAccount(acc, bundle.prompt);
        if (res.ok) { okCnt++; logLine(`✅ ${acc.name}: 已发送技能安装指令`); }
        else logLine(`⚠️ ${acc.name}: ${res.error || '发送失败'}`);
      }
      toast(`批量安装指令已发送：${okCnt}/${targets.length} 成功`);
      return;
    }

    // Mode 2: Skills page batch import
    const pageUrl = ($('bsSkillsPageUrl')?.value || '').trim();
    const copyContent = bundle.urls.length && !bundle.localDocs.length ? bundle.urls.join('\n') : bundle.prompt;
    await window.musehub?.copyText?.(copyContent);
    logLine(`已复制技能包（${bundle.summary}）到剪贴板，开始为 ${targets.length} 个账号打开技能页...`, true);
    for (const acc of targets) {
      if (!getWebview(acc.id) && typeof window.ensureWebview === 'function') {
        try { window.ensureWebview(acc); } catch {}
      }
      const wv = getWebview(acc.id);
      if (!wv) {
        logLine(`⚠️ ${acc.name}: 窗口尚未预热，请先点击「⚡ 预热已选」`);
        continue;
      }
      try {
        if (pageUrl) {
          wv.loadURL(pageUrl);
          logLine(`✅ ${acc.name}: 已跳转 ${pageUrl}`);
        } else {
          const navRes = await wv.executeJavaScript(`(() => {
            const links = [...document.querySelectorAll('a, button, [role="tab"], [role="menuitem"]')];
            const hit = links.find(el => /(技能|skills|skill\s*store|插件)/i.test((el.innerText || el.getAttribute('aria-label') || '').trim()));
            if (hit) { hit.click(); return { ok: true, via: 'click' }; }
            const target = location.origin.replace(/\\/$/, '') + '/skills';
            location.href = target;
            return { ok: true, via: target };
          })()`, true);
          logLine(`✅ ${acc.name}: 已进入技能页 (${navRes?.via || 'auto'})`);
        }
      } catch (e) {
        logLine(`⚠️ ${acc.name}: 跳转失败 - ${e.message || e}`);
      }
    }
    logLine('💡 提示：技能内容已在剪贴板中可直接粘贴，也可点上方「📁 打开本地技能目录」直接拖入 SKILL.md。');
    toast('✅ 已复制技能包并打开所选账号技能页');
  }

  function init() {
    document.querySelectorAll('[data-bs-top]').forEach((b) => b.addEventListener('click', () => switchTopTab(b.dataset.bsTop)));
  $('bsLibSearch')?.addEventListener('input', () => renderLibrary());
  $('btnBsLibOpenDir')?.addEventListener('click', () => window.musehub?.openLocalSkillsDir?.());
  $('btnOpenBatchSkills')?.addEventListener('click', openModal);
    document.querySelectorAll('#modalBatchSkills .bs-mode-btn').forEach((b) => {
      b.addEventListener('click', () => setMode(b.dataset.bsMode));
    });
    const searchEl = $('bsSkillSearch');
    if (searchEl) {
      const apply = () => { bs.search = searchEl.value; renderSkillList(); };
      searchEl.addEventListener('input', (e) => { if (!e.isComposing) apply(); });
      searchEl.addEventListener('compositionend', apply);
    }
    $('btnOpenLocalSkillsDir')?.addEventListener('click', async () => {
      const r = await window.musehub?.openLocalSkillsDir?.();
      toast(r?.dir ? `已打开目录：${r.dir}` : '已打开本地技能目录');
    });
    $('btnBsSelectAllMuse')?.addEventListener('click', () => {
      const muses = bs.accounts.filter((a) => a.platform === 'muse');
      (muses.length ? muses : bs.accounts).forEach((a) => bs.selectedAcctIds.add(a.id));
      renderAccountList();
    });
    $('btnBsWarmup')?.addEventListener('click', () => {
      const targets = bs.accounts.filter((a) => bs.selectedAcctIds.has(a.id));
      if (!targets.length) return toast('请先勾选目标账号');
      if (typeof window.ensureWebview !== 'function') return toast('预热接口未就绪');
      let cnt = 0;
      targets.forEach((acc) => { if (!getWebview(acc.id)) { try { window.ensureWebview(acc); cnt++; } catch {} } });
      logLine(cnt ? `⚡ 正在后台预热 ${cnt} 个账号窗口（约 3~5 秒就绪）...` : '✅ 所选账号窗口均已在线');
      setTimeout(renderAccountList, 1200);
      setTimeout(renderAccountList, 3500);
    });
    $('btnBsCopyBundle')?.addEventListener('click', async () => {
      const bundle = await buildBundle();
      if (!bundle) return toast('请先选择技能或粘贴 GitHub 链接');
      await window.musehub?.copyText?.(bundle.prompt);
      logLine(`📋 已复制技能包（${bundle.summary}）到剪贴板`);
      toast('✅ 已复制技能包内容');
    });
    $('btnBsRun')?.addEventListener('click', runInstall);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
