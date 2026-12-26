export type UnsavedChoice = "save" | "discard" | "cancel";

export function showUnsavedDialog(fileName: string): Promise<UnsavedChoice> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "modal-box";
    modal.style.width = "400px";
    modal.innerHTML = `
      <div class="modal-header">
        <span class="modal-title">Unsaved Changes</span>
        <button type="button" class="modal-close" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">
        <p class="modal-prompt"></p>
      </div>
      <div class="modal-footer">
        <div class="modal-footer-left"></div>
        <div class="modal-footer-right">
          <button type="button" id="btnSave" class="btn btn-primary">Save</button>
          <button type="button" id="btnDiscard" class="btn">Discard</button>
          <button type="button" id="btnCancel" class="btn">Cancel</button>
        </div>
      </div>
    `;
    modal.querySelector(".modal-prompt")!.textContent =
      `'${fileName}' has unsaved changes. Do you want to save them before closing?`;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const done = (choice: UnsavedChoice) => {
      window.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(choice);
    };

    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape") {
        e.preventDefault();
        done("cancel");
      }
    };

    window.addEventListener("keydown", onKey);
    modal.querySelector("#btnSave")!.addEventListener("click", () => done("save"));
    modal.querySelector("#btnDiscard")!.addEventListener("click", () => done("discard"));
    modal.querySelector("#btnCancel")!.addEventListener("click", () => done("cancel"));
    modal.querySelector(".modal-close")!.addEventListener("click", () => done("cancel"));
    (modal.querySelector("#btnSave") as HTMLButtonElement).focus();
  });
}

export function showMessageDialog(title: string, message: string): Promise<void> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "modal-box";
    modal.style.width = "400px";
    modal.innerHTML = `
      <div class="modal-header">
        <span class="modal-title"></span>
        <button type="button" class="modal-close" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">
        <p class="modal-prompt" style="white-space: pre-wrap;"></p>
      </div>
      <div class="modal-footer">
        <div class="modal-footer-left"></div>
        <div class="modal-footer-right">
          <button type="button" id="btnOk" class="btn btn-primary">OK</button>
        </div>
      </div>
    `;
    modal.querySelector(".modal-title")!.textContent = title;
    modal.querySelector(".modal-prompt")!.textContent = message;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const done = () => {
      window.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve();
    };
    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        done();
      }
    };
    window.addEventListener("keydown", onKey);
    modal.querySelector("#btnOk")!.addEventListener("click", done);
    modal.querySelector(".modal-close")!.addEventListener("click", done);
    (modal.querySelector("#btnOk") as HTMLButtonElement).focus();
  });
}

export function showConfirmDialog(
  title: string,
  message: string,
  confirmLabel = "OK",
  cancelLabel = "Cancel"
): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "modal-box";
    modal.style.width = "430px";
    modal.innerHTML = `
      <div class="modal-header">
        <span class="modal-title"></span>
        <button type="button" class="modal-close" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">
        <p class="modal-prompt" style="white-space: pre-wrap;"></p>
      </div>
      <div class="modal-footer">
        <div class="modal-footer-left"></div>
        <div class="modal-footer-right">
          <button type="button" id="btnConfirm" class="btn btn-primary"></button>
          <button type="button" id="btnCancel" class="btn"></button>
        </div>
      </div>
    `;
    modal.querySelector(".modal-title")!.textContent = title;
    modal.querySelector(".modal-prompt")!.textContent = message;
    const confirmBtn = modal.querySelector<HTMLButtonElement>("#btnConfirm")!;
    const cancelBtn = modal.querySelector<HTMLButtonElement>("#btnCancel")!;
    confirmBtn.textContent = confirmLabel;
    cancelBtn.textContent = cancelLabel;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const done = (ok: boolean) => {
      window.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(ok);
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
    confirmBtn.addEventListener("click", () => done(true));
    cancelBtn.addEventListener("click", () => done(false));
    modal.querySelector(".modal-close")!.addEventListener("click", () => done(false));
    cancelBtn.focus();
  });
}

export type ExternalChangeChoice = "reload" | "keep" | "cancel";

export function showExternalChangeDialog(
  fileName: string,
  hasUnsaved: boolean,
  fromSave: boolean
): Promise<ExternalChangeChoice> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "modal-box";
    modal.style.width = "460px";

    const warnUnsaved = hasUnsaved
      ? "\n\nWarning: You have unsaved changes in this tab that will be lost if you reload."
      : "";
    const promptText = fromSave
      ? `'${fileName}' has been modified outside Sifreli Edit.${warnUnsaved}\n\nReload from disk, overwrite the file on disk with your current buffer, or cancel saving?`
      : `'${fileName}' has been modified outside Sifreli Edit.${warnUnsaved}\n\nDo you want to reload it from disk?`;

    const keepLabel = fromSave ? "Overwrite Disk" : "Keep Current";
    const cancelBtnHtml = fromSave
      ? `<button type="button" id="btnExtCancel" class="btn">Cancel</button>`
      : "";

    modal.innerHTML = `
      <div class="modal-header">
        <span class="modal-title">File Changed on Disk</span>
        <button type="button" class="modal-close" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">
        <p class="modal-prompt" style="white-space: pre-wrap;"></p>
      </div>
      <div class="modal-footer">
        <div class="modal-footer-left"></div>
        <div class="modal-footer-right">
          <button type="button" id="btnExtReload" class="btn btn-primary">Reload</button>
          <button type="button" id="btnExtKeep" class="btn"></button>
          ${cancelBtnHtml}
        </div>
      </div>
    `;
    modal.querySelector(".modal-prompt")!.textContent = promptText;
    const reloadBtn = modal.querySelector<HTMLButtonElement>("#btnExtReload")!;
    const keepBtn = modal.querySelector<HTMLButtonElement>("#btnExtKeep")!;
    const cancelBtn = modal.querySelector<HTMLButtonElement>("#btnExtCancel");
    keepBtn.textContent = keepLabel;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const done = (choice: ExternalChangeChoice) => {
      window.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(choice);
    };
    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape") {
        e.preventDefault();
        done("cancel");
      }
    };
    window.addEventListener("keydown", onKey);
    reloadBtn.addEventListener("click", () => done("reload"));
    keepBtn.addEventListener("click", () => done("keep"));
    cancelBtn?.addEventListener("click", () => done("cancel"));
    modal.querySelector(".modal-close")!.addEventListener("click", () => done("cancel"));
    (cancelBtn ?? keepBtn).focus();
  });
}
