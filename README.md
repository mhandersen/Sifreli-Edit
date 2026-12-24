# Sifreli Edit

A fast, offline, encrypted Windows desktop text editor built with **Rust + Tauri v2 + TypeScript + CodeMirror 6**.

- **Website:** [sifreliedit.com](https://sifreliedit.com/)
- **Online User Manual:** [sifreliedit.com/manual](https://sifreliedit.com/manual/)
- **Author:** Michael Holm Andersen (Zorkytech Inc.)

---

## Security & Encryption
- **Authenticated Encryption (`.sifr` v2):** AES-256-GCM with full-header Associated Authenticated Data (binding format version, KDF parameters, cipher, and metadata presence) and distinct random 96-bit nonces per save for both document text and optional per-file metadata (File Info & Archive metadata).
- **Key Derivation:** Argon2id with configurable strength presets under **Settings → Security** — **Standard** (`64 MiB`, `3` iterations, `4` lanes — default), **High** (`128 MiB`, `4` iterations), or **Paranoid** (`256 MiB`, `6` iterations), with a random 128-bit salt per save and strict KDF/envelope bounds.
- **Windows DPAPI & In-Memory Protection:** The Master Password verifier is sealed at rest in `settings.json` using **Windows DPAPI** (`CryptProtectData` with app-specific entropy) and redacted over IPC. Master Password and per-tab passwords are held strictly in Rust `Zeroizing<String>` memory (never stored in JavaScript), backed by serialized progressive-backoff unlock throttling, backend-enforced lock state, and immediate memory/DOM wipe on lock.
- **OS & File-System Hardening:** Atomic writes (`O_EXCL` + `sync_all`), strict local-disk path validation blocking UNC/SMB paths, symlinks, NTFS ADS, reserved device names, and executable/script extensions, plus Windows DLL search-order hardening (`LOAD_LIBRARY_SEARCH_SYSTEM32`), crash-dump suppression, least-privilege Tauri capabilities, and a strict Content Security Policy.
- **100% Offline:** Zero network permissions, zero telemetry, zero cloud sync.

## Key Features
- **Multi-Tab Editing & Context Menus:** Drag-and-drop tabs, unsaved-changes protection, startup session reload, searchable Recent Files (with *Remove missing*), default **Working Folder** for new files, and custom themed right-click context menus on tabs and inside the editor.
- **Master Password & Lock Screen:** Optional automatic encrypt/decrypt, Lock Editor (`Ctrl+Alt+L`), idle Auto-Lock timer, and optional Matrix digital rain lock screen.
- **Encrypted File Info Metadata:** Store **Author**, **Description**, and **Tags** encrypted inside each `.sifr` file (**File → File Info...** or toolbar icon), with a configurable **Default author** in Settings.
- **Archive & Unarchive:** Archive finished files to a dedicated **Archive folder** (Move or Copy mode, with confirmation and overwrite/abort warnings), browse via **View Archived Files** (sortable by File Name, Author, Archive Date, Size), open archived files in dimmed **read-only** tabs, **Search Archive** across text and metadata, and **Unarchive** files back to their original location.
- **Backup on Save:** Optional automatic encrypted backup on every save to a configurable folder with an optional filename suffix (e.g. `-backup`) for external/cloud folder version history.
- **Editing & Generation Tools:** Multi-line / column editing (`Alt + Left Drag`), Case Conversion, **Generate Password** (cryptographically random with presets, entropy meter, custom symbols, and ambiguous-character exclusion), Insert (**Date**, **Date Long**, **Time**, **Time Long**, **Full Date / Time**, **Filename**, **Filepath**, **GUID**), and Character Count.
- **Search & Navigation:** Non-modal Find & Replace (including *Replace in All Open Files*), resizable Find in Files (Open Documents + recursive folder search across `.txt` and Master-Password `.sifr` files, including File Info metadata), Go to Line, and line Markers with Marker List.
- **Skins, Customization & Transfer:** **Dark**, **Medium**, and **Bright** skins with 3 skin-tuned toolbar icon colors (plus single-color override), per-theme Color customization across 8 editor areas, Block Cursor (custom color + transparency), Ruler, Cursor Indicator, 6 Editor Font presets, per-tab or global zoom, **Window → Always on Top**, Window Manager, Print support (headers, footers, margins, line numbers), and **Export / Import Settings** (excluding Master Password hashes/salts).

## Development

Prerequisites: Node.js, Rust (`stable-x86_64-pc-windows-msvc`), and Microsoft Visual Studio C++ Build Tools (with Windows SDK).

```powershell
# Install frontend dependencies
npm install

# Run in development mode
npm run tauri dev

# Verify TypeScript + Vite build
npm run build

# Run Rust unit tests
cd src-tauri && cargo test
```

## License

This program is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License** as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

See [LICENSE](./LICENSE) or [https://www.gnu.org/licenses/](https://www.gnu.org/licenses/) for details.
