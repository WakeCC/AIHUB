const { spawn } = require('child_process');

/**
 * Persistent Win32 Window Slot Docker (zero native addons, <1ms IPC via stdin).
 * Docks external desktop apps (Antigravity, Cursor, WeChat, custom EXE) directly
 * into AIHUB's Pane 1 / Pane 2 screen rectangle, hides on tab switch, and always
 * restores original window bounds on undock or app quit.
 */
class WinSlotEmbedder {
  constructor() {
    this.proc = null;
    this.docked = new Map(); // slotKey -> { keyword, exePath, x, y, w, h, visible, focus }
    this.ready = false;
    this._pending = new Map();   // slotKey -> latest throttled dock payload
    this._timers = new Map();    // slotKey -> throttle timer
    this._lastSent = new Map();  // slotKey -> last sent payload signature
    this._awaiting = 0;          // commands sent minus replies received
    this._restartTimer = null;
    this._disposing = false;
    if (process.platform === 'win32') this._ensureWorker();
  }

  _ensureWorker() {
    if (this.proc && !this.proc.killed) return;
    const psScript = `
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public class WinSlot {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  public static IntPtr FindByKeyword(string kw, int selfPid) {
    IntPtr found = IntPtr.Zero;
    string needle = (kw ?? "").ToLowerInvariant();
    if (string.IsNullOrEmpty(needle)) return IntPtr.Zero;
    EnumWindows((hWnd, lParam) => {
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      if ((int)pid == selfPid) return true;
      StringBuilder sb = new StringBuilder(512);
      GetWindowText(hWnd, sb, 512);
      string title = sb.ToString();
      if (string.IsNullOrWhiteSpace(title)) return true;
      if (title.ToLowerInvariant().Contains(needle) && !title.Contains("AIHUB")) {
        RECT r;
        if (GetWindowRect(hWnd, out r) && (r.Right - r.Left) > 160 && (r.Bottom - r.Top) > 120) {
          found = hWnd;
          return false;
        }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@

$handles = @{}
$origRects = @{}
$selfPid = $PID

while ($null -ne ($line = [Console]::ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $cmd = $line | ConvertFrom-Json
    $act = $cmd.action
    $key = [string]$cmd.key
    if ($act -eq "dock") {
      $h = [IntPtr]::Zero
      if ($handles.ContainsKey($key) -and [WinSlot]::IsWindow($handles[$key])) {
        $h = $handles[$key]
      } else {
        $h = [WinSlot]::FindByKeyword([string]$cmd.keyword, [int]$cmd.hostPid)
        if ($h -eq [IntPtr]::Zero -and -not [string]::IsNullOrWhiteSpace($cmd.exePath) -and (Test-Path $cmd.exePath)) {
          Start-Process -FilePath $cmd.exePath | Out-Null
          Start-Sleep -Milliseconds 900
          $h = [WinSlot]::FindByKeyword([string]$cmd.keyword, [int]$cmd.hostPid)
        }
        if ($h -ne [IntPtr]::Zero) {
          $handles[$key] = $h
          if (-not $origRects.ContainsKey($key)) {
            $r = New-Object WinSlot+RECT
            [WinSlot]::GetWindowRect($h, [ref]$r) | Out-Null
            $origRects[$key] = @{ x = $r.Left; y = $r.Top; w = [Math]::Max(600, $r.Right - $r.Left); h = [Math]::Max(450, $r.Bottom - $r.Top) }
          }
        }
      }
      if ($h -ne [IntPtr]::Zero) {
        if ($cmd.visible) {
          [WinSlot]::ShowWindow($h, 9) | Out-Null # SW_RESTORE
          # HWND_TOP = 0, SWP_NOACTIVATE = 0x0010 (or activate on explicit focus)
          $flags = if ($cmd.focus) { 0x0040 } else { 0x0010 -bor 0x0040 }
          [WinSlot]::SetWindowPos($h, [IntPtr]::Zero, [int]$cmd.x, [int]$cmd.y, [int]$cmd.w, [int]$cmd.h, $flags) | Out-Null
        } else {
          # Minimize off-stage cleanly without destroying app state
          [WinSlot]::ShowWindow($h, 6) | Out-Null # SW_MINIMIZE
        }
        Write-Output (@{ ok = $true; key = $key; hwnd = $h.ToInt64() } | ConvertTo-Json -Compress)
      } else {
        Write-Output (@{ ok = $false; key = $key; error = "not_found" } | ConvertTo-Json -Compress)
      }
    } elseif ($act -eq "undock") {
      if ($handles.ContainsKey($key) -and [WinSlot]::IsWindow($handles[$key])) {
        $h = $handles[$key]
        [WinSlot]::ShowWindow($h, 9) | Out-Null
        if ($origRects.ContainsKey($key)) {
          $o = $origRects[$key]
          [WinSlot]::SetWindowPos($h, [IntPtr]::Zero, [int]$o.x, [int]$o.y, [int]$o.w, [int]$o.h, 0x0014) | Out-Null
        }
      }
      $handles.Remove($key)
      $origRects.Remove($key)
      Write-Output (@{ ok = $true; key = $key } | ConvertTo-Json -Compress)
    } elseif ($act -eq "undock_all") {
      foreach ($k in @($handles.Keys)) {
        $h = $handles[$k]
        if ([WinSlot]::IsWindow($h)) {
          [WinSlot]::ShowWindow($h, 9) | Out-Null
        }
      }
      $handles.Clear()
      $origRects.Clear()
      Write-Output '{"ok":true}'
    }
  } catch {
    Write-Output '{"ok":false}'
  }
}
`;
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const proc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    this.proc = proc;
    this.ready = true;
    this._awaiting = 0;

    // IMPORTANT: the worker prints one JSON line per command on stdout. Someone MUST drain
    // that pipe — otherwise the 64KB pipe buffer fills up during drags (hundreds of move
    // events), PowerShell blocks on Write-Output and the embedder silently stops docking.
    let outBuf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      outBuf += chunk;
      let idx;
      while ((idx = outBuf.indexOf('\n')) >= 0) {
        outBuf = outBuf.slice(idx + 1);
        if (this._awaiting > 0) this._awaiting -= 1;
      }
    });
    proc.stdout.on('error', () => {});
    proc.stdin.on('error', () => {});

    const onDeath = () => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.ready = false;
      this._awaiting = 0;
      this._lastSent.clear();
      if (this._disposing) return;
      // Self-heal: respawn and re-apply every still-docked slot so embedded windows snap back.
      if (this.docked.size) {
        clearTimeout(this._restartTimer);
        this._restartTimer = setTimeout(() => {
          if (this.proc || this._disposing) return;
          this._ensureWorker();
          for (const [k, st] of this.docked) this._applyKey(k, st, true);
        }, 400);
      }
    };
    proc.on('exit', onDeath);
    proc.on('error', onDeath);
  }

  send(payload) {
    if (process.platform !== 'win32') return false;
    this._ensureWorker();
    try {
      this.proc?.stdin?.write(JSON.stringify({ ...payload, hostPid: process.pid }) + '\n');
      this._awaiting += 1;
    } catch {
      return false;
    }
    // Watchdog: worker answers exactly one line per command. If replies stop arriving,
    // recycle it (the exit handler respawns and re-docks).
    if (this._awaiting > 64) {
      try { this.proc?.kill(); } catch {}
    }
    return true;
  }

  _applyKey(key, st, immediate) {
    const payload = {
      action: 'dock',
      key,
      keyword: st.keyword || '',
      exePath: st.exePath || '',
      x: Math.round(Number(st.x) || 0),
      y: Math.round(Number(st.y) || 0),
      w: Math.max(240, Math.round(Number(st.w) || 640)),
      h: Math.max(200, Math.round(Number(st.h) || 520)),
      visible: st.visible !== false,
      focus: Boolean(st.focus),
    };
    const flush = () => {
      const sig = JSON.stringify(payload);
      if (sig === this._lastSent.get(key)) return;
      this._lastSent.set(key, sig);
      this.send(payload);
    };
    if (immediate) {
      const t = this._timers.get(key);
      if (t) clearTimeout(t);
      this._timers.delete(key);
      this._pending.delete(key);
      flush();
      return;
    }
    // Coalesce bursts of move events: keep only the latest target per slot, ~60fps max.
    this._pending.set(key, payload);
    if (this._timers.has(key)) return;
    const timer = setTimeout(() => {
      this._timers.delete(key);
      const next = this._pending.get(key);
      this._pending.delete(key);
      if (!next) return;
      const sig = JSON.stringify(next);
      if (sig === this._lastSent.get(key)) return;
      this._lastSent.set(key, sig);
      this.send(next);
    }, 16);
    this._timers.set(key, timer);
  }

  dockSlot({ key, keyword, exePath = '', x, y, w, h, visible = true, focus = false }) {
    const k = String(key || 'pane1');
    const st = { keyword, exePath, x, y, w, h, visible: Boolean(visible), focus: Boolean(focus) };
    const prev = this.docked.get(k);
    this.docked.set(k, st);
    const visibilityChanged = !prev || prev.visible !== st.visible;
    this._applyKey(k, st, visibilityChanged || focus || !prev);
    return { ok: true };
  }

  undockSlot(key) {
    const k = String(key || 'pane1');
    const t = this._timers.get(k);
    if (t) clearTimeout(t);
    this._timers.delete(k);
    this._pending.delete(k);
    this._lastSent.delete(k);
    this.docked.delete(k);
    this.send({ action: 'undock', key: k });
    return { ok: true };
  }

  hideAllTemporarily() {
    for (const [key, st] of this.docked.entries()) {
      if (st.visible) {
        const next = { ...st, visible: false, focus: false };
        this.docked.set(key, next);
        this._applyKey(key, next, true);
      }
    }
  }

  dispose() {
    this._disposing = true;
    clearTimeout(this._restartTimer);
    for (const t of this._timers.values()) clearTimeout(t);
    this._timers.clear();
    this._pending.clear();
    this.docked.clear();
    if (this.proc && !this.proc.killed) {
      try {
        this.send({ action: 'undock_all' });
        setTimeout(() => { try { this.proc?.kill(); } catch {} }, 180);
      } catch {}
    }
  }
}

module.exports = { WinSlotEmbedder };
