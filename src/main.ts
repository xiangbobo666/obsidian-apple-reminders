import * as path from "path";
import {
  Editor,
  FileSystemAdapter,
  MarkdownView,
  Notice,
  Plugin,
  TFile,
} from "obsidian";
import { BridgeStatus, RemindersBridge } from "./bridge";
import {
  createReminderEditorPlugin,
  registerReminderReadingPostProcessor,
} from "./editorView";
import { extractShortIdFromLine, parseTaskLine } from "./markdownFormat";
import { ReminderModal } from "./modal";
import { AppleRemindersSettingTab } from "./settings";
import { SyncEngine } from "./syncEngine";
import { DEFAULT_SETTINGS, PluginData } from "./types";

export default class AppleRemindersSyncPlugin extends Plugin {
  public data: PluginData = {
    settings: { ...DEFAULT_SETTINGS },
    records: {},
  };
  public bridge!: RemindersBridge;
  public syncEngine!: SyncEngine;

  private statusBarEl: HTMLElement | null = null;
  private focusHandler: (() => void) | null = null;

  async onload(): Promise<void> {
    await this.loadPluginData();

    const pluginDirAbs = this.resolvePluginDirAbsolute();
    this.bridge = new RemindersBridge(pluginDirAbs);
    this.syncEngine = new SyncEngine(
      this.app,
      this.bridge,
      () => this.data,
      () => this.persistData()
    );

    // Status bar indicator
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("ars-status-bar");
    this.statusBarEl.addEventListener("click", () => {
      void this.manualSync();
    });
    this.updateStatusBar(this.bridge.status);

    this.bridge.onStatusChange = (st) => this.updateStatusBar(st);
    this.bridge.onReady = (st) => {
      this.updateStatusBar(st);
      if (st.authorized) {
        void this.syncEngine.getLists(true);
        void this.syncEngine.syncFromAppleReminders(false);
      }
    };
    this.bridge.onStoreChanged = () => {
      // Real-time push from macOS EKEventStoreChangedNotification!
      void this.syncEngine.syncFromAppleReminders(false);
    };

    // Start native Swift EventKit helper
    this.bridge.start();

    // Register Live Preview pill decorations & Reading View post-processor
    const viewCallbacks = {
      getRecord: (shortId: string) => this.syncEngine.getRecord(shortId),
      openEditModal: (shortId: string) => {
        void this.openEditModalById(shortId);
      },
      toggleCompletion: (shortId: string, completed: boolean) => {
        void this.syncEngine.toggleCompletion(shortId, completed);
      },
    };

    this.registerEditorExtension(createReminderEditorPlugin(viewCallbacks));
    this.registerMarkdownPostProcessor((el, ctx) => {
      registerReminderReadingPostProcessor(el, ctx, viewCallbacks);
    });

    // Commands
    this.addCommand({
      id: "create-or-edit-apple-reminder",
      name: "新建或编辑当前行的苹果提醒",
      editorCallback: (editor: Editor, view: MarkdownView) => {
        void this.openCreateOrEditModal(editor, view);
      },
    });

    this.addCommand({
      id: "create-apple-reminder",
      name: "新建苹果提醒",
      editorCallback: (editor: Editor, view: MarkdownView) => {
        void this.openCreateModal(editor, view);
      },
    });

    this.addCommand({
      id: "toggle-current-apple-reminder",
      name: "切换当前行苹果提醒完成状态",
      editorCallback: (editor: Editor) => {
        const line = editor.getLine(editor.getCursor().line);
        const shortId = extractShortIdFromLine(line);
        if (!shortId) {
          new Notice("当前行不是已关联的苹果提醒");
          return;
        }
        const rec = this.syncEngine.getRecord(shortId);
        if (!rec) return;
        void this.syncEngine.toggleCompletion(shortId, !rec.completed);
      },
    });

    this.addCommand({
      id: "sync-apple-reminders-now",
      name: "立即同步苹果提醒事项",
      callback: () => {
        void this.manualSync();
      },
    });

    // Editor right-click context menu
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor, view) => {
        if (!(view instanceof MarkdownView)) return;
        const line = editor.getLine(editor.getCursor().line);
        const shortId = extractShortIdFromLine(line);
        menu.addItem((item) => {
          item
            .setTitle(shortId ? "编辑苹果提醒" : "新建苹果提醒")
            .setIcon("bell")
            .onClick(() => {
              if (shortId) {
                void this.openEditModalById(shortId);
              } else {
                void this.openCreateModal(editor, view);
              }
            });
        });
      })
    );

    // Watch manual Markdown edits & file renames
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        if (file instanceof TFile) {
          this.syncEngine.scheduleFileModifyCheck(file);
        }
      })
    );
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        if (file instanceof TFile) {
          this.syncEngine.handleFileRename(file, oldPath);
        }
      })
    );

    // Reconcile when Obsidian window regains focus (e.g. returning from Reminders or waking Mac)
    this.focusHandler = () => {
      if (this.bridge.status.authorized) {
        void this.syncEngine.syncFromAppleReminders(false);
      }
    };
    window.addEventListener("focus", this.focusHandler);

    // Light safety fallback interval (primary sync is instant EKEventStoreChanged)
    const fallbackMs = Math.max(1, this.data.settings.fallbackSyncMinutes) * 60 * 1000;
    this.registerInterval(
      window.setInterval(() => {
        if (this.bridge.status.authorized) {
          void this.syncEngine.syncFromAppleReminders(false);
        }
      }, fallbackMs)
    );

    // Settings tab
    this.addSettingTab(new AppleRemindersSettingTab(this.app, this));
  }

  onunload(): void {
    if (this.focusHandler) {
      window.removeEventListener("focus", this.focusHandler);
      this.focusHandler = null;
    }
    this.bridge?.stop();
  }

  private resolvePluginDirAbsolute(): string {
    const adapter = this.app.vault.adapter;
    const basePath = adapter instanceof FileSystemAdapter ? adapter.getBasePath() : "";
    const relDir = this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`;
    return path.join(basePath, relDir);
  }

  private async loadPluginData(): Promise<void> {
    const raw = (await this.loadData()) as Partial<PluginData> | null;
    this.data = {
      settings: {
        ...DEFAULT_SETTINGS,
        ...(raw?.settings ?? {}),
      },
      records: raw?.records ?? {},
    };
  }

  async persistData(): Promise<void> {
    await this.saveData(this.data);
  }

  private updateStatusBar(st: BridgeStatus): void {
    if (!this.statusBarEl) return;
    if (st.authorized) {
      this.statusBarEl.setText("🔔 提醒实时同步");
      this.statusBarEl.setAttribute(
        "aria-label",
        "Apple Reminders EventKit 实时连接中（点击手动同步）"
      );
    } else if (st.running) {
      this.statusBarEl.setText("🔔 等待提醒权限");
      this.statusBarEl.setAttribute(
        "aria-label",
        "请在系统设置中授权 Obsidian 访问提醒事项"
      );
    } else {
      this.statusBarEl.setText("🔔 提醒未连接");
      this.statusBarEl.setAttribute("aria-label", st.lastError ?? "助手未运行");
    }
  }

  private async manualSync(): Promise<void> {
    if (!this.bridge.status.authorized) {
      try {
        const res = await this.bridge.ping();
        if (!res.authorized) {
          new Notice("请先在 macOS 系统设置 → 隐私与安全性 → 提醒事项中允许 Obsidian 访问");
          return;
        }
      } catch (err) {
        new Notice(`连接失败: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
    }

    const { updated, missing } = await this.syncEngine.syncFromAppleReminders(true);
    if (updated > 0 || missing > 0) {
      new Notice(`同步完成：更新 ${updated} 条${missing > 0 ? `，苹果端已删除 ${missing} 条` : ""}`);
    } else {
      new Notice("苹果提醒事项已是最新状态");
    }
  }

  private async openCreateOrEditModal(editor: Editor, view: MarkdownView): Promise<void> {
    const line = editor.getLine(editor.getCursor().line);
    const shortId = extractShortIdFromLine(line);
    if (shortId && this.syncEngine.getRecord(shortId)) {
      await this.openEditModalById(shortId);
      return;
    }
    await this.openCreateModal(editor, view);
  }

  private async openCreateModal(editor: Editor, view: MarkdownView): Promise<void> {
    const file = view.file;
    if (!file) {
      new Notice("请先打开一篇笔记");
      return;
    }
    if (!this.bridge.status.authorized) {
      const ping = await this.bridge.ping().catch(() => null);
      if (!ping?.authorized) {
        new Notice("尚未获得苹果提醒事项权限，请在 macOS 系统设置中授权 Obsidian");
        return;
      }
    }

    const lists = await this.syncEngine.getLists();
    const cursorLineNum = editor.getCursor().line;
    const selection = editor.getSelection().trim();
    const currentLine = editor.getLine(cursorLineNum);
    const parsed = parseTaskLine(currentLine);

    let initialTitle = selection;
    let replaceLineNumber: number | undefined = undefined;

    if (!initialTitle && parsed && !parsed.shortId) {
      // Converting an existing plain "- [ ] xxx" line into a synced Apple Reminder
      initialTitle = parsed.cleanTitle;
      replaceLineNumber = cursorLineNum;
    } else if (!initialTitle && currentLine.trim() && !selection) {
      // If user put cursor on a short plain line, prefill & replace it? Keep safe: only replace task lines or empty lines
      if (currentLine.trim().startsWith("- ")) {
        initialTitle = currentLine.trim().slice(2).trim();
        replaceLineNumber = cursorLineNum;
      }
    }

    new ReminderModal(this.app, {
      mode: "create",
      initialTitle,
      lists,
      defaultListId: this.data.settings.defaultListId || this.bridge.status.defaultListId,
      onSubmit: async (input) => {
        if (input.listId && !this.data.settings.defaultListId) {
          this.data.settings.defaultListId = input.listId;
        }
        await this.syncEngine.createReminder(input, file, editor, replaceLineNumber);
        new Notice("已创建并同步至苹果提醒事项");
      },
    }).open();
  }

  private async openEditModalById(shortId: string): Promise<void> {
    const record = this.syncEngine.getRecord(shortId);
    if (!record) {
      new Notice("未找到该提醒的同步记录");
      return;
    }

    const lists = await this.syncEngine.getLists();
    new ReminderModal(this.app, {
      mode: "edit",
      record,
      lists,
      defaultListId: record.listId || this.data.settings.defaultListId,
      onSubmit: async (input) => {
        await this.syncEngine.updateReminderFromModal(shortId, input);
        new Notice("提醒已更新并实时同步");
      },
      onDelete: async (removeLine) => {
        await this.syncEngine.deleteReminder(shortId, removeLine);
        new Notice("已从苹果提醒事项删除");
      },
    }).open();
  }
}
