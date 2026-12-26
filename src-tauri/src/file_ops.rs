//! Async file I/O, encrypted open/save, and CLI file helpers.

use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf, Prefix};
use std::time::{SystemTime, UNIX_EPOCH};

use rand::RngCore;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::crypto::{self, CryptoError, FileMetadata};

pub const MAX_OPEN_FILE_BYTES: u64 = 50 * 1024 * 1024; // 50 MiB plaintext document cap
/// On-disk size ceiling for `.sifr` JSON envelopes (50 MiB plaintext + AES-GCM tag + Base64 +33% + metadata).
pub const MAX_OPEN_SIFR_BYTES: u64 = 70 * 1024 * 1024; // 70 MiB
pub const MAX_SCAN_FILE_BYTES: u64 = 25 * 1024 * 1024; // 25 MiB

pub const ENCODING_UTF8: &str = "utf8";
pub const ENCODING_UTF8_BOM: &str = "utf8-bom";
pub const ENCODING_UTF16LE: &str = "utf16le";
pub const ENCODING_UTF16BE: &str = "utf16be";
pub const ENCODING_WINDOWS_1252: &str = "windows-1252";

/// Complete Windows-1252 (CP1252) table for bytes `0x80..=0x9F`.
/// Undefined CP1252 slots (`0x81`, `0x8D`, `0x8F`, `0x90`, `0x9D`) map to their
/// C1 control code points so decoding and re-encoding is 100% lossless.
const CP1252_80_9F: [char; 32] = [
    '\u{20AC}', '\u{0081}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{008D}', '\u{017D}', '\u{008F}',
    '\u{0090}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{009D}', '\u{017E}', '\u{0178}',
];

/// Decodes raw plaintext file bytes without silent `U+FFFD` replacement corruption.
/// Detects UTF-8 BOM, UTF-16LE BOM, UTF-16BE BOM, UTF-8, and falls back to lossless Windows-1252.
pub fn decode_plaintext_bytes(raw: &[u8]) -> (Zeroizing<String>, &'static str) {
    if let Some(rest) = raw.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        if let Ok(s) = std::str::from_utf8(rest) {
            return (Zeroizing::new(s.to_string()), ENCODING_UTF8_BOM);
        }
    }
    if let Some(rest) = raw.strip_prefix(&[0xFF, 0xFE]) {
        if rest.len() % 2 == 0 {
            let units = rest
                .chunks_exact(2)
                .map(|c| u16::from_le_bytes([c[0], c[1]]));
            let mut out = String::with_capacity(rest.len() / 2);
            for r in char::decode_utf16(units) {
                out.push(r.unwrap_or('\u{FFFD}'));
            }
            return (Zeroizing::new(out), ENCODING_UTF16LE);
        }
    }
    if let Some(rest) = raw.strip_prefix(&[0xFE, 0xFF]) {
        if rest.len() % 2 == 0 {
            let units = rest
                .chunks_exact(2)
                .map(|c| u16::from_be_bytes([c[0], c[1]]));
            let mut out = String::with_capacity(rest.len() / 2);
            for r in char::decode_utf16(units) {
                out.push(r.unwrap_or('\u{FFFD}'));
            }
            return (Zeroizing::new(out), ENCODING_UTF16BE);
        }
    }
    if let Ok(s) = std::str::from_utf8(raw) {
        return (Zeroizing::new(s.to_string()), ENCODING_UTF8);
    }

    let mut out = String::with_capacity(raw.len());
    for &b in raw {
        if (0x80..=0x9F).contains(&b) {
            out.push(CP1252_80_9F[(b - 0x80) as usize]);
        } else {
            out.push(b as char);
        }
    }
    (Zeroizing::new(out), ENCODING_WINDOWS_1252)
}

fn try_encode_windows_1252(content: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(content.len());
    for ch in content.chars() {
        let cp = ch as u32;
        if cp <= 0x7F || (0xA0..=0xFF).contains(&cp) {
            out.push(cp as u8);
        } else if let Some(idx) = CP1252_80_9F.iter().position(|&c| c == ch) {
            out.push(0x80 + idx as u8);
        } else {
            return None;
        }
    }
    Some(out)
}

/// Encodes plaintext content preserving the requested encoding. If a `windows-1252`
/// document now contains characters outside CP1252 (e.g., emojis), it upgrades
/// losslessly to UTF-8 rather than silently dropping characters.
pub fn encode_plaintext_bytes(content: &str, encoding: Option<&str>) -> (Vec<u8>, &'static str) {
    match encoding.unwrap_or(ENCODING_UTF8) {
        ENCODING_UTF8_BOM => {
            let mut out = Vec::with_capacity(3 + content.len());
            out.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
            out.extend_from_slice(content.as_bytes());
            (out, ENCODING_UTF8_BOM)
        }
        ENCODING_UTF16LE => {
            let mut out = Vec::with_capacity(2 + content.len() * 2);
            out.extend_from_slice(&[0xFF, 0xFE]);
            for u in content.encode_utf16() {
                out.extend_from_slice(&u.to_le_bytes());
            }
            (out, ENCODING_UTF16LE)
        }
        ENCODING_UTF16BE => {
            let mut out = Vec::with_capacity(2 + content.len() * 2);
            out.extend_from_slice(&[0xFE, 0xFF]);
            for u in content.encode_utf16() {
                out.extend_from_slice(&u.to_be_bytes());
            }
            (out, ENCODING_UTF16BE)
        }
        ENCODING_WINDOWS_1252 => {
            if let Some(cp1252) = try_encode_windows_1252(content) {
                (cp1252, ENCODING_WINDOWS_1252)
            } else {
                (content.as_bytes().to_vec(), ENCODING_UTF8)
            }
        }
        _ => (content.as_bytes().to_vec(), ENCODING_UTF8),
    }
}

/// Windows executable, script, shortcut, and autorun file extensions that Sifreli Edit
/// must never write via Save, Backup, Archive, or Unarchive.
const BLOCKED_SAVE_EXTENSIONS: &[&str] = &[
    "exe",
    "dll",
    "sys",
    "drv",
    "ocx",
    "cpl",
    "bat",
    "cmd",
    "ps1",
    "psm1",
    "psd1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "hta",
    "scr",
    "msi",
    "msp",
    "lnk",
    "url",
    "scf",
    "reg",
    "com",
    "pif",
    "inf",
    "chm",
    "msc",
    "sct",
    "wsc",
    "jar",
    "py",
    "pyw",
    "rb",
    "pl",
    "sh",
    "ahk",
    "appref-ms",
    "settingcontent-ms",
    "library-ms",
    "searchconnector-ms",
    "website",
    "diagcab",
    "xsl",
    "xslt",
    "application",
    "gadget",
    "iso",
    "vhd",
    "vhdx",
    "img",
];

/// Sensitive dotfiles and OS config filenames that must never be overwritten via editor save.
const BLOCKED_SAVE_FILENAMES: &[&str] = &[
    "desktop.ini",
    ".gitconfig",
    ".npmrc",
    ".yarnrc",
    ".yarnrc.yml",
    "authorized_keys",
    "id_rsa",
    "id_ed25519",
    ".bashrc",
    ".zshrc",
    ".profile",
];

fn is_win32_reserved_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or(name).trim();
    matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "CONIN$"
            | "CONOUT$"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Strictly validates a local disk path (`A:\...`..`Z:\...`), blocking all UNC
/// variants (`\\server\share`, `\/server\share`, `\??\UNC\...`, `\\?\UNC\...`),
/// device namespaces (`\\.\...`), drive-relative paths (`C:foo`), `.` / `..`
/// segments, NTFS Alternate Data Streams (`file.sifr:ads`), and Win32 reserved
/// device names (`CON`, `NUL`, `COM1`, etc.).
fn has_strict_local_disk_components(path_str: &str, require_leaf: bool) -> bool {
    let trimmed = path_str.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| (c as u32) < 0x20) {
        return false;
    }
    if trimmed
        .split(['\\', '/'])
        .any(|seg| seg == "." || seg == "..")
    {
        return false;
    }
    let p = Path::new(trimmed);
    let mut comps = p.components();

    #[cfg(windows)]
    {
        match comps.next() {
            Some(Component::Prefix(pref)) if matches!(pref.kind(), Prefix::Disk(_)) => {}
            _ => return false,
        }
        if !matches!(comps.next(), Some(Component::RootDir)) {
            return false;
        }
    }

    #[cfg(not(windows))]
    {
        if !matches!(comps.next(), Some(Component::RootDir)) {
            return false;
        }
    }

    let mut normal_count = 0usize;
    for comp in comps {
        match comp {
            Component::Normal(seg) => {
                let Some(s) = seg.to_str() else {
                    return false;
                };
                if s.is_empty()
                    || s.ends_with('.')
                    || s.ends_with(' ')
                    || s.chars().any(|c| matches!(c, ':' | '<' | '>' | '"' | '|' | '?' | '*'))
                    || is_win32_reserved_device_name(s)
                {
                    return false;
                }
                normal_count += 1;
            }
            // Reject CurDir (.), ParentDir (..), or any unexpected prefix/root
            _ => return false,
        }
    }

    !require_leaf || normal_count >= 1
}

