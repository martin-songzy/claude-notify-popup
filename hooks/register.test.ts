import type { AgentInfo, On, RenderElement } from 'claude-code'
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
    agents?: () => AgentInfo[]
  },
) {
  const clock = mock.clock(on, { now: 100_000 })
  on('command.register', () => ({ value: { command: 'notify' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.state', (_, e) => ({ status: e.status }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  on('env.get', (_, e) => ({ value: overrides?.env ? overrides.env(e.name) : undefined }))
  if (overrides?.agents) {
    on('agent.list', () => ({ value: overrides.agents!() }))
  }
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
  await clock.advance(400)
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

test('Subagent StopFailure is ignored and only main-thread StopFailure alerts', async ($, on) => {
  const runs: RunCall[] = []
  const fetches: FetchCall[] = []
  const clock = setupHarness(on, runs, fetches)

  await $.session.start({
    cwd: 'D:\\work\\demo',
    surface: 'terminal',
    isInteractive: true,
  })

  await $.classic.SubagentStart({ agent_id: 'sub-err', agent_type: 'Explore' })
  await $.classic.StopFailure({
    agent_id: 'sub-err',
    error: 'server_error',
    error_details: '子代理临时请求失败',
    cwd: 'D:\\work\\demo',
  })
  await clock.settle()
  expect(runs.length).toBe(0)

  // 子代理报错后主代理正常完成，仍应正常触发「Claude 完成」而不是错误告警
  await $.classic.Stop({ stop_hook_active: false, cwd: 'D:\\work\\demo' })
  await clock.advance(1500)
  expect(runs.length).toBe(1)
  expect(decodeStdinLines(runs[0]?.stdin)[0]).toBe('Claude 完成')

  // 主代理自身真正报错（无 agent_id）才弹出错误告警
  await $.prompt.submit({
    text: 'next turn',
    wait: false,
    origin: { kind: 'composer' },
  })
  await $.classic.StopFailure({
    error: 'overloaded',
    error_details: '主代理服务过载',
    cwd: 'D:\\work\\demo',
  })
  await clock.advance(400)
  expect(runs.length).toBe(2)
  expect(decodeStdinLines(runs[1]?.stdin).slice(0, 2)).toEqual([
    'Claude 遇到错误',
    '主代理服务过载',
  ])
})

test(
  'Suppresses StopFailure notification while model-retry is retrying, and alerts once retries stop',
  {
    plugins: [
      {
        name: 'model-retry',
        register: on => {
          let failures = 0
          on('classic.StopFailure', async ($, e, next) => {
            failures += 1
            const retrying = failures <= 2
            await $.state.set(
              { plugin: 'model-retry', key: 'status' } as never,
              {
                shape: 'model-retry-status-2',
                value: { retrying },
              } as never,
            )
            return next(e)
          })
        },
      },
    ],
  },
  async ($, on) => {
    const runs: RunCall[] = []
    const fetches: FetchCall[] = []
    const clock = setupHarness(on, runs, fetches)

    await $.session.start({
      cwd: 'D:\\work\\demo',
      surface: 'terminal',
      isInteractive: true,
    })

    // 第 1、2 次失败：model-retry 接管重试（retrying: true）-> notify-popup 不弹窗
    await $.classic.StopFailure({
      error: 'rate_limit',
      error_details: 'HTTP 429 Too Many Requests',
      cwd: 'D:\\work\\demo',
    })
    await clock.advance(1000)
    expect(runs.length).toBe(0)

    await $.classic.StopFailure({
      error: 'server_error',
      error_details: 'HTTP 503 Service Unavailable',
      cwd: 'D:\\work\\demo',
    })
    await clock.advance(1000)
    expect(runs.length).toBe(0)

    // 第 3 次失败：model-retry 重试耗尽停止（retrying: false）-> 正常弹出错误通知
    await $.classic.StopFailure({
      error: 'rate_limit',
      error_details: '所有模型重试均已失败',
      cwd: 'D:\\work\\demo',
    })
    await clock.advance(400)
    expect(runs.length).toBe(1)
    expect(decodeStdinLines(runs[0]?.stdin).slice(0, 2)).toEqual([
      'Claude 遇到错误',
      '所有模型重试均已失败',
    ])
  },
)

function makeAgentInfo(
  id: string,
  status: AgentInfo['status'],
  taskStatus: AgentInfo['taskStatus'] = status === 'completed' || status === 'failed' ? status : 'running',
): AgentInfo {
  return {
    id,
    description: `task ${id}`,
    type: 'Explore',
    status,
    kind: 'local_agent',
    taskStatus,
    label: `task ${id}`,
    startTime: 100_000,
    cwd: 'D:\\work\\demo',
    tokenCount: 0,
    tokenSamples: [],
    hasRow: true,
  }
}

test('Multiple staggered subagents alert strictly every 30 min and stale subagents are pruned', async ($, on) => {
  const runs: RunCall[] = []
  const fetches: FetchCall[] = []
  let liveAgents: AgentInfo[] = [
    makeAgentInfo('sub-a', 'running'),
    makeAgentInfo('sub-b', 'running'),
  ]
  const clock = setupHarness(on, runs, fetches, '', {
    agents: () => liveAgents,
  })

  await $.session.start({
    cwd: 'D:\\work\\demo',
    surface: 'terminal',
    isInteractive: true,
  })

  // 两个子代理错开 5 分钟启动
  await $.classic.SubagentStart({ agent_id: 'sub-a', agent_type: 'Explore' })
  await clock.advance(5 * 60_000)
  await $.classic.SubagentStart({ agent_id: 'sub-b', agent_type: 'Explore' })

  // 到 30 分钟时，sub-a 触发第 1 次超时告警
  await clock.advance(25 * 60_000)
  expect(runs.length).toBe(1)
  expect(decodeStdinLines(runs[0]?.stdin)[0]).toBe('子代理超时')

  // 再过 5 分钟（sub-b 满 30 分钟），因为统一冷却未满 30 分钟，不得重复弹窗
  await clock.advance(5 * 60_000)
  expect(runs.length).toBe(1)

  // 再过 24 分钟（距上次告警共 29 分钟），仍不弹
  await clock.advance(24 * 60_000)
  expect(runs.length).toBe(1)

  // 再过 1 分钟（距上次告警满 30 分钟），准时触发第 2 次超时告警
  await clock.advance(60_000)
  expect(runs.length).toBe(2)
  expect(decodeStdinLines(runs[1]?.stdin)[0]).toBe('子代理超时')

  // 模拟子代理异常结束未发 SubagentStop，但 agent.list 显示已结束
  liveAgents = [
    makeAgentInfo('sub-a', 'failed', 'failed'),
    makeAgentInfo('sub-b', 'completed', 'completed'),
  ]
  await clock.advance(40 * 60_000)
  // 幽灵子代理被清理，不再继续弹超时告警
  expect(runs.length).toBe(2)
})


