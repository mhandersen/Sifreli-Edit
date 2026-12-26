import { EDITOR_FONT_PRESETS, type AppSettings } from "./types";

const ALLOWED_PRINT_FONTS = new Set(EDITOR_FONT_PRESETS.map(([fam]) => fam));

function escapeCssString(s: string): string {
  return s
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/</g, "\\3c ")
    .replace(/>/g, "\\3e ")
    .replace(/[\r\n\f\u2028\u2029]/g, " ");
}

function safeMargin(val: unknown): number {
  const n = Number(val ?? 1.25);
  return Number.isFinite(n) ? Math.max(0, Math.min(10, n)) : 1.25;
}

function safeFontSize(val: number): number {
  return Number.isFinite(val) ? Math.max(6, Math.min(72, val)) : 11;
}

function formatPrintTimestamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export interface PrintDocumentOptions {
  title: string;
  text: string;
  fontFamily: string;
  fontSizePt: number;
  editorTextColor: string;
  settings: AppSettings;
}

export function printDocument(opts: PrintDocumentOptions): void {
  const s = opts.settings;
  const showHeader = s.print_show_header !== false;
  const showFooter = s.print_show_footer !== false;
  const hideLineNumbers = Boolean(s.print_hide_line_numbers);
  const ignoreTextColor = s.print_ignore_text_color !== false;
  const startPage = Math.max(1, Number(s.print_start_page) || 1);

  const ml = safeMargin(s.print_margin_left_cm);
  const mr = safeMargin(s.print_margin_right_cm);
  const mt = safeMargin(s.print_margin_top_cm);
  const mb = safeMargin(s.print_margin_bottom_cm);

  // Reserve room for @page header/footer margin boxes when enabled
  const topMargin = showHeader ? Math.max(mt, 1.4) : mt;
  const bottomMargin = showFooter ? Math.max(mb, 1.4) : mb;

  const safeEditorColor = /^#[0-9a-fA-F]{6}$/.test((opts.editorTextColor || "").trim())
    ? opts.editorTextColor.trim()
    : "#000000";
  const textColor = ignoreTextColor ? "#000000" : safeEditorColor;
  const safeFontFamily = ALLOWED_PRINT_FONTS.has(opts.fontFamily)
    ? opts.fontFamily
    : "Consolas";
  const fontSizePt = safeFontSize(opts.fontSizePt);
  const tabSize = Math.max(1, Math.min(16, Math.floor(Number(s.tab_spaces_count) || 6)));
  const headerLeft = escapeCssString(opts.title);
  const headerRight = escapeCssString(formatPrintTimestamp(new Date()));

  const footerContent =
    startPage === 1
      ? `"Page " counter(page) " of " counter(pages)`
      : `"Page " counter(page)`;

  const headerCss = showHeader
    ? `
      @top-left {
        content: "${headerLeft}";
        font-family: "Segoe UI", sans-serif;
        font-size: 8.5pt;
        color: #444;
        vertical-align: bottom;
        padding-bottom: 4px;
        border-bottom: 0.5pt solid #bbb;
        margin-bottom: 6px;
      }
      @top-right {
        content: "${headerRight}";
        font-family: "Segoe UI", sans-serif;
        font-size: 8.5pt;
        color: #444;
        vertical-align: bottom;
        padding-bottom: 4px;
        border-bottom: 0.5pt solid #bbb;
        margin-bottom: 6px;
      }
    `
    : "";

  const footerCss = showFooter
    ? `
      @bottom-right {
        content: ${footerContent};
        font-family: "Segoe UI", sans-serif;
        font-size: 8.5pt;
        color: #444;
        vertical-align: top;
        padding-top: 4px;
        border-top: 0.5pt solid #bbb;
        margin-top: 6px;
      }
      @bottom-left {
        content: "";
        vertical-align: top;
        padding-top: 4px;
        border-top: 0.5pt solid #bbb;
        margin-top: 6px;
      }
    `
    : "";

  const lines = opts.text.split(/\r?\n/);
  const cssText = `
    @page {
      margin: ${topMargin}cm ${mr}cm ${bottomMargin}cm ${ml}cm;
      ${headerCss}
      ${footerCss}
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: ${textColor};
      font-family: "${escapeCssString(safeFontFamily)}", monospace;
      font-size: ${fontSizePt}pt;
      line-height: 1.4;
      ${startPage > 1 ? `counter-reset: page ${startPage - 1};` : ""}
    }
    .plain-code {
      margin: 0;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: inherit;
      font-size: inherit;
      line-height: inherit;
      tab-size: ${tabSize};
    }
    .code-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
    }
    .code-table tr {
      page-break-inside: avoid;
    }
    .code-table td.ln {
      width: ${Math.max(3, String(lines.length).length + 1)}ch;
      padding: 0 10px 0 0;
      text-align: right;
      vertical-align: top;
      color: #777777;
      user-select: none;
      border-right: 0.5pt solid #dddddd;
    }
    .code-table td.code {
      padding: 0 0 0 10px;
      white-space: pre-wrap;
      word-break: break-word;
      vertical-align: top;
      tab-size: ${tabSize};
    }
  `;

  // Remove any previous print iframe
  document.getElementById("sifreliPrintFrame")?.remove();

  const iframe = document.createElement("iframe");
  iframe.id = "sifreliPrintFrame";
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  iframe.style.visibility = "hidden";
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    iframe.remove();
    return;
  }

  // Construct the print document via DOM APIs (never document.write) so HTML/style
  // breakout is structurally impossible.
  doc.title = opts.title;
  const styleEl = doc.createElement("style");
  styleEl.textContent = cssText;
  doc.head.replaceChildren(styleEl);

  if (hideLineNumbers) {
    const pre = doc.createElement("pre");
    pre.className = "plain-code";
    pre.textContent = opts.text;
    doc.body.replaceChildren(pre);
  } else if (lines.length > 5_000) {
    // Fast single-node line-numbered rendering for very large files so printing
    // tens/hundreds of thousands of lines never freezes WebView2 with 500k+ table nodes.
    const digits = String(lines.length).length;
    const numbered: string[] = new Array(lines.length);
    for (let i = 0; i < lines.length; i++) {
      numbered[i] = `${String(i + 1).padStart(digits, " ")} | ${lines[i]}`;
    }
    const pre = doc.createElement("pre");
    pre.className = "plain-code";
    pre.textContent = numbered.join("\n");
    doc.body.replaceChildren(pre);
  } else {
    const table = doc.createElement("table");
    table.className = "code-table";
    const tbody = doc.createElement("tbody");
    const frag = doc.createDocumentFragment();
    for (let i = 0; i < lines.length; i++) {
      const tr = doc.createElement("tr");
      const tdLn = doc.createElement("td");
      tdLn.className = "ln";
      tdLn.textContent = String(i + 1);
      const tdCode = doc.createElement("td");
      tdCode.className = "code";
      tdCode.textContent = lines[i].length > 0 ? lines[i] : "\u00a0";
      tr.append(tdLn, tdCode);
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
    table.appendChild(tbody);
    doc.body.replaceChildren(table);
  }

  const cleanup = () => {
    setTimeout(() => {
      if (iframe.isConnected) iframe.remove();
    }, 250);
  };
  win.onafterprint = cleanup;
  // Note: lockEditor() also immediately removes #sifreliPrintFrame when locking.

  setTimeout(() => {
    if (!iframe.isConnected) return;
    win.focus();
    win.print();
  }, 60);
}
