import { invoke } from "@tauri-apps/api/core";
import {
  THEMES,
  THEME_DESCRIPTIONS,
  THEME_LABELS,
  normalizeThemeId,
  sanitizeHexColor,
  type ThemePalette,
} from "../themes";
import type { AppSettings, MasterVerifier } from "../types";
import { showMessageDialog } from "./confirmDialog";
import { showPasswordDialog } from "./passwordDialog";

interface ColorAreaSpec {
  label: string;
  fgKey: keyof ThemePalette | null;
  bgKey: keyof ThemePalette | null;
}

const COLOR_AREAS: ColorAreaSpec[] = [
  { label: "Text", fgKey: "editor_fg", bgKey: "editor_bg" },
  { label: "Active line", fgKey: null, bgKey: "current_line" },
  { label: "Text selection", fgKey: "selection_fg", bgKey: "selection_bg" },
  { label: "Line number", fgKey: "gutter_fg", bgKey: "gutter_bg" },
  { label: "Ruler", fgKey: "ruler_fg", bgKey: "ruler_bg" },
  { label: "Cursor indicator", fgKey: "cursor_indicator_fg", bgKey: null },
  { label: "Marker", fgKey: "marker_fg", bgKey: "marker_bg" },
  { label: "Multi-line caret", fgKey: "multi_caret_fg", bgKey: null },
];

type PageId = "general" | "edit" | "print" | "visual" | "colors" | "files" | "security";

export interface SettingsDialogResult {
  saved: boolean;
  settings: AppSettings;
  masterUnlocked: boolean;
  masterVerifier: MasterVerifier | null;
}

