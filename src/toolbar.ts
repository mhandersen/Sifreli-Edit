export interface ToolbarActions {
  onNew: () => void;
  onOpen: () => void;
  onSave: () => void;
  onSaveAll: () => void;
  onPrint: () => void;
  onFileInfo: () => void;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleWordWrap: () => void;
  onFind: () => void;
  onReplace: () => void;
  onArchiveFile: () => void;
  onUnarchiveFile: () => void;
  onSearchArchive: () => void;
  onGeneratePassword: () => void;
  onSettings: () => void;
  onLock: () => void;
}

interface ToolbarItem {
  id?: string;
  title?: string;
  svg?: string;
  colorGroup?: 1 | 2 | 3;
  onClick?: () => void;
  sep?: boolean;
}

const SVG = {
  newDoc: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/></svg>`,
  open: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
  save: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>`,
  saveAll: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h9l5 5v9a2 2 0 0 1-2 2z"/><polyline points="15 21 15 14 7 14 7 21"/><path d="M7 5V3h11l3 3v11h-2"/></svg>`,
  print: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>`,
  fileInfo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="17" x2="12" y2="13"/><line x1="12" y1="10" x2="12.01" y2="10"/></svg>`,
  cut: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  paste: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/></svg>`,
  undo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>`,
  redo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 14 20 9 15 4"/><path d="M4 20v-7a4 4 0 0 1 4-4h12"/></svg>`,
  wordWrap: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><path d="M3 12h15a3 3 0 1 1 0 6h-4"/><polyline points="16 16 14 18 16 20"/><line x1="3" y1="18" x2="10" y2="18"/></svg>`,
  find: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
  replace: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>`,
  archive: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="12" y1="11" x2="12" y2="17"/><polyline points="9 14 12 17 15 14"/></svg>`,
  unarchive: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="12" y1="17" x2="12" y2="11"/><polyline points="9 14 12 11 15 14"/></svg>`,
  searchArchive: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8v3"/><path d="M3 8v11a2 2 0 0 0 2 2h6"/><rect x="1" y="3" width="22" height="5"/><circle cx="16.5" cy="16.5" r="3.5"/><line x1="21" y1="21" x2="19.1" y2="19.1"/></svg>`,
  key: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>`,
  settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
};

export class AppToolbar {
  private readonly el: HTMLElement;
  private wordWrapBtn: HTMLButtonElement | null = null;
  private lockBtn: HTMLButtonElement | null = null;
  private archiveBtn: HTMLButtonElement | null = null;
  private unarchiveBtn: HTMLButtonElement | null = null;

  constructor(container: HTMLElement, actions: ToolbarActions) {
    this.el = container;
    const items: ToolbarItem[] = [
      { id: "new", title: "New (Ctrl+N)", svg: SVG.newDoc, colorGroup: 1, onClick: actions.onNew },
      { id: "open", title: "Open... (Ctrl+O)", svg: SVG.open, colorGroup: 1, onClick: actions.onOpen },
      { id: "save", title: "Save (Ctrl+S)", svg: SVG.save, colorGroup: 1, onClick: actions.onSave },
      { id: "saveAll", title: "Save All (Ctrl+Alt+S)", svg: SVG.saveAll, colorGroup: 1, onClick: actions.onSaveAll },
      { id: "print", title: "Print... (Ctrl+P)", svg: SVG.print, colorGroup: 1, onClick: actions.onPrint },
      { id: "fileInfo", title: "File Info...", svg: SVG.fileInfo, colorGroup: 1, onClick: actions.onFileInfo },
      { sep: true },
      { id: "cut", title: "Cut (Ctrl+X)", svg: SVG.cut, colorGroup: 2, onClick: actions.onCut },
      { id: "copy", title: "Copy (Ctrl+C)", svg: SVG.copy, colorGroup: 2, onClick: actions.onCopy },
      { id: "paste", title: "Paste (Ctrl+V)", svg: SVG.paste, colorGroup: 2, onClick: actions.onPaste },
      { sep: true },
      { id: "undo", title: "Undo (Ctrl+Z)", svg: SVG.undo, colorGroup: 2, onClick: actions.onUndo },
      { id: "redo", title: "Redo (Ctrl+Y)", svg: SVG.redo, colorGroup: 2, onClick: actions.onRedo },
      { sep: true },
      { id: "wordWrap", title: "Word Wrap (Alt+Z)", svg: SVG.wordWrap, colorGroup: 2, onClick: actions.onToggleWordWrap },
      { sep: true },
      { id: "find", title: "Find... (Ctrl+F)", svg: SVG.find, colorGroup: 3, onClick: actions.onFind },
      { id: "replace", title: "Replace... (Ctrl+H)", svg: SVG.replace, colorGroup: 3, onClick: actions.onReplace },
      { sep: true },
      { id: "archive", title: "Archive File", svg: SVG.archive, colorGroup: 3, onClick: actions.onArchiveFile },
      { id: "unarchive", title: "Unarchive File", svg: SVG.unarchive, colorGroup: 3, onClick: actions.onUnarchiveFile },
      { id: "searchArchive", title: "Search Archive...", svg: SVG.searchArchive, colorGroup: 3, onClick: actions.onSearchArchive },
      { sep: true },
      { id: "genPassword", title: "Generate Password... (Ctrl+Alt+P)", svg: SVG.key, colorGroup: 3, onClick: actions.onGeneratePassword },
      { id: "settings", title: "Settings... (Ctrl+,)", svg: SVG.settings, colorGroup: 3, onClick: actions.onSettings },
      { id: "lock", title: "Lock Editor (Ctrl+Alt+L)", svg: SVG.lock, colorGroup: 3, onClick: actions.onLock },
    ];

    this.el.innerHTML = "";
    for (const item of items) {
      if (item.sep) {
        const sep = document.createElement("div");
        sep.className = "toolbar-sep";
        this.el.appendChild(sep);
        continue;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = item.colorGroup
        ? `toolbar-btn toolbar-btn-c${item.colorGroup}`
        : "toolbar-btn";
      btn.title = item.title ?? "";
      btn.innerHTML = item.svg ?? "";
      btn.addEventListener("click", () => item.onClick?.());
      if (item.id === "wordWrap") {
        this.wordWrapBtn = btn;
        btn.setAttribute("aria-pressed", "false");
      } else if (item.id === "lock") {
        this.lockBtn = btn;
      } else if (item.id === "archive") {
        this.archiveBtn = btn;
      } else if (item.id === "unarchive") {
        this.unarchiveBtn = btn;
        btn.classList.add("hidden");
      }
      this.el.appendChild(btn);
    }
  }

  public setVisible(visible: boolean): void {
    this.el.classList.toggle("hidden", !visible);
  }

  public setWordWrapActive(active: boolean): void {
    if (this.wordWrapBtn) {
      this.wordWrapBtn.classList.toggle("active", active);
      this.wordWrapBtn.setAttribute("aria-pressed", String(active));
    }
  }

  public setLockEnabled(enabled: boolean): void {
    if (this.lockBtn) {
      this.lockBtn.disabled = !enabled;
    }
  }

  public setArchiveState(canArchive: boolean, canUnarchive: boolean): void {
    if (this.archiveBtn) {
      this.archiveBtn.disabled = !canArchive;
    }
    if (this.unarchiveBtn) {
      this.unarchiveBtn.classList.toggle("hidden", !canUnarchive);
    }
  }
}
