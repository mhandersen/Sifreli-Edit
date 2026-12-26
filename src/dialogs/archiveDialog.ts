import { invoke } from "@tauri-apps/api/core";
import type { ArchivedFileEntry } from "../types";

export interface ArchiveDialogCallbacks {
  archiveFolder: string;
  onOpen: (entry: ArchivedFileEntry) => Promise<void>;
  onUnarchive: (entry: ArchivedFileEntry) => Promise<boolean>;
}

type SortCol = "name" | "author" | "date" | "size";

export function formatTimestamp(secs: number): string {
  if (!secs || secs <= 0) return "";
  const d = new Date(secs * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export interface ArchiveConfirmOptions {
  fileName: string;
  archiveFolder: string;
  moveFile: boolean;
  isEncrypted: boolean;
}

export interface ArchiveConfirmResult {
  confirmed: boolean;
  dontAskAgain: boolean;
}

export function showArchiveConfirmDialog(
  opts: ArchiveConfirmOptions
): Promise<ArchiveConfirmResult> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "modal-box archive-confirm-modal";
    modal.style.width = "500px";

    modal.innerHTML = `
      <div class="modal-header">
        <span class="modal-title">Archive File</span>
        <button type="button" class="modal-close" aria-label="Close">✕</button>
      </div>
      <div class="modal-body archive-confirm-body">
        <div class="archive-confirm-hero">
          <div class="archive-confirm-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <rect x="3" y="4" width="18" height="4" rx="1"/>
              <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/>
              <path d="M10 12h4"/>
            </svg>
          </div>
          <div class="archive-confirm-heading">
            <div class="archive-confirm-lead"></div>
            <div class="archive-confirm-sub"></div>
          </div>
        </div>

        <div class="archive-confirm-card">
          <div class="archive-confirm-file-row">
            <span class="archive-confirm-lock" aria-hidden="true"></span>
            <span class="archive-confirm-file"></span>
          </div>
          <div class="archive-confirm-divider"></div>
          <div class="archive-confirm-dest-row">
            <span class="archive-confirm-dest-label">Destination:</span>
            <svg class="archive-confirm-folder-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
            </svg>
            <span class="archive-confirm-path"></span>
          </div>
        </div>

        <div class="archive-confirm-notice">
          <span class="archive-confirm-notice-icon" aria-hidden="true"></span>
          <span class="archive-confirm-notice-text"></span>
        </div>
      </div>
      <div class="modal-footer archive-confirm-footer">
        <div class="modal-footer-left">
          <label class="archive-confirm-dont-ask">
            <input type="checkbox" class="archive-confirm-dont-ask-cb" />
            <span>Don't ask me again</span>
          </label>
        </div>
        <div class="modal-footer-right">
          <button type="button" class="btn archive-confirm-cancel">Cancel</button>
          <button type="button" class="btn btn-primary archive-confirm-ok"></button>
        </div>
      </div>
    `;

    const leadEl = modal.querySelector<HTMLDivElement>(".archive-confirm-lead")!;
    const subEl = modal.querySelector<HTMLDivElement>(".archive-confirm-sub")!;
    const lockEl = modal.querySelector<HTMLSpanElement>(".archive-confirm-lock")!;
    const fileEl = modal.querySelector<HTMLSpanElement>(".archive-confirm-file")!;
    const pathEl = modal.querySelector<HTMLSpanElement>(".archive-confirm-path")!;
    const noticeIconEl = modal.querySelector<HTMLSpanElement>(".archive-confirm-notice-icon")!;
    const noticeTextEl = modal.querySelector<HTMLSpanElement>(".archive-confirm-notice-text")!;
    const dontAskWrap = modal.querySelector<HTMLLabelElement>(".archive-confirm-dont-ask")!;
    const dontAskCb = modal.querySelector<HTMLInputElement>(".archive-confirm-dont-ask-cb")!;
    const okBtn = modal.querySelector<HTMLButtonElement>(".archive-confirm-ok")!;
    const cancelBtn = modal.querySelector<HTMLButtonElement>(".archive-confirm-cancel")!;

    if (opts.moveFile) {
      leadEl.textContent = "Move file to archive?";
      subEl.textContent = "The file will be moved into your Archive folder.";
      noticeIconEl.classList.add("is-warn");
      noticeIconEl.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`;
      noticeTextEl.textContent =
        "The original file will be removed from its current location and closed in the editor.";
      okBtn.textContent = "Move to Archive";
    } else {
      leadEl.textContent = "Copy file to archive?";
      subEl.textContent = "A copy will be saved into your Archive folder.";
      noticeIconEl.classList.add("is-info");
      noticeIconEl.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`;
      noticeTextEl.textContent =
        "The original file stays untouched and remains open in the editor.";
      okBtn.textContent = "Copy to Archive";
      dontAskWrap.style.display = "none";
    }

    lockEl.textContent = opts.isEncrypted ? "🔒" : "📄";
    fileEl.textContent = opts.fileName;
    pathEl.textContent = opts.archiveFolder;
    pathEl.title = opts.archiveFolder;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const done = (confirmed: boolean) => {
      window.removeEventListener("keydown", onKey);
      const dontAskAgain = confirmed && opts.moveFile && dontAskCb.checked;
      backdrop.remove();
      resolve({ confirmed, dontAskAgain });
    };
    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape") {
        e.preventDefault();
        done(false);
      }
    };

    window.addEventListener("keydown", onKey);
    okBtn.addEventListener("click", () => done(true));
    cancelBtn.addEventListener("click", () => done(false));
    modal.querySelector(".modal-close")!.addEventListener("click", () => done(false));
    cancelBtn.focus();
  });
}