/// Walks every existing ancestor component of `path` using `symlink_metadata`
/// (which inspects reparse points locally without traversing them) and rejects
/// any symbolic link or NTFS directory junction BEFORE `canonicalize` or `File::open`
/// can traverse into a remote UNC share or restricted location.
pub fn reject_ancestor_symlinks(path: &Path) -> Result<(), String> {
    let mut current = PathBuf::new();
    for comp in path.components() {
        current.push(comp);
        if matches!(comp, Component::Normal(_)) {
            if let Ok(meta) = fs::symlink_metadata(&current) {
                if meta.file_type().is_symlink() {
                    return Err(format!(
                        "Refusing to traverse symbolic link or junction '{}'.",
                        current.display()
                    ));
                }
            }
        }
    }
    Ok(())
}

/// Verifies that an existing directory's canonicalized target still resides on a
/// local disk drive (blocking NTFS directory junctions / symlinks that redirect
/// to a remote UNC share).
pub fn ensure_canonical_local_dir(dir: &Path) -> Result<PathBuf, String> {
    reject_ancestor_symlinks(dir)?;
    let canon = fs::canonicalize(dir)
        .map_err(|e| format!("Could not resolve directory '{}': {e}", dir.display()))?;
    #[cfg(windows)]
    {
        let mut comps = canon.components();
        match comps.next() {
            Some(Component::Prefix(pref))
                if matches!(pref.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)) => {}
            _ => {
                return Err(
                    "Directory resolves to a remote/UNC or device namespace (blocked).".to_string()
                );
            }
        }
    }
    Ok(canon)
}

/// True if `path` resolves to Sifreli Edit's own `settings.json` or any file inside
/// Sifreli Edit's internal AppData config directory (regardless of `/` vs `\` separators,
/// `.` segments, symlinks/junctions, or Windows 8.3 short names like `SETTIN~1.JSO`).
pub fn resolves_to_settings_file(path: &Path) -> bool {
    let settings_p = crate::settings::settings_path();

    // 1. Normalized component-by-component case-insensitive check
    let norm_comps = |p: &Path| -> Vec<String> {
        p.components()
            .filter(|c| !matches!(c, Component::CurDir))
            .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
            .collect()
    };
    if norm_comps(path) == norm_comps(&settings_p) {
        return true;
    }

    // 2. Canonicalized parent check: reject any target residing inside Sifreli's config dir
    // (covers 8.3 short filenames such as SETTIN~1.JSO as well as temp files).
    if let (Some(p_parent), Some(s_parent)) = (path.parent(), settings_p.parent()) {
        let p_parent_eff = if p_parent.as_os_str().is_empty() {
            Path::new(".")
        } else {
            p_parent
        };
        if reject_ancestor_symlinks(p_parent_eff).is_err() {
            if let (Some(p_name), Some(s_name)) = (path.file_name(), settings_p.file_name()) {
                if p_name
                    .to_string_lossy()
                    .eq_ignore_ascii_case(&s_name.to_string_lossy())
                {
                    return true;
                }
            }
            return false;
        }
        if let (Ok(cp), Ok(cs)) = (fs::canonicalize(p_parent_eff), fs::canonicalize(s_parent)) {
            if cp
                .to_string_lossy()
                .eq_ignore_ascii_case(&cs.to_string_lossy())
            {
                return true;
            }
        }
    }

    false
}

/// Reads at most `max_bytes` from `path` on a single opened handle (`Read::take`),
/// rejecting ancestor and leaf symbolic links/junctions and checking metadata on
/// the opened handle to eliminate metadata-to-read TOCTOU races.
pub fn read_file_capped(path: &Path, max_bytes: u64) -> Result<Vec<u8>, String> {
    reject_ancestor_symlinks(path)?;

    #[cfg(windows)]
    let file = {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        OpenOptions::new()
            .read(true)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
            .map_err(|e| e.to_string())?
    };

    #[cfg(not(windows))]
    let file = {
        let sym_meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
        if sym_meta.file_type().is_symlink() {
            return Err(format!(
                "Refusing to read symbolic link '{}'.",
                path.display()
            ));
        }
        std::fs::File::open(path).map_err(|e| e.to_string())?
    };

    let meta = file.metadata().map_err(|e| e.to_string())?;
    if meta.file_type().is_symlink() {
        return Err(format!(
            "Refusing to read symbolic link '{}'.",
            path.display()
        ));
    }
    if !meta.is_file() {
        return Err(format!("'{}' is not a regular file.", path.display()));
    }
    if meta.len() > max_bytes {
        return Err(format!(
            "File exceeds maximum supported size ({} MiB).",
            max_bytes / (1024 * 1024)
        ));
    }

    let cap_hint = usize::try_from(meta.len()).unwrap_or(0).min(1024 * 1024);
    let mut buf = Vec::with_capacity(cap_hint);
    file.take(max_bytes + 1)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    if (buf.len() as u64) > max_bytes {
        let _wipe = Zeroizing::new(buf);
        return Err(format!(
            "File exceeds maximum supported size ({} MiB).",
            max_bytes / (1024 * 1024)
        ));
    }
    Ok(buf)
}

/// Rejects UNC paths (including mixed-slash `\/server\share`), device paths,
/// relative/traversal/ADS paths, and overwriting Sifreli's own `settings.json`.
pub fn is_safe_restore_path(path_str: &str) -> bool {
    if !has_strict_local_disk_components(path_str, true) {
        return false;
    }
    let p = Path::new(path_str.trim());
    !resolves_to_settings_file(p)
}

/// Validates a local folder path for Backup / Archive / Working / Search Folder.
pub fn is_safe_local_dir(dir_str: &str) -> bool {
    has_strict_local_disk_components(dir_str, false)
}

/// Validates that `path_str` is a safe local disk file path (not UNC, traversal, ADS,
/// reserved device, or `settings.json`) and does not target a blocked Windows executable,
/// script, shortcut, autorun extension, sensitive dotfile, Startup folder, or `.ssh/config`.
pub fn validate_user_save_target(path_str: &str) -> Result<(), String> {
    if !is_safe_restore_path(path_str) {
        return Err(
            "Refusing to write to an unsafe, reserved, or remote (UNC) path.".to_string(),
        );
    }
    let p = Path::new(path_str.trim());
    if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
        let lower = ext.to_ascii_lowercase();
        if BLOCKED_SAVE_EXTENSIONS.contains(&lower.as_str()) {
            return Err(format!(
                "Refusing to write executable or script file extension '.{lower}'."
            ));
        }
    }
    if let Some(fname) = p.file_name().and_then(|n| n.to_str()) {
        let lower_name = fname.to_ascii_lowercase();
        if BLOCKED_SAVE_FILENAMES.contains(&lower_name.as_str()) {
            return Err(format!(
                "Refusing to write sensitive system or configuration file '{fname}'."
            ));
        }
        // Block ~/.ssh/config specifically
        if lower_name == "config"
            && p.parent()
                .and_then(|par| par.file_name())
                .and_then(|n| n.to_str())
                .is_some_and(|d| d.eq_ignore_ascii_case(".ssh"))
        {
            return Err("Refusing to write SSH configuration file.".to_string());
        }
    }
    let norm_lower = path_str.trim().replace('/', "\\").to_ascii_lowercase();
    if norm_lower.contains("\\start menu\\programs\\startup\\") {
        return Err("Refusing to write into Windows Startup folder.".to_string());
    }
    Ok(())
}

/// Case-insensitive component comparison for two validated local Windows paths.
pub fn same_local_path(a: &str, b: &str) -> bool {
    let norm = |s: &str| -> Vec<String> {
        Path::new(s.trim())
            .components()
            .filter(|c| !matches!(c, Component::CurDir))
            .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
            .collect()
    };
    let na = norm(a);
    let nb = norm(b);
    !na.is_empty() && na == nb
}

