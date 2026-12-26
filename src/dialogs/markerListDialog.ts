import type { MarkerEntry } from "../editor";

export interface MarkerListResult {
  selectedLine: number | null;
  clearAll: boolean;
}

export function showMarkerListDialog(
  markers: MarkerEntry[]
): Promise<MarkerListResult> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const dlg = document.createElement("div");
    dlg.className = "modal-dialog";
    dlg.style.width = "520px";

    dlg.innerHTML = `
      <div class="modal-header">
        <span class="modal-title">Marker List</span>
        <button type="button" class="modal-close ml-x" title="Close">✕</button>
      </div>
      <div class="modal-body" style="display:flex;gap:12px">
        <div class="compact-list ml-list" tabindex="0" style="flex:1;height:260px"></div>
        <div style="display:flex;flex-direction:column;gap:8px;width:105px">
          <button type="button" class="btn primary ml-goto">Go to</button>
          <button type="button" class="btn ml-clear">Clear All</button>
          <button type="button" class="btn ml-close">Close</button>
          <div style="flex:1"></div>
          <div class="muted-line ml-count" style="text-align:center">${markers.length} items</div>
        </div>
      </div>
    `;

    backdrop.appendChild(dlg);
    document.body.appendChild(backdrop);

    const listEl = dlg.querySelector(".ml-list") as HTMLDivElement;
    let selectedIdx = markers.length > 0 ? 0 : -1;

    const finish = (res: MarkerListResult) => {
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(res);
    };

    const render = () => {
      listEl.innerHTML = "";
      markers.forEach((m, idx) => {
        const row = document.createElement("div");
        row.className = "compact-list-item";
        if (idx === selectedIdx) row.classList.add("selected");
        const preview = m.text || "(blank line)";
        row.textContent = `Line ${m.line}: ${preview}`;
        row.title = row.textContent;
        row.addEventListener("click", () => {
          selectedIdx = idx;
          render();
        });
        row.addEventListener("dblclick", () => {
          finish({ selectedLine: m.line, clearAll: false });
        });
        listEl.appendChild(row);
      });
    };

    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape") {
        e.preventDefault();
        finish({ selectedLine: null, clearAll: false });
      } else if (e.key === "Enter" && selectedIdx >= 0) {
        e.preventDefault();
        finish({ selectedLine: markers[selectedIdx].line, clearAll: false });
      } else if (e.key === "ArrowDown" && selectedIdx < markers.length - 1) {
        e.preventDefault();
        selectedIdx++;
        render();
      } else if (e.key === "ArrowUp" && selectedIdx > 0) {
        e.preventDefault();
        selectedIdx--;
        render();
      }
    };
    document.addEventListener("keydown", onKey);

    dlg.querySelector(".ml-x")!.addEventListener("click", () => {
      finish({ selectedLine: null, clearAll: false });
    });
    dlg.querySelector(".ml-goto")!.addEventListener("click", () => {
      if (selectedIdx >= 0) {
        finish({ selectedLine: markers[selectedIdx].line, clearAll: false });
      }
    });
    dlg.querySelector(".ml-clear")!.addEventListener("click", () => {
      finish({ selectedLine: null, clearAll: true });
    });
    dlg.querySelector(".ml-close")!.addEventListener("click", () => {
      finish({ selectedLine: null, clearAll: false });
    });

    render();
    listEl.focus();
  });
}
