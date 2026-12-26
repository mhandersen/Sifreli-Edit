import { invoke } from "@tauri-apps/api/core";
import { showMessageDialog } from "./confirmDialog";

export interface RecentFilesDialogResult {
  selectedFile: string | null;
  removedMissing: Set<string>;
}

export function showRecentFilesDialog(
  files: string[]
): Promise<RecentFilesDialogResult> {
  return new Promise((resolve) => {
    let allFiles = [...files].sort((a, b) =>
      a.toLowerCase().localeCompare(b.toLowerCase())
    );
    const removedMissing = new Set<string>();
    let filtered: string[] = [];
    let selectedIndex = 0;

    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "modal-box";
    modal.style.width = "600px";
    modal.innerHTML = `
      <div class="modal-header">
        <span class="modal-title">Select File</span>
        <button type="button" class="modal-close" aria-label="Close">✕</button>
      </div>
      <div class="modal-body recent-dialog-body">
        <div class="recent-left">
          <div class="form-row inline-row">
            <label for="recentFind">Find:</label>
            <input id="recentFind" type="text" autocomplete="off" />
          </div>
          <div id="recentList" class="compact-list" tabindex="0"></div>
        </div>
        <div class="recent-right">
          <button type="button" id="btnOk" class="btn btn-primary">OK</button>
          <button type="button" id="btnCancel" class="btn">Cancel</button>
          <button type="button" id="btnRemoveMissing" class="btn">Remove missing</button>
          <div class="flex-spacer"></div>
          <div id="recentCount" class="muted recent-count"></div>
        </div>
      </div>
    `;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const findInput = modal.querySelector<HTMLInputElement>("#recentFind")!;
    const listEl = modal.querySelector<HTMLDivElement>("#recentList")!;
    const okBtn = modal.querySelector<HTMLButtonElement>("#btnOk")!;
    const cancelBtn = modal.querySelector<HTMLButtonElement>("#btnCancel")!;
    const removeBtn = modal.querySelector<HTMLButtonElement>("#btnRemoveMissing")!;
    const closeBtn = modal.querySelector<HTMLButtonElement>(".modal-close")!;
    const countEl = modal.querySelector<HTMLDivElement>("#recentCount")!;

    const done = (selectedFile: string | null) => {
      window.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve({ selectedFile, removedMissing });
    };

    const renderList = () => {
      const needle = findInput.value.trim().toLowerCase();
      filtered = allFiles.filter(
        (f) => !needle || f.toLowerCase().includes(needle)
      );
      if (selectedIndex >= filtered.length) {
        selectedIndex = Math.max(0, filtered.length - 1);
      }
      listEl.innerHTML = "";
      filtered.forEach((f, idx) => {
        const row = document.createElement("div");
        row.className = `compact-list-item${idx === selectedIndex ? " selected" : ""}`;
        row.textContent = f;
        row.addEventListener("click", () => {
          selectedIndex = idx;
          renderList();
        });
        row.addEventListener("dblclick", () => done(f));
        listEl.appendChild(row);
      });
      okBtn.disabled = filtered.length === 0;
      countEl.textContent = `${filtered.length} items`;
    };

    const acceptSelected = () => {
      if (filtered.length > 0 && filtered[selectedIndex]) {
        done(filtered[selectedIndex]);
      }
    };

    removeBtn.addEventListener("click", async () => {
      const existing = await invoke<string[]>("cmd_filter_existing_files", {
        paths: allFiles,
      });
      const existingSet = new Set(existing.map((p) => p.toLowerCase()));
      let removedCount = 0;
      for (const f of allFiles) {
        if (!existingSet.has(f.toLowerCase())) {
          removedMissing.add(f.toLowerCase());
          removedCount++;
        }
      }
      if (removedCount === 0) {
        await showMessageDialog("Select File", "All recent files exist on disk.");
        return;
      }
      allFiles = existing.sort((a, b) =>
        a.toLowerCase().localeCompare(b.toLowerCase())
      );
      renderList();
      await showMessageDialog(
        "Select File",
        `Removed ${removedCount} non-existing file(s) from the list.`
      );
    });

    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape") {
        e.preventDefault();
        done(null);
      } else if (e.key === "Enter") {
        e.preventDefault();
        acceptSelected();
      } else if (e.key === "ArrowDown" && filtered.length > 0) {
        e.preventDefault();
        selectedIndex = Math.min(filtered.length - 1, selectedIndex + 1);
        renderList();
      } else if (e.key === "ArrowUp" && filtered.length > 0) {
        e.preventDefault();
        selectedIndex = Math.max(0, selectedIndex - 1);
        renderList();
      }
    };

    window.addEventListener("keydown", onKey);
    findInput.addEventListener("input", () => {
      selectedIndex = 0;
      renderList();
    });
    okBtn.addEventListener("click", acceptSelected);
    cancelBtn.addEventListener("click", () => done(null));
    closeBtn.addEventListener("click", () => done(null));

    renderList();
    findInput.focus();
  });
}
