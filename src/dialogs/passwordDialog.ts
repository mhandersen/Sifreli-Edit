export interface PasswordDialogOptions {
  title: string;
  prompt: string;
  confirm?: boolean;
  allowUseMaster?: boolean;
}

export interface PasswordDialogResult {
  accepted: boolean;
  password: string;
  useMaster: boolean;
}

function evaluateStrength(pwd: string): { score: number; label: string; color: string } {
  if (!pwd) return { score: 0, label: "", color: "transparent" };
  let score = 0;
  if (pwd.length >= 8) score += 1;
  if (pwd.length >= 12) score += 1;
  const variety =
    (/[a-z]/.test(pwd) ? 1 : 0) +
    (/[A-Z]/.test(pwd) ? 1 : 0) +
    (/[0-9]/.test(pwd) ? 1 : 0) +
    (/[^a-zA-Z0-9]/.test(pwd) ? 1 : 0);
  if (variety >= 2) score += 1;
  if (variety >= 3 && pwd.length >= 10) score += 1;
  const clamped = Math.max(1, Math.min(4, score));
  const map: Record<number, { label: string; color: string }> = {
    1: { label: "Weak", color: "#EF4444" },
    2: { label: "Fair", color: "#F59E0B" },
    3: { label: "Good", color: "#3B82F6" },
    4: { label: "Strong", color: "#22C55E" },
  };
  return { score: clamped, ...map[clamped] };
}

export function showPasswordDialog(
  opts: PasswordDialogOptions
): Promise<PasswordDialogResult> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "modal-box";
    modal.style.width = "420px";

    const confirmHtml = opts.confirm
      ? `
        <div class="form-row">
          <label for="pwdConfirm">Confirm Password:</label>
          <input id="pwdConfirm" type="password" autocomplete="off" />
        </div>
        <div class="form-row strength-row">
          <label>Strength:</label>
          <div class="strength-wrap">
            <div class="strength-track"><div id="strengthFill" class="strength-fill"></div></div>
            <span id="strengthLabel" class="muted"></span>
          </div>
        </div>
      `
      : "";

    const masterBtnHtml = opts.allowUseMaster
      ? `<button type="button" id="btnUseMaster" class="btn">Use Master Password</button>`
      : "";

    modal.innerHTML = `
      <div class="modal-header">
        <span class="modal-title"></span>
        <button type="button" class="modal-close" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">
        <p class="modal-prompt"></p>
        <div class="form-row">
          <label for="pwdInput">Password:</label>
          <div class="pwd-input-row">
            <input id="pwdInput" type="password" autocomplete="off" />
            <button type="button" id="btnShowPwd" class="btn btn-sm">Show</button>
          </div>
        </div>
        ${confirmHtml}
        <div id="pwdError" class="form-error" hidden></div>
      </div>
      <div class="modal-footer">
        <div class="modal-footer-left">${masterBtnHtml}</div>
        <div class="modal-footer-right">
          <button type="button" id="btnOk" class="btn btn-primary">OK</button>
          <button type="button" id="btnCancel" class="btn">Cancel</button>
        </div>
      </div>
    `;

    modal.querySelector(".modal-title")!.textContent = opts.title;
    modal.querySelector(".modal-prompt")!.textContent = opts.prompt;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const pwdInput = modal.querySelector<HTMLInputElement>("#pwdInput")!;
    const confirmInput = modal.querySelector<HTMLInputElement>("#pwdConfirm");
    const showBtn = modal.querySelector<HTMLButtonElement>("#btnShowPwd")!;
    const okBtn = modal.querySelector<HTMLButtonElement>("#btnOk")!;
    const cancelBtn = modal.querySelector<HTMLButtonElement>("#btnCancel")!;
    const closeBtn = modal.querySelector<HTMLButtonElement>(".modal-close")!;
    const useMasterBtn = modal.querySelector<HTMLButtonElement>("#btnUseMaster");
    const errEl = modal.querySelector<HTMLDivElement>("#pwdError")!;
    const strengthFill = modal.querySelector<HTMLDivElement>("#strengthFill");
    const strengthLabel = modal.querySelector<HTMLSpanElement>("#strengthLabel");

    let showing = false;
    showBtn.addEventListener("click", () => {
      showing = !showing;
      const mode = showing ? "text" : "password";
      pwdInput.type = mode;
      if (confirmInput) confirmInput.type = mode;
      showBtn.textContent = showing ? "Hide" : "Show";
    });

    if (opts.confirm && strengthFill && strengthLabel) {
      pwdInput.addEventListener("input", () => {
        const res = evaluateStrength(pwdInput.value);
        strengthFill.style.width = `${(res.score / 4) * 100}%`;
        strengthFill.style.backgroundColor = res.color;
        strengthLabel.textContent = res.label;
      });
    }

    const done = (result: PasswordDialogResult) => {
      pwdInput.value = "";
      if (confirmInput) confirmInput.value = "";
      window.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(result);
    };

    const validateAndAccept = () => {
      const pwd = pwdInput.value;
      if (!pwd) {
        errEl.textContent = "Password cannot be empty.";
        errEl.hidden = false;
        pwdInput.focus();
        return;
      }
      if (opts.confirm && confirmInput && pwd !== confirmInput.value) {
        errEl.textContent = "Passwords do not match. Please try again.";
        errEl.hidden = false;
        confirmInput.select();
        confirmInput.focus();
        return;
      }
      done({ accepted: true, password: pwd, useMaster: false });
    };

    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape") {
        e.preventDefault();
        done({ accepted: false, password: "", useMaster: false });
      } else if (e.key === "Enter") {
        e.preventDefault();
        validateAndAccept();
      }
    };

    window.addEventListener("keydown", onKey);
    okBtn.addEventListener("click", validateAndAccept);
    cancelBtn.addEventListener("click", () =>
      done({ accepted: false, password: "", useMaster: false })
    );
    closeBtn.addEventListener("click", () =>
      done({ accepted: false, password: "", useMaster: false })
    );
    useMasterBtn?.addEventListener("click", () =>
      done({ accepted: true, password: "", useMaster: true })
    );

    pwdInput.focus();
  });
}
