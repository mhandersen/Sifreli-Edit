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
      try {
        entries = await invoke<ArchivedFileEntry[]>("cmd_list_archived_files", {
          archiveFolder: callbacks.archiveFolder,
        });
        if (!entries.some((e) => e.path === selectedPath)) {
          selectedPath = entries.length > 0 ? entries[0].path : null;
        }
        renderTable();
      } catch (err) {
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
