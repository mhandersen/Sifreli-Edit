import { invoke } from "@tauri-apps/api/core";

export interface PasswordGenOptions {
  length: number;
  uppercase: boolean;
  lowercase: boolean;
  numbers: boolean;
  symbols: boolean;
  customSymbols: string;
  excludeAmbiguous: boolean;
  requireEachSet: boolean;
}

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const LOWER = "abcdefghijklmnopqrstuvwxyz";
const DIGITS = "0123456789";
const DEFAULT_SYMBOLS = "!@#$%^&*()-_=+[]{};:,.<>?";
const AMBIGUOUS = new Set(["0", "O", "o", "1", "l", "I", "|"]);

// Remember settings across dialog opens within the current session
let lastOptions: PasswordGenOptions = {
  length: 20,
  uppercase: true,
  lowercase: true,
  numbers: true,
  symbols: true,
  customSymbols: DEFAULT_SYMBOLS,
  excludeAmbiguous: true,
  requireEachSet: true,
};

function randomInt(maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  const maxUint = 0xffffffff;
  const limit = maxUint - ((maxUint + 1) % maxExclusive);
  const buf = new Uint32Array(1);
  let val = 0;
  do {
    crypto.getRandomValues(buf);
    val = buf[0];
  } while (val > limit);
  return val % maxExclusive;
}

function filterChars(chars: string, excludeAmbiguous: boolean): string {
  const seen = new Set<string>();
  let out = "";
  for (const ch of chars) {
    if (excludeAmbiguous && AMBIGUOUS.has(ch)) continue;
    if (!seen.has(ch)) {
      seen.add(ch);
      out += ch;
    }
  }
  return out;
}

function buildPools(opts: PasswordGenOptions): { pools: string[]; combined: string } {
  const pools: string[] = [];
  if (opts.uppercase) {
    const s = filterChars(UPPER, opts.excludeAmbiguous);
    if (s) pools.push(s);
  }
  if (opts.lowercase) {
    const s = filterChars(LOWER, opts.excludeAmbiguous);
    if (s) pools.push(s);
  }
  if (opts.numbers) {
    const s = filterChars(DIGITS, opts.excludeAmbiguous);
    if (s) pools.push(s);
  }
  if (opts.symbols) {
    const raw = (opts.customSymbols || DEFAULT_SYMBOLS).replace(/\s+/g, "");
    const s = filterChars(raw, opts.excludeAmbiguous);
    if (s) pools.push(s);
  }
  const combined = filterChars(pools.join(""), false);
  return { pools, combined };
}

export function generatePassword(opts: PasswordGenOptions): {
  password: string;
  entropyBits: number;
} {
  const { pools, combined } = buildPools(opts);
  if (!combined) {
    return { password: "", entropyBits: 0 };
  }
  const len = Math.max(4, Math.min(128, Math.floor(opts.length) || 20));
  const chars: string[] = [];

  if (opts.requireEachSet) {
    for (const pool of pools) {
      if (chars.length < len) {
        chars.push(pool[randomInt(pool.length)]);
      }
    }
  }

  while (chars.length < len) {
    chars.push(combined[randomInt(combined.length)]);
  }

  // Fisher-Yates shuffle
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }

  const entropyBits = Math.round(len * Math.log2(combined.length));
  return { password: chars.join(""), entropyBits };
}

export function generateQuickPassword(length: number): string {
  const len = Math.max(4, Math.min(128, Math.floor(length) || 20));
  return generatePassword({
    length: len,
    uppercase: true,
    lowercase: true,
    numbers: true,
    symbols: true,
    customSymbols: DEFAULT_SYMBOLS,
    excludeAmbiguous: true,
    requireEachSet: true,
  }).password;
}

function strengthFromEntropy(bits: number): {
  pct: number;
  label: string;
  color: string;
} {
  if (bits <= 0) return { pct: 0, label: "", color: "transparent" };
  if (bits < 40) return { pct: 25, label: `${bits} bits — Weak`, color: "#EF4444" };
  if (bits < 60) return { pct: 50, label: `${bits} bits — Fair`, color: "#F59E0B" };
  if (bits < 80) return { pct: 75, label: `${bits} bits — Strong`, color: "#3B82F6" };
  return { pct: 100, label: `${bits} bits — Very Strong`, color: "#22C55E" };
}

