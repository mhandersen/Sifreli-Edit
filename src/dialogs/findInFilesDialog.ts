import { invoke } from "@tauri-apps/api/core";
import { SifreliEditor } from "../editor";
import type { FileMetadata } from "../types";
import { constrainFloatingToViewport, makeDraggable } from "./findReplaceDialog";
import { showMessageDialog } from "./confirmDialog";

export interface OpenTabSearchSource {
  id: string;
  name: string;
  text: string;
  metadata: FileMetadata;
}

interface FolderSearchHit {
  path: string;
  file_name: string;
  line: number;
  col: number;
  length: number;
  preview: string;
  match_source?: string;
}

interface FolderSearchResult {
  hits: FolderSearchHit[];
  total_matches: number;
  matched_files: number;
  skipped_locked: number;
  truncated: boolean;
  cancelled?: boolean;
}

const MAX_DISPLAY_HITS = 2000;

export interface FindInFilesCallbacks {
  getOpenTabs: () => OpenTabSearchSource[];
  onActivateTabLocation: (
    tabId: string,
    line: number,
    col: number,
    length: number
  ) => void;
  onOpenFileLocation: (
    filePath: string,
    line: number,
    col: number,
    length: number
  ) => Promise<void>;
}

type ResultEntry =
  | { kind: "tab"; tabId: string; line: number; col: number; length: number; label: string }
  | { kind: "file"; path: string; line: number; col: number; length: number; label: string };

export class FindInFilesPanel {
  private readonly root: HTMLDivElement;
  private readonly queryInput: HTMLInputElement;
  private readonly scopeSelect: HTMLSelectElement;
  private readonly folderRow: HTMLDivElement;
  private readonly folderInput: HTMLInputElement;
  private readonly caseCb: HTMLInputElement;
  private readonly wordCb: HTMLInputElement;
  private readonly metaCb: HTMLInputElement;
  private readonly summaryEl: HTMLDivElement;
  private readonly listEl: HTMLDivElement;
  private readonly searchBtn: HTMLButtonElement;
  private readonly cancelBtn: HTMLButtonElement;
  private readonly callbacks: FindInFilesCallbacks;
  private entries: ResultEntry[] = [];
  private selectedIdx = -1;
  private searching = false;

