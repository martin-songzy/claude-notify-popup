import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import type { NotifyChannels } from '../types'
import {
  TELEGRAM_PROXY_PS1,
  WINDOWS_POPUP_PS1,
  basename,
  encodePwshCommand,
  parseDotEnv,
  shortText,
  toBase64Utf8,
} from './notify-helpers'

const PWSH_FIXED_CANDIDATES = [
  'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
] as const
const FALLBACK_POWERSHELL = 'powershell.exe'

const REMINDER_MS = 30 * 60_000
const POLL_MS = 15_000
const SETTLE_GRACE_MS = 1500
const ERROR_SETTLE_GRACE_MS = 400
const DEDUPE_MS = 3000
const PROCESS_TIMEOUT_MS = 20_000
const HTTP_TIMEOUT_MS = 15_000

const ENCODED_POPUP_CMD = encodePwshCommand(WINDOWS_POPUP_PS1)
const ENCODED_TELEGRAM_PROXY_CMD = encodePwshCommand(TELEGRAM_PROXY_PS1)

const channelsAtom = atom(
  { plugin: 'notify-popup', key: 'channels' } as const,
  { popup: true, telegram: false } as NotifyChannels,
  { shape: 'notify-channels-1' },
)

const ACTIVE_AGENT_STATUSES = new Set(['pending', 'running', 'waiting'])

type SubagentTrack = {
  startedAt: number
}

type TelegramConfig = {
  botToken: string
  chatId: string
  proxy: string
  disableNotification: boolean
}

type RuntimeState = {
  isInteractive: boolean
  sessionCwd: string
  sessionStatus: 'busy' | 'waiting' | 'idle'
  hadErrorThisTurn: boolean
  modelRetrying: boolean
  waitingForChildren: boolean
  generation: number
  completionTimer: Timer | undefined
  errorTimer: Timer | undefined
  pollTimer: Timer | undefined
  cachedPwsh: string | undefined
  lastTimeoutAlertAt: number
  activeSubagents: Map<string, SubagentTrack>
  lastFired: Map<string, number>
}

function formatBadge(ch: NotifyChannels): string {
  return `弹窗:${ch.popup ? '开' : '关'} TG:${ch.telegram ? '开' : '关'}`
}

function cancelCompletionTimer(rt: RuntimeState): void {
  if (rt.completionTimer) {
    rt.completionTimer.cancel()
    rt.completionTimer = undefined
  }
}

function cancelErrorTimer(rt: RuntimeState): void {
  if (rt.errorTimer) {
    rt.errorTimer.cancel()
    rt.errorTimer = undefined
  }
}

function stopPollTimer(rt: RuntimeState): void {
  if (rt.pollTimer) {
    rt.pollTimer.cancel()
    rt.pollTimer = undefined
  }
}

function stopAllTimers(rt: RuntimeState): void {
  rt.generation += 1
  cancelCompletionTimer(rt)
  cancelErrorTimer(rt)
  stopPollTimer(rt)
}

async function fileExists($: EngineInterface, filePath: string): Promise<boolean> {
  try {
    await $.fs.stat(filePath)
    return true
  } catch {
    return false
  }
}

async function resolvePwsh($: EngineInterface, rt: RuntimeState): Promise<string> {
  if (rt.cachedPwsh) return rt.cachedPwsh

  const candidates: string[] = []
  const seen = new Set<string>()
  const addCandidate = (p: string) => {
    const trimmed = p.trim()
    if (!trimmed) return
    const key = trimmed.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    candidates.push(trimmed)
  }

  const envPwsh = (await $.env.get('CLAUDE_NOTIFY_PWSH'))?.trim()
  if (envPwsh) addCandidate(envPwsh)

  const pathVar = (await $.env.get('PATH')) ?? (await $.env.get('Path')) ?? ''
  for (const rawDir of pathVar.split(';')) {
    const dir = rawDir.trim().replace(/^"+|"+$/g, '').replace(/[\\/]+$/, '')
    if (dir) addCandidate(`${dir}\\pwsh.exe`)
  }

  const programFiles = (await $.env.get('ProgramFiles'))?.trim()
  if (programFiles) addCandidate(`${programFiles}\\PowerShell\\7\\pwsh.exe`)

  const localAppData = (await $.env.get('LOCALAPPDATA'))?.trim()
  if (localAppData) {
    addCandidate(`${localAppData}\\Microsoft\\WindowsApps\\pwsh.exe`)
  }

  for (const fixed of PWSH_FIXED_CANDIDATES) {
    addCandidate(fixed)
  }

  for (const candidate of candidates) {
    if (await fileExists($, candidate)) {
      rt.cachedPwsh = candidate
      return rt.cachedPwsh
    }
  }

  rt.cachedPwsh = FALLBACK_POWERSHELL
  return rt.cachedPwsh
}

