import { App, Editor, Notice, TFile } from "obsidian";
import { RemindersBridge } from "./bridge";
import {
  composeAppleTitle,
  parseAppleTitle,
  parseFlexibleDate,
  sameMinute,
} from "./dateUtils";
import {
  extractShortIdFromLine,
  formatTaskLine,
  generateShortId,
  parseTaskLine,
} from "./markdownFormat";
import {
  PluginData,
  ReminderFormInput,
  ReminderList,
  ReminderRecord,
  RemoteReminder,
} from "./types";

export class SyncEngine {
  private app: App;
  private bridge: RemindersBridge;
  private getData: () => PluginData;
  private saveData: () => Promise<void>;

  private writingFiles = new Set<string>();
  private fileModifyTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private syncingFromApple = false;
  private pendingAppleSync = false;
  private cachedLists: ReminderList[] = [];

  public onRecordsUpdated?: () => void;

  constructor(
    app: App,
    bridge: RemindersBridge,
    getData: () => PluginData,
    saveData: () => Promise<void>
  ) {
    this.app = app;
    this.bridge = bridge;
    this.getData = getData;
    this.saveData = saveData;
  }

  getRecord(shortId: string): ReminderRecord | undefined {
    return this.getData().records[shortId];
  }

  getAllRecords(): ReminderRecord[] {
    return Object.values(this.getData().records);
  }

  async getLists(forceRefresh = false): Promise<ReminderList[]> {
    if (!forceRefresh && this.cachedLists.length > 0) {
      return this.cachedLists;
    }
    try {
      const lists = await this.bridge.getLists();
      this.cachedLists = lists.filter((l) => l.allowsModify);
      return this.cachedLists;
    } catch {
      return this.cachedLists;
    }
  }

  private buildAppleNotes(userNotes: string, filePath: string): string {
    const clean = userNotes.trim();
    const settings = this.getData().settings;
    if (!settings.appendObsidianLink) return clean;
    const vaultName = encodeURIComponent(this.app.vault.getName());
    const fileParam = encodeURIComponent(filePath);
    const link = `obsidian://open?vault=${vaultName}&file=${fileParam}`;
    return clean ? `${clean}\n\n${link}` : link;
  }

  async createReminder(
    input: ReminderFormInput,
    file: TFile,
    editor: Editor,
    replaceLineNumber?: number
  ): Promise<ReminderRecord> {
    const settings = this.getData().settings;
    const shortId = generateShortId();
    const listId = input.listId || settings.defaultListId || this.bridge.status.defaultListId;
    const appleTitle = composeAppleTitle(
      input.title,
      input.endAt,
      input.endHasTime,
      settings.endTimePrefix
    );
    const appleNotes = this.buildAppleNotes(input.notes, file.path);

    const remote = await this.bridge.createReminder({
      title: appleTitle,
      listId,
      notes: appleNotes,
      remindAt: input.remindAt,
      remindHasTime: input.remindHasTime,
      completed: false,
    });

    const record: ReminderRecord = {
      shortId,
      externalId: remote.externalId,
      calendarItemId: remote.calendarItemId,
      listId: remote.listId || listId,
      filePath: file.path,
      title: input.title.trim(),
      notes: input.notes.trim(),
      createdAt: remote.creationDate || new Date().toISOString(),
      remindAt: remote.remindAt ?? input.remindAt,
      remindHasTime: remote.remindAt ? remote.remindHasTime : input.remindHasTime,
      endAt: input.endAt,
      endHasTime: input.endHasTime,
      completed: false,
      completedAt: null,
      unlinked: false,
    };

    this.getData().records[shortId] = record;
    await this.saveData();

    // Insert or replace line in the active editor
    let indent = "";
    let bullet = "-";
    if (replaceLineNumber !== undefined) {
      const existing = editor.getLine(replaceLineNumber);
      const parsed = parseTaskLine(existing);
      if (parsed) {
        indent = parsed.indent;
        bullet = parsed.bullet;
      } else {
        const leadingSpace = existing.match(/^(\s*)/);
        indent = leadingSpace ? leadingSpace[1] : "";
      }
    }

    const lineText = formatTaskLine(record, {
      indent,
      bullet,
      showCreatedTime: settings.showCreatedTime,
    });

    this.markWriting(file.path);
    if (replaceLineNumber !== undefined) {
      const existing = editor.getLine(replaceLineNumber);
      editor.replaceRange(
        lineText,
        { line: replaceLineNumber, ch: 0 },
        { line: replaceLineNumber, ch: existing.length }
      );
    } else {
      const cursor = editor.getCursor();
      const currentLine = editor.getLine(cursor.line);
      if (currentLine.trim() === "") {
        editor.replaceRange(
          lineText,
          { line: cursor.line, ch: 0 },
          { line: cursor.line, ch: currentLine.length }
        );
      } else {
        editor.replaceRange("\n" + lineText, {
          line: cursor.line,
          ch: currentLine.length,
        });
      }
    }

    this.onRecordsUpdated?.();
    return record;
  }

