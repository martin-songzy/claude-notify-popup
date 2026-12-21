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

## 升级到新版本

GitHub 上发布新版本后，在你的 Claude Code 里依次运行两条命令，然后重启 Claude Code：

```text
/plugin marketplace update claude-notify-popup
/plugin update notify-popup
```

说明：

- `/plugin marketplace update` 刷新插件清单（去 GitHub 拉取最新的 `marketplace.json`）；不刷新的话，本地仍按上一次看到的版本判断。
- `/plugin update notify-popup` 按新清单安装新版本。官方提示更新后**需要重启才生效**，不想重启时可先试 `/reload-plugins`。
- 你的 Telegram 配置放在 `settings.json` 的 `env` 或固定位置的 `notify-popup.env`，都在插件目录之外，**升级不会丢失**。

命令行等价写法（在终端或 Claude Code 输入框用 `!` 前缀执行）：

```bash
claude plugin marketplace update claude-notify-popup
claude plugin update notify-popup@claude-notify-popup
```

### 常见问题：`marketplace update` 失败

如果提示类似：

```text
✘ No marketplaces updated · 1 marketplace could not be refreshed
Claude Code won't fetch https://github.com/martin-songzy/claude-notify-popup.git
```

通常是网络或代理临时问题（例如 `http.proxy` 代理暂时不可用）。确认能正常访问 GitHub 后，重试一次即可。

## 功能特性

- **完全内置，无需外部脚本**：桌面弹窗（纯 .NET WPF 不抢焦点 + WinForms 兜底）和 Telegram 推送均内置于插件中，自动探测 PowerShell 路径，不依赖写死的用户名目录。
- **零 Token 消耗的 `/notify` 命令**（任务运行中也可随时切换）：
  - `/notify` — 查看当前弹窗和 Telegram 开关状态（缺少配置时会直接提示）
  - `/notify popup on|off` — 开启 / 关闭 Windows 桌面弹窗
  - `/notify telegram on|off`（支持简写 `/notify tg on|off`）— 开启 / 关闭 Telegram 通知（若缺少 Bot Token / Chat ID 会立即给出警告）
- **重启恢复默认**：每次重新打开 Claude Code 默认恢复「弹窗开、Telegram 关」。
- **底部状态栏单行展示**：直接在输入框底栏右侧显示 `弹窗:开 TG:关`，不额外占用新行。
- **4 类通知时机**：任务完成（带 1.5 秒防抖与子代理等待）、等待权限/确认、请求报错、子代理运行满 30 分钟超时提醒。
- **自动联动 `model-retry`（松耦合）**：如果同时安装了 [`claude-model-retry`](https://github.com/martin-songzy/claude-model-retry)，在自动重试与切换备用模型期间不会重复触发错误弹窗或 Telegram 告警；只有关闭重试、遇到不可重试错误或所有模型均失败彻底停止时才正常告警。未安装 `model-retry` 时独立运行，无任何依赖。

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

## 发版流程（维护者）

1. 修改代码。
2. 递增 `.claude-plugin/plugin.json` 里的 `version`（例如 `0.2.2` → `0.2.3`）。Claude Code 靠这个字段判断是否有新版，不改版本号则 `/plugin update` 不会更新。
3. 运行校验与测试：

   ```bash
   claude plugin validate .
   claude plugin test .
   ```

4. 提交并推送，同时打上版本标签：

   ```bash
   claude plugin tag
   git push origin main --tags
   ```

## License

[MIT](./LICENSE)