async function loadDotEnvFile(
  $: EngineInterface,
  filePath: string,
): Promise<Record<string, string>> {
  try {
    const raw = await $.fs.read(filePath)
    if (typeof raw === 'string') {
      return parseDotEnv(raw)
    }
  } catch {
    // 配置文件不存在或不可读时跳过
  }
  return {}
}

async function loadTelegramConfig($: EngineInterface): Promise<TelegramConfig> {
  const envFilePaths: string[] = []
  const seen = new Set<string>()
  const addPath = (p: string) => {
    const normalized = p.trim().replace(/[\\/]+/g, '/')
    if (!normalized) return
    const key = normalized.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    envFilePaths.push(normalized)
  }

  addPath(`${$.plugin.root}/.env`)

  const configDir = (await $.env.get('CLAUDE_CONFIG_DIR'))?.trim().replace(/[\\/]+$/, '')
  if (configDir) {
    addPath(`${configDir}/notify-popup.env`)
  }

  const homeDir = (
    (await $.env.get('USERPROFILE')) ||
    (await $.env.get('HOME')) ||
    ''
  )
    .trim()
    .replace(/[\\/]+$/, '')
  if (homeDir) {
    addPath(`${homeDir}/.claude/notify-popup.env`)
  }

  // 按优先级合并：前面文件中的非空项优先，缺项由后面的文件补齐
  const dotEnv: Record<string, string> = {}
  for (const envPath of envFilePaths) {
    const parsed = await loadDotEnvFile($, envPath)
    for (const [k, v] of Object.entries(parsed)) {
      if (!dotEnv[k] && v.trim()) {
        dotEnv[k] = v
      }
    }
  }

  const botToken =
    dotEnv.TELEGRAM_BOT_TOKEN?.trim() ||
    (await $.env.get('TELEGRAM_BOT_TOKEN'))?.trim() ||
    ''
  const chatId =
    dotEnv.TELEGRAM_CHAT_ID?.trim() ||
    (await $.env.get('TELEGRAM_CHAT_ID'))?.trim() ||
    ''
  const proxy =
    dotEnv.TELEGRAM_PROXY?.trim() ||
    (await $.env.get('TELEGRAM_PROXY'))?.trim() ||
    ''
  const silentRaw =
    dotEnv.TELEGRAM_DISABLE_NOTIFICATION?.trim() ||
    (await $.env.get('TELEGRAM_DISABLE_NOTIFICATION'))?.trim() ||
    ''

  return {
    botToken,
    chatId,
    proxy,
    disableNotification: silentRaw.toLowerCase() === 'true',
  }
}

function missingTelegramKeys(cfg: TelegramConfig): string[] {
  const missing: string[] = []
  if (!cfg.botToken) missing.push('TELEGRAM_BOT_TOKEN')
  if (!cfg.chatId) missing.push('TELEGRAM_CHAT_ID')
  return missing
}

function fireWindowsPopup(
  $: EngineInterface,
  rt: RuntimeState,
  title: string,
  message: string,
  sound: string,
  cwd: string,
): void {
  void (async () => {
    try {
      const pwsh = await resolvePwsh($, rt)
      const stdin = [
        toBase64Utf8(title),
        toBase64Utf8(message),
        toBase64Utf8(sound),
        toBase64Utf8(cwd),
      ].join('\n')

      await $.process.run(
        [
          pwsh,
          '-NoProfile',
          '-NonInteractive',
          '-WindowStyle',
          'Hidden',
          '-ExecutionPolicy',
          'Bypass',
          '-EncodedCommand',
          ENCODED_POPUP_CMD,
        ],
        {
          stdin,
          timeoutMs: PROCESS_TIMEOUT_MS,
        },
      )
    } catch {
      // 弹窗失败不影响主流程
    }
  })()
}

