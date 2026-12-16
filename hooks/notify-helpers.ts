export function shortText(text: string, max = 80): string {
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

export function basename(dir: string): string {
  const parts = dir.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

export function toBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0)
  }
  return btoa(binary)
}

export function encodePwshCommand(script: string): string {
  let binary = ''
  for (let i = 0; i < script.length; i += 1) {
    const code = script.charCodeAt(i)
    binary += String.fromCharCode(code & 0xff, (code >> 8) & 0xff)
  }
  return btoa(binary)
}

export function parseDotEnv(raw: string): Record<string, string> {
  const result: Record<string, string> = {}
  const cleaned = raw.replace(/^﻿/, '')
  for (const line of cleaned.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const body = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed
    const eq = body.indexOf('=')
    if (eq <= 0) continue
    const key = body.slice(0, eq).trim()
    if (!key) continue
    let value = body.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1)
    }
    result[key] = value
  }
  return result
}

// Pure .NET Windows desktop popup (sandbox-safe, cmdlet-free).
// Primary: WPF Window with ShowActivated=$false (no focus stealing).
// Fallback: WinForms Form.
// Stdin format: 4 base64-encoded UTF-8 lines: Title, Message, Sound, Cwd.
export const WINDOWS_POPUP_PS1 = `
$ErrorActionPreference = 'SilentlyContinue'
$raw = if ([Console]::IsInputRedirected) { [Console]::In.ReadToEnd() } else { '' }
$parts = $raw.Split([char]10)
function Decode-B64([string]$s) {
    if ([string]::IsNullOrWhiteSpace($s)) { return '' }
    try {
        return [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($s.Trim()))
    } catch { return '' }
}
$Title   = if ($parts.Length -gt 0) { Decode-B64 $parts[0] } else { 'Claude Code' }
$Message = if ($parts.Length -gt 1) { Decode-B64 $parts[1] } else { '' }
$Sound   = if ($parts.Length -gt 2) { Decode-B64 $parts[2] } else { '' }
$Cwd     = if ($parts.Length -gt 3) { Decode-B64 $parts[3] } else { '' }

if ($Sound) {
    $snd = [System.Media.SystemSounds]::$Sound
    if ($snd) { $snd.Play() }
}

if ($Cwd) {
    $dir = [System.IO.Path]::GetFileName($Cwd.TrimEnd('\\', '/'))
    if ($dir) { $Title = "$Title [$dir]" }
}

$text = $Title + [char]10 + $Message
$timeoutMs = 10000

$shown = $false
try {
    [void][System.Reflection.Assembly]::LoadWithPartialName('WindowsBase')
    [void][System.Reflection.Assembly]::LoadWithPartialName('PresentationCore')
    [void][System.Reflection.Assembly]::LoadWithPartialName('PresentationFramework')

    $w = [System.Windows.Window]::new()
    if ($w) {
        $w.WindowStyle = [System.Windows.WindowStyle]::None
        $w.ResizeMode = [System.Windows.ResizeMode]::NoResize
        $w.ShowActivated = $false
        $w.Topmost = $true
        $w.ShowInTaskbar = $false
        $w.Width = 290
        $w.Height = 62
        $w.Background = [System.Windows.Media.SolidColorBrush]::new(
            [System.Windows.Media.Color]::FromRgb(32, 32, 32))
        $w.WindowStartupLocation = [System.Windows.WindowStartupLocation]::Manual
        $wa = [System.Windows.SystemParameters]::WorkArea
        $w.Left = $wa.Right - 300
        $w.Top = $wa.Bottom - 72

        $tb = [System.Windows.Controls.TextBlock]::new()
        $tb.Text = $text
        $tb.Foreground = [System.Windows.Media.Brushes]::White
        $tb.FontFamily = [System.Windows.Media.FontFamily]::new('Microsoft YaHei')
        $tb.FontSize = 12
        $tb.TextAlignment = [System.Windows.TextAlignment]::Center
        $tb.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
        $tb.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
        $tb.Cursor = [System.Windows.Input.Cursors]::Hand
        $w.Content = $tb

        $close = { $w.Close() }
        $w.Add_MouseLeftButtonDown($close)

        $t = [System.Windows.Threading.DispatcherTimer]::new()
        $t.Interval = [System.TimeSpan]::FromMilliseconds($timeoutMs)
        $t.Add_Tick($close)
        $t.Start()

        $shown = $true
        [void][System.Windows.Application]::new().Run($w)
    }
} catch { $shown = $false }

if (-not $shown) {
    [void][System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms')
    [void][System.Reflection.Assembly]::LoadWithPartialName('System.Drawing')

    $f = [System.Windows.Forms.Form]::new()
    $f.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None
    $f.TopMost = $true
    $f.ShowInTaskbar = $false
    $f.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual
    $f.Size = [System.Drawing.Size]::new(290, 62)
    $wa2 = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $f.Location = [System.Drawing.Point]::new($wa2.Right - 300, $wa2.Bottom - 72)
    $f.BackColor = [System.Drawing.Color]::FromArgb(32, 32, 32)

    $l = [System.Windows.Forms.Label]::new()
    $l.Text = $text
    $l.ForeColor = [System.Drawing.Color]::White
    $l.Font = [System.Drawing.Font]::new('Microsoft YaHei', 9)
    $l.Dock = [System.Windows.Forms.DockStyle]::Fill
    $l.TextAlign = [System.Drawing.ContentAlignment]::MiddleCenter
    $l.Cursor = [System.Windows.Forms.Cursors]::Hand
    $f.Controls.Add($l)

    $onClick = { $f.Close() }
    $l.Add_Click($onClick)
    $f.Add_Click($onClick)

    $t2 = [System.Windows.Forms.Timer]::new()
    $t2.Interval = $timeoutMs
    $t2.Add_Tick({ $f.Close() })
    $t2.Start()
    [System.Windows.Forms.Application]::Run($f)
}
`.trim()

