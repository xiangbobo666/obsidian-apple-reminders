import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type AppleRemindersSyncPlugin from "./main";

export class AppleRemindersSettingTab extends PluginSettingTab {
  plugin: AppleRemindersSyncPlugin;

  constructor(app: App, plugin: AppleRemindersSyncPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  async display(): Promise<void> {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Apple Reminders Sync 设置" });

    // Connection status box
    const status = this.plugin.bridge.status;
    const statusBox = containerEl.createDiv({ cls: "ars-settings-status" });
    const statusText = status.authorized
      ? `✅ 已连接 macOS 提醒事项（EventKit 实时监听中，已跟踪 ${this.plugin.syncEngine.getAllRecords().length} 条提醒）`
      : `⚠️ 尚未连接提醒事项（状态：${status.authStatus}${status.lastError ? " / " + status.lastError : ""}）`;
    statusBox.createDiv({ text: statusText });

    if (!status.authorized) {
      statusBox.createDiv({
        text: "请在 macOS「系统设置 → 隐私与安全性 → 提醒事项」中允许 Obsidian 访问提醒事项，然后点击下方「重新检测」。",
        cls: "ars-settings-hint",
      });
    }

    new Setting(containerEl)
      .setName("连接检测与手动同步")
      .setDesc("正常情况下依赖系统原生 EventKit 推送，无需手动同步；也可在此随时手动对账。")
      .addButton((btn) =>
        btn.setButtonText("重新检测权限").onClick(async () => {
          try {
            const res = await this.plugin.bridge.ping();
            new Notice(res.authorized ? "已授权，连接正常" : `当前状态：${res.authStatus}`);
            void this.display();
          } catch (err) {
            new Notice(`检测失败: ${err instanceof Error ? err.message : String(err)}`);
          }
        })
      )
      .addButton((btn) =>
        btn
          .setButtonText("立即同步")
          .setCta()
          .onClick(async () => {
            const { updated } = await this.plugin.syncEngine.syncFromAppleReminders(true);
            new Notice(updated > 0 ? `同步完成，更新了 ${updated} 条提醒` : "已是最新状态");
          })
      );

    // Default reminder list
    const lists = await this.plugin.syncEngine.getLists(true);
    new Setting(containerEl)
      .setName("默认提醒清单")
      .setDesc("新建提醒时默认选中的苹果提醒事项清单")
      .addDropdown((dd) => {
        dd.addOption("", "跟随系统默认清单");
        for (const l of lists) {
          dd.addOption(l.id, l.isDefault ? `${l.title}（系统默认）` : l.title);
        }
        dd.setValue(this.plugin.data.settings.defaultListId);
        dd.onChange(async (val) => {
          this.plugin.data.settings.defaultListId = val;
          await this.plugin.persistData();
        });
      });

    new Setting(containerEl)
      .setName("计划结束时间标题前缀")
      .setDesc("同步到苹果提醒事项标题末尾的格式，如「止」显示为：[止 11-28 18:00]")
      .addText((text) =>
        text
          .setPlaceholder("止")
          .setValue(this.plugin.data.settings.endTimePrefix)
          .onChange(async (val) => {
            this.plugin.data.settings.endTimePrefix = val.trim() || "止";
            await this.plugin.persistData();
          })
      );

    new Setting(containerEl)
      .setName("在笔记行内显示建立时间（➕）")
      .setDesc("关闭后笔记里只保留提醒时间、计划结束时间和实际完成时间")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.data.settings.showCreatedTime)
          .onChange(async (val) => {
            this.plugin.data.settings.showCreatedTime = val;
            await this.plugin.persistData();
          })
      );

    new Setting(containerEl)
      .setName("提醒备注末尾附带跳回 Obsidian 链接")
      .setDesc("在苹果提醒事项的备注底部附加 obsidian:// 链接，方便从手机或 Mac 一键回到原笔记")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.data.settings.appendObsidianLink)
          .onChange(async (val) => {
            this.plugin.data.settings.appendObsidianLink = val;
            await this.plugin.persistData();
          })
      );
  }
}