function fireTelegram(
  $: EngineInterface,
  rt: RuntimeState,
  title: string,
  message: string,
  cwd: string,
): void {
  void (async () => {
    try {
      const cfg = await loadTelegramConfig($)
      if (!cfg.botToken || !cfg.chatId) return

      const dirName = basename(cwd)
      const header = dirName ? `${title} [${dirName}]` : title
      const text = `${header}\n${message}`

      // 若 .env 显式指定了 TELEGRAM_PROXY（如 socks5://...），直接走 PowerShell 代理通道
      if (cfg.proxy) {
        const pwsh = await resolvePwsh($, rt)
        const stdin = [
          toBase64Utf8(cfg.botToken),
          toBase64Utf8(cfg.chatId),
          toBase64Utf8(text),
          toBase64Utf8(cfg.proxy),
          toBase64Utf8(cfg.disableNotification ? 'true' : 'false'),
        ].join('\n')

        await $.process.run(
          [
            pwsh,
            '-NoProfile',
            '-NonInteractive',
            '-WindowStyle',
            'Hidden',
            '-ExecutionPolicy',
            'Bypass',
            '-EncodedCommand',
            ENCODED_TELEGRAM_PROXY_CMD,
          ],
          {
            stdin,
            timeoutMs: PROCESS_TIMEOUT_MS,
          },
        )
        return
      }

      // 默认直接通过 Claude Code 内置网络请求发送（自动沿用宿主机的 HTTP_PROXY/HTTPS_PROXY）
      await $.http.fetch(
        `https://api.telegram.org/bot${cfg.botToken}/sendMessage`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: cfg.chatId,
            text,
            disable_notification: cfg.disableNotification,
          }),
          timeoutMs: HTTP_TIMEOUT_MS,
        },
      )
    } catch {
      // Telegram 通知失败不影响主流程
    }
  })()
}

async function notify(
  $: EngineInterface,
  rt: RuntimeState,
  kind: string,
  title: string,
  message: string,
  sound = 'Asterisk',
  cwdOverride?: string,
): Promise<void> {
  if (!rt.isInteractive) return
  const ch = await read($, channelsAtom)
  if (!ch.popup && !ch.telegram) return

  const now = await $.clock.now()
  if (now - (rt.lastFired.get(kind) ?? -Infinity) < DEDUPE_MS) return
  rt.lastFired.set(kind, now)

  const cwd =
    cwdOverride || rt.sessionCwd || (await $.session.cwd().catch(() => ''))

  if (ch.popup) {
    fireWindowsPopup($, rt, title, message, sound, cwd)
  }

  if (ch.telegram) {
    fireTelegram($, rt, title, message, cwd)
  }
}

async function finishCompletion(
  $: EngineInterface,
  rt: RuntimeState,
  version: number,
  cwdOverride?: string,
): Promise<void> {
  if (
    rt.generation !== version ||
    rt.hadErrorThisTurn ||
    rt.modelRetrying ||
    rt.sessionStatus === 'busy'
  ) {
    return
  }
  if (rt.activeSubagents.size > 0) {
    rt.waitingForChildren = true
    return
  }
  rt.waitingForChildren = false
  await notify($, rt, 'settled', 'Claude 完成', '等待你的输入', 'Asterisk', cwdOverride)
}

function scheduleCompletion(
  $: EngineInterface,
  rt: RuntimeState,
  cwdOverride?: string,
): void {
  if (rt.completionTimer) return
  const version = rt.generation
  rt.completionTimer = $.clock.after(SETTLE_GRACE_MS, () => {
    rt.completionTimer = undefined
    void finishCompletion($, rt, version, cwdOverride)
  })
}

function scheduleErrorNotify(
  $: EngineInterface,
  rt: RuntimeState,
  detail: string,
  cwdOverride?: string,
): void {
  cancelErrorTimer(rt)
  const version = rt.generation
  rt.errorTimer = $.clock.after(ERROR_SETTLE_GRACE_MS, () => {
    rt.errorTimer = undefined
    if (rt.generation !== version || rt.modelRetrying) return
    void notify($, rt, 'final-error', 'Claude 遇到错误', detail, 'Hand', cwdOverride)
  })
}