// Used when .env defines a custom TELEGRAM_PROXY (e.g. socks5://127.0.0.1:1080).
// Stdin format: 5 base64-encoded UTF-8 lines: BotToken, ChatId, Text, Proxy, DisableNotification.
export const TELEGRAM_PROXY_PS1 = `
$ErrorActionPreference = 'Stop'
$raw = if ([Console]::IsInputRedirected) { [Console]::In.ReadToEnd() } else { '' }
$parts = $raw.Split([char]10)
function Decode-B64([string]$s) {
    if ([string]::IsNullOrWhiteSpace($s)) { return '' }
    try {
        return [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($s.Trim()))
    } catch { return '' }
}
$BotToken = if ($parts.Length -gt 0) { Decode-B64 $parts[0] } else { '' }
$ChatId   = if ($parts.Length -gt 1) { Decode-B64 $parts[1] } else { '' }
$Text     = if ($parts.Length -gt 2) { Decode-B64 $parts[2] } else { '' }
$Proxy    = if ($parts.Length -gt 3) { Decode-B64 $parts[3] } else { '' }
$Silent   = if ($parts.Length -gt 4) { (Decode-B64 $parts[4]) -eq 'true' } else { $false }

if ([string]::IsNullOrWhiteSpace($BotToken) -or [string]::IsNullOrWhiteSpace($ChatId)) {
    return
}

$Params = @{
    Method = 'Post'
    Uri    = "https://api.telegram.org/bot$BotToken/sendMessage"
    Body   = @{
        chat_id              = $ChatId
        text                 = $Text
        disable_notification = $Silent
    }
    ErrorAction = 'Stop'
}
if (-not [string]::IsNullOrWhiteSpace($Proxy)) {
    $Params.Proxy = $Proxy
}
Invoke-RestMethod @Params | Out-Null
`.trim()
