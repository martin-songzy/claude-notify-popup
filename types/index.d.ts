export type NotifyChannels = {
  popup: boolean
  telegram: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'notify-popup': {
      channels: Shaped<NotifyChannels>
    }
  }
}
