---
name: security-audit
description: >-
  Perform a systematic AppSec code review of Sifreli Edit (Windows desktop app built with
  Rust, Tauri v2, and TypeScript/WebView2) covering IPC boundaries, capabilities, Windows
  filesystem/Win32 APIs, unsafe Rust, AES-256-GCM/Argon2id/DPAPI cryptography, and frontend
  XSS/CSP hardening without modifying production code. Use when the user asks for a
  security audit, AppSec review, penetration/threat review, or pre-release security check.
---

# Sifreli Edit — Application Security (AppSec) Audit Skill

Act as an experienced Application Security (AppSec) engineer specializing in **Windows desktop applications built with Rust, Tauri v2, and TypeScript (WebView2)**. Systematically review the **Sifreli Edit** codebase for locally or remotely exploitable vulnerabilities.

## Ground Rules

- **Do NOT modify production code during the audit.** Inspect, verify, and report findings first; wait for user approval before applying fixes.
- **No false positives or filler:** Verify every finding against the exact file and line numbers on disk. If a pass finds zero Critical/High/Medium issues, state that clearly and honestly.
- **Never run `npm run tauri build`** and never modify `c:\MHA\Sifreli\`.
- **Respect Sifreli Edit's core security invariants** (verify these still hold after recent changes):
  - Zero network crates, zero network permissions, zero telemetry.
  - Passwords (`master_password`, `tab_passwords`) live strictly in Rust `Zeroizing<String>` memory — never in JS/TypeScript or localStorage.
  - `MasterVerifier` is Windows DPAPI-sealed on disk (`master_password_verifier_dpapi`) and redacted across IPC (`"[DPAPI]"`).
  - `.sifr` v2 envelope uses AES-256-GCM + Argon2id with AAD binding and `#[serde(deny_unknown_fields)]`.

---

## Audit Checklist

### 1. IPC Bridge & Tauri v2 Capabilities
- Inspect every `#[tauri::command]` in `src-tauri/src/lib.rs`:
  - Lock-state enforcement (`ensure_unlocked(&state)?`) on all sensitive or mutating commands.
  - Backend-issued path/folder grants (`approved_files`, `approved_dirs`, `open_tab_paths`, `WindowEvent::DragDrop` gated on `!is_locked`) — verify no command lets a compromised frontend bypass grants (e.g., via `cmd_import_settings`, `cmd_save_settings`, or `cmd_filter_existing_files`).
  - Backend-enforced security policies from on-disk `settings.json` (`enforce_encryption`, `kdf_preset`, `backup_*`, `archive_folder`, `master_password_*`) — ensure a compromised frontend cannot downgrade KDF strength, write plaintext when `enforce_encryption` is enabled, weaken policies while Master Password is locked, or bypass `load_settings_strict()` via oversized `extra` fields.
  - Concurrency & DoS bounds (`unlock_gate` cooldown, `kdf_gate` Argon2id serialization, payload size limits on save/archive/clipboard/settings).
