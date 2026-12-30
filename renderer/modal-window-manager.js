/* ===== Universal Secondary Modal / Sub-Window Manager =====
 * Guarantees across ALL secondary dialogs, overlays & drawers in AIHUB:
 * 1. Every secondary modal (.modal, #contactsChatOverlay, #csCanvasModal, .cc-picker-modal,
 *    #aiAgentClassic, dynamic modals) gets a "−" (缩小/最小化) button into a bottom-right tray (#aihubMinTray).
 * 2. Capture-phase close handler so "✕" / Escape ALWAYS closes immediately (0 dead zones, survives live DOM re-renders).
 * 3. Every .modal-hdr is freely draggable so secondary panels never block content underneath.
 * 4. Automatically pauses Win32 embedded slots when a modal opens and restores them when closed/minimized.
 */
(function initModalWindowManager() {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const minimizedMap = new Map(); // key -> { el, title, closeFn }
  let autoIdSeq = 1;

  function ensureStylesAndTray() {
    if (!document.getElementById('aihubModalWinStyle')) {
      const st = document.createElement('style');
      st.id = 'aihubModalWinStyle';
      st.textContent = `
        #aihubMinTray {
          position: fixed; right: 16px; bottom: 14px; z-index: 12000;
          display: flex; flex-wrap: wrap-reverse; justify-content: flex-end; gap: 8px;
          max-width: min(78vw, 860px); pointer-events: none;
          -webkit-app-region: no-drag !important;
        }
        #aihubMinTray:empty { display: none; }
        .mw-min-pill {
          pointer-events: auto;
          height: 34px; padding: 0 6px 0 12px; border-radius: 999px;
          background: rgba(15, 23, 42, 0.92); color: #f8fafc;
          border: 1px solid rgba(96, 165, 250, 0.55);
          box-shadow: 0 10px 26px rgba(15, 23, 42, 0.32);
          display: inline-flex; align-items: center; gap: 8px;
          font-size: 12px; font-weight: 700; cursor: pointer;
          transition: transform 0.14s ease, border-color 0.14s ease;
        }
        .mw-min-pill:hover { transform: translateY(-2px); border-color: #60a5fa; }
        .mw-min-pill-title { max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .mw-min-pill-restore {
          font-size: 11px; padding: 2px 7px; border-radius: 999px;
          background: rgba(59, 130, 246, 0.25); color: #93c5fd;
        }
        .mw-min-pill-x {
          width: 22px; height: 22px; border-radius: 50%; border: none;
          background: rgba(255, 255, 255, 0.1); color: #cbd5e1;
          font-size: 11px; font-weight: 800; cursor: pointer;
          display: inline-flex; align-items: center; justify-content: center;
        }
        .mw-min-pill-x:hover { background: #ef4444; color: #fff; }
        .is-mw-minimized { display: none !important; }
        .modal-hdr { cursor: grab; user-select: none; }
        .modal-hdr:active { cursor: grabbing; }
        .mw-hdr-actions { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; }
        .mw-ctrl-btn {
          width: 30px; height: 28px; border-radius: 8px;
          border: 1px solid var(--border, rgba(148,163,184,0.28));
          background: var(--surface-2, rgba(148,163,184,0.12));
          color: var(--text, inherit); font-size: 14px; font-weight: 800;
          display: inline-flex; align-items: center; justify-content: center;
          cursor: pointer !important; pointer-events: auto !important;
          -webkit-app-region: no-drag !important; flex-shrink: 0;
        }
        .mw-ctrl-btn:hover { background: rgba(59, 130, 246, 0.16); color: #3b82f6; }
        .mw-ctrl-btn.is-close:hover, .modal-hdr .close-modal:hover {
          background: #fee2e2 !important; color: #dc2626 !important; border-color: #fca5a5 !important;
        }
      `;
      document.head.appendChild(st);
    }
    let tray = document.getElementById('aihubMinTray');
    if (!tray && document.body) {
      tray = document.createElement('div');
      tray.id = 'aihubMinTray';
      document.body.appendChild(tray);
    }
    return tray;
  }

  function getElementKey(el) {
    if (!el) return '';
    if (!el.id) el.id = `aihub_dyn_modal_${autoIdSeq++}`;
    return el.id;
  }

  function extractModalTitle(el) {
    if (!el) return '功能窗口';
    if (el.dataset?.mwTitle) return el.dataset.mwTitle;
    const h = el.querySelector('.modal-hdr h3, .cc-topbar strong, .aia-title, strong');
    return (h?.textContent || '功能窗口').trim().slice(0, 28);
  }

  function syncNativeSlotsAfterModalChange() {
    setTimeout(() => {
      const anyBlockingModal = Array.from(document.querySelectorAll('.modal, #contactsChatOverlay, #csCanvasModal, .cc-picker-modal')).some((el) => {
        if (el.classList.contains('hidden') || el.classList.contains('is-mw-minimized')) return false;
        if (el.id === 'contactsChatOverlay' && el.classList.contains('is-popout-full')) return false;
        return el.offsetParent !== null;
      });
      if (anyBlockingModal) window.musehub?.hideAllWindowSlots?.();
      else window.AIHUBSlim?.syncDockedWindows?.();
    }, 25);
  }

  function closeModalElement(el) {
    if (!el) return false;
    document.querySelectorAll('#floatDragShield').forEach((s) => s.remove());
    const key = el.id || '';
    if (key) minimizedMap.delete(key);
    el.classList.remove('is-mw-minimized');

    if (el.id === 'csCanvasModal' || el.classList.contains('cc-picker-modal') || el.dataset?.mwDynamic === '1') {
      el.remove();
    } else if (el.id === 'aiAgentClassic') {
      el.classList.add('hidden');
      try { localStorage.setItem('aihub_ai_agent_open_classic_v1', '0'); } catch {}
    } else {
      el.classList.add('hidden');
      const card = el.querySelector('.modal-card');
      if (card) card.style.transform = '';
    }
    renderTray();
    syncNativeSlotsAfterModalChange();
    return true;
  }

  function minimizeElement(el, customTitle = '') {
    if (!el) return;
    const key = getElementKey(el);
    const title = customTitle || extractModalTitle(el);
    el.classList.add('is-mw-minimized');
    minimizedMap.set(key, { el, title });
    renderTray();
    syncNativeSlotsAfterModalChange();
  }

  function restoreMinimized(key) {
    const rec = minimizedMap.get(key);
    if (!rec || !rec.el) {
      minimizedMap.delete(key);
      renderTray();
      return;
    }
    if (!document.body.contains(rec.el)) {
      minimizedMap.delete(key);
      renderTray();
      return;
    }
    rec.el.classList.remove('is-mw-minimized', 'hidden');
    minimizedMap.delete(key);
    renderTray();
    syncNativeSlotsAfterModalChange();
  }

  function clearMinimized(key) {
    if (minimizedMap.delete(key)) renderTray();
  }

  function renderTray() {
    const tray = ensureStylesAndTray();
    if (!tray) return;
    tray.innerHTML = Array.from(minimizedMap.entries()).map(([key, rec]) => `
      <div class="mw-min-pill" data-mw-restore="${esc(key)}" title="点击恢复展开「${esc(rec.title)}」">
        <span class="mw-min-pill-title">${esc(rec.title)}</span>
        <span class="mw-min-pill-restore">展开 ▴</span>
        <button type="button" class="mw-min-pill-x" data-mw-kill="${esc(key)}" title="直接关闭">✕</button>
      </div>
    `).join('');
  }

  function enhanceModalRoot(modalEl) {
    if (!modalEl || modalEl._mwEnhanced) return;
    modalEl._mwEnhanced = true;
    const card = modalEl.querySelector('.modal-card, .cc-picker-card') || (modalEl.id === 'aiAgentClassic' ? modalEl : null);
    if (!card) return;
    const hdr = card.querySelector('.modal-hdr, .aia-hdr') || (modalEl.classList.contains('cc-picker-modal') ? card.firstElementChild : null);
    if (!hdr) return;

    // Inject "−" minimize button right before the close button if not already present
    if (!hdr.querySelector('[data-mw-min]')) {
      const closeBtn = hdr.querySelector('.close-modal, [data-pk-close], [data-aia="close"], #qtCloseX');
      const minBtn = document.createElement('button');
      minBtn.type = 'button';
      minBtn.className = 'mw-ctrl-btn';
      minBtn.setAttribute('data-mw-min', '1');
      minBtn.title = '缩小到右下角悬浮条（不丢失当前内容与进度）';
      minBtn.textContent = '−';
      if (closeBtn && closeBtn.parentElement === hdr) {
        const wrap = document.createElement('div');
        wrap.className = 'mw-hdr-actions';
        hdr.insertBefore(wrap, closeBtn);
        wrap.appendChild(minBtn);
        closeBtn.classList.add('mw-ctrl-btn', 'is-close');
        wrap.appendChild(closeBtn);
      } else if (closeBtn && closeBtn.parentElement) {
        closeBtn.parentElement.insertBefore(minBtn, closeBtn);
      } else {
        hdr.appendChild(minBtn);
      }
    }

    // Make modal card smoothly draggable by its header (rAF-throttled + webview pointer-events shield)
    if (modalEl.id !== 'aiAgentClassic') {
      let dx = 0, dy = 0;
      hdr.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || ev.target.closest('button, input, select, textarea, a')) return;
        ev.preventDefault();
        try { hdr.setPointerCapture(ev.pointerId); } catch {}
        document.body.classList.add('is-dragging-ui');
        card.style.willChange = 'transform';
        const sx = ev.clientX - dx, sy = ev.clientY - dy;
        let rafId = 0;
        const onMove = (e) => {
          dx = e.clientX - sx;
          dy = e.clientY - sy;
          if (!rafId) {
            rafId = requestAnimationFrame(() => {
              rafId = 0;
              card.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
            });
          }
        };
        const onUp = () => {
          if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
          document.body.classList.remove('is-dragging-ui');
          card.style.willChange = '';
          try { hdr.releasePointerCapture(ev.pointerId); } catch {}
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          window.removeEventListener('blur', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        window.addEventListener('blur', onUp);
      });
    }
  }

  function scanAllModals() {
    ensureStylesAndTray();
    document.querySelectorAll('.modal, .cc-picker-modal, #aiAgentClassic').forEach(enhanceModalRoot);
    // Also enhance dynamic inline fixed modals (e.g., Add Agent modal in slim-workspace.js / member modal in slim-chat.js)
    document.querySelectorAll('body > div').forEach((div) => {
      if (div._mwEnhanced || div.id === 'appShell' || div.id === 'slimRoot' || div.id === 'toast' || div.id === 'aihubMinTray' || div.id === 'contactsChatOverlay' || div.id === 'csCanvasModal') return;
      const st = div.style;
      if (st && st.position === 'fixed' && (st.inset === '0px' || st.inset === '0')) {
        const closeTrigger = div.querySelector('[data-ag-close], [data-slm-close], [data-m-close]');
        if (closeTrigger) {
          div._mwEnhanced = true;
          div.dataset.mwDynamic = '1';
          div.style.zIndex = '10600';
          div.style.webkitAppRegion = 'no-drag';
          const hdrRow = closeTrigger.parentElement;
          if (hdrRow && !hdrRow.querySelector('[data-mw-min]')) {
            const minBtn = document.createElement('button');
            minBtn.type = 'button';
            minBtn.className = 'mw-ctrl-btn';
            minBtn.setAttribute('data-mw-min', '1');
            minBtn.title = '缩小到右下角';
            minBtn.textContent = '−';
            const grp = document.createElement('div');
            grp.style.cssText = 'display:inline-flex;gap:6px;align-items:center;';
            hdrRow.insertBefore(grp, closeTrigger);
            grp.appendChild(minBtn);
            grp.appendChild(closeTrigger);
          }
        }
      }
    });
  }

  const OPENER_TO_MODAL = {
    btnOpenProTools: 'modalProTools',
    btnOpenBatchSkills: 'modalBatchSkills',
    btnOpenCookies: 'modalCookies',
    btnOpenDesktop: 'modalDesktop',
    btnOpenMcp: 'modalMcp',
    btnOpenStudioHub: 'modalStudioHub',
    btnOpenFleetBoard: 'modalFleetBoard',
    btnAddAccount: 'modalAccount',
    btnBatchAdd: 'modalBatchAdd',
    btnOpenDispatch: 'modalDispatch',
    btnQuickTranslate: 'modalQuickTranslate',
    btnOpenContactsChat: 'contactsChatOverlay',
    btnAddCustomPlatform: 'modalAddPlatform',
    btnOpenAiCopilot: 'aiAgentClassic',
  };

  function bindGlobalHandlers() {
    // Capture-phase click guarantees 100% instant response on every Minimize (—), Close (✕) & Opener button!
    document.addEventListener('click', (ev) => {
      const opener = ev.target.closest?.('button[id]');
      if (opener && OPENER_TO_MODAL[opener.id] && minimizedMap.has(OPENER_TO_MODAL[opener.id])) {
        restoreMinimized(OPENER_TO_MODAL[opener.id]);
      }

      const killPill = ev.target.closest?.('[data-mw-kill]');
      if (killPill) {
        ev.preventDefault(); ev.stopPropagation();
        const key = killPill.dataset.mwKill;
        const rec = minimizedMap.get(key);
        if (rec?.el) closeModalElement(rec.el);
        else { minimizedMap.delete(key); renderTray(); }
        return;
      }
      const restorePill = ev.target.closest?.('[data-mw-restore]');
      if (restorePill) {
        ev.preventDefault(); ev.stopPropagation();
        restoreMinimized(restorePill.dataset.mwRestore);
        return;
      }

      const minBtn = ev.target.closest?.('[data-mw-min]');
      if (minBtn) {
        const host = minBtn.closest('.cc-picker-modal, .modal, #contactsChatOverlay, #csCanvasModal, #aiAgentClassic, [data-mw-dynamic="1"]');
        if (host) {
          ev.preventDefault(); ev.stopPropagation();
          minimizeElement(host);
          return;
        }
      }

      const closeBtn = ev.target.closest?.('.close-modal, [data-close], [data-pk-close], [data-ag-close], [data-slm-close], [data-m-close], #qtCloseX, #qtCloseBtn, #ccCloseOverlay, #csBtnCloseModal');
      if (closeBtn) {
        const targetId = closeBtn.dataset?.close;
        const host = (targetId && document.getElementById(targetId))
          || closeBtn.closest('.cc-picker-modal, .modal, #contactsChatOverlay, #csCanvasModal, [data-mw-dynamic="1"]');
        if (host) {
          ev.preventDefault(); ev.stopPropagation();
          closeModalElement(host);
        }
      }
    }, true);

    // Escape closes the topmost visible secondary modal/overlay
    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      const candidates = Array.from(document.querySelectorAll('[data-mw-dynamic="1"], .cc-picker-modal, #csCanvasModal, .modal:not(.hidden), #contactsChatOverlay:not(.hidden):not(.is-popout-full)'))
        .filter((el) => !el.classList.contains('is-mw-minimized') && el.offsetParent !== null);
      if (candidates.length) {
        ev.preventDefault();
        closeModalElement(candidates[candidates.length - 1]);
      }
    });

    // Observe DOM mutations: auto-enhance newly created modals AND auto-unminimize if code re-opens a minimized modal!
    const obs = new MutationObserver((mutations) => {
      let needScan = false;
      for (const m of mutations) {
        if (m.type === 'childList' && m.addedNodes.length) needScan = true;
        if (m.type === 'attributes' && m.attributeName === 'class' && m.target instanceof HTMLElement) {
          const el = m.target;
          if (el.id && minimizedMap.has(el.id) && !el.classList.contains('hidden') && !el.classList.contains('is-mw-minimized')) {
            minimizedMap.delete(el.id);
            renderTray();
          }
          syncNativeSlotsAfterModalChange();
        }
      }
      if (needScan) scanAllModals();
    });
    obs.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  window.AIHUBModalWin = {
    minimizeElement,
    restoreMinimized,
    closeModalElement,
    clearMinimized,
    scanAllModals,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { scanAllModals(); bindGlobalHandlers(); });
  } else {
    scanAllModals();
    bindGlobalHandlers();
  }
})();
