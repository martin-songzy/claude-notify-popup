# notify-popup

Claude Code Windows 通知插件：内置桌面右下角不抢焦点弹窗与 Telegram 推送，支持 `/notify` 秒切开关与底部状态栏单行状态显示。

## 环境要求

- Windows 10 / 11
- 推荐安装 PowerShell 7（`pwsh`），插件会自动从 `CLAUDE_NOTIFY_PWSH`、系统 `PATH` 及常见安装路径探测；未安装时自动回退到系统自带的 `powershell.exe`。

## 安装方式

在 Claude Code 终端会话中运行：

```text
/plugin install notify-popup --marketplace martin-songzy/claude-notify-popup
```

或分两步添加市场后安装：

```text
/plugin marketplace add martin-songzy/claude-notify-popup
/plugin install notify-popup@claude-notify-popup
```

## 功能特性

- **完全内置，无需外部脚本**：桌面弹窗（纯 .NET WPF 不抢焦点 + WinForms 兜底）和 Telegram 推送均内置于插件中，自动探测 PowerShell 路径，不依赖写死的用户名目录。
- **零 Token 消耗的 `/notify` 命令**（任务运行中也可随时切换）：
  - `/notify` — 查看当前弹窗和 Telegram 开关状态（缺少配置时会直接提示）
  - `/notify popup on|off` — 开启 / 关闭 Windows 桌面弹窗
  - `/notify telegram on|off`（支持简写 `/notify tg on|off`）— 开启 / 关闭 Telegram 通知（若缺少 Bot Token / Chat ID 会立即给出警告）
- **重启恢复默认**：每次重新打开 Claude Code 默认恢复「弹窗开、Telegram 关」。
- **底部状态栏单行展示**：直接在输入框底栏右侧显示 `弹窗:开 TG:关`，不额外占用新行。
- **4 类通知时机**：任务完成（带 1.5 秒防抖与子代理等待）、等待权限/确认、请求报错、子代理运行满 30 分钟超时提醒。

## 配置 Telegram

> 建议采用**方式一**或**方式二**，插件升级或重装时配置不会丢失。

### 方式一：在 Claude Code `settings.json` 中配置（推荐）

打开 Claude Code 的全局 `settings.json`（默认在 `~/.claude/settings.json`，若设置了 `CLAUDE_CONFIG_DIR` 则在该目录下），在 `env` 字段中加入：

```json
{
  "env": {
    "TELEGRAM_BOT_TOKEN": "你的BotToken",
    "TELEGRAM_CHAT_ID": "你的ChatID"
  }
}
```

保存后重启 Claude Code 生效。

### 方式二：在固定位置创建 `notify-popup.env`（无需重启）

在 `~/.claude/notify-popup.env`（若设置了 `CLAUDE_CONFIG_DIR`，则放在 `%CLAUDE_CONFIG_DIR%\notify-popup.env`）创建文件，格式参考 `.env.example`：

```env
TELEGRAM_BOT_TOKEN=你的BotToken
TELEGRAM_CHAT_ID=你的ChatID
# 可选：自定义代理（如 socks5://127.0.0.1:1080），留空则沿用系统/Claude的 HTTP_PROXY/HTTPS_PROXY
# TELEGRAM_PROXY=socks5://127.0.0.1:1080
# 可选：是否静音发送（默认 false）
# TELEGRAM_DISABLE_NOTIFICATION=false
```

### 配置读取优先级

1. 插件安装目录下的 `.env`（向后兼容，可局部覆盖）
2. `%CLAUDE_CONFIG_DIR%\notify-popup.env`
3. `~/.claude/notify-popup.env`
4. 环境变量（`settings.json` 的 `env` 或系统环境变量）

### 其他可选环境变量

- `CLAUDE_NOTIFY_PWSH`：手动指定 `pwsh.exe` 的完整路径。

## License

[MIT](./LICENSE)