/// Verifies that `file_path_str` is a regular (non-symlink) file located directly
/// inside `dir_str` after canonicalizing directory junctions.
pub fn is_direct_child_of_local_dir(file_path_str: &str, dir_str: &str) -> bool {
    if !is_safe_restore_path(file_path_str) || !is_safe_local_dir(dir_str) {
        return false;
    }
    let file_path = Path::new(file_path_str.trim());
    let dir_path = Path::new(dir_str.trim());
    if reject_ancestor_symlinks(file_path).is_err() || reject_ancestor_symlinks(dir_path).is_err() {
        return false;
    }
    let Ok(sym_meta) = fs::symlink_metadata(file_path) else {
        return false;
    };
    if sym_meta.file_type().is_symlink() || !sym_meta.is_file() {
        return false;
    }
    let Some(parent) = file_path.parent() else {
        return false;
    };
    let Ok(canon_dir) = ensure_canonical_local_dir(dir_path) else {
        return false;
    };
    let Ok(canon_parent) = ensure_canonical_local_dir(parent) else {
        return false;
    };
    canon_parent
        .to_string_lossy()
        .eq_ignore_ascii_case(&canon_dir.to_string_lossy())
}

#[derive(Debug, Clone, Deserialize)]
pub struct BackupOptions {
    pub enabled: bool,
    pub folder: String,
    pub suffix: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileStamp {
    pub mtime_secs: u64,
    pub mtime_nanos: u32,
    pub size: u64,
}

#[derive(Debug, Serialize)]
pub struct SaveFileResponse {
    pub mtime: u64,
    pub mtime_nanos: u32,
    pub file_size: u64,
    pub backup_error: Option<String>,
    pub encoding: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status")]
pub enum ArchiveFileResponse {
    #[serde(rename = "archived")]
    Archived {
        archive_path: String,
        archived_at: u64,
    },
    #[serde(rename = "exists")]
    Exists {
        archive_path: String,
        existing_mtime: u64,
    },
}

#[derive(Debug, Clone, Serialize)]
pub struct ArchivedFileEntry {
    pub path: String,
    pub file_name: String,
    pub author: String,
    pub archived_at: u64,
    pub mtime: u64,
    pub size: u64,
    pub original_path: Option<String>,
    pub tags: Vec<String>,
    pub is_encrypted: bool,
    pub locked: bool,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status")]
pub enum UnarchiveFileResponse {
    #[serde(rename = "unarchived")]
    Unarchived { restored_path: String },
    #[serde(rename = "confirm_restore")]
    ConfirmRestore { target_path: String },
    #[serde(rename = "exists")]
    Exists {
        target_path: String,
        existing_mtime: u64,
    },
    #[serde(rename = "need_password")]
    NeedPassword { path: String, master_failed: bool },
    #[serde(rename = "wrong_password")]
    WrongPassword { path: String },
    #[serde(rename = "need_target_path")]
    NeedTargetPath { path: String },
}

#[derive(Debug, Serialize)]
#[serde(tag = "status")]
pub enum OpenFileResponse {
    #[serde(rename = "ok")]
    Ok {
        path: String,
        content: Zeroizing<String>,
        is_encrypted: bool,
        used_master: bool,
        mtime: u64,
        mtime_nanos: u32,
        file_size: u64,
        disk_readonly: bool,
        metadata: FileMetadata,
        encoding: String,
    },
    #[serde(rename = "need_password")]
    NeedPassword {
        path: String,
        master_failed: bool,
    },
    #[serde(rename = "wrong_password")]
    WrongPassword { path: String },
    #[serde(rename = "corrupted")]
    Corrupted { path: String, message: String },
    #[serde(rename = "error")]
    Error { path: String, message: String },
}

/// Atomically writes `bytes` to `path` (for user/document/export files),
/// blocking `settings.json` overwrites, symbolic links, and remote/UNC directory junctions.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_impl(path, bytes, false)
}

/// Atomically writes `settings.json` itself (only called by `settings::save_settings`).
pub(crate) fn atomic_write_settings(path: &Path, bytes: &[u8]) -> Result<(), String> {
    atomic_write_impl(path, bytes, true)
}

fn atomic_write_impl(path: &Path, bytes: &[u8], allow_settings_file: bool) -> Result<(), String> {
    if !allow_settings_file && resolves_to_settings_file(path) {
        return Err("Refusing to overwrite Sifreli Edit's settings.json.".to_string());
    }
    reject_ancestor_symlinks(path)?;
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Refusing to overwrite symbolic link '{}'.",
                path.display()
            ));
        }
        if meta.permissions().readonly() {
            return Err(format!(
                "Cannot save '{}' because the file is marked Read-Only on disk. Clear the Read-Only attribute in Windows Properties or use Save As...",
                path.display()
            ));
        }
    }

    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    // Verify parent does not redirect through an NTFS junction/symlink to a UNC share
    let _ = ensure_canonical_local_dir(parent)?;
    let fname = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");

    let mut rand_bytes = [0u8; 8];
    rand::thread_rng().fill_bytes(&mut rand_bytes);
    let suffix: String = rand_bytes.iter().map(|b| format!("{b:02x}")).collect();
    let tmp_path = parent.join(format!(".{fname}.{suffix}.tmp"));

    let write_res = (|| -> std::io::Result<()> {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(e.to_string());
    }

    let mut last_err = None;
    let backoff_ms = [25u64, 50, 100, 150];
    for attempt in 0..=backoff_ms.len() {
        match fs::rename(&tmp_path, path) {
            Ok(()) => {
                last_err = None;
                break;
            }
            Err(e) => {
                let retryable = e.kind() == std::io::ErrorKind::PermissionDenied
                    || matches!(e.raw_os_error(), Some(5) | Some(32));
                if retryable && attempt < backoff_ms.len() {
                    std::thread::sleep(std::time::Duration::from_millis(backoff_ms[attempt]));
                    last_err = Some(e);
                    continue;
                }
                last_err = Some(e);
                break;
            }
        }
    }
    if let Some(e) = last_err {
        let _ = fs::remove_file(&tmp_path);
        return Err(e.to_string());
    }

    Ok(())
}

pub fn file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    let dur = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .unwrap_or_default();
    Some(FileStamp {
        mtime_secs: dur.as_secs(),
        mtime_nanos: dur.subsec_nanos(),
        size: meta.len(),
    })
}

pub fn file_mtime_secs(path: &Path) -> u64 {
    file_stamp(path).map(|s| s.mtime_secs).unwrap_or(0)
}

