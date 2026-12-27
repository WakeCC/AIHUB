/* ===== Free Drag-to-Stage (Tile Grid OR Floating Resizable Window) & Dock Brand Icons ===== */
(function initStageDrag() {
  const $ = (id) => document.getElementById(id);
  const floatState = new Map(); // accountId -> { x, y, w, h, z, maximized, prev }
  let topZ = 20;
  let draggingAcctId = null;

  const toast = (m) => { if (typeof window.showToast === 'function') window.showToast(m); };

  function forceClearDragLocks() {
    document.querySelectorAll('#floatDragShield').forEach((el) => el.remove());
    document.body.classList.remove('is-float-dragging', 'is-resizing', 'is-stage-dragging', 'is-heavy-float-drag');
    document.querySelectorAll('#webviewHost .wv-cell.wv-float-tile.is-dragging').forEach((c) => {
      c.classList.remove('is-dragging');
      c.style.transform = '';
    });
  }

  function closeFloatCell(cell) {
    if (!cell) return;
    forceClearDragLocks();
    const accountId = cell.dataset.accountId;
    if (accountId) floatState.delete(accountId);
    cell.classList.remove('wv-float-tile', 'is-dragging', 'wv-float-rescue-pulse');
    cell.style.cssText = '';
    cell.classList.add('wv-hidden');
    cell.querySelectorAll('webview').forEach((wv) => {
      try { wv.setAudioMuted(true); } catch {}
      try { wv.stop(); } catch {}
      try { wv.setZoomFactor(1); } catch {}
    });
    const zl = cell.querySelector('[data-role="zoom"]');
    if (zl) zl.textContent = '100%';
    cell.querySelectorAll('.wv-resize-handle, .wv-float-popout, .wv-float-alpha, .wv-float-max, .wv-float-close').forEach((el) => el.remove());
    syncWebviewAudioMuteState();
  }

  // 1. Upgrade Bottom Dock Icons to Crisp Brand SVGs
  const DOCK_BRAND_SVGS = {
    doubao: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><rect x="2" y="2" width="20" height="20" rx="6" fill="#3b82f6"/><circle cx="12" cy="11" r="4.8" fill="#fff"/><circle cx="10.4" cy="10.6" r="0.95" fill="#1e3a8a"/><circle cx="13.6" cy="10.6" r="0.95" fill="#1e3a8a"/><path d="M10.3 13.1c.9.8 2.5.8 3.4 0" stroke="#1e3a8a" stroke-width="1.3" stroke-linecap="round"/></svg>`,
    x: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><rect x="2" y="2" width="20" height="20" rx="6" fill="#09090b"/><path d="M16.9 6.5h2.1l-4.6 5.3 5.4 7.2h-4.2l-3.3-4.3-3.8 4.3H6.4l4.9-5.6L6.1 6.5h4.3l3 4 3.5-4Zm-.7 11.2h1.2L9.7 7.7H8.4l7.8 10Z" fill="#fafafa"/></svg>`,
    youtube: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><rect x="2" y="4.5" width="20" height="15" rx="4.5" fill="#ff0000"/><path d="M10.2 9.2 15.5 12l-5.3 2.8V9.2Z" fill="#fff"/></svg>`,
    xhs: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect x="2" y="2" width="20" height="20" rx="6" fill="#ff2442"/><text x="12" y="15.3" text-anchor="middle" fill="#fff" font-size="9.5" font-weight="800" font-family="system-ui,sans-serif">红</text></svg>`,
    douyin: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect x="2" y="2" width="20" height="20" rx="6" fill="#111116"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3" stroke="#25f4ee" stroke-width="2.1" stroke-linecap="round" transform="translate(-0.7,-0.5)"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3" stroke="#fe2c55" stroke-width="2.1" stroke-linecap="round" transform="translate(0.7,0.5)"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3M14.2 6.5c.6 1.8 1.9 2.9 3.6 3.1" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/></svg>`,
    tiktok: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect x="2" y="2" width="20" height="20" rx="6" fill="#09090b"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3" stroke="#25f4ee" stroke-width="2.1" stroke-linecap="round" transform="translate(-0.7,-0.5)"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3" stroke="#fe2c55" stroke-width="2.1" stroke-linecap="round" transform="translate(0.7,0.5)"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3M14.2 6.5c.6 1.8 1.9 2.9 3.6 3.1" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/></svg>`,
    toutiao: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect x="2" y="2" width="20" height="20" rx="6" fill="#e53935"/><path d="M6.5 8h11M6.5 12h7.5M6.5 16h11" stroke="#fff" stroke-width="2" stroke-linecap="round"/><circle cx="16.5" cy="12" r="1.4" fill="#fff"/></svg>`,
    bilibili: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect x="2" y="2" width="20" height="20" rx="6" fill="#fb7299"/><rect x="5.5" y="7.5" width="13" height="9.5" rx="2.8" fill="none" stroke="#fff" stroke-width="1.8"/><path d="M8.5 5l2.2 2.4M15.5 5l-2.2 2.4" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/><circle cx="9.6" cy="12" r="1.15" fill="#fff"/><circle cx="14.4" cy="12" r="1.15" fill="#fff"/></svg>`,
  };
  const isPointerOutOfWindow = (cx, cy) => (
    cx < -20 ||
    cx > window.innerWidth + 20 ||
    cy < -20 ||
    cy > window.innerHeight + 20
  );

  document.querySelectorAll('#floatingDock .dock-btn[data-dock-platform], #floatingDock .dock-btn[data-dock-action="group"], #floatingDock .dock-btn[data-dock-action="office"]').forEach((btn) => {
    btn.draggable = false; // Use pointer-based drag so <button> never swallows drags on Windows Chromium
    const pid = btn.dataset.dockPlatform || '';
    const dockAction = btn.dataset.dockAction || '';
    const svg = pid ? DOCK_BRAND_SVGS[pid] : '';
    const sp = btn.querySelector('span');
    if (svg && sp) {
      sp.className = 'dock-brand-tile';
      sp.innerHTML = svg;
    }

    btn.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      const sx = ev.clientX, sy = ev.clientY;
      let lastClientX = sx, lastClientY = sy;
      let lastScreenX = ev.screenX, lastScreenY = ev.screenY;
      let started = false;
      let cleaned = false;

      const onMove = (e) => {
        lastClientX = e.clientX;
        lastClientY = e.clientY;
        lastScreenX = e.screenX;
        lastScreenY = e.screenY;
        const dist = Math.hypot(e.clientX - sx, e.clientY - sy);
        if (!started && dist > 14 && (sy - e.clientY > 8 || dist > 20)) {
          started = true;
          draggingPlatformId = pid || null;
          draggingAcctId = null;
          btn.classList.add('is-dock-held');
          document.body.classList.add('is-stage-dragging');
          try { btn.setPointerCapture(ev.pointerId); } catch {}
          // Add full-screen transparent drag shield above webviews so drags never freeze
          let shield = $('floatDragShield');
          if (!shield) {
            shield = document.createElement('div');
            shield.id = 'floatDragShield';
            shield.style.cssText = 'position:fixed;inset:0;z-index:99990;cursor:grabbing;background:transparent;';
            document.body.appendChild(shield);
          }
          if (pid) {
            const ov = getOrCreateOverlay();
            bindOverlayEvents(ov);
            ov?.classList.remove('hidden');
          }
          // Create crisp Apple-style floating preview card following cursor
          let ghost = $('dockDragGhost');
          if (!ghost) {
            ghost = document.createElement('div');
            ghost.id = 'dockDragGhost';
            document.body.appendChild(ghost);
          }
          const lbl = btn.querySelector('small')?.textContent || btn.dataset.dockName || pid || dockAction;
          const iconHtml = svg || (sp ? sp.innerHTML : '↗');
          ghost.innerHTML = `<div class="ddg-icon">${iconHtml}</div><div class="ddg-meta"><strong>${lbl}</strong><span id="ddgHint">${pid ? '松手打开浮窗 / 拖出窗口外独立弹出' : '拖出窗口外松手弹出独立窗口'}</span></div>`;
          ghost.style.opacity = '1';
        }
        if (started) {
          const ghost = $('dockDragGhost');
          const ov = $('stageDropOverlay');
          const outOfBounds = isPointerOutOfWindow(e.clientX, e.clientY);
          let hoveredMode = '';
          if (pid) {
            ov?.querySelectorAll('.stage-drop-zone').forEach((z) => {
              const r = z.getBoundingClientRect();
              const inside = !outOfBounds && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
              z.classList.toggle('is-over', inside);
              if (inside) hoveredMode = z.dataset.dropMode || '';
            });
          }
          if (ghost) {
            ghost.classList.toggle('is-popout-ready', outOfBounds);
            const hint = ghost.querySelector('#ddgHint');
            if (hint) {
              if (outOfBounds) {
                hint.textContent = '↗ 松手弹出外部独立窗口';
              } else if (pid) {
                hint.textContent = hoveredMode === 'tile' ? '◫ 松手平铺分屏' : (hoveredMode === 'float' ? '🪟 松手自由浮窗' : '拖出窗口外弹出独立窗口');
              } else {
                hint.textContent = '继续拖出窗口外松手弹出独立窗口';
              }
            }
            ghost.style.transform = `translate3d(${e.clientX - 64}px, ${e.clientY - 30}px, 0) scale(1.06) rotate(-2deg)`;
          }
        }
      };

      const onEnd = async (e) => {
        if (cleaned) return;
        cleaned = true;
        if (e && typeof e.clientX === 'number' && Number.isFinite(e.clientX)) {
          lastClientX = e.clientX;
          lastClientY = e.clientY;
        }
        if (e && typeof e.screenX === 'number' && Number.isFinite(e.screenX)) {
          lastScreenX = e.screenX;
          lastScreenY = e.screenY;
        }
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
        window.removeEventListener('blur', onEnd);
        try { btn.releasePointerCapture(ev.pointerId); } catch {}
        $('floatDragShield')?.remove();
        btn.classList.remove('is-dock-held');
        $('dockDragGhost')?.remove();
        if (!started) return;

        // Suppress the trailing click event after a drag
        const blockClick = (ce) => { ce.preventDefault(); ce.stopPropagation(); };
        btn.addEventListener('click', blockClick, { once: true, capture: true });
        setTimeout(() => btn.removeEventListener('click', blockClick, { capture: true }), 100);

        const ov = $('stageDropOverlay');
        let mode = 'float';
        if (pid) {
          ov?.querySelectorAll('.stage-drop-zone').forEach((z) => {
            const r = z.getBoundingClientRect();
            if (lastClientX >= r.left && lastClientX <= r.right && lastClientY >= r.top && lastClientY <= r.bottom) {
              mode = z.dataset.dropMode || 'float';
            }
          });
        }
        const dropX = lastClientX, dropY = lastClientY;
        const outOfBounds = isPointerOutOfWindow(dropX, dropY);
        hideOverlay();

        // Dragged outside main AIHUB window bounds -> pop out as native OS window at cursor release position!
        if (outOfBounds) {
          if (dockAction === 'group') {
            if (typeof window.musehub?.popoutModule !== 'function') return toast('当前版本不支持独立窗口弹出');
            const popW = 1080, popH = 740;
            const px = Number.isFinite(lastScreenX) ? Math.round(lastScreenX - popW / 2) : undefined;
            const py = Number.isFinite(lastScreenY) ? Math.max(0, Math.round(lastScreenY - 28)) : undefined;
            await window.musehub.popoutModule({ view: 'collab', title: 'AIHUB · 群聊协作', x: px, y: py, width: popW, height: popH });
            toast('↗ 已拖出为外部独立窗口：群聊协作');
            return;
          }
          if (dockAction === 'office') {
            if (typeof window.musehub?.popoutModule !== 'function') return toast('当前版本不支持独立窗口弹出');
            const popW = 1160, popH = 760;
            const px = Number.isFinite(lastScreenX) ? Math.round(lastScreenX - popW / 2) : undefined;
            const py = Number.isFinite(lastScreenY) ? Math.max(0, Math.round(lastScreenY - 28)) : undefined;
            await window.musehub.popoutModule({ view: 'overview', title: 'AIHUB · 办公室看板', x: px, y: py, width: popW, height: popH });
            toast('↗ 已拖出为外部独立窗口：办公室看板');
            return;
          }
          if (pid) {
            if (typeof window.musehub?.popoutAccount !== 'function') return toast('当前版本不支持独立窗口弹出');
            const st = await window.musehub?.getState?.();
            let acct = (st?.accounts || []).find((a) => a.platform === pid);
            if (!acct && btn.dataset.dockUrl && typeof window.musehub?.addAccount === 'function') {
              acct = await window.musehub.addAccount({
                platform: pid,
                name: btn.dataset.dockName || pid,
                url: btn.dataset.dockUrl,
                proxy: '',
                note: '从底部 Dock 快捷接入',
              });
              await window.refreshState?.();
            }
            if (!acct) return toast('该平台下暂无账号，请先创建');
            const popW = 960, popH = 720;
            const px = Number.isFinite(lastScreenX) ? Math.round(lastScreenX - popW / 2) : undefined;
            const py = Number.isFinite(lastScreenY) ? Math.max(0, Math.round(lastScreenY - 28)) : undefined;
            await window.musehub.popoutAccount({
              accountId: acct.id,
              url: acct.url || btn.dataset.dockUrl,
              title: `AIHUB · ${acct.name}`,
              x: px,
              y: py,
              width: popW,
              height: popH,
            });
            toast(`↗ 已拖出为外部独立窗口：${acct.name}`);
            return;
          }
        }

        // Released inside main AIHUB window
        if (!pid) {
          toast('💡 拖出 AIHUB 主窗口外松手，或右键图标即可弹出外部独立窗口');
          return;
        }
        const st = await window.musehub?.getState?.();
        let acct = (st?.accounts || []).find((a) => a.platform === pid);
        if (!acct && btn.dataset.dockUrl && typeof window.musehub?.addAccount === 'function') {
          acct = await window.musehub.addAccount({
            platform: pid,
            name: btn.dataset.dockName || pid,
            url: btn.dataset.dockUrl,
            proxy: '',
            note: '从底部 Dock 快捷接入',
          });
          await window.refreshState?.();
        }
        if (!acct) return toast('该平台下暂无账号，请先创建');
        document.querySelector('.studio-nav-btn[data-wb-view="workspace"]')?.click();
        if (typeof window.ensureWebview === 'function') window.ensureWebview(acct);
        if (mode === 'tile') addToTileGrid(acct.id);
        else makeCellFloating(acct.id, dropX, dropY);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
      window.addEventListener('blur', onEnd);
    });
  });

  // 2. Floating Window Helper
  function getOrCreateOverlay() {
    let ov = $('stageDropOverlay');
    if (ov) return ov;
    const pane = $('primaryPane');
    if (!pane) return null;
    ov = document.createElement('div');
    ov.id = 'stageDropOverlay';
    ov.className = 'stage-drop-overlay hidden';
    ov.innerHTML = `
      <div class="stage-drop-zone" data-drop-mode="tile">
        <div class="sdz-icon">◫</div>
        <div class="sdz-title">平铺分屏</div>
        <div class="sdz-sub">自动与当前窗口并排网格平铺</div>
      </div>
      <div class="stage-drop-zone" data-drop-mode="float">
        <div class="sdz-icon">🪟</div>
        <div class="sdz-title">自由浮窗（可拖可缩放）</div>
        <div class="sdz-sub">放到任意区域，自由拖动大小与位置</div>
      </div>
    `;
    pane.appendChild(ov);
    return ov;
  }

  const AI_CHAT_PLATFORMS = new Set(['muse', 'chatgpt', 'claude', 'deepseek', 'gemini', 'grok', 'doubao']);
  function isAiAgentAccount(accountId) {
    const acct = (window.state?.accounts || []).find((a) => a.id === accountId);
    return !acct || AI_CHAT_PLATFORMS.has(acct.platform);
  }

  function computeSmartZoom(accountId, w, maximized, customZoom) {
    if (typeof customZoom === 'number' && Number.isFinite(customZoom) && customZoom > 0) {
      return Math.max(0.25, Math.min(1.5, customZoom));
    }
    if (maximized) return 1;
    if (isAiAgentAccount(accountId)) {
      // AI chat UIs (Muse/ChatGPT/Claude/etc.) are responsive — keep text crisp & readable (75%~100%)
      return Math.max(0.75, Math.min(1, Math.round((w / 520) * 20) / 20));
    }
    // Wide PC social/video sites (今日头条/B站/抖音/YouTube) scale proportionally
    return Math.max(0.35, Math.min(1, Math.round((w / 1280) * 20) / 20));
  }

  function applyFloatRect(cell, st) {
    if (st.maximized) {
      cell.style.left = '8px';
      cell.style.top = '8px';
      cell.style.width = 'calc(100% - 16px)';
      cell.style.height = 'calc(100% - 16px)';
    } else {
      cell.style.left = `${st.x}px`;
      cell.style.top = `${st.y}px`;
      cell.style.width = `${st.w}px`;
      cell.style.height = `${st.h}px`;
    }
    cell.style.zIndex = String(st.z);
    const wv = cell.querySelector('webview');
    const zoomLbl = cell.querySelector('[data-role="zoom"]');
    if (wv) {
      const targetZoom = computeSmartZoom(cell.dataset.accountId, st.w, st.maximized, st.customZoom);
      if (st._lastZoom !== targetZoom) {
        st._lastZoom = targetZoom;
        cell.querySelectorAll('webview').forEach((w) => { try { w.setZoomFactor(targetZoom); } catch {} });
        if (zoomLbl) zoomLbl.textContent = `${Math.round(targetZoom * 100)}%`;
      }
      if (!wv._floatZoomLoadBound) {
        wv._floatZoomLoadBound = true;
        wv.addEventListener('did-finish-load', () => {
          const curSt = floatState.get(cell.dataset.accountId);
          if (curSt && typeof curSt._lastZoom === 'number') {
            try { wv.setZoomFactor(curSt._lastZoom); } catch {}
          }
        });
      }
    }
  }

  function flashFloatHighlight(cell) {
    if (!cell) return;
    cell.classList.remove('wv-float-rescue-pulse');
    void cell.offsetWidth;
    cell.classList.add('wv-float-rescue-pulse');
    clearTimeout(cell._rescuePulseTimer);
    cell._rescuePulseTimer = setTimeout(() => {
      cell.classList.remove('wv-float-rescue-pulse');
    }, 1250);
  }

  function syncWebviewAudioMuteState() {
    const cells = document.querySelectorAll('#webviewHost .wv-cell');
    cells.forEach((cell) => {
      const isHidden = cell.classList.contains('wv-hidden');
      cell.querySelectorAll('webview').forEach((wv) => {
        try { wv.setAudioMuted(isHidden); } catch {}
        if (!wv._audioMuteReadyBound) {
          wv._audioMuteReadyBound = true;
          wv.addEventListener('dom-ready', () => {
            const parentCell = wv.closest('.wv-cell');
            const hiddenNow = !parentCell || parentCell.classList.contains('wv-hidden');
            try { wv.setAudioMuted(hiddenNow); } catch {}
          });
        }
      });
    });
  }

  function clampAllFloatsToStage() {
    const pane = $('primaryPane');
    if (!pane) return 0;
    const pr = pane.getBoundingClientRect();
    if (!pr || pr.width < 40 || pr.height < 40) return 0;
    const floatCells = Array.from(document.querySelectorAll('#webviewHost .wv-cell.wv-float-tile'));
    if (!floatCells.length) return 0;

    const maxW = Math.max(120, Math.floor(pr.width - 12));
    const maxH = Math.max(120, Math.floor(pr.height - 12));
    const minW = Math.min(260, maxW);
    const minH = Math.min(220, maxH);

    floatCells.forEach((cell) => {
      const id = cell.dataset.accountId;
      let st = floatState.get(id);
      if (!st) {
        st = {
          x: cell.offsetLeft || 12,
          y: cell.offsetTop || 12,
          w: cell.offsetWidth || 400,
          h: cell.offsetHeight || 480,
          z: ++topZ,
          maximized: false,
          alpha: 1,
        };
        floatState.set(id, st);
      }
      st.w = Math.max(minW, Math.min(maxW, Math.round(st.w || 400)));
      st.h = Math.max(minH, Math.min(maxH, Math.round(st.h || 480)));
      const maxX = Math.max(6, Math.floor(pr.width - st.w - 6));
      const maxY = Math.max(6, Math.floor(pr.height - st.h - 6));
      st.x = Math.max(6, Math.min(maxX, Math.round(st.x || 6)));
      st.y = Math.max(6, Math.min(maxY, Math.round(st.y || 6)));
      applyFloatRect(cell, st);
    });
    return floatCells.length;
  }

  function makeCellFloating(accountId, dropX, dropY) {
    const cell = document.querySelector(`#webviewHost .wv-cell[data-account-id="${accountId}"]`);
    const pane = $('primaryPane');
    if (!cell || !pane) return;
    const pr = pane.getBoundingClientRect();

    // Already floating -> bring to front, center in visible stage, unmute & pulse highlight without resetting page
    if (cell.classList.contains('wv-float-tile') && floatState.has(accountId)) {
      const st = floatState.get(accountId);
      const maxW = Math.max(120, Math.floor(pr.width - 12));
      const maxH = Math.max(120, Math.floor(pr.height - 12));
      const minW = Math.min(260, maxW);
      const minH = Math.min(220, maxH);
      st.maximized = false;
      st.w = Math.max(minW, Math.min(maxW, Math.round(st.w || 400)));
      st.h = Math.max(minH, Math.min(maxH, Math.round(st.h || 480)));
      const maxX = Math.max(6, Math.floor(pr.width - st.w - 6));
      const maxY = Math.max(6, Math.floor(pr.height - st.h - 6));
      st.x = Math.max(6, Math.min(maxX, Math.round((pr.width - st.w) / 2)));
      st.y = Math.max(6, Math.min(maxY, Math.round((pr.height - st.h) / 2)));
      st.z = ++topZ;
      cell.classList.remove('wv-hidden');
      $('emptyHint')?.classList.add('hidden');
      applyFloatRect(cell, st);
      cell.querySelectorAll('webview').forEach((wv) => { try { wv.setAudioMuted(false); } catch {} });
      syncWebviewAudioMuteState();
      flashFloatHighlight(cell);
      toast('🎯 已将该浮窗拉回视野中央并置顶');
      return;
    }

    const w = Math.min(400, Math.max(320, Math.round(pr.width * 0.36)));
    const h = Math.min(480, Math.max(360, Math.round(pr.height * 0.62)));
    const safeDropX = typeof dropX === 'number' && Number.isFinite(dropX) ? dropX : (pr.left + pr.width * 0.62);
    const safeDropY = typeof dropY === 'number' && Number.isFinite(dropY) ? dropY : (pr.top + pr.height * 0.42);
    const relX = Math.max(12, Math.min(Math.max(12, pr.width - w - 12), Math.round((safeDropX - pr.left) - w / 2)));
    const relY = Math.max(12, Math.min(Math.max(12, pr.height - h - 12), Math.round((safeDropY - pr.top) - 40)));
    const st = { x: relX, y: relY, w, h, z: ++topZ, maximized: false, alpha: 1 };
    floatState.set(accountId, st);

    cell.classList.remove('wv-hidden', 'wv-visible', 'wv-split-left', 'wv-split-right', 'wv-wall-tile', 'wv-custom-tile');
    cell.classList.add('wv-float-tile');
    cell.querySelector('[data-act="tile-restore"]')?.remove();
    cell.querySelector('[data-act="tile-float"]')?.remove();
    const hdrEl = cell.querySelector('.wv-cell-hdr');
    if (hdrEl) hdrEl.draggable = false;
    cell.style.opacity = String(st.alpha);
    applyFloatRect(cell, st);
    $('emptyHint')?.classList.add('hidden');

    // Add 4-corner resize handles (nw, ne, sw, se) with pointer capture + drag shield
    const CORNERS = [
      { key: 'se', title: '拖动右下角调整大小' },
      { key: 'sw', title: '拖动左下角调整大小' },
      { key: 'ne', title: '拖动右上角调整大小' },
      { key: 'nw', title: '拖动左上角调整大小' },
    ];
    for (const c of CORNERS) {
      if (cell.querySelector(`.wv-resize-handle.rh-${c.key}`)) continue;
      const hEl = document.createElement('div');
      hEl.className = `wv-resize-handle rh-${c.key}`;
      hEl.dataset.corner = c.key;
      hEl.title = c.title;
      cell.appendChild(hEl);
      hEl.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        const curSt = floatState.get(accountId);
        if (!curSt) return;
        ev.preventDefault();
        ev.stopPropagation();
        forceClearDragLocks();
        curSt.maximized = false;
        curSt.z = ++topZ;
        applyFloatRect(cell, curSt);
        const shield = document.createElement('div');
        shield.id = 'floatDragShield';
        shield.style.cssText = 'position:fixed;inset:0;z-index:99990;background:transparent;';
        document.body.appendChild(shield);
        shield.style.cursor = (c.key === 'nw' || c.key === 'se') ? 'nwse-resize' : 'nesw-resize';
        try { hEl.setPointerCapture(ev.pointerId); } catch {}
        document.body.classList.add('is-resizing', 'is-float-dragging');
        if (document.querySelectorAll('#webviewHost .wv-cell.wv-float-tile').length >= 6) {
          document.body.classList.add('is-heavy-float-drag');
        }
        const sx = ev.clientX, sy = ev.clientY;
        const ox = curSt.x, oy = curSt.y, sw = curSt.w, sh = curSt.h;
        const minW = 260, minH = 220;
        let rafId = 0, lastX = sx, lastY = sy, cleaned = false;
        const apply = () => {
          rafId = 0;
          const dx = lastX - sx, dy = lastY - sy;
          let nx = ox, ny = oy, nw = sw, nh = sh;
          if (c.key.includes('e')) nw = Math.max(minW, sw + dx);
          if (c.key.includes('s')) nh = Math.max(minH, sh + dy);
          if (c.key.includes('w')) {
            const clampedW = Math.max(minW, sw - dx);
            nx = Math.max(0, ox + (sw - clampedW));
            nw = ox + sw - nx;
          }
          if (c.key.includes('n')) {
            const clampedH = Math.max(minH, sh - dy);
            ny = Math.max(0, oy + (sh - clampedH));
            nh = oy + sh - ny;
          }
          curSt.x = nx; curSt.y = ny; curSt.w = nw; curSt.h = nh;
          applyFloatRect(cell, curSt);
        };
        const onMove = (e) => {
          lastX = e.clientX; lastY = e.clientY;
          if (!rafId) rafId = requestAnimationFrame(apply);
        };
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          try {
            if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
            try { hEl.releasePointerCapture(ev.pointerId); } catch {}
            hEl.removeEventListener('pointermove', onMove);
            hEl.removeEventListener('pointerup', cleanup);
            hEl.removeEventListener('pointercancel', cleanup);
            window.removeEventListener('blur', cleanup);
          } finally {
            forceClearDragLocks();
          }
        };
        hEl.addEventListener('pointermove', onMove);
        hEl.addEventListener('pointerup', cleanup);
        hEl.addEventListener('pointercancel', cleanup);
        window.addEventListener('blur', cleanup);
      });
    }

    // Add opacity toggle, maximize & close buttons in header
    const btns = cell.querySelector('.wv-cell-hdr-btns');
    if (btns && !btns.querySelector('.wv-float-close')) {
      const popBtn = document.createElement('button');
      popBtn.type = 'button';
      popBtn.className = 'mini-act wv-float-popout';
      popBtn.title = '移出为软件外部独立窗口（可拖到副屏）';
      popBtn.textContent = '↗';
      const popoutToOsWindow = async (screenX, screenY) => {
        if (typeof window.musehub?.popoutAccount !== 'function') return toast('当前版本不支持独立窗口弹出');
        let acct = null;
        try {
          const stData = await window.musehub.getState();
          acct = (stData?.accounts || []).find((a) => a.id === accountId) || null;
        } catch {}
        const wvEl = cell.querySelector('webview');
        let liveUrl = acct?.url || '';
        try {
          const u = wvEl?.getURL?.();
          if (u && /^https?:\/\//i.test(u)) liveUrl = u;
        } catch {}
        const curSt = floatState.get(accountId);
        const popW = Math.max(460, Math.min(1180, Math.round((curSt?.w || 420) * 1.45)));
        const popH = Math.max(420, Math.min(860, Math.round((curSt?.h || 520) * 1.25)));
        const px = typeof screenX === 'number' && Number.isFinite(screenX) ? Math.max(0, Math.round(screenX - popW / 2)) : undefined;
        const py = typeof screenY === 'number' && Number.isFinite(screenY) ? Math.max(0, Math.round(screenY - 24)) : undefined;
        await window.musehub.popoutAccount({
          accountId,
          url: liveUrl,
          title: `AIHUB · ${acct?.name || '独立窗口'}`,
          x: px,
          y: py,
          width: popW,
          height: popH,
        });
        // Collapse in-app float tile so it doesn't duplicate memory/GPU
        floatState.delete(accountId);
        cell.classList.remove('wv-float-tile');
        cell.style.cssText = '';
        cell.classList.add('wv-hidden');
        try { wvEl?.setZoomFactor?.(1); } catch {}
        cell.querySelectorAll('.wv-resize-handle').forEach((el) => el.remove());
        popBtn.remove();
        opBtn.remove();
        maxBtn.remove();
        clsBtn.remove();
        syncWebviewAudioMuteState();
        toast(`↗ 已移出为外部独立窗口：${acct?.name || accountId}`);
      };
      cell._popoutToOsWindow = popoutToOsWindow;
      popBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        popoutToOsWindow(ev.screenX, ev.screenY);
      });
      const opBtn = document.createElement('button');
      opBtn.type = 'button';
      opBtn.className = 'mini-act wv-float-alpha';
      opBtn.title = '切换半透明 / 实底（92% / 78% / 100%）';
      opBtn.textContent = '◐';
      opBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        st.alpha = st.alpha === 0.92 ? 0.78 : (st.alpha === 0.78 ? 1 : 0.92);
        cell.style.opacity = String(st.alpha);
        toast(`浮窗透明度：${Math.round(st.alpha * 100)}%`);
      });
      const maxBtn = document.createElement('button');
      maxBtn.type = 'button';
      maxBtn.className = 'mini-act wv-float-max';
      maxBtn.title = '放大 / 还原浮窗';
      maxBtn.textContent = '⤢';
      maxBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        st.maximized = !st.maximized;
        st.z = ++topZ;
        applyFloatRect(cell, st);
      });
      const clsBtn = document.createElement('button');
      clsBtn.type = 'button';
      clsBtn.className = 'mini-act wv-float-close';
      clsBtn.title = '关闭浮窗（不销毁登录态）';
      clsBtn.textContent = '✕';
      clsBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeFloatCell(cell);
      });
      btns.appendChild(popBtn);
      btns.appendChild(opBtn);
      btns.appendChild(maxBtn);
      btns.appendChild(clsBtn);
    }

    // Drag header to move (60fps GPU translate3d + pointer capture so multi-webview drags NEVER freeze!)
    const hdr = cell.querySelector('.wv-cell-hdr');
    if (hdr && !hdr._floatDragBound) {
      hdr._floatDragBound = true;
      hdr.style.touchAction = 'none';
      // Add full-screen transparent drag shield above ALL 10+ webviews so none can steal/freeze events
      hdr.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0 || ev.target.closest('button')) return;
        const curSt = floatState.get(accountId);
        if (!curSt || curSt.maximized) return;
        ev.preventDefault();
        forceClearDragLocks();
        const shield = document.createElement('div');
        shield.id = 'floatDragShield';
        shield.style.cssText = 'position:fixed;inset:0;z-index:99990;cursor:grabbing;background:transparent;';
        document.body.appendChild(shield);
        try { hdr.setPointerCapture(ev.pointerId); } catch {}
        curSt.z = ++topZ;
        cell.style.zIndex = String(curSt.z);
        cell.classList.add('is-dragging');
        document.body.classList.add('is-resizing', 'is-float-dragging');
        if (document.querySelectorAll('#webviewHost .wv-cell.wv-float-tile').length >= 6) {
          document.body.classList.add('is-heavy-float-drag');
        }
        const sx = ev.clientX, sy = ev.clientY, ox = curSt.x, oy = curSt.y;
        const startRect = cell.getBoundingClientRect();
        let dx = 0, dy = 0, rafId = 0, cleaned = false, willPopout = false;
        let lastClientX = sx, lastClientY = sy, lastScreenX = ev.screenX, lastScreenY = ev.screenY;
        let popHint = null;
        const setPopHint = (show) => {
          if (show === willPopout) return;
          willPopout = show;
          cell.style.outline = show ? '2.5px solid #2563eb' : '';
          cell.style.outlineOffset = show ? '2px' : '';
          if (show) {
            if (!popHint) {
              popHint = document.createElement('div');
              popHint.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:99999;padding:7px 16px;border-radius:999px;background:#2563eb;color:#fff;font-size:12.5px;font-weight:700;box-shadow:0 10px 28px rgba(37,99,235,0.38);pointer-events:none;white-space:nowrap;';
              popHint.textContent = '↗ 松手即可移出为桌面独立窗口（可拖到副屏）';
              document.body.appendChild(popHint);
            }
          } else if (popHint) {
            popHint.remove();
            popHint = null;
          }
        };
        const flush = () => {
          rafId = 0;
          cell.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
          const hitEdge = (
            (startRect.right + dx) > (window.innerWidth + 24) ||
            (startRect.left + dx) < -24 ||
            (startRect.bottom + dy) > (window.innerHeight + 24) ||
            (startRect.top + dy) < 8 ||
            lastClientX <= 6 ||
            lastClientX >= (window.innerWidth - 6) ||
            lastClientY <= 6 ||
            lastClientY >= (window.innerHeight - 6)
          );
          setPopHint(hitEdge);
        };
        const onMove = (e) => {
          lastClientX = e.clientX;
          lastClientY = e.clientY;
          lastScreenX = e.screenX;
          lastScreenY = e.screenY;
          dx = e.clientX - sx;
          dy = e.clientY - sy;
          if (!rafId) rafId = requestAnimationFrame(flush);
        };
        const cleanup = () => {
          if (cleaned) return;
          cleaned = true;
          let shouldPopout = false;
          try {
            if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
            try { hdr.releasePointerCapture(ev.pointerId); } catch {}
            shouldPopout = willPopout || (
              (startRect.right + dx) > (window.innerWidth + 24) ||
              (startRect.left + dx) < -24 ||
              (startRect.bottom + dy) > (window.innerHeight + 24) ||
              (startRect.top + dy) < 8 ||
              lastClientX <= 6 ||
              lastClientX >= (window.innerWidth - 6) ||
              lastClientY <= 6 ||
              lastClientY >= (window.innerHeight - 6)
            );
            setPopHint(false);
            cell.style.transform = '';
            cell.classList.remove('is-dragging');
            hdr.removeEventListener('pointermove', onMove);
            hdr.removeEventListener('pointerup', cleanup);
            hdr.removeEventListener('pointercancel', cleanup);
          } finally {
            forceClearDragLocks();
          }

          // Dragged past window edge -> seamlessly pop out as native OS window!
          if (shouldPopout && typeof cell._popoutToOsWindow === 'function') {
            cell._popoutToOsWindow(lastScreenX, lastScreenY);
            return;
          }

          const curPaneRect = $('primaryPane')?.getBoundingClientRect();
          const maxX = curPaneRect ? Math.max(6, Math.floor(curPaneRect.width - curSt.w - 6)) : Infinity;
          const maxY = curPaneRect ? Math.max(6, Math.floor(curPaneRect.height - curSt.h - 6)) : Infinity;
          curSt.x = Math.max(6, Math.min(maxX, Math.round(ox + dx)));
          curSt.y = Math.max(6, Math.min(maxY, Math.round(oy + dy)));
          applyFloatRect(cell, curSt);
        };
        hdr.addEventListener('pointermove', onMove);
        hdr.addEventListener('pointerup', cleanup);
        hdr.addEventListener('pointercancel', cleanup);
      });
    }
    syncWebviewAudioMuteState();
    toast('🪟 已放入自由浮窗，拖动标题栏可移动，拖动右下角可缩放');
  }

  function addToTileGrid(accountId) {
    const sel = $('dockSplitCount');
    if (sel && sel.value === '1') {
      sel.value = '2';
      sel.dispatchEvent(new Event('change'));
    }
    const host = $('webviewHost');
    const cell = document.querySelector(`#webviewHost .wv-cell[data-account-id="${accountId}"]`);
    if (!host || !cell) return;
    if (floatState.has(accountId)) {
      floatState.delete(accountId);
      cell.classList.remove('wv-float-tile');
      cell.style.cssText = '';
    }
    const visibleTiles = Array.from(host.querySelectorAll('.wv-cell')).filter((c) => !c.classList.contains('wv-hidden') && !c.classList.contains('wv-float-tile'));
    const ids = new Set(visibleTiles.map((c) => c.dataset.accountId));
    ids.add(accountId);
    const total = ids.size;
    const cols = total <= 1 ? 1 : total <= 2 ? 2 : total <= 4 ? 2 : total <= 6 ? 3 : 4;
    const rows = Math.ceil(total / cols);
    host.className = 'webview-host custom-split-grid';
    host.style.setProperty('--split-cols', String(cols));
    host.style.setProperty('--split-rows', String(rows));
    $('emptyHint')?.classList.add('hidden');
    host.querySelectorAll('.wv-cell').forEach((c) => {
      if (ids.has(c.dataset.accountId)) {
        c.className = `wv-cell wv-wall-tile wv-custom-tile${c.classList.contains('is-master') ? ' is-master' : ''}`;
      }
    });
    syncWebviewAudioMuteState();
    toast(`◫ 已平铺分屏（当前 ${total} 屏）`);
  }

  // 3. Global Drag Listeners for Account Cards -> Right Stage (webview-safe)
  let draggingPlatformId = null;

  const hideOverlay = () => {
    draggingAcctId = null;
    draggingPlatformId = null;
    document.body.classList.remove('is-stage-dragging');
    $('stageDropOverlay')?.classList.add('hidden');
  };

  function bindOverlayEvents(ov) {
    if (!ov || ov._bound) return;
    ov._bound = true;
    ov.addEventListener('dragover', (ev) => {
      if (!draggingAcctId && !draggingPlatformId) return;
      ev.preventDefault();
      ev.dataTransfer.dropEffect = 'move';
      ov.querySelectorAll('.stage-drop-zone').forEach((z) => {
        const r = z.getBoundingClientRect();
        const inside = ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom;
        z.classList.toggle('is-hot', inside);
      });
    });
    ov.addEventListener('drop', async (ev) => {
      const acctId = draggingAcctId || ev.dataTransfer?.getData('text/acct-id');
      const platId = draggingPlatformId || ev.dataTransfer?.getData('text/plain');
      if (!acctId && !platId) return hideOverlay();
      ev.preventDefault();
      ev.stopPropagation();
      let mode = 'float';
      ov.querySelectorAll('.stage-drop-zone').forEach((z) => {
        const r = z.getBoundingClientRect();
        if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
          mode = z.dataset.dropMode || 'float';
        }
      });
      const dropX = ev.clientX;
      const dropY = ev.clientY;
      hideOverlay();

      const st = await window.musehub?.getState?.();
      const accounts = st?.accounts || [];
      let acct = acctId ? accounts.find((a) => a.id === acctId) : null;
      if (!acct && platId) {
        acct = accounts.find((a) => a.platform === platId);
        if (!acct) return toast('该平台下暂无账号，请先点击「+ 加号」创建');
      }
      if (!acct) return;

      document.querySelector('.studio-nav-btn[data-wb-view="workspace"]')?.click();
      if (typeof window.ensureWebview === 'function') window.ensureWebview(acct);
      if (mode === 'tile') addToTileGrid(acct.id);
      else makeCellFloating(acct.id, dropX, dropY);
    });
  }

  document.addEventListener('dragstart', (ev) => {
    const card = ev.target?.closest?.('.acct-v2, .acct-card');
    if (card && card.dataset?.id) {
      draggingAcctId = card.dataset.id;
      draggingPlatformId = null;
      document.body.classList.add('is-stage-dragging');
      const ov = getOrCreateOverlay();
      bindOverlayEvents(ov);
      ov?.classList.remove('hidden');
      return;
    }
    const railItem = ev.target?.closest?.('.rail-item[data-platform], #floatingDock .dock-btn[data-dock-platform]');
    if (railItem) {
      const pid = railItem.dataset?.platform || railItem.dataset?.dockPlatform;
      if (pid) {
        draggingPlatformId = pid;
        draggingAcctId = null;
        document.body.classList.add('is-stage-dragging');
        const ov = getOrCreateOverlay();
        bindOverlayEvents(ov);
        ov?.classList.remove('hidden');
      }
    }
  });
  document.addEventListener('dragend', hideOverlay);
  document.addEventListener('drop', (ev) => {
    if (!ev.target?.closest?.('#stageDropOverlay')) hideOverlay();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') hideOverlay();
  });

  // 4. Fingerprint-Browser-Style One-Click & Custom Floating Window Arranger
  function arrangeFloatingWindows({ mode = 'auto', cols = 0, rows = 0, zoom = 'auto' } = {}) {
    const pane = $('primaryPane');
    if (!pane) return;
    const floatCells = Array.from(document.querySelectorAll('#webviewHost .wv-cell.wv-float-tile'));
    if (!floatCells.length) return toast('当前还没有打开的浮窗（可先从左侧或底部拖出几个窗口）');

    // Sort deterministically by current left/top position so arrangement feels natural
    floatCells.sort((a, b) => {
      const sa = floatState.get(a.dataset.accountId) || { x: 0, y: 0 };
      const sb = floatState.get(b.dataset.accountId) || { x: 0, y: 0 };
      if (Math.abs(sa.y - sb.y) > 80) return sa.y - sb.y;
      return sa.x - sb.x;
    });

    const pr = pane.getBoundingClientRect();
    const pad = 10;
    const gap = 8;
    const dockReserve = document.body.classList.contains('dock-is-collapsed') ? 16 : 78;
    const availW = Math.max(360, Math.floor(pr.width - pad * 2));
    const availH = Math.max(280, Math.floor(pr.height - pad - dockReserve));
    const n = floatCells.length;
    const customZoomNum = zoom === 'auto' ? null : Number(zoom);

    if (mode === 'cascade') {
      const cw = Math.min(540, Math.max(380, Math.floor(availW * 0.46)));
      const ch = Math.min(620, Math.max(380, Math.floor(availH * 0.78)));
      const stepX = Math.min(46, Math.max(24, Math.floor((availW - cw) / Math.max(1, n - 1))));
      const stepY = Math.min(36, Math.max(20, Math.floor((availH - ch) / Math.max(1, n - 1))));
      floatCells.forEach((cell, idx) => {
        const id = cell.dataset.accountId;
        const st = floatState.get(id) || { x: 0, y: 0, w: cw, h: ch, z: ++topZ, maximized: false, alpha: 1 };
        st.maximized = false;
        st.x = pad + idx * stepX;
        st.y = pad + idx * stepY;
        st.w = cw;
        st.h = ch;
        st.z = ++topZ;
        st.customZoom = customZoomNum;
        st._lastZoom = undefined;
        floatState.set(id, st);
        applyFloatRect(cell, st);
      });
      return toast(`📑 已阶梯级联排列 ${n} 个浮窗`);
    }

    let c = Number(cols) || 0;
    let r = Number(rows) || 0;
    if (!c) {
      if (n <= 1) c = 1;
      else if (n === 2) c = 2;
      else if (n === 3) c = 3;
      else if (n === 4) c = 2;
      else if (n <= 6) c = 3;
      else if (n <= 8) c = 4;
      else if (n === 9) c = 3;
      else c = 4;
    }
    if (!r) r = Math.ceil(n / c);

    const cellW = Math.max(260, Math.floor((availW - gap * (c - 1)) / c));
    const cellH = Math.max(220, Math.floor((availH - gap * (r - 1)) / r));

    floatCells.forEach((cell, idx) => {
      const id = cell.dataset.accountId;
      const colIdx = idx % c;
      const rowIdx = Math.floor(idx / c);
      const st = floatState.get(id) || { x: 0, y: 0, w: cellW, h: cellH, z: ++topZ, maximized: false, alpha: 1 };
      st.maximized = false;
      st.x = pad + colIdx * (cellW + gap);
      st.y = pad + rowIdx * (cellH + gap);
      st.w = cellW;
      st.h = cellH;
      st.z = ++topZ;
      st.customZoom = customZoomNum;
      st._lastZoom = undefined;
      floatState.set(id, st);
      applyFloatRect(cell, st);
    });
    const zLabel = customZoomNum ? `${Math.round(customZoomNum * 100)}%` : '智能清晰字号';
    toast(`⊞ 已排列 ${n} 个浮窗（${c}×${r} · ${zLabel}）`);
  }

  function closeAllFloatingWindows() {
    const floatCells = Array.from(document.querySelectorAll('#webviewHost .wv-cell.wv-float-tile'));
    if (!floatCells.length) return toast('当前没有打开的浮窗');
    floatCells.forEach((cell) => {
      const closeBtn = cell.querySelector('.wv-float-close');
      if (closeBtn) closeBtn.click();
    });
    syncWebviewAudioMuteState();
    toast(`已关闭全部 ${floatCells.length} 个浮窗`);
  }

  function rescueAllFloats() {
    const floatCells = Array.from(document.querySelectorAll('#webviewHost .wv-cell.wv-float-tile'));
    if (!floatCells.length) {
      toast('当前没有打开的浮窗');
      return 0;
    }
    floatCells.forEach((cell) => {
      const id = cell.dataset.accountId;
      const st = floatState.get(id);
      if (st) st.maximized = false;
      cell.classList.remove('wv-hidden');
    });
    clampAllFloatsToStage();
    floatCells.forEach((cell) => {
      const id = cell.dataset.accountId;
      const st = floatState.get(id);
      if (st) {
        st.z = ++topZ;
        applyFloatRect(cell, st);
      }
      flashFloatHighlight(cell);
    });
    syncWebviewAudioMuteState();
    toast(`🎯 已找回并置顶 ${floatCells.length} 个浮窗`);
    return floatCells.length;
  }

  window.AIHUBRescueFloats = rescueAllFloats;

  // Bind ⊞ 排列浮窗 popover menu
  const arrBtn = $('btnArrangeFloats');
  const arrMenu = $('arrangeFloatsMenu');
  if (arrBtn && arrMenu) {
    if (!arrMenu.querySelector('#btnRescueAllFloats')) {
      const rescueBtn = document.createElement('button');
      rescueBtn.type = 'button';
      rescueBtn.id = 'btnRescueAllFloats';
      rescueBtn.className = 'mini-act arr-rescue-btn';
      rescueBtn.title = '把所有浮窗拉回当前可视区域并置顶高亮';
      rescueBtn.textContent = '🎯 一键找回所有浮窗';
      rescueBtn.addEventListener('click', () => {
        rescueAllFloats();
        arrMenu.classList.add('hidden');
      });
      const actionsRow = arrMenu.querySelector('.arr-custom-actions');
      if (actionsRow) actionsRow.insertAdjacentElement('beforebegin', rescueBtn);
      else arrMenu.appendChild(rescueBtn);
    }
    arrBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      $('multiScreenMenu')?.classList.add('hidden');
      arrMenu.classList.toggle('hidden');
    });
    arrMenu.addEventListener('click', (ev) => ev.stopPropagation());
    document.addEventListener('click', () => arrMenu.classList.add('hidden'));

    arrMenu.querySelectorAll('[data-arr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = btn.dataset.arr;
        const zoomVal = $('arrCustomZoom')?.value || 'auto';
        if (a === 'auto') arrangeFloatingWindows({ mode: 'auto', zoom: zoomVal });
        else if (a === 'cols-2') arrangeFloatingWindows({ cols: 2, zoom: zoomVal });
        else if (a === 'cols-3') arrangeFloatingWindows({ cols: 3, zoom: zoomVal });
        else if (a === 'cols-4') arrangeFloatingWindows({ cols: 4, zoom: zoomVal });
        else if (a === 'grid-2x2') arrangeFloatingWindows({ cols: 2, rows: 2, zoom: zoomVal });
        else if (a === 'grid-3x2') arrangeFloatingWindows({ cols: 3, rows: 2, zoom: zoomVal });
        else if (a === 'cascade') arrangeFloatingWindows({ mode: 'cascade', zoom: zoomVal });
        arrMenu.classList.add('hidden');
      });
    });

    $('btnApplyCustomArrange')?.addEventListener('click', () => {
      const cols = Math.max(1, Math.min(6, Number($('arrCustomCols')?.value || 3)));
      const rows = Math.max(0, Math.min(4, Number($('arrCustomRows')?.value || 0)));
      const zoom = $('arrCustomZoom')?.value || 'auto';
      arrangeFloatingWindows({ cols, rows, zoom });
      arrMenu.classList.add('hidden');
    });

    $('btnCloseAllFloats')?.addEventListener('click', () => {
      closeAllFloatingWindows();
      arrMenu.classList.add('hidden');
    });
  }

  // 5. Wire #btnFloatActive ("缩小" button in workspace subbar)
  window.AIHUBStageDrag = {
    makeCellFloating,
    arrangeFloatingWindows,
    closeAllFloatingWindows,
    clampAllFloatsToStage,
    syncWebviewAudioMuteState,
    rescueFloats: rescueAllFloats,
  };

  // Auto-clamp floats on window resize & #primaryPane ResizeObserver (80ms debounce)
  let clampTimer = 0;
  const scheduleClampAllFloats = () => {
    clearTimeout(clampTimer);
    clampTimer = setTimeout(() => {
      clampAllFloatsToStage();
    }, 80);
  };
  window.addEventListener('resize', scheduleClampAllFloats);
  const primaryPaneEl = $('primaryPane');
  if (primaryPaneEl && typeof ResizeObserver === 'function') {
    const paneResizeObs = new ResizeObserver(scheduleClampAllFloats);
    paneResizeObs.observe(primaryPaneEl);
  }

  // Lightweight MutationObserver on #webviewHost to eliminate ghost audio from hidden webviews
  const wvHostEl = $('webviewHost');
  if (wvHostEl && typeof MutationObserver === 'function') {
    let audioSyncRaf = 0;
    const scheduleAudioSync = () => {
      if (audioSyncRaf) return;
      audioSyncRaf = requestAnimationFrame(() => {
        audioSyncRaf = 0;
        syncWebviewAudioMuteState();
      });
    };
    const audioObs = new MutationObserver(scheduleAudioSync);
    audioObs.observe(wvHostEl, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class'],
    });
  }

  // Global anti-lockup fallback: clear any stuck #floatDragShield & drag states
  document.addEventListener('mouseup', (e) => {
    if (!e || e.buttons === 0) forceClearDragLocks();
  }, true);
  document.addEventListener('pointercancel', () => forceClearDragLocks(), true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') forceClearDragLocks();
  }, true);
  window.addEventListener('blur', () => forceClearDragLocks());

  // Capture-phase fallback delegate so ✕ close button ALWAYS responds immediately
  document.addEventListener('click', (ev) => {
    const closeBtn = ev.target?.closest?.('.wv-float-close, .wv-float-tile [data-act="close"]');
    if (!closeBtn) return;
    const cell = closeBtn.closest('.wv-cell');
    if (!cell) return;
    ev.preventDefault();
    ev.stopPropagation();
    closeFloatCell(cell);
  }, true);

  syncWebviewAudioMuteState();
  $('btnFloatActive')?.addEventListener('click', () => {
    const activeCell = document.querySelector('#webviewHost .wv-cell.wv-visible') || document.querySelector('.acct-v2.active, .acct-card.active');
    const id = activeCell?.dataset?.accountId || activeCell?.dataset?.id;
    const pane = $('primaryPane');
    if (!id || !pane) return toast('当前没有可缩小的页面');
    const pr = pane.getBoundingClientRect();
    // Place neatly near the top-right of the stage
    makeCellFloating(id, pr.left + pr.width - 220, pr.top + 260);
  });

  if (typeof window.renderRecentStrip === 'function') window.renderRecentStrip();
})();
