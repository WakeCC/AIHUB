/* ===== 60fps Full-Size 2D Monochrome ACG Office Canvas for AIHUB (1280x700, Zero Overlap) ===== */
(function initOfficeCanvas() {
  let rafId = null;
  let agents = [];
  let hoveredId = null;
  let dragAgent = null;
  let dragMoved = false;
  let dragStartX = 0, dragStartY = 0;
  let canvas = null;
  let ctx = null;
  let onSelectCb = null;

  const SEATS_KEY = 'aihub_office_seats_v1';
  function loadSavedSeats() {
    try { return JSON.parse(localStorage.getItem(SEATS_KEY) || '{}'); } catch { return {}; }
  }
  function saveSeat(id, zone, x, y) {
    const map = loadSavedSeats();
    map[id] = { zone, x: Math.round(x), y: Math.round(y) };
    localStorage.setItem(SEATS_KEY, JSON.stringify(map));
  }
  // 12 exact workstation seat centers matching the 4x3 desks
  const WORK_SEATS = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      WORK_SEATS.push({ x: 428 + c * 204 + 70, y: 56 + r * 124 + 52 });
    }
  }

  const W = 1280, H = 700;
  let stateWorkGrid = null;
  const deskPhotoImg = new Image();
  deskPhotoImg.src = '../assets/desks/desk-a.jpg';

  const ZONES = [
    { id: 'cmd', label: 'COMMAND // 主控指挥台', x: 24, y: 20, w: 340, h: 210 },
    { id: 'work', label: 'WORKSTATIONS // 专属工作区', x: 384, y: 20, w: 872, h: 420 },
    { id: 'lounge', label: 'COFFEE & NAP // 咖啡午睡区', x: 24, y: 250, w: 340, h: 430 },
    { id: 'sentinel', label: 'SENTINEL // 审批风控台', x: 384, y: 460, w: 426, h: 220 },
    { id: 'server', label: 'PROXY RACK // 机房代理区', x: 830, y: 460, w: 426, h: 220 },
  ];

  const ACCENTS = ['#a855f7', '#2dd4bf', '#38bdf8', '#f43f5e', '#f59e0b', '#22c55e', '#e879f9', '#60a5fa'];

  // Preload lightweight Jolly images & looping state videos
  const jollyImgDark = new Image();
  jollyImgDark.src = '../assets/jolly/Jolly-深色版.jpg';
  const jollyImgLight = new Image();
  jollyImgLight.src = '../assets/jolly/Jolly-主图.jpg';
  const naiwaFront = new Image();
  naiwaFront.src = '../assets/jolly/naiwa-front.png';
  const naiwaSide = new Image();
  naiwaSide.src = '../assets/jolly/naiwa-side.png';

  const SKIN_KEY = 'aihub_office_skin_v1';
  let officeSkin = localStorage.getItem(SKIN_KEY) || 'mix'; // 'mix' | 'jolly' | 'naiwa'

  function makeLoopVideo(file) {
    const v = document.createElement('video');
    v.src = `../assets/jolly/${file}`;
    v.muted = true;
    v.loop = true;
    v.playsInline = true;
    v.autoplay = true;
    v.preload = 'auto';
    v.play().catch(() => {});
    return v;
  }
  const WORK_VIDEOS = [
    makeLoopVideo('Jolly-工作中.mp4'),
    makeLoopVideo('Jolly-做东西.mp4'),
    makeLoopVideo('Jolly-记笔记.mp4'),
    makeLoopVideo('Jolly-升级.mp4'),
  ];
  const IDLE_VIDEOS = [
    makeLoopVideo('Jolly-待机.mp4'),
    makeLoopVideo('Jolly-玩音乐.mp4'),
  ];
  const CMD_VIDEO = makeLoopVideo('Jolly-唤醒.mp4');

  function hashStr(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  function buildAgents(accounts) {
    const workList = [];
    const loungeList = [];
    const cmdList = [];

    accounts.forEach((a, i) => {
      const hasWv = Boolean(document.querySelector(`webview[data-account-id="${a.id}"], .wv-cell[data-id="${a.id}"] webview`));
      const isMaster = Boolean(a.isMaster);
      const item = { a, i, hasWv, isMaster };
      if (isMaster) cmdList.push(item);
      else if (hasWv || a.platform === 'muse') workList.push(item);
      else loungeList.push(item);
    });

    const out = [];
    const savedSeats = loadSavedSeats();
    const pushAgent = ({ a, i, hasWv, isMaster }, zone, homeX, homeY) => {
      const saved = savedSeats[a.id];
      const finalZone = saved?.zone || zone;
      const fx = saved?.x ?? homeX;
      const fy = saved?.y ?? homeY;
      const h = hashStr(a.id || a.name || String(i));
      out.push({
        id: a.id,
        name: a.name,
        platform: (a.platform || 'muse').toUpperCase(),
        ip: a.lastIp || 'IP 未测',
        note: a.note || (a.proxy ? '独立代理' : '系统代理'),
        online: hasWv || isMaster || finalZone === 'work',
        isMaster,
        zone: finalZone,
        x: fx,
        y: fy,
        homeX: fx,
        homeY: fy,
        tx: fx,
        ty: fy,
        phase: (h % 628) / 100,
        accent: ACCENTS[h % ACCENTS.length],
      });
    };

    // 1. Command Zone (Master)
    cmdList.forEach((item, idx) => {
      pushAgent(item, 'cmd', 194 + (idx % 2) * 80 - (cmdList.length > 1 ? 40 : 0), 142);
    });

    // 2. Workstations Zone (100% Dynamic Zero-Overlap Grid — scales cleanly for 100+ Muse accounts!)
    const workCount = Math.max(workList.length, 1);
    const wCols = workCount <= 12 ? 4 : workCount <= 20 ? 5 : workCount <= 36 ? 6 : workCount <= 64 ? 8 : workCount <= 100 ? 10 : Math.ceil(Math.sqrt(workCount * 1.8));
    const wRows = Math.max(3, Math.ceil(workCount / wCols));
    const zoneX = 402, zoneY = 54, zoneW = 836, zoneH = 374;
    const cellW = zoneW / wCols;
    const cellH = zoneH / wRows;
    stateWorkGrid = { cols: wCols, rows: wRows, zoneX, zoneY, zoneW, zoneH, cellW, cellH, count: workCount };
    workList.forEach((item, idx) => {
      const col = idx % wCols;
      const row = Math.floor(idx / wCols);
      const hx = zoneX + col * cellW + cellW / 2;
      const hy = zoneY + row * cellH + cellH * 0.62;
      pushAgent(item, 'work', hx, hy);
    });

    // 3. Coffee & Nap Lounge (Zero-overlap 3 cols x N rows)
    const lCols = loungeList.length > 8 ? 3 : 2;
    const lSpacingX = lCols === 3 ? 104 : 150;
    const lStartX = lCols === 3 ? 82 : 114;
    const lRows = Math.max(1, Math.ceil(loungeList.length / lCols));
    const lSpacingY = Math.min(92, Math.floor(330 / Math.max(lRows, 1)));
    loungeList.forEach((item, idx) => {
      const col = idx % lCols;
      const row = Math.floor(idx / lCols);
      pushAgent(item, 'lounge', lStartX + col * lSpacingX, 336 + row * lSpacingY);
    });

    return out;
  }

  function isLight() {
    return document.documentElement.getAttribute('data-theme') === 'light';
  }

  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }

  let lastFrameTs = 0;

  function drawScene(t) {
    if (!ctx || !canvas) return;
    // Auto-stop if canvas was detached from DOM to prevent background GPU/CPU leak
    if (!canvas.isConnected) {
      rafId = null;
      return;
    }
    // Skip expensive redraws when window/panel is hidden
    if (document.hidden || canvas.offsetParent === null) {
      rafId = requestAnimationFrame(drawScene);
      return;
    }
    // Cap idle animation to ~30fps (60fps while dragging) to save ~50% GPU/CPU
    const minInterval = dragAgent ? 16 : 33;
    if (t && lastFrameTs && (t - lastFrameTs) < minInterval) {
      rafId = requestAnimationFrame(drawScene);
      return;
    }
    lastFrameTs = t || performance.now();
    const light = isLight();
    const bg = light ? '#f4f7fb' : '#070911';
    const gridCol = light ? 'rgba(15,23,42,0.045)' : 'rgba(139,92,246,0.055)';
    const zoneBg = light ? 'rgba(255,255,255,0.9)' : 'rgba(15,20,34,0.85)';
    const zoneBorder = light ? 'rgba(15,23,42,0.14)' : 'rgba(148,163,184,0.22)';
    const textMain = light ? '#0f172a' : '#f1f5f9';
    const textMuted = light ? '#64748b' : '#94a3b8';

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Blueprint Grid
    ctx.strokeStyle = gridCol;
    ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 32) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = 0; y < H; y += 32) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

    // Zones
    for (const z of ZONES) {
      roundRect(ctx, z.x, z.y, z.w, z.h, 14);
      ctx.fillStyle = zoneBg;
      ctx.fill();
      ctx.strokeStyle = zoneBorder;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      ctx.fillStyle = textMuted;
      ctx.font = '700 12px Consolas, "Microsoft YaHei", monospace';
      ctx.fillText(z.label, z.x + 16, z.y + 24);

      if (z.id === 'cmd') {
        roundRect(ctx, z.x + 90, z.y + 54, 160, 34, 7);
        ctx.fillStyle = light ? '#e2e8f0' : '#1b2338';
        ctx.fill();
        ctx.fillStyle = '#a855f7';
        ctx.fillRect(z.x + 108, z.y + 62, 54, 8);
        ctx.fillStyle = '#2dd4bf';
        ctx.fillRect(z.x + 178, z.y + 62, 54, 8);
      } else if (z.id === 'work') {
        // Office Whiteboard / Kanban on top wall
        roundRect(ctx, z.x + 290, z.y + 8, 290, 22, 4);
        ctx.fillStyle = light ? '#ffffff' : '#111827';
        ctx.fill();
        ctx.strokeStyle = zoneBorder;
        ctx.stroke();
        const notes = ['#a855f7', '#2dd4bf', '#f59e0b', '#38bdf8', '#22c55e'];
        for (let n = 0; n < 5; n++) {
          ctx.fillStyle = notes[n];
          ctx.fillRect(z.x + 306 + n * 54, z.y + 13, 36, 11);
        }

        // Corner potted office plants
        for (const [px, py] of [[z.x + 26, z.y + 48], [z.x + z.w - 28, z.y + 48], [z.x + 26, z.y + z.h - 28], [z.x + z.w - 28, z.y + z.h - 28]]) {
          ctx.fillStyle = light ? '#94a3b8' : '#334155';
          ctx.beginPath(); ctx.arc(px, py + 6, 8, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#16a34a';
          ctx.beginPath(); ctx.arc(px - 5, py, 7, 0, Math.PI * 2); ctx.arc(px + 5, py, 7, 0, Math.PI * 2); ctx.arc(px, py - 5, 7, 0, Math.PI * 2); ctx.fill();
        }

        // Real Top-Down Wood Desk Photo (chair cropped off, seamlessly behind every account avatar)
        const wg = stateWorkGrid || { cols: 4, rows: 3, zoneX: 402, zoneY: 54, cellW: 209, cellH: 124 };
        const hasDeskPhoto = deskPhotoImg.complete && deskPhotoImg.naturalWidth > 0;
        for (let r = 0; r < wg.rows; r++) {
          for (let c = 0; c < wg.cols; c++) {
            const dw = Math.max(44, Math.min(168, wg.cellW * 0.82));
            const dh = Math.max(24, Math.min(72, wg.cellH * 0.56));
            const dx = wg.zoneX + c * wg.cellW + (wg.cellW - dw) / 2;
            const dy = wg.zoneY + r * wg.cellH + Math.max(2, wg.cellH * 0.04);
            if (hasDeskPhoto) {
              ctx.save();
              roundRect(ctx, dx, dy, dw, dh, 8);
              ctx.clip();
              // Crop ONLY the desk surface (top 63% of desk-a.jpg) so the chair is completely removed
              const sx = Math.round(deskPhotoImg.naturalWidth * 0.14);
              const sy = Math.round(deskPhotoImg.naturalHeight * 0.18);
              const sw = Math.round(deskPhotoImg.naturalWidth * 0.72);
              const sh = Math.round(deskPhotoImg.naturalHeight * 0.46);
              ctx.drawImage(deskPhotoImg, sx, sy, sw, sh, dx, dy, dw, dh);
              ctx.restore();
              roundRect(ctx, dx, dy, dw, dh, 8);
              ctx.strokeStyle = light ? 'rgba(15,23,42,0.1)' : 'rgba(148,163,184,0.22)';
              ctx.lineWidth = 1;
              ctx.stroke();
            } else {
              roundRect(ctx, dx, dy, dw, dh * 0.55, 6);
              ctx.fillStyle = light ? '#e2e8f0' : '#1b2438';
              ctx.fill();
            }
          }
        }
      } else if (z.id === 'lounge') {
        roundRect(ctx, z.x + 18, z.y + 38, 108, 24, 6);
        ctx.fillStyle = light ? '#e2e8f0' : '#241c30';
        ctx.fill();
        ctx.fillStyle = '#f59e0b';
        ctx.font = '700 12px "Microsoft YaHei", sans-serif';
        ctx.fillText('☕ COFFEE BAR', z.x + 28, z.y + 54);
      } else if (z.id === 'sentinel') {
        const cx = z.x + 213, cy = z.y + 122, rad = 56;
        ctx.strokeStyle = 'rgba(45, 212, 191, 0.35)';
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx, cy, rad * 0.55, 0, Math.PI * 2); ctx.stroke();
        const ang = (t * 0.0018) % (Math.PI * 2);
        ctx.strokeStyle = '#2dd4bf';
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad); ctx.stroke();
        ctx.fillStyle = textMuted;
        ctx.font = '11.5px Consolas, monospace';
        ctx.fillText('PARTITION ISOLATION: ACTIVE · ZERO LEAK', z.x + 76, z.y + 202);
      } else if (z.id === 'server') {
        for (let k = 0; k < 5; k++) {
          const rx = z.x + 30 + k * 76, ry = z.y + 52;
          roundRect(ctx, rx, ry, 56, 130, 6);
          ctx.fillStyle = light ? '#e2e8f0' : '#0f172a';
          ctx.fill();
          ctx.strokeStyle = zoneBorder;
          ctx.stroke();
          for (let led = 0; led < 7; led++) {
            const on = ((Math.floor(t / 320) + k * 3 + led) % 4) !== 0;
            ctx.fillStyle = on ? '#22c55e' : '#334155';
            ctx.fillRect(rx + 10, ry + 14 + led * 16, 8, 5);
            ctx.fillStyle = light ? '#94a3b8' : '#1e293b';
            ctx.fillRect(rx + 24, ry + 14 + led * 16, 22, 5);
          }
        }
      }
    }

    // Draw Chibi Operatives (Larger, Crisp, Zero Overlap)
    for (const a of agents) {
      if (a.online && Math.random() < 0.003) {
        a.tx = a.homeX + (Math.random() - 0.5) * 18;
        a.ty = a.homeY + (Math.random() - 0.5) * 10;
      }
      a.x += (a.tx - a.x) * 0.05;
      a.y += (a.ty - a.y) * 0.05;

      const bob = Math.sin(t * (a.online ? 0.006 : 0.0025) + a.phase) * (a.online ? 3 : 1.5);
      const isHov = hoveredId === a.id;
      const cx = a.x, cy = a.y + bob;

      // Shadow
      ctx.fillStyle = light ? 'rgba(15,23,42,0.14)' : 'rgba(0,0,0,0.5)';
      ctx.beginPath(); ctx.ellipse(cx, a.y + 24, 18, 6, 0, 0, Math.PI * 2); ctx.fill();

      // Halo
      if (isHov || a.isMaster) {
        ctx.strokeStyle = isHov ? '#2dd4bf' : '#a855f7';
        ctx.lineWidth = isHov ? 2.5 : 1.8;
        ctx.beginPath(); ctx.arc(cx, cy + 2, 28, 0, Math.PI * 2); ctx.stroke();
      }

      // Render Live Jolly or Naiwa Character inside crisp circular badge
      const useNaiwa = officeSkin === 'naiwa' || (officeSkin === 'mix' && a.platform !== 'MUSE');
      const vPool = a.isMaster ? [CMD_VIDEO] : (a.online ? WORK_VIDEOS : IDLE_VIDEOS);
      const vid = vPool[hashStr(a.id || a.name) % vPool.length];
      if (!useNaiwa && vid && vid.paused) vid.play().catch(() => {});
      const radius = a.isMaster ? 30 : 27;

      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy - 2, radius, 0, Math.PI * 2);
      ctx.clip();
      const media = useNaiwa
        ? (a.online ? naiwaFront : naiwaSide)
        : ((vid && vid.readyState >= 2) ? vid : (light ? jollyImgLight : jollyImgDark));
      if (useNaiwa) {
        ctx.fillStyle = '#f0fdf4';
        ctx.fillRect(cx - radius, cy - 2 - radius, radius * 2, radius * 2);
      }
      if (media && (media.videoWidth || media.naturalWidth)) {
        const mw = media.videoWidth || media.naturalWidth;
        const mh = media.videoHeight || media.naturalHeight;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        if (useNaiwa) {
          // Fit full Naiwa sprite (head + eyes + belly) inside circle without cropping the head
          const scale = (radius * 1.78) / Math.max(mw, mh);
          const dw = mw * scale;
          const dh = mh * scale;
          ctx.drawImage(media, 0, 0, mw, mh, cx - dw / 2, cy - 2 - dh / 2, dw, dh);
        } else {
          const side = Math.min(mw, mh);
          const sx = (mw - side) / 2;
          const sy = (mh - side) / 2;
          ctx.drawImage(media, sx, sy, side, side, cx - radius, cy - 2 - radius, radius * 2, radius * 2);
        }
      } else {
        ctx.fillStyle = light ? '#e2e8f0' : '#1e293b';
        ctx.fillRect(cx - radius, cy - 2 - radius, radius * 2, radius * 2);
      }
      ctx.restore();

      // Crisp ring border around Jolly character
      ctx.beginPath();
      ctx.arc(cx, cy - 2, radius, 0, Math.PI * 2);
      ctx.strokeStyle = isHov ? '#2dd4bf' : (a.isMaster ? '#a855f7' : (a.online ? '#22c55e' : 'rgba(148,163,184,0.45)'));
      ctx.lineWidth = isHov ? 2.8 : 2;
      ctx.stroke();

      // Status
      if (!a.online) {
        const zOff = (t * 0.018 + a.phase * 10) % 16;
        ctx.fillStyle = textMuted;
        ctx.font = '700 12px Consolas, monospace';
        ctx.fillText('Zzz', cx + 15, cy - 16 - zOff * 0.5);
      } else {
        ctx.fillStyle = '#22c55e';
        ctx.beginPath(); ctx.arc(cx + 16, cy - 18, 4.5, 0, Math.PI * 2); ctx.fill();
      }

      // Nameplate
      ctx.font = '600 12px "Microsoft YaHei", sans-serif';
      const label = a.name.length > 10 ? a.name.slice(0, 9) + '…' : a.name;
      const tw = ctx.measureText(label).width;
      roundRect(ctx, cx - tw / 2 - 7, a.y + 28, tw + 14, 20, 5);
      ctx.fillStyle = light ? 'rgba(255,255,255,0.94)' : 'rgba(10,14,24,0.92)';
      ctx.fill();
      ctx.strokeStyle = isHov ? '#2dd4bf' : zoneBorder;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = textMain;
      ctx.fillText(label, cx - tw / 2, a.y + 42);
    }

    // Hover HUD
    if (hoveredId) {
      const a = agents.find((x) => x.id === hoveredId);
      if (a) {
        const bx = Math.min(Math.max(16, a.x - 115), W - 246);
        const by = Math.max(16, a.y - 96);
        roundRect(ctx, bx, by, 230, 66, 10);
        ctx.fillStyle = 'rgba(12,16,28,0.96)';
        ctx.fill();
        ctx.strokeStyle = a.accent;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 13px "Microsoft YaHei", sans-serif';
        ctx.fillText(`${a.name} (${a.platform})`, bx + 12, by + 22);
        ctx.fillStyle = '#2dd4bf';
        ctx.font = '12px Consolas, monospace';
        ctx.fillText(`IP: ${a.ip} · ${a.online ? '在线' : '休眠'}`, bx + 12, by + 42);
        ctx.fillStyle = '#94a3b8';
        ctx.font = '11px "Microsoft YaHei", sans-serif';
        ctx.fillText('单击切屏 · 按住拖动可自由换工位', bx + 12, by + 58);
      }
    }

    rafId = requestAnimationFrame(drawScene);
  }

  window.AIHUBOfficeCanvas = {
    start(canvasEl, accounts, onSelect) {
      this.stop();
      canvas = canvasEl;
      onSelectCb = onSelect;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      agents = buildAgents(accounts);

      const getPos = (ev) => {
        const rect = canvas.getBoundingClientRect();
        return {
          x: ((ev.clientX - rect.left) / rect.width) * W,
          y: ((ev.clientY - rect.top) / rect.height) * H,
        };
      };
      canvas.onmousedown = (ev) => {
        const p = getPos(ev);
        const hit = agents.find((a) => Math.hypot(p.x - a.x, p.y - a.y) < 32);
        if (hit) {
          dragAgent = hit;
          dragMoved = false;
          dragStartX = p.x;
          dragStartY = p.y;
          canvas.style.cursor = 'grabbing';
        }
      };
      canvas.onmousemove = (ev) => {
        const p = getPos(ev);
        if (dragAgent) {
          if (Math.hypot(p.x - dragStartX, p.y - dragStartY) > 6) dragMoved = true;
          dragAgent.x = dragAgent.tx = Math.max(36, Math.min(W - 36, p.x));
          dragAgent.y = dragAgent.ty = Math.max(36, Math.min(H - 36, p.y));
          hoveredId = dragAgent.id;
          return;
        }
        const hit = agents.find((a) => Math.hypot(p.x - a.x, p.y - a.y) < 32);
        hoveredId = hit ? hit.id : null;
        canvas.style.cursor = hit ? 'grab' : 'default';
      };
      canvas.onmouseup = () => {
        if (!dragAgent) return;
        const a = dragAgent;
        dragAgent = null;
        canvas.style.cursor = 'grab';
        if (!dragMoved) {
          if (onSelectCb) onSelectCb(a.id);
          return;
        }
        // Snap to nearest workstation seat if dropped inside WORKSTATIONS zone
        if (a.x >= 384 && a.y >= 20 && a.y <= 440) {
          let best = WORK_SEATS[0], bestD = Infinity;
          for (const s of WORK_SEATS) {
            const d = Math.hypot(s.x - a.x, s.y - a.y);
            if (d < bestD) { bestD = d; best = s; }
          }
          a.zone = 'work';
          a.online = true;
          a.homeX = a.tx = best.x;
          a.homeY = a.ty = best.y;
        } else if (a.x < 370 && a.y >= 250) {
          a.zone = 'lounge';
          a.online = false;
          a.homeX = a.tx = a.x;
          a.homeY = a.ty = a.y;
        } else {
          a.homeX = a.tx = a.x;
          a.homeY = a.ty = a.y;
        }
        saveSeat(a.id, a.zone, a.homeX, a.homeY);
      };
      canvas.onclick = null;
      rafId = requestAnimationFrame(drawScene);
    },
    stop() {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = null;
    },
    cycleSkin() {
      const order = ['mix', 'naiwa', 'jolly'];
      officeSkin = order[(order.indexOf(officeSkin) + 1) % order.length];
      localStorage.setItem(SKIN_KEY, officeSkin);
      return officeSkin;
    },
    getSkin() {
      return officeSkin;
    },
  };
})();
