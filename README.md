# Obsidian Apple Reminders Sync

极简、实时双向同步 **Obsidian** 笔记任务与 **macOS 苹果提醒事项（Apple Reminders）** 的一体化插件。

采用 **Obsidian 插件（TypeScript） + 内嵌轻量原生 Swift EventKit Helper** 架构：无需外部常驻菜单栏软件，基于 `EKEventStoreChangedNotification` 实现毫秒级双向实时推送，彻底告别定时轮询与臃肿的 Tasks 弹窗。

## 核心特性

- **极简字段，拒绝臃肿**：只保留常用核心字段——标题、提醒时间（`🔔`）、计划结束时间（`🏁`）、建立时间（`➕`）、实际完成时间（`✅`）、所属清单与备注。
- **双结束时间保留**：打勾完成时保留原计划结束时间（`🏁`），并额外追加实际完成时间（`✅`）。
- **智能年份格式**：同一年自动省略年份（`11-28 09:00`），跨年自动补全年份（`2027-01-05 09:00`）。
- **计划结束时间同步到苹果提醒**：自动拼接至提醒标题末尾（如 `提交方案 [止 11-28 18:00]`），在苹果端修改括号内时间同样会解析回写。
- **纯 Markdown + 视觉胶囊**：底层保留可读的纯文本 Markdown（通过隐藏注释 `%%rem:id%%` 稳定绑定），在实时预览与阅读视图中渲染为清爽可点击的时间胶囊。
- **真正实时同步**：通过 `stdin/stdout` 长连接与 Swift 原生 `EventKit` 助手通信，随 Obsidian 自动启停。

## 示例格式

```markdown
- [ ] 提交项目方案 🔔 11-28 09:00 🏁 11-28 18:00 ➕ 11-27 22:45 %%rem:a1b2c3d4%%
- [x] 提交项目方案 🔔 11-28 09:00 🏁 11-28 18:00 ➕ 11-27 22:45 ✅ 11-28 17:30 %%rem:a1b2c3d4%%
```

## 系统要求

- macOS 14.0+（Apple Silicon）
- Swift 工具链（Xcode Command Line Tools）
- Node.js 18+

## 构建与部署

```bash
npm install
npm run build
```

部署到本地 Obsidian Vault：

```bash
OBSIDIAN_VAULT="/path/to/your/obsidian/vault" npm run deploy
```

或者在项目根目录新建 `.deploy.local`（已加入 `.gitignore`）：

```bash
OBSIDIAN_VAULT="/path/to/your/obsidian/vault"
```

之后直接运行 `npm run deploy` 即可自动编译并部署。然后在 Obsidian **设置 → 第三方插件** 中刷新并启用 **Apple Reminders Sync**，按系统提示授予提醒事项访问权限即可使用。
