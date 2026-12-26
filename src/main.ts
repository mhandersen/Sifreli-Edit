import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { showAboutDialog } from "./dialogs/aboutDialog";
import {
  formatTimestamp,
  showArchiveConfirmDialog,
  showArchiveDialog,
} from "./dialogs/archiveDialog";
import {
  showConfirmDialog,
  showExternalChangeDialog,
  showMessageDialog,
  showUnsavedDialog,
} from "./dialogs/confirmDialog";
import { showFileInfoDialog } from "./dialogs/fileInfoDialog";
import { FindInFilesPanel } from "./dialogs/findInFilesDialog";
import { FindReplacePanel } from "./dialogs/findReplaceDialog";
import {
  generateQuickPassword,
  showGeneratePasswordDialog,
} from "./dialogs/generatePasswordDialog";
import { showGoToLineDialog } from "./dialogs/goToLineDialog";
import { showMarkerListDialog } from "./dialogs/markerListDialog";
import { showPasswordDialog } from "./dialogs/passwordDialog";
import { showRecentFilesDialog } from "./dialogs/recentFilesDialog";
import { showSettingsDialog } from "./dialogs/settingsDialog";
import { showWindowsDialog } from "./dialogs/windowsDialog";
import { SifreliEditor } from "./editor";
import { buildKeyboardMapText } from "./keyboardMap";
import { LockScreen } from "./lockScreen";
import { printDocument } from "./print";
import "./styles.css";
import { applyThemeToDocument } from "./themes";
import { ToastBanner } from "./toast";
import { AppToolbar } from "./toolbar";
import {
  EDITOR_FONT_PRESETS,
  MONOSPACE_FONTS,
  emptyFileMetadata,
  type AppSettings,
  type ArchiveFileResponse,
  type ArchivedFileEntry,
  type FileStamp,
  type OpenFileResponse,
  type SaveFileResponse,
  type TabDoc,
  type UnarchiveFileResponse,
} from "./types";

const FILE_EXTENSION = ".sifr";