export function showArchiveDialog(
  callbacks: ArchiveDialogCallbacks
): Promise<void> {
  return new Promise((resolve) => {
    let entries: ArchivedFileEntry[] = [];
    let selectedPath: string | null = null;
    let sortCol: SortCol = "date";
    let sortAsc = false;

    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const dlg = document.createElement("div");
    dlg.className = "modal-dialog";
    dlg.style.width = "820px";
    dlg.style.maxHeight = "calc(100vh - 28px)";
    dlg.style.display = "flex";
    dlg.style.flexDirection = "column";

    dlg.innerHTML = `
      <div class="modal-header">
        <span class="modal-title arch-title">Archived Files</span>
        <button type="button" class="modal-close arch-x" title="Close">✕</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:8px;min-height:0;flex:1">
        <div class="muted-line arch-folder-line" style="word-break:break-all"></div>
        <div style="display:flex;gap:12px;min-height:0;flex:1">
          <div class="win-table-wrap" style="flex:1;height:320px">
            <table class="win-table">
              <thead>
                <tr>
                  <th data-col="name" style="width:32%">File Name</th>
                  <th data-col="author" style="width:26%">Author</th>
                  <th data-col="date" style="width:26%">Archive Date</th>
                  <th data-col="size" style="width:16%;text-align:right">Size</th>
                </tr>
              </thead>
              <tbody class="arch-tbody"></tbody>
            </table>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;width:125px">
            <button type="button" class="btn primary arch-open" disabled>Open</button>
            <button type="button" class="btn arch-unarchive" disabled>Unarchive</button>
            <div style="flex:1"></div>
            <button type="button" class="btn arch-close">Close</button>
          </div>
        </div>
        <div class="muted-line arch-detail" style="min-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div>
      </div>
    `;

    backdrop.appendChild(dlg);
    document.body.appendChild(backdrop);

    const titleEl = dlg.querySelector<HTMLSpanElement>(".arch-title")!;
    const folderLineEl = dlg.querySelector<HTMLDivElement>(".arch-folder-line")!;
    const tbody = dlg.querySelector<HTMLTableSectionElement>(".arch-tbody")!;
    const openBtn = dlg.querySelector<HTMLButtonElement>(".arch-open")!;
    const unarchBtn = dlg.querySelector<HTMLButtonElement>(".arch-unarchive")!;
    const detailEl = dlg.querySelector<HTMLDivElement>(".arch-detail")!;
    const headers = Array.from(dlg.querySelectorAll<HTMLTableCellElement>("th[data-col]"));

    folderLineEl.textContent = `Archive folder: ${callbacks.archiveFolder}`;

    const getSelected = (): ArchivedFileEntry | undefined =>
      entries.find((e) => e.path === selectedPath);

    const sortEntries = () => {
      const dir = sortAsc ? 1 : -1;
      entries.sort((a, b) => {
        if (sortCol === "name") return a.file_name.localeCompare(b.file_name) * dir;
        if (sortCol === "author") return a.author.localeCompare(b.author) * dir;
        if (sortCol === "size") return (a.size - b.size) * dir;
        return (a.archived_at - b.archived_at) * dir;
      });
    };

    const syncDetail = () => {
      const sel = getSelected();
      openBtn.disabled = !sel;
      unarchBtn.disabled = !sel;
      if (!sel) {
        detailEl.textContent = entries.length === 0 ? "No archived files found." : "";
        return;
      }
      if (sel.locked) {
        detailEl.textContent = "Encrypted with a different password — open or unarchive with its password.";
      } else {
        const parts: string[] = [];
        if (sel.original_path) parts.push(`Original: ${sel.original_path}`);
        if (sel.tags.length > 0) parts.push(`Tags: ${sel.tags.join(", ")}`);
        detailEl.textContent = parts.join("  |  ");
      }
      detailEl.title = detailEl.textContent;
    };

    const renderTable = () => {
      sortEntries();
      titleEl.textContent = `Archived Files (${entries.length})`;
      headers.forEach((th) => {
        const col = th.dataset.col as SortCol;
        const base =
          col === "name"
            ? "File Name"
            : col === "author"
              ? "Author"
              : col === "date"
                ? "Archive Date"
                : "Size";
        th.textContent = col === sortCol ? `${base} ${sortAsc ? "▲" : "▼"}` : base;
      });

      tbody.innerHTML = "";
      for (const item of entries) {
        const tr = document.createElement("tr");
        if (item.path === selectedPath) tr.classList.add("selected");

        const tdName = document.createElement("td");
        tdName.textContent = `${item.is_encrypted ? "🔒 " : ""}${item.file_name}`;
        tdName.title = item.path;

        const tdAuthor = document.createElement("td");
        tdAuthor.textContent = item.locked ? "(Locked)" : item.author || "—";
        tdAuthor.title = item.author;

        const tdDate = document.createElement("td");
        tdDate.textContent = formatTimestamp(item.archived_at);

        const tdSize = document.createElement("td");
        tdSize.style.textAlign = "right";
        tdSize.textContent = formatSize(item.size);

        tr.append(tdName, tdAuthor, tdDate, tdSize);
        tr.addEventListener("click", () => {
          selectedPath = item.path;
          renderTable();
        });
        tr.addEventListener("dblclick", async () => {
          selectedPath = item.path;
          await callbacks.onOpen(item);
          finish();
        });
        tbody.appendChild(tr);
      }
      syncDetail();
    };

    const loadEntries = async () => {
      detailEl.textContent = "Loading archived files...";
      tbody.innerHTML = "";
      const loadingTr = document.createElement("tr");
      const loadingTd = document.createElement("td");
      loadingTd.colSpan = 4;
      loadingTd.className = "muted-line";
      loadingTd.style.textAlign = "center";
      loadingTd.style.padding = "18px 8px";
      loadingTd.textContent = "Decrypting archive metadata...";
      loadingTr.appendChild(loadingTd);
      tbody.appendChild(loadingTr);
      try {
        entries = await invoke<ArchivedFileEntry[]>("cmd_list_archived_files", {
          archiveFolder: callbacks.archiveFolder,
        });
        if (!entries.some((e) => e.path === selectedPath)) {
          selectedPath = entries.length > 0 ? entries[0].path : null;
        }
        renderTable();
      } catch (err) {
        tbody.innerHTML = "";
        detailEl.textContent = String(err);
      }
    };

    headers.forEach((th) => {
      th.addEventListener("click", () => {
        const col = th.dataset.col as SortCol;
        if (sortCol === col) {
          sortAsc = !sortAsc;
        } else {
          sortCol = col;
          sortAsc = col === "name" || col === "author";
        }
        renderTable();
      });
    });

    openBtn.addEventListener("click", async () => {
      const sel = getSelected();
      if (!sel) return;
      await callbacks.onOpen(sel);
      finish();
    });

    unarchBtn.addEventListener("click", async () => {
      const sel = getSelected();
      if (!sel) return;
      unarchBtn.disabled = true;
      const ok = await callbacks.onUnarchive(sel);
      if (ok) {
        finish();
      } else {
        syncDetail();
      }
    });

    const finish = () => {
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve();
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelectorAll(".modal-backdrop").length > 1) return;
        e.preventDefault();
        finish();
      }
    };
    document.addEventListener("keydown", onKey);

    dlg.querySelector(".arch-x")!.addEventListener("click", finish);
    dlg.querySelector(".arch-close")!.addEventListener("click", finish);

    void loadEntries();
  });
}
