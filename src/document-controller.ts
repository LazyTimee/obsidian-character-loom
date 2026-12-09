import { App, Editor, MarkdownView, Notice, TFile } from "obsidian";
import { Block, locateBlock, Values } from "./core";
import { CardTarget } from "./card-target";
import { HistoryChange, GenerationHistoryStore } from "./generation-history";
import { isCardLocked, lockedNotice } from "./card-lock";

const afterEditorUpdate = () => new Promise<void>(resolve => window.setTimeout(resolve, 0));
type DocumentOptions = {
  app(): App;
  history: GenerationHistoryStore;
  refreshCards(path: string): void;
};

export class DocumentController {
  constructor(private options: DocumentOptions) {}

  editorFor(path: string): Editor | undefined {
    let editor: Editor | undefined;
    this.options.app().workspace.iterateAllLeaves(leaf => {
      if (leaf.view instanceof MarkdownView && leaf.view.file?.path === path && leaf.view.getMode() === "source") editor ??= leaf.view.editor;
    });
    return editor;
  }

  async undo(path: string): Promise<boolean> {
    await afterEditorUpdate();
    const editor = this.editorFor(path);
    if (!editor) return false;
    editor.focus();
    editor.undo();
    this.options.refreshCards(path);
    return true;
  }

  async updateTarget(target: CardTarget, updates: Values | undefined, action?: "generate" | "undo" | "toggle-lock"): Promise<boolean> {
    // Code-block processors also run inside CodeMirror's update. Dispatch in the next task,
    // then resolve the block against the latest document so intervening edits are preserved.
    await afterEditorUpdate();
    let next: string | undefined;
    let lineStart: number | undefined;
    let change: HistoryChange | undefined;
    const locate = (text: string): Block | undefined => {
      if (target.currentLine) target.lineStart = target.currentLine(text);
      if (target.strictLine && target.lineStart === undefined) return undefined;
      const block = locateBlock(text, target.source, target.lineStart);
      return target.strictLine && block?.lineStart !== target.lineStart ? undefined : block;
    };
    const prepare = (block: Block): string | undefined => {
      if (action !== "toggle-lock" && isCardLocked(block.source)) {
        new Notice(lockedNotice);
        return undefined;
      }
      change = this.options.history.prepare({ ...target, source: block.source, lineStart: block.lineStart }, updates, action);
      next = change?.source;
      lineStart = block.lineStart;
      return next;
    };
    const replace = (text: string): string => {
      const block = locate(text);
      if (!block) return text;
      if (prepare(block) === undefined) return text;
      return text.slice(0, block.from) + next + text.slice(block.to);
    };
    try {
      const editor = this.editorFor(target.path);
      if (editor) {
        const document = editor.getValue();
        const block = locate(document);
        if (!block) return false;
        const replacement = prepare(block);
        if (replacement === undefined) return false;
        this.writeEditorBlock(editor, block, replacement);
      } else {
        const file = this.options.app().vault.getAbstractFileByPath(target.path);
        if (!(file instanceof TFile)) return false;
        await this.options.app().vault.process(file, replace);
      }
    } catch (error) {
      change?.rollback();
      throw error;
    }
    if (next === undefined) return false;
    target.source = next;
    target.lineStart = lineStart;
    return true;
  }

  private writeEditorBlock(editor: Editor, block: Block, next: string): void {
    if (next === block.source) return;
    const scroll = editor.getScrollInfo?.();
    try {
      let start = 0;
      let oldEnd = block.source.length;
      let newEnd = next.length;
      while (start < oldEnd && start < newEnd && block.source[start] === next[start]) start++;
      while (oldEnd > start && newEnd > start && block.source[oldEnd - 1] === next[newEnd - 1]) { oldEnd--; newEnd--; }
      editor.replaceRange(next.slice(start, newEnd), editor.offsetToPos(block.from + start), editor.offsetToPos(block.from + oldEnd));
    } finally {
      if (scroll) editor.scrollTo(scroll.left, scroll.top);
    }
  }
}