export function showSettingsDialog(
  initialSettings: AppSettings,
  initialMasterUnlocked: boolean
): Promise<SettingsDialogResult> {
  return new Promise((resolve) => {
    // Deep clone draft settings so Cancel leaves original untouched
    const draft: AppSettings = JSON.parse(JSON.stringify(initialSettings));
    if (!draft.color_overrides || typeof draft.color_overrides !== "object") {
      draft.color_overrides = {};
    }
    let masterUnlocked = initialMasterUnlocked;
    let activePage: PageId = "general";
    let selectedColorIdx = 0;

    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";

    const dlg = document.createElement("div");
    dlg.className = "modal-dialog settings-dialog";
    dlg.style.width = "740px";
    dlg.style.height = "520px";
    dlg.style.display = "flex";
    dlg.style.flexDirection = "column";

    dlg.innerHTML = `
      <div class="modal-header">
        <span class="modal-title">Settings</span>
        <button type="button" class="modal-close st-x" title="Close">✕</button>
      </div>
      <div class="settings-body">
        <nav class="settings-tree">
          <button type="button" class="tree-item active" data-page="general">General</button>
          <button type="button" class="tree-item tree-child" data-page="edit">Edit</button>
          <button type="button" class="tree-item tree-child" data-page="print">Print</button>
          <button type="button" class="tree-item" data-page="visual">Visual</button>
          <button type="button" class="tree-item tree-child" data-page="colors">Colors</button>
          <button type="button" class="tree-item" data-page="files">Files</button>
          <button type="button" class="tree-item" data-page="security">Security</button>
        </nav>
        <div class="settings-content"></div>
      </div>
      <div class="modal-footer" style="border-top:1px solid var(--border);justify-content:flex-end">
        <button type="button" class="btn st-cancel">Cancel</button>
        <button type="button" class="btn primary st-ok">OK</button>
      </div>
    `;

    backdrop.appendChild(dlg);
    document.body.appendChild(backdrop);

    const treeBtns = Array.from(
      dlg.querySelectorAll<HTMLButtonElement>(".tree-item")
    );
    const contentEl = dlg.querySelector(".settings-content") as HTMLDivElement;

    const currentThemeId = (): string => normalizeThemeId(draft.theme);

    const getThemeOverrides = (): Record<string, string> => {
      const tid = currentThemeId();
      if (!draft.color_overrides[tid]) draft.color_overrides[tid] = {};
      return draft.color_overrides[tid];
    };

    const renderPage = () => {
      treeBtns.forEach((b) =>
        b.classList.toggle("active", b.dataset.page === activePage)
      );
      contentEl.innerHTML = "";

      if (activePage === "general") {
        contentEl.innerHTML = `
          <div class="settings-group">
            <div class="settings-group-title">Language</div>
            <div class="form-row">
              <label class="form-label">Interface language:</label>
              <select class="select-input st-lang">
                <option value="en">English</option>
                <option value="da" disabled>Dansk (coming soon)</option>
              </select>
            </div>
            <div class="muted-line">Additional interface translations are planned for a future release.</div>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">File Info</div>
            <div class="form-row">
              <label class="form-label" style="width:140px">Default author:</label>
              <input type="text" class="text-input st-author" placeholder="Optional" style="flex:1" autocomplete="off" />
            </div>
            <div class="muted-line">Automatically pre-filled as the Author in File Info for new files.</div>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Startup</div>
            <label class="cb-label">
              <input type="checkbox" class="st-reload" />
              Reload working files on startup
            </label>
            <div class="muted-line">Automatically re-open the files that were open when Sifreli Edit was last closed.</div>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Transfer Settings</div>
            <div class="btn-row" style="gap:8px">
              <button type="button" class="btn st-export">Export Settings...</button>
              <button type="button" class="btn st-import">Import Settings...</button>
            </div>
            <div class="muted-line st-transfer-msg">Export editor settings to a JSON file (Master Password and local folder paths are never exported).</div>
          </div>
        `;
        const langSel = contentEl.querySelector(".st-lang") as HTMLSelectElement;
        langSel.value = draft.language || "en";
        langSel.addEventListener("change", () => {
          draft.language = langSel.value;
        });

        const authorEl = contentEl.querySelector(".st-author") as HTMLInputElement;
        authorEl.value = draft.default_author || "";
        authorEl.addEventListener("input", () => {
          draft.default_author = authorEl.value;
        });

        const reloadCb = contentEl.querySelector(".st-reload") as HTMLInputElement;
        reloadCb.checked = Boolean(draft.reload_files_on_startup);
        reloadCb.addEventListener("change", () => {
          draft.reload_files_on_startup = reloadCb.checked;
        });

        const transferMsg = contentEl.querySelector(".st-transfer-msg") as HTMLDivElement;

        contentEl.querySelector(".st-export")!.addEventListener("click", async () => {
          try {
            const dest = await invoke<string | null>("cmd_pick_save_file", {
              title: "Export Settings",
              defaultPath: "sifreli-edit-settings.json",
              filters: [{ name: "JSON Files (*.json)", extensions: ["json"] }],
              enforceSifr: false,
            });
            if (!dest) return;
            await invoke("cmd_export_settings", {
              path: dest,
              exportSettings: draft,
            });
            transferMsg.textContent = `Settings exported to ${dest}`;
          } catch (err) {
            await showMessageDialog("Export Settings", String(err));
          }
        });

        contentEl.querySelector(".st-import")!.addEventListener("click", async () => {
          try {
            const picked = await invoke<string[]>("cmd_pick_open_files", {
              title: "Import Settings",
              multiple: false,
              filters: [{ name: "JSON Files (*.json)", extensions: ["json"] }],
            });
            const src = picked[0];
            if (!src) return;
            const imported = await invoke<AppSettings>("cmd_import_settings", {
              path: src,
            });
            // Preserve this computer's local Master Password and local folder paths
            const localMasterEnabled = draft.master_password_enabled;
            const localMasterVerifier = draft.master_password_verifier;
            const localAutoMaster = draft.auto_encrypt_with_master;
            const localWorkingFolder = draft.working_folder;
            const localBackupOnSave = draft.backup_on_save;
            const localBackupFolder = draft.backup_folder;
            const localArchiveFolder = draft.archive_folder;

            for (const key of Object.keys(draft)) {
              delete draft[key];
            }
            Object.assign(draft, imported);
            draft.master_password_enabled = localMasterEnabled;
            draft.master_password_verifier = localMasterVerifier;
            draft.auto_encrypt_with_master = localAutoMaster;
            draft.working_folder = localWorkingFolder;
            draft.backup_on_save = localBackupOnSave;
            draft.backup_folder = localBackupFolder;
            draft.archive_folder = localArchiveFolder;

            if (!draft.color_overrides || typeof draft.color_overrides !== "object") {
              draft.color_overrides = {};
            }
            renderPage();
            const msgEl = contentEl.querySelector(".st-transfer-msg") as HTMLDivElement | null;
            if (msgEl) {
              msgEl.textContent = `Settings imported from ${src} (local Master Password and folder paths unchanged). Click OK to apply and save.`;
            }
          } catch (err) {
            await showMessageDialog("Import Settings", String(err));
          }
        });
      } else if (activePage === "edit") {
        const useSpaces = Boolean(draft.tab_use_spaces);
        const spacesCount = Math.max(
          1,
          Math.min(16, Number(draft.tab_spaces_count) || 6)
        );
        draft.tab_spaces_count = spacesCount;

        contentEl.innerHTML = `
          <div class="settings-group">
            <div class="settings-group-title">Tab Key</div>
            <div style="display:flex;flex-direction:column;gap:8px">
              <label class="cb-label">
                <input type="radio" name="edTabMode" value="tab" class="ed-tab-char" />
                Insert Tab character (<code>\\t</code>)
              </label>
              <label class="cb-label">
                <input type="radio" name="edTabMode" value="spaces" class="ed-tab-spaces" />
                Insert spaces instead of Tab
              </label>
              <div class="form-row" style="margin-top:4px">
                <label class="form-label" style="width:185px">Number of spaces / Tab width:</label>
                <input type="number" class="text-input ed-tab-count" min="1" max="16" style="max-width:90px" />
                <span class="muted-line">(1–16 spaces, default: 6)</span>
              </div>
              <div class="muted-line ed-tab-hint"></div>
            </div>
          </div>
        `;

        const radioTab = contentEl.querySelector(".ed-tab-char") as HTMLInputElement;
        const radioSpaces = contentEl.querySelector(".ed-tab-spaces") as HTMLInputElement;
        const countEl = contentEl.querySelector(".ed-tab-count") as HTMLInputElement;
        const hintEl = contentEl.querySelector(".ed-tab-hint") as HTMLDivElement;

        radioTab.checked = !useSpaces;
        radioSpaces.checked = useSpaces;
        countEl.value = String(spacesCount);

        const syncTabHint = () => {
          const n = Math.max(1, Math.min(16, Number(draft.tab_spaces_count) || 6));
          hintEl.textContent = draft.tab_use_spaces
            ? `Pressing Tab inserts ${n} space${n === 1 ? "" : "s"} at the cursor (Shift+Tab unindents).`
            : `Pressing Tab inserts a literal TAB character displayed ${n} space${n === 1 ? "" : "s"} wide (Shift+Tab unindents).`;
        };
        syncTabHint();

        radioTab.addEventListener("change", () => {
          if (radioTab.checked) {
            draft.tab_use_spaces = false;
            syncTabHint();
          }
        });
        radioSpaces.addEventListener("change", () => {
          if (radioSpaces.checked) {
            draft.tab_use_spaces = true;
            syncTabHint();
          }
        });
        countEl.addEventListener("input", () => {
          const parsed = parseInt(countEl.value, 10);
          if (!Number.isNaN(parsed)) {
            draft.tab_spaces_count = Math.max(1, Math.min(16, parsed));
            syncTabHint();
          }
        });
        countEl.addEventListener("blur", () => {
          const clamped = Math.max(
            1,
            Math.min(16, parseInt(countEl.value, 10) || 6)
          );
          draft.tab_spaces_count = clamped;
          countEl.value = String(clamped);
          syncTabHint();
        });
      } else if (activePage === "print") {
        contentEl.innerHTML = `
          <div class="settings-group">
            <div class="settings-group-title">Print Options</div>
            <label class="cb-label"><input type="checkbox" class="pr-header" /> Show Header</label>
            <label class="cb-label"><input type="checkbox" class="pr-footer" /> Show Footer</label>
            <label class="cb-label"><input type="checkbox" class="pr-hidelinenum" /> Hide line numbers</label>
            <label class="cb-label"><input type="checkbox" class="pr-ignorecolor" /> Ignore text color</label>
            <div class="form-row" style="margin-top:6px">
              <label class="form-label" style="width:160px">Beginning page number:</label>
              <input type="number" class="text-input pr-startpage" min="1" max="9999" style="max-width:100px" />
            </div>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Margins (cm)</div>
            <div class="margins-grid">
              <div class="form-row">
                <label class="form-label" style="width:70px">Left:</label>
                <input type="number" step="0.05" min="0" max="10" class="text-input pr-ml" />
              </div>
              <div class="form-row">
                <label class="form-label" style="width:70px">Right:</label>
                <input type="number" step="0.05" min="0" max="10" class="text-input pr-mr" />
              </div>
              <div class="form-row">
                <label class="form-label" style="width:70px">Top:</label>
                <input type="number" step="0.05" min="0" max="10" class="text-input pr-mt" />
              </div>
              <div class="form-row">
                <label class="form-label" style="width:70px">Bottom:</label>
                <input type="number" step="0.05" min="0" max="10" class="text-input pr-mb" />
              </div>
            </div>
          </div>
        `;
        const bindCb = (sel: string, key: keyof AppSettings) => {
          const el = contentEl.querySelector(sel) as HTMLInputElement;
          el.checked = Boolean(draft[key]);
          el.addEventListener("change", () => {
            (draft as Record<string, unknown>)[key as string] = el.checked;
          });
        };
        bindCb(".pr-header", "print_show_header");
        bindCb(".pr-footer", "print_show_footer");
        bindCb(".pr-hidelinenum", "print_hide_line_numbers");
        bindCb(".pr-ignorecolor", "print_ignore_text_color");

        const startEl = contentEl.querySelector(".pr-startpage") as HTMLInputElement;
        startEl.value = String(draft.print_start_page || 1);
        startEl.addEventListener("change", () => {
          draft.print_start_page = Math.max(1, parseInt(startEl.value, 10) || 1);
        });

        const bindNum = (sel: string, key: keyof AppSettings) => {
          const el = contentEl.querySelector(sel) as HTMLInputElement;
          el.value = String(Number(draft[key] ?? 1.25));
          el.addEventListener("change", () => {
            const v = parseFloat(el.value);
            (draft as Record<string, unknown>)[key as string] = Number.isNaN(v)
              ? 1.25
              : Math.max(0, Math.min(10, v));
          });
        };
        bindNum(".pr-ml", "print_margin_left_cm");
        bindNum(".pr-mr", "print_margin_right_cm");
        bindNum(".pr-mt", "print_margin_top_cm");
        bindNum(".pr-mb", "print_margin_bottom_cm");
      } else if (activePage === "visual") {
        const transVal = Math.max(
          1,
          Math.min(5, Number(draft.block_cursor_transparency) || 1)
        );
        const pctLabel = (step: number) => `${Math.round((step - 1) * 12.5)}%`;

        contentEl.innerHTML = `
          <div class="settings-group">
            <div class="settings-group-title">Appearance</div>
            <div class="form-row">
              <label class="form-label" style="width:140px">Skin / Theme:</label>
              <select class="select-input vs-theme">
                <option value="dark">Dark</option>
                <option value="medium">Medium</option>
                <option value="bright">Bright</option>
                <option value="soft_bright">Soft Bright</option>
                <option value="midnight">Midnight</option>
                <option value="sepia">Sepia</option>
                <option value="nord">Nord</option>
                <option value="forest">Forest</option>
                <option value="deep_teal">Deep Teal</option>
                <option value="warm_plum">Warm Plum</option>
                <option value="high_contrast_dark">Dark High Contrast</option>
                <option value="high_contrast_light">Light High Contrast</option>
              </select>
            </div>
            <div class="form-row" style="margin-top:-2px;margin-bottom:2px">
              <span class="form-label" style="width:140px"></span>
              <div class="muted-line vs-theme-desc" style="flex:1;line-height:1.35"></div>
            </div>
            <div class="form-row">
              <label class="form-label" style="width:140px">Scrollbar width (px):</label>
              <input type="number" class="text-input vs-sbw" min="6" max="32" style="max-width:100px" />
            </div>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Cursor</div>
            <label class="cb-label">
              <input type="checkbox" class="vs-bc" />
              Use block cursor
            </label>
            <div class="vs-bc-opts" style="display:flex;flex-direction:column;gap:8px;margin-top:6px">
              <div class="form-row">
                <label class="form-label" style="width:140px">Block cursor color:</label>
                <input type="color" class="color-picker vs-bccolor" />
                <span class="muted-line vs-bchex"></span>
              </div>
              <div class="form-row">
                <label class="form-label" style="width:140px">Transparency (1–5):</label>
                <input type="range" min="1" max="5" step="1" class="vs-bctrans" style="flex:1" />
                <span class="muted-line vs-bctrans-val" style="width:65px;text-align:right"></span>
              </div>
            </div>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Toolbar</div>
            <label class="cb-label">
              <input type="checkbox" class="vs-showtb" />
              Show Toolbar
            </label>
            <label class="cb-label" style="margin-top:6px">
              <input type="checkbox" class="vs-tboverride" />
              Override toolbar icon colors
            </label>
            <div class="form-row vs-tb-opts" style="margin-top:4px">
              <label class="form-label" style="width:140px">Icon override color:</label>
              <input type="color" class="color-picker vs-tbcolor" />
              <span class="muted-line vs-tbhex"></span>
            </div>
          </div>
        `;

        const themeSel = contentEl.querySelector(".vs-theme") as HTMLSelectElement;
        const themeDesc = contentEl.querySelector(".vs-theme-desc") as HTMLDivElement;
        const syncThemeDesc = () => {
          themeDesc.textContent = THEME_DESCRIPTIONS[currentThemeId()] ?? "";
        };
        themeSel.value = currentThemeId();
        syncThemeDesc();
        themeSel.addEventListener("change", () => {
          draft.theme = themeSel.value;
          syncThemeDesc();
          if (!draft.toolbar_icon_color) {
            tbColor.value = THEMES[currentThemeId()]?.text ?? "#E6EAF0";
          }
        });

        const sbwEl = contentEl.querySelector(".vs-sbw") as HTMLInputElement;
        sbwEl.value = String(draft.scrollbar_width || 11);
        sbwEl.addEventListener("change", () => {
          draft.scrollbar_width = Math.max(
            6,
            Math.min(32, parseInt(sbwEl.value, 10) || 11)
          );
        });

        const bcCb = contentEl.querySelector(".vs-bc") as HTMLInputElement;
        const bcOpts = contentEl.querySelector(".vs-bc-opts") as HTMLDivElement;
        const bcColor = contentEl.querySelector(".vs-bccolor") as HTMLInputElement;
        const bcHex = contentEl.querySelector(".vs-bchex") as HTMLSpanElement;
        const bcTrans = contentEl.querySelector(".vs-bctrans") as HTMLInputElement;
        const bcTransVal = contentEl.querySelector(".vs-bctrans-val") as HTMLSpanElement;

        bcCb.checked = Boolean(draft.block_cursor);
        bcColor.value = sanitizeHexColor(draft.block_cursor_color, "#14B8A6");
        bcHex.textContent = bcColor.value.toUpperCase();
        bcTrans.value = String(transVal);
        bcTransVal.textContent = `${transVal} (${pctLabel(transVal)})`;
        bcOpts.style.opacity = bcCb.checked ? "1" : "0.5";

        bcCb.addEventListener("change", () => {
          draft.block_cursor = bcCb.checked;
          bcOpts.style.opacity = bcCb.checked ? "1" : "0.5";
        });
        bcColor.addEventListener("input", () => {
          draft.block_cursor_color = bcColor.value.toUpperCase();
          bcHex.textContent = draft.block_cursor_color;
        });
        bcTrans.addEventListener("input", () => {
          const v = parseInt(bcTrans.value, 10);
          draft.block_cursor_transparency = v;
          bcTransVal.textContent = `${v} (${pctLabel(v)})`;
        });

        const tbCb = contentEl.querySelector(".vs-showtb") as HTMLInputElement;
        const tbOverrideCb = contentEl.querySelector(".vs-tboverride") as HTMLInputElement;
        const tbOpts = contentEl.querySelector(".vs-tb-opts") as HTMLDivElement;
        const tbColor = contentEl.querySelector(".vs-tbcolor") as HTMLInputElement;
        const tbHex = contentEl.querySelector(".vs-tbhex") as HTMLSpanElement;

        tbCb.checked = draft.show_toolbar !== false;
        const syncTbOverrideUi = () => {
          const validTbColor = sanitizeHexColor(draft.toolbar_icon_color, "");
          const hasOverride = validTbColor.length > 0;
          tbOverrideCb.checked = hasOverride;
          tbColor.disabled = !hasOverride;
          tbOpts.style.opacity = hasOverride ? "1" : "0.5";
          if (hasOverride) {
            tbColor.value = validTbColor;
            tbHex.textContent = validTbColor.toUpperCase();
          } else {
            draft.toolbar_icon_color = "";
            tbColor.value = THEMES[currentThemeId()]?.text ?? "#E6EAF0";
            tbHex.textContent = "(Using skin colors)";
          }
        };
        syncTbOverrideUi();

        tbCb.addEventListener("change", () => {
          draft.show_toolbar = tbCb.checked;
        });
        tbOverrideCb.addEventListener("change", () => {
          if (tbOverrideCb.checked) {
            draft.toolbar_icon_color = tbColor.value.toUpperCase();
          } else {
            draft.toolbar_icon_color = "";
          }
          syncTbOverrideUi();
        });
        tbColor.addEventListener("input", () => {
          draft.toolbar_icon_color = tbColor.value.toUpperCase();
          tbOverrideCb.checked = true;
          tbHex.textContent = draft.toolbar_icon_color;
        });
      } else if (activePage === "colors") {
        const tid = currentThemeId();
        const basePalette = THEMES[tid] ?? THEMES.dark;
        const overrides = getThemeOverrides();

        contentEl.innerHTML = `
          <div class="muted-line">Customizing colors for <strong>${THEME_LABELS[tid] ?? "Dark"}</strong> theme:</div>
          <div style="display:flex;gap:14px;flex:1;min-height:0">
            <div class="compact-list col-area-list" style="width:190px;flex:none;height:260px"></div>
            <div class="col-editor" style="flex:1;display:flex;flex-direction:column;gap:12px"></div>
          </div>
          <div style="display:flex;justify-content:flex-end">
            <button type="button" class="btn col-reset-all">Reset All Colors</button>
          </div>
        `;

        const areaList = contentEl.querySelector(".col-area-list") as HTMLDivElement;
        const editorBox = contentEl.querySelector(".col-editor") as HTMLDivElement;

        const renderColorEditor = () => {
          const area = COLOR_AREAS[selectedColorIdx];
          editorBox.innerHTML = "";
          const groupTitle = document.createElement("div");
          groupTitle.className = "settings-group-title";
          groupTitle.textContent = area.label;
          editorBox.appendChild(groupTitle);

          const addSwatch = (
            title: string,
            key: keyof ThemePalette | null
          ) => {
            if (!key) return;
            const row = document.createElement("div");
            row.className = "form-row";
            const validOverride = sanitizeHexColor(overrides[key], "");
            if (!validOverride && overrides[key]) {
              delete overrides[key];
            }
            const currentVal = validOverride || basePalette[key];
            const isDefault = !validOverride;

            const lbl = document.createElement("label");
            lbl.className = "form-label";
            lbl.style.width = "95px";
            lbl.textContent = `${title}:`;

            const pick = document.createElement("input");
            pick.type = "color";
            pick.className = "color-picker sw-pick";
            pick.value = currentVal;

            const hexSpan = document.createElement("span");
            hexSpan.className = "muted-line sw-hex";
            hexSpan.style.width = "72px";
            hexSpan.textContent = currentVal.toUpperCase();

            const cbLabel = document.createElement("label");
            cbLabel.className = "cb-label";
            const defCb = document.createElement("input");
            defCb.type = "checkbox";
            defCb.className = "sw-def";
            defCb.checked = isDefault;
            cbLabel.append(defCb, document.createTextNode(" Default"));

            row.append(lbl, pick, hexSpan, cbLabel);

            pick.addEventListener("input", () => {
              const val = pick.value.toUpperCase();
              overrides[key] = val;
              hexSpan.textContent = val;
              defCb.checked = false;
            });

            defCb.addEventListener("change", () => {
              if (defCb.checked) {
                delete overrides[key];
                const defVal = basePalette[key];
                pick.value = defVal;
                hexSpan.textContent = defVal.toUpperCase();
              } else {
                overrides[key] = pick.value.toUpperCase();
              }
            });

            editorBox.appendChild(row);
          };

          addSwatch("Foreground", area.fgKey);
          addSwatch("Background", area.bgKey);
        };

        const renderAreaList = () => {
          areaList.innerHTML = "";
          COLOR_AREAS.forEach((a, idx) => {
            const item = document.createElement("div");
            item.className = "compact-list-item";
            if (idx === selectedColorIdx) item.classList.add("selected");
            item.textContent = a.label;
            item.addEventListener("click", () => {
              selectedColorIdx = idx;
              renderAreaList();
              renderColorEditor();
            });
            areaList.appendChild(item);
          });
        };

        contentEl
          .querySelector(".col-reset-all")!
          .addEventListener("click", () => {
            draft.color_overrides[tid] = {};
            renderPage();
          });

        renderAreaList();
        renderColorEditor();
      } else if (activePage === "files") {
        contentEl.innerHTML = `
          <div class="settings-group">
            <div class="settings-group-title">Unencrypted Files (.txt)</div>
            <label class="cb-label">
              <input type="checkbox" class="fl-enforce" />
              Enforce encryption when saving .txt files
            </label>
            <div class="muted-line">When enabled, saving an unencrypted .txt file will convert and encrypt it as a .sifr file.</div>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Working Folder</div>
            <div class="form-row">
              <label class="form-label" style="width:140px">Working folder:</label>
              <input type="text" class="text-input fl-work-folder" readonly placeholder="Optional default folder when saving new files" style="flex:1" />
              <button type="button" class="btn btn-sm fl-work-browse">Browse...</button>
              <button type="button" class="btn btn-sm fl-work-clear">Clear</button>
            </div>
            <div class="muted-line">Used as the default location in the Save dialog when saving a new file.</div>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Backup</div>
            <label class="cb-label">
              <input type="checkbox" class="fl-backup-on" />
              Create backup file when saving
            </label>
            <div class="fl-backup-opts" style="display:flex;flex-direction:column;gap:8px;margin-top:6px">
              <div class="form-row">
                <label class="form-label" style="width:140px">Backup folder:</label>
                <input type="text" class="text-input fl-backup-folder" readonly placeholder="e.g. C:\\Dropbox\\SifreliEdit-Backup" style="flex:1" />
                <button type="button" class="btn btn-sm fl-backup-browse">Browse...</button>
                <button type="button" class="btn btn-sm fl-backup-clear">Clear</button>
              </div>
              <div class="form-row">
                <label class="form-label" style="width:140px">Append to filename:</label>
                <input type="text" class="text-input fl-backup-suffix" placeholder="Optional, e.g. -backup" style="max-width:200px" />
              </div>
              <div class="muted-line fl-backup-preview"></div>
            </div>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Archive</div>
            <div class="form-row">
              <label class="form-label" style="width:140px">Archive folder:</label>
              <input type="text" class="text-input fl-arch-folder" readonly placeholder="Folder where archived files are stored" style="flex:1" />
              <button type="button" class="btn btn-sm fl-arch-browse">Browse...</button>
              <button type="button" class="btn btn-sm fl-arch-clear">Clear</button>
            </div>
            <label class="cb-label" style="margin-top:4px">
              <input type="checkbox" class="fl-arch-move" />
              Move archived file (remove original and close tab)
            </label>
            <div class="muted-line">When unchecked, a copy is placed in the Archive folder and the file stays open in the editor.</div>
            <label class="cb-label" style="margin-top:6px">
              <input type="checkbox" class="fl-arch-confirm" />
              Ask for confirmation when moving archive file
            </label>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Recent Files</div>
            <div class="form-row">
              <label class="form-label" style="width:180px">Number of recent files (1–100):</label>
              <input type="number" class="text-input fl-recent" min="1" max="100" style="max-width:100px" />
            </div>
          </div>
        `;
        const enfCb = contentEl.querySelector(".fl-enforce") as HTMLInputElement;
        enfCb.checked = Boolean(draft.enforce_encryption);
        enfCb.addEventListener("change", () => {
          draft.enforce_encryption = enfCb.checked;
        });

        const workFolder = contentEl.querySelector(".fl-work-folder") as HTMLInputElement;
        const workBrowse = contentEl.querySelector(".fl-work-browse") as HTMLButtonElement;
        const workClear = contentEl.querySelector(".fl-work-clear") as HTMLButtonElement;
        workFolder.value = draft.working_folder || "";
        workBrowse.addEventListener("click", async () => {
          try {
            const picked = await invoke<string | null>("cmd_pick_folder", {
              title: "Select Working Folder",
              defaultPath: workFolder.value.trim() || null,
            });
            if (picked) {
              draft.working_folder = picked;
              workFolder.value = picked;
            }
          } catch (err) {
            await showMessageDialog("Working Folder", String(err));
          }
        });
        workClear.addEventListener("click", () => {
          draft.working_folder = "";
          workFolder.value = "";
        });

        const bkCb = contentEl.querySelector(".fl-backup-on") as HTMLInputElement;
        const bkOpts = contentEl.querySelector(".fl-backup-opts") as HTMLDivElement;
        const bkFolder = contentEl.querySelector(".fl-backup-folder") as HTMLInputElement;
        const bkBrowse = contentEl.querySelector(".fl-backup-browse") as HTMLButtonElement;
        const bkClear = contentEl.querySelector(".fl-backup-clear") as HTMLButtonElement;
        const bkSuffix = contentEl.querySelector(".fl-backup-suffix") as HTMLInputElement;
        const bkPreview = contentEl.querySelector(".fl-backup-preview") as HTMLDivElement;

        bkCb.checked = Boolean(draft.backup_on_save);
        bkFolder.value = draft.backup_folder || "";
        bkSuffix.value = draft.backup_filename_suffix || "";

        const syncBackupUi = () => {
          const enabled = Boolean(draft.backup_on_save);
          bkOpts.style.opacity = enabled ? "1" : "0.5";
          bkFolder.disabled = !enabled;
          bkBrowse.disabled = !enabled;
          bkClear.disabled = !enabled;
          bkSuffix.disabled = !enabled;
          const safeSuffix = (draft.backup_filename_suffix || "").replace(
            /[\\/:*?"<>|]/g,
            ""
          );
          const exampleName = `hejsa${safeSuffix}.sifr`;
          const folderTrim = (draft.backup_folder || "").trim();
          bkPreview.textContent = folderTrim
            ? `Example: hejsa.sifr → ${folderTrim.replace(/[\\/]+$/, "")}\\${exampleName}`
            : `Example: hejsa.sifr → ${exampleName} (overwrites on each save)`;
        };
        syncBackupUi();

        bkCb.addEventListener("change", () => {
          draft.backup_on_save = bkCb.checked;
          syncBackupUi();
        });
        bkSuffix.addEventListener("input", () => {
          draft.backup_filename_suffix = bkSuffix.value;
          syncBackupUi();
        });
        bkBrowse.addEventListener("click", async () => {
          try {
            const picked = await invoke<string | null>("cmd_pick_folder", {
              title: "Select Backup Folder",
              defaultPath: bkFolder.value.trim() || null,
            });
            if (picked) {
              draft.backup_folder = picked;
              bkFolder.value = picked;
              syncBackupUi();
            }
          } catch (err) {
            await showMessageDialog("Backup Folder", String(err));
          }
        });
        bkClear.addEventListener("click", () => {
          draft.backup_folder = "";
          bkFolder.value = "";
          syncBackupUi();
        });

        const archFolder = contentEl.querySelector(".fl-arch-folder") as HTMLInputElement;
        const archBrowse = contentEl.querySelector(".fl-arch-browse") as HTMLButtonElement;
        const archClear = contentEl.querySelector(".fl-arch-clear") as HTMLButtonElement;
        const archMove = contentEl.querySelector(".fl-arch-move") as HTMLInputElement;
        const archConfirm = contentEl.querySelector(".fl-arch-confirm") as HTMLInputElement;
        archFolder.value = draft.archive_folder || "";
        archMove.checked = draft.archive_move_file !== false;
        archConfirm.checked = draft.archive_confirm_move !== false;
        archMove.addEventListener("change", () => {
          draft.archive_move_file = archMove.checked;
        });
        archConfirm.addEventListener("change", () => {
          draft.archive_confirm_move = archConfirm.checked;
        });
        archBrowse.addEventListener("click", async () => {
          try {
            const picked = await invoke<string | null>("cmd_pick_folder", {
              title: "Select Archive Folder",
              defaultPath: archFolder.value.trim() || null,
            });
            if (picked) {
              draft.archive_folder = picked;
              archFolder.value = picked;
            }
          } catch (err) {
            await showMessageDialog("Archive Folder", String(err));
          }
        });
        archClear.addEventListener("click", () => {
          draft.archive_folder = "";
          archFolder.value = "";
        });

        const recEl = contentEl.querySelector(".fl-recent") as HTMLInputElement;
        recEl.value = String(draft.recent_files_limit || 20);
        recEl.addEventListener("change", () => {
          draft.recent_files_limit = Math.max(
            1,
            Math.min(100, parseInt(recEl.value, 10) || 20)
          );
        });
      } else if (activePage === "security") {
        const hasVerifier = Boolean(draft.master_password_verifier);
        contentEl.innerHTML = `
          <div class="settings-group">
            <div class="settings-group-title">Master Password</div>
            <label class="cb-label">
              <input type="checkbox" class="sec-enable" />
              Enable Master Password
            </label>
            <div class="btn-row" style="margin-top:6px">
              <button type="button" class="btn sec-setpw">${hasVerifier ? "Change Master Password..." : "Set Master Password..."}</button>
              <span class="muted-line sec-status"></span>
            </div>
            <label class="cb-label" style="margin-top:6px">
              <input type="checkbox" class="sec-auto" />
              Automatic encrypt &amp; decrypt with Master Password
            </label>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Encryption Strength (Argon2id)</div>
            <div class="form-row">
              <label class="form-label" style="width:140px">Key derivation:</label>
              <select class="select-input sec-kdf" style="flex:1">
                <option value="standard">Standard (64 MiB, 3 iterations) — Recommended</option>
                <option value="high">High (128 MiB, 4 iterations)</option>
                <option value="paranoid">Paranoid (256 MiB, 6 iterations)</option>
              </select>
            </div>
            <div class="muted-line sec-kdf-note"></div>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Lock Editor</div>
            <div class="form-row">
              <label class="form-label" style="width:190px">Auto-lock editor after (minutes):</label>
              <input type="number" class="text-input sec-autolock" min="0" max="240" style="max-width:100px" />
              <span class="muted-line">(0 = disabled)</span>
            </div>
            <label class="cb-label" style="margin-top:6px">
              <input type="checkbox" class="sec-matrix" />
              Show Matrix digital rain animation on lock screen
            </label>
            <label class="cb-label" style="margin-top:4px">
              <input type="checkbox" class="sec-clearclip" />
              Clear clipboard when locking editor
            </label>
            <label class="cb-label" style="margin-top:4px">
              <input type="checkbox" class="sec-winlock" />
              Lock editor when Windows session locks (Win+L)
            </label>
          </div>
          <div class="settings-group">
            <div class="settings-group-title">Quick Insert Password</div>
            <div class="form-row">
              <label class="form-label" style="width:210px">Password length (Edit → Insert):</label>
              <input type="number" class="text-input sec-qplen" min="4" max="128" style="max-width:100px" />
              <span class="muted-line">(4–128 characters)</span>
            </div>
          </div>
        `;

        const enCb = contentEl.querySelector(".sec-enable") as HTMLInputElement;
        const setPwBtn = contentEl.querySelector(".sec-setpw") as HTMLButtonElement;
        const statusEl = contentEl.querySelector(".sec-status") as HTMLSpanElement;
        const autoCb = contentEl.querySelector(".sec-auto") as HTMLInputElement;
        const kdfSel = contentEl.querySelector(".sec-kdf") as HTMLSelectElement;
        const kdfNote = contentEl.querySelector(".sec-kdf-note") as HTMLDivElement;
        const autoLockEl = contentEl.querySelector(".sec-autolock") as HTMLInputElement;
        const matrixCb = contentEl.querySelector(".sec-matrix") as HTMLInputElement;
        const clearClipCb = contentEl.querySelector(".sec-clearclip") as HTMLInputElement;
        const winLockCb = contentEl.querySelector(".sec-winlock") as HTMLInputElement;
        const quickPwdLenEl = contentEl.querySelector(".sec-qplen") as HTMLInputElement;

        const syncMasterUi = () => {
          const enabled = Boolean(draft.master_password_enabled);
          enCb.checked = enabled;
          setPwBtn.disabled = !enabled;
          autoCb.disabled = !enabled;
          autoCb.checked = Boolean(draft.auto_encrypt_with_master);
          if (!enabled) {
            statusEl.textContent = "Disabled";
          } else if (!draft.master_password_verifier) {
            statusEl.textContent = "Not set yet";
          } else {
            statusEl.textContent = masterUnlocked ? "Unlocked" : "Configured (Locked)";
          }
        };

        enCb.addEventListener("change", async () => {
          if (!enCb.checked && draft.master_password_verifier && !masterUnlocked) {
            const verifyDlg = await showPasswordDialog({
              title: "Verify Master Password",
              prompt: "Enter your current Master Password to disable it:",
              confirm: false,
              allowUseMaster: false,
            });
            if (!verifyDlg.accepted || !verifyDlg.password) {
              enCb.checked = true;
              syncMasterUi();
              return;
            }
            const ok = await invoke<boolean>("cmd_unlock_master", {
              password: verifyDlg.password,
            });
            if (!ok) {
              await showMessageDialog(
                "Master Password",
                "Incorrect Master Password."
              );
              enCb.checked = true;
              syncMasterUi();
              return;
            }
            masterUnlocked = true;
          }

          draft.master_password_enabled = enCb.checked;
          if (enCb.checked && !draft.master_password_verifier) {
            const dlgRes = await showPasswordDialog({
              title: "Set Master Password",
              prompt: "Choose a strong Master Password:",
              confirm: true,
              allowUseMaster: false,
            });
            if (dlgRes.accepted && dlgRes.password) {
              try {
                const verifier = await invoke<MasterVerifier>(
                  "cmd_set_master_password",
                  { currentPassword: null, password: dlgRes.password }
                );
                draft.master_password_verifier = verifier;
                masterUnlocked = true;
              } catch (err) {
                await showMessageDialog("Set Master Password", String(err));
                draft.master_password_enabled = false;
              }
            } else {
              draft.master_password_enabled = false;
            }
          }
          syncMasterUi();
        });

        setPwBtn.addEventListener("click", async () => {
          let currentPassword: string | null = null;
          if (draft.master_password_verifier) {
            const curDlg = await showPasswordDialog({
              title: "Current Master Password",
              prompt: "Enter your current Master Password:",
              confirm: false,
              allowUseMaster: false,
            });
            if (!curDlg.accepted || !curDlg.password) return;
            currentPassword = curDlg.password;
          }

          const dlgRes = await showPasswordDialog({
            title: "Set Master Password",
            prompt: "Enter and confirm your new Master Password:",
            confirm: true,
            allowUseMaster: false,
          });
          if (dlgRes.accepted && dlgRes.password) {
            try {
              const verifier = await invoke<MasterVerifier>(
                "cmd_set_master_password",
                { currentPassword, password: dlgRes.password }
              );
              draft.master_password_verifier = verifier;
              masterUnlocked = true;
              syncMasterUi();
            } catch (err) {
              await showMessageDialog("Change Master Password", String(err));
            }
          }
        });

        autoCb.addEventListener("change", () => {
          draft.auto_encrypt_with_master = autoCb.checked;
        });

        const kdfNotes: Record<string, string> = {
          standard:
            "Balanced speed and strong offline resistance (64 MiB, 3 iterations, 4 lanes). Best for folder and archive search.",
          high:
            "~2.5× higher brute-force cost (128 MiB, 4 iterations, 4 lanes). Slightly slower on save/open and folder searches.",
          paranoid:
            "Maximum offline resistance (256 MiB, 6 iterations, 4 lanes). Noticeably slower on save/open and folder/archive searches.",
        };
        const currentKdf =
          draft.kdf_preset === "high" || draft.kdf_preset === "paranoid"
            ? draft.kdf_preset
            : "standard";
        kdfSel.value = currentKdf;
        kdfNote.textContent = kdfNotes[currentKdf];
        kdfSel.addEventListener("change", () => {
          draft.kdf_preset = kdfSel.value;
          kdfNote.textContent = kdfNotes[kdfSel.value] ?? kdfNotes.standard;
        });

        autoLockEl.value = String(draft.auto_lock_minutes || 0);
        autoLockEl.addEventListener("change", () => {
          draft.auto_lock_minutes = Math.max(
            0,
            Math.min(240, parseInt(autoLockEl.value, 10) || 0)
          );
        });

        matrixCb.checked = draft.lock_screen_matrix_rain !== false;
        matrixCb.addEventListener("change", () => {
          draft.lock_screen_matrix_rain = matrixCb.checked;
        });

        clearClipCb.checked = draft.clear_clipboard_on_lock !== false;
        clearClipCb.addEventListener("change", () => {
          draft.clear_clipboard_on_lock = clearClipCb.checked;
        });

        winLockCb.checked = draft.lock_on_windows_lock !== false;
        winLockCb.addEventListener("change", () => {
          draft.lock_on_windows_lock = winLockCb.checked;
        });

        quickPwdLenEl.value = String(
          Math.max(4, Math.min(128, Number(draft.quick_password_length) || 20))
        );
        quickPwdLenEl.addEventListener("change", () => {
          const parsed = parseInt(quickPwdLenEl.value, 10);
          const clamped = Math.max(
            4,
            Math.min(128, Number.isNaN(parsed) ? 20 : parsed)
          );
          draft.quick_password_length = clamped;
          quickPwdLenEl.value = String(clamped);
        });

        syncMasterUi();
      }
    };

    treeBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        activePage = btn.dataset.page as PageId;
        renderPage();
      });
    });

    const finish = (saved: boolean) => {
      document.removeEventListener("keydown", onKey);
      backdrop.remove();
      resolve({
        saved,
        settings: saved ? draft : initialSettings,
        masterUnlocked,
        masterVerifier: draft.master_password_verifier ?? null,
      });
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        // Ignore if a nested password modal is open
        if (document.querySelectorAll(".modal-backdrop").length > 1) return;
        e.preventDefault();
        finish(false);
      }
    };
    document.addEventListener("keydown", onKey);

    dlg.querySelector(".st-x")!.addEventListener("click", () => finish(false));
    dlg.querySelector(".st-cancel")!.addEventListener("click", () => finish(false));
    dlg.querySelector(".st-ok")!.addEventListener("click", () => finish(true));

    renderPage();
  });
}
