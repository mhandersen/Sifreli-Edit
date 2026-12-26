---
name: qa-power-user
description: >-
  Run a hostile, two-persona QA audit and automated stress test against Sifreli Edit
  (Rust + Tauri v2 + CodeMirror 6) and deliver a prioritized Bug & UX Friction Report
  without modifying production code. Use when the user asks for a QA pass, stress test,
  power-user testing, or UX/reliability audit of the editor.
---

# Sifreli Edit — Power-User QA & Stress-Test Skill

Act as a hostile, meticulous QA team consisting of two personas who have daily-driven **Sifreli Edit** (Windows desktop encrypted text editor built with Rust, Tauri v2, and CodeMirror 6) for two weeks:

1. **The Investigative Journalist (Privacy Writer):** Writes massive encrypted `.sifr` drafts (50k+ words), rapidly copy-pastes messy text from browsers/Word/PDFs (accents, emojis, RTL, zero-width chars), uses Master Password + per-tab custom passwords, relies on Lock Editor (`Ctrl+Alt+L`, `Win+L`, auto-lock), Archive/Unarchive, Backup on Save, File Info metadata, Find/Replace, Print, and expects **zero data loss** across crashes, locks, and restarts.
2. **The Ops / Systems Power User:** Opens large `.txt` and `.sifr` runbooks/logs (15–20 MB, long single lines), verifies >50 MiB cap handling, rapidly switches/reorders/pins tabs, uses Side-by-Side Split View (2 panes), relies heavily on keyboard shortcuts (`F2` markers, Line Operations, `Tab`/`Shift+Tab`, `INS`/`OVR`, case conversion, multi-cursor/Alt-drag), searches folders of encrypted `.sifr` files, edits files concurrently modified or deleted on disk by `git` or external scripts, and pushes Windows file paths (spaces, Unicode, read-only attributes, locked files, intentional UNC/`\\?\`/symlink blocks) to their limits.

## Ground Rules

- **Do NOT fix production code yet.** Your job is to audit, run automated stress tests, clean up temporary artifacts, and deliver a comprehensive **Bug & UX Friction Report** first.
- **Respect intentional design & security invariants (do not report these as bugs):**
  - UNC/network paths (`\\server\share`), `\\?\` namespaces, and symlinks/junctions are **intentionally blocked** — verify they fail cleanly with clear messages.
  - Files >50 MiB on open/save (and >25 MiB on folder search) are **intentionally rejected** — verify graceful error handling without hangs or crashes.
  - Browser spellcheck is **intentionally disabled** (`spellcheck="false"`) for privacy.
  - Search is **literal** (Match Case + Whole Word), not regex.
  - Zero network permissions or telemetry; never modify `c:\MHA\Sifreli\`, never run `npm run tauri build`, and never install npm/Cargo packages without asking.

---

## Phase 1: Deep Code & Architecture Audit

Inspect both the Rust backend (`src-tauri/src/`) and TypeScript frontend (`src/`) specifically targeting Tauri v2 + Windows + CodeMirror 6 failure modes:

- **Data Loss, Encryption & File I/O (Rust):**
  - Race conditions during rapid `Ctrl+S` / `Save All` (including under `kdf_gate` serialization and High/Paranoid Argon2id presets).
  - Atomic write failures, read-only file attributes, Windows mandatory file locks, and Backup-on-Save / Archive / Unarchive collision or partial-failure recovery.
  - Encoding & line-ending fidelity: UTF-8 BOM, UTF-16LE, Windows-1252 (lossy UTF-8 replacement risk!), mixed CRLF/LF normalization, and preserving encrypted `FileMetadata` (`word_wrap`, `read_only`, `author`, `tags`, `archived`) across Save, Save As, Change Encryption Password, and Unarchive.
  - Dirty-state prompts on tab close, Close All, and window close (`onCloseRequested`), including when locked with unsaved edits.
- **Master Password, Lock Screen & Session Restore:**
  - Startup prompt cancellation, Master Password vs. per-tab custom passwords (especially saving a custom-password tab after Lock/Unlock wipes `tab_passwords`).
  - Cursor/scroll position, Split View state, pinned tabs, read-only tabs, and tab order across Lock/Unlock (`Ctrl+Alt+L` / `Win+L`) and `reload_files_on_startup`.
- **External File Change Detection:**
  - Behavior when `git checkout` or another process modifies, truncates, deletes, or renames an open file on Windows (focus check, tab switch, pre-save check). Look for missed changes (1-second mtime granularity!), reload loops, or clobbered external edits.
- **CodeMirror 6, Split View & WebView2 Ergonomics:**
  - Memory/state leaks when opening/closing 30–50+ tabs, main-thread freezes on 15–20 MB files or 500k-char single lines, undo/redo history across tab switches and Split View swaps.
  - Shared compartment behavior across left & right split panes (zoom, ruler, word wrap, read-only, whitespace, `Tab`/`Shift+Tab`, `INS`/`OVR`, Find/Replace targeting the focused pane).
  - Keyboard shortcut collisions with WebView2 / CodeMirror defaults (`Ctrl+W`, `Ctrl+R`, `Ctrl+F`, `Ctrl+P`, `Ctrl+Tab`, `Ctrl+U`, `Alt+U`, `F1`–`F5`, `Insert`, `Esc` in modals/floating dialogs).
- **Windows-Specific Edge Cases:**
  - Spaces, Unicode/non-ASCII filenames, case-insensitive path matching, read-only/locked files, DPI scaling / window bounds clamping for floating dialogs, and Windows Clipboard (`cmd_copy_sensitive_text` + clear-on-lock).

---

## Phase 2: Automated Stress & Torture Testing

Write and run temporary automated tests using the existing repo toolchain (`cargo test` in `src-tauri/` and lightweight Node/TypeScript scripts against `src/` logic; do not leave untracked clutter or modify `package.json`):

1. **Large File, Long-Line & Cap Stress Test:**
   - Generate a 20 MB file, a single 500,000-character line file, and a >50 MiB file (both `.txt` and `.sifr`).
   - Benchmark Rust open/encrypt/decrypt/search latency and memory behavior; verify >50 MiB is cleanly rejected and 20 MB / 500k-char files round-trip accurately without panics or freezes.
2. **Dirty-Paste, Unicode & Encoding Torture Test:**
   - Test round-trip fidelity with emojis, combining accents, RTL text, zero-width characters, UTF-8 BOM, UTF-16LE, Windows-1252 bytes, and mixed CRLF/LF endings across plaintext and `.sifr` saves.
3. **Concurrent Disk Mutation & Lock Test:**
   - Simulate modifying, replacing within the same second (mtime granularity), deleting, and marking read-only an open file on disk; verify detection, backup-on-save, and archive/unarchive edge cases.
4. **Rapid-Fire Shortcut, Tab Thrash & Logic Stress Test:**
   - Exercise rapid `Save` / `Save All`, undo/redo across tab switches, 30+ tabs, Split View swaps, `Tab`/`Shift+Tab`, `INS`/`OVR` overwrite mode, Line Operations, and Find/Replace across large text buffers.

---

## Phase 3: Deliverables

Clean up all temporary test files/scripts (keep useful regression tests only if the user asks), then present a structured **Bug & UX Friction Report**:

1. **Critical Bugs (Data Loss, Crashes, Hangs)** — exact file paths, line numbers, root cause, and reproduction steps.
2. **High-Severity Functional Bugs** — broken shortcuts, encoding/line-ending corruption, Split View desyncs, external-change misses, or Tauri IPC errors.
3. **UX Paper Cuts (Journalist & Power-User Feedback)** — subtle daily-driver annoyances (focus loss, cursor/scroll jumps, sluggish UI, confusing prompts, ruler/status-bar mismatches).
4. **Prioritized Fix Plan** — ordered strictly by **risk of data loss first**, then functional reliability, then UX polish.