function basename(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function dirname(filePath: string): string {
  const idx = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
  return idx >= 0 ? filePath.slice(0, idx) : "";
}

function withSifrExt(filePath: string): string {
  if (filePath.toLowerCase().endsWith(FILE_EXTENSION)) return filePath;
  const dot = filePath.lastIndexOf(".");
  const sep = Math.max(filePath.lastIndexOf("\\"), filePath.lastIndexOf("/"));
  if (dot > sep) {
    return filePath.slice(0, dot) + FILE_EXTENSION;
  }
  return filePath + FILE_EXTENSION;
}

class SifreliApp {
  private settings!: AppSettings;
  private primaryEditor!: SifreliEditor;
  private secondaryEditor!: SifreliEditor;
  private splitActive = false;
  private rightTabId: string | null = null;
  private focusedPane: "left" | "right" = "left";
  private toast!: ToastBanner;
  private tabs: TabDoc[] = [];
  private activeTabId: string | null = null;

  private get editor(): SifreliEditor {
    return this.splitActive && this.focusedPane === "right"
      ? this.secondaryEditor
      : this.primaryEditor;
  }
  private untitledCounter = 0;
  private masterUnlocked = false;
  private isClosingConfirmed = false;
  private isRestoringSession = true;
  private checkingExternalChange = false;
  private savingTabs = new Set<string>();
  private deletedNotifiedPaths = new Set<string>();
  private closedTabHistory: string[] = [];
  private suppressTabClick = false;
  private suppressingDirty = false;
  private openMenuId: string | null = null;
  private activeContextMenu: HTMLDivElement | null = null;
  private alwaysOnTop = false;

  // Phase 3 Search state & panels
  private lastSearchQuery = "";
  private lastSearchReplacement = "";
  private lastSearchCase = false;
  private lastSearchWholeWord = false;
  private lastSearchWrap = true;
  private findReplacePanel!: FindReplacePanel;
  private findInFilesPanel!: FindInFilesPanel;

  // Phase 4 UI components & auto-lock
  private toolbar!: AppToolbar;
  private lockScreen!: LockScreen;
  private lastActivityMs = Date.now();

  private menubarEl = document.getElementById("menubar")!;
  private toolbarEl = document.getElementById("toolbar")!;
  private tabbarEl = document.getElementById("tabbar")!;
  private rulerBarEl = document.getElementById("rulerBar")!;
  private rulerCanvas = document.getElementById("rulerCanvas") as HTMLCanvasElement;
  private editorSplitEl = document.getElementById("editorSplit")!;
  private leftPaneEl = document.getElementById("leftPane")!;
  private editorHostEl = document.getElementById("editorHost")!;
  private splitResizerEl = document.getElementById("splitResizer")!;
  private rightPaneEl = document.getElementById("rightPane")!;
  private rightPaneSelectEl = document.getElementById("rightPaneSelect") as HTMLSelectElement;
  private rightPaneSwapBtn = document.getElementById("rightPaneSwap") as HTMLButtonElement;
  private rightPaneCloseBtn = document.getElementById("rightPaneClose") as HTMLButtonElement;
  private rightEditorHostEl = document.getElementById("rightEditorHost")!;
  private statusDocEl = document.getElementById("statusDoc")!;
  private statusMasterEl = document.getElementById("statusMaster")!;
  private statusCursorEl = document.getElementById("statusCursor")!;
  private statusEolEl = document.getElementById("statusEol") as HTMLButtonElement;
  private statusInsModeEl = document.getElementById("statusInsMode") as HTMLButtonElement;
  private lockOverlayEl = document.getElementById("lockOverlay")!;

  async init(): Promise<void> {
    // Capture-phase guard: block WebView2 page refresh (F5 / Ctrl+R) and browser
    // back/forward (Alt+Left/Right) globally so unsaved documents can never be wiped.
    window.addEventListener(
      "keydown",
      (e) => {
        const key = e.key.toLowerCase();
        if (
          e.key === "F5" ||
          ((e.ctrlKey || e.metaKey) && !e.altKey && key === "r") ||
          (e.altKey && !e.ctrlKey && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight"))
        ) {
          e.preventDefault();
          e.stopPropagation();
        }
      },
      true
    );

    this.toast = new ToastBanner(document.getElementById("app")!);
    this.settings = await invoke<AppSettings>("cmd_load_settings");
    applyThemeToDocument(this.settings);

    const [fontFamily, baseSize] = this.currentFont();
    const editorOpts = {
      showLineNumbers: this.settings.show_line_numbers,
      showCursorIndicator: Boolean(this.settings.show_cursor_indicator),
      showWhitespace: Boolean(this.settings.show_whitespace),
      tabUseSpaces: Boolean(this.settings.tab_use_spaces),
      tabSpacesCount: Math.max(1, Math.min(16, Number(this.settings.tab_spaces_count) || 6)),
      fontFamily,
      fontSizePt: baseSize,
    };

    const handleOverwriteChanged = (overwrite: boolean) => {
      this.primaryEditor?.setOverwriteMode(overwrite);
      this.secondaryEditor?.setOverwriteMode(overwrite);
      this.statusInsModeEl.textContent = overwrite ? "OVR" : "INS";
      this.statusInsModeEl.classList.toggle("is-ovr", overwrite);
    };

    this.primaryEditor = new SifreliEditor(this.editorHostEl, "", editorOpts, {
      onDocChanged: () => this.onPaneDocChanged("left"),
      onCursorChanged: (line, col, chars) => {
        if (!this.splitActive || this.focusedPane === "left") {
          this.statusCursorEl.textContent = `Ln ${line}, Col ${col}  |  ${chars} chars`;
          this.updateRulerAndIndicator();
        }
      },
      onOverwriteChanged: handleOverwriteChanged,
    });

    this.secondaryEditor = new SifreliEditor(
      this.rightEditorHostEl,
      "",
      editorOpts,
      {
        onDocChanged: () => this.onPaneDocChanged("right"),
        onCursorChanged: (line, col, chars) => {
          if (this.splitActive && this.focusedPane === "right") {
            this.statusCursorEl.textContent = `Ln ${line}, Col ${col}  |  ${chars} chars`;
            this.updateRulerAndIndicator();
          }
        },
        onOverwriteChanged: handleOverwriteChanged,
      }
    );

    this.leftPaneEl.addEventListener("mousedown", () =>
      this.setFocusedPane("left")
    );
    this.leftPaneEl.addEventListener("focusin", () =>
      this.setFocusedPane("left")
    );
    this.rightPaneEl.addEventListener("mousedown", () =>
      this.setFocusedPane("right")
    );
    this.rightPaneEl.addEventListener("focusin", () =>
      this.setFocusedPane("right")
    );

    this.rightPaneSelectEl.addEventListener("change", () => {
      if (this.rightPaneSelectEl.value) {
        this.openInRightPane(this.rightPaneSelectEl.value);
      }
    });
    this.rightPaneSwapBtn.addEventListener("click", () =>
      this.swapSplitPanes()
    );
    this.rightPaneCloseBtn.addEventListener("click", () =>
      this.closeSplitView()
    );
    this.setupSplitResizer();

    this.statusEolEl.addEventListener("click", () => {
      this.toggleActiveLineEnding();
      this.editor.focus();
    });

    this.statusInsModeEl.addEventListener("click", () => {
      this.editor.toggleOverwriteMode();
      this.editor.focus();
    });

    // Enable horizontal scrolling on the tab bar with vertical mouse wheel
    this.tabbarEl.addEventListener(
      "wheel",
      (e) => {
        if (this.tabbarEl.scrollWidth <= this.tabbarEl.clientWidth) return;
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          e.preventDefault();
          this.tabbarEl.scrollLeft += e.deltaY;
        }
      },
      { passive: false }
    );

    this.primaryEditor.setBlockCursor(Boolean(this.settings.block_cursor));
    this.secondaryEditor.setBlockCursor(Boolean(this.settings.block_cursor));

    this.toolbar = new AppToolbar(this.toolbarEl, {
      onNew: () => this.newTab(),
      onOpen: () => void this.openFilePicker(),
      onSave: () => {
        const cur = this.activeTab();
        if (cur) void this.saveTab(cur, false);
      },
      onSaveAll: () => void this.saveAll(),
      onPrint: () => void this.printActiveTab(),
      onFileInfo: () => void this.openFileInfo(),
      onCut: () => void this.editor.cut(),
      onCopy: () => void this.editor.copy(),
      onPaste: () => void this.editor.paste(),
      onUndo: () => this.editor.undo(),
      onRedo: () => this.editor.redo(),
      onToggleWordWrap: () => this.toggleWordWrap(),
      onFind: () => this.showFindDialog(false),
      onReplace: () => this.showFindDialog(true),
      onArchiveFile: () => void this.archiveActiveFile(),
      onUnarchiveFile: () => void this.unarchiveActiveTab(),
      onSearchArchive: () => void this.searchArchive(),
      onGeneratePassword: () => void this.openGeneratePassword(),
      onSettings: () => void this.openSettings(),
      onLock: () => void this.lockEditor(),
    });
    this.toolbar.setVisible(this.settings.show_toolbar !== false);

    this.lockScreen = new LockScreen(this.lockOverlayEl, () => {
      const left = this.leftTab();
      if (left) {
        this.suppressingDirty = true;
        this.primaryEditor.setState(
          left.editorState,
          this.isTabReadOnly(left),
          Boolean(left.wordWrap)
        );
        this.suppressingDirty = false;
        this.restoreTabScroll(left, this.primaryEditor);
      }
      const right = this.rightTab();
      if (this.splitActive && right) {
        this.suppressingDirty = true;
        this.secondaryEditor.setState(
          right.editorState,
          this.isTabReadOnly(right),
          Boolean(right.wordWrap)
        );
        this.suppressingDirty = false;
        this.restoreTabScroll(right, this.secondaryEditor);
      }
      this.applyEditorFont();
      this.masterUnlocked = true;
      this.lastActivityMs = Date.now();
      this.updateStatusBar();
      this.updateRulerAndIndicator();
      this.editor.focus();
      const cur = this.activeTab();
      if (cur) {
        void this.checkExternalFileChange(cur);
      }
    });

    void listen("sifreli://session-locked", () => {
      void this.lockEditor(true);
    });

    window.addEventListener("focus", () => {
      const cur = this.activeTab();
      if (cur) {
        void this.checkExternalFileChange(cur);
      }
    });

    this.primaryEditor.view.scrollDOM.addEventListener("scroll", () => {
      if (!this.splitActive || this.focusedPane === "left") {
        this.updateRulerAndIndicator();
      }
    });
    this.secondaryEditor.view.scrollDOM.addEventListener("scroll", () => {
      if (this.splitActive && this.focusedPane === "right") {
        this.updateRulerAndIndicator();
      }
    });
    window.addEventListener("resize", () => this.updateRulerAndIndicator());
    this.setupWheelZoom();
    this.setupAutoLockTimer();

    // Suppress native WebView2 browser context menu everywhere except editable text inputs
    document.addEventListener("contextmenu", (e) => {
      const target = e.target as HTMLElement | null;
      const editableInput = target?.closest(
        'textarea, input:not([type]), input[type="text"], input[type="password"], input[type="search"], input[type="number"]'
      );
      if (editableInput && !target?.closest(".lock-overlay")) {
        return;
      }
      e.preventDefault();
    });
    this.editorHostEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.setFocusedPane("left");
      this.showEditorContextMenu(e.clientX, e.clientY);
    });
    this.rightEditorHostEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.setFocusedPane("right");
      this.showEditorContextMenu(e.clientX, e.clientY);
    });

    this.findReplacePanel = new FindReplacePanel({
      getTabCount: () => this.tabs.length,
      onSyncState: (st) => {
        this.lastSearchQuery = st.query;
        this.lastSearchReplacement = st.replacement;
        this.lastSearchCase = st.caseSensitive;
        this.lastSearchWholeWord = st.wholeWord;
        this.lastSearchWrap = st.wrap;
      },
      onFindNext: () => this.findInCurrentTab(false),
      onFindPrev: () => this.findInCurrentTab(true),
      onReplace: (rep) => this.replaceCurrentMatch(rep),
      onReplaceAll: (rep) => this.replaceAllMatches(rep),
      onReplaceAllOpenFiles: (rep) => this.replaceAllInOpenFiles(rep),
    });

    this.findInFilesPanel = new FindInFilesPanel({
      getOpenTabs: () =>
        this.tabs.map((t) => ({
          id: t.id,
          name: this.tabName(t),
          text: this.getTabText(t),
          metadata: t.metadata,
        })),
      onActivateTabLocation: (tabId, line, col, length) => {
        this.activateTab(tabId);
        this.editor.jumpToLocation(line, col, length);
      },
      onOpenFileLocation: async (filePath, line, col, length) => {
        await this.openFilePath(filePath);
        this.editor.jumpToLocation(line, col, length);
      },
    });

    this.buildMenuBar();
    this.setupGlobalShortcuts();
    this.setupDragDrop();
    this.setupWindowClose();

    try {
      this.newTab();
      await this.promptMasterOnStartup();
      await this.reloadFilesOnStartup();

      const cliFiles = await invoke<string[]>("cmd_get_cli_files");
      for (const p of cliFiles) {
        await this.openFilePath(p);
      }
    } finally {
      this.isRestoringSession = false;
    }
    this.applyEditorFont();
    this.updateStatusBar();
    this.updateRulerAndIndicator();
  }

  private currentFont(tabOverride?: TabDoc | null): [string, number] {
    const idx =
      this.settings.editor_font_preset >= 0 &&
      this.settings.editor_font_preset < EDITOR_FONT_PRESETS.length
        ? this.settings.editor_font_preset
        : 0;
    const [fam, base] = EDITOR_FONT_PRESETS[idx];
    const tab = tabOverride ?? this.activeTab();
    const zoom = this.settings.individual_zoom_per_tab
      ? tab?.fontZoom ?? 0
      : this.settings.editor_font_zoom || 0;
    const size = Math.max(6, Math.min(72, base + zoom));
    return [fam, size];
  }

  private isCurrentFontMonospace(): boolean {
    const [fam] = this.currentFont();
    return MONOSPACE_FONTS.has(fam);
  }

  private applyEditorFont(): void {
    const [leftFam, leftSize] = this.currentFont(this.leftTab());
    this.primaryEditor.setFont(leftFam, leftSize);
    if (this.splitActive) {
      const [rightFam, rightSize] = this.currentFont(this.rightTab());
      this.secondaryEditor.setFont(rightFam, rightSize);
    } else {
      this.secondaryEditor.setFont(leftFam, leftSize);
    }
    this.updateRulerAndIndicator();
  }

  private isArchivedTab(tab: TabDoc | null): boolean {
    if (!tab) return false;
    if (tab.metadata?.archived) return true;
    const archDir = (this.settings.archive_folder || "")
      .trim()
      .replace(/[\\/]+$/, "")
      .toLowerCase();
    if (!archDir || !tab.filePath) return false;
    const normPath = tab.filePath.replace(/\//g, "\\").toLowerCase();
    const normArch = archDir.replace(/\//g, "\\");
    return normPath.startsWith(`${normArch}\\`);
  }

  private isTabReadOnly(tab: TabDoc | null): boolean {
    if (!tab) return false;
    return this.isArchivedTab(tab) || Boolean(tab.readOnly);
  }

  private isPathInReadOnlySettings(filePath: string): boolean {
    const target = filePath.toLowerCase();
    return (this.settings.read_only_files || []).some(
      (p) => p.toLowerCase() === target
    );
  }

  private isPathPinned(filePath: string): boolean {
    const target = filePath.toLowerCase();
    return (this.settings.pinned_files || []).some(
      (p) => p.toLowerCase() === target
    );
  }

  private normalizePinnedTabOrder(): void {
    const pinned = this.tabs.filter((t) => t.pinned);
    const unpinned = this.tabs.filter((t) => !t.pinned);
    this.tabs = [...pinned, ...unpinned];
  }

  private async togglePinTab(tab: TabDoc): Promise<void> {
    tab.pinned = !tab.pinned;
    this.normalizePinnedTabOrder();
    if (tab.filePath) {
      const target = tab.filePath.toLowerCase();
      const list = (this.settings.pinned_files || []).filter(
        (p) => p.toLowerCase() !== target
      );
      if (tab.pinned) {
        list.push(tab.filePath);
      }
      this.settings.pinned_files = list;
      try {
        await this.saveSettingsNow();
      } catch {
        // ignore transient save error
      }
    }
    this.renderTabs();
    await this.syncSessionFiles();
  }

  private async toggleTabReadOnly(tab: TabDoc): Promise<void> {
    if (this.isArchivedTab(tab)) {
      this.toast.show(
        "Archived files are always read-only until unarchived.",
        "info",
        3000
      );
      return;
    }
    tab.readOnly = !tab.readOnly;
    tab.metadata.read_only = tab.readOnly;
    const targetEd = this.editorForTab(tab.id);
    if (targetEd) {
      targetEd.setReadOnly(this.isTabReadOnly(tab));
    }
    if (tab.filePath) {
      const target = tab.filePath.toLowerCase();
      const list = (this.settings.read_only_files || []).filter(
        (p) => p.toLowerCase() !== target
      );
      if (tab.readOnly) {
        list.push(tab.filePath);
      }
      this.settings.read_only_files = list;
      try {
        await this.saveSettingsNow();
      } catch {
        // ignore transient save error
      }
    }
    this.renderTabs();
    this.updateStatusBar();
    this.toast.show(
      tab.readOnly
        ? `'${this.tabName(tab)}' set to Read-Only.`
        : `'${this.tabName(tab)}' is now editable.`,
      "info",
      2200
    );
  }

  private autoMasterActive(): boolean {
    return Boolean(
      this.settings.master_password_enabled &&
        this.settings.auto_encrypt_with_master &&
        this.masterUnlocked
    );
  }

  private leftTab(): TabDoc | null {
    return this.tabs.find((t) => t.id === this.activeTabId) ?? null;
  }

  private rightTab(): TabDoc | null {
    if (!this.splitActive || !this.rightTabId) return null;
    return this.tabs.find((t) => t.id === this.rightTabId) ?? null;
  }

  private activeTab(): TabDoc | null {
    if (this.splitActive && this.focusedPane === "right") {
      return this.rightTab() ?? this.leftTab();
    }
    return this.leftTab();
  }

  private getTabText(tab: TabDoc): string {
    if (tab.id === this.activeTabId) {
      return this.primaryEditor.getText();
    }
    if (this.splitActive && tab.id === this.rightTabId) {
      return this.secondaryEditor.getText();
    }
    return tab.editorState.doc.toString();
  }

  private getTabLength(tab: TabDoc): number {
    if (tab.id === this.activeTabId) {
      return this.primaryEditor.getState().doc.length;
    }
    if (this.splitActive && tab.id === this.rightTabId) {
      return this.secondaryEditor.getState().doc.length;
    }
    return tab.editorState.doc.length;
  }

  private editorForTab(tabId: string): SifreliEditor | null {
    if (tabId === this.activeTabId) return this.primaryEditor;
    if (this.splitActive && tabId === this.rightTabId) return this.secondaryEditor;
    return null;
  }

  private setFocusedPane(pane: "left" | "right"): void {
    const eff = this.splitActive ? pane : "left";
    const changed = this.focusedPane !== eff;
    this.focusedPane = eff;
    this.leftPaneEl.classList.toggle("active-pane", eff === "left");
    this.rightPaneEl.classList.toggle("active-pane", eff === "right");
    if (changed) {
      const ed = this.editor;
      const st = ed.getState();
      const head = st.selection.main.head;
      const line = st.doc.lineAt(head);
      this.statusCursorEl.textContent = `Ln ${line.number}, Col ${head - line.from + 1}  |  ${st.doc.length} chars`;
      this.updateWindowTitle();
      this.updateStatusBar();
      this.updateRulerAndIndicator();
    }
  }

  private setupSplitResizer(): void {
    let dragging = false;

    const onMove = (ev: MouseEvent) => {
      if (!dragging) return;
      const rect = this.editorSplitEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      const clamped = Math.max(20, Math.min(80, pct));
      this.leftPaneEl.style.flex = `0 0 ${clamped}%`;
      this.rightPaneEl.style.flex = `1 1 0%`;
      this.updateRulerAndIndicator();
    };

    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      this.splitResizerEl.classList.remove("dragging");
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    this.splitResizerEl.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || !this.splitActive) return;
      e.preventDefault();
      dragging = true;
      this.splitResizerEl.classList.add("dragging");
      document.body.style.cursor = "col-resize";
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    this.splitResizerEl.addEventListener("dblclick", () => {
      if (!this.splitActive) return;
      this.leftPaneEl.style.flex = "1 1 50%";
      this.rightPaneEl.style.flex = "1 1 50%";
      this.updateRulerAndIndicator();
    });
  }

  private renderRightPaneHeader(): void {
    if (!this.splitActive) return;
    this.rightPaneSelectEl.innerHTML = "";
    for (const t of this.tabs) {
      const opt = document.createElement("option");
      opt.value = t.id;
      const isArch = this.isArchivedTab(t);
      const isRo = !isArch && Boolean(t.readOnly);
      const prefix = t.isModified ? "● " : "";
      const badge = isArch
        ? "📦 "
        : t.filePath
          ? t.isEncrypted
            ? "🔒 "
            : "⚠ "
          : "";
      const ro = isRo ? " [RO]" : "";
      opt.textContent = `${prefix}${badge}${this.tabName(t)}${ro}`;
      this.rightPaneSelectEl.appendChild(opt);
    }
    if (this.rightTabId) {
      this.rightPaneSelectEl.value = this.rightTabId;
    }
  }

  private openInRightPane(tabId?: string): void {
    if (this.tabs.length < 2) {
      this.toast.show("Open at least 2 tabs to use Split View.", "info", 2600);
      return;
    }
    this.saveActiveStateToTab();

    let targetId = tabId ?? this.rightTabId;
    if (!targetId || !this.tabs.some((t) => t.id === targetId)) {
      targetId =
        this.tabs.find((t) => t.id !== this.activeTabId)?.id ?? null;
    }
    if (!targetId) return;

    if (targetId === this.activeTabId) {
      if (this.splitActive && this.rightTabId && this.rightTabId !== targetId) {
        this.swapSplitPanes();
        return;
      }
      // Move another tab into the left pane so the requested tab opens cleanly on the right
      const other = this.tabs.find((t) => t.id !== targetId);
      if (!other) return;
      this.activeTabId = other.id;
      this.suppressingDirty = true;
      this.primaryEditor.setState(
        other.editorState,
        this.isTabReadOnly(other),
        Boolean(other.wordWrap)
      );
      this.suppressingDirty = false;
      this.restoreTabScroll(other, this.primaryEditor);
    }

    const rTab = this.tabs.find((t) => t.id === targetId);
    if (!rTab) return;

    this.splitActive = true;
    this.rightTabId = rTab.id;
    this.editorSplitEl.classList.add("split-active");
    this.splitResizerEl.classList.remove("hidden");
    this.rightPaneEl.classList.remove("hidden");

    this.suppressingDirty = true;
    this.secondaryEditor.setState(
      rTab.editorState,
      this.isTabReadOnly(rTab),
      Boolean(rTab.wordWrap)
    );
    this.suppressingDirty = false;
    this.applyEditorFont();
    this.restoreTabScroll(rTab, this.secondaryEditor);
    this.renderTabs();
    this.scrollActiveTabIntoView();
    this.renderRightPaneHeader();
    this.setFocusedPane("right");
    this.secondaryEditor.focus();
  }

  private swapSplitPanes(): void {
    if (!this.splitActive || !this.activeTabId || !this.rightTabId) return;
    this.saveActiveStateToTab();
    const oldLeft = this.leftTab();
    const oldRight = this.rightTab();
    if (!oldLeft || !oldRight) return;

    this.activeTabId = oldRight.id;
    this.rightTabId = oldLeft.id;

    this.suppressingDirty = true;
    this.primaryEditor.setState(
      oldRight.editorState,
      this.isTabReadOnly(oldRight),
      Boolean(oldRight.wordWrap)
    );
    this.secondaryEditor.setState(
      oldLeft.editorState,
      this.isTabReadOnly(oldLeft),
      Boolean(oldLeft.wordWrap)
    );
    this.suppressingDirty = false;

    this.applyEditorFont();
    this.restoreTabScroll(oldRight, this.primaryEditor);
    this.restoreTabScroll(oldLeft, this.secondaryEditor);
    this.renderTabs();
    this.scrollActiveTabIntoView();
    this.renderRightPaneHeader();
    this.updateWindowTitle();
    this.updateStatusBar();
    this.editor.focus();
  }

  private closeSplitView(): void {
    if (!this.splitActive) return;
    this.saveActiveStateToTab();
    this.splitActive = false;
    this.rightTabId = null;
    this.suppressingDirty = true;
    this.secondaryEditor.setState(this.secondaryEditor.createState("", true), true);
    this.suppressingDirty = false;
    this.editorSplitEl.classList.remove("split-active");
    this.splitResizerEl.classList.add("hidden");
    this.rightPaneEl.classList.add("hidden");
    this.leftPaneEl.style.flex = "";
    this.rightPaneEl.style.flex = "";
    this.setFocusedPane("left");
    this.renderTabs();
    this.updateWindowTitle();
    this.updateStatusBar();
    this.updateRulerAndIndicator();
    this.primaryEditor.focus();
  }

  private toggleSplitView(): void {
    if (this.splitActive) {
      this.closeSplitView();
    } else {
      this.openInRightPane();
    }
  }

  private tabName(tab: TabDoc): string {
    if (tab.customTitle) return tab.customTitle;
    return tab.filePath ? basename(tab.filePath) : `Untitled ${tab.untitledNumber}`;
  }

  // ---------------------------------------------------------------------------
  // Tab Management
  // ---------------------------------------------------------------------------

  private saveActiveStateToTab(): void {
    if (this.lockScreen?.isLocked()) return;
    const left = this.leftTab();
    if (left) {
      left.editorState = this.primaryEditor.getState();
      left.scrollTop = this.primaryEditor.view.scrollDOM.scrollTop;
      left.scrollLeft = this.primaryEditor.view.scrollDOM.scrollLeft;
    }
    const right = this.rightTab();
    if (this.splitActive && right) {
      right.editorState = this.secondaryEditor.getState();
      right.scrollTop = this.secondaryEditor.view.scrollDOM.scrollTop;
      right.scrollLeft = this.secondaryEditor.view.scrollDOM.scrollLeft;
    }
  }

  private restoreTabScroll(tab: TabDoc, ed: SifreliEditor = this.primaryEditor): void {
    const top = tab.scrollTop ?? 0;
    const left = tab.scrollLeft ?? 0;
    ed.view.scrollDOM.scrollTop = top;
    ed.view.scrollDOM.scrollLeft = left;
    requestAnimationFrame(() => {
      if (this.editorForTab(tab.id) !== ed) return;
      ed.view.scrollDOM.scrollTop = top;
      ed.view.scrollDOM.scrollLeft = left;
      this.updateRulerAndIndicator();
    });
  }

  public newTab(): TabDoc {
    this.saveActiveStateToTab();
    this.untitledCounter += 1;
    const id = `tab-${Date.now()}-${this.untitledCounter}`;
    const tab: TabDoc = {
      id,
      untitledNumber: this.untitledCounter,
      filePath: null,
      isEncrypted: false,
      isModified: false,
      editVersion: 0,
      mtime: 0,
      fontZoom: this.settings.editor_font_zoom || 0,
      wordWrap: false,
      readOnly: false,
      pinned: false,
      lineEnding: "CRLF",
      encoding: "utf8",
      metadata: emptyFileMetadata(this.settings.default_author || ""),
      editorState: this.editor.createState(""),
    };
    this.tabs.push(tab);
    this.activateTab(tab.id);
    return tab;
  }

  public activateTab(tabId: string): void {
    if (this.splitActive && tabId === this.rightTabId) {
      this.setFocusedPane("right");
      this.secondaryEditor.focus();
      const rt = this.rightTab();
      if (rt) void this.checkExternalFileChange(rt);
      return;
    }
    if (this.activeTabId === tabId) {
      this.setFocusedPane("left");
      this.primaryEditor.focus();
      return;
    }
    this.saveActiveStateToTab();
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    this.activeTabId = tab.id;
    this.setFocusedPane("left");
    this.suppressingDirty = true;
    this.primaryEditor.setState(
      tab.editorState,
      this.isTabReadOnly(tab),
      Boolean(tab.wordWrap)
    );
    this.suppressingDirty = false;
    this.renderTabs();
    this.scrollActiveTabIntoView();
    this.renderRightPaneHeader();
    this.applyEditorFont();
    this.restoreTabScroll(tab, this.primaryEditor);
    this.updateWindowTitle();
    this.updateStatusBar();
    this.primaryEditor.focus();
    void this.syncSessionFiles();
    void this.checkExternalFileChange(tab);
  }

  private markTabDirty(tab: TabDoc): void {
    tab.editVersion = (tab.editVersion ?? 0) + 1;
    if (!tab.isModified) {
      tab.isModified = true;
      this.renderTabs();
      this.renderRightPaneHeader();
      this.updateWindowTitle();
    }
  }

  private onPaneDocChanged(pane: "left" | "right"): void {
    if (this.suppressingDirty) return;
    const target = pane === "right" ? this.rightTab() : this.leftTab();
    if (target) {
      this.markTabDirty(target);
    }
  }

  private scrollActiveTabIntoView(): void {
    const activeEl = this.tabbarEl.querySelector<HTMLElement>(".tab-btn.active");
    activeEl?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private renderTabs(): void {
    const prevScrollLeft = this.tabbarEl.scrollLeft;
    this.tabbarEl.innerHTML = "";
    for (const tab of this.tabs) {
      const isArch = this.isArchivedTab(tab);
      const isRo = !isArch && Boolean(tab.readOnly);
      const isPin = Boolean(tab.pinned);
      const btn = document.createElement("div");
      btn.className = `tab-btn${tab.id === this.activeTabId ? " active" : ""}${isArch ? " archived" : ""}${isRo ? " readonly" : ""}${isPin ? " pinned" : ""}`;
      btn.dataset.tabId = tab.id;
      btn.setAttribute("role", "tab");
      const titleFlags: string[] = [];
      if (isPin) titleFlags.push("Pinned");
      if (isArch) titleFlags.push("Archived — Read-Only");
      else if (isRo) titleFlags.push("Read-Only");
      const baseTitle = tab.filePath ?? this.tabName(tab);
      btn.title =
        titleFlags.length > 0 ? `${baseTitle} (${titleFlags.join(", ")})` : baseTitle;

      if (isPin) {
        const pinIcon = document.createElement("span");
        pinIcon.className = "tab-pin-icon";
        pinIcon.innerHTML = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;
        btn.appendChild(pinIcon);
      }

      const prefix = tab.isModified ? "● " : "";
      const badge = isArch
        ? "📦 "
        : tab.filePath
          ? tab.isEncrypted
            ? "🔒 "
            : "⚠ "
          : "";
      const label = document.createElement("span");
      label.className = "tab-label";
      label.textContent = `${prefix}${badge}${this.tabName(tab)}`;

      btn.appendChild(label);
      if (isRo) {
        const roTag = document.createElement("span");
        roTag.className = "tab-ro-badge";
        roTag.textContent = "RO";
        btn.appendChild(roTag);
      }

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "tab-close";
      closeBtn.textContent = "×";
      closeBtn.title = "Close";
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.closeTab(tab.id);
      });

      btn.appendChild(closeBtn);
      btn.addEventListener("click", () => {
        if (this.suppressTabClick) return;
        this.activateTab(tab.id);
      });
      btn.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        if ((e.target as HTMLElement | null)?.closest(".tab-close")) return;
        if (this.tabs.length <= 1) return;
        this.startTabDrag(tab.id, btn, e.clientX);
      });
      btn.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.showTabContextMenu(tab, e.clientX, e.clientY);
      });
      btn.addEventListener("auxclick", (e) => {
        if (e.button === 1 && !tab.pinned) {
          e.preventDefault();
          void this.closeTab(tab.id);
        }
      });
      this.tabbarEl.appendChild(btn);
    }
    this.tabbarEl.scrollLeft = prevScrollLeft;
  }

  private startTabDrag(
    draggedId: string,
    draggedEl: HTMLElement,
    startX: number
  ): void {
    let isDragging = false;
    let insertAt = -1;

    const clearDropIndicators = () => {
      this.tabbarEl
        .querySelectorAll(".tab-btn.drop-before, .tab-btn.drop-after")
        .forEach((el) => el.classList.remove("drop-before", "drop-after"));
    };

    const onMove = (ev: MouseEvent) => {
      if (!isDragging) {
        if (Math.abs(ev.clientX - startX) < 5) return;
        isDragging = true;
        draggedEl.classList.add("dragging");
        this.tabbarEl.classList.add("tabbar-dragging");
      }

      clearDropIndicators();
      const tabEls = Array.from(
        this.tabbarEl.querySelectorAll<HTMLElement>(".tab-btn")
      );
      if (tabEls.length === 0) return;

      let targetIdx = tabEls.length;
      for (let i = 0; i < tabEls.length; i++) {
        const rect = tabEls[i].getBoundingClientRect();
        if (ev.clientX < rect.left + rect.width / 2) {
          targetIdx = i;
          break;
        }
      }

      insertAt = targetIdx;
      if (targetIdx < tabEls.length) {
        tabEls[targetIdx].classList.add("drop-before");
      } else {
        tabEls[tabEls.length - 1].classList.add("drop-after");
      }
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      clearDropIndicators();
      draggedEl.classList.remove("dragging");
      this.tabbarEl.classList.remove("tabbar-dragging");

      if (!isDragging || insertAt < 0) return;
      this.suppressTabClick = true;
      window.setTimeout(() => {
        this.suppressTabClick = false;
      }, 0);

      const fromIdx = this.tabs.findIndex((t) => t.id === draggedId);
      if (fromIdx < 0) return;
      const pinnedCount = this.tabs.filter((t) => t.pinned).length;
      const isDraggedPinned = Boolean(this.tabs[fromIdx].pinned);
      let toIdx = insertAt;
      if (toIdx > fromIdx) toIdx -= 1;
      if (isDraggedPinned) {
        toIdx = Math.max(0, Math.min(pinnedCount - 1, toIdx));
      } else {
        toIdx = Math.max(pinnedCount, Math.min(this.tabs.length - 1, toIdx));
      }
      if (toIdx === fromIdx) return;

      const [moved] = this.tabs.splice(fromIdx, 1);
      this.tabs.splice(toIdx, 0, moved);
      this.renderTabs();
      void this.syncSessionFiles();
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  private closeContextMenu(): void {
    if (this.activeContextMenu) {
      this.activeContextMenu.remove();
      this.activeContextMenu = null;
    }
  }

  private showTabContextMenu(tab: TabDoc, x: number, y: number): void {
    this.closeAllMenus();
    this.closeContextMenu();

    const isArch = this.isArchivedTab(tab);
    const menu = document.createElement("div");
    menu.className = "context-menu";

    const addItem = (
      label: string,
      onClick: () => void,
      disabled = false
    ) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "menu-item";
      b.disabled = disabled;
      b.textContent = label;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        this.closeContextMenu();
        onClick();
      });
      menu.appendChild(b);
    };
    const addSep = () => {
      const s = document.createElement("div");
      s.className = "menu-sep";
      menu.appendChild(s);
    };

    addItem(
      "Save",
      () => void this.saveTab(tab, false),
      this.isTabReadOnly(tab)
    );
    addItem("Save As...", () => void this.saveTab(tab, true));
    addItem(
      "Change Encryption Password...",
      () => {
        this.activateTab(tab.id);
        void this.changeFileEncryptionPassword(tab);
      },
      !tab.filePath || !tab.isEncrypted || this.isTabReadOnly(tab)
    );
    addSep();
    addItem(
      tab.pinned ? "Unpin Tab" : "Pin Tab",
      () => void this.togglePinTab(tab)
    );
    addItem(
      "Open in Right Pane",
      () => this.openInRightPane(tab.id),
      this.tabs.length < 2 || (this.splitActive && tab.id === this.rightTabId)
    );
    addItem(
      tab.readOnly && !isArch ? "✓ Read-Only" : "Read-Only",
      () => void this.toggleTabReadOnly(tab),
      isArch
    );
    addItem("File Info...", () => {
      this.activateTab(tab.id);
      void this.openFileInfo();
    });
    if (isArch) {
      addItem("Unarchive File", () => {
        this.activateTab(tab.id);
        void this.unarchiveActiveTab();
      });
    } else {
      addItem("Archive File", () => {
        this.activateTab(tab.id);
        void this.archiveActiveFile();
      });
    }
    addItem(
      "Copy File Path",
      async () => {
        if (!tab.filePath) return;
        try {
          try {
            await invoke("cmd_copy_sensitive_text", { text: tab.filePath });
          } catch {
            await navigator.clipboard.writeText(tab.filePath);
          }
          this.toast.show("File path copied to clipboard.", "info", 2200);
        } catch {
          // ignore
        }
      },
      !tab.filePath
    );
    addSep();
    addItem("Close", () => void this.closeTab(tab.id), Boolean(tab.pinned));
    addItem(
      "Reopen Closed Tab",
      () => void this.reopenClosedTab(),
      this.closedTabHistory.length === 0
    );
    addItem(
      "Close Others",
      () => void this.closeOtherTabs(tab.id),
      this.tabs.filter((t) => t.id !== tab.id && !t.pinned).length === 0
    );
    addItem(
      "Close All",
      () => void this.closeAllTabs(),
      this.tabs.filter((t) => !t.pinned).length === 0
    );

    document.body.appendChild(menu);
    this.activeContextMenu = menu;

    // Clamp menu inside viewport
    const rect = menu.getBoundingClientRect();
    const left = Math.min(x, Math.max(4, window.innerWidth - rect.width - 6));
    const top = Math.min(y, Math.max(4, window.innerHeight - rect.height - 6));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  private showEditorContextMenu(x: number, y: number): void {
    this.closeAllMenus();
    this.closeContextMenu();

    const readOnly = this.editor.isReadOnly();
    const hasSelection = this.editor.getSelectedText().length > 0;
    const menu = document.createElement("div");
    menu.className = "context-menu";

    const addItem = (
      label: string,
      shortcut: string,
      onClick: () => void,
      disabled = false
    ) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "menu-item";
      b.disabled = disabled;
      b.innerHTML = `<span>${label}</span><span class="menu-shortcut">${shortcut}</span>`;
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        this.closeContextMenu();
        onClick();
      });
      menu.appendChild(b);
    };
    const addSep = () => {
      const s = document.createElement("div");
      s.className = "menu-sep";
      menu.appendChild(s);
    };

    addItem("Undo", "Ctrl+Z", () => this.editor.undo(), readOnly);
    addItem("Redo", "Ctrl+Y", () => this.editor.redo(), readOnly);
    addSep();
    addItem("Cut", "Ctrl+X", () => void this.editor.cut(), readOnly);
    addItem("Copy", "Ctrl+C", () => void this.editor.copy());
    addItem("Paste", "Ctrl+V", () => void this.editor.paste(), readOnly);
    addItem("Select All", "Ctrl+A", () => this.editor.selectAll());
    addSep();
    addItem("Find...", "Ctrl+F", () => this.showFindDialog(false));
    addItem("Replace...", "Ctrl+H", () => this.showFindDialog(true), readOnly);
    addItem("Toggle Marker", "Ctrl+F2", () => this.editor.toggleMarker());
    addSep();
    addItem(
      "Generate Password...",
      "Ctrl+Alt+P",
      () => void this.openGeneratePassword(),
      readOnly
    );
    addItem(
      "Insert Password",
      "Ctrl+Shift+P",
      () => void this.insertToken("password"),
      readOnly
    );
    addItem("Insert GUID", "", () => void this.insertToken("guid"), readOnly);
    addItem(
      "Insert Full Date / Time",
      "",
      () => void this.insertToken("date_time_full"),
      readOnly
    );

    document.body.appendChild(menu);
    this.activeContextMenu = menu;

    const rect = menu.getBoundingClientRect();
    const left = Math.min(x, Math.max(4, window.innerWidth - rect.width - 6));
    const top = Math.min(y, Math.max(4, window.innerHeight - rect.height - 6));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  private async closeOtherTabs(keepTabId: string): Promise<void> {
    const toClose = this.tabs.filter((t) => t.id !== keepTabId && !t.pinned);
    for (const t of toClose) {
      const ok = await this.closeTab(t.id);
      if (!ok) return;
    }
    this.activateTab(keepTabId);
  }

  private async updateWindowTitle(): Promise<void> {
    const tab = this.activeTab();
    const title = tab
      ? `${tab.isModified ? "*" : ""}${this.tabName(tab)} — Sifreli Edit`
      : "Sifreli Edit";
    document.title = title;
    try {
      await getCurrentWindow().setTitle(title);
    } catch (_) {}
  }

  private updateStatusBar(): void {
    const tab = this.activeTab();
    const roSuffix =
      tab && !this.isArchivedTab(tab) && tab.readOnly ? " — Read-Only" : "";
    if (!tab || !tab.filePath) {
      this.statusDocEl.textContent = `New Document${roSuffix}`;
    } else if (this.isArchivedTab(tab)) {
      this.statusDocEl.textContent = "📦 Archived (Read-Only)";
    } else if (tab.isEncrypted) {
      this.statusDocEl.textContent = `🔒 Encrypted (.sifr)${roSuffix}`;
    } else {
      this.statusDocEl.textContent = `⚠ Unencrypted${roSuffix}`;
    }

    const masterEnabled =
      this.settings.master_password_enabled &&
      this.settings.auto_encrypt_with_master;
    this.statusMasterEl.textContent = masterEnabled
      ? "Master Password: Enabled"
      : "Master Password: Disabled";
    this.toolbar?.setLockEnabled(
      Boolean(
        this.settings.master_password_enabled &&
          this.settings.master_password_verifier
      )
    );
    const isArch = this.isArchivedTab(tab);
    this.toolbar?.setArchiveState(Boolean(tab) && !isArch, isArch);
    this.toolbar?.setWordWrapActive(Boolean(tab?.wordWrap));
    this.statusEolEl.textContent = tab?.lineEnding ?? "CRLF";
  }

  private recordClosedTab(filePath: string | null): void {
    if (!filePath) return;
    const lower = filePath.toLowerCase();
    this.closedTabHistory = this.closedTabHistory.filter(
      (p) => p.toLowerCase() !== lower
    );
    this.closedTabHistory.push(filePath);
    if (this.closedTabHistory.length > 30) {
      this.closedTabHistory.shift();
    }
  }

  private async reopenClosedTab(): Promise<void> {
    while (this.closedTabHistory.length > 0) {
      const next = this.closedTabHistory.pop()!;
      const alreadyOpen = this.tabs.some(
        (t) => t.filePath && t.filePath.toLowerCase() === next.toLowerCase()
      );
      if (alreadyOpen) continue;
      await this.openFilePath(next);
      return;
    }
    this.toast.show("No recently closed files to reopen.", "info", 2200);
  }

  private cycleTab(delta: 1 | -1): void {
    if (this.tabs.length <= 1) return;
    const currentId = this.activeTab()?.id ?? this.activeTabId;
    const idx = this.tabs.findIndex((t) => t.id === currentId);
    const cur = idx < 0 ? 0 : idx;
    const nextIdx = (cur + delta + this.tabs.length) % this.tabs.length;
    this.activateTab(this.tabs[nextIdx].id);
  }

  private formatContentWithEol(raw: string, eol: "CRLF" | "LF"): string {
    const lf = raw.replace(/\r\n/g, "\n");
    return eol === "CRLF" ? lf.replace(/\n/g, "\r\n") : lf;
  }

  private toggleActiveLineEnding(): void {
    const tab = this.activeTab();
    if (!tab) return;
    if (this.isTabReadOnly(tab)) {
      this.toast.show(
        "This tab is Read-Only. Disable Read-Only to change line endings.",
        "info",
        2800
      );
      return;
    }
    tab.lineEnding = tab.lineEnding === "CRLF" ? "LF" : "CRLF";
    tab.editVersion = (tab.editVersion ?? 0) + 1;
    tab.isModified = true;
    this.renderTabs();
    this.scrollActiveTabIntoView();
    this.renderRightPaneHeader();
    this.updateWindowTitle();
    this.updateStatusBar();
    this.toast.show(
      `Line endings switched to ${tab.lineEnding}.`,
      "info",
      2000
    );
  }

  public async closeTab(
    tabId: string,
    force = false,
    recordHistory = true
  ): Promise<boolean> {
    const idx = this.tabs.findIndex((t) => t.id === tabId);
    if (idx < 0) return true;
    const tab = this.tabs[idx];

    if (tab.pinned && !force) {
      this.toast.show(
        `'${this.tabName(tab)}' is pinned. Unpin it first to close.`,
        "info",
        2400
      );
      return false;
    }

    if (tab.isModified) {
      this.activateTab(tab.id);
      const choice = await showUnsavedDialog(this.tabName(tab));
      if (choice === "cancel") return false;
      if (choice === "save") {
        const saved = await this.saveTab(tab, false);
        if (!saved) return false;
      }
    }

    await invoke("cmd_clear_tab_password", { tabId: tab.id });
    if (recordHistory) {
      this.recordClosedTab(tab.filePath);
    }
    this.tabs.splice(idx, 1);

    if (this.tabs.length === 0) {
      if (this.splitActive) this.closeSplitView();
      this.activeTabId = null;
      this.newTab();
    } else if (this.splitActive && this.rightTabId === tab.id) {
      const nextRight = this.tabs.find((t) => t.id !== this.activeTabId);
      if (nextRight) {
        this.rightTabId = nextRight.id;
        this.suppressingDirty = true;
        this.secondaryEditor.setState(
          nextRight.editorState,
          this.isTabReadOnly(nextRight),
          Boolean(nextRight.wordWrap)
        );
        this.suppressingDirty = false;
        this.restoreTabScroll(nextRight, this.secondaryEditor);
        this.renderTabs();
        this.renderRightPaneHeader();
      } else {
        this.closeSplitView();
      }
    } else if (this.activeTabId === tab.id) {
      const nextLeft =
        this.tabs.find((t) => !this.splitActive || t.id !== this.rightTabId) ??
        this.tabs[Math.min(idx, this.tabs.length - 1)];
      if (this.splitActive && nextLeft.id === this.rightTabId) {
        this.closeSplitView();
      }
      this.activeTabId = null;
      this.activateTab(nextLeft.id);
    } else {
      this.renderTabs();
      this.renderRightPaneHeader();
    }
    await this.syncSessionFiles();
    return true;
  }

  public async closeAllTabs(): Promise<boolean> {
    const toClose = this.tabs.filter((t) => !t.pinned);
    for (const tab of toClose) {
      const ok = await this.closeTab(tab.id);
      if (!ok) return false;
    }
    if (this.tabs.length === 0) {
      this.activeTabId = null;
      this.newTab();
    }
    await this.syncSessionFiles();
    return true;
  }

  // ---------------------------------------------------------------------------
  // Master Password & Startup Reload
  // ---------------------------------------------------------------------------

  private async promptMasterOnStartup(): Promise<void> {
    if (
      !this.settings.master_password_enabled ||
      !this.settings.master_password_verifier
    ) {
      return;
    }
    while (true) {
      const res = await showPasswordDialog({
        title: "Unlock Sifreli — Master Password",
        prompt: "Enter your Master Password to unlock Sifreli:",
        confirm: false,
        allowUseMaster: false,
      });
      if (!res.accepted) {
        this.masterUnlocked = false;
        break;
      }
      const ok = await invoke<boolean>("cmd_unlock_master", {
        password: res.password,
      });
      if (ok) {
        this.masterUnlocked = true;
        break;
      }
      await showMessageDialog(
        "Error",
        "Incorrect Master Password. Please try again."
      );
    }
    this.updateStatusBar();
  }

  private async reloadFilesOnStartup(): Promise<void> {
    if (!this.settings.reload_files_on_startup) return;
    const rawPaths = this.settings.last_open_files || [];
    if (rawPaths.length === 0) return;

    const existing = await invoke<string[]>("cmd_filter_existing_files", {
      paths: rawPaths,
    });
    let activeToFocus: string | null = null;
    const wantedActive = this.settings.last_active_file?.toLowerCase() ?? null;

    for (const p of existing) {
      const tab = await this.openFilePath(p);
      if (tab && wantedActive && p.toLowerCase() === wantedActive) {
        activeToFocus = tab.id;
      }
    }
    if (activeToFocus) {
      this.activateTab(activeToFocus);
    }
  }

  // ---------------------------------------------------------------------------
  // Open / Save / Save All / Recent Files
  // ---------------------------------------------------------------------------

  public async openFilePicker(): Promise<void> {
    try {
      const paths = await invoke<string[]>("cmd_pick_open_files", {
        title: "Open File",
        multiple: true,
        filters: [
          { name: "Encrypted Text (*.sifr)", extensions: ["sifr"] },
          { name: "Text Files (*.txt)", extensions: ["txt"] },
          { name: "All Files", extensions: ["*"] },
        ],
      });
      for (const p of paths) {
        await this.openFilePath(p);
      }
    } catch (err) {
      await showMessageDialog("Open File", String(err));
    }
  }

  public async openFilePath(
    filePath: string,
    initialPassword: string | null = null
  ): Promise<TabDoc | null> {
    const existing = this.tabs.find(
      (t) => t.filePath && t.filePath.toLowerCase() === filePath.toLowerCase()
    );
    if (existing) {
      this.activateTab(existing.id);
      await this.recordRecentFile(filePath);
      return existing;
    }

    const tempTabId = `open-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let resp = await invoke<OpenFileResponse>("cmd_open_file", {
      tabId: tempTabId,
      path: filePath,
      password: initialPassword,
    });

    let masterFailed = false;
    while (resp.status === "need_password" || resp.status === "wrong_password") {
      if (resp.status === "need_password") {
        masterFailed = resp.master_failed;
      } else {
        await showMessageDialog(
          "Decryption Failed",
          `Could not decrypt '${basename(filePath)}'.\n\nThe password is incorrect or the file has been tampered with.`
        );
      }
      const prompt = masterFailed
        ? `The Master Password could not decrypt '${basename(filePath)}'.\nEnter the file's password:`
        : `Enter the password to decrypt '${basename(filePath)}':`;
      const dlg = await showPasswordDialog({
        title: "Enter Password",
        prompt,
        confirm: false,
        allowUseMaster: false,
      });
      if (!dlg.accepted) return null;

      resp = await invoke<OpenFileResponse>("cmd_open_file", {
        tabId: tempTabId,
        path: filePath,
        password: dlg.password,
      });
    }

    if (resp.status === "corrupted") {
      await showMessageDialog(
        "Decryption Failed",
        `Could not open '${basename(filePath)}'.\n\n${resp.message}`
      );
      return null;
    }
    if (resp.status === "error") {
      await showMessageDialog(
        "Error",
        `Could not read file '${basename(filePath)}':\n${resp.message}`
      );
      return null;
    }

    // Reuse pristine empty untitled tab if available
    const cur = this.leftTab();
    let tab: TabDoc;
    if (cur && !cur.filePath && !cur.isModified && this.primaryEditor.getText() === "") {
      // Transfer tab id to match stored Rust session password key
      cur.id = tempTabId;
      this.activeTabId = tempTabId;
      tab = cur;
    } else {
      this.saveActiveStateToTab();
      this.untitledCounter += 1;
      tab = {
        id: tempTabId,
        untitledNumber: this.untitledCounter,
        filePath: null,
        isEncrypted: false,
        isModified: false,
        editVersion: 0,
        mtime: 0,
        fontZoom: this.settings.editor_font_zoom || 0,
        wordWrap: false,
        readOnly: false,
        pinned: false,
        lineEnding: "CRLF",
        encoding: "utf8",
        metadata: emptyFileMetadata(),
        editorState: this.primaryEditor.createState(""),
      };
      this.tabs.push(tab);
    }

    tab.filePath = resp.path;
    tab.isEncrypted = resp.is_encrypted;
    tab.usedMasterPassword = resp.used_master;
    tab.isModified = false;
    tab.editVersion = 0;
    tab.mtime = resp.mtime;
    tab.mtimeNanos = resp.mtime_nanos ?? 0;
    tab.fileSize = resp.file_size ?? 0;
    tab.encoding = resp.is_encrypted ? "utf8" : (resp.encoding ?? "utf8");
    tab.metadata = resp.metadata ?? emptyFileMetadata();
    tab.wordWrap = Boolean(tab.metadata.word_wrap);
    tab.readOnly =
      Boolean(tab.metadata.read_only) ||
      this.isPathInReadOnlySettings(resp.path);
    tab.pinned = this.isPathPinned(resp.path);
    tab.lineEnding = resp.content.includes("\r\n")
      ? "CRLF"
      : resp.content.includes("\n")
        ? "LF"
        : "CRLF";
    const effectiveReadOnly = this.isTabReadOnly(tab);
    tab.editorState = this.primaryEditor.createState(
      resp.content,
      effectiveReadOnly,
      tab.wordWrap
    );

    if (tab.pinned) {
      this.normalizePinnedTabOrder();
    }
    this.activeTabId = tab.id;
    this.setFocusedPane("left");
    if (!this.lockScreen?.isLocked()) {
      this.suppressingDirty = true;
      this.primaryEditor.setState(tab.editorState, effectiveReadOnly, tab.wordWrap);
      this.suppressingDirty = false;
    }
    this.deletedNotifiedPaths.delete(resp.path.toLowerCase());
    this.renderTabs();
    this.scrollActiveTabIntoView();
    this.renderRightPaneHeader();
    this.updateWindowTitle();
    this.updateStatusBar();
    await this.recordRecentFile(resp.path);
    await this.syncSessionFiles();

    if (resp.disk_readonly && !this.isArchivedTab(tab)) {
      this.toast.show(
        `'${basename(resp.path)}' is marked Read-Only on disk. Use Save As... or clear the Read-Only attribute to save.`,
        "warning",
        5200
      );
    } else if (!resp.is_encrypted) {
      this.toast.show("This file is not encrypted.", "warning", 4200);
    }
    return tab;
  }

  public async saveTab(tab: TabDoc, forceSaveAs: boolean): Promise<boolean> {
    if (this.savingTabs.has(tab.id)) {
      return false;
    }
    if (!forceSaveAs && this.isArchivedTab(tab)) {
      this.toast.show(
        "Archived files are read-only. Use Unarchive or Save As... to edit.",
        "info",
        3800
      );
      return false;
    }
    if (!forceSaveAs && tab.readOnly) {
      this.toast.show(
        "This tab is Read-Only. Disable Read-Only or use Save As... to save.",
        "info",
        3800
      );
      return false;
    }

    this.savingTabs.add(tab.id);
    try {
      if (!forceSaveAs && tab.filePath && tab.mtime > 0) {
        const extStatus = await this.checkExternalFileChange(tab, true);
        if (extStatus === "reloaded" || extStatus === "cancelled") {
          return false;
        }
      }
      this.saveActiveStateToTab();
      const enforce = Boolean(this.settings.enforce_encryption);
      const isFirstSave = tab.filePath === null;
      const convertingUnenc = tab.filePath !== null && !tab.isEncrypted && enforce;

      let targetPath = tab.filePath;
      const needPathDialog = forceSaveAs || isFirstSave || convertingUnenc;

      if (needPathDialog) {
        const workDir = (this.settings.working_folder || "").trim().replace(/[\\/]+$/, "");
        const newFileDefault = workDir
          ? `${workDir}\\${this.tabName(tab)}${FILE_EXTENSION}`
          : `${this.tabName(tab)}${FILE_EXTENSION}`;
        const defaultPath =
          convertingUnenc && tab.filePath
            ? withSifrExt(tab.filePath)
            : tab.filePath ?? newFileDefault;
        const filters = enforce
          ? [{ name: "Encrypted Text (*.sifr)", extensions: ["sifr"] }]
          : [
              { name: "Encrypted Text (*.sifr)", extensions: ["sifr"] },
              { name: "Text Files (*.txt)", extensions: ["txt"] },
              { name: "All Files", extensions: ["*"] },
            ];
        let chosen: string | null = null;
        try {
          chosen = await invoke<string | null>("cmd_pick_save_file", {
            title: forceSaveAs ? "Save File As" : "Save File",
            defaultPath,
            filters,
            enforceSifr: enforce,
          });
        } catch (err) {
          await showMessageDialog("Save File", String(err));
          return false;
        }
        if (!chosen) return false;
        targetPath = chosen;
      }

      if (!targetPath) return false;

      const saveEncrypted = enforce
        ? true
        : needPathDialog
          ? targetPath.toLowerCase().endsWith(FILE_EXTENSION)
          : tab.isEncrypted;

      let explicitPassword: string | null = null;
      let useMaster = false;
      let useSessionPassword = false;
      let usedAutoMaster = false;

      if (saveEncrypted) {
        const hasSession = await invoke<boolean>("cmd_has_tab_password", {
          tabId: tab.id,
        });
        if (!forceSaveAs && this.autoMasterActive()) {
          if (!isFirstSave && !convertingUnenc && hasSession) {
            useSessionPassword = true;
          } else if (isFirstSave || convertingUnenc || tab.usedMasterPassword) {
            useMaster = true;
            usedAutoMaster = true;
          } else {
            // Existing custom-password file whose session password was cleared on lock:
            // prompt instead of silently re-encrypting with Master Password.
            const dlg = await showPasswordDialog({
              title: "Enter Encryption Password",
              prompt: `Session password was cleared on lock. Enter the password to save '${basename(targetPath)}':`,
              confirm: true,
              allowUseMaster: this.masterUnlocked,
            });
            if (!dlg.accepted) return false;
            if (dlg.useMaster) {
              useMaster = true;
              usedAutoMaster = true;
            } else {
              explicitPassword = dlg.password;
            }
          }
        } else if (!forceSaveAs && !isFirstSave && !convertingUnenc && hasSession) {
          useSessionPassword = true;
        } else {
          const dlg = await showPasswordDialog({
            title: "Set Encryption Password",
            prompt: "Enter and confirm a password to encrypt this file:",
            confirm: true,
            allowUseMaster: this.masterUnlocked,
          });
          if (!dlg.accepted) return false;
          if (dlg.useMaster) {
            useMaster = true;
            usedAutoMaster = true;
          } else {
            explicitPassword = dlg.password;
          }
        }
      }

      // Snapshot document text and editVersion right before async Rust I/O so any edits
      // typed while Argon2id/disk write is in flight keep the tab marked modified.
      this.saveActiveStateToTab();
      const versionAtSaveStart = tab.editVersion ?? 0;
      const rawContent = this.getTabText(tab);
      const content = this.formatContentWithEol(rawContent, tab.lineEnding ?? "CRLF");

      const saveMeta =
        forceSaveAs && this.isArchivedTab(tab)
          ? {
              author: tab.metadata.author,
              description: tab.metadata.description,
              tags: [...tab.metadata.tags],
              word_wrap: Boolean(tab.wordWrap),
              read_only: Boolean(tab.readOnly),
            }
          : {
              ...tab.metadata,
              word_wrap: Boolean(tab.wordWrap),
              read_only: Boolean(tab.readOnly),
            };

      try {
        const saveRes = await invoke<SaveFileResponse>("cmd_save_file", {
          tabId: tab.id,
          path: targetPath,
          content,
          encrypted: saveEncrypted,
          password: explicitPassword,
          useMaster,
          useSessionPassword,
          metadata: saveMeta,
          encoding: saveEncrypted ? null : (tab.encoding ?? "utf8"),
        });
        tab.filePath = targetPath;
        tab.isEncrypted = saveEncrypted;
        tab.encoding = saveEncrypted
          ? "utf8"
          : (saveRes.encoding ?? tab.encoding ?? "utf8");
        if (!saveEncrypted) {
          tab.usedMasterPassword = false;
        } else if (useMaster) {
          tab.usedMasterPassword = true;
        } else if (explicitPassword !== null) {
          tab.usedMasterPassword = false;
        }
        const editedDuringSave = (tab.editVersion ?? 0) !== versionAtSaveStart;
        tab.isModified = editedDuringSave;
        tab.mtime = saveRes.mtime;
        tab.mtimeNanos = saveRes.mtime_nanos ?? 0;
        tab.fileSize = saveRes.file_size ?? 0;
        if (!editedDuringSave) {
          tab.metadata = saveMeta;
        }
        this.deletedNotifiedPaths.delete(targetPath.toLowerCase());
        if (!this.lockScreen?.isLocked()) {
          const targetEd = this.editorForTab(tab.id);
          if (targetEd) {
            targetEd.setReadOnly(this.isTabReadOnly(tab));
          }
        }
        this.renderTabs();
        this.renderRightPaneHeader();
        this.updateWindowTitle();
        this.updateStatusBar();
        await this.recordRecentFile(targetPath);
        await this.syncSessionFiles();

        if (saveRes.backup_error) {
          this.toast.show(
            `Saved, but backup failed: ${saveRes.backup_error}`,
            "warning",
            5500
          );
        } else if (usedAutoMaster && (isFirstSave || convertingUnenc)) {
          this.toast.show("Saved, using master password", "success");
        } else if (convertingUnenc) {
          this.toast.show("File encrypted and saved as .sifr", "success");
        }
        return true;
      } catch (err) {
        await showMessageDialog(
          "Error",
          `Could not save file '${basename(targetPath)}':\n${String(err)}`
        );
        return false;
      }
    } finally {
      this.savingTabs.delete(tab.id);
    }
  }

  public async saveAll(): Promise<void> {
    let saved = 0;
    let skipped = 0;
    for (const tab of [...this.tabs]) {
      if (!tab.isModified) continue;
      if (!tab.filePath) {
        this.activateTab(tab.id);
      }
      const ok = await this.saveTab(tab, false);
      if (ok) saved++;
      else skipped++;
    }
    if (saved > 0 && skipped > 0) {
      this.toast.show(
        `Saved ${saved} file(s) (${skipped} skipped).`,
        "info",
        3800
      );
    } else if (saved > 0) {
      this.toast.show(`Saved ${saved} file(s).`, "success");
    } else if (skipped > 0) {
      this.toast.show(
        `No files saved (${skipped} skipped).`,
        "warning",
        3800
      );
    } else {
      this.toast.show("All open files are already saved.", "info", 2400);
    }
  }

  public async saveAndExit(): Promise<void> {
    for (const tab of [...this.tabs]) {
      if (tab.isModified) {
        this.activateTab(tab.id);
        const ok = await this.saveTab(tab, false);
        if (!ok) return;
      }
    }
    await this.requestAppExit();
  }

  private async recordRecentFile(filePath: string): Promise<void> {
    const limit = Math.max(1, this.settings.recent_files_limit || 20);
    const list = (this.settings.recent_files || []).filter(
      (p) => p.toLowerCase() !== filePath.toLowerCase()
    );
    list.unshift(filePath);
    this.settings.recent_files = list.slice(0, limit);
    await invoke("cmd_save_settings", { newSettings: this.settings });
  }

  private async openMoreRecentFiles(): Promise<void> {
    const limit = Math.max(1, this.settings.recent_files_limit || 20);
    const list = (this.settings.recent_files || []).slice(0, limit);
    const res = await showRecentFilesDialog(list);
    if (res.removedMissing.size > 0) {
      this.settings.recent_files = (this.settings.recent_files || []).filter(
        (p) => !res.removedMissing.has(p.toLowerCase())
      );
      await invoke("cmd_save_settings", { newSettings: this.settings });
    }
    if (res.selectedFile) {
      await this.openFilePath(res.selectedFile);
    }
  }

  private collectSessionFiles(): {
    openFiles: string[];
    activeFile: string | null;
  } {
    const seen = new Set<string>();
    const openFiles: string[] = [];
    for (const tab of this.tabs) {
      if (tab.filePath && !seen.has(tab.filePath.toLowerCase())) {
        seen.add(tab.filePath.toLowerCase());
        openFiles.push(tab.filePath);
      }
    }
    const cur = this.activeTab();
    return { openFiles, activeFile: cur?.filePath ?? null };
  }

  private async syncSessionFiles(): Promise<void> {
    if (this.isRestoringSession || this.lockScreen?.isLocked()) return;
    let nextOpen: string[] = [];
    let nextActive: string | null = null;
    if (this.settings.reload_files_on_startup) {
      const collected = this.collectSessionFiles();
      nextOpen = collected.openFiles;
      nextActive = collected.activeFile;
    }
    const prevOpen = this.settings.last_open_files || [];
    const prevActive = this.settings.last_active_file ?? null;
    const sameList =
      prevOpen.length === nextOpen.length &&
      prevOpen.every((p, i) => p === nextOpen[i]);
    if (sameList && prevActive === nextActive) return;

    this.settings.last_open_files = nextOpen;
    this.settings.last_active_file = nextActive;
    try {
      await invoke("cmd_save_settings", { newSettings: this.settings });
    } catch {
      // ignore transient save errors during tab changes
    }
  }

  private async persistSessionOnClose(): Promise<void> {
    if (window.innerWidth >= 640 && window.innerHeight >= 420) {
      this.settings.window_width = Math.min(3840, Math.round(window.innerWidth));
      this.settings.window_height = Math.min(2160, Math.round(window.innerHeight));
    }
    if (this.settings.reload_files_on_startup) {
      const { openFiles, activeFile } = this.collectSessionFiles();
      this.settings.last_open_files = openFiles;
      this.settings.last_active_file = activeFile;
    } else {
      this.settings.last_open_files = [];
      this.settings.last_active_file = null;
    }
    await invoke("cmd_save_settings", { newSettings: this.settings });
  }

  private async requestAppExit(): Promise<void> {
    if (this.lockScreen?.isLocked()) {
      const hasUnsaved = this.tabs.some((t) => t.isModified);
      if (hasUnsaved) {
        this.lockScreen.showNotice(
          "Unlock Sifreli Edit first to save or discard unsaved changes."
        );
        return;
      }
      this.isClosingConfirmed = true;
      await invoke("cmd_exit_app");
      return;
    }
    for (const tab of [...this.tabs]) {
      if (tab.isModified) {
        this.activateTab(tab.id);
        const choice = await showUnsavedDialog(this.tabName(tab));
        if (choice === "cancel") return;
        if (choice === "save") {
          const ok = await this.saveTab(tab, false);
          if (!ok) return;
        }
      }
    }
    await this.persistSessionOnClose();
    this.isClosingConfirmed = true;
    await invoke("cmd_exit_app");
  }

  // ---------------------------------------------------------------------------
  // Custom HTML Menu Bar (Phase 2: File menu complete; other menus expand in Phases 3–4)
  // ---------------------------------------------------------------------------

  private closeAllMenus(): void {
    this.openMenuId = null;
    this.closeContextMenu();
    this.menubarEl
      .querySelectorAll(".menu-top.open")
      .forEach((el) => el.classList.remove("open"));
  }

  private positionSubMenu(sub: HTMLElement, drop: HTMLElement): void {
    // Reset inline positioning before measuring natural geometry
    drop.style.top = "-4px";
    drop.style.maxWidth = "";
    drop.style.maxHeight = "";

    const margin = 8;
    const topMin = 34; // below menubar
    const subRect = sub.getBoundingClientRect();
    const availW = Math.max(
      200,
      Math.floor(window.innerWidth - subRect.right - margin)
    );
    drop.style.maxWidth = `${Math.min(480, availW)}px`;

    const maxH = Math.max(120, Math.floor(window.innerHeight - topMin - margin));
    drop.style.maxHeight = `${maxH}px`;

    const dropRect = drop.getBoundingClientRect();
    if (dropRect.bottom > window.innerHeight - margin) {
      const overflow = dropRect.bottom - (window.innerHeight - margin);
      const minTopRel = topMin - subRect.top;
      const desiredTopRel = Math.max(minTopRel, -4 - overflow);
      drop.style.top = `${Math.round(desiredTopRel)}px`;
    }
  }

  private buildMenuBar(): void {
    this.menubarEl.innerHTML = "";

    const fileTop = document.createElement("div");
    fileTop.className = "menu-top";
    const fileBtn = document.createElement("button");
    fileBtn.type = "button";
    fileBtn.className = "menu-trigger";
    fileBtn.textContent = "File";
    const fileDrop = document.createElement("div");
    fileDrop.className = "menu-dropdown";

    const rebuildFileDrop = () => {
      fileDrop.innerHTML = "";
      const addItem = (
        label: string,
        shortcut: string,
        onClick: () => void,
        disabled = false
      ) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "menu-item";
        b.disabled = disabled;
        b.innerHTML = `<span>${label}</span><span class="menu-shortcut">${shortcut}</span>`;
        b.addEventListener("click", () => {
          this.closeAllMenus();
          onClick();
        });
        fileDrop.appendChild(b);
      };
      const addSep = () => {
        const s = document.createElement("div");
        s.className = "menu-sep";
        fileDrop.appendChild(s);
      };

      addItem("New", "Ctrl+N", () => this.newTab());
      addItem("Open...", "Ctrl+O", () => void this.openFilePicker());
      addItem(
        "Reopen Closed Tab",
        "Ctrl+Shift+T",
        () => void this.reopenClosedTab(),
        this.closedTabHistory.length === 0
      );
      addItem("Close", "Ctrl+W", () => {
        const cur = this.activeTab();
        if (cur) void this.closeTab(cur.id);
      });
      addItem("Close All", "", () => void this.closeAllTabs());
      addSep();
      addItem("Save", "Ctrl+S", () => {
        const cur = this.activeTab();
        if (cur) void this.saveTab(cur, false);
      });
      addItem("Save All", "Ctrl+Alt+S", () => void this.saveAll());
      addItem("Save As...", "Ctrl+Shift+S", () => {
        const cur = this.activeTab();
        if (cur) void this.saveTab(cur, true);
      });
      const activeForFile = this.activeTab();
      const canChangePwd = Boolean(
        activeForFile &&
          activeForFile.filePath &&
          activeForFile.isEncrypted &&
          !this.isTabReadOnly(activeForFile)
      );
      addItem(
        "Change Encryption Password...",
        "",
        () => {
          if (activeForFile) void this.changeFileEncryptionPassword(activeForFile);
        },
        !canChangePwd
      );
      addSep();
      addItem("File Info...", "", () => void this.openFileInfo());
      addSep();
      addItem("Print...", "Ctrl+P", () => void this.printActiveTab());
      addSep();

      // Recent Files submenu
      const recentSub = document.createElement("div");
      recentSub.className = "menu-sub";
      const recentTrigger = document.createElement("button");
      recentTrigger.type = "button";
      recentTrigger.className = "menu-item";
      recentTrigger.innerHTML = `<span>Recent Files</span><span class="menu-shortcut">▸</span>`;
      const recentDrop = document.createElement("div");
      recentDrop.className = "menu-dropdown menu-recent";

      const limit = Math.max(1, this.settings.recent_files_limit || 20);
      const allRecent = (this.settings.recent_files || []).slice(0, limit);
      // Dynamically fit inline recent-file rows to the current window height so
      // Clear Recent Files List and More Recent Files... always remain visible.
      const usableHeight = Math.max(72, window.innerHeight - 116);
      const maxVisibleRecent = Math.max(3, Math.floor(usableHeight / 24));
      const visibleRecent = allRecent.slice(0, maxVisibleRecent);
      const keys = "1234567890abcdefghijklmnopqrstuvwxyz";
      if (visibleRecent.length === 0) {
        const empty = document.createElement("button");
        empty.type = "button";
        empty.className = "menu-item";
        empty.disabled = true;
        empty.textContent = "(Empty)";
        recentDrop.appendChild(empty);
      } else {
        visibleRecent.forEach((p, idx) => {
          const prefix = idx < keys.length ? `${keys[idx]} ` : "";
          const b = document.createElement("button");
          b.type = "button";
          b.className = "menu-item";
          b.title = p;
          const span = document.createElement("span");
          span.className = "menu-sub-item-path";
          span.textContent = `${prefix}${p}`;
          b.appendChild(span);
          b.addEventListener("click", () => {
            this.closeAllMenus();
            void this.openFilePath(p);
          });
          recentDrop.appendChild(b);
        });
      }

      const rSep = document.createElement("div");
      rSep.className = "menu-sep";
      recentDrop.appendChild(rSep);

      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "menu-item";
      clearBtn.disabled = allRecent.length === 0;
      clearBtn.textContent = "Clear Recent Files List";
      clearBtn.addEventListener("click", async () => {
        this.closeAllMenus();
        this.settings.recent_files = [];
        await invoke("cmd_save_settings", { newSettings: this.settings });
      });
      recentDrop.appendChild(clearBtn);

      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "menu-item";
      moreBtn.disabled = allRecent.length === 0;
      moreBtn.textContent =
        allRecent.length > visibleRecent.length
          ? `More Recent Files... (${allRecent.length} total)`
          : "More Recent Files...";
      moreBtn.addEventListener("click", () => {
        this.closeAllMenus();
        void this.openMoreRecentFiles();
      });
      recentDrop.appendChild(moreBtn);

      recentSub.addEventListener("mouseenter", () =>
        this.positionSubMenu(recentSub, recentDrop)
      );
      recentSub.appendChild(recentTrigger);
      recentSub.appendChild(recentDrop);
      fileDrop.appendChild(recentSub);

      addSep();
      addItem("Save & Exit", "", () => void this.saveAndExit());
      addItem("Exit", "Alt+F4", () => void this.requestAppExit());
    };

    const openFileMenu = () => {
      this.closeAllMenus();
      rebuildFileDrop();
      fileTop.classList.add("open");
      this.openMenuId = "file";
    };

    fileBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.openMenuId === "file") {
        this.closeAllMenus();
      } else {
        openFileMenu();
      }
    });

    fileBtn.addEventListener("mouseenter", () => {
      if (this.openMenuId !== null && this.openMenuId !== "file") {
        openFileMenu();
      }
    });

    fileTop.appendChild(fileBtn);
    fileTop.appendChild(fileDrop);
    this.menubarEl.appendChild(fileTop);

    // Helper to add a top-level menu
    const addTopMenu = (
      id: string,
      label: string,
      rebuild: (drop: HTMLDivElement) => void
    ) => {
      const top = document.createElement("div");
      top.className = "menu-top";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "menu-trigger";
      btn.textContent = label;
      const drop = document.createElement("div");
      drop.className = "menu-dropdown";

      const openThisMenu = () => {
        this.closeAllMenus();
        rebuild(drop);
        top.classList.add("open");
        this.openMenuId = id;
      };

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.openMenuId === id) {
          this.closeAllMenus();
        } else {
          openThisMenu();
        }
      });

      btn.addEventListener("mouseenter", () => {
        if (this.openMenuId !== null && this.openMenuId !== id) {
          openThisMenu();
        }
      });

      top.appendChild(btn);
      top.appendChild(drop);
      this.menubarEl.appendChild(top);
    };

    const addMenuItem = (
      parent: HTMLElement,
      label: string,
      shortcut: string,
      onClick: () => void,
      disabled = false,
      checked = false
    ) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "menu-item";
      b.disabled = disabled;
      const left = document.createElement("span");
      if (checked) {
        const chk = document.createElement("span");
        chk.className = "menu-check";
        chk.textContent = "✓";
        left.appendChild(chk);
      }
      left.appendChild(document.createTextNode(label));
      const right = document.createElement("span");
      right.className = "menu-shortcut";
      right.textContent = shortcut;
      b.append(left, right);
      b.addEventListener("click", () => {
        this.closeAllMenus();
        onClick();
      });
      parent.appendChild(b);
    };

    const addMenuSep = (parent: HTMLElement) => {
      const s = document.createElement("div");
      s.className = "menu-sep";
      parent.appendChild(s);
    };

    const addSubMenu = (
      parent: HTMLElement,
      label: string,
      populate: (subDrop: HTMLDivElement) => void
    ) => {
      const sub = document.createElement("div");
      sub.className = "menu-sub";
      const trig = document.createElement("button");
      trig.type = "button";
      trig.className = "menu-item";
      trig.innerHTML = `<span>${label}</span><span class="menu-shortcut">▸</span>`;
      const subDrop = document.createElement("div");
      subDrop.className = "menu-dropdown";
      populate(subDrop);
      sub.addEventListener("mouseenter", () =>
        this.positionSubMenu(sub, subDrop)
      );
      sub.append(trig, subDrop);
      parent.appendChild(sub);
    };

    // --- Edit menu ---
    addTopMenu("edit", "Edit", (drop) => {
      drop.innerHTML = "";
      addMenuItem(drop, "Undo", "Ctrl+Z", () => this.editor.undo());
      addMenuItem(drop, "Redo", "Ctrl+Y", () => this.editor.redo());
      addMenuSep(drop);
      addMenuItem(drop, "Cut", "Ctrl+X", () => void this.editor.cut());
      addMenuItem(drop, "Copy", "Ctrl+C", () => void this.editor.copy());
      addMenuItem(drop, "Paste", "Ctrl+V", () => void this.editor.paste());
      addMenuSep(drop);
      addMenuItem(drop, "Select All", "Ctrl+A", () => this.editor.selectAll());
      addMenuSep(drop);

      const readOnly = this.editor.isReadOnly();
      addSubMenu(drop, "Line Operations", (sub) => {
        addMenuItem(
          sub,
          "Duplicate Current Line",
          "Ctrl+D",
          () => this.editor.duplicateCurrentLine(),
          readOnly
        );
        addMenuItem(
          sub,
          "Delete Current Line",
          "Alt+D",
          () => this.editor.deleteCurrentLine(),
          readOnly
        );
        addMenuItem(
          sub,
          "Move Up Current Line",
          "Ctrl+Shift+Up",
          () => this.editor.moveLineUp(),
          readOnly
        );
        addMenuItem(
          sub,
          "Move Down Current Line",
          "Ctrl+Shift+Down",
          () => this.editor.moveLineDown(),
          readOnly
        );
        addMenuSep(sub);
        addMenuItem(
          sub,
          "Sort Lines Ascending (A–Z)",
          "",
          () => this.editor.sortLines(false),
          readOnly
        );
        addMenuItem(
          sub,
          "Sort Lines Descending (Z–A)",
          "",
          () => this.editor.sortLines(true),
          readOnly
        );
        addMenuSep(sub);
        addMenuItem(
          sub,
          "Remove Duplicate Lines",
          "",
          () => this.editor.removeDuplicateLines(),
          readOnly
        );
        addMenuItem(
          sub,
          "Remove Empty Lines",
          "",
          () => this.editor.removeEmptyLines(),
          readOnly
        );
        addMenuItem(
          sub,
          "Trim Trailing Spaces",
          "",
          () => this.editor.trimTrailingWhitespace(),
          readOnly
        );
      });

      addSubMenu(drop, "Convert", (sub) => {
        addMenuItem(sub, "Upper Case", "Ctrl+U", () =>
          this.editor.convertSelection("upper")
        );
        addMenuItem(sub, "Lower Case", "Ctrl+L", () =>
          this.editor.convertSelection("lower")
        );
        addMenuItem(sub, "Invert Case", "Ctrl+K", () =>
          this.editor.convertSelection("invert")
        );
        addMenuItem(sub, "Capitalize", "Alt+U", () =>
          this.editor.convertSelection("capitalize")
        );
      });

      addSubMenu(drop, "Insert", (sub) => {
        addMenuItem(sub, "Date", "", () => void this.insertToken("date"), readOnly);
        addMenuItem(
          sub,
          "Date Long",
          "",
          () => void this.insertToken("date_long"),
          readOnly
        );
        addMenuItem(sub, "Time", "", () => void this.insertToken("time"), readOnly);
        addMenuItem(
          sub,
          "Time Long",
          "",
          () => void this.insertToken("time_long"),
          readOnly
        );
        addMenuItem(
          sub,
          "Full Date / Time",
          "",
          () => void this.insertToken("date_time_full"),
          readOnly
        );
        addMenuSep(sub);
        addMenuItem(
          sub,
          "Filename",
          "",
          () => void this.insertToken("filename"),
          readOnly
        );
        addMenuItem(
          sub,
          "Filepath",
          "",
          () => void this.insertToken("filepath"),
          readOnly
        );
        addMenuSep(sub);
        addMenuItem(sub, "GUID", "", () => void this.insertToken("guid"), readOnly);
        addMenuItem(
          sub,
          "Password",
          "Ctrl+Shift+P",
          () => void this.insertToken("password"),
          readOnly
        );
      });

      addMenuSep(drop);
      addMenuItem(
        drop,
        "Generate Password...",
        "Ctrl+Alt+P",
        () => void this.openGeneratePassword(),
        readOnly
      );
      addMenuItem(drop, "Character Count...", "", () =>
        void this.showCharacterCount()
      );
      addMenuSep(drop);
      const curForRo = this.activeTab();
      const isCurArch = this.isArchivedTab(curForRo);
      addMenuItem(
        drop,
        "Read-Only",
        "",
        () => {
          if (curForRo) void this.toggleTabReadOnly(curForRo);
        },
        !curForRo || isCurArch,
        Boolean(curForRo && (isCurArch || curForRo.readOnly))
      );
    });

    // --- Search menu ---
    addTopMenu("search", "Search", (drop) => {
      drop.innerHTML = "";
      addMenuItem(drop, "Find...", "Ctrl+F", () =>
        this.showFindDialog(false)
      );
      addMenuItem(drop, "Replace...", "Ctrl+H", () =>
        this.showFindDialog(true)
      );
      addMenuItem(drop, "Find Next", "F3", () =>
        this.findNextOrPrompt(false)
      );
      addMenuItem(drop, "Find Previous", "Shift+F3", () =>
        this.findNextOrPrompt(true)
      );
      addMenuItem(drop, "Find Next Word", "Ctrl+F3", () =>
        this.findWordUnderCursor(false)
      );
      addMenuItem(drop, "Find Previous Word", "Ctrl+Shift+F3", () =>
        this.findWordUnderCursor(true)
      );
      addMenuItem(drop, "Find in Files...", "Ctrl+Shift+F", () =>
        this.showFindInFiles()
      );
      addMenuSep(drop);
      addMenuItem(drop, "Go to Line...", "Ctrl+G", () =>
        void this.showGoToLine()
      );
      addMenuSep(drop);
      addSubMenu(drop, "Markers", (sub) => {
        addMenuItem(sub, "Toggle Marker", "Ctrl+F2", () =>
          this.editor.toggleMarker()
        );
        addMenuItem(sub, "Clear All Markers", "Ctrl+Shift+F2", () =>
          this.editor.clearAllMarkers()
        );
        addMenuItem(sub, "Invert Markers", "", () =>
          this.editor.invertMarkers()
        );
        addMenuSep(sub);
        addMenuItem(sub, "Next Marker", "F2", () => this.nextMarker());
        addMenuItem(sub, "Previous Marker", "Shift+F2", () =>
          this.previousMarker()
        );
        addMenuSep(sub);
        addMenuItem(sub, "Marker List...", "Alt+F2", () =>
          void this.showMarkerList()
        );
      });
    });

    // --- View menu ---
    addTopMenu("view", "View", (drop) => {
      drop.innerHTML = "";
      addMenuItem(
        drop,
        "Line Number",
        "Ctrl+Shift+L",
        () => void this.toggleLineNumbers(),
        false,
        Boolean(this.settings.show_line_numbers)
      );
      const mono = this.isCurrentFontMonospace();
      addMenuItem(
        drop,
        "Ruler",
        "Alt+Shift+R",
        () => void this.toggleRuler(),
        !mono,
        mono && Boolean(this.settings.show_ruler)
      );
      addMenuItem(
        drop,
        "Cursor Indicator",
        "Alt+Shift+C",
        () => void this.toggleCursorIndicator(),
        false,
        Boolean(this.settings.show_cursor_indicator)
      );
      addMenuItem(
        drop,
        "Word Wrap",
        "Alt+Z",
        () => this.toggleWordWrap(),
        false,
        Boolean(this.activeTab()?.wordWrap)
      );
      addMenuItem(
        drop,
        "Show Whitespace",
        "",
        () => void this.toggleShowWhitespace(),
        false,
        Boolean(this.settings.show_whitespace)
      );
      addMenuSep(drop);

      addSubMenu(drop, "Editor Font", (sub) => {
        EDITOR_FONT_PRESETS.forEach(([fam, pt], idx) => {
          addMenuItem(
            sub,
            `${fam} (${pt} pt)`,
            "",
            () => void this.selectFontPreset(idx),
            false,
            this.settings.editor_font_preset === idx
          );
        });
      });

      addMenuItem(drop, "Larger Font Size", "Ctrl++", () =>
        void this.adjustZoom(1)
      );
      addMenuItem(drop, "Smaller Font Size", "Ctrl+-", () =>
        void this.adjustZoom(-1)
      );
      addMenuItem(drop, "Reset Zoom to 100%", "Ctrl+0", () =>
        void this.resetZoom()
      );
      addMenuSep(drop);

      addMenuItem(
        drop,
        "Zoom with Ctrl+Wheel",
        "",
        () => void this.toggleWheelZoom(),
        false,
        Boolean(this.settings.zoom_with_ctrl_wheel)
      );
      addMenuItem(
        drop,
        "Individual Zoom Factor for Each Window",
        "",
        () => void this.toggleIndividualZoom(),
        false,
        Boolean(this.settings.individual_zoom_per_tab)
      );
    });

    // --- Tools menu ---
    addTopMenu("tools", "Tools", (drop) => {
      drop.innerHTML = "";
      addMenuItem(drop, "Settings...", "Ctrl+,", () => void this.openSettings());
      addMenuSep(drop);
      const hasTab = Boolean(this.activeTab());
      const isAlreadyArchived = this.isArchivedTab(this.activeTab());
      addMenuItem(
        drop,
        "Archive File",
        "",
        () => void this.archiveActiveFile(),
        !hasTab || isAlreadyArchived
      );
      if (isAlreadyArchived) {
        addMenuItem(
          drop,
          "Unarchive File",
          "",
          () => void this.unarchiveActiveTab()
        );
      }
      addMenuItem(drop, "Search Archive...", "", () => void this.searchArchive());
      addMenuItem(
        drop,
        "View Archived Files...",
        "",
        () => void this.viewArchivedFiles()
      );
      addMenuSep(drop);
      const canLock = Boolean(
        this.settings.master_password_enabled &&
          this.settings.master_password_verifier
      );
      addMenuItem(
        drop,
        "Lock Editor",
        "Ctrl+Alt+L",
        () => void this.lockEditor(),
        !canLock
      );
    });

    // --- Window menu ---
    addTopMenu("window", "Window", (drop) => {
      drop.innerHTML = "";
      addSubMenu(drop, "Sort By", (sub) => {
        addMenuItem(sub, "Name", "", () => this.sortTabs("name"));
        addMenuItem(sub, "Path", "", () => this.sortTabs("path"));
        addMenuItem(sub, "Type", "", () => this.sortTabs("type"));
        addMenuItem(sub, "Content Length", "", () => this.sortTabs("length"));
        addMenuItem(sub, "Last modified", "", () => this.sortTabs("modified"));
      });
      addMenuItem(drop, "Windows...", "", () => void this.openWindowsDialog());
      addMenuItem(
        drop,
        "Split View",
        "Ctrl+\\",
        () => this.toggleSplitView(),
        !this.splitActive && this.tabs.length < 2,
        this.splitActive
      );
      addMenuItem(
        drop,
        "Next Tab",
        "Ctrl+Tab",
        () => this.cycleTab(1),
        this.tabs.length <= 1
      );
      addMenuItem(
        drop,
        "Previous Tab",
        "Ctrl+Shift+Tab",
        () => this.cycleTab(-1),
        this.tabs.length <= 1
      );
      addMenuItem(
        drop,
        "Always on Top",
        "",
        () => void this.toggleAlwaysOnTop(),
        false,
        this.alwaysOnTop
      );
      addMenuSep(drop);
      this.tabs.forEach((tab, idx) => {
        const dirty = tab.isModified ? "*" : "";
        const label = `${idx + 1}: ${this.tabName(tab)}${dirty}`;
        addMenuItem(
          drop,
          label,
          "",
          () => this.activateTab(tab.id),
          false,
          tab.id === this.activeTabId
        );
      });
    });

    // --- Help menu ---
    addTopMenu("help", "Help", (drop) => {
      drop.innerHTML = "";
      addMenuItem(drop, "Online User Manual", "F1", () =>
        void invoke("cmd_open_help_link", { target: "manual" })
      );
      addMenuItem(drop, "Keyboard Map", "", () => this.openKeyboardMapTab());
      addMenuSep(drop);
      addMenuItem(drop, "Check Latest Version", "", () =>
        void invoke("cmd_open_help_link", { target: "website" })
      );
      addMenuItem(drop, "About Sifreli...", "", () => void showAboutDialog());
    });

    document.addEventListener("click", () => this.closeAllMenus());
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && (this.openMenuId || this.activeContextMenu)) {
        e.preventDefault();
        this.closeAllMenus();
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Phase 3: Edit, Search, Markers & Window Manager Actions
  // ---------------------------------------------------------------------------

  private async insertToken(
    kind:
      | "date"
      | "date_long"
      | "time"
      | "time_long"
      | "date_time_full"
      | "filename"
      | "filepath"
      | "guid"
      | "password"
  ): Promise<void> {
    const tab = this.activeTab();
    if (!tab || this.editor.isReadOnly()) return;
    let text = "";
    if (kind === "filename") {
      text = this.tabName(tab);
    } else if (kind === "filepath") {
      text = tab.filePath ?? this.tabName(tab);
    } else if (kind === "password") {
      text = generateQuickPassword(this.settings.quick_password_length || 20);
    } else if (kind === "guid") {
      if (typeof crypto.randomUUID === "function") {
        text = crypto.randomUUID();
      } else {
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
        text = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      }
    } else {
      text = await invoke<string>("cmd_format_now", { kind });
    }
    if (text) {
      this.editor.insertTextAtCursors(text);
    }
  }

  private async checkExternalFileChange(
    tab: TabDoc,
    fromSave = false
  ): Promise<"unchanged" | "reloaded" | "keep" | "cancelled" | "missing"> {
    if (
      this.checkingExternalChange ||
      this.isRestoringSession ||
      this.lockScreen?.isLocked() ||
      !tab.filePath ||
      tab.mtime <= 0
    ) {
      return "unchanged";
    }
    if (!fromSave && document.querySelector(".modal-backdrop")) {
      return "unchanged";
    }
    this.checkingExternalChange = true;
    try {
      const diskStamp = await invoke<FileStamp | null>("cmd_check_file_mtime", {
        path: tab.filePath,
      });
      if (diskStamp === null) {
        const key = tab.filePath.toLowerCase();
        if (!this.deletedNotifiedPaths.has(key)) {
          this.deletedNotifiedPaths.add(key);
          this.markTabDirty(tab);
          this.toast.show(
            `'${this.tabName(tab)}' was removed or moved on disk. Save to recreate it.`,
            "warning",
            5200
          );
        }
        return "missing";
      }

      this.deletedNotifiedPaths.delete(tab.filePath.toLowerCase());
      if (
        diskStamp.mtime_secs === tab.mtime &&
        diskStamp.mtime_nanos === (tab.mtimeNanos ?? 0) &&
        diskStamp.size === (tab.fileSize ?? 0)
      ) {
        return "unchanged";
      }

      const choice = await showExternalChangeDialog(
        this.tabName(tab),
        tab.isModified,
        fromSave
      );
      if (choice === "reload") {
        const ok = await this.reloadTabFromDisk(tab);
        return ok ? "reloaded" : "cancelled";
      }
      if (choice === "cancel") {
        return "cancelled";
      }
      tab.mtime = diskStamp.mtime_secs;
      tab.mtimeNanos = diskStamp.mtime_nanos;
      tab.fileSize = diskStamp.size;
      if (!fromSave) {
        this.markTabDirty(tab);
      }
      return "keep";
    } catch {
      return "unchanged";
    } finally {
      this.checkingExternalChange = false;
    }
  }

  private async reloadTabFromDisk(tab: TabDoc): Promise<boolean> {
    if (!tab.filePath) return false;
    const filePath = tab.filePath;
    let resp = await invoke<OpenFileResponse>("cmd_open_file", {
      tabId: tab.id,
      path: filePath,
      password: null,
      useSessionPassword: true,
    });

    let masterFailed = false;
    while (resp.status === "need_password" || resp.status === "wrong_password") {
      if (resp.status === "need_password") {
        masterFailed = resp.master_failed;
      } else {
        await showMessageDialog(
          "Decryption Failed",
          `Could not decrypt '${basename(filePath)}'.\n\nThe password is incorrect or the file has been tampered with.`
        );
      }
      const prompt = masterFailed
        ? `The Master Password could not decrypt '${basename(filePath)}'.\nEnter the file's password to reload:`
        : `Enter the password to reload '${basename(filePath)}':`;
      const dlg = await showPasswordDialog({
        title: "Enter Password",
        prompt,
        confirm: false,
        allowUseMaster: false,
      });
      if (!dlg.accepted) return false;

      resp = await invoke<OpenFileResponse>("cmd_open_file", {
        tabId: tab.id,
        path: filePath,
        password: dlg.password,
        useSessionPassword: false,
      });
    }

    if (resp.status !== "ok") {
      const msg =
        resp.status === "corrupted" || resp.status === "error"
          ? resp.message
          : "Could not reload file.";
      await showMessageDialog(
        "Reload Failed",
        `Could not reload '${basename(filePath)}':\n${msg}`
      );
      return false;
    }

    const prevEd = this.editorForTab(tab.id);
    const prevScrollTop = prevEd
      ? prevEd.view.scrollDOM.scrollTop
      : (tab.scrollTop ?? 0);
    const prevScrollLeft = prevEd
      ? prevEd.view.scrollDOM.scrollLeft
      : (tab.scrollLeft ?? 0);
    const prevLine = prevEd
      ? prevEd.getCurrentLineNumber()
      : tab.editorState.doc.lineAt(tab.editorState.selection.main.head).number;

    tab.isEncrypted = resp.is_encrypted;
    tab.usedMasterPassword = resp.used_master;
    tab.isModified = false;
    tab.editVersion = 0;
    tab.mtime = resp.mtime;
    tab.mtimeNanos = resp.mtime_nanos ?? 0;
    tab.fileSize = resp.file_size ?? 0;
    tab.encoding = resp.is_encrypted ? "utf8" : (resp.encoding ?? "utf8");
    tab.metadata = resp.metadata ?? emptyFileMetadata();
    tab.wordWrap = Boolean(tab.metadata.word_wrap);
    tab.readOnly =
      Boolean(tab.metadata.read_only) ||
      this.isPathInReadOnlySettings(resp.path);
    tab.lineEnding = resp.content.includes("\r\n")
      ? "CRLF"
      : resp.content.includes("\n")
        ? "LF"
        : "CRLF";
    const effectiveReadOnly = this.isTabReadOnly(tab);
    tab.editorState = this.editor.createState(
      resp.content,
      effectiveReadOnly,
      tab.wordWrap
    );
    tab.scrollTop = prevScrollTop;
    tab.scrollLeft = prevScrollLeft;

    if (!this.lockScreen?.isLocked()) {
      const targetEd = this.editorForTab(tab.id);
      if (targetEd) {
        this.suppressingDirty = true;
        targetEd.setState(tab.editorState, effectiveReadOnly, tab.wordWrap);
        const clampedLine = Math.max(1, Math.min(prevLine, targetEd.getLineCount()));
        if (clampedLine > 1) {
          targetEd.jumpToLocation(clampedLine, 0, 0);
        }
        this.suppressingDirty = false;
        this.restoreTabScroll(tab, targetEd);
      }
    }
    this.renderTabs();
    this.scrollActiveTabIntoView();
    this.renderRightPaneHeader();
    this.updateWindowTitle();
    this.updateStatusBar();
    this.toast.show(`Reloaded '${basename(filePath)}' from disk.`, "info", 2600);
    return true;
  }

  private async changeFileEncryptionPassword(tab: TabDoc): Promise<void> {
    if (
      !tab.filePath ||
      !tab.isEncrypted ||
      this.isTabReadOnly(tab) ||
      this.savingTabs.has(tab.id)
    ) {
      return;
    }
    this.savingTabs.add(tab.id);
    try {
      this.saveActiveStateToTab();

      const dlg = await showPasswordDialog({
        title: "Change Encryption Password",
        prompt: `Enter and confirm a new password for '${basename(tab.filePath)}':`,
        confirm: true,
        allowUseMaster: this.masterUnlocked,
      });
      if (!dlg.accepted) return;

      this.saveActiveStateToTab();
      const versionAtSaveStart = tab.editVersion ?? 0;
      const rawContent = this.getTabText(tab);
      const content = this.formatContentWithEol(rawContent, tab.lineEnding ?? "CRLF");
      const saveMeta = {
        ...tab.metadata,
        word_wrap: Boolean(tab.wordWrap),
        read_only: Boolean(tab.readOnly),
      };

      try {
        const saveRes = await invoke<SaveFileResponse>("cmd_save_file", {
          tabId: tab.id,
          path: tab.filePath,
          content,
          encrypted: true,
          password: dlg.useMaster ? null : dlg.password,
          useMaster: dlg.useMaster,
          useSessionPassword: false,
          metadata: saveMeta,
          encoding: null,
        });
        tab.usedMasterPassword = dlg.useMaster;
        const editedDuringSave = (tab.editVersion ?? 0) !== versionAtSaveStart;
        tab.isModified = editedDuringSave;
        tab.mtime = saveRes.mtime;
        tab.mtimeNanos = saveRes.mtime_nanos ?? 0;
        tab.fileSize = saveRes.file_size ?? 0;
        if (!editedDuringSave) {
          tab.metadata = saveMeta;
        }
        this.renderTabs();
        this.renderRightPaneHeader();
        this.updateWindowTitle();
        this.updateStatusBar();

        if (saveRes.backup_error) {
          this.toast.show(
            `Password changed, but backup failed: ${saveRes.backup_error}`,
            "warning",
            5500
          );
        } else {
          this.toast.show(
            dlg.useMaster
              ? `Re-encrypted '${basename(tab.filePath)}' with Master Password.`
              : `Encryption password updated for '${basename(tab.filePath)}'.`,
            "success",
            3600
          );
        }
      } catch (err) {
        await showMessageDialog(
          "Change Encryption Password",
          `Could not re-encrypt '${basename(tab.filePath)}':\n${String(err)}`
        );
      }
    } finally {
      this.savingTabs.delete(tab.id);
    }
  }

  private async openFileInfo(): Promise<void> {
    const tab = this.activeTab();
    if (!tab) return;
    const updated = await showFileInfoDialog({
      fileName: this.tabName(tab),
      filePath: tab.filePath,
      isEncrypted: tab.isEncrypted,
      metadata: tab.metadata,
    });
    if (!updated) return;
    const prev = tab.metadata;
    const changed =
      prev.author !== updated.author ||
      prev.description !== updated.description ||
      prev.tags.length !== updated.tags.length ||
      prev.tags.some((t, i) => t !== updated.tags[i]);
    if (changed) {
      if (this.isTabReadOnly(tab)) {
        this.toast.show(
          this.isArchivedTab(tab)
            ? "Archived files are read-only. Unarchive the file to edit File Info."
            : "This tab is Read-Only. Disable Read-Only to edit File Info.",
          "info",
          3800
        );
        return;
      }
      tab.metadata = updated;
      this.markTabDirty(tab);
    }
  }

  private async openGeneratePassword(): Promise<void> {
    if (this.editor.isReadOnly()) return;
    const pwd = await showGeneratePasswordDialog();
    if (pwd) {
      this.editor.insertTextAtCursors(pwd);
      this.editor.focus();
    }
  }

  private async showCharacterCount(): Promise<void> {
    const stats = this.editor.getCharacterStats();
    const title = stats.isSelection
      ? "Character Count (Selection)"
      : "Character Count";
    const msg =
      `Unicode characters: ${stats.chars.toLocaleString()}\n` +
      `UTF-8 bytes: ${stats.utf8Bytes.toLocaleString()}\n` +
      `Words: ${stats.words.toLocaleString()}\n` +
      `Lines: ${stats.lines.toLocaleString()}`;
    await showMessageDialog(title, msg);
  }

  private showFindDialog(replaceMode: boolean): void {
    const sel = this.editor.getSelectedText();
    const query =
      sel && !sel.includes("\n") ? sel : this.lastSearchQuery;
    this.findReplacePanel.show(replaceMode, {
      query,
      replacement: this.lastSearchReplacement,
      caseSensitive: this.lastSearchCase,
      wholeWord: this.lastSearchWholeWord,
      wrap: this.lastSearchWrap,
    });
  }

  private findNextOrPrompt(backward: boolean): void {
    if (!this.lastSearchQuery) {
      this.showFindDialog(false);
      return;
    }
    this.findInCurrentTab(backward);
  }

  private findInCurrentTab(backward: boolean): boolean {
    if (!this.lastSearchQuery) return false;
    const found = this.editor.findInView(this.lastSearchQuery, {
      caseSensitive: this.lastSearchCase,
      wholeWord: this.lastSearchWholeWord,
      wrap: this.lastSearchWrap,
      backward,
    });
    if (!found) {
      this.toast.show(`"${this.lastSearchQuery}" not found.`, "info", 2400);
    }
    return found;
  }

  private findWordUnderCursor(backward: boolean): void {
    const info = this.editor.getWordUnderCursor();
    if (!info) return;
    this.lastSearchQuery = info.word;
    this.lastSearchWholeWord = true;
    this.findInCurrentTab(backward);
  }

  private replaceCurrentMatch(replacement: string): void {
    if (!this.lastSearchQuery) return;
    this.editor.replaceCurrentMatch(this.lastSearchQuery, replacement, {
      caseSensitive: this.lastSearchCase,
      wholeWord: this.lastSearchWholeWord,
      wrap: this.lastSearchWrap,
    });
  }

  private replaceAllMatches(replacement: string): void {
    if (!this.lastSearchQuery) return;
    const count = this.editor.replaceAllInCurrent(
      this.lastSearchQuery,
      replacement,
      {
        caseSensitive: this.lastSearchCase,
        wholeWord: this.lastSearchWholeWord,
      }
    );
    if (count > 0) {
      this.toast.show(`Replaced ${count} occurrence(s).`, "success", 2800);
    } else {
      this.toast.show(`"${this.lastSearchQuery}" not found.`, "info", 2400);
    }
  }

  private replaceAllInOpenFiles(replacement: string): void {
    if (!this.lastSearchQuery) return;
    let total = 0;
    let filesChanged = 0;
    for (const tab of this.tabs) {
      if (this.isTabReadOnly(tab)) continue;
      const liveEd = this.editorForTab(tab.id);
      if (liveEd) {
        const count = liveEd.replaceAllInCurrent(
          this.lastSearchQuery,
          replacement,
          {
            caseSensitive: this.lastSearchCase,
            wholeWord: this.lastSearchWholeWord,
          }
        );
        if (count > 0) {
          total += count;
          filesChanged++;
        }
      } else {
        const res = SifreliEditor.replaceAllInState(
          tab.editorState,
          this.lastSearchQuery,
          replacement,
          {
            caseSensitive: this.lastSearchCase,
            wholeWord: this.lastSearchWholeWord,
          }
        );
        if (res.count > 0) {
          tab.editorState = res.state;
          tab.editVersion = (tab.editVersion ?? 0) + 1;
          tab.isModified = true;
          total += res.count;
          filesChanged++;
        }
      }
    }
    this.renderTabs();
    this.renderRightPaneHeader();
    if (total > 0) {
      this.toast.show(
        `Replaced ${total} occurrence(s) across ${filesChanged} file(s).`,
        "success",
        3500
      );
    } else {
      this.toast.show(`"${this.lastSearchQuery}" not found.`, "info", 2400);
    }
  }

  private showFindInFiles(): void {
    const sel = this.editor.getSelectedText();
    const initial = sel && !sel.includes("\n") ? sel : this.lastSearchQuery;
    this.findInFilesPanel.show(initial);
  }

  private async showGoToLine(): Promise<void> {
    const cur = this.editor.getCurrentLineNumber();
    const max = this.editor.getLineCount();
    const target = await showGoToLineDialog(cur, max);
    if (target !== null) {
      this.editor.jumpToLocation(target, 0, 0);
    }
  }

  private nextMarker(): void {
    if (!this.editor.nextMarker()) {
      this.toast.show("No markers set in this document.", "info", 2400);
    }
  }

  private previousMarker(): void {
    if (!this.editor.previousMarker()) {
      this.toast.show("No markers set in this document.", "info", 2400);
    }
  }

  private async showMarkerList(): Promise<void> {
    const markers = this.editor.getMarkerLines();
    if (markers.length === 0) {
      this.toast.show("No markers set in this document.", "info", 2400);
      return;
    }
    const res = await showMarkerListDialog(markers);
    if (res.clearAll) {
      this.editor.clearAllMarkers();
    } else if (res.selectedLine !== null) {
      this.editor.jumpToLocation(res.selectedLine, 0, 0);
    }
  }

  private sortTabs(
    mode: "name" | "path" | "type" | "length" | "modified"
  ): void {
    if (this.tabs.length <= 1) return;
    const textLen = (t: TabDoc) => this.getTabLength(t);

    this.tabs.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      switch (mode) {
        case "name":
          return this.tabName(a)
            .toLowerCase()
            .localeCompare(this.tabName(b).toLowerCase());
        case "path": {
          const pa = a.filePath ? dirname(a.filePath).toLowerCase() : "";
          const pb = b.filePath ? dirname(b.filePath).toLowerCase() : "";
          if ((pa === "") !== (pb === "")) return pa === "" ? 1 : -1;
          return (
            pa.localeCompare(pb) ||
            this.tabName(a)
              .toLowerCase()
              .localeCompare(this.tabName(b).toLowerCase())
          );
        }
        case "type": {
          const ta = a.isEncrypted ? 0 : 1;
          const tb = b.isEncrypted ? 0 : 1;
          return (
            ta - tb ||
            this.tabName(a)
              .toLowerCase()
              .localeCompare(this.tabName(b).toLowerCase())
          );
        }
        case "length":
          return textLen(a) - textLen(b);
        case "modified":
          return a.mtime - b.mtime;
      }
    });
    this.renderTabs();
    void this.syncSessionFiles();
  }

  private applyTabOrder(orderedIds: string[]): void {
    const byId = new Map(this.tabs.map((t) => [t.id, t]));
    const next: TabDoc[] = [];
    for (const id of orderedIds) {
      const t = byId.get(id);
      if (t) {
        next.push(t);
        byId.delete(id);
      }
    }
    for (const t of byId.values()) next.push(t);
    this.tabs = next;
    this.normalizePinnedTabOrder();
    this.renderTabs();
    void this.syncSessionFiles();
  }

  private async toggleAlwaysOnTop(): Promise<void> {
    const next = !this.alwaysOnTop;
    try {
      await invoke("cmd_set_always_on_top", { alwaysOnTop: next });
      this.alwaysOnTop = next;
      this.toast.show(
        next ? "Always on Top: Enabled" : "Always on Top: Disabled",
        "info",
        2200
      );
    } catch (err) {
      await showMessageDialog("Always on Top", String(err));
    }
  }

  private async openWindowsDialog(): Promise<void> {
    await showWindowsDialog({
      getRows: () =>
        this.tabs.map((t) => ({
          tabId: t.id,
          name: this.tabName(t),
          isModified: t.isModified,
          pathDir: t.filePath ? dirname(t.filePath) : "",
          isEncrypted: t.isEncrypted,
          size: this.getTabLength(t),
          mtime: t.mtime,
          isActive: t.id === this.activeTabId || (this.splitActive && t.id === this.rightTabId),
        })),
      onActivate: (tabId) => this.activateTab(tabId),
      onSaveTabs: async (tabIds) => {
        for (const id of tabIds) {
          const t = this.tabs.find((x) => x.id === id);
          if (t && t.isModified) {
            await this.saveTab(t, false);
          }
        }
      },
      onCloseTabs: async (tabIds) => {
        for (const id of tabIds) {
          const ok = await this.closeTab(id);
          if (!ok) break;
        }
      },
      onApplyOrder: (orderedIds) => this.applyTabOrder(orderedIds),
    });
  }

  // ---------------------------------------------------------------------------
  // Phase 4: View, Ruler, Cursor Indicator, Settings, Lock Screen & Help
  // ---------------------------------------------------------------------------

  private async saveSettingsNow(): Promise<void> {
    await invoke("cmd_save_settings", { newSettings: this.settings });
  }

  private async toggleLineNumbers(): Promise<void> {
    this.settings.show_line_numbers = !this.settings.show_line_numbers;
    this.primaryEditor.setLineNumbers(this.settings.show_line_numbers);
    this.secondaryEditor.setLineNumbers(this.settings.show_line_numbers);
    this.updateRulerAndIndicator();
    await this.saveSettingsNow();
  }

  private async toggleRuler(): Promise<void> {
    if (!this.isCurrentFontMonospace()) return;
    this.settings.show_ruler = !this.settings.show_ruler;
    this.updateRulerAndIndicator();
    await this.saveSettingsNow();
  }

  private async toggleCursorIndicator(): Promise<void> {
    this.settings.show_cursor_indicator = !this.settings.show_cursor_indicator;
    this.primaryEditor.setCursorIndicator(this.settings.show_cursor_indicator);
    this.secondaryEditor.setCursorIndicator(this.settings.show_cursor_indicator);
    this.updateRulerAndIndicator();
    await this.saveSettingsNow();
  }

  private toggleWordWrap(): void {
    const tab = this.activeTab();
    if (!tab) return;
    tab.wordWrap = !tab.wordWrap;
    tab.metadata.word_wrap = tab.wordWrap;
    this.editor.setWordWrap(tab.wordWrap);
    this.toolbar?.setWordWrapActive(tab.wordWrap);
    this.updateRulerAndIndicator();
    if (tab.isEncrypted && !this.isTabReadOnly(tab)) {
      this.markTabDirty(tab);
    }
  }

  private async toggleShowWhitespace(): Promise<void> {
    this.settings.show_whitespace = !this.settings.show_whitespace;
    this.primaryEditor.setShowWhitespace(this.settings.show_whitespace);
    this.secondaryEditor.setShowWhitespace(this.settings.show_whitespace);
    await this.saveSettingsNow();
  }

  private async selectFontPreset(idx: number): Promise<void> {
    this.settings.editor_font_preset = idx;
    this.applyEditorFont();
    await this.saveSettingsNow();
  }

  private async adjustZoom(
    delta: number,
    targetTab?: TabDoc | null
  ): Promise<void> {
    if (this.settings.individual_zoom_per_tab) {
      const tab = targetTab ?? this.activeTab();
      if (!tab) return;
      tab.fontZoom = Math.max(-5, Math.min(36, (tab.fontZoom || 0) + delta));
      this.applyEditorFont();
    } else {
      this.settings.editor_font_zoom = Math.max(
        -5,
        Math.min(36, (this.settings.editor_font_zoom || 0) + delta)
      );
      this.applyEditorFont();
      await this.saveSettingsNow();
    }
  }

  private async resetZoom(): Promise<void> {
    if (this.settings.individual_zoom_per_tab) {
      const tab = this.activeTab();
      if (tab) tab.fontZoom = 0;
      this.applyEditorFont();
    } else {
      this.settings.editor_font_zoom = 0;
      this.applyEditorFont();
      await this.saveSettingsNow();
    }
  }

  private async toggleWheelZoom(): Promise<void> {
    this.settings.zoom_with_ctrl_wheel = !this.settings.zoom_with_ctrl_wheel;
    await this.saveSettingsNow();
  }

  private async toggleIndividualZoom(): Promise<void> {
    this.settings.individual_zoom_per_tab = !this.settings.individual_zoom_per_tab;
    this.applyEditorFont();
    await this.saveSettingsNow();
  }

  private setupWheelZoom(): void {
    const attach = (host: HTMLElement, pane: "left" | "right") => {
      host.addEventListener(
        "wheel",
        (e) => {
          if (!e.ctrlKey || !this.settings.zoom_with_ctrl_wheel) return;
          e.preventDefault();
          const targetTab =
            pane === "right" ? this.rightTab() : this.leftTab();
          void this.adjustZoom(e.deltaY < 0 ? 1 : -1, targetTab);
        },
        { passive: false }
      );
    };
    attach(this.editorHostEl, "left");
    attach(this.rightEditorHostEl, "right");
  }

  private updateRulerAndIndicator(): void {
    const showRuler =
      Boolean(this.settings.show_ruler) && this.isCurrentFontMonospace();
    this.rulerBarEl.classList.toggle("hidden", !showRuler);
    if (showRuler) {
      this.drawRuler();
    }
  }

  private drawRuler(): void {
    const dpr = window.devicePixelRatio || 1;
    const width = this.rulerBarEl.clientWidth;
    const height = 22;
    if (width <= 0) return;

    this.rulerCanvas.width = Math.round(width * dpr);
    this.rulerCanvas.height = Math.round(height * dpr);
    const ctx = this.rulerCanvas.getContext("2d");
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    const styles = getComputedStyle(document.documentElement);
    const bg = styles.getPropertyValue("--ruler-bg").trim() || "#1A1D23";
    const fg = styles.getPropertyValue("--ruler-fg").trim() || "#636D83";

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const rulerRect = this.rulerBarEl.getBoundingClientRect();
    const activeHost =
      this.splitActive && this.focusedPane === "right"
        ? this.rightEditorHostEl
        : this.editorHostEl;
    const hostRect = activeHost.getBoundingClientRect();
    const paneLeft = Math.max(0, hostRect.left - rulerRect.left);
    const paneRight = Math.min(width, hostRect.right - rulerRect.left);

    const gutterW = this.editor.getGutterWidth();
    const scrollLeft = this.editor.getScrollLeft();
    const charW = this.editor.getCharWidth();
    const contentPadLeft = 6;
    const clipLeft = paneLeft + gutterW;
    const clipW = Math.max(0, paneRight - clipLeft);
    const originX = clipLeft + contentPadLeft - scrollLeft;
    const [fontFamily, fontSizePt] = this.currentFont();

    if (this.splitActive && paneLeft > 0) {
      const border = styles.getPropertyValue("--border").trim() || "#333842";
      ctx.fillStyle = border;
      ctx.fillRect(Math.round(paneLeft) - 1, 0, 1, height);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(clipLeft, 0, clipW, height);
    ctx.clip();

    ctx.font = `${fontSizePt}pt "${fontFamily}", monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const firstCol = Math.max(0, Math.floor((clipLeft - originX) / charW));
    const maxCol = Math.ceil((paneRight - originX) / charW) + 2;

    let curCol0 = this.editor.getVisualCol() - 1;
    if (this.activeTab()?.wordWrap) {
      const cursorHostX = this.editor.getCursorCoordsX();
      if (cursorHostX !== null && charW > 0) {
        const visualX = paneLeft + cursorHostX;
        curCol0 = Math.max(0, Math.round((visualX - originX) / charW));
      }
    }

    for (let col = firstCol; col <= maxCol; col++) {
      const x = originX + col * charW;
      const col1 = col + 1;
      let ch = "-";
      if (col1 % 10 === 0) ch = String(Math.floor(col1 / 10) % 10);
      else if (col1 % 5 === 0) ch = "+";

      if (col === curCol0) {
        ctx.fillStyle = fg;
        ctx.fillRect(Math.round(x), 0, Math.ceil(charW), height - 1);
        ctx.fillStyle = bg;
      } else {
        ctx.fillStyle = fg;
      }
      ctx.fillText(ch, x + charW / 2, height / 2);
    }

    ctx.restore();
  }

  private async archiveActiveFile(): Promise<void> {
    const archiveFolder = (this.settings.archive_folder || "").trim();
    if (!archiveFolder) {
      await showMessageDialog(
        "Archive File",
        "Please configure an Archive folder in Settings → Files first."
      );
      return;
    }

    const tab = this.activeTab();
    if (!tab) return;
    if (this.isArchivedTab(tab)) {
      await showMessageDialog("Archive File", "This file is already archived.");
      return;
    }

    const moveFile = this.settings.archive_move_file !== false;
    const shouldConfirm = !moveFile || this.settings.archive_confirm_move !== false;
    if (shouldConfirm) {
      const confirmRes = await showArchiveConfirmDialog({
        fileName: this.tabName(tab),
        archiveFolder,
        moveFile,
        isEncrypted: tab.isEncrypted,
      });
      if (!confirmRes.confirmed) return;
      if (moveFile && confirmRes.dontAskAgain) {
        this.settings.archive_confirm_move = false;
        await this.saveSettingsNow();
      }
    }

    this.saveActiveStateToTab();

    // Ensure the file is saved on disk before archiving
    if (!tab.filePath || tab.isModified) {
      const saved = await this.saveTab(tab, false);
      if (!saved || !tab.filePath) return;
    }

    const sourcePath = tab.filePath;
    const rawContent = this.getTabText(tab);
    const content = this.formatContentWithEol(rawContent, tab.lineEnding ?? "CRLF");

    let explicitPassword: string | null = null;
    let useMaster = false;
    let useSessionPassword = false;

    if (tab.isEncrypted) {
      const hasSession = await invoke<boolean>("cmd_has_tab_password", {
        tabId: tab.id,
      });
      if (hasSession) {
        useSessionPassword = true;
      } else if (this.autoMasterActive() && tab.usedMasterPassword) {
        useMaster = true;
      } else {
        const dlg = await showPasswordDialog({
          title: "Archive Password",
          prompt: `Enter the password to archive '${basename(sourcePath)}':`,
          confirm: false,
          allowUseMaster: this.masterUnlocked,
        });
        if (!dlg.accepted) return;
        if (dlg.useMaster) useMaster = true;
        else explicitPassword = dlg.password;
      }
    }

    const runArchive = (overwrite: boolean) =>
      invoke<ArchiveFileResponse>("cmd_archive_file", {
        tabId: tab.id,
        sourcePath,
        content,
        encrypted: tab.isEncrypted,
        password: explicitPassword,
        useMaster,
        useSessionPassword,
        metadata: {
          ...tab.metadata,
          word_wrap: Boolean(tab.wordWrap),
        },
        archiveFolder,
        moveFile,
        overwrite,
        encoding: tab.isEncrypted ? null : (tab.encoding ?? "utf8"),
      });

    try {
      let res = await runArchive(false);
      if (res.status === "exists") {
        const writtenAt = formatTimestamp(res.existing_mtime) || "Unknown date";
        const ok = await showConfirmDialog(
          "Archive File Already Exists",
          `A file named '${basename(res.archive_path)}' already exists in the archive folder.\n\nExisting archived file was written: ${writtenAt}\n\nDo you want to overwrite it?`,
          "Overwrite",
          "Abort"
        );
        if (!ok) return;
        res = await runArchive(true);
      }

      if (res.status === "archived") {
        if (moveFile) {
          this.settings.recent_files = (this.settings.recent_files || []).filter(
            (p) => p.toLowerCase() !== sourcePath.toLowerCase()
          );
          await this.saveSettingsNow();
          tab.isModified = false;
          await this.closeTab(tab.id, true, false);
          this.toast.show(`Moved '${basename(sourcePath)}' to archive.`, "success");
        } else {
          this.toast.show(`Copied '${basename(sourcePath)}' to archive.`, "success");
        }
      }
    } catch (err) {
      await showMessageDialog("Archive File", String(err));
    }
  }

  private async searchArchive(): Promise<void> {
    const archiveFolder = (this.settings.archive_folder || "").trim();
    if (!archiveFolder) {
      await showMessageDialog(
        "Search Archive",
        "Please configure an Archive folder in Settings → Files first."
      );
      return;
    }
    this.findInFilesPanel.showForFolder(archiveFolder, true);
  }

  private async viewArchivedFiles(): Promise<void> {
    const archiveFolder = (this.settings.archive_folder || "").trim();
    if (!archiveFolder) {
      await showMessageDialog(
        "View Archived Files",
        "Please configure an Archive folder in Settings → Files first."
      );
      return;
    }

    await showArchiveDialog({
      archiveFolder,
      onOpen: async (entry) => {
        await this.openFilePath(entry.path);
      },
      onUnarchive: (entry) => this.unarchiveEntry(entry),
    });
  }

  private async unarchiveActiveTab(): Promise<void> {
    const tab = this.activeTab();
    if (!tab || !tab.filePath || !this.isArchivedTab(tab)) return;
    await this.unarchiveEntry({
      path: tab.filePath,
      file_name: basename(tab.filePath),
      author: tab.metadata.author || "",
      archived_at: tab.metadata.archived_at || tab.mtime,
      mtime: tab.mtime,
      size: 0,
      original_path: tab.metadata.original_path ?? null,
      tags: tab.metadata.tags || [],
      is_encrypted: tab.isEncrypted,
      locked: false,
    });
  }

  private async unarchiveEntry(entry: ArchivedFileEntry): Promise<boolean> {
    let password: string | null = null;
    let targetOverride: string | null = null;
    let overwrite = false;
    let confirmDestination = false;

    while (true) {
      try {
        const res = await invoke<UnarchiveFileResponse>("cmd_unarchive_file", {
          archivePath: entry.path,
          password,
          targetOverride,
          overwrite,
          confirmDestination,
        });

        if (res.status === "unarchived") {
          // If the archived copy was open in a tab, close it
          const openArch = this.tabs.find(
            (t) => t.filePath && t.filePath.toLowerCase() === entry.path.toLowerCase()
          );
          if (openArch && !openArch.isModified) {
            await this.closeTab(openArch.id, true, false);
          }
          await this.openFilePath(res.restored_path, password);
          this.toast.show(
            `Restored '${basename(res.restored_path)}' to ${res.restored_path}`,
            "success",
            4500
          );
          return true;
        }

        if (res.status === "need_password" || res.status === "wrong_password") {
          if (res.status === "wrong_password") {
            await showMessageDialog(
              "Decryption Failed",
              `Could not decrypt '${entry.file_name}'.\n\nThe password is incorrect or the file has been tampered with.`
            );
          }
          const prompt =
            res.status === "need_password" && res.master_failed
              ? `The Master Password could not decrypt '${entry.file_name}'.\nEnter the file's password to unarchive:`
              : `Enter the password to unarchive '${entry.file_name}':`;
          const dlg = await showPasswordDialog({
            title: "Enter Password",
            prompt,
            confirm: false,
            allowUseMaster: false,
          });
          if (!dlg.accepted) return false;
          password = dlg.password;
          continue;
        }

        if (res.status === "need_target_path") {
          const workDir = (this.settings.working_folder || "")
            .trim()
            .replace(/[\\/]+$/, "");
          const defPath = workDir
            ? `${workDir}\\${entry.file_name}`
            : entry.file_name;
          const filters = entry.is_encrypted
            ? [{ name: "Encrypted Text (*.sifr)", extensions: ["sifr"] }]
            : [{ name: "Text Files (*.txt)", extensions: ["txt"] }];
          const chosen = await invoke<string | null>("cmd_pick_save_file", {
            title: "Choose Restore Location",
            defaultPath: defPath,
            filters,
            enforceSifr: entry.is_encrypted,
          });
          if (!chosen) return false;
          targetOverride = chosen;
          continue;
        }

        if (res.status === "confirm_restore") {
          const ok = await showConfirmDialog(
            "Unarchive File",
            `Restore '${entry.file_name}' to:\n${res.target_path}?`,
            "Restore",
            "Cancel"
          );
          if (!ok) return false;
          confirmDestination = true;
          continue;
        }

        if (res.status === "exists") {
          const writtenAt = formatTimestamp(res.existing_mtime) || "Unknown date";
          const ok = await showConfirmDialog(
            "Destination File Already Exists",
            `A file already exists at:\n${res.target_path}\n\nExisting file was written: ${writtenAt}\n\nDo you want to overwrite it?`,
            "Overwrite",
            "Abort"
          );
          if (!ok) return false;
          overwrite = true;
          confirmDestination = true;
          continue;
        }
      } catch (err) {
        await showMessageDialog("Unarchive Failed", String(err));
        return false;
      }
    }
  }

  private async openSettings(): Promise<void> {
    const res = await showSettingsDialog(this.settings, this.masterUnlocked);
    // Always sync verifier & unlock state even if user clicked Cancel after setting/unlocking Master Password
    this.settings.master_password_verifier = res.masterVerifier;
    this.masterUnlocked = res.masterUnlocked;
    if (!res.saved) {
      this.updateStatusBar();
      return;
    }
    this.settings = res.settings;
    this.settings.master_password_verifier = res.masterVerifier;
    if (this.settings.reload_files_on_startup) {
      const { openFiles, activeFile } = this.collectSessionFiles();
      this.settings.last_open_files = openFiles;
      this.settings.last_active_file = activeFile;
    } else {
      this.settings.last_open_files = [];
      this.settings.last_active_file = null;
    }
    await this.saveSettingsNow();
    applyThemeToDocument(this.settings);
    this.toolbar.setVisible(this.settings.show_toolbar !== false);
    this.primaryEditor.setBlockCursor(Boolean(this.settings.block_cursor));
    this.secondaryEditor.setBlockCursor(Boolean(this.settings.block_cursor));
    const tabUseSpaces = Boolean(this.settings.tab_use_spaces);
    const tabSpacesCount = Math.max(
      1,
      Math.min(16, Number(this.settings.tab_spaces_count) || 6)
    );
    this.primaryEditor.setTabSettings(tabUseSpaces, tabSpacesCount);
    this.secondaryEditor.setTabSettings(tabUseSpaces, tabSpacesCount);
    this.applyEditorFont();
    this.updateStatusBar();
    this.updateRulerAndIndicator();
  }

  private async lockEditor(fromBackendEvent = false): Promise<void> {
    if (this.lockScreen?.isLocked()) return;
    if (
      !this.settings.master_password_enabled ||
      !this.settings.master_password_verifier
    ) {
      if (!fromBackendEvent) {
        this.toast.show(
          "Enable Master Password in Settings → Security first.",
          "warning",
          3200
        );
      }
      return;
    }
    this.closeAllMenus();
    this.findReplacePanel.clearAndHide();
    this.findInFilesPanel.clearAndHide();
    // Dismiss any open modal dialogs (even nested ones) and remove any hidden print iframe
    document.getElementById("sifreliPrintFrame")?.remove();
    for (let pass = 0; pass < 3; pass++) {
      const closeBtns = document.querySelectorAll<HTMLButtonElement>(
        ".modal-backdrop .modal-close"
      );
      if (closeBtns.length === 0) break;
      closeBtns.forEach((btn) => btn.click());
    }
    // Unmount active document text from live CodeMirror DOMs while locked
    this.saveActiveStateToTab();
    this.suppressingDirty = true;
    this.primaryEditor.setState(this.primaryEditor.createState("", true), true);
    this.secondaryEditor.setState(this.secondaryEditor.createState("", true), true);
    this.suppressingDirty = false;

    if (!fromBackendEvent) {
      await invoke("cmd_lock_master");
    }
    this.masterUnlocked = false;
    this.updateStatusBar();
    this.lockScreen.lock(
      this.settings.master_password_verifier,
      this.settings.lock_screen_matrix_rain !== false
    );
  }

  private setupAutoLockTimer(): void {
    const bump = () => {
      this.lastActivityMs = Date.now();
    };
    window.addEventListener("mousemove", bump, { passive: true });
    window.addEventListener("mousedown", bump, { passive: true });
    window.addEventListener("keydown", bump, { passive: true });
    window.addEventListener("wheel", bump, { passive: true });

    window.setInterval(() => {
      const mins = Number(this.settings.auto_lock_minutes) || 0;
      if (mins <= 0) return;
      if (this.lockScreen.isLocked()) return;
      if (
        !this.settings.master_password_enabled ||
        !this.settings.master_password_verifier
      ) {
        return;
      }
      if (Date.now() - this.lastActivityMs >= mins * 60_000) {
        void this.lockEditor();
      }
    }, 10_000);
  }

  private openKeyboardMapTab(): void {
    const existing = this.tabs.find((t) => t.customTitle === "Keyboard Map");
    if (existing) {
      this.activateTab(existing.id);
      return;
    }
    const text = buildKeyboardMapText();
    const id = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const tab: TabDoc = {
      id,
      untitledNumber: 0,
      filePath: null,
      isEncrypted: false,
      isModified: false,
      mtime: 0,
      fontZoom: 0,
      wordWrap: false,
      readOnly: true,
      pinned: false,
      lineEnding: "CRLF",
      metadata: emptyFileMetadata(),
      editorState: this.editor.createState(text, true),
      customTitle: "Keyboard Map",
    };
    this.tabs.push(tab);
    this.activateTab(tab.id);
  }

  private async printActiveTab(): Promise<void> {
    const tab = this.activeTab();
    if (!tab) return;
    const [fontFamily, fontSizePt] = this.currentFont();
    const styles = getComputedStyle(document.documentElement);
    const editorTextColor =
      styles.getPropertyValue("--editor-fg").trim() || "#000000";

    printDocument({
      title: tab.filePath ?? this.tabName(tab),
      text: this.editor.getText(),
      fontFamily,
      fontSizePt,
      editorTextColor,
      settings: this.settings,
    });
  }

  private setupGlobalShortcuts(): void {
    window.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || this.lockScreen?.isLocked()) return;
      const key = e.key.toLowerCase();

      // Emergency Lock Editor (Ctrl+Alt+L) always works even if a modal is open
      if (e.ctrlKey && e.altKey && !e.shiftKey && key === "l") {
        e.preventDefault();
        void this.lockEditor();
        return;
      }

      // Never let global editor/window shortcuts fire behind an open modal dialog
      if (document.querySelector(".modal-backdrop")) {
        return;
      }

      // Insert key toggles Insert / Overwrite mode when not inside a text input
      if (e.key === "Insert" && !e.ctrlKey && !e.shiftKey && !e.altKey) {
        const target = e.target as HTMLElement | null;
        if (!target?.closest("input, textarea, select")) {
          e.preventDefault();
          this.editor.toggleOverwriteMode();
        }
        return;
      }

      // Function keys (with or without modifiers)
      if (e.key === "F1" && !e.ctrlKey && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void invoke("cmd_open_help_link", { target: "manual" });
        return;
      }
      if (e.key === "F2") {
        e.preventDefault();
        if (e.ctrlKey && e.shiftKey && !e.altKey) {
          this.editor.clearAllMarkers();
        } else if (e.ctrlKey && !e.shiftKey && !e.altKey) {
          this.editor.toggleMarker();
        } else if (e.altKey && !e.ctrlKey && !e.shiftKey) {
          void this.showMarkerList();
        } else if (!e.ctrlKey && !e.altKey) {
          if (e.shiftKey) this.previousMarker();
          else this.nextMarker();
        }
        return;
      }
      if (e.key === "F3") {
        e.preventDefault();
        if (e.altKey) {
          this.showFindDialog(false);
        } else if (e.ctrlKey) {
          this.findWordUnderCursor(e.shiftKey);
        } else {
          this.findNextOrPrompt(e.shiftKey);
        }
        return;
      }

      // Alt-only shortcuts
      if (e.altKey && !e.ctrlKey && !e.shiftKey) {
        if (key === "z") {
          e.preventDefault();
          this.toggleWordWrap();
          return;
        }
        if (key === "u") {
          e.preventDefault();
          this.editor.convertSelection("capitalize");
          return;
        }
        if (key === "d") {
          e.preventDefault();
          if (!document.querySelector(".modal-backdrop")) {
            this.editor.deleteCurrentLine();
          }
          return;
        }
      }

      // Alt+Shift View shortcuts
      if (e.altKey && e.shiftKey && !e.ctrlKey) {
        if (key === "r") {
          e.preventDefault();
          void this.toggleRuler();
          return;
        }
        if (key === "c") {
          e.preventDefault();
          void this.toggleCursorIndicator();
          return;
        }
      }

      if (!e.ctrlKey) return;
      if (e.key === "\\" && !e.shiftKey && !e.altKey) {
        if (!document.querySelector(".modal-backdrop")) {
          e.preventDefault();
          this.toggleSplitView();
        }
        return;
      }
      if (e.key === "Tab" && !e.altKey) {
        if (!document.querySelector(".modal-backdrop")) {
          e.preventDefault();
          this.cycleTab(e.shiftKey ? -1 : 1);
        }
        return;
      }
      if (key === "t" && e.shiftKey && !e.altKey) {
        if (!document.querySelector(".modal-backdrop")) {
          e.preventDefault();
          void this.reopenClosedTab();
        }
        return;
      }
      if (key === "n" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        this.newTab();
      } else if (key === "o" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void this.openFilePicker();
      } else if (key === "w" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        const cur = this.activeTab();
        if (cur) void this.closeTab(cur.id);
      } else if (key === "s" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        const cur = this.activeTab();
        if (cur) void this.saveTab(cur, false);
      } else if (key === "s" && e.shiftKey && !e.altKey) {
        e.preventDefault();
        const cur = this.activeTab();
        if (cur) void this.saveTab(cur, true);
      } else if (key === "s" && e.altKey && !e.shiftKey) {
        e.preventDefault();
        void this.saveAll();
      } else if (key === "p" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void this.printActiveTab();
      } else if (key === "p" && e.shiftKey && !e.altKey) {
        e.preventDefault();
        if (!document.querySelector(".modal-backdrop")) {
          void this.insertToken("password");
        }
      } else if (key === "p" && e.altKey && !e.shiftKey) {
        e.preventDefault();
        if (!document.querySelector(".modal-backdrop")) {
          void this.openGeneratePassword();
        }
      } else if (key === "f" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        this.showFindDialog(false);
      } else if (key === "f" && e.shiftKey && !e.altKey) {
        e.preventDefault();
        this.showFindInFiles();
      } else if (key === "h" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        this.showFindDialog(true);
      } else if (key === "g" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void this.showGoToLine();
      } else if (key === "u" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        this.editor.convertSelection("upper");
      } else if (key === "l" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        this.editor.convertSelection("lower");
      } else if (key === "l" && e.shiftKey && !e.altKey) {
        e.preventDefault();
        void this.toggleLineNumbers();
      } else if (key === "l" && e.altKey && !e.shiftKey) {
        e.preventDefault();
        void this.lockEditor();
      } else if (key === "k" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        this.editor.convertSelection("invert");
      } else if (key === "," && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void this.openSettings();
      } else if ((key === "+" || key === "=") && !e.altKey) {
        e.preventDefault();
        void this.adjustZoom(1);
      } else if (key === "-" && !e.altKey) {
        e.preventDefault();
        void this.adjustZoom(-1);
      } else if (key === "0" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        void this.resetZoom();
      }
    });
  }

  private setupDragDrop(): void {
    void getCurrentWindow().onDragDropEvent((event) => {
      if (this.lockScreen?.isLocked()) return;
      if (event.payload.type === "drop") {
        const paths = [...event.payload.paths];
        void (async () => {
          for (const p of paths) {
            await this.openFilePath(p);
          }
        })();
      }
    });
  }

  private setupWindowClose(): void {
    void getCurrentWindow().onCloseRequested(async (event) => {
      if (this.isClosingConfirmed) return;
      event.preventDefault();
      await this.requestAppExit();
    });
  }
}

const app = new SifreliApp();
void app.init();