- Inspect `src-tauri/capabilities/default.json` and `src-tauri/tauri.conf.json`:
  - Least-privilege permissions only (no wildcard `opener` scopes, no unused `dialog`/`fs`/`shell`/`http` permissions).
  - Strict CSP (`default-src 'self'`, `script-src 'self'`, no remote `connect-src`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`).
  - Crash-dump suppression flags (`--disable-breakpad --disable-crash-reporter`) and `nsis.installMode: "currentUser"`.

### 2. Windows-Specific Vulnerabilities & Filesystem Security
- **Path Traversal, UNC/SMB & Reparse Points (`file_ops.rs`, `search.rs`, `settings.rs`, `lib.rs`):**
  - Verify `is_safe_restore_path` / `is_safe_local_dir` block UNC/mixed-slash UNC (`\\server`, `\/server`, `\??\UNC`), device namespaces (`\\.\`), drive-relative paths, `.` / `..`, NTFS ADS (`:stream`), and Win32 reserved devices (`CON`, `NUL`, `COM1`, etc.).
  - Verify `reject_ancestor_symlinks` runs **before** every `.exists()`, `.is_dir()`, `.is_file()`, `fs::canonicalize()`, `fs::create_dir_all()`, `fs::symlink_metadata()`, and `File::open()` so directory symlinks cannot leak Net-NTLMv2 hashes over SMB.
  - Verify `read_file_capped` uses `FILE_FLAG_OPEN_REPARSE_POINT` + handle-based `file.metadata()` to eliminate symlink TOCTOU races.
  - Verify `resolves_to_settings_file` blocks `%APPDATA%\Sifreli\*` including Windows 8.3 short names (`SETTIN~1.JSO`).
  - Verify `validate_user_save_target` blocks executable/script/shortcut extensions, sensitive dotfiles (`.gitconfig`, `desktop.ini`, `.npmrc`, `authorized_keys`), `.ssh\config`, and Windows Startup folder paths.
- **Command Injection:** Confirm zero `std::process::Command`, `cmd.exe`, or PowerShell invocations exist.
- **DLL Hijacking & AppData Resolution:** Confirm `SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32)`, `SetDllDirectoryW("")`, `SetErrorMode(...)` in `main.rs`, and `SHGetKnownFolderPath(FOLDERID_RoamingAppData)` in `settings.rs`.

### 3. Rust Memory Safety (`unsafe` FFI) & Cryptography
- **Audit every `unsafe` block** across `src-tauri/src/*.rs`:
  - Null-pointer checks and zero-length guards before `std::slice::from_raw_parts` / `from_raw_parts_mut` (especially `dpapi_unprotect` when `cbData == 0`).
  - Proper Win32 memory/handle ownership (`LocalFree`, `CoTaskMemFree`, `GlobalFree` only on `SetClipboardData` failure, `CloseClipboard` on every path).
  - Panic safety (`std::panic::catch_unwind`) and non-blocking dispatch inside `extern "system" fn wnd_proc`.
- **Cryptography & Secret Lifecycle (`crypto.rs`, `settings.rs`, `Cargo.toml`, `Cargo.lock`):**
  - Verify `zeroize` feature is enabled AND linked in `Cargo.lock` for `aes`, `aes-gcm`, `argon2`, and `zeroize` (`serde` feature for `OpenFileResponse::Ok::content`).
  - Verify AAD binding, distinct nonces (body vs. metadata), Base64 length caps before decode, Argon2id parameter ceilings, `#[serde(deny_unknown_fields)]`, `subtle::ConstantTimeEq`, and flat `SifrEnvelope` validation in `is_sifr_payload`.
  - Verify Windows Clipboard History (`Win+V`) & Cloud Clipboard exclusion (`ExcludeClipboardContentFromMonitorProcessing`, `CanIncludeInClipboardHistory = 0`, `CanUploadToCloudClipboard = 0`) and fail-closed `Win+L` session lock.

### 4. TypeScript / WebView2 Frontend Security
- Scan all `src/**/*.ts` for XSS and DOM injection sinks (`innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, unsafe CSS/URL interpolation).
- Verify `src/print.ts` builds the print iframe via safe DOM APIs (`textContent` / `style.textContent`) with strict CSS escaping and finite numeric bounds.
- Verify Lock Screen (`src/lockScreen.ts`, `src/main.ts`, `src/styles.css`) clears active editor DOMs, `FindInFilesPanel`, `FindReplacePanel`, modals, and hidden print iframes, sits above all other `z-index` layers, and blocks keyboard/pointer interaction outside the lock overlay.
- Verify zero network calls (`fetch`, `XMLHttpRequest`, `WebSocket`) and minimal dependency surface in `package.json`.

---

## Output Format

For each confirmed vulnerability, report:
- **Severity:** Critical | High | Medium | Low
- **File and line number:** Clickable `file://` link with exact line range
- **Attack scenario:** Concise explanation of how an attacker could exploit it
- **Solution:** Concrete code snippet showing how to securely close the issue

End with a brief **Security Posture Summary** noting what passed verification and whether any Critical/High/Medium findings remain.
