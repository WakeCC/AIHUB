const { clipboard, shell } = require('electron');
const fs = require('fs');
const { execFile } = require('child_process');

/**
 * Safe desktop AI handoff module.
 * - NEVER executes arbitrary shell commands.
 * - ONLY supports:
 *   1) listing visible top-level desktop window titles
 *   2) copying prepared prompt text into clipboard + bringing a matched window to foreground
 */

const LIST_WINDOWS_PS = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -ne "" } |
  Select-Object ProcessName, MainWindowTitle |
  ConvertTo-Json -Compress
`;

const FOCUS_WINDOW_PS = `
$kw = $env:MUSEHUB_TARGET_KW
if ([string]::IsNullOrWhiteSpace($kw)) { exit 2 }
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinFocus {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
"@
$proc = Get-Process | Where-Object {
  $_.MainWindowHandle -ne 0 -and (
    $_.MainWindowTitle -like "*$kw*" -or $_.ProcessName -like "*$kw*"
  )
} | Select-Object -First 1
if ($null -eq $proc) {
  Write-Output "NOT_FOUND"
  exit 0
}
[WinFocus]::ShowWindow($proc.MainWindowHandle, 9) | Out-Null
[WinFocus]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null
Write-Output ("FOCUSED:" + $proc.ProcessName + "|" + $proc.MainWindowTitle)
`;

function listVisibleWindows() {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', LIST_WINDOWS_PS],
      { timeout: 6000, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout || !stdout.trim()) return resolve([]);
        try {
          const parsed = JSON.parse(stdout.trim());
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          resolve(
            arr.map((w) => ({
              processName: w.ProcessName || '',
              title: w.MainWindowTitle || '',
            }))
          );
        } catch {
          resolve([]);
        }
      }
    );
  });
}

function handoffToDesktopWindow(keyword, text) {
  const cleanKw = String(keyword || '').replace(/[\r\n\0]/g, '').trim().slice(0, 64);
  if (!cleanKw) return Promise.resolve({ ok: false, error: '目标窗口关键字为空' });

  if (typeof text === 'string' && text.length > 0) {
    clipboard.writeText(text);
  }

  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', FOCUS_WINDOW_PS],
      {
        timeout: 6000,
        windowsHide: true,
        env: { ...process.env, MUSEHUB_TARGET_KW: cleanKw },
      },
      (err, stdout) => {
        if (err) {
          return resolve({ ok: false, copied: true, error: err.message });
        }
        const out = (stdout || '').trim();
        if (out.startsWith('FOCUSED:')) {
          return resolve({
            ok: true,
            copied: true,
            focused: out.slice('FOCUSED:'.length),
            message: '已写入剪贴板并唤起目标窗口，按 Ctrl+V 即可粘贴。',
          });
        }
        resolve({
          ok: true,
          copied: true,
          focused: null,
          message: `已写入剪贴板，但未找到标题含「${cleanKw}」的打开窗口，请手动切换后按 Ctrl+V。`,
        });
      }
    );
  });
}

async function launchOrFocusDesktopApp({ keyword, exePath, text }) {
  const res = await handoffToDesktopWindow(keyword, text);
  if (res.ok && res.focused) {
    return res;
  }
  if (exePath && fs.existsSync(exePath)) {
    const openErr = await shell.openPath(exePath);
    if (!openErr) {
      return {
        ok: true,
        copied: Boolean(text),
        launched: exePath,
        message: text
          ? '目标程序未运行，已安全启动并把内容写入剪贴板，界面加载后按 Ctrl+V 即可。'
          : '已启动目标本地 AI 客户端。',
      };
    }
    return { ok: false, error: `启动失败: ${openErr}` };
  }
  return res;
}

module.exports = { listVisibleWindows, handoffToDesktopWindow, launchOrFocusDesktopApp };
