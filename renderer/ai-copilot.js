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
