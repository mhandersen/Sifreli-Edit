import { EDITOR_FONT_PRESETS, type AppSettings } from "./types";

const ALLOWED_PRINT_FONTS = new Set(EDITOR_FONT_PRESETS.map(([fam]) => fam));

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeCssString(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");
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

  const ml = Math.max(0, Number(s.print_margin_left_cm ?? 1.25));
  const mr = Math.max(0, Number(s.print_margin_right_cm ?? 1.25));
  const mt = Math.max(0, Number(s.print_margin_top_cm ?? 1.25));
  const mb = Math.max(0, Number(s.print_margin_bottom_cm ?? 1.25));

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
  const bodyHtml = hideLineNumbers
    ? `<pre class="plain-code">${escapeHtml(opts.text)}</pre>`
    : `<table class="code-table"><tbody>${lines
        .map(
          (ln, i) =>
            `<tr><td class="ln">${i + 1}</td><td class="code">${
              ln.length > 0 ? escapeHtml(ln) : "&nbsp;"
            }</td></tr>`
        )
        .join("")}</tbody></table>`;

  const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(opts.title)}</title>
  <style>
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
      font-size: ${opts.fontSizePt}pt;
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
      tab-size: 4;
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
      tab-size: 4;
    }
  </style>
</head>
<body>${bodyHtml}</body>
</html>`;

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

  doc.open();
  doc.write(html);
  doc.close();

  const cleanup = () => {
    setTimeout(() => iframe.remove(), 250);
  };
  win.onafterprint = cleanup;
  // Fallback cleanup so hidden plaintext print DOM never lingers indefinitely
  setTimeout(() => {
    if (iframe.isConnected) iframe.remove();
  }, 60_000);

  setTimeout(() => {
    win.focus();
    win.print();
  }, 60);
}
