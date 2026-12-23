export type ToastKind = "info" | "warning" | "success";

export class ToastBanner {
  private el: HTMLDivElement;
  private timer: number | null = null;

  constructor(parent: HTMLElement) {
    this.el = document.createElement("div");
    this.el.className = "toast-banner";
    this.el.setAttribute("role", "status");
    parent.appendChild(this.el);
  }

  show(message: string, kind: ToastKind = "info", durationMs = 3800): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.el.textContent = message;
    this.el.className = `toast-banner toast-${kind} visible`;
    this.timer = window.setTimeout(() => {
      this.el.classList.remove("visible");
      this.timer = null;
    }, durationMs);
  }

  hide(): void {
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.el.classList.remove("visible");
  }
}
