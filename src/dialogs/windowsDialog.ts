export interface WindowRowInfo {
  tabId: string;
  name: string;
  isModified: boolean;
  pathDir: string;
  isEncrypted: boolean;
  size: number;
  mtime: number;
  isActive: boolean;
}

export interface WindowsDialogCallbacks {
  getRows: () => WindowRowInfo[];
  onActivate: (tabId: string) => void;
  onSaveTabs: (tabIds: string[]) => Promise<void>;
  onCloseTabs: (tabIds: string[]) => Promise<void>;
  onApplyOrder: (orderedTabIds: string[]) => void;
}

type SortColumn = "name" | "path" | "type" | "size" | "mtime";

function formatMtime(secs: number): string {
  if (!secs || secs <= 0) return "";
  const d = new Date(secs * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function showWindowsDialog(
  callbacks: WindowsDialogCallbacks
): Promise<void> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const dlg = document.createElement("div");
    dlg.className = "modal-dialog";
    dlg.style.width = "840px";

    dlg.innerHTML = `
      <div class="modal-header">
        <span class="modal-title win-title">Windows</span>
        <button type="button" class="modal-close win-x" title="Close">✕</button>
      </div>
      <div class="modal-body" style="display:flex;gap:12px">
        <div class="win-table-wrap">
          <table class="win-table">
            <thead>
              <tr>
                <th data-col="name" style="width:24%">Name</th>
                <th data-col="path" style="width:32%">Path</th>
                <th data-col="type" style="width:14%">Type</th>
                <th data-col="size" style="width:11%;text-align:right">Size</th>
                <th data-col="mtime" style="width:19%">Modified time</th>
              </tr>
            </thead>
            <tbody class="win-tbody"></tbody>
          </table>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;width:125px">
          <button type="button" class="btn win-activate">Activate</button>
          <button type="button" class="btn win-save">Save</button>
          <button type="button" class="btn win-close">Close window(s)</button>
          <div style="flex:1"></div>
          <button type="button" class="btn primary win-ok">OK</button>
        </div>
      </div>
    `;

    backdrop.appendChild(dlg);
    document.body.appendChild(backdrop);

    const titleEl = dlg.querySelector(".win-title") as HTMLSpanElement;
    const tbody = dlg.querySelector(".win-tbody") as HTMLTableSectionElement;
    const headers = Array.from(
      dlg.querySelectorAll<HTMLTableCellElement>("th[data-col]")
    );

    let rows: WindowRowInfo[] = [];
    let selectedIds = new Set<string>();
    let lastClickedIdx = -1;
    let sortCol: SortColumn | null = null;
    let sortAsc = true;

    const sortRows = () => {
      if (!sortCol) return;
      const dir = sortAsc ? 1 : -1;
      rows.sort((a, b) => {
        switch (sortCol) {
          case "name":
            return a.name.toLowerCase().localeCompare(b.name.toLowerCase()) * dir;
          case "path":
            return a.pathDir.toLowerCase().localeCompare(b.pathDir.toLowerCase()) * dir;
          case "type": {
            const ta = a.isEncrypted ? "Encrypted" : "Unencrypted";
            const tb = b.isEncrypted ? "Encrypted" : "Unencrypted";
            return ta.localeCompare(tb) * dir;
          }
          case "size":
            return (a.size - b.size) * dir;
          case "mtime":
            return (a.mtime - b.mtime) * dir;
          default:
            return 0;
        }
      });
    };

    const updateHeaderIndicators = () => {
      for (const th of headers) {
        const col = th.dataset.col as SortColumn;
        const base =
          col === "name"
            ? "Name"
            : col === "path"
            ? "Path"
            : col === "type"
            ? "Type"
            : col === "size"
            ? "Size"
            : "Modified time";
        if (sortCol === col) {
          th.textContent = `${sortAsc ? "▲" : "▼"} ${base}`;
        } else {
          th.textContent = `⇅ ${base}`;
        }
      }
    };

    const render = () => {
      titleEl.textContent = `Windows - Total documents: ${rows.length}`;
      updateHeaderIndicators();
      tbody.innerHTML = "";

      rows.forEach((r, idx) => {
        const tr = document.createElement("tr");
        if (selectedIds.has(r.tabId)) tr.classList.add("selected");

        const tdName = document.createElement("td");
        tdName.textContent = `${r.name}${r.isModified ? "*" : ""}`;
        tdName.title = tdName.textContent;

        const tdPath = document.createElement("td");
        tdPath.textContent = r.pathDir;
        tdPath.title = r.pathDir;

        const tdType = document.createElement("td");
        tdType.textContent = r.isEncrypted ? "Encrypted" : "Unencrypted";

        const tdSize = document.createElement("td");
        tdSize.textContent = String(r.size);
        tdSize.style.textAlign = "right";

        const tdMod = document.createElement("td");
        tdMod.textContent = formatMtime(r.mtime);

        tr.append(tdName, tdPath, tdType, tdSize, tdMod);

        tr.addEventListener("click", (e) => {
          if (e.shiftKey && lastClickedIdx >= 0) {
            const start = Math.min(lastClickedIdx, idx);
            const end = Math.max(lastClickedIdx, idx);
            if (!e.ctrlKey) selectedIds.clear();
            for (let i = start; i <= end; i++) {
              selectedIds.add(rows[i].tabId);
            }
          } else if (e.ctrlKey) {
            if (selectedIds.has(r.tabId)) selectedIds.delete(r.tabId);
            else selectedIds.add(r.tabId);
            lastClickedIdx = idx;
          } else {
            selectedIds = new Set([r.tabId]);
            lastClickedIdx = idx;
          }
          render();
        });

        tr.addEventListener("dblclick", () => {
          callbacks.onActivate(r.tabId);
          finish();
        });

        tbody.appendChild(tr);
      });
    };

    const refresh = (selectActive = false) => {
      rows = callbacks.getRows();
      sortRows();
      if (selectActive) {
        const active = rows.find((r) => r.isActive);
        selectedIds = active ? new Set([active.tabId]) : new Set();
        lastClickedIdx = active ? rows.indexOf(active) : -1;
      } else {
        const valid = new Set(rows.map((r) => r.tabId));
        selectedIds = new Set([...selectedIds].filter((id) => valid.has(id)));
      }
      render();
    };

    headers.forEach((th) => {
      th.addEventListener("click", () => {
        const col = th.dataset.col as SortColumn;
        if (sortCol === col) {
          sortAsc = !sortAsc;
        } else {
          sortCol = col;
          sortAsc = true;
        }
        sortRows();
        render();
      });
    });

    const finish = () => {
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve();
    };

    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape") {
        e.preventDefault();
        finish();
      }
    };
    document.addEventListener("keydown", onKey);

    dlg.querySelector(".win-activate")!.addEventListener("click", () => {
      const first = rows.find((r) => selectedIds.has(r.tabId));
      if (first) {
        callbacks.onActivate(first.tabId);
        finish();
      }
    });

    dlg.querySelector(".win-save")!.addEventListener("click", async () => {
      const ids = rows.filter((r) => selectedIds.has(r.tabId)).map((r) => r.tabId);
      if (ids.length === 0) return;
      await callbacks.onSaveTabs(ids);
      refresh(false);
    });

    dlg.querySelector(".win-close")!.addEventListener("click", async () => {
      const ids = rows.filter((r) => selectedIds.has(r.tabId)).map((r) => r.tabId);
      if (ids.length === 0) return;
      await callbacks.onCloseTabs(ids);
      refresh(false);
    });

    dlg.querySelector(".win-x")!.addEventListener("click", finish);
    dlg.querySelector(".win-ok")!.addEventListener("click", () => {
      callbacks.onApplyOrder(rows.map((r) => r.tabId));
      finish();
    });

    refresh(true);
  });
}
