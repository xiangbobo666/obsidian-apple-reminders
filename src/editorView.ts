import { RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  DecorationSet,
  EditorView,
  PluginValue,
  ViewPlugin,
  ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import { MarkdownPostProcessorContext } from "obsidian";
import { isOverdue } from "./dateUtils";
import {
  extractShortIdFromLine,
  MARKER_CREATED,
  MARKER_DONE,
  MARKER_END,
  MARKER_REMIND,
  REM_ID_REGEX,
  TOKEN_REGEX,
} from "./markdownFormat";
import { ReminderRecord } from "./types";

export interface EditorViewCallbacks {
  getRecord: (shortId: string) => ReminderRecord | undefined;
  openEditModal: (shortId: string) => void;
  toggleCompletion: (shortId: string, completed: boolean) => void;
}

type PillKind = "remind" | "end" | "created" | "done" | "note";

class ReminderPillWidget extends WidgetType {
  constructor(
    private kind: PillKind,
    private icon: string,
    private text: string,
    private shortId: string,
    private tooltip: string,
    private extraClass: string,
    private onOpenEdit: (shortId: string) => void
  ) {
    super();
  }

  eq(other: ReminderPillWidget): boolean {
    return (
      other.kind === this.kind &&
      other.icon === this.icon &&
      other.text === this.text &&
      other.shortId === this.shortId &&
      other.tooltip === this.tooltip &&
      other.extraClass === this.extraClass
    );
  }

  toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = `ars-pill ars-pill-${this.kind}${this.extraClass ? " " + this.extraClass : ""}`;
    span.setAttribute("aria-label", this.tooltip);
    span.title = this.tooltip;

    const iconEl = document.createElement("span");
    iconEl.className = "ars-pill-icon";
    iconEl.textContent = this.icon;
    span.appendChild(iconEl);

    if (this.text) {
      const textEl = document.createElement("span");
      textEl.className = "ars-pill-text";
      textEl.textContent = this.text;
      span.appendChild(textEl);
    }

    span.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onOpenEdit(this.shortId);
    });

    return span;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function classifyMarker(icon: string, record: ReminderRecord | undefined): {
  kind: PillKind;
  tooltip: string;
  extraClass: string;
} {
  if (icon === MARKER_REMIND) {
    const overdue = record ? isOverdue(record.remindAt, record.completed) : false;
    return {
      kind: "remind",
      tooltip: "提醒时间（点击编辑）",
      extraClass: overdue ? "ars-pill-overdue" : "",
    };
  }
  if (icon === MARKER_END) {
    const overdue = record ? isOverdue(record.endAt, record.completed) : false;
    return {
      kind: "end",
      tooltip: "计划结束时间（点击编辑）",
      extraClass: overdue ? "ars-pill-overdue" : "",
    };
  }
  if (icon === MARKER_CREATED) {
    return {
      kind: "created",
      tooltip: "建立时间（点击编辑）",
      extraClass: "",
    };
  }
  return {
    kind: "done",
    tooltip: "实际完成时间（点击编辑）",
    extraClass: "",
  };
}

/**
 * CodeMirror 6 Live Preview ViewPlugin:
 * Renders inline reminder timestamps as sleek clickable pills while keeping raw Markdown editable when cursor enters a token.
 */
export function createReminderEditorPlugin(callbacks: EditorViewCallbacks) {
  return ViewPlugin.fromClass(
    class implements PluginValue {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = this.buildDecorations(view);
      }

      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged || update.selectionSet) {
          this.decorations = this.buildDecorations(update.view);
        }
      }

      private buildDecorations(view: EditorView): DecorationSet {
        const builder = new RangeSetBuilder<Decoration>();
        const selection = view.state.selection;

        const cursorOverlaps = (from: number, to: number): boolean => {
          for (const range of selection.ranges) {
            if (range.from <= to && range.to >= from) return true;
          }
          return false;
        };

        for (const { from, to } of view.visibleRanges) {
          let pos = from;
          while (pos <= to) {
            const line = view.state.doc.lineAt(pos);
            const text = line.text;
            const shortId = extractShortIdFromLine(text);

            if (shortId) {
              const record = callbacks.getRecord(shortId);
              const tokenRe = new RegExp(TOKEN_REGEX.source, "gu");
              let match: RegExpExecArray | null;

              while ((match = tokenRe.exec(text)) !== null) {
                const tFrom = line.from + match.index;
                const tTo = tFrom + match[0].length;
                if (cursorOverlaps(tFrom, tTo)) continue;

                const icon = match[1];
                const dateVal = match[2];
                const meta = classifyMarker(icon, record);
                builder.add(
                  tFrom,
                  tTo,
                  Decoration.replace({
                    widget: new ReminderPillWidget(
                      meta.kind,
                      icon,
                      dateVal,
                      shortId,
                      meta.tooltip,
                      meta.extraClass,
                      callbacks.openEditModal
                    ),
                  })
                );
              }

              // Add a subtle clickable note/edit badge right before %%rem:xxx%% when cursor is not on the ID
              const idMatch = text.match(REM_ID_REGEX);
              if (idMatch && idMatch.index !== undefined) {
                const idFrom = line.from + idMatch.index;
                const idTo = idFrom + idMatch[0].length;
                if (!cursorOverlaps(idFrom, idTo)) {
                  const hasNotes = Boolean(record?.notes?.trim());
                  const tooltip = hasNotes
                    ? `备注：${record!.notes}\n（点击编辑提醒）`
                    : record?.unlinked
                    ? "已在苹果提醒中删除（点击重新同步或编辑）"
                    : "点击编辑提醒";
                  builder.add(
                    idFrom,
                    idFrom,
                    Decoration.widget({
                      widget: new ReminderPillWidget(
                        "note",
                        hasNotes ? "📝" : record?.unlinked ? "⚠️" : "✎",
                        "",
                        shortId,
                        tooltip,
                        record?.unlinked ? "ars-pill-warn" : "",
                        callbacks.openEditModal
                      ),
                      side: -1,
                    })
                  );
                }
              }
            }

            if (line.to >= to) break;
            pos = line.to + 1;
          }
        }

        return builder.finish();
      }
    },
    {
      decorations: (v) => v.decorations,
    }
  );
}

