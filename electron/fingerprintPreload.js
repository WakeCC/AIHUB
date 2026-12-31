const { ipcRenderer, webFrame } = require('electron');

(function injectAccountFingerprint() {
  try {
    const fp = ipcRenderer.sendSync('fp:get-for-current-webview');
    if (!fp || fp.enabled === false) return;

    const payload = JSON.stringify(fp);
    const code = `(function(fp) {
      if (window.__aihubFpApplied) return;
      window.__aihubFpApplied = true;

      const defineProp = (obj, prop, getter) => {
        try {
          Object.defineProperty(obj, prop, { get: getter, configurable: true });
        } catch {}
      };

      // 1. Navigator & Hardware overrides
      const navProto = Object.getPrototypeOf(navigator);
      defineProp(navProto, 'webdriver', () => false);
      if (fp.platform) defineProp(navProto, 'platform', () => fp.platform);
      if (fp.hardwareConcurrency) defineProp(navProto, 'hardwareConcurrency', () => fp.hardwareConcurrency);
      if (fp.deviceMemory) defineProp(navProto, 'deviceMemory', () => fp.deviceMemory);
      if (Array.isArray(fp.languages) && fp.languages.length) {
        const langs = Object.freeze([...fp.languages]);
        defineProp(navProto, 'languages', () => langs);
        defineProp(navProto, 'language', () => langs[0]);
      }

      // 2. Screen overrides
      if (fp.screenWidth && fp.screenHeight) {
        const scrProto = Object.getPrototypeOf(screen);
        defineProp(scrProto, 'width', () => fp.screenWidth);
        defineProp(scrProto, 'height', () => fp.screenHeight);
        defineProp(scrProto, 'availWidth', () => fp.screenWidth);
        defineProp(scrProto, 'availHeight', () => Math.max(400, fp.screenHeight - 40));
      }

      // Deterministic PRNG helper for Canvas / Audio micro-noise
      const seed = (fp.seed || 1337) >>> 0;
      const noiseByte = (idx) => {
        let x = (seed ^ Math.imul(idx + 1, 2654435761)) >>> 0;
        x = ((x >>> 16) ^ x) * 0x45d9f3b;
        x = ((x >>> 16) ^ x) >>> 0;
        return (x % 3) - 1; // -1, 0, or +1
      };

      // 3. Canvas 2D deterministic micro-noise
      const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
      const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
      const applyCanvasNoise = (ctx, w, h) => {
        try {
          if (!w || !h || w * h > 2000000) return;
          const img = origGetImageData.call(ctx, 0, 0, w, h);
          const d = img.data;
          const step = Math.max(4, Math.floor(d.length / 256) * 4);
          for (let i = 0; i < d.length; i += step) {
            d[i] = Math.max(0, Math.min(255, d[i] + noiseByte(i)));
          }
          ctx.putImageData(img, 0, 0);
        } catch {}
      };
      HTMLCanvasElement.prototype.toDataURL = function(...args) {
        try {
          const ctx = this.getContext('2d');
          if (ctx) applyCanvasNoise(ctx, this.width, this.height);
        } catch {}
        return origToDataURL.apply(this, args);
      };

      // 4. WebGL Vendor & Renderer spoofing
      const patchWebGL = (Proto) => {
        if (!Proto || !Proto.prototype || !Proto.prototype.getParameter) return;
        const orig = Proto.prototype.getParameter;
        Proto.prototype.getParameter = function(param) {
          if (param === 37445 && fp.webglVendor) return fp.webglVendor;
          if (param === 37446 && fp.webglRenderer) return fp.webglRenderer;
          return orig.call(this, param);
        };
      };
      patchWebGL(window.WebGLRenderingContext);
      patchWebGL(window.WebGL2RenderingContext);

      // 5. AudioContext deterministic micro-noise
      if (window.AudioBuffer && AudioBuffer.prototype.getChannelData) {
        const origGetChannel = AudioBuffer.prototype.getChannelData;
        AudioBuffer.prototype.getChannelData = function(...args) {
          const arr = origGetChannel.apply(this, args);
          try {
            if (arr && arr.length && !arr.__aihubNoised) {
              const offset = ((seed % 997) - 498) * 1e-7;
              const step = Math.max(1, Math.floor(arr.length / 64));
              for (let i = 0; i < arr.length; i += step) arr[i] += offset;
              Object.defineProperty(arr, '__aihubNoised', { value: true });
            }
          } catch {}
          return arr;
        };
      }

      // 6. Timezone spoofing
      if (fp.timezone) {
        const origResolved = Intl.DateTimeFormat.prototype.resolvedOptions;
        Intl.DateTimeFormat.prototype.resolvedOptions = function(...args) {
          const res = origResolved.apply(this, args);
          try { res.timeZone = fp.timezone; } catch {}
          return res;
        };
      }
      if (typeof fp.tzOffset === 'number') {
        Date.prototype.getTimezoneOffset = function() { return fp.tzOffset; };
      }

      // 7. WebRTC JS-layer leak guard (paired with Chromium disable_non_proxied_udp)
      if (fp.webrtcBlock && window.RTCPeerConnection) {
        const OrigRTC = window.RTCPeerConnection;
        window.RTCPeerConnection = function(config, ...rest) {
          const safeCfg = config && typeof config === 'object' ? { ...config, iceTransportPolicy: 'relay' } : { iceTransportPolicy: 'relay' };
          return new OrigRTC(safeCfg, ...rest);
        };
        window.RTCPeerConnection.prototype = OrigRTC.prototype;
      }

      // 8. Passive Muse Quota API sniffer (supports JSON + Next.js RSC stream 0:{...}\n1:{...})
      if (/muse\\.ai|meta\\.ai/i.test(location.hostname) && typeof window.fetch === 'function' && !window.__museFetchSniffed) {
        window.__museFetchSniffed = true;
        const parseQuotaJson = (text) => {
          if (!text || text.length > 250000) return null;
          if (!/(subscription|quota|usage|token|credit|limit|remaining|percent|extra)/i.test(text)) return null;
          const objects = [];
          try { objects.push(JSON.parse(text)); } catch {}
          // Next.js Server Action / RSC stream lines: "1:{\"success\":true,\"subscription\":{...}}"
          for (const line of text.split(/\\r?\\n/)) {
            const m = line.match(/^\\d+:(\\{.*\\})$/);
            if (m) { try { objects.push(JSON.parse(m[1])); } catch {} }
          }
          if (!objects.length) return null;
          // 1) Exact Muse subscription payload (from Next.js Server Action)
          for (const obj of objects) {
            const sub = obj && obj.subscription;
            if (sub && typeof sub === 'object') {
              const topupTotal = Number(sub.topupTotal || 0);
              const topupBalance = Number(sub.topupBalance || 0);
              const topupLabel = String(sub.topupRowValueLabel || '').replace(/\\u00a0/g, ' ');
              const freeUsed = sub.usage && typeof sub.usage.percentUsed === 'number' ? sub.usage.percentUsed : null;
              if (topupTotal > 0 || topupLabel) {
                let availPct = topupTotal > 0 ? Math.round((topupBalance / topupTotal) * 100) : null;
                const usedM = topupLabel.match(/已使用\\s*(\\d+(?:\\.\\d+)?)\\s*%/);
                if (availPct == null && usedM) availPct = Math.round(100 - Number(usedM[1]));
                const remM = topupLabel.match(/剩余\\s*([\\d.]+\\s*(?:亿|万)?)/);
                const remainText = remM ? ('剩余 ' + remM[1].replace(/\\s+/g, '')) : (topupBalance > 0 ? ('剩余 ' + Math.round(topupBalance / 1e6) + 'M') : '');
                return {
                  quotaPct: availPct != null ? ('可用 ' + Math.max(0, Math.min(100, availPct)) + '%') : (freeUsed != null ? ('可用 ' + Math.max(0, Math.round(100 - freeUsed)) + '%') : ''),
                  remainText: remainText || '额外额度可用',
                };
              }
              if (freeUsed != null) {
                return {
                  quotaPct: '可用 ' + Math.max(0, Math.round(100 - freeUsed)) + '%',
                  remainText: freeUsed >= 100 ? '周额度已满' : '免费版可用',
                };
              }
            }
          }
          // 2) Generic fallback for any other quota JSON
          let freePct = null, extraPct = null, remTokens = null;
          const formatTokens = (n) => n >= 1e8 ? (Math.round(n / 1e7) / 10).toString().replace(/\\.0$/, '') + '亿' : (n >= 1e4 ? Math.round(n / 1e4) + '万' : String(Math.round(n)));
          const walk = (node, ctx = '', depth = 0) => {
            if (!node || typeof node !== 'object' || depth > 8) return;
            // Check direct { used, limit/total } or { remaining } pairs
            if (typeof node.remainingTokens === 'number' && node.remainingTokens > 0) remTokens = node.remainingTokens;
            else if (typeof node.tokensRemaining === 'number' && node.tokensRemaining > 0) remTokens = node.tokensRemaining;
            else if (typeof node.remaining === 'number' && node.remaining > 1000) remTokens = node.remaining;
            if (remTokens == null && typeof node.totalTokens === 'number' && typeof node.usedTokens === 'number' && node.totalTokens > 1000) {
              remTokens = Math.max(0, node.totalTokens - node.usedTokens);
            }
            for (const [k, v] of Object.entries(node)) {
              const kl = k.toLowerCase();
              const isExtra = /extra|bonus|addon|pack|credit|topup/i.test(ctx + '.' + kl);
              if (typeof v === 'number' && Number.isFinite(v)) {
                if (remTokens == null && /(remain|left|balance|available).*token|token.*(remain|left|balance|available)|remaining_?(credits|quota|tokens)/i.test(kl) && v > 0) {
                  remTokens = v;
                }
                if (/(percent|pct|utilization|ratio)/i.test(kl) && v >= 0 && v <= 100) {
                  if (isExtra) extraPct = v;
                  else if (freePct == null) freePct = v;
                }
              } else if (v && typeof v === 'object') {
                walk(v, ctx ? (ctx + '.' + kl) : kl, depth + 1);
              }
            }
          };
          for (const obj of objects) walk(obj, '', 0);
          const usedPct = extraPct != null ? extraPct : freePct;
          if (usedPct == null && remTokens == null) return null;
          return {
            quotaPct: usedPct != null ? ('可用 ' + Math.round(100 - usedPct) + '%') : '',
            remainText: remTokens != null ? ('剩余 ' + formatTokens(remTokens)) : (usedPct != null ? (usedPct >= 100 ? '周额度已满' : '免费版可用') : ''),
          };
        };
        const origFetch = window.fetch.bind(window);
        window.fetch = async function(input, init) {
          const res = await origFetch(input, init);
          try {
            const url = typeof input === 'string' ? input : (input && input.url) || '';
            const ct = res.headers && res.headers.get ? (res.headers.get('content-type') || '') : '';
            if (res.ok && /json|text/i.test(ct) && !/falco|logging|metrics/i.test(url)) {
              res.clone().text().then((txt) => {
                const parsed = parseQuotaJson(txt);
                if (parsed && (parsed.quotaPct || parsed.remainText)) {
                  window.__museQuotaSniff = {
                    url,
                    method: (init && init.method) || (input && input.method) || 'GET',
                    body: init && typeof init.body === 'string' ? init.body : undefined,
                    headers: init && init.headers ? Object.fromEntries(new Headers(init.headers).entries()) : undefined,
                    parsed,
                    ts: Date.now(),
                  };
                }
              }).catch(() => {});
            }
          } catch {}
          return res;
        };
        window.__museReplayQuotaApi = async function() {
          const s = window.__museQuotaSniff;
          if (!s || !s.url) return null;
          if (Date.now() - s.ts < 8000 && s.parsed) return s.parsed;
          try {
            const opts = { method: s.method || 'GET', credentials: 'include' };
            if (s.headers) opts.headers = s.headers;
            if (s.body && opts.method !== 'GET') opts.body = s.body;
            const r = await origFetch(s.url, opts);
            if (!r.ok) return s.parsed || null;
            const txt = await r.text();
            const parsed = parseQuotaJson(txt);
            if (parsed) { s.parsed = parsed; s.ts = Date.now(); return parsed; }
          } catch {}
          return s.parsed || null;
        };
      }
    })(${payload});`;

    webFrame.executeJavaScript(code, true).catch(() => {});
  } catch {}
})();

