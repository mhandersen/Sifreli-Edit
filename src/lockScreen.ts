import { invoke } from "@tauri-apps/api/core";
import type { MasterVerifier } from "./types";

const MATRIX_CHARS =
  "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export class LockScreen {
  private readonly overlay: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly pwInput: HTMLInputElement;
  private readonly errorEl: HTMLDivElement;
  private readonly unlockBtn: HTMLButtonElement;
  private readonly toggleBtn: HTMLButtonElement;
  private active = false;
  private unlocking = false;
  private rainEnabled = true;
  private rafId: number | null = null;
  private drops: number[] = [];
  private lastFrame = 0;
  private verifier: MasterVerifier | null = null;
  private onUnlocked: () => void;

  constructor(overlay: HTMLElement, onUnlocked: () => void) {
    this.overlay = overlay;
    this.onUnlocked = onUnlocked;

    this.overlay.innerHTML = `
      <canvas class="lock-canvas"></canvas>
      <div class="lock-card">
        <img class="lock-logo" src="/sifreli_mark.png" alt="Sifreli Edit" />
        <h2 class="lock-title">Editor Locked</h2>
        <p class="lock-subtitle">Enter your Master Password to unlock Sifreli Edit.</p>
        <div class="pwd-input-row" style="width:100%">
          <input type="password" class="text-input lock-pw" placeholder="Master Password" autocomplete="off" />
          <button type="button" class="btn btn-sm lock-toggle">Show</button>
        </div>
        <div class="form-error lock-error" style="min-height:18px"></div>
        <button type="button" class="btn primary lock-unlock" style="width:100%;padding:8px">Unlock</button>
      </div>
    `;

    this.canvas = this.overlay.querySelector(".lock-canvas") as HTMLCanvasElement;
    this.ctx = this.canvas.getContext("2d");
    this.pwInput = this.overlay.querySelector(".lock-pw") as HTMLInputElement;
    this.errorEl = this.overlay.querySelector(".lock-error") as HTMLDivElement;
    this.unlockBtn = this.overlay.querySelector(".lock-unlock") as HTMLButtonElement;
    this.toggleBtn = this.overlay.querySelector(".lock-toggle") as HTMLButtonElement;

    this.toggleBtn.addEventListener("click", () => {
      const hidden = this.pwInput.type === "password";
      this.pwInput.type = hidden ? "text" : "password";
      this.toggleBtn.textContent = hidden ? "Hide" : "Show";
      this.pwInput.focus();
    });

    // Capture-phase window guard: block any keyboard events outside #lockOverlay while locked
    window.addEventListener(
      "keydown",
      (e) => {
        if (!this.active) return;
        if (!this.overlay.contains(e.target as Node)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.pwInput.focus();
        }
      },
      true
    );

    this.overlay.addEventListener("keydown", (e) => {
      e.stopPropagation();
    });

    this.unlockBtn.addEventListener("click", () => void this.tryUnlock());
    this.pwInput.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        if (!this.unlocking) {
          void this.tryUnlock();
        }
      }
    });

    window.addEventListener("resize", () => {
      if (this.active && this.rainEnabled) {
        this.resizeCanvas();
      }
    });
  }

  public isLocked(): boolean {
    return this.active;
  }

  public showNotice(message: string): void {
    if (!this.active) return;
    this.errorEl.textContent = message;
    this.pwInput.focus();
  }

  public lock(verifier: MasterVerifier, matrixRain: boolean): void {
    this.verifier = verifier;
    this.rainEnabled = matrixRain;
    this.active = true;
    this.pwInput.value = "";
    this.pwInput.type = "password";
    this.toggleBtn.textContent = "Show";
    this.errorEl.textContent = "";
    this.overlay.classList.remove("hidden");
    document.getElementById("app")?.classList.add("locked-hidden");
    this.canvas.style.display = matrixRain ? "block" : "none";

    if (matrixRain) {
      this.resizeCanvas();
      this.startRain();
    } else {
      this.stopRain();
    }
    setTimeout(() => this.pwInput.focus(), 30);
  }

  public unlock(): void {
    this.active = false;
    this.stopRain();
    this.pwInput.value = "";
    this.pwInput.type = "password";
    this.toggleBtn.textContent = "Show";
    this.errorEl.textContent = "";
    this.overlay.classList.add("hidden");
    document.getElementById("app")?.classList.remove("locked-hidden");
    this.onUnlocked();
  }

  private async tryUnlock(): Promise<void> {
    if (!this.verifier || this.unlocking) return;
    const pw = this.pwInput.value;
    if (!pw) {
      this.errorEl.textContent = "Please enter your Master Password.";
      return;
    }
    this.unlocking = true;
    this.unlockBtn.disabled = true;
    this.unlockBtn.textContent = "Unlocking...";
    this.pwInput.disabled = true;
    this.errorEl.textContent = "";
    try {
      const ok = await invoke<boolean>("cmd_unlock_master", {
        password: pw,
      });
      this.pwInput.value = "";
      if (ok) {
        this.unlock();
      } else {
        this.errorEl.textContent = "Incorrect Master Password.";
      }
    } catch (err) {
      this.errorEl.textContent = String(err);
    } finally {
      this.unlocking = false;
      this.unlockBtn.disabled = false;
      this.unlockBtn.textContent = "Unlock";
      this.pwInput.disabled = false;
      if (this.active) {
        this.pwInput.select();
        this.pwInput.focus();
      }
    }
  }

  private resizeCanvas(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.canvas.width = w;
    this.canvas.height = h;
    const fontSize = 15;
    const cols = Math.max(1, Math.floor(w / fontSize));
    this.drops = Array.from({ length: cols }, () => Math.floor(Math.random() * -40));
    if (this.ctx) {
      this.ctx.fillStyle = "#060b08";
      this.ctx.fillRect(0, 0, w, h);
    }
  }

  private startRain(): void {
    this.stopRain();
    this.lastFrame = 0;
    const fontSize = 15;
    const step = (ts: number) => {
      if (!this.active || !this.rainEnabled) return;
      this.rafId = requestAnimationFrame(step);
      if (ts - this.lastFrame < 48) return;
      this.lastFrame = ts;
      const ctx = this.ctx;
      if (!ctx) return;

      const w = this.canvas.width;
      const h = this.canvas.height;
      ctx.fillStyle = "rgba(6, 11, 8, 0.08)";
      ctx.fillRect(0, 0, w, h);

      ctx.font = `${fontSize}px Consolas, monospace`;
      for (let i = 0; i < this.drops.length; i++) {
        const y = this.drops[i] * fontSize;
        if (y >= 0 && y < h + fontSize) {
          const ch = MATRIX_CHARS[Math.floor(Math.random() * MATRIX_CHARS.length)];
          ctx.fillStyle = Math.random() > 0.92 ? "#bbf7d0" : "#22c55e";
          ctx.fillText(ch, i * fontSize, y);
        }
        if (y > h && Math.random() > 0.975) {
          this.drops[i] = 0;
        }
        this.drops[i]++;
      }
    };
    this.rafId = requestAnimationFrame(step);
  }

  private stopRain(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }
}