  async updateReminderFromModal(
    shortId: string,
    input: ReminderFormInput
  ): Promise<ReminderRecord> {
    const record = this.getData().records[shortId];
    if (!record) throw new Error("未找到对应的提醒记录");

    const settings = this.getData().settings;
    const appleTitle = composeAppleTitle(
      input.title,
      input.endAt,
      input.endHasTime,
      settings.endTimePrefix
    );
    const appleNotes = this.buildAppleNotes(input.notes, record.filePath);

    let remote: RemoteReminder;
    if (record.unlinked) {
      remote = await this.bridge.createReminder({
        title: appleTitle,
        listId: input.listId || record.listId,
        notes: appleNotes,
        remindAt: input.remindAt,
        remindHasTime: input.remindHasTime,
        completed: record.completed,
        completionDate: record.completedAt,
      });
      record.externalId = remote.externalId;
      record.calendarItemId = remote.calendarItemId;
      record.unlinked = false;
    } else {
      remote = await this.bridge.updateReminder({
        externalId: record.externalId,
        calendarItemId: record.calendarItemId,
        title: appleTitle,
        listId: input.listId || record.listId,
        notes: appleNotes,
        updateNotes: true,
        remindAt: input.remindAt,
        remindHasTime: input.remindHasTime,
      });
    }

    record.title = input.title.trim();
    record.notes = input.notes.trim();
    record.listId = remote.listId || input.listId || record.listId;
    record.remindAt = remote.remindAt ?? input.remindAt;
    record.remindHasTime = remote.remindAt ? remote.remindHasTime : input.remindHasTime;
    record.endAt = input.endAt;
    record.endHasTime = input.endHasTime;

    await this.saveData();
    await this.updateMarkdownLineForRecord(record);
    this.onRecordsUpdated?.();
    return record;
  }

  async toggleCompletion(shortId: string, completed: boolean): Promise<void> {
    const record = this.getData().records[shortId];
    if (!record) return;

    const completionDate = completed ? new Date().toISOString() : null;
    record.completed = completed;
    record.completedAt = completionDate;

    try {
      if (!record.unlinked) {
        const remote = await this.bridge.updateReminder({
          externalId: record.externalId,
          calendarItemId: record.calendarItemId,
          completed,
          completionDate,
        });
        if (completed && remote.completionDate) {
          record.completedAt = remote.completionDate;
        }
      }
    } catch (err) {
      new Notice(`同步完成状态到提醒事项失败: ${err instanceof Error ? err.message : String(err)}`);
    }

    await this.saveData();
    await this.updateMarkdownLineForRecord(record);
    this.onRecordsUpdated?.();
  }