(function injectMuseVideoSaveButtons() {
  try {
    if (typeof location === 'undefined' || !/(^|\.)muse\.ai$/i.test(location.hostname)) return;

    const STYLE_ID = 'aihub-muse-video-save-style';
    const BTN_CLASS = 'aihub-muse-video-save-btn';

    const ensureStyle = () => {
      if (document.getElementById(STYLE_ID)) return;
      const root = document.head || document.documentElement;
      if (!root) return;
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = `
        .${BTN_CLASS} {
          position: absolute;
          top: 10px;
          right: 10px;
          z-index: 9999;
          display: inline-flex;
          align-items: center;
          gap: 4px;
          padding: 5px 12px;
          border-radius: 999px;
          border: 1px solid rgba(15, 23, 42, 0.12);
          background: rgba(255, 255, 255, 0.94);
          color: #0f172a;
          font-size: 12px;
          font-weight: 600;
          line-height: 1.25;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          box-shadow: 0 2px 10px rgba(15, 23, 42, 0.16);
          cursor: pointer;
          user-select: none;
          transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease, transform 0.12s ease;
        }
        .${BTN_CLASS}:hover:not(:disabled) {
          background: #ffffff;
          color: #2563eb;
          border-color: rgba(37, 99, 235, 0.35);
          box-shadow: 0 4px 14px rgba(37, 99, 235, 0.22);
          transform: translateY(-1px);
        }
        .${BTN_CLASS}:active:not(:disabled) {
          transform: translateY(0);
        }
        .${BTN_CLASS}:disabled {
          opacity: 0.85;
          cursor: wait;
        }
      `;
      root.appendChild(style);
    };

    const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
      reader.readAsDataURL(blob);
    });

    const triggerAnchorDownload = (url) => {
      try {
        const a = document.createElement('a');
        a.href = url;
        a.download = `muse_video_${Date.now()}.mp4`;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        return true;
      } catch {
        return false;
      }
    };

    const isAvatarOrDecorativeVideo = (video, parent, rect) => {
      if (rect.width < 160 || rect.height < 160) return true;
      try {
        const minSide = Math.min(rect.width, rect.height);
        const checkCircular = (el) => {
          if (!el) return false;
          const br = String(window.getComputedStyle(el).borderRadius || '').trim();
          if (br === '50%' || br === '9999px') return true;
          const px = parseFloat(br);
          return Number.isFinite(px) && px >= minSide * 0.42;
        };
        if (checkCircular(video) || checkCircular(parent) || checkCircular(parent?.parentElement)) {
          return true;
        }
        if (video.loop && video.muted && !video.controls && Math.abs(rect.width - rect.height) < 16 && rect.width < 240) {
          return true;
        }
      } catch {}
      return false;
    };

    const attachSaveButton = (video) => {
      if (!video || !video.isConnected) return;
      if (video.__aihubSaveBtn && video.__aihubSaveBtn.isConnected) return;
      const parent = video.parentElement;
      if (!parent) return;
      const rect = video.getBoundingClientRect();
      if (isAvatarOrDecorativeVideo(video, parent, rect)) return;

      ensureStyle();
      try {
        if (window.getComputedStyle(parent).position === 'static') {
          parent.style.position = 'relative';
        }
      } catch {}

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = BTN_CLASS;
      btn.textContent = '💾 保存';
      btn.title = '保存视频到本地下载目录';

      const stopEvt = (ev) => {
        ev.stopPropagation();
      };
      btn.addEventListener('pointerdown', stopEvt);
      btn.addEventListener('mousedown', stopEvt);
      btn.addEventListener('mouseup', stopEvt);

      btn.addEventListener('click', async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        if (btn.dataset.saving === '1') return;
        btn.dataset.saving = '1';
        btn.disabled = true;
        btn.textContent = '保存中...';

        const resetLater = () => {
          setTimeout(() => {
            btn.textContent = '💾 保存';
            btn.disabled = false;
            btn.dataset.saving = '0';
          }, 2000);
        };

        try {
          const src = video.currentSrc || video.src || video.querySelector('source')?.src || '';
          let res = null;
          if (/^https?:\/\//i.test(src)) {
            res = await ipcRenderer.invoke('muse:save-media-from-webview', {
              url: src,
              prefix: 'muse_video',
            });
          } else if (/^blob:/i.test(src)) {
            try {
              const fetched = await fetch(src);
              const blob = await fetched.blob();
              const dataUrl = await blobToDataUrl(blob);
              res = await ipcRenderer.invoke('muse:save-media-from-webview', {
                url: '',
                prefix: 'muse_video',
                fallbackDataUrl: dataUrl,
              });
            } catch {
              res = { ok: triggerAnchorDownload(src) };
            }
            if (!res || !res.ok) {
              res = { ok: triggerAnchorDownload(src) };
            }
          } else if (/^data:/i.test(src)) {
            res = await ipcRenderer.invoke('muse:save-media-from-webview', {
              url: '',
              prefix: 'muse_video',
              fallbackDataUrl: src,
            });
          } else {
            res = { ok: false };
          }

          btn.textContent = (res && res.ok) ? '✅ 已保存' : '保存失败';
        } catch {
          btn.textContent = '保存失败';
        }
        resetLater();
      });

      parent.appendChild(btn);
      video.__aihubSaveBtn = btn;
    };

    const scanVideos = () => {
      try {
        const videos = document.querySelectorAll('video');
        for (let i = 0; i < videos.length; i++) {
          attachSaveButton(videos[i]);
        }
      } catch {}
    };

    let throttleTimer = null;
    const scheduleScan = () => {
      if (throttleTimer) return;
      throttleTimer = setTimeout(() => {
        throttleTimer = null;
        scanVideos();
      }, 300);
    };

    const startObserver = () => {
      scanVideos();
      if (!document.documentElement) return;
      const obs = new MutationObserver(scheduleScan);
      obs.observe(document.documentElement, { childList: true, subtree: true });
      document.addEventListener('loadedmetadata', scheduleScan, true);
      document.addEventListener('canplay', scheduleScan, true);
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', startObserver, { once: true });
    } else {
      startObserver();
    }
  } catch {}
})();
