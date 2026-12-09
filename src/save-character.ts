import { App, Notice, SuggestModal, TFile, TFolder } from "obsidian";
import { parseValues } from "./core";
import { isCardLocked, setCardLocked } from "./card-lock";
import { normalizeRecentSaveFolders } from "./settings-store";

type SaveFolderHistory = {
  recent(): readonly string[];
  remember(path: string): Promise<void>;
};

export function characterFileName(source: string): string {
  const values = parseValues(source);
  const fullName = [values.name, values.surname].filter(value => value?.trim()).join(" ");
  const name = Array.from(fullName, character => character.charCodeAt(0) < 32 ? " " : character).join("")
    .replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  if (!name) return "Персонаж";
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ? `_${name}` : name;
}

export function characterNote(source: string): string {
  const locks = source.match(/^[\t ]*locked[\t ]*:[^\r\n]*/gm) ?? [];
  const locked = locks.length === 1 && isCardLocked(source) ? source : setCardLocked(source, true);
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const fence = "`".repeat(Math.max(3, ...Array.from(source.matchAll(/`+/g), match => match[0].length + 1)));
  return `${fence}cloom${eol}${locked}${locked.endsWith("\n") ? "" : eol}${fence}${eol}`;
}

export async function saveCharacter(app: App, source: string, folder: TFolder): Promise<TFile> {
  const parent = folder.isRoot() ? "" : folder.path;
  if (parent && !(app.vault.getAbstractFileByPath(parent) instanceof TFolder)) {
    throw new Error("Выбранная папка больше не существует.");
  }
  const name = characterFileName(source);
  const content = characterNote(source);
  let file: TFile;
  for (let number = 1; ; number++) {
    const path = `${parent ? parent + "/" : ""}${name}${number === 1 ? "" : " " + number}.md`;
    if (app.vault.getAbstractFileByPath(path)) continue;
    try { file = await app.vault.create(path, content); break; }
    catch (error) {
      // Another save may have occupied this name while create was pending.
      if (!app.vault.getAbstractFileByPath(path)) throw error;
    }
  }
  try { await app.workspace.getLeaf("tab").openFile(file, { active: true, state: { mode: "preview" } }); }
  catch (error) {
    console.error("Character Loom open saved note", error);
    new Notice(`Заметка сохранена: ${file.path}. Не удалось открыть её в новой вкладке.`);
  }
  return file;
}

export class SaveCharacterModal extends SuggestModal<TFolder> {
  constructor(app: App, private source: string, private history?: SaveFolderHistory) {
    super(app);
    this.setPlaceholder("Сохранить персонажа — выберите папку");
    this.emptyStateText = "Папки не найдены";
    this.setInstructions([{ command: "↑↓", purpose: "выбрать папку" }, { command: "↵", purpose: "сохранить" }, { command: "esc", purpose: "отмена" }]);
  }

  getSuggestions(query: string): TFolder[] {
    const root = this.app.vault.getRoot();
    const folders = this.app.vault.getAllLoadedFiles().filter((file): file is TFolder => file instanceof TFolder && !file.isRoot());
    folders.sort((a, b) => a.path.localeCompare(b.path, "ru"));
    const all = [root, ...folders];
    const byPath = new Map(all.map(folder => [folder.path, folder]));
    const recent = normalizeRecentSaveFolders(this.history?.recent()).map(path => byPath.get(path))
      .filter((folder): folder is TFolder => !!folder);
    const recentPaths = new Set(recent.map(folder => folder.path));
    return [...recent, ...all.filter(folder => !recentPaths.has(folder.path))]
      .filter(folder => this.label(folder).toLowerCase().includes(query.trim().toLowerCase()));
  }

  renderSuggestion(folder: TFolder, el: HTMLElement): void { el.setText(this.label(folder)); }

  onChooseSuggestion(folder: TFolder): void {
    void this.history?.remember(folder.path).catch(error => {
      console.error("Character Loom save folder history", error);
      new Notice("Не удалось запомнить выбранную папку. Сохранение персонажа продолжится.");
    });
    void saveCharacter(this.app, this.source, folder).catch(error => {
      console.error("Character Loom save character", error);
      new Notice("Не удалось сохранить персонажа. " + (error instanceof Error ? error.message : "Подробности в консоли."));
    });
  }

  private label(folder: TFolder): string { return folder.isRoot() ? "/ (корень хранилища)" : folder.path; }
}
