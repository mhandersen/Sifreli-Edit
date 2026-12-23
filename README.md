# Sifreli Edit

A fast, offline, encrypted Windows desktop text editor built with **Rust + Tauri v2 + TypeScript + CodeMirror 6**.

- **Website:** [sifreliedit.com](https://sifreliedit.com/)
- **Online User Manual:** [sifreliedit.com/manual](https://sifreliedit.com/manual/)
- **Author:** Michael Holm Andersen (Zorkytech Inc)

---

## Security & Encryption
- **Authenticated Encryption:** AES-256-GCM (random 96-bit nonce per save)
- **Key Derivation:** Argon2id (`64 MiB` memory, `3` iterations, `4` lanes, random 128-bit salt per save)
- **In-Memory Protection:** Master Password and per-tab passwords are held strictly in Rust `Zeroizing<String>` memory (never stored in JavaScript) and wiped immediately on lock.
- **100% Offline:** Zero network permissions, zero telemetry, zero cloud sync.

## Key Features
- Multi-tab editing with drag-and-drop, unsaved-changes protection, startup session reload, and searchable Recent Files (with *Remove missing*).
- Master Password with optional automatic encrypt/decrypt, Lock Editor (`Ctrl+Alt+L`), idle Auto-Lock timer, and optional Matrix digital rain lock screen.
- Multi-line / column editing (`Alt + Left Drag`), Case Conversion, Insert (Date/Time/Filename/Filepath), and Character Count.
- Non-modal Find & Replace (including *Replace in All Open Files*), resizable Find in Files (Open Documents + recursive folder search across `.txt` and Master-Password `.sifr` files), Go to Line, and line Markers with Marker List.
- Dark & Bright themes with per-theme Color customization across 8 editor areas, Block Cursor (custom color + transparency), Ruler, Cursor Indicator, 6 Editor Font presets, per-tab or global zoom, customizable Toolbar, Window Manager, and Print support (headers, footers, margins, line numbers).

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
