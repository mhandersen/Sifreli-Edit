import { invoke } from "@tauri-apps/api/core";

interface AppInfo {
  name: string;
  version: string;
  author: string;
  company: string;
  website: string;
  manual_url: string;
  license: string;
  license_url: string;
  kdf: string;
  cipher: string;
}

export async function showAboutDialog(): Promise<void> {
  const info = await invoke<AppInfo>("get_app_info");

  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const dlg = document.createElement("div");
    dlg.className = "modal-dialog";
    dlg.style.width = "410px";

    dlg.innerHTML = `
      <div class="modal-header">
        <span class="modal-title">About ${info.name}</span>
        <button type="button" class="modal-close ab-x" title="Close">✕</button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;padding:20px 24px">
        <img src="/sifreli_logo.png" alt="${info.name}" style="max-width:210px;max-height:110px;object-fit:contain" />
        <div style="font-size:11.5pt;font-weight:700">${info.name} ${info.version} (64-bit)</div>
        <div style="font-size:9.2pt">&copy; ${info.author} (${info.company})</div>
        <a href="#" class="about-link ab-web">sifreliedit.com</a>
        <div class="about-license-box">
          <div style="font-weight:600;font-size:8.8pt;margin-bottom:2px">GNU General Public License</div>
          <div class="muted-line" style="font-size:8.2pt;line-height:1.4;text-align:left">
            This program is free software; you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation; either version 3 of the License, or (at your option) any later version.<br/><br/>
            This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
          </div>
          <a href="#" class="about-link ab-lic" style="margin-top:4px">https://www.gnu.org/licenses/</a>
        </div>
        <div class="muted-line" style="line-height:1.45">
          Encryption: ${info.cipher} + ${info.kdf}<br/>
          Engine: Rust + Tauri v2 (Windows WebView2)
        </div>
      </div>
      <div class="modal-footer" style="border-top:1px solid var(--border);justify-content:flex-end">
        <button type="button" class="btn primary ab-ok">OK</button>
      </div>
    `;

    backdrop.appendChild(dlg);
    document.body.appendChild(backdrop);

    const finish = () => {
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve();
    };

    const onKey = (e: KeyboardEvent) => {
      const backdrops = document.querySelectorAll(".modal-backdrop");
      if (backdrops[backdrops.length - 1] !== backdrop) return;
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        finish();
      }
    };
    document.addEventListener("keydown", onKey);

    dlg.querySelector(".ab-web")!.addEventListener("click", (e) => {
      e.preventDefault();
      void invoke("cmd_open_help_link", { target: "website" });
    });
    dlg.querySelector(".ab-lic")!.addEventListener("click", (e) => {
      e.preventDefault();
      void invoke("cmd_open_help_link", { target: "license" });
    });
    dlg.querySelector(".ab-x")!.addEventListener("click", finish);
    dlg.querySelector(".ab-ok")!.addEventListener("click", finish);
    (dlg.querySelector(".ab-ok") as HTMLButtonElement).focus();
  });
}
