import { App, Modal, Notice } from "obsidian";
import {
  formatSmartDate,
  fromDateTimeLocalInput,
  makeQuickDate,
  toDateTimeLocalInput,
} from "./dateUtils";
import { ReminderFormInput, ReminderList, ReminderRecord } from "./types";

export interface ReminderModalOptions {
  mode: "create" | "edit";
  initialTitle?: string;
  record?: ReminderRecord;
  lists: ReminderList[];
  defaultListId: string;
  onSubmit: (input: ReminderFormInput) => Promise<void>;
  onDelete?: (removeLine: boolean) => Promise<void>;
}

export class ReminderModal extends Modal {
  private opts: ReminderModalOptions;

  private titleInput!: HTMLInputElement;
  private remindInput!: HTMLInputElement;
  private endInput!: HTMLInputElement;
  private listSelect!: HTMLSelectElement;
  private notesInput!: HTMLTextAreaElement;
  private submitBtn!: HTMLButtonElement;
  private saving = false;

  constructor(app: App, opts: ReminderModalOptions) {
    super(app);
    this.opts = opts;
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    contentEl.empty();
    modalEl.addClass("ars-modal");

    const rec = this.opts.record;
    const isEdit = this.opts.mode === "edit" && Boolean(rec);

    // Header
    const header = contentEl.createDiv({ cls: "ars-modal-header" });
    header.createEl("h3", {
      text: isEdit ? "编辑苹果提醒" : "新建苹果提醒",
      cls: "ars-modal-title",
    });

    if (isEdit && rec?.unlinked) {
      header.createSpan({
        text: "已在苹果提醒中删除（保存将重新创建）",
        cls: "ars-badge-warn",
      });
    }

    // 1. Title
    const titleGroup = contentEl.createDiv({ cls: "ars-field" });
    titleGroup.createEl("label", { text: "标题", cls: "ars-label" });
    this.titleInput = titleGroup.createEl("input", {
      type: "text",
      placeholder: "输入提醒事项标题…",
      cls: "ars-input ars-title-input",
    });
    this.titleInput.value = isEdit && rec ? rec.title : this.opts.initialTitle ?? "";

    // 2. Remind time
    const remindGroup = contentEl.createDiv({ cls: "ars-field" });
    const remindHeader = remindGroup.createDiv({ cls: "ars-label-row" });
    remindHeader.createEl("label", { text: "🔔 提醒时间", cls: "ars-label" });
    const remindChips = remindHeader.createDiv({ cls: "ars-chips" });

    this.remindInput = remindGroup.createEl("input", {
      type: "datetime-local",
      cls: "ars-input ars-datetime-input",
    });
    if (isEdit && rec?.remindAt) {
      this.remindInput.value = toDateTimeLocalInput(rec.remindAt);
    }

    this.addChip(remindChips, "1小时后", () => {
      this.remindInput.value = toDateTimeLocalInput(makeQuickDate("plus1h"));
    });
    this.addChip(remindChips, "今晚 20:00", () => {
      this.remindInput.value = toDateTimeLocalInput(makeQuickDate("tonight20"));
    });
    this.addChip(remindChips, "明早 9:00", () => {
      this.remindInput.value = toDateTimeLocalInput(makeQuickDate("tomorrow9"));
    });
    this.addChip(remindChips, "清空", () => {
      this.remindInput.value = "";
    }, true);

    // 3. Planned end time
    const endGroup = contentEl.createDiv({ cls: "ars-field" });
    const endHeader = endGroup.createDiv({ cls: "ars-label-row" });
    const endLabelWrap = endHeader.createDiv({ cls: "ars-label-wrap" });
    endLabelWrap.createEl("label", { text: "🏁 计划结束时间", cls: "ars-label" });
    endLabelWrap.createSpan({ text: "同步至提醒标题末尾", cls: "ars-hint" });
    const endChips = endHeader.createDiv({ cls: "ars-chips" });

    this.endInput = endGroup.createEl("input", {
      type: "datetime-local",
      cls: "ars-input ars-datetime-input",
    });
    if (isEdit && rec?.endAt) {
      this.endInput.value = toDateTimeLocalInput(rec.endAt);
    }

    this.addChip(endChips, "提醒后1h", () => {
      const base = fromDateTimeLocalInput(this.remindInput.value);
      this.endInput.value = toDateTimeLocalInput(makeQuickDate("plus1hFromBase", base));
    });
    this.addChip(endChips, "今晚 22:00", () => {
      this.endInput.value = toDateTimeLocalInput(makeQuickDate("tonight22"));
    });
    this.addChip(endChips, "明天 18:00", () => {
      this.endInput.value = toDateTimeLocalInput(makeQuickDate("tomorrow18"));
    });
    this.addChip(endChips, "清空", () => {
      this.endInput.value = "";
    }, true);

    // 4. List selector
    const listGroup = contentEl.createDiv({ cls: "ars-field" });
    listGroup.createEl("label", { text: "提醒清单", cls: "ars-label" });
    this.listSelect = listGroup.createEl("select", { cls: "ars-input ars-select" });
    const selectedListId =
      (isEdit && rec?.listId) ||
      this.opts.defaultListId ||
      this.opts.lists.find((l) => l.isDefault)?.id ||
      this.opts.lists[0]?.id ||
      "";

    if (this.opts.lists.length === 0) {
      this.listSelect.createEl("option", { value: "", text: "默认清单" });
    } else {
      for (const l of this.opts.lists) {
        const opt = this.listSelect.createEl("option", {
          value: l.id,
          text: l.isDefault ? `${l.title}（默认）` : l.title,
        });
        if (l.id === selectedListId) {
          opt.selected = true;
        }
      }
    }

    // 5. Notes
    const notesGroup = contentEl.createDiv({ cls: "ars-field" });
    notesGroup.createEl("label", { text: "备注（同步至苹果提醒备注）", cls: "ars-label" });
    this.notesInput = notesGroup.createEl("textarea", {
      placeholder: "可选，补充细节说明…",
      cls: "ars-input ars-textarea",
    });
    this.notesInput.rows = 3;
    this.notesInput.value = isEdit && rec ? rec.notes : "";

    // Read-only metadata footer in Edit mode
    if (isEdit && rec) {
      const metaRow = contentEl.createDiv({ cls: "ars-meta-row" });
      if (rec.createdAt) {
        metaRow.createSpan({
          text: `➕ 建立于 ${formatSmartDate(rec.createdAt, true)}`,
          cls: "ars-meta-item",
        });
      }
      if (rec.completed && rec.completedAt) {
        metaRow.createSpan({
          text: `✅ 实际完成于 ${formatSmartDate(rec.completedAt, true)}`,
          cls: "ars-meta-item ars-meta-done",
        });
      }
    }

    // Footer buttons
    const footer = contentEl.createDiv({ cls: "ars-modal-footer" });
    const leftActions = footer.createDiv({ cls: "ars-footer-left" });
    if (isEdit && this.opts.onDelete) {
      const delBtn = leftActions.createEl("button", {
        text: "删除提醒",
        cls: "ars-btn ars-btn-danger",
      });
      delBtn.addEventListener("click", async () => {
        if (this.saving) return;
        this.saving = true;
        delBtn.disabled = true;
        try {
          await this.opts.onDelete?.(false);
          this.close();
        } catch (err) {
          new Notice(`删除失败: ${err instanceof Error ? err.message : String(err)}`);
          this.saving = false;
          delBtn.disabled = false;
        }
      });
    }

    const rightActions = footer.createDiv({ cls: "ars-footer-right" });
    const cancelBtn = rightActions.createEl("button", {
      text: "取消",
      cls: "ars-btn",
    });
    cancelBtn.addEventListener("click", () => this.close());

    this.submitBtn = rightActions.createEl("button", {
      text: isEdit ? "保存修改" : "创建并同步",
      cls: "ars-btn mod-cta",
    });
    this.submitBtn.addEventListener("click", () => void this.handleSubmit());

    // Keyboard shortcuts: Cmd+Enter anywhere, Enter in title input
    contentEl.addEventListener("keydown", (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void this.handleSubmit();
      }
    });
    this.titleInput.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        void this.handleSubmit();
      }
    });

    setTimeout(() => {
      this.titleInput.focus();
      this.titleInput.select();
    }, 10);
  }

  private addChip(
    container: HTMLElement,
    label: string,
    onClick: () => void,
    muted = false
  ): void {
    const btn = container.createEl("button", {
      text: label,
      type: "button",
      cls: muted ? "ars-chip ars-chip-muted" : "ars-chip",
    });
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      onClick();
    });
  }

  private async handleSubmit(): Promise<void> {
    if (this.saving) return;
    const title = this.titleInput.value.trim();
    if (!title) {
      new Notice("请填写提醒标题");
      this.titleInput.focus();
      return;
    }

    const remindAt = fromDateTimeLocalInput(this.remindInput.value);
    const endAt = fromDateTimeLocalInput(this.endInput.value);

    this.saving = true;
    this.submitBtn.disabled = true;
    this.submitBtn.setText("同步中…");

    try {
      await this.opts.onSubmit({
        title,
        remindAt,
        remindHasTime: true,
        endAt,
        endHasTime: true,
        listId: this.listSelect.value,
        notes: this.notesInput.value.trim(),
      });
      this.close();
    } catch (err) {
      new Notice(`保存失败: ${err instanceof Error ? err.message : String(err)}`);
      this.saving = false;
      this.submitBtn.disabled = false;
      this.submitBtn.setText(this.opts.mode === "edit" ? "保存修改" : "创建并同步");
    }
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