/**
 * Reading View post-processor:
 * Styles inline reminder tokens into clickable pills and syncs checkbox clicks immediately.
 */
export function registerReminderReadingPostProcessor(
  el: HTMLElement,
  ctx: MarkdownPostProcessorContext,
  callbacks: EditorViewCallbacks
): void {
  const sectionInfo = ctx.getSectionInfo(el);
  if (!sectionInfo) return;

  const sourceLines = sectionInfo.text.split("\n");
  const startLine = sectionInfo.lineStart;
  const endLine = sectionInfo.lineEnd;

  // Map list items in this section that contain %%rem:xxx%%
  const reminderLines: Array<{ shortId: string; text: string }> = [];
  for (let i = startLine; i <= endLine && i < sourceLines.length; i++) {
    const shortId = extractShortIdFromLine(sourceLines[i]);
    if (shortId) {
      reminderLines.push({ shortId, text: sourceLines[i] });
    }
  }
  if (reminderLines.length === 0) return;

  const listItems = Array.from(el.querySelectorAll("li.task-list-item"));
  let lineCursor = 0;

  for (const li of listItems) {
    // Match list item against our reminder lines by checking for reminder emoji markers
    const textContent = li.textContent ?? "";
    if (
      !textContent.includes(MARKER_REMIND) &&
      !textContent.includes(MARKER_END) &&
      !textContent.includes(MARKER_CREATED) &&
      !textContent.includes(MARKER_DONE)
    ) {
      continue;
    }

    const matched = reminderLines[lineCursor];
    if (!matched) break;
    lineCursor++;

    const { shortId } = matched;
    const record = callbacks.getRecord(shortId);
    li.addClass("ars-reading-item");

    // Enhance text nodes inside the li with pill spans
    const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
    const textNodes: Text[] = [];
    let current: Node | null;
    while ((current = walker.nextNode())) {
      if (current.nodeValue && new RegExp(TOKEN_REGEX.source, "u").test(current.nodeValue)) {
        textNodes.push(current as Text);
      }
    }

    for (const node of textNodes) {
      const value = node.nodeValue ?? "";
      const re = new RegExp(TOKEN_REGEX.source, "gu");
      const frag = document.createDocumentFragment();
      let lastIndex = 0;
      let m: RegExpExecArray | null;

      while ((m = re.exec(value)) !== null) {
        if (m.index > lastIndex) {
          frag.appendChild(document.createTextNode(value.slice(lastIndex, m.index)));
        }
        const icon = m[1];
        const dateVal = m[2];
        const meta = classifyMarker(icon, record);
        const pill = document.createElement("span");
        pill.className = `ars-pill ars-pill-${meta.kind}${meta.extraClass ? " " + meta.extraClass : ""}`;
        pill.title = meta.tooltip;
        pill.textContent = `${icon} ${dateVal}`;
        pill.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          callbacks.openEditModal(shortId);
        });
        frag.appendChild(pill);
        lastIndex = m.index + m[0].length;
      }

      if (lastIndex < value.length) {
        frag.appendChild(document.createTextNode(value.slice(lastIndex)));
      }
      node.parentNode?.replaceChild(frag, node);
    }

    // Add note/edit pill at the end of the item
    const editPill = document.createElement("span");
    const hasNotes = Boolean(record?.notes?.trim());
    editPill.className = `ars-pill ars-pill-note${record?.unlinked ? " ars-pill-warn" : ""}`;
    editPill.textContent = hasNotes ? "📝" : record?.unlinked ? "⚠️" : "✎";
    editPill.title = hasNotes ? `备注：${record!.notes}\n（点击编辑提醒）` : "点击编辑提醒";
    editPill.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      callbacks.openEditModal(shortId);
    });
    li.appendChild(editPill);

    // Sync checkbox click directly
    const checkbox = li.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
    if (checkbox) {
      checkbox.addEventListener("change", () => {
        callbacks.toggleCompletion(shortId, checkbox.checked);
      });
    }
  }
}