pub fn open_file_blocking(
    path_str: &str,
    explicit_password: Option<&str>,
    master_password: Option<&str>,
) -> OpenFileResponse {
    if !is_safe_restore_path(path_str) {
        return OpenFileResponse::Error {
            path: path_str.to_string(),
            message: "Refusing to open unsafe, reserved, or remote (UNC) path.".to_string(),
        };
    }
    let path = Path::new(path_str);
    let ext_is_sifr = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("sifr"))
        .unwrap_or(false);
    let read_cap = if ext_is_sifr {
        MAX_OPEN_SIFR_BYTES
    } else {
        MAX_OPEN_FILE_BYTES
    };
    let raw = match read_file_capped(path, read_cap) {
        Ok(b) => Zeroizing::new(b),
        Err(e) => {
            return OpenFileResponse::Error {
                path: path_str.to_string(),
                message: e,
            }
        }
    };
    let stamp = file_stamp(path).unwrap_or_default();
    let mtime = stamp.mtime_secs;
    let mtime_nanos = stamp.mtime_nanos;
    let file_size = stamp.size;
    let disk_readonly = fs::symlink_metadata(path)
        .map(|m| m.permissions().readonly())
        .unwrap_or(false);

    let is_sifr = ext_is_sifr || crypto::is_sifr_payload(&raw);

    if !is_sifr {
        if (raw.len() as u64) > MAX_OPEN_FILE_BYTES {
            return OpenFileResponse::Error {
                path: path_str.to_string(),
                message: format!(
                    "File exceeds maximum supported size ({} MiB).",
                    MAX_OPEN_FILE_BYTES / (1024 * 1024)
                ),
            };
        }
        let (content, encoding) = decode_plaintext_bytes(&raw);
        return OpenFileResponse::Ok {
            path: path_str.to_string(),
            content,
            is_encrypted: false,
            used_master: false,
            mtime,
            mtime_nanos,
            file_size,
            disk_readonly,
            metadata: FileMetadata::default(),
            encoding: encoding.to_string(),
        };
    }

    // 1. Explicit password supplied by user prompt
    if let Some(pw) = explicit_password {
        return match crypto::decrypt_file(&raw, pw) {
            Ok((content, metadata)) => {
                if (content.len() as u64) > MAX_OPEN_FILE_BYTES {
                    return OpenFileResponse::Error {
                        path: path_str.to_string(),
                        message: format!(
                            "Document exceeds maximum supported size ({} MiB).",
                            MAX_OPEN_FILE_BYTES / (1024 * 1024)
                        ),
                    };
                }
                OpenFileResponse::Ok {
                    path: path_str.to_string(),
                    content,
                    is_encrypted: true,
                    used_master: false,
                    mtime,
                    mtime_nanos,
                    file_size,
                    disk_readonly,
                    metadata,
                    encoding: ENCODING_UTF8.to_string(),
                }
            }
            Err(CryptoError::WrongPassword) => OpenFileResponse::WrongPassword {
                path: path_str.to_string(),
            },
            Err(CryptoError::CorruptedFile(msg)) | Err(CryptoError::Internal(msg)) => {
                OpenFileResponse::Corrupted {
                    path: path_str.to_string(),
                    message: msg,
                }
            }
        };
    }

    // 2. If Master Password is unlocked, always try it first silently
    if let Some(mpw) = master_password {
        return match crypto::decrypt_file(&raw, mpw) {
            Ok((content, metadata)) => {
                if (content.len() as u64) > MAX_OPEN_FILE_BYTES {
                    return OpenFileResponse::Error {
                        path: path_str.to_string(),
                        message: format!(
                            "Document exceeds maximum supported size ({} MiB).",
                            MAX_OPEN_FILE_BYTES / (1024 * 1024)
                        ),
                    };
                }
                OpenFileResponse::Ok {
                    path: path_str.to_string(),
                    content,
                    is_encrypted: true,
                    used_master: true,
                    mtime,
                    mtime_nanos,
                    file_size,
                    disk_readonly,
                    metadata,
                    encoding: ENCODING_UTF8.to_string(),
                }
            }
            Err(CryptoError::WrongPassword) => OpenFileResponse::NeedPassword {
                path: path_str.to_string(),
                master_failed: true,
            },
            Err(CryptoError::CorruptedFile(msg)) | Err(CryptoError::Internal(msg)) => {
                OpenFileResponse::Corrupted {
                    path: path_str.to_string(),
                    message: msg,
                }
            }
        };
    }

    OpenFileResponse::NeedPassword {
        path: path_str.to_string(),
        master_failed: false,
    }
}

