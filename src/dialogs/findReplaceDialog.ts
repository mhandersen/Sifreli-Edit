import { showMessageDialog } from "./confirmDialog";

export interface FindReplaceState {
  query: string;
  replacement: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  wrap: boolean;
}

export interface FindReplaceCallbacks {
  getTabCount: () => number;
  onSyncState: (state: FindReplaceState) => void;
  onFindNext: () => void;
  onFindPrev: () => void;
  onReplace: (replacement: string) => void;
  onReplaceAll: (replacement: string) => void;
  onReplaceAllOpenFiles: (replacement: string) => void;
}

export class FindReplacePanel {
  private readonly root: HTMLDivElement;
  private readonly titleEl: HTMLSpanElement;
  private readonly findInput: HTMLInputElement;
  private readonly replaceRow: HTMLDivElement;
  private readonly replaceInput: HTMLInputElement;
  private readonly replaceBtnRow: HTMLDivElement;
  private readonly caseCb: HTMLInputElement;
  private readonly wordCb: HTMLInputElement;
  private readonly wrapCb: HTMLInputElement;
  private readonly callbacks: FindReplaceCallbacks;

  constructor(callbacks: FindReplaceCallbacks) {
    this.callbacks = callbacks;

    this.root = document.createElement("div");
    this.root.className = "floating-dialog hidden";
    this.root.style.width = "540px";
    this.root.style.top = "68px";
    this.root.style.right = "28px";

    this.root.innerHTML = `
      <div class="floating-header">
        <span class="floating-title">Find</span>
        <button type="button" class="floating-close" title="Close">✕</button>
      </div>
      <div class="floating-body">
        <div class="form-row">
          <label class="form-label">Find what:</label>
          <input type="text" class="text-input fr-find" autocomplete="off" spellcheck="false" />
        </div>
        <div class="form-row fr-replace-row">
          <label class="form-label">Replace with:</label>
          <input type="text" class="text-input fr-replace" autocomplete="off" spellcheck="false" />
        </div>
        <div class="checkbox-row">
          <label class="cb-label"><input type="checkbox" class="fr-case" /> Match case</label>
          <label class="cb-label"><input type="checkbox" class="fr-word" /> Whole word</label>
          <label class="cb-label"><input type="checkbox" class="fr-wrap" checked /> Wrap around</label>
        </div>
        <div class="btn-row">
          <button type="button" class="btn primary fr-next">Find Next</button>
          <button type="button" class="btn fr-prev">Find Previous</button>
          <div style="flex:1"></div>
          <button type="button" class="btn fr-close">Close</button>
        </div>
        <div class="btn-row fr-replace-btns">
          <button type="button" class="btn fr-rep">Replace</button>
          <button type="button" class="btn fr-rep-all">Replace All</button>
          <button type="button" class="btn fr-rep-files">Replace in All Open Files</button>
        </div>
      </div>
    `;

    document.body.appendChild(this.root);

    this.titleEl = this.root.querySelector(".floating-title") as HTMLSpanElement;
    this.findInput = this.root.querySelector(".fr-find") as HTMLInputElement;
    this.replaceRow = this.root.querySelector(".fr-replace-row") as HTMLDivElement;
    this.replaceInput = this.root.querySelector(".fr-replace") as HTMLInputElement;
    this.replaceBtnRow = this.root.querySelector(".fr-replace-btns") as HTMLDivElement;
    this.caseCb = this.root.querySelector(".fr-case") as HTMLInputElement;
    this.wordCb = this.root.querySelector(".fr-word") as HTMLInputElement;
    this.wrapCb = this.root.querySelector(".fr-wrap") as HTMLInputElement;

    const header = this.root.querySelector(".floating-header") as HTMLElement;
    makeDraggable(this.root, header);

    this.root.querySelector(".floating-close")!.addEventListener("click", () => this.hide());
    this.root.querySelector(".fr-close")!.addEventListener("click", () => this.hide());
    this.root.querySelector(".fr-next")!.addEventListener("click", () => {
      this.sync();
      this.callbacks.onFindNext();
    });
    this.root.querySelector(".fr-prev")!.addEventListener("click", () => {
      this.sync();
      this.callbacks.onFindPrev();
    });
    this.root.querySelector(".fr-rep")!.addEventListener("click", () => {
      this.sync();
      this.callbacks.onReplace(this.replaceInput.value);
    });
    this.root.querySelector(".fr-rep-all")!.addEventListener("click", () => {
      this.sync();
      this.callbacks.onReplaceAll(this.replaceInput.value);
    });
    this.root.querySelector(".fr-rep-files")!.addEventListener("click", async () => {
      this.sync();
      const query = this.findInput.value;
      if (!query) return;
      const replacement = this.replaceInput.value;
      const count = this.callbacks.getTabCount();
      const confirmed = await showConfirmYesNo(
        "Replace in All Open Files",
        `Replace all occurrences of "${query}" with "${replacement}" across ${count} open file(s)?`
      );
      if (confirmed) {
        this.callbacks.onReplaceAllOpenFiles(replacement);
      }
    });

    this.findInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.sync();
        if (e.shiftKey) this.callbacks.onFindPrev();
        else this.callbacks.onFindNext();
      } else if (e.key === "Escape") {
        e.preventDefault();
        this.hide();
      }
    });

    this.replaceInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.sync();
        this.callbacks.onReplace(this.replaceInput.value);
      }
    });

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !this.root.classList.contains("hidden")) {
        // Don't steal Escape if a modal dialog is open on top
        if (document.querySelector(".modal-backdrop")) return;
        e.preventDefault();
        this.hide();
      }
    });
  }

  public show(
    replaceMode: boolean,
    state: Partial<FindReplaceState>
  ): void {
    this.titleEl.textContent = replaceMode ? "Replace" : "Find";
    this.replaceRow.style.display = replaceMode ? "flex" : "none";
    this.replaceBtnRow.style.display = replaceMode ? "flex" : "none";

    if (state.query !== undefined) this.findInput.value = state.query;
    if (state.replacement !== undefined) this.replaceInput.value = state.replacement;
    if (state.caseSensitive !== undefined) this.caseCb.checked = state.caseSensitive;
    if (state.wholeWord !== undefined) this.wordCb.checked = state.wholeWord;
    if (state.wrap !== undefined) this.wrapCb.checked = state.wrap;

    this.root.classList.remove("hidden");
    constrainFloatingToViewport(this.root);
    this.findInput.focus();
    this.findInput.select();
  }

  public hide(): void {
    this.root.classList.add("hidden");
  }

  public clearAndHide(): void {
    this.findInput.value = "";
    this.replaceInput.value = "";
    this.root.classList.add("hidden");
  }

  private sync(): void {
    this.callbacks.onSyncState({
      query: this.findInput.value,
      replacement: this.replaceInput.value,
      caseSensitive: this.caseCb.checked,
      wholeWord: this.wordCb.checked,
      wrap: this.wrapCb.checked,
    });
  }
}

