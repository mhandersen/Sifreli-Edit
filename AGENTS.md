# Sifreli Edit — Project Rules & Conventions

## Product & Identity
- **App name & window titlebar:** `Sifreli Edit`
- **Author:** `Michael Holm Andersen`
- **Company:** `Zorkytech Inc.` (exact casing with trailing period — never `ZorkyTech` or `Zorkytech Inc`)
- **Website:** `https://sifreliedit.com/`
- **Online User Manual:** `https://sifreliedit.com/manual/`
- **No email address:** Never include any email address in the About dialog, documentation, or website.
- **License:** GNU General Public License v3.0 or later (`GPL-3.0-or-later`), `https://www.gnu.org/licenses/gpl-3.0.html`.

## Architecture & Security Invariants
- **Stack:** Rust + Tauri v2 + Vite + Vanilla TypeScript + CodeMirror 6 (Windows desktop).
- **Encryption:** `.sifr` JSON envelope using **AES-256-GCM** authenticated encryption + **Argon2id** key derivation (`64 MiB`, `3` iterations, `4` lanes).
- **Settings compatibility:** Stores user config in `%APPDATA%\Sifreli\settings.json` with `#[serde(flatten)]` extra field preservation.
- **Zero network code / permissions:** The desktop app must have zero network permissions or telemetry (only `tauri-plugin-opener` for explicit user clicks on Help/About links).
- **Passwords strictly in Rust memory:** Both `master_password` and per-tab `tab_passwords` must stay in Rust `Zeroizing<String>` memory — never store unlocked passwords in JS/TypeScript.
- **Master Password decrypt rule:** Whenever Master Password is unlocked (even if auto-encrypt is OFF), opening a `.sifr` file silently tries the Master Password first and only prompts on failure — and the decrypt fallback prompt must **not** show the *Use Master Password* button.
- **Master Password Save vs. Save As rule:** With Master Password + auto-encrypt enabled, **Save** on an unsaved document silently uses the Master Password; **Save As...** always opens the password dialog after picking the filename, with the *Use Master Password* button enabled.
- **Status bar label:** Show `Master Password: Enabled` when both `master_password_enabled` and `auto_encrypt_with_master` are true; otherwise show `Master Password: Disabled`.

## UI & UX Conventions
- **Compact lists:** Recent Files, Find in Files, and Marker List must have tight single-line rows with no blank lines or tall gaps between items.
- **View → Ruler:** Auto-hide and disable on proportional fonts; only show on monospace fonts (`Consolas`, `Lucida Console`, `Courier New`). Draw EditPlus-style `----+----1----+----2` with inverted current-column highlight.
- **View → Cursor Indicator:** Small right-pointing triangle (`▶`) in the left gutter next to the active line number (not a vertical line across text).
- **Window → Windows... dialog:** 5 sortable columns (`Name`, `Path`, `Type` = `Encrypted` / `Unencrypted`, `Size`, `Modified time`); buttons: *Activate*, *Save*, *Close window(s)*, and *OK* (applies the table's current sorted order to the tab bar — no *Sort tabs* button).
- **Menu bar:** Once any top-level menu is open, hovering over another top-level menu immediately switches to it.
- **Floating dialogs (Find/Replace, Find in Files):** Close on `Esc` regardless of focus (unless a modal is on top), and clamp drag/resize inside the main window bounds.

## Build & Workflow
- **Do NOT run `npm run tauri build` or build release `.exe`/installers unless the user explicitly asks.** Dev verification via `npm run build`, `cargo check`, and `cargo test` is always fine.
- Keep `[profile.dev.package.{argon2,aes-gcm,blake2}] opt-level = 3` in `src-tauri/Cargo.toml` so dev-mode decryption stays fast.
- The legacy Python/PySide6 reference implementation lives separately in `c:\MHA\Sifreli\` — do not modify it from this repo.