  async deleteReminder(shortId: string, removeLineFromNote: boolean): Promise<void> {
    const record = this.getData().records[shortId];
    if (!record) return;

    if (!record.unlinked) {
      try {
        await this.bridge.deleteReminder(record.externalId, record.calendarItemId);
      } catch (err) {
        new Notice(`删除苹果提醒失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    delete this.getData().records[shortId];
    await this.saveData();

    const file = await this.locateFileForRecord(record);
    if (file) {
      this.markWriting(file.path);
      await this.app.vault.process(file, (content) => {
        const lines = content.split("\n");
        const idx = lines.findIndex((l) => extractShortIdFromLine(l) === shortId);
        if (idx === -1) return content;
        if (removeLineFromNote) {
          lines.splice(idx, 1);
        } else {
          lines[idx] = lines[idx].replace(/\s*%%rem:[a-zA-Z0-9_-]+%%/, "");
        }
        return lines.join("\n");
      });
    }

    this.onRecordsUpdated?.();
  }

  /**
   * Pulls latest changes from Apple Reminders (triggered instantly by EKEventStoreChanged).
   */
  async syncFromAppleReminders(manual = false): Promise<{ updated: number; missing: number }> {
    if (!this.bridge.status.authorized) {
      return { updated: 0, missing: 0 };
    }
    if (this.syncingFromApple) {
      this.pendingAppleSync = true;
      return { updated: 0, missing: 0 };
    }

    this.syncingFromApple = true;
    let updatedCount = 0;
    let missingCount = 0;

    try {
      const records = this.getAllRecords().filter((r) => !r.unlinked && r.externalId);
      if (records.length === 0) {
        return { updated: 0, missing: 0 };
      }

      if (manual) {
        await this.bridge.refresh();
      }

      const { found, missing } = await this.bridge.fetchByIds(
        records.map((r) => ({
          shortId: r.shortId,
          externalId: r.externalId,
          calendarItemId: r.calendarItemId,
        }))
      );

      const settings = this.getData().settings;
      const changedRecords: ReminderRecord[] = [];

      for (const record of records) {
        const remote = found[record.shortId];
        if (!remote) continue;

        const parsedTitle = parseAppleTitle(
          remote.title,
          settings.endTimePrefix,
          record.endAt
        );

        let changed = false;

        if (parsedTitle.title && parsedTitle.title !== record.title) {
          record.title = parsedTitle.title;
          changed = true;
        }

        if (
          !sameMinute(parsedTitle.endAt, record.endAt) ||
          (parsedTitle.endAt && parsedTitle.endHasTime !== record.endHasTime)
        ) {
          record.endAt = parsedTitle.endAt;
          record.endHasTime = parsedTitle.endHasTime;
          changed = true;
        }

        if (
          !sameMinute(remote.remindAt, record.remindAt) ||
          (remote.remindAt && remote.remindHasTime !== record.remindHasTime)
        ) {
          record.remindAt = remote.remindAt;
          record.remindHasTime = remote.remindHasTime;
          changed = true;
        }

        if (remote.completed !== record.completed) {
          record.completed = remote.completed;
          record.completedAt = remote.completed
            ? remote.completionDate || new Date().toISOString()
            : null;
          changed = true;
        } else if (
          remote.completed &&
          remote.completionDate &&
          !sameMinute(remote.completionDate, record.completedAt)
        ) {
          record.completedAt = remote.completionDate;
          changed = true;
        }

        if (remote.listId && remote.listId !== record.listId) {
          record.listId = remote.listId;
          changed = true;
        }

        if (remote.calendarItemId && remote.calendarItemId !== record.calendarItemId) {
          record.calendarItemId = remote.calendarItemId;
        }

        if (changed) {
          changedRecords.push(record);
        }
      }

      for (const shortId of missing) {
        const rec = this.getData().records[shortId];
        if (rec && !rec.unlinked) {
          rec.unlinked = true;
          missingCount++;
        }
      }

      if (changedRecords.length > 0 || missingCount > 0) {
        await this.saveData();
      }

      for (const rec of changedRecords) {
        const ok = await this.updateMarkdownLineForRecord(rec);
        if (ok) updatedCount++;
      }

      if (updatedCount > 0 || missingCount > 0) {
        this.onRecordsUpdated?.();
      }
    } catch (err) {
      console.error("[AppleReminders] Sync from Apple failed:", err);
      if (manual) {
        new Notice(`同步失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      this.syncingFromApple = false;
      if (this.pendingAppleSync) {
        this.pendingAppleSync = false;
        setTimeout(() => {
          void this.syncFromAppleReminders(false);
        }, 200);
      }
    }

    return { updated: updatedCount, missing: missingCount };
  }

  /**
   * Handles direct manual edits in Obsidian Markdown files (e.g. checking a box or editing title/dates inline).
   */
  scheduleFileModifyCheck(file: TFile): void {
    if (file.extension !== "md") return;
    if (this.writingFiles.has(file.path)) return;

    const existing = this.fileModifyTimers.get(file.path);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.fileModifyTimers.delete(file.path);
      void this.inspectFileForManualEdits(file);
    }, 450);

    this.fileModifyTimers.set(file.path, timer);
  }

