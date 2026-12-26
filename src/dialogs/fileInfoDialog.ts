import type { FileMetadata } from "../types";

export interface FileInfoDialogOptions {
  fileName: string;
  filePath: string | null;
  isEncrypted: boolean;
  metadata: FileMetadata;
}

function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

export function showFileInfoDialog(
  opts: FileInfoDialogOptions
): Promise<FileMetadata | null> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "modal-dialog";
    modal.style.width = "480px";
    modal.style.maxHeight = "calc(100vh - 24px)";
    modal.style.display = "flex";
    modal.style.flexDirection = "column";

    const showUnencNote = opts.filePath !== null && !opts.isEncrypted;

    modal.innerHTML = `
      <div class="modal-header">
        <span class="modal-title">File Info</span>
        <button type="button" class="modal-close fi-x" aria-label="Close">✕</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:10px">
        <div class="muted-line fi-file" style="word-break:break-all"></div>
        <div class="form-row">
          <label class="form-label" style="width:92px" for="fiAuthor">Author:</label>
          <input id="fiAuthor" type="text" class="text-input fi-author" style="flex:1" autocomplete="off" spellcheck="false" />
        </div>
        <div class="form-row" style="align-items:flex-start">
          <label class="form-label" style="width:92px;padding-top:5px" for="fiDesc">Description:</label>
          <textarea
            id="fiDesc"
            class="text-input fi-desc"
            rows="3"
            spellcheck="false"
            style="flex:1;resize:vertical;min-height:60px;font-family:inherit"
          ></textarea>
        </div>
        <div class="form-row">
          <label class="form-label" style="width:92px" for="fiTags">Tags:</label>
          <input
            id="fiTags"
            type="text"
            class="text-input fi-tags"
            style="flex:1"
            placeholder="Comma-separated, e.g. work, finance, 2026"
            autocomplete="off"
            spellcheck="false"
          />
        </div>
        <div class="fi-tag-chips" style="display:flex;flex-wrap:wrap;gap:5px;padding-left:100px;min-height:22px"></div>
        ${
          showUnencNote
            ? `<div class="muted-line" style="font-size:8.4pt">Note: File Info metadata is saved inside encrypted <code>.sifr</code> files. Save this file as <code>.sifr</code> to persist File Info.</div>`
            : `<div class="muted-line" style="font-size:8.4pt">Saved encrypted inside this <code>.sifr</code> file and searchable via Find in Files.</div>`
        }
      </div>
      <div class="modal-footer" style="border-top:1px solid var(--border);justify-content:flex-end;gap:8px">
        <button type="button" class="btn fi-cancel">Cancel</button>
        <button type="button" class="btn primary fi-ok">OK</button>
      </div>
    `;

    const fileLabel = modal.querySelector<HTMLDivElement>(".fi-file")!;
    fileLabel.textContent = opts.filePath ?? opts.fileName;

    const authorEl = modal.querySelector<HTMLInputElement>(".fi-author")!;
    const descEl = modal.querySelector<HTMLTextAreaElement>(".fi-desc")!;
    const tagsEl = modal.querySelector<HTMLInputElement>(".fi-tags")!;
    const chipsEl = modal.querySelector<HTMLDivElement>(".fi-tag-chips")!;

    authorEl.value = opts.metadata.author || "";
    descEl.value = opts.metadata.description || "";
    tagsEl.value = (opts.metadata.tags || []).join(", ");

    const renderChips = () => {
      chipsEl.innerHTML = "";
      const tags = parseTags(tagsEl.value);
      for (const t of tags) {
        const chip = document.createElement("span");
        chip.textContent = t;
        chip.style.cssText =
          "font-size:8.2pt;padding:1px 7px;border-radius:10px;background:var(--surface-alt);border:1px solid var(--border);color:var(--text)";
        chipsEl.appendChild(chip);
      }
    };
    renderChips();
    tagsEl.addEventListener("input", renderChips);

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const finish = (result: FileMetadata | null) => {
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(result);
    };

    const accept = () => {
      finish({
        ...opts.metadata,
        author: authorEl.value.trim(),
        description: descEl.value.trim(),
        tags: parseTags(tagsEl.value),
      });
    };

    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape") {
        e.preventDefault();
        finish(null);
      } else if (e.key === "Enter" && (e.ctrlKey || document.activeElement !== descEl)) {
        e.preventDefault();
        accept();
      }
    };
    document.addEventListener("keydown", onKey);

    modal.querySelector(".fi-x")!.addEventListener("click", () => finish(null));
    modal.querySelector(".fi-cancel")!.addEventListener("click", () => finish(null));
    modal.querySelector(".fi-ok")!.addEventListener("click", accept);

    authorEl.focus();
  });
}
