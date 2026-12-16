import type { On, RenderElement } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

type RunCall = {
  argv: readonly string[]
  stdin?: string
}

type FetchCall = {
  url: string
  body?: string
}

const CMD_BASE = {
  origin: { kind: 'composer' as const },
  presentation: { isFullscreen: true, columns: 120 },
}

function decodeBase64Utf8(b64: string): string {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new TextDecoder().decode(bytes)
}

function decodeStdinLines(stdin?: string): string[] {
  if (!stdin) return []
  return stdin.split('\n').map(line => (line ? decodeBase64Utf8(line) : ''))
}

function setupHarness(
  on: On,
  runs: RunCall[],
  fetches: FetchCall[],
  dotEnvContent = '',
  overrides?: {
    env?: (name: string) => string | undefined
    read?: (path: string) => string
  },
) {
  const clock = mock.clock(on, { now: 100_000 })
  on('command.register', () => ({ value: { command: 'notify' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('env.get', (_, e) => ({ value: overrides?.env ? overrides.env(e.name) : undefined }))
  on('fs.stat', () => ({
    value: {
      kind: 'file' as const,
      size: 1,
      mtimeMs: 0,
      isLink: false,
      version: 1,
    },
  }))
  on('fs.read', (_, e) => ({
    value: overrides?.read ? overrides.read(e.path) : dotEnvContent,
  }))
  on('process.run', (_, e) => {
    runs.push({ argv: e.argv, stdin: e.init?.stdin })
    return {
      value: {
        exitCode: 0,
        stdout: '',
        stderr: '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })
  on('http.fetch', (_, e) => {
    fetches.push({
      url: e.url,
      body: typeof e.init?.body === 'string' ? e.init.body : undefined,
    })
    return {
      value: {
        status: 200,
        ok: true,
        headers: {},
        text: '{"ok":true}',
      },
    }
  })
  on('classic.Stop', () => ({}))
  on('classic.StopFailure', () => ({}))
  on('classic.Notification', () => ({}))
  on('classic.SubagentStart', () => ({}))
  on('classic.SubagentStop', () => ({}))
  on('session.end', () => ({ sessionId: 'test-session' }))
  return clock
}

test('/notify toggles popup and telegram and updates SessionMode badge', async ($, on) => {
  const runs: RunCall[] = []
  const fetches: FetchCall[] = []
  const clock = setupHarness(
    on,
    runs,
    fetches,
    'TELEGRAM_BOT_TOKEN=dummy-token\nTELEGRAM_CHAT_ID=123456',
  )

  on('ui.render', { component: 'SessionMode' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return h(Text, null, e.props.modes.join(' & ')) as RenderElement
  })

  await $.session.start({
    cwd: 'D:\\work\\demo',
    surface: 'terminal',
    isInteractive: true,
  })

  const status1 = await $.command.run({ command: 'notify', args: '', ...CMD_BASE })
  expect(status1.text).toBe('弹窗：开；Telegram：关')

  const ui = await $.ui.mount({
    plugin: 'notify-popup',
    component: 'SessionMode',
    surface: 'terminal',
    props: { modes: ['focus'] },
  })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('focus & 弹窗:开 TG:关')

  const resOn = await $.command.run({
    command: 'notify',
    args: 'telegram on',
    ...CMD_BASE,
  })
  expect(resOn.text).toBe('Telegram通知已开启')
  await clock.settle()
  expect((await ui.find({ type: 'Text' }))?.text).toBe('focus & 弹窗:开 TG:开')

  const resPopOff = await $.command.run({
    command: 'notify',
    args: 'popup off',
    ...CMD_BASE,
  })
  expect(resPopOff.text).toBe('弹窗通知已关闭')
  await clock.settle()
  expect((await ui.find({ type: 'Text' }))?.text).toBe('focus & 弹窗:关 TG:开')

  const resTgOff = await $.command.run({
    command: 'notify',
    args: 'tg off',
    ...CMD_BASE,
  })
  expect(resTgOff.text).toBe('Telegram通知已关闭')
  await clock.settle()
  expect((await ui.find({ type: 'Text' }))?.text).toBe('focus & 弹窗:关 TG:关')

  const bad = await $.command.run({
    command: 'notify',
    args: 'foo bar',
    ...CMD_BASE,
  })
  expect(bad.text).toContain('用法：/notify')

  await ui.unmount()
})

test('Stop fires embedded popup and reads .env for native HTTP Telegram send', async ($, on) => {
  const runs: RunCall[] = []
  const fetches: FetchCall[] = []
  const dotEnv = [
    '# comment line',
    'TELEGRAM_BOT_TOKEN="dummy-token-123"',
    'TELEGRAM_CHAT_ID=987654321',
  ].join('\n')
  const clock = setupHarness(on, runs, fetches, dotEnv)

  await $.session.start({
    cwd: 'D:\\work\\demo-app',
    surface: 'terminal',
    isInteractive: true,
  })

  await $.classic.Stop({ stop_hook_active: false, cwd: 'D:\\work\\demo-app' })
  expect(runs.length).toBe(0)

  await clock.advance(1500)
  expect(runs.length).toBe(1)
  expect(runs[0]?.argv).toContain('-EncodedCommand')
  expect(decodeStdinLines(runs[0]?.stdin)).toEqual([
    'Claude 完成',
    '等待你的输入',
    'Asterisk',
    'D:\\work\\demo-app',
  ])
  expect(fetches.length).toBe(0)

  await $.command.run({ command: 'notify', args: 'telegram on', ...CMD_BASE })
  await clock.advance(4000)

  await $.classic.Stop({ stop_hook_active: false, cwd: 'D:\\work\\demo-app' })
  await clock.advance(1500)
  expect(runs.length).toBe(2)
  expect(fetches.length).toBe(1)
  expect(fetches[0]?.url).toBe('https://api.telegram.org/botdummy-token-123/sendMessage')
  const payload = JSON.parse(fetches[0]?.body ?? '{}') as {
    chat_id?: string
    text?: string
    disable_notification?: boolean
  }
  expect(payload.chat_id).toBe('987654321')
  expect(payload.text).toBe('Claude 完成 [demo-app]\n等待你的输入')
  expect(payload.disable_notification).toBe(false)
})

test('TELEGRAM_PROXY in .env routes Telegram through PowerShell proxy helper', async ($, on) => {
  const runs: RunCall[] = []
  const fetches: FetchCall[] = []
  const dotEnv = [
    'TELEGRAM_BOT_TOKEN=dummy-token-proxy',
    'TELEGRAM_CHAT_ID=112233',
    'TELEGRAM_PROXY=socks5://127.0.0.1:1080',
    'TELEGRAM_DISABLE_NOTIFICATION=true',
  ].join('\n')
  const clock = setupHarness(on, runs, fetches, dotEnv)

  await $.session.start({
    cwd: 'D:\\work\\proj',
    surface: 'terminal',
    isInteractive: true,
  })

  await $.command.run({ command: 'notify', args: 'popup off', ...CMD_BASE })
  await $.command.run({ command: 'notify', args: 'tg on', ...CMD_BASE })
  await $.classic.Notification({
    notification_type: 'permission_prompt',
    message: '需要批准执行命令',
    cwd: 'D:\\work\\proj',
  })
  await clock.settle()

  expect(fetches.length).toBe(0)
  expect(runs.length).toBe(1)
  expect(decodeStdinLines(runs[0]?.stdin)).toEqual([
    'dummy-token-proxy',
    '112233',
    'Claude 需要操作 [proj]\n需要批准执行命令',
    'socks5://127.0.0.1:1080',
    'true',
  ])
})

test('Notification and StopFailure fire immediately and StopFailure suppresses Stop', async ($, on) => {
  const runs: RunCall[] = []
  const fetches: FetchCall[] = []
  const clock = setupHarness(on, runs, fetches)

  await $.session.start({
    cwd: 'D:\\work\\demo',
    surface: 'terminal',
    isInteractive: true,
  })

  await $.classic.Notification({
    notification_type: 'permission_prompt',
    message: '需要批准执行命令',
    cwd: 'D:\\work\\demo',
  })
  await clock.settle()
  expect(runs.length).toBe(1)
  expect(decodeStdinLines(runs[0]?.stdin).slice(0, 2)).toEqual([
    'Claude 需要操作',
    '需要批准执行命令',
  ])

  await $.classic.Notification({
    notification_type: 'idle_prompt',
    message: 'ignored',
    cwd: 'D:\\work\\demo',
  })
  await clock.settle()
  expect(runs.length).toBe(1)

  await $.classic.StopFailure({
    error: 'rate_limit',
    error_details: 'API 请求频率超限',
    cwd: 'D:\\work\\demo',
  })
  await clock.settle()
  expect(runs.length).toBe(2)
  expect(decodeStdinLines(runs[1]?.stdin).slice(0, 2)).toEqual([
    'Claude 遇到错误',
    'API 请求频率超限',
  ])

  await $.classic.Stop({ stop_hook_active: false, cwd: 'D:\\work\\demo' })
  await clock.advance(2000)
  expect(runs.length).toBe(2)
})

test('Subagent suppresses Stop, alerts after 30 min, and notifies on SubagentStop', async ($, on) => {
  const runs: RunCall[] = []
  const fetches: FetchCall[] = []
  const clock = setupHarness(on, runs, fetches)

  await $.session.start({
    cwd: 'D:\\work\\demo',
    surface: 'terminal',
    isInteractive: true,
  })

  await $.classic.SubagentStart({ agent_id: 'sub-1', agent_type: 'Explore' })
  await $.classic.Stop({ stop_hook_active: false, cwd: 'D:\\work\\demo' })
  await clock.advance(2000)
  expect(runs.length).toBe(0)

  await clock.advance(30 * 60_000)
  expect(runs.length).toBe(1)
  expect(decodeStdinLines(runs[0]?.stdin)[0]).toBe('子代理超时')

  await $.classic.SubagentStop({
    agent_id: 'sub-1',
    agent_type: 'Explore',
    agent_transcript_path: '',
    stop_hook_active: false,
    cwd: 'D:\\work\\demo',
  })
  await clock.advance(1500)
  expect(runs.length).toBe(2)
  expect(decodeStdinLines(runs[1]?.stdin)[0]).toBe('Claude 完成')
})

test('/notify warns when Telegram credentials are missing and reads persistent notify-popup.env', async ($, on) => {
  const runs: RunCall[] = []
  const fetches: FetchCall[] = []
  let hasPersistentEnv = false
  const clock = setupHarness(on, runs, fetches, '', {
    env: name => {
      if (name === 'CLAUDE_CONFIG_DIR') return 'D:\\config\\claude'
      if (name === 'TELEGRAM_CHAT_ID') return '555666'
      return undefined
    },
    read: path => {
      if (hasPersistentEnv && /[\\/]notify-popup\.env$/i.test(path)) {
        return 'TELEGRAM_BOT_TOKEN=persistent-token-789\n'
      }
      return ''
    },
  })

  await $.session.start({
    cwd: 'D:\\work\\demo',
    surface: 'terminal',
    isInteractive: true,
  })

  const warnOn = await $.command.run({
    command: 'notify',
    args: 'tg on',
    ...CMD_BASE,
  })
  expect(warnOn.text).toContain('未检测到 TELEGRAM_BOT_TOKEN')

  const warnStatus = await $.command.run({
    command: 'notify',
    args: '',
    ...CMD_BASE,
  })
  expect(warnStatus.text).toContain('未配置 TELEGRAM_BOT_TOKEN')

  hasPersistentEnv = true
  const okOn = await $.command.run({
    command: 'notify',
    args: 'tg on',
    ...CMD_BASE,
  })
  expect(okOn.text).toBe('Telegram通知已开启')

  await $.classic.Stop({ stop_hook_active: false, cwd: 'D:\\work\\demo' })
  await clock.advance(1500)
  expect(fetches.length).toBe(1)
  expect(fetches[0]?.url).toBe(
    'https://api.telegram.org/botpersistent-token-789/sendMessage',
  )
  expect(JSON.parse(fetches[0]?.body ?? '{}')).toMatchObject({
    chat_id: '555666',
  })
})

