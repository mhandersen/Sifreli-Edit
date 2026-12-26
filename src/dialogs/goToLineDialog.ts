export function showGoToLineDialog(
  currentLine: number,
  maxLine: number
): Promise<number | null> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const dlg = document.createElement("div");
    dlg.className = "modal-dialog";
    dlg.style.width = "340px";

    dlg.innerHTML = `
      <div class="modal-header">
        <span class="modal-title">Go to Line</span>
        <button type="button" class="modal-close goto-x" title="Close">✕</button>
      </div>
      <div class="modal-body">
        <div class="form-row">
          <label class="form-label" style="width:auto">Line number (1 - ${maxLine}):</label>
          <input type="number" class="text-input goto-input" min="1" max="${maxLine}" value="${currentLine}" />
        </div>
      </div>
      <div class="modal-footer">
        <button type="button" class="btn btn-cancel">Cancel</button>
        <button type="button" class="btn primary btn-go">Go</button>
      </div>
    `;

    backdrop.appendChild(dlg);
    document.body.appendChild(backdrop);

    const input = dlg.querySelector(".goto-input") as HTMLInputElement;

    const finish = (val: number | null) => {
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(val);
    };

    const submit = () => {
      const parsed = parseInt(input.value.trim(), 10);
      if (Number.isNaN(parsed)) {
        input.focus();
        input.select();
        return;
      }
      finish(Math.max(1, Math.min(parsed, maxLine)));
    };

    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape") {
        e.preventDefault();
        finish(null);
      } else if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    };
    document.addEventListener("keydown", onKey);

    dlg.querySelector(".goto-x")!.addEventListener("click", () => finish(null));
    dlg.querySelector(".btn-cancel")!.addEventListener("click", () => finish(null));
    dlg.querySelector(".btn-go")!.addEventListener("click", submit);

    input.focus();
    input.select();
  });
}