async function pruneInactiveSubagents(
  $: EngineInterface,
  rt: RuntimeState,
): Promise<void> {
  if (rt.activeSubagents.size === 0) return
  try {
    const listed = await $.agent.list()
    if (!Array.isArray(listed)) return
    const liveIds = new Set<string>()
    for (const agent of listed) {
      if (ACTIVE_AGENT_STATUSES.has(agent.status)) {
        liveIds.add(agent.id)
      }
    }
    for (const id of [...rt.activeSubagents.keys()]) {
      if (!liveIds.has(id)) {
        rt.activeSubagents.delete(id)
      }
    }
  } catch {
    // 宿主不支持或查询失败时保留本地跟踪状态
  }
}

async function checkSubagentTimeouts(
  $: EngineInterface,
  rt: RuntimeState,
): Promise<void> {
  if (!rt.isInteractive) return
  await pruneInactiveSubagents($, rt)
  if (rt.activeSubagents.size === 0) {
    stopPollTimer(rt)
    rt.lastTimeoutAlertAt = -Infinity
    if (rt.waitingForChildren && !rt.hadErrorThisTurn && rt.sessionStatus === 'idle') {
      scheduleCompletion($, rt)
    }
    return
  }

  const now = await $.clock.now()
  let hasOverdue = false
  for (const entry of rt.activeSubagents.values()) {
    if (now - entry.startedAt >= REMINDER_MS) {
      hasOverdue = true
      break
    }
  }

  if (hasOverdue && now - rt.lastTimeoutAlertAt >= REMINDER_MS) {
    rt.lastTimeoutAlertAt = now
    await notify($, rt, 'child-timeout', '子代理超时', '请检查状态', 'Exclamation')
  }
}

function ensurePollTimer($: EngineInterface, rt: RuntimeState): void {
  if (rt.pollTimer) return
  rt.pollTimer = $.clock.every(POLL_MS, () => {
    void checkSubagentTimeouts($, rt)
  })
}