  constructor(callbacks: FindInFilesCallbacks) {
    this.callbacks = callbacks;

    this.root = document.createElement("div");
    this.root.className = "floating-dialog resizable hidden";
    this.root.style.width = "640px";
    this.root.style.height = "460px";
    this.root.style.top = "72px";
    this.root.style.left = "140px";

    this.root.innerHTML = `
      <div class="floating-header">
        <span class="floating-title">Find in Files</span>
        <button type="button" class="floating-close" title="Close">✕</button>
      </div>
      <div class="floating-body">
        <div class="form-row">
          <label class="form-label">Find what:</label>
          <input type="text" class="text-input fif-query" autocomplete="off" spellcheck="false" />
        </div>
        <div class="form-row">
          <label class="form-label">Scope:</label>
          <select class="select-input fif-scope">
            <option value="open">Open Documents</option>
            <option value="folder">Folder on Disk</option>
          </select>
        </div>
        <div class="form-row fif-folder-row" style="display:none">
          <label class="form-label">Folder:</label>
          <input type="text" class="text-input fif-folder" autocomplete="off" readonly placeholder="Click Browse... to select a folder" />
          <button type="button" class="btn fif-browse">Browse...</button>
        </div>
        <div class="checkbox-row">
          <label class="cb-label"><input type="checkbox" class="fif-case" /> Match case</label>
          <label class="cb-label"><input type="checkbox" class="fif-word" /> Whole word</label>
          <label class="cb-label"><input type="checkbox" class="fif-meta" checked /> Include File Info</label>
          <div style="flex:1"></div>
          <button type="button" class="btn fif-cancel hidden">Cancel</button>
          <button type="button" class="btn primary fif-search">Search</button>
        </div>
        <div class="muted-line fif-summary"></div>
        <div class="compact-list fif-results" tabindex="0"></div>
        <div class="btn-row" style="justify-content:flex-end">
          <button type="button" class="btn fif-close">Close</button>
        </div>
      </div>
    `;

    document.body.appendChild(this.root);

    this.queryInput = this.root.querySelector(".fif-query") as HTMLInputElement;
    this.scopeSelect = this.root.querySelector(".fif-scope") as HTMLSelectElement;
    this.folderRow = this.root.querySelector(".fif-folder-row") as HTMLDivElement;
    this.folderInput = this.root.querySelector(".fif-folder") as HTMLInputElement;
    this.caseCb = this.root.querySelector(".fif-case") as HTMLInputElement;
    this.wordCb = this.root.querySelector(".fif-word") as HTMLInputElement;
    this.metaCb = this.root.querySelector(".fif-meta") as HTMLInputElement;
    this.summaryEl = this.root.querySelector(".fif-summary") as HTMLDivElement;
    this.listEl = this.root.querySelector(".fif-results") as HTMLDivElement;
    this.searchBtn = this.root.querySelector(".fif-search") as HTMLButtonElement;
    this.cancelBtn = this.root.querySelector(".fif-cancel") as HTMLButtonElement;

    makeDraggable(
      this.root,
      this.root.querySelector(".floating-header") as HTMLElement
    );

    this.scopeSelect.addEventListener("change", () => {
      this.folderRow.style.display =
        this.scopeSelect.value === "folder" ? "flex" : "none";
    });

    this.root.querySelector(".fif-browse")!.addEventListener("click", async () => {
      try {
        const picked = await invoke<string | null>("cmd_pick_folder", {
          title: "Select Folder to Search",
          defaultPath: this.folderInput.value.trim() || null,
        });
        if (picked) {
          this.folderInput.value = picked;
        }
      } catch (err) {
        await showMessageDialog("Find in Files", String(err));
      }
    });

    this.searchBtn.addEventListener("click", () => void this.runSearch());
    this.cancelBtn.addEventListener("click", () => void this.cancelFolderSearch());
    this.root.querySelector(".floating-close")!.addEventListener("click", () => this.hide());
    this.root.querySelector(".fif-close")!.addEventListener("click", () => this.hide());

    this.queryInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void this.runSearch();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.hide();
      }
    });

    this.listEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && this.selectedIdx >= 0) {
        e.preventDefault();
        void this.activateEntry(this.entries[this.selectedIdx]);
      } else if (e.key === "ArrowDown" && this.selectedIdx < this.entries.length - 1) {
        e.preventDefault();
        this.selectIndex(this.selectedIdx + 1);
      } else if (e.key === "ArrowUp" && this.selectedIdx > 0) {
        e.preventDefault();
        this.selectIndex(this.selectedIdx - 1);
      }
    });

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !this.root.classList.contains("hidden")) {
        if (document.querySelector(".modal-backdrop")) return;
        e.preventDefault();
        this.hide();
      }
    });
  }

  public show(initialQuery?: string): void {
    if (initialQuery) {
      this.queryInput.value = initialQuery;
    }
    this.root.classList.remove("hidden");
    constrainFloatingToViewport(this.root);
    this.queryInput.focus();
    this.queryInput.select();
  }

  public showForFolder(folder: string, includeMetadata = true): void {
    this.scopeSelect.value = "folder";
    this.folderRow.style.display = "flex";
    this.folderInput.value = folder;
    this.metaCb.checked = includeMetadata;
    this.root.classList.remove("hidden");
    constrainFloatingToViewport(this.root);
    this.queryInput.focus();
    this.queryInput.select();
  }

  public hide(): void {
    if (this.searching) {
      void this.cancelFolderSearch();
    }
    this.root.classList.add("hidden");
  }

  public clearAndHide(): void {
    if (this.searching) {
      void this.cancelFolderSearch();
    }
    this.entries = [];
    this.selectedIdx = -1;
    this.listEl.innerHTML = "";
    this.summaryEl.textContent = "";
    this.queryInput.value = "";
    this.root.classList.add("hidden");
  }

  private async cancelFolderSearch(): Promise<void> {
    if (!this.searching) return;
    this.cancelBtn.disabled = true;
    this.summaryEl.textContent = "Cancelling search...";
    try {
      await invoke("cmd_cancel_search_folder");
    } catch {
      // ignore
    }
  }

  private renderResults(): void {
    this.listEl.innerHTML = "";
    const frag = document.createDocumentFragment();
    this.entries.forEach((entry, idx) => {
      const row = document.createElement("div");
      row.className = "compact-list-item";
      if (idx === this.selectedIdx) row.classList.add("selected");
      row.textContent = entry.label;
      row.title = entry.label;
      row.addEventListener("click", () => this.selectIndex(idx));
      row.addEventListener("dblclick", () => void this.activateEntry(entry));
      frag.appendChild(row);
    });
    this.listEl.appendChild(frag);
  }

  private selectIndex(idx: number): void {
    this.selectedIdx = idx;
    const rows = this.listEl.querySelectorAll(".compact-list-item");
    rows.forEach((r, i) => {
      r.classList.toggle("selected", i === idx);
      if (i === idx) r.scrollIntoView({ block: "nearest" });
    });
  }

  private async activateEntry(entry: ResultEntry): Promise<void> {
    if (entry.kind === "tab") {
      this.callbacks.onActivateTabLocation(
        entry.tabId,
        entry.line,
        entry.col,
        entry.length
      );
    } else {
      await this.callbacks.onOpenFileLocation(
        entry.path,
        entry.line,
        entry.col,
        entry.length
      );
    }
  }

  private async runSearch(): Promise<void> {
    const query = this.queryInput.value;
    if (!query) return;

    const caseSensitive = this.caseCb.checked;
    const wholeWord = this.wordCb.checked;
    const includeMetadata = this.metaCb.checked;
    const scope = this.scopeSelect.value;

    this.entries = [];
    this.selectedIdx = -1;
    this.renderResults();

    if (scope === "open") {
      let matchedFiles = 0;
      let totalMatches = 0;
      let truncated = false;
      const tabs = this.callbacks.getOpenTabs();
      for (const t of tabs) {
        let fileMatches = 0;

        if (includeMetadata && t.metadata) {
          const metaFields: Array<[string, string]> = [
            ["Author", t.metadata.author || ""],
            ["Description", t.metadata.description || ""],
            ["Tags", (t.metadata.tags || []).join(", ")],
          ];
          for (const [label, value] of metaFields) {
            if (!value.trim()) continue;
            const mHits = SifreliEditor.findLineMatchesInText(
              value,
              query,
              caseSensitive,
              wholeWord
            );
            if (mHits.length > 0) {
              fileMatches++;
              if (this.entries.length < MAX_DISPLAY_HITS) {
                this.entries.push({
                  kind: "tab",
                  tabId: t.id,
                  line: 1,
                  col: 0,
                  length: 0,
                  label: `${t.name} [${label}] — ${value.replace(/\s+/g, " ").trim()}`,
                });
              } else {
                truncated = true;
              }
            }
          }
        }

        const remaining = MAX_DISPLAY_HITS - this.entries.length;
        const { hits, totalMatches: docTotal } =
          SifreliEditor.countAndCollectLineMatchesInText(
            t.text,
            query,
            caseSensitive,
            wholeWord,
            Math.max(0, remaining)
          );
        if (docTotal > 0) {
          fileMatches += docTotal;
          if (docTotal > hits.length) {
            truncated = true;
          }
          for (const h of hits) {
            this.entries.push({
              kind: "tab",
              tabId: t.id,
              line: h.line,
              col: h.col,
              length: h.length,
              label: `${t.name}:${h.line} — ${h.preview}`,
            });
          }
        }

        if (fileMatches > 0) {
          matchedFiles++;
          totalMatches += fileMatches;
        }
      }
      this.summaryEl.textContent = truncated
        ? `${totalMatches.toLocaleString()} match(es) in ${matchedFiles} open file(s) — showing first ${MAX_DISPLAY_HITS.toLocaleString()}.`
        : `${totalMatches.toLocaleString()} match(es) in ${matchedFiles} open file(s).`;
      if (this.entries.length > 0) this.selectedIdx = 0;
      this.renderResults();
      return;
    }

    const folder = this.folderInput.value.trim();
    if (!folder) {
      await showMessageDialog("Find in Files", "Please select a folder to search.");
      return;
    }

    this.searching = true;
    this.searchBtn.disabled = true;
    this.cancelBtn.disabled = false;
    this.cancelBtn.classList.remove("hidden");
    this.summaryEl.textContent = "Searching folder...";
    try {
      const res = await invoke<FolderSearchResult>("cmd_search_folder", {
        folder,
        query,
        caseSensitive,
        wholeWord,
        includeMetadata,
      });
      for (const h of res.hits) {
        this.entries.push({
          kind: "file",
          path: h.path,
          line: h.line,
          col: h.col,
          length: h.length,
          label: h.match_source
            ? `${h.file_name} [${h.match_source}] — ${h.preview}`
            : `${h.file_name}:${h.line} — ${h.preview}`,
        });
      }
      let summary = res.truncated
        ? `${res.total_matches.toLocaleString()} match(es) in ${res.matched_files} file(s) — showing first ${res.hits.length.toLocaleString()}.`
        : `${res.total_matches.toLocaleString()} match(es) in ${res.matched_files} file(s).`;
      if (res.cancelled) {
        summary += " (Search cancelled — partial results)";
      }
      if (res.skipped_locked > 0) {
        summary += ` (${res.skipped_locked} encrypted file(s) skipped — different or locked password)`;
      }
      this.summaryEl.textContent = summary;
      if (this.entries.length > 0) this.selectedIdx = 0;
      this.renderResults();
    } catch (err) {
      this.summaryEl.textContent = "";
      await showMessageDialog("Find in Files", String(err));
    } finally {
      this.searching = false;
      this.searchBtn.disabled = false;
      this.cancelBtn.classList.add("hidden");
      this.cancelBtn.disabled = false;
    }
  }
}