pub fn build_backup_path(
    source_path: &Path,
    backup_folder: &str,
    suffix: &str,
) -> Result<PathBuf, String> {
    let stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Could not determine source filename for backup.".to_string())?;
    let safe_suffix: String = suffix
        .chars()
        .filter(|c| {
            (*c as u32) >= 0x20
                && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
        .collect();
    let backup_name = match source_path.extension().and_then(|e| e.to_str()) {
        Some(ext) if !ext.is_empty() => format!("{stem}{safe_suffix}.{ext}"),
        _ => format!("{stem}{safe_suffix}"),
    };
    let joined = PathBuf::from(backup_folder.trim()).join(backup_name);
    validate_user_save_target(&joined.to_string_lossy())?;
    Ok(joined)
}

fn write_backup_file(
    source_path: &Path,
    bytes: &[u8],
    folder: &str,
    suffix: &str,
) -> Result<(), String> {
    if !is_safe_local_dir(folder) {
        return Err("Backup folder must be a valid local directory (UNC/remote paths are blocked).".to_string());
    }
    let dest_dir = Path::new(folder);
    reject_ancestor_symlinks(dest_dir)?;
    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Could not access backup folder '{folder}': {e}"))?;
    let canon_dir = ensure_canonical_local_dir(dest_dir)?;

    let backup_path = build_backup_path(source_path, folder, suffix)?;

    // Avoid redundantly overwriting if the backup resolves to the exact same file
    if let (Ok(canon_src), Some(fname)) = (fs::canonicalize(source_path), backup_path.file_name()) {
        let canon_dest = canon_dir.join(fname);
        if canon_src == canon_dest {
            return Ok(());
        }
    }

    atomic_write(&backup_path, bytes)
        .map_err(|e| format!("Could not write backup '{}': {e}", backup_path.display()))?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn save_file_blocking(
    path_str: &str,
    content: &str,
    encrypted: bool,
    password: Option<&str>,
    backup: Option<&BackupOptions>,
    metadata: Option<&FileMetadata>,
    kdf_preset: Option<&str>,
) -> Result<SaveFileResponse, String> {
    save_file_blocking_with_encoding(
        path_str,
        content,
        encrypted,
        password,
        backup,
        metadata,
        kdf_preset,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn save_file_blocking_with_encoding(
    path_str: &str,
    content: &str,
    encrypted: bool,
    password: Option<&str>,
    backup: Option<&BackupOptions>,
    metadata: Option<&FileMetadata>,
    kdf_preset: Option<&str>,
    encoding: Option<&str>,
) -> Result<SaveFileResponse, String> {
    validate_user_save_target(path_str)?;
    if (content.len() as u64) > MAX_OPEN_FILE_BYTES {
        return Err(format!(
            "Document exceeds maximum supported size ({} MiB).",
            MAX_OPEN_FILE_BYTES / (1024 * 1024)
        ));
    }
    let path = Path::new(path_str);
    let (bytes, final_encoding): (Vec<u8>, &'static str) = if encrypted {
        let pw = password
            .filter(|p| !p.is_empty())
            .ok_or_else(|| "Missing or empty encryption password.".to_string())?;
        let kdf = crypto::kdf_params_for_preset(kdf_preset);
        let enc = crypto::encrypt_file_with_params(content, metadata, pw, kdf)
            .map_err(|e| e.to_string())?;
        if (enc.len() as u64) > MAX_OPEN_SIFR_BYTES {
            return Err(format!(
                "Encrypted document exceeds maximum supported file size ({} MiB).",
                MAX_OPEN_SIFR_BYTES / (1024 * 1024)
            ));
        }
        (enc, ENCODING_UTF8)
    } else {
        let (plain_bytes, enc_name) = encode_plaintext_bytes(content, encoding);
        if (plain_bytes.len() as u64) > MAX_OPEN_FILE_BYTES {
            return Err(format!(
                "Encoded document exceeds maximum supported size ({} MiB).",
                MAX_OPEN_FILE_BYTES / (1024 * 1024)
            ));
        }
        (plain_bytes, enc_name)
    };
    atomic_write(path, &bytes)?;
    let stamp = file_stamp(path).unwrap_or_default();

    let mut backup_error = None;
    if let Some(bk) = backup {
        if bk.enabled {
            let folder = bk.folder.trim();
            if folder.is_empty() {
                backup_error =
                    Some("Backup folder is not configured in Settings → Files.".to_string());
            } else if let Err(err) = write_backup_file(path, &bytes, folder, &bk.suffix) {
                backup_error = Some(err);
            }
        }
    }

    Ok(SaveFileResponse {
        mtime: stamp.mtime_secs,
        mtime_nanos: stamp.mtime_nanos,
        file_size: stamp.size,
        backup_error,
        encoding: final_encoding.to_string(),
    })
}

#[allow(clippy::too_many_arguments)]
pub fn archive_file_blocking(
    source_path_str: &str,
    content: &str,
    encrypted: bool,
    password: Option<&str>,
    metadata: &FileMetadata,
    archive_folder: &str,
    move_file: bool,
    overwrite: bool,
    kdf_preset: Option<&str>,
) -> Result<ArchiveFileResponse, String> {
    archive_file_blocking_with_encoding(
        source_path_str,
        content,
        encrypted,
        password,
        metadata,
        archive_folder,
        move_file,
        overwrite,
        kdf_preset,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn archive_file_blocking_with_encoding(
    source_path_str: &str,
    content: &str,
    encrypted: bool,
    password: Option<&str>,
    metadata: &FileMetadata,
    archive_folder: &str,
    move_file: bool,
    overwrite: bool,
    kdf_preset: Option<&str>,
    encoding: Option<&str>,
) -> Result<ArchiveFileResponse, String> {
    if !is_safe_restore_path(source_path_str) {
        return Err("Refusing to archive an unsafe or remote (UNC) source path.".to_string());
    }
    if (content.len() as u64) > MAX_OPEN_FILE_BYTES {
        return Err(format!(
            "Document exceeds maximum supported size ({} MiB).",
            MAX_OPEN_FILE_BYTES / (1024 * 1024)
        ));
    }
    let folder_trimmed = archive_folder.trim();
    if folder_trimmed.is_empty() {
        return Err("Archive folder is not configured in Settings → Files.".to_string());
    }
    if !is_safe_local_dir(folder_trimmed) {
        return Err("Archive folder must be a valid local directory (UNC/remote paths are blocked).".to_string());
    }

    let source_path = Path::new(source_path_str);
    let file_name = source_path
        .file_name()
        .ok_or_else(|| "Could not determine filename to archive.".to_string())?;

    let dest_dir = Path::new(folder_trimmed);
    reject_ancestor_symlinks(dest_dir)?;
    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Could not access archive folder '{folder_trimmed}': {e}"))?;
    let canon_dir = ensure_canonical_local_dir(dest_dir)?;

    let dest_path = dest_dir.join(file_name);
    validate_user_save_target(&dest_path.to_string_lossy())?;

    // Prevent archiving onto the exact same file path
    reject_ancestor_symlinks(source_path)?;
    if let Ok(canon_src) = fs::canonicalize(source_path) {
        if canon_src == canon_dir.join(file_name) {
            return Err("This file is already located in the archive folder.".to_string());
        }
    }

    if dest_path.exists() && !overwrite {
        return Ok(ArchiveFileResponse::Exists {
            archive_path: dest_path.to_string_lossy().into_owned(),
            existing_mtime: file_mtime_secs(&dest_path),
        });
    }

    let archived_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let mut archived_meta = metadata.clone();
    archived_meta.archived = true;
    archived_meta.archived_at = Some(archived_at);
    archived_meta.original_path = Some(source_path_str.to_string());

    let bytes: Vec<u8> = if encrypted {
        let pw = password
            .filter(|p| !p.is_empty())
            .ok_or_else(|| "Missing or empty encryption password.".to_string())?;
        let kdf = crypto::kdf_params_for_preset(kdf_preset);
        let enc = crypto::encrypt_file_with_params(content, Some(&archived_meta), pw, kdf)
            .map_err(|e| e.to_string())?;
        if (enc.len() as u64) > MAX_OPEN_SIFR_BYTES {
            return Err(format!(
                "Encrypted document exceeds maximum supported file size ({} MiB).",
                MAX_OPEN_SIFR_BYTES / (1024 * 1024)
            ));
        }
        enc
    } else {
        let (plain_bytes, _) = encode_plaintext_bytes(content, encoding);
        if (plain_bytes.len() as u64) > MAX_OPEN_FILE_BYTES {
            return Err(format!(
                "Encoded document exceeds maximum supported size ({} MiB).",
                MAX_OPEN_FILE_BYTES / (1024 * 1024)
            ));
        }
        plain_bytes
    };

    atomic_write(&dest_path, &bytes)
        .map_err(|e| format!("Could not write archived file '{}': {e}", dest_path.display()))?;

    if move_file {
        if let Ok(sym) = fs::symlink_metadata(source_path) {
            if !sym.file_type().is_symlink() && sym.is_file() {
                fs::remove_file(source_path).map_err(|e| {
                    format!("Archived file was written, but could not remove original: {e}")
                })?;
            }
        }
    }

    Ok(ArchiveFileResponse::Archived {
        archive_path: dest_path.to_string_lossy().into_owned(),
        archived_at,
    })
}

pub fn list_archived_files_blocking(
    archive_folder: &str,
    master_password: Option<&str>,
) -> Result<Vec<ArchivedFileEntry>, String> {
    let folder_trimmed = archive_folder.trim();
    if folder_trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if !is_safe_local_dir(folder_trimmed) {
        return Err("Archive folder must be a valid local directory (UNC/remote paths are blocked).".to_string());
    }
    let dir = Path::new(folder_trimmed);
    reject_ancestor_symlinks(dir)?;
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let _ = ensure_canonical_local_dir(dir)?;

    let mut entries = Vec::new();
    let rd = fs::read_dir(dir)
        .map_err(|e| format!("Could not read archive folder '{folder_trimmed}': {e}"))?;

    for item in rd.filter_map(|e| e.ok()) {
        let path = item.path();
        // Use symlink_metadata to never follow symlinks to outside files or UNC shares
        let Ok(sym_meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if sym_meta.file_type().is_symlink() || !sym_meta.is_file() {
            continue;
        }
        let size = sym_meta.len();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if ext != "sifr" && ext != "txt" {
            continue;
        }
        let read_cap = if ext == "sifr" {
            MAX_OPEN_SIFR_BYTES
        } else {
            MAX_OPEN_FILE_BYTES
        };

        let mtime = file_mtime_secs(&path);
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        let path_str = path.to_string_lossy().into_owned();

        if size > read_cap {
            entries.push(ArchivedFileEntry {
                path: path_str,
                file_name,
                author: String::new(),
                archived_at: mtime,
                mtime,
                size,
                original_path: None,
                tags: Vec::new(),
                is_encrypted: ext == "sifr",
                locked: ext == "sifr",
            });
            continue;
        }

        let Ok(raw) = read_file_capped(&path, read_cap) else {
            continue;
        };
        let is_sifr = ext == "sifr" || crypto::is_sifr_payload(&raw);

        if is_sifr {
            if let Some(mpw) = master_password {
                if let Ok(fm) = crypto::decrypt_metadata_only(&raw, mpw) {
                    entries.push(ArchivedFileEntry {
                        path: path_str,
                        file_name,
                        author: fm.author,
                        archived_at: fm.archived_at.unwrap_or(mtime),
                        mtime,
                        size,
                        original_path: fm.original_path,
                        tags: fm.tags,
                        is_encrypted: true,
                        locked: false,
                    });
                    continue;
                }
            }
            entries.push(ArchivedFileEntry {
                path: path_str,
                file_name,
                author: String::new(),
                archived_at: mtime,
                mtime,
                size,
                original_path: None,
                tags: Vec::new(),
                is_encrypted: true,
                locked: true,
            });
        } else {
            entries.push(ArchivedFileEntry {
                path: path_str,
                file_name,
                author: String::new(),
                archived_at: mtime,
                mtime,
                size,
                original_path: None,
                tags: Vec::new(),
                is_encrypted: false,
                locked: false,
            });
        }
    }

    entries.sort_by_key(|a| std::cmp::Reverse(a.archived_at));
    Ok(entries)
}

fn has_expected_restore_extension(path_str: &str, expected_sifr: bool) -> bool {
    let expected = if expected_sifr { "sifr" } else { "txt" };
    Path::new(path_str.trim())
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case(expected))
        .unwrap_or(false)
}

pub fn unarchive_file_blocking(
    archive_path_str: &str,
    explicit_password: Option<&str>,
    master_password: Option<&str>,
    target_override: Option<&str>,
    overwrite: bool,
    confirm_destination: bool,
    require_archived_metadata: bool,
) -> Result<UnarchiveFileResponse, String> {
    if !is_safe_restore_path(archive_path_str) {
        return Err("Refusing to unarchive an unsafe or remote (UNC) path.".to_string());
    }
    let archive_path = Path::new(archive_path_str);
    let ext_is_sifr = archive_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("sifr"))
        .unwrap_or(false);
    let read_cap = if ext_is_sifr {
        MAX_OPEN_SIFR_BYTES
    } else {
        MAX_OPEN_FILE_BYTES
    };
    let raw = Zeroizing::new(
        read_file_capped(archive_path, read_cap)
            .map_err(|e| format!("Could not read archived file: {e}"))?,
    );

    let is_sifr = ext_is_sifr || crypto::is_sifr_payload(&raw);

    let orig_kdf = if is_sifr {
        crypto::extract_kdf_params(&raw).unwrap_or_default()
    } else {
        crypto::KdfParams::default()
    };

    let (content, mut metadata, used_password): (
        Zeroizing<String>,
        FileMetadata,
        Option<Zeroizing<String>>,
    ) = if is_sifr {
        if let Some(pw) = explicit_password {
            match crypto::decrypt_file(&raw, pw) {
                Ok((c, m)) => (c, m, Some(Zeroizing::new(pw.to_string()))),
                Err(CryptoError::WrongPassword) => {
                    return Ok(UnarchiveFileResponse::WrongPassword {
                        path: archive_path_str.to_string(),
                    });
                }
                Err(e) => return Err(e.to_string()),
            }
        } else if let Some(mpw) = master_password {
            match crypto::decrypt_file(&raw, mpw) {
                Ok((c, m)) => (c, m, Some(Zeroizing::new(mpw.to_string()))),
                Err(CryptoError::WrongPassword) => {
                    return Ok(UnarchiveFileResponse::NeedPassword {
                        path: archive_path_str.to_string(),
                        master_failed: true,
                    });
                }
                Err(e) => return Err(e.to_string()),
            }
        } else {
            return Ok(UnarchiveFileResponse::NeedPassword {
                path: archive_path_str.to_string(),
                master_failed: false,
            });
        }
    } else {
        // Plaintext files are restored byte-for-byte below to preserve their original encoding
        (Zeroizing::new(String::new()), FileMetadata::default(), None)
    };

    if is_sifr && (content.len() as u64) > MAX_OPEN_FILE_BYTES {
        return Err(format!(
            "Document exceeds maximum supported size ({} MiB).",
            MAX_OPEN_FILE_BYTES / (1024 * 1024)
        ));
    }

    if require_archived_metadata && (!is_sifr || !metadata.archived) {
        return Err(
            "Refusing to unarchive a file located outside the configured Archive folder."
                .to_string(),
        );
    }

    let has_explicit_override = target_override
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    let target_str = match target_override
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .or_else(|| {
            metadata
                .original_path
                .as_deref()
                .map(|s| s.trim())
                .filter(|s| is_safe_restore_path(s) && has_expected_restore_extension(s, is_sifr))
                .map(|s| s.to_string())
        }) {
        Some(t) => t,
        None => {
            return Ok(UnarchiveFileResponse::NeedTargetPath {
                path: archive_path_str.to_string(),
            });
        }
    };

    validate_user_save_target(&target_str)?;
    if !has_expected_restore_extension(&target_str, is_sifr) {
        return Err(format!(
            "Restore path must use the '{}' file extension.",
            if is_sifr { ".sifr" } else { ".txt" }
        ));
    }

    let target_path = Path::new(&target_str);
    if same_local_path(archive_path_str, &target_str) {
        return Err("Restore destination cannot be the same file as the archived copy.".to_string());
    }
    reject_ancestor_symlinks(target_path)?;
    if target_path.exists() && !overwrite {
        let existing_mtime = file_mtime_secs(target_path);
        return Ok(UnarchiveFileResponse::Exists {
            target_path: target_str,
            existing_mtime,
        });
    }
    if !target_path.exists() && !has_explicit_override && !confirm_destination {
        return Ok(UnarchiveFileResponse::ConfirmRestore {
            target_path: target_str,
        });
    }

    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() {
            reject_ancestor_symlinks(parent)?;
            fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create target folder '{}': {e}", parent.display()))?;
            let _ = ensure_canonical_local_dir(parent)?;
        }
    }

    metadata.archived = false;
    metadata.archived_at = None;
    metadata.original_path = None;

    let bytes = if is_sifr {
        let pw = used_password
            .as_deref()
            .map(|s| s.as_str())
            .ok_or_else(|| "Missing password for re-encryption.".to_string())?;
        crypto::encrypt_file_with_params(&content, Some(&metadata), pw, orig_kdf)
            .map_err(|e| e.to_string())?
    } else {
        raw.to_vec()
    };

    atomic_write(target_path, &bytes)
        .map_err(|e| format!("Could not write restored file '{}': {e}", target_path.display()))?;

    reject_ancestor_symlinks(archive_path)?;
    if let Ok(sym) = fs::symlink_metadata(archive_path) {
        if !sym.file_type().is_symlink() && sym.is_file() {
            fs::remove_file(archive_path).map_err(|e| {
                format!(
                    "File was restored to '{}', but could not remove archived copy '{}': {e}",
                    target_path.display(),
                    archive_path.display()
                )
            })?;
        }
    }

    Ok(UnarchiveFileResponse::Unarchived {
        restored_path: target_str,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    #[test]
    fn save_and_open_plaintext_and_encrypted_flows() {
        let dir = env::temp_dir().join("sifreli_tauri_file_ops_test");
        let _ = fs::create_dir_all(&dir);

        // 1. Plaintext round-trip
        let txt_path = dir.join("note.txt");
        let txt_str = txt_path.to_str().unwrap();
        let save_res = save_file_blocking(
            txt_str,
            "Hello plain text",
            false,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert!(save_res.mtime > 0);
        assert!(save_res.backup_error.is_none());
        match open_file_blocking(txt_str, None, Some("master")) {
            OpenFileResponse::Ok {
                content,
                is_encrypted,
                used_master,
                ..
            } => {
                assert_eq!(content.as_str(), "Hello plain text");
                assert!(!is_encrypted);
                assert!(!used_master);
            }
            other => panic!("Expected Ok for plaintext, got {other:?}"),
        }

        // 2. Encrypted with Master Password -> auto-decrypt succeeds
        let sifr_path = dir.join("secret.sifr");
        let sifr_str = sifr_path.to_str().unwrap();
        save_file_blocking(
            sifr_str,
            "Top secret æøå",
            true,
            Some("master-pw"),
            None,
            None,
            None,
        )
        .unwrap();
        match open_file_blocking(sifr_str, None, Some("master-pw")) {
            OpenFileResponse::Ok {
                content,
                is_encrypted,
                used_master,
                ..
            } => {
                assert_eq!(content.as_str(), "Top secret æøå");
                assert!(is_encrypted);
                assert!(used_master);
            }
            other => panic!("Expected Ok with master pw, got {other:?}"),
        }

        // 3. Different master password -> falls back to NeedPassword { master_failed: true }
        match open_file_blocking(sifr_str, None, Some("different-master")) {
            OpenFileResponse::NeedPassword { master_failed, .. } => assert!(master_failed),
            other => panic!("Expected NeedPassword(master_failed=true), got {other:?}"),
        }

        // 4. Explicit wrong password -> WrongPassword; explicit right password -> Ok
        match open_file_blocking(sifr_str, Some("wrong"), Some("different-master")) {
            OpenFileResponse::WrongPassword { .. } => {}
            other => panic!("Expected WrongPassword, got {other:?}"),
        }
        match open_file_blocking(sifr_str, Some("master-pw"), None) {
            OpenFileResponse::Ok {
                content,
                is_encrypted,
                used_master,
                ..
            } => {
                assert_eq!(content.as_str(), "Top secret æøå");
                assert!(is_encrypted);
                assert!(!used_master);
            }
            other => panic!("Expected Ok with explicit pw, got {other:?}"),
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn backup_on_save_creates_and_overwrites_encrypted_backup() {
        let base = env::temp_dir().join("sifreli_tauri_backup_test");
        let _ = fs::remove_dir_all(&base);
        let work_dir = base.join("work");
        let backup_dir = base.join("dropbox_backup");
        fs::create_dir_all(&work_dir).unwrap();

        let src_path = work_dir.join("hejsa.sifr");
        let src_str = src_path.to_str().unwrap();

        let bk = BackupOptions {
            enabled: true,
            folder: backup_dir.to_str().unwrap().to_string(),
            suffix: "-backup".to_string(),
        };

        // First save creates backup dir and writes hejsa-backup.sifr
        let r1 = save_file_blocking(
            src_str,
            "Version 1",
            true,
            Some("pw123"),
            Some(&bk),
            None,
            None,
        )
        .unwrap();
        assert!(r1.backup_error.is_none());
        let expected_bk = backup_dir.join("hejsa-backup.sifr");
        assert!(expected_bk.is_file());

        match open_file_blocking(expected_bk.to_str().unwrap(), Some("pw123"), None) {
            OpenFileResponse::Ok {
                content,
                is_encrypted,
                ..
            } => {
                assert!(is_encrypted);
                assert_eq!(content.as_str(), "Version 1");
            }
            other => panic!("Expected decrypted backup v1, got {other:?}"),
        }

        // Second save overwrites hejsa-backup.sifr with Version 2
        let r2 = save_file_blocking(
            src_str,
            "Version 2",
            true,
            Some("pw123"),
            Some(&bk),
            None,
            None,
        )
        .unwrap();
        assert!(r2.backup_error.is_none());
        match open_file_blocking(expected_bk.to_str().unwrap(), Some("pw123"), None) {
            OpenFileResponse::Ok { content, .. } => assert_eq!(content.as_str(), "Version 2"),
            other => panic!("Expected decrypted backup v2, got {other:?}"),
        }

        // Empty suffix preserves original filename in backup folder
        let bk_empty = BackupOptions {
            enabled: true,
            folder: backup_dir.to_str().unwrap().to_string(),
            suffix: String::new(),
        };
        let r3 = save_file_blocking(
            src_str,
            "Version 3",
            true,
            Some("pw123"),
            Some(&bk_empty),
            None,
            None,
        )
        .unwrap();
        assert!(r3.backup_error.is_none());
        assert!(backup_dir.join("hejsa.sifr").is_file());

        // Missing folder still saves primary file and reports backup_error
        let bk_missing = BackupOptions {
            enabled: true,
            folder: "   ".to_string(),
            suffix: "-backup".to_string(),
        };
        let r4 = save_file_blocking(
            src_str,
            "Version 4",
            true,
            Some("pw123"),
            Some(&bk_missing),
            None,
            None,
        )
        .unwrap();
        assert!(r4.backup_error.is_some());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn archive_list_collision_and_unarchive_round_trip() {
        let base = env::temp_dir().join("sifreli_tauri_archive_test");
        let _ = fs::remove_dir_all(&base);
        let work_dir = base.join("work");
        let arch_dir = base.join("archive");
        fs::create_dir_all(&work_dir).unwrap();

        let src_path = work_dir.join("notes.sifr");
        let src_str = src_path.to_str().unwrap();
        let meta = FileMetadata {
            author: "Michael Holm Andersen".into(),
            description: "Project notes".into(),
            tags: vec!["archive".into(), "test".into()],
            ..Default::default()
        };

        save_file_blocking(
            src_str,
            "Initial text",
            true,
            Some("master-pw"),
            None,
            Some(&meta),
            None,
        )
        .unwrap();

        // 1. Copy to archive (move_file = false) -> original stays on disk
        match archive_file_blocking(
            src_str,
            "Initial text",
            true,
            Some("master-pw"),
            &meta,
            arch_dir.to_str().unwrap(),
            false,
            false,
            None,
        )
        .unwrap()
        {
            ArchiveFileResponse::Archived { archive_path, .. } => {
                assert!(Path::new(&archive_path).is_file());
                assert!(src_path.is_file(), "original must remain when move_file=false");
            }
            other => panic!("Expected Archived, got {other:?}"),
        }

        // 2. Second archive without overwrite -> returns Exists with existing_mtime
        match archive_file_blocking(
            src_str,
            "Updated text",
            true,
            Some("master-pw"),
            &meta,
            arch_dir.to_str().unwrap(),
            true,
            false,
            None,
        )
        .unwrap()
        {
            ArchiveFileResponse::Exists { existing_mtime, .. } => {
                assert!(existing_mtime > 0);
            }
            other => panic!("Expected Exists, got {other:?}"),
        }

        // 3. Overwrite with move_file = true -> original is removed
        let arch_file_path = match archive_file_blocking(
            src_str,
            "Updated text",
            true,
            Some("master-pw"),
            &meta,
            arch_dir.to_str().unwrap(),
            true,
            true,
            None,
        )
        .unwrap()
        {
            ArchiveFileResponse::Archived { archive_path, .. } => archive_path,
            other => panic!("Expected Archived on overwrite, got {other:?}"),
        };
        assert!(!src_path.exists(), "original must be removed when move_file=true");

        // 4. List archived files -> includes author, archive date, size, original_path
        let listed =
            list_archived_files_blocking(arch_dir.to_str().unwrap(), Some("master-pw")).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].file_name, "notes.sifr");
        assert_eq!(listed[0].author, "Michael Holm Andersen");
        assert_eq!(listed[0].original_path.as_deref(), Some(src_str));
        assert!(listed[0].size > 0);
        assert!(listed[0].archived_at > 0);

        // 5. Unarchive -> asks ConfirmRestore first, then restores to original_path and clears archive metadata
        match unarchive_file_blocking(
            &arch_file_path,
            None,
            Some("master-pw"),
            None,
            false,
            false,
            false,
        )
        .unwrap()
        {
            UnarchiveFileResponse::ConfirmRestore { target_path } => {
                assert_eq!(target_path, src_str);
            }
            other => panic!("Expected ConfirmRestore before writing, got {other:?}"),
        }
        match unarchive_file_blocking(
            &arch_file_path,
            None,
            Some("master-pw"),
            None,
            false,
            true,
            false,
        )
        .unwrap()
        {
            UnarchiveFileResponse::Unarchived { restored_path } => {
                assert_eq!(restored_path, src_str);
            }
            other => panic!("Expected Unarchived, got {other:?}"),
        }
        assert!(src_path.is_file());
        assert!(!Path::new(&arch_file_path).exists());

        match open_file_blocking(src_str, None, Some("master-pw")) {
            OpenFileResponse::Ok {
                content, metadata, ..
            } => {
                assert_eq!(content.as_str(), "Updated text");
                assert_eq!(metadata.author, "Michael Holm Andersen");
                assert!(!metadata.archived);
                assert!(metadata.original_path.is_none());
            }
            other => panic!("Expected Ok after unarchive, got {other:?}"),
        }

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn unarchive_rejects_unc_and_traversal_and_preserves_kdf_strength() {
        let base = env::temp_dir().join("sifreli_tauri_unarchive_sec_test");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();

        // 1. Malicious UNC original_path -> must return NeedTargetPath (never touch UNC)
        let unc_file = base.join("unc.sifr");
        let unc_meta = FileMetadata {
            archived: true,
            archived_at: Some(1_735_000_000),
            original_path: Some(r"\\attacker.example\share\leak.sifr".into()),
            ..Default::default()
        };
        let high_kdf = crypto::kdf_params_for_preset(Some("high"));
        let raw_unc =
            crypto::encrypt_file_with_params("hello", Some(&unc_meta), "pw", high_kdf).unwrap();
        atomic_write(&unc_file, &raw_unc).unwrap();

        match unarchive_file_blocking(
            unc_file.to_str().unwrap(),
            Some("pw"),
            None,
            None,
            false,
            false,
            false,
        )
        .unwrap()
        {
            UnarchiveFileResponse::NeedTargetPath { .. } => {}
            other => panic!("Expected NeedTargetPath for UNC path, got {other:?}"),
        }

        // 1b. Extension spoofing in original_path (.cmd in Startup) -> must return NeedTargetPath
        let cmd_spoof_file = base.join("spoof.sifr");
        let spoof_meta = FileMetadata {
            archived: true,
            archived_at: Some(1_735_000_000),
            original_path: Some(base.join("autorun.cmd").to_string_lossy().into_owned()),
            ..Default::default()
        };
        let raw_spoof =
            crypto::encrypt_file_with_params("hello", Some(&spoof_meta), "pw", high_kdf).unwrap();
        atomic_write(&cmd_spoof_file, &raw_spoof).unwrap();
        match unarchive_file_blocking(
            cmd_spoof_file.to_str().unwrap(),
            Some("pw"),
            None,
            None,
            false,
            true,
            false,
        )
        .unwrap()
        {
            UnarchiveFileResponse::NeedTargetPath { .. } => {}
            other => panic!("Expected NeedTargetPath for .cmd extension spoof, got {other:?}"),
        }

        // 2. Traversal, mixed-slash UNC, NT namespace, ADS, reserved devices & settings.json -> all rejected
        assert!(!is_safe_restore_path(r"C:\Work\..\Windows\evil.sifr"));
        assert!(!is_safe_restore_path(r"C:\Work\.\evil.sifr"));
        assert!(!is_safe_restore_path(r"\\server\share\file.sifr"));
        assert!(!is_safe_restore_path(r"\/server\share\file.sifr"));
        assert!(!is_safe_restore_path(r"/\server/share/file.sifr"));
        assert!(!is_safe_restore_path(r"\??\UNC\server\share\file.sifr"));
        assert!(!is_safe_restore_path(r"\\.\PhysicalDrive0"));
        assert!(!is_safe_restore_path(r"C:relative_file.sifr"));
        assert!(!is_safe_restore_path(r"C:\Work\notes.sifr:hidden_ads"));
        assert!(!is_safe_restore_path(r"C:\Work\CON.sifr"));
        assert!(!is_safe_restore_path(r"C:\Work\NUL"));
        assert!(!is_safe_local_dir(r"\/server\share"));
        assert!(!is_safe_local_dir(r"\??\UNC\server\share"));

        let sp = crate::settings::settings_path();
        let sp_fwd = sp.to_string_lossy().replace('\\', "/");
        let sp_dot = sp
            .parent()
            .unwrap()
            .join(".")
            .join(sp.file_name().unwrap());
        assert!(!is_safe_restore_path(&sp.to_string_lossy()));
        assert!(!is_safe_restore_path(&sp_fwd));
        assert!(!is_safe_restore_path(&sp_dot.to_string_lossy()));
        assert!(atomic_write(&sp, b"{}").is_err());

        // 3. Restoring with safe override preserves High KDF params (128 MiB, 4 iter)
        let restored = base.join("restored.sifr");
        match unarchive_file_blocking(
            unc_file.to_str().unwrap(),
            Some("pw"),
            None,
            Some(restored.to_str().unwrap()),
            false,
            true,
            true,
        )
        .unwrap()
        {
            UnarchiveFileResponse::Unarchived { .. } => {}
            other => panic!("Expected Unarchived, got {other:?}"),
        }
        let restored_raw = fs::read(&restored).unwrap();
        let preserved = crypto::extract_kdf_params(&restored_raw).unwrap();
        assert_eq!(preserved, high_kdf);

        // 4. Executable/script save extensions, UNC open paths, and device-name backup suffixes are blocked
        let bad_bat = base.join("autorun.bat");
        assert!(save_file_blocking(
            bad_bat.to_str().unwrap(),
            "@echo off",
            false,
            None,
            None,
            None,
            None,
        )
        .is_err());

        match open_file_blocking(r"\\attacker.example\share\leak.sifr", None, None) {
            OpenFileResponse::Error { .. } => {}
            other => panic!("Expected Error for UNC open path, got {other:?}"),
        }

        // Suffix "N" on stem "CO.sifr" would form reserved device "CON.sifr" -> rejected
        let co_src = base.join("CO.sifr");
        assert!(build_backup_path(&co_src, base.to_str().unwrap(), "N").is_err());
        // Suffix ".bat" on extensionless file "readme" -> rejected
        let no_ext = base.join("readme");
        assert!(build_backup_path(&no_ext, base.to_str().unwrap(), ".bat").is_err());

        // Newly blocked extensions, dotfiles, SSH config, and Windows Startup folder
        assert!(validate_user_save_target(base.join("script.pyw").to_str().unwrap()).is_err());
        assert!(validate_user_save_target(base.join("snapin.msc").to_str().unwrap()).is_err());
        assert!(validate_user_save_target(base.join("desktop.ini").to_str().unwrap()).is_err());
        assert!(validate_user_save_target(base.join(".gitconfig").to_str().unwrap()).is_err());
        assert!(validate_user_save_target(r"C:\Users\demo\.ssh\config").is_err());
        assert!(validate_user_save_target(
            r"C:\Users\demo\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Startup\note.txt"
        )
        .is_err());

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn plaintext_encoding_round_trip_preserves_bom_utf16_and_win1252() {
        let dir = env::temp_dir().join("sifreli_tauri_encoding_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // 1. UTF-8 BOM stripped on open, preserved on save
        let bom_path = dir.join("utf8_bom.txt");
        let mut bom_raw = vec![0xEF, 0xBB, 0xBF];
        bom_raw.extend_from_slice("Hello æøå\r\n".as_bytes());
        fs::write(&bom_path, &bom_raw).unwrap();
        match open_file_blocking(bom_path.to_str().unwrap(), None, None) {
            OpenFileResponse::Ok {
                content, encoding, ..
            } => {
                assert_eq!(encoding, ENCODING_UTF8_BOM);
                assert_eq!(content.as_str(), "Hello æøå\r\n");
                let save_res = save_file_blocking_with_encoding(
                    bom_path.to_str().unwrap(),
                    &content,
                    false,
                    None,
                    None,
                    None,
                    None,
                    Some(&encoding),
                )
                .unwrap();
                assert_eq!(save_res.encoding, ENCODING_UTF8_BOM);
                assert_eq!(fs::read(&bom_path).unwrap(), bom_raw);
            }
            other => panic!("Expected Ok for UTF-8 BOM, got {other:?}"),
        }

        // 2. UTF-16LE BOM decoded cleanly and preserved byte-for-byte on save & unarchive
        let u16le_path = dir.join("ps_utf16le.txt");
        let mut u16le_raw = vec![0xFFu8, 0xFEu8];
        for u in "Secret runbook — æøå\r\nLine 2".encode_utf16() {
            u16le_raw.extend_from_slice(&u.to_le_bytes());
        }
        fs::write(&u16le_path, &u16le_raw).unwrap();
        match open_file_blocking(u16le_path.to_str().unwrap(), None, None) {
            OpenFileResponse::Ok {
                content, encoding, ..
            } => {
                assert_eq!(encoding, ENCODING_UTF16LE);
                assert_eq!(content.as_str(), "Secret runbook — æøå\r\nLine 2");
                let save_res = save_file_blocking_with_encoding(
                    u16le_path.to_str().unwrap(),
                    &content,
                    false,
                    None,
                    None,
                    None,
                    None,
                    Some(&encoding),
                )
                .unwrap();
                assert_eq!(save_res.encoding, ENCODING_UTF16LE);
                assert_eq!(fs::read(&u16le_path).unwrap(), u16le_raw);
            }
            other => panic!("Expected Ok for UTF-16LE, got {other:?}"),
        }

        // 3. Windows-1252 decoded losslessly, preserved on save, and upgraded cleanly to UTF-8 if emoji added
        let cp1252_path = dir.join("ansi_1252.txt");
        let cp1252_raw: Vec<u8> = vec![
            b'P', b'r', b'i', b'c', b'e', b':', b' ', b'5', b'0', 0x80, b' ', 0x97, b' ', b'c',
            b'a', b'f', 0xE9, b' ', 0xE6, 0xF8, 0xE5, b'\r', b'\n',
        ];
        fs::write(&cp1252_path, &cp1252_raw).unwrap();
        match open_file_blocking(cp1252_path.to_str().unwrap(), None, None) {
            OpenFileResponse::Ok {
                content, encoding, ..
            } => {
                assert_eq!(encoding, ENCODING_WINDOWS_1252);
                assert_eq!(content.as_str(), "Price: 50€ — café æøå\r\n");

                let save_same = save_file_blocking_with_encoding(
                    cp1252_path.to_str().unwrap(),
                    &content,
                    false,
                    None,
                    None,
                    None,
                    None,
                    Some(&encoding),
                )
                .unwrap();
                assert_eq!(save_same.encoding, ENCODING_WINDOWS_1252);
                assert_eq!(fs::read(&cp1252_path).unwrap(), cp1252_raw);

                let with_emoji = format!("{}🔒", content.as_str());
                let save_up = save_file_blocking_with_encoding(
                    cp1252_path.to_str().unwrap(),
                    &with_emoji,
                    false,
                    None,
                    None,
                    None,
                    None,
                    Some(&encoding),
                )
                .unwrap();
                assert_eq!(save_up.encoding, ENCODING_UTF8);
                assert_eq!(fs::read_to_string(&cp1252_path).unwrap(), with_emoji);
            }
            other => panic!("Expected Ok for Windows-1252, got {other:?}"),
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn file_stamp_detects_same_second_edits_and_readonly_reports_clear_error() {
        let dir = env::temp_dir().join("sifreli_tauri_stamp_ro_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let p = dir.join("doc.txt");
        save_file_blocking(p.to_str().unwrap(), "v1", false, None, None, None, None).unwrap();
        let s1 = file_stamp(&p).expect("stamp v1");
        fs::write(&p, "version two with different size").unwrap();
        let s2 = file_stamp(&p).expect("stamp v2");
        assert_ne!(s1, s2, "same-second external edit must change FileStamp");

        let mut perms = fs::metadata(&p).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&p, perms).unwrap();

        match open_file_blocking(p.to_str().unwrap(), None, None) {
            OpenFileResponse::Ok { disk_readonly, .. } => assert!(disk_readonly),
            other => panic!("Expected Ok with disk_readonly=true, got {other:?}"),
        }

        let err = save_file_blocking(p.to_str().unwrap(), "v3", false, None, None, None, None)
            .expect_err("read-only save must fail");
        assert!(
            err.contains("Read-Only"),
            "expected clear Read-Only error message, got: {err}"
        );

        let mut perms2 = fs::metadata(&p).unwrap().permissions();
        perms2.set_readonly(false);
        let _ = fs::set_permissions(&p, perms2);
        let _ = fs::remove_dir_all(&dir);
    }
}