export const register: Register = on => {
  const rt: RuntimeState = {
    isInteractive: true,
    sessionCwd: '',
    sessionStatus: 'idle',
    hadErrorThisTurn: false,
    modelRetrying: false,
    waitingForChildren: false,
    generation: 0,
    completionTimer: undefined,
    errorTimer: undefined,
    pollTimer: undefined,
    cachedPwsh: undefined,
    lastTimeoutAlertAt: -Infinity,
    activeSubagents: new Map<string, SubagentTrack>(),
    lastFired: new Map<string, number>(),
  }

  on('session.start', async ($, e, next) => {
    rt.isInteractive = e.isInteractive
    rt.sessionCwd = e.cwd
    await $.command.register({
      name: 'notify',
      description: '通知开关：/notify popup on|off，/notify telegram on|off',
      argumentHint: '[popup|telegram on|off]',
      immediate: true,
    })
    return next(e)
  })

  on('command.run', { command: 'notify' }, async ($, e) => {
    const raw = e.args.trim().toLowerCase()
    if (!raw) {
      const ch = await read($, channelsAtom)
      let tgStatus = ch.telegram ? '开' : '关'
      if (ch.telegram) {
        const missing = missingTelegramKeys(await loadTelegramConfig($))
        if (missing.length > 0) {
          tgStatus = `开（未配置 ${missing.join('、')}）`
        }
      }
      return {
        text: `弹窗：${ch.popup ? '开' : '关'}；Telegram：${tgStatus}`,
      }
    }

    const words = raw.split(/\s+/)
    const channelArg = words[0]
    const valueArg = words[1]
    const channel =
      channelArg === 'popup'
        ? 'popup'
        : channelArg === 'telegram' || channelArg === 'tg'
          ? 'telegram'
          : undefined

    if (
      words.length !== 2 ||
      !channel ||
      (valueArg !== 'on' && valueArg !== 'off')
    ) {
      return {
        text: '用法：/notify popup on|off，/notify telegram on|off（支持简写 tg）',
      }
    }

    const enabled = valueArg === 'on'
    await update($, channelsAtom, prev => ({
      ...prev,
      [channel]: enabled,
    }))

    if (channel === 'telegram' && enabled) {
      const missing = missingTelegramKeys(await loadTelegramConfig($))
      if (missing.length > 0) {
        return {
          text: `Telegram通知已开启（警告：未检测到 ${missing.join('、')}，消息暂不会发送；请在 settings.json 的 env 或 ~/.claude/notify-popup.env 中配置）`,
        }
      }
    }

    return {
      text: `${channel === 'popup' ? '弹窗' : 'Telegram'}通知已${enabled ? '开启' : '关闭'}`,
    }
  })

  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const ch = await read($, channelsAtom)
    return next({
      ...e,
      props: {
        ...e.props,
        modes: [...e.props.modes, formatBadge(ch)],
      },
    })
  })

  on('session.state', ($, e, next) => {
    rt.sessionStatus = e.status
    return next(e)
  })

  on('prompt.submit', ($, e, next) => {
    rt.hadErrorThisTurn = false
    waitingReset(rt)
    return next(e)
  })

  on('classic.SubagentStart', async ($, e, next) => {
    const now = await $.clock.now()
    if (!rt.activeSubagents.has(e.agent_id)) {
      rt.activeSubagents.set(e.agent_id, {
        startedAt: now,
      })
    }
    ensurePollTimer($, rt)
    return next(e)
  })

  on('classic.SubagentStop', async ($, e, next) => {
    rt.activeSubagents.delete(e.agent_id)
    if (rt.activeSubagents.size === 0) {
      stopPollTimer(rt)
      rt.lastTimeoutAlertAt = -Infinity
      const hasBg = (e.background_tasks?.length ?? 0) > 0
      if (
        rt.waitingForChildren &&
        !hasBg &&
        !rt.hadErrorThisTurn &&
        rt.sessionStatus === 'idle'
      ) {
        scheduleCompletion($, rt, e.cwd)
      }
    }
    return next(e)
  })

  // 监听 model-retry 插件的状态变化（松耦合：未安装 model-retry 时不会触发）
  on('state.set', ($, e, next) => {
    const rec = e as { plugin?: unknown; key?: unknown; value?: unknown }
    if (String(rec.plugin) === 'model-retry' && String(rec.key) === 'status') {
      const raw = rec.value as
        | { value?: { retrying?: unknown }; retrying?: unknown }
        | undefined
      const statusObj =
        raw && typeof raw === 'object' && 'value' in raw && raw.value
          ? raw.value
          : raw
      if (statusObj && typeof statusObj === 'object' && 'retrying' in statusObj) {
        rt.modelRetrying = Boolean(statusObj.retrying)
        if (rt.modelRetrying) {
          cancelErrorTimer(rt)
        }
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.StopFailure', async ($, e, next) => {
    // 忽略子代理自身的 API 报错，仅主代理无法处理导致终止时告警
    if (e.agent_id) {
      rt.activeSubagents.delete(e.agent_id)
      if (rt.activeSubagents.size === 0) {
        stopPollTimer(rt)
        rt.lastTimeoutAlertAt = -Infinity
      }
      return next(e)
    }

    const result = await next(e)
    rt.hadErrorThisTurn = true
    waitingReset(rt)
    if (rt.modelRetrying) {
      return result
    }

    const detail = shortText(
      e.error_details ||
        (typeof e.error === 'string' ? e.error : '') ||
        '请求失败，请查看终端',
      80,
    )
    scheduleErrorNotify($, rt, detail, e.cwd)
    return result
  })

  on('classic.Stop', async ($, e, next) => {
    if (rt.hadErrorThisTurn) return next(e)
    await pruneInactiveSubagents($, rt)
    const hasRunningChildren =
      rt.activeSubagents.size > 0 || (e.background_tasks?.length ?? 0) > 0
    if (hasRunningChildren) {
      rt.waitingForChildren = true
      ensurePollTimer($, rt)
    } else {
      scheduleCompletion($, rt, e.cwd)
    }
    return next(e)
  })

  on('classic.Notification', async ($, e, next) => {
    if (
      e.notification_type === 'permission_prompt' ||
      e.notification_type === 'elicitation_dialog'
    ) {
      const body = shortText(e.message || e.title || '等待你的输入或确认', 60)
      await notify($, rt, 'prompt', 'Claude 需要操作', body, 'Exclamation', e.cwd)
    }
    return next(e)
  })

  on('session.end', ($, e, next) => {
    stopAllTimers(rt)
    rt.activeSubagents.clear()
    rt.lastTimeoutAlertAt = -Infinity
    rt.lastFired.clear()
    rt.waitingForChildren = false
    rt.hadErrorThisTurn = false
    rt.modelRetrying = false
    return next(e)
  })
}

function waitingReset(rt: RuntimeState): void {
  rt.waitingForChildren = false
  rt.generation += 1
  cancelCompletionTimer(rt)
  cancelErrorTimer(rt)
}