  private async inspectFileForManualEdits(file: TFile): Promise<void> {
    if (this.writingFiles.has(file.path)) return;
    if (!this.bridge.status.authorized) return;

    let content: string;
    try {
      content = await this.app.vault.cachedRead(file);
    } catch {
      return;
    }

    if (!content.includes("%%rem:")) return;

    const lines = content.split("\n");
    const settings = this.getData().settings;
    let anyDataChanged = false;
    const recordsNeedingLineReformat: ReminderRecord[] = [];

    for (const line of lines) {
      const shortId = extractShortIdFromLine(line);
      if (!shortId) continue;

      const record = this.getData().records[shortId];
      if (!record || record.unlinked) continue;

      if (record.filePath !== file.path) {
        record.filePath = file.path;
        anyDataChanged = true;
      }

      const parsed = parseTaskLine(line);
      if (!parsed) continue;

      let needsPush = false;
      let needsLineUpdate = false;

      // 1. Checkbox toggled directly in Markdown
      if (parsed.checked !== record.completed) {
        record.completed = parsed.checked;
        record.completedAt = parsed.checked ? new Date().toISOString() : null;
        needsPush = true;
        needsLineUpdate = true;
      }

      // 2. Title edited directly in Markdown
      if (parsed.cleanTitle && parsed.cleanTitle !== record.title) {
        record.title = parsed.cleanTitle;
        needsPush = true;
      }

      // 3. Remind time edited directly in Markdown
      if (parsed.remindText) {
        const fallbackYear = record.remindAt
          ? new Date(record.remindAt).getFullYear()
          : new Date().getFullYear();
        const parsedRemind = parseFlexibleDate(parsed.remindText, fallbackYear);
        if (parsedRemind && !sameMinute(parsedRemind.iso, record.remindAt)) {
          record.remindAt = parsedRemind.iso;
          record.remindHasTime = parsedRemind.hasTime;
          needsPush = true;
        }
      } else if (record.remindAt !== null) {
        record.remindAt = null;
        needsPush = true;
      }

      // 4. Planned end time edited directly in Markdown
      if (parsed.endText) {
        const fallbackYear = record.endAt
          ? new Date(record.endAt).getFullYear()
          : new Date().getFullYear();
        const parsedEnd = parseFlexibleDate(parsed.endText, fallbackYear);
        if (parsedEnd && !sameMinute(parsedEnd.iso, record.endAt)) {
          record.endAt = parsedEnd.iso;
          record.endHasTime = parsedEnd.hasTime;
          needsPush = true;
        }
      } else if (record.endAt !== null) {
        record.endAt = null;
        needsPush = true;
      }

      if (needsPush) {
        anyDataChanged = true;
        try {
          const appleTitle = composeAppleTitle(
            record.title,
            record.endAt,
            record.endHasTime,
            settings.endTimePrefix
          );
          await this.bridge.updateReminder({
            externalId: record.externalId,
            calendarItemId: record.calendarItemId,
            title: appleTitle,
            remindAt: record.remindAt,
            remindHasTime: record.remindHasTime,
            completed: record.completed,
            completionDate: record.completedAt,
          });
        } catch (err) {
          console.error("[AppleReminders] Push manual edit failed:", err);
        }
      }

      if (needsLineUpdate) {
        recordsNeedingLineReformat.push(record);
      }
    }

    if (anyDataChanged) {
      await this.saveData();
    }

    for (const rec of recordsNeedingLineReformat) {
      await this.updateMarkdownLineForRecord(rec);
    }

    if (anyDataChanged) {
      this.onRecordsUpdated?.();
    }
  }

  handleFileRename(file: TFile, oldPath: string): void {
    let changed = false;
    for (const rec of this.getAllRecords()) {
      if (rec.filePath === oldPath) {
        rec.filePath = file.path;
        changed = true;
      }
    }
    if (changed) {
      void this.saveData();
    }
  }

  private async locateFileForRecord(record: ReminderRecord): Promise<TFile | null> {
    const direct = this.app.vault.getAbstractFileByPath(record.filePath);
    if (direct instanceof TFile) {
      const text = await this.app.vault.cachedRead(direct);
      if (text.includes(`%%rem:${record.shortId}%%`)) {
        return direct;
      }
    }

    // Fallback: user may have cut & pasted the task into another note
    const marker = `%%rem:${record.shortId}%%`;
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (f.path === record.filePath) continue;
      const text = await this.app.vault.cachedRead(f);
      if (text.includes(marker)) {
        record.filePath = f.path;
        await this.saveData();
        return f;
      }
    }
    return null;
  }

  private async updateMarkdownLineForRecord(record: ReminderRecord): Promise<boolean> {
    const file = await this.locateFileForRecord(record);
    if (!file) return false;

    const settings = this.getData().settings;
    let replaced = false;

    this.markWriting(file.path);
    await this.app.vault.process(file, (content) => {
      const lines = content.split("\n");
      const idx = lines.findIndex((l) => extractShortIdFromLine(l) === record.shortId);
      if (idx === -1) return content;

      const parsed = parseTaskLine(lines[idx]);
      const newLine = formatTaskLine(record, {
        indent: parsed?.indent ?? "",
        bullet: parsed?.bullet ?? "-",
        showCreatedTime: settings.showCreatedTime,
      });

      if (lines[idx] === newLine) return content;
      lines[idx] = newLine;
      replaced = true;
      return lines.join("\n");
    });

    return replaced;
  }

  private markWriting(filePath: string): void {
    this.writingFiles.add(filePath);
    setTimeout(() => {
      this.writingFiles.delete(filePath);
    }, 1200);
  }
}