export function showGeneratePasswordDialog(): Promise<string | null> {
  return new Promise((resolve) => {
    const opts: PasswordGenOptions = { ...lastOptions };

    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const modal = document.createElement("div");
    modal.className = "modal-dialog";
    modal.style.width = "470px";
    modal.style.maxHeight = "calc(100vh - 24px)";
    modal.style.display = "flex";
    modal.style.flexDirection = "column";

    modal.innerHTML = `
      <div class="modal-header" style="padding:10px 14px">
        <span class="modal-title">Generate Password</span>
        <button type="button" class="modal-close gp-x" aria-label="Close">✕</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:8px;padding:12px 16px;overflow-y:auto">
        <div class="form-row" style="gap:6px">
          <input
            type="text"
            class="text-input gp-output"
            autocomplete="off"
            spellcheck="false"
            style="flex:1;min-width:0;font-family:Consolas,'Lucida Console','Courier New',monospace;font-size:13.5px;letter-spacing:0.3px"
          />
          <button type="button" class="btn btn-sm gp-regen" style="flex-shrink:0" title="Generate a new password">↻ New</button>
          <button type="button" class="btn btn-sm gp-copy" style="flex-shrink:0" title="Copy to clipboard">Copy</button>
        </div>

        <div class="strength-wrap" style="margin-top:-2px">
          <div class="strength-track"><div class="strength-fill gp-str-fill"></div></div>
          <span class="muted gp-str-label" style="min-width:130px;text-align:right;font-size:8.3pt"></span>
        </div>

        <div class="form-row" style="gap:5px;flex-wrap:wrap">
          <span class="muted-line" style="margin-right:2px">Presets:</span>
          <button type="button" class="btn btn-sm gp-preset" data-preset="strong">Strong (20)</button>
          <button type="button" class="btn btn-sm gp-preset" data-preset="high">High (32)</button>
          <button type="button" class="btn btn-sm gp-preset" data-preset="alnum">Alnum (16)</button>
          <button type="button" class="btn btn-sm gp-preset" data-preset="pin">PIN (6)</button>
        </div>

        <div class="settings-group" style="margin:0;padding:8px 11px;gap:6px">
          <div class="form-row" style="gap:8px">
            <label class="form-label" style="width:62px">Length:</label>
            <input type="range" class="gp-len-range" min="4" max="128" step="1" style="flex:1" />
            <input type="number" class="text-input gp-len-num" min="4" max="128" style="width:62px;flex:none" />
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px 12px">
            <label class="cb-label"><input type="checkbox" class="gp-upper" /> Uppercase (A–Z)</label>
            <label class="cb-label"><input type="checkbox" class="gp-lower" /> Lowercase (a–z)</label>
            <label class="cb-label"><input type="checkbox" class="gp-nums" /> Numbers (0–9)</label>
            <label class="cb-label"><input type="checkbox" class="gp-syms" /> Symbols</label>
          </div>

          <div class="form-row gp-sym-row" style="gap:8px">
            <label class="form-label" style="width:62px">Symbols:</label>
            <input
              type="text"
              class="text-input gp-sym-chars"
              autocomplete="off"
              spellcheck="false"
              style="flex:1;min-width:0;font-family:Consolas,'Lucida Console',monospace;font-size:12px"
            />
          </div>

          <div style="display:flex;flex-direction:column;gap:3px">
            <label class="cb-label">
              <input type="checkbox" class="gp-ambig" />
              Exclude ambiguous (0, O, o, 1, l, I, |)
            </label>
            <label class="cb-label">
              <input type="checkbox" class="gp-req" />
              Require at least one character from each selected set
            </label>
          </div>
        </div>

        <div class="form-error gp-err" hidden></div>
      </div>
      <div class="modal-footer" style="border-top:1px solid var(--border);justify-content:flex-end;gap:8px;padding:9px 14px">
        <button type="button" class="btn gp-cancel">Cancel</button>
        <button type="button" class="btn primary gp-ok">OK</button>
      </div>
    `;

    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);

    const outEl = modal.querySelector<HTMLInputElement>(".gp-output")!;
    const regenBtn = modal.querySelector<HTMLButtonElement>(".gp-regen")!;
    const copyBtn = modal.querySelector<HTMLButtonElement>(".gp-copy")!;
    const strFill = modal.querySelector<HTMLDivElement>(".gp-str-fill")!;
    const strLabel = modal.querySelector<HTMLSpanElement>(".gp-str-label")!;
    const lenRange = modal.querySelector<HTMLInputElement>(".gp-len-range")!;
    const lenNum = modal.querySelector<HTMLInputElement>(".gp-len-num")!;
    const upperCb = modal.querySelector<HTMLInputElement>(".gp-upper")!;
    const lowerCb = modal.querySelector<HTMLInputElement>(".gp-lower")!;
    const numsCb = modal.querySelector<HTMLInputElement>(".gp-nums")!;
    const symsCb = modal.querySelector<HTMLInputElement>(".gp-syms")!;
    const symRow = modal.querySelector<HTMLDivElement>(".gp-sym-row")!;
    const symChars = modal.querySelector<HTMLInputElement>(".gp-sym-chars")!;
    const ambigCb = modal.querySelector<HTMLInputElement>(".gp-ambig")!;
    const reqCb = modal.querySelector<HTMLInputElement>(".gp-req")!;
    const errEl = modal.querySelector<HTMLDivElement>(".gp-err")!;
    const okBtn = modal.querySelector<HTMLButtonElement>(".gp-ok")!;

    const syncControlsFromOpts = () => {
      lenRange.value = String(opts.length);
      lenNum.value = String(opts.length);
      upperCb.checked = opts.uppercase;
      lowerCb.checked = opts.lowercase;
      numsCb.checked = opts.numbers;
      symsCb.checked = opts.symbols;
      symChars.value = opts.customSymbols;
      symChars.disabled = !opts.symbols;
      symRow.style.opacity = opts.symbols ? "1" : "0.5";
      ambigCb.checked = opts.excludeAmbiguous;
      reqCb.checked = opts.requireEachSet;
    };

    const regenerate = () => {
      const { password, entropyBits } = generatePassword(opts);
      outEl.value = password;
      if (!password) {
        errEl.textContent = "Select at least one character set to generate a password.";
        errEl.hidden = false;
        okBtn.disabled = true;
        copyBtn.disabled = true;
        strFill.style.width = "0%";
        strFill.style.background = "transparent";
        strLabel.textContent = "";
      } else {
        errEl.hidden = true;
        okBtn.disabled = false;
        copyBtn.disabled = false;
        const st = strengthFromEntropy(entropyBits);
        strFill.style.width = `${st.pct}%`;
        strFill.style.background = st.color;
        strLabel.textContent = st.label;
      }
    };

    syncControlsFromOpts();
    regenerate();

    lenRange.addEventListener("input", () => {
      opts.length = parseInt(lenRange.value, 10) || 20;
      lenNum.value = String(opts.length);
      regenerate();
    });
    lenNum.addEventListener("input", () => {
      const parsed = parseInt(lenNum.value, 10);
      if (!Number.isNaN(parsed)) {
        opts.length = Math.max(4, Math.min(128, parsed));
        lenRange.value = String(opts.length);
        regenerate();
      }
    });
    lenNum.addEventListener("blur", () => {
      lenNum.value = String(opts.length);
    });

    upperCb.addEventListener("change", () => {
      opts.uppercase = upperCb.checked;
      regenerate();
    });
    lowerCb.addEventListener("change", () => {
      opts.lowercase = lowerCb.checked;
      regenerate();
    });
    numsCb.addEventListener("change", () => {
      opts.numbers = numsCb.checked;
      regenerate();
    });
    symsCb.addEventListener("change", () => {
      opts.symbols = symsCb.checked;
      symChars.disabled = !opts.symbols;
      symRow.style.opacity = opts.symbols ? "1" : "0.5";
      regenerate();
    });
    symChars.addEventListener("input", () => {
      opts.customSymbols = symChars.value;
      regenerate();
    });
    ambigCb.addEventListener("change", () => {
      opts.excludeAmbiguous = ambigCb.checked;
      regenerate();
    });
    reqCb.addEventListener("change", () => {
      opts.requireEachSet = reqCb.checked;
      regenerate();
    });

    modal.querySelectorAll<HTMLButtonElement>(".gp-preset").forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = btn.dataset.preset;
        if (p === "strong") {
          opts.length = 20;
          opts.uppercase = true;
          opts.lowercase = true;
          opts.numbers = true;
          opts.symbols = true;
          opts.excludeAmbiguous = true;
          opts.requireEachSet = true;
        } else if (p === "high") {
          opts.length = 32;
          opts.uppercase = true;
          opts.lowercase = true;
          opts.numbers = true;
          opts.symbols = true;
          opts.excludeAmbiguous = false;
          opts.requireEachSet = true;
        } else if (p === "alnum") {
          opts.length = 16;
          opts.uppercase = true;
          opts.lowercase = true;
          opts.numbers = true;
          opts.symbols = false;
          opts.excludeAmbiguous = true;
          opts.requireEachSet = true;
        } else if (p === "pin") {
          opts.length = 6;
          opts.uppercase = false;
          opts.lowercase = false;
          opts.numbers = true;
          opts.symbols = false;
          opts.excludeAmbiguous = false;
          opts.requireEachSet = false;
        }
        syncControlsFromOpts();
        regenerate();
      });
    });

    regenBtn.addEventListener("click", () => regenerate());

    copyBtn.addEventListener("click", async () => {
      const val = outEl.value;
      if (!val) return;
      try {
        try {
          await invoke("cmd_copy_sensitive_text", { text: val });
        } catch {
          await navigator.clipboard.writeText(val);
        }
        copyBtn.textContent = "Copied!";
        setTimeout(() => {
          copyBtn.textContent = "Copy";
        }, 1200);
      } catch {
        outEl.select();
      }
    });

    const finish = (result: string | null) => {
      if (result !== null) {
        lastOptions = { ...opts };
      }
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve(result);
    };

    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape") {
        e.preventDefault();
        finish(null);
      } else if (e.key === "Enter" && !okBtn.disabled) {
        if (document.activeElement === regenBtn || document.activeElement === copyBtn) {
          return;
        }
        e.preventDefault();
        finish(outEl.value);
      }
    };
    document.addEventListener("keydown", onKey);

    modal.querySelector(".gp-x")!.addEventListener("click", () => finish(null));
    modal.querySelector(".gp-cancel")!.addEventListener("click", () => finish(null));
    okBtn.addEventListener("click", () => {
      if (outEl.value) finish(outEl.value);
    });

    okBtn.focus();
  });
}