export function constrainFloatingToViewport(el: HTMLElement): void {
  const margin = 12;
  const topMin = 32;
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;

  const maxW = Math.max(320, window.innerWidth - margin * 2);
  const maxH = Math.max(260, window.innerHeight - topMin - margin);

  let width = Math.min(rect.width, maxW);
  let height = Math.min(rect.height, maxH);
  let left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
  let top = Math.max(topMin, Math.min(rect.top, window.innerHeight - height - margin));

  el.style.right = "auto";
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  el.style.maxWidth = `${Math.max(320, Math.floor(window.innerWidth - left - margin))}px`;
  el.style.maxHeight = `${Math.max(260, Math.floor(window.innerHeight - top - margin))}px`;
  if (rect.width > maxW) el.style.width = `${Math.floor(maxW)}px`;
  if (rect.height > maxH) el.style.height = `${Math.floor(maxH)}px`;
}

export function makeDraggable(el: HTMLElement, handle: HTMLElement): void {
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;

  handle.addEventListener("mousedown", (e) => {
    if ((e.target as HTMLElement).closest("button")) return;
    dragging = true;
    const rect = el.getBoundingClientRect();
    el.style.right = "auto";
    el.style.left = `${rect.left}px`;
    el.style.top = `${rect.top}px`;
    startX = e.clientX;
    startY = e.clientY;
    origLeft = rect.left;
    origTop = rect.top;
    e.preventDefault();
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const margin = 12;
    const topMin = 32;
    const rect = el.getBoundingClientRect();
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxTop = Math.max(topMin, window.innerHeight - rect.height - margin);
    const nextLeft = Math.max(margin, Math.min(origLeft + dx, maxLeft));
    const nextTop = Math.max(topMin, Math.min(origTop + dy, maxTop));
    el.style.left = `${Math.round(nextLeft)}px`;
    el.style.top = `${Math.round(nextTop)}px`;
    el.style.maxWidth = `${Math.max(320, Math.floor(window.innerWidth - nextLeft - margin))}px`;
    el.style.maxHeight = `${Math.max(260, Math.floor(window.innerHeight - nextTop - margin))}px`;
  });

  window.addEventListener("mouseup", () => {
    dragging = false;
  });

  window.addEventListener("resize", () => {
    if (!el.classList.contains("hidden")) {
      constrainFloatingToViewport(el);
    }
  });
}

function showConfirmYesNo(title: string, message: string): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    const dlg = document.createElement("div");
    dlg.className = "modal-dialog";
    dlg.style.width = "440px";
    dlg.innerHTML = `
      <div class="modal-header">
        <span class="modal-title"></span>
        <button type="button" class="modal-close yn-x" title="Close">✕</button>
      </div>
      <div class="modal-body"><p class="modal-prompt"></p></div>
      <div class="modal-footer">
        <button type="button" class="btn btn-no">No</button>
        <button type="button" class="btn primary btn-yes">Yes</button>
      </div>
    `;
    (dlg.querySelector(".modal-title") as HTMLElement).textContent = title;
    (dlg.querySelector(".modal-prompt") as HTMLElement).textContent = message;
    backdrop.appendChild(dlg);
    document.body.appendChild(backdrop);

    const finish = (val: boolean) => {
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(val);
    };
    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    };
    document.addEventListener("keydown", onKey);
    dlg.querySelector(".yn-x")!.addEventListener("click", () => finish(false));
    dlg.querySelector(".btn-no")!.addEventListener("click", () => finish(false));
    dlg.querySelector(".btn-yes")!.addEventListener("click", () => finish(true));
    (dlg.querySelector(".btn-no") as HTMLButtonElement).focus();
  });
}

// Re-export to keep unused-import clean if needed
export { showMessageDialog };
