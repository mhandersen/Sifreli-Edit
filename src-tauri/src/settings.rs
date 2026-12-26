//! Persistent JSON settings stored in `%APPDATA%\Sifreli\settings.json`.
//! Uses `#[serde(flatten)]` so unknown keys from the Python version are preserved.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use zeroize::{Zeroize, Zeroizing};

use crate::crypto::MasterVerifier;

const DPAPI_ENTROPY: &[u8] = b"SifreliEdit.MasterVerifier.v1";
const MAX_DPAPI_B64_LEN: usize = 16 * 1024;

#[cfg(windows)]
fn dpapi_protect(plaintext: &[u8]) -> Result<String, String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let cb_in = u32::try_from(plaintext.len())
        .map_err(|_| "Verifier payload exceeds DPAPI size limit.".to_string())?;
    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: cb_in,
        pbData: plaintext.as_ptr() as *mut u8,
    };
    let entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: DPAPI_ENTROPY.len() as u32,
        pbData: DPAPI_ENTROPY.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    // SAFETY: `in_blob` and `entropy_blob` point to valid live byte slices for the
    // duration of the call; `out_blob` is stack-allocated and freed via `LocalFree`.
    let ok = unsafe {
        CryptProtectData(
            &in_blob,
            ptr::null(),
            &entropy_blob,
            ptr::null(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 || out_blob.pbData.is_null() {
        return Err("Windows DPAPI CryptProtectData failed.".to_string());
    }

    let encoded = unsafe {
        let slice = std::slice::from_raw_parts(out_blob.pbData, out_blob.cbData as usize);
        let b64 = BASE64.encode(slice);
        LocalFree(out_blob.pbData as *mut core::ffi::c_void);
        b64
    };
    Ok(encoded)
}

#[cfg(windows)]
fn dpapi_unprotect(b64: &str) -> Result<Zeroizing<Vec<u8>>, String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let trimmed = b64.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_DPAPI_B64_LEN {
        return Err("Invalid DPAPI verifier length.".to_string());
    }
    let mut cipher = BASE64
        .decode(trimmed)
        .map_err(|_| "Invalid DPAPI base64.".to_string())?;
    if cipher.is_empty() {
        return Err("Empty DPAPI ciphertext.".to_string());
    }
    let cb_in = u32::try_from(cipher.len())
        .map_err(|_| "DPAPI blob exceeds size limit.".to_string())?;

    let in_blob = CRYPT_INTEGER_BLOB {
        cbData: cb_in,
        pbData: cipher.as_mut_ptr(),
    };
    let entropy_blob = CRYPT_INTEGER_BLOB {
        cbData: DPAPI_ENTROPY.len() as u32,
        pbData: DPAPI_ENTROPY.as_ptr() as *mut u8,
    };
    let mut out_blob = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    // SAFETY: `in_blob` and `entropy_blob` point to valid buffers; `out_blob.pbData`
    // is allocated by Windows LocalAlloc on success, zeroized, and freed via `LocalFree`.
    let ok = unsafe {
        CryptUnprotectData(
            &in_blob,
            ptr::null_mut(),
            &entropy_blob,
            ptr::null(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut out_blob,
        )
    };
    if ok == 0 {
        return Err("Windows DPAPI CryptUnprotectData failed.".to_string());
    }
    if out_blob.pbData.is_null() {
        return Err("Windows DPAPI returned null plaintext buffer.".to_string());
    }
    if out_blob.cbData == 0 {
        unsafe {
            LocalFree(out_blob.pbData as *mut core::ffi::c_void);
        }
        return Err("Windows DPAPI returned empty plaintext buffer.".to_string());
    }

    let plain = unsafe {
        let out_slice =
            std::slice::from_raw_parts_mut(out_blob.pbData, out_blob.cbData as usize);
        let copied = Zeroizing::new(out_slice.to_vec());
        out_slice.zeroize();
        LocalFree(out_blob.pbData as *mut core::ffi::c_void);
        copied
    };
    Ok(plain)
}

#[cfg(not(windows))]
fn dpapi_protect(plaintext: &[u8]) -> Result<String, String> {
    Ok(BASE64.encode(plaintext))
}

#[cfg(not(windows))]
fn dpapi_unprotect(b64: &str) -> Result<Zeroizing<Vec<u8>>, String> {
    let trimmed = b64.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_DPAPI_B64_LEN {
        return Err("Invalid verifier length.".to_string());
    }
    BASE64
        .decode(trimmed)
        .map(Zeroizing::new)
        .map_err(|_| "Invalid verifier base64.".to_string())
}

pub fn is_valid_hex_color(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub language: String,
    pub default_author: String,
    pub theme: String,
    pub color_overrides: HashMap<String, HashMap<String, String>>,
    pub show_toolbar: bool,
    pub toolbar_icon_color: String,
    pub scrollbar_width: u32,
    pub block_cursor: bool,
    pub block_cursor_color: String,
    pub block_cursor_transparency: u8,
    pub master_password_enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub master_password_verifier: Option<MasterVerifier>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub master_password_verifier_dpapi: Option<String>,
    pub auto_encrypt_with_master: bool,
    pub kdf_preset: String,
    pub auto_lock_minutes: u32,
    pub lock_screen_matrix_rain: bool,
    pub clear_clipboard_on_lock: bool,
    pub lock_on_windows_lock: bool,
    pub quick_password_length: u32,
    pub enforce_encryption: bool,
    pub working_folder: String,
    pub backup_on_save: bool,
    pub backup_folder: String,
    pub backup_filename_suffix: String,
    pub archive_folder: String,
    pub archive_move_file: bool,
    pub archive_confirm_move: bool,
    pub reload_files_on_startup: bool,
    pub last_open_files: Vec<String>,
    pub last_active_file: Option<String>,
    pub read_only_files: Vec<String>,
    pub pinned_files: Vec<String>,
    pub recent_files_limit: usize,
    pub recent_files: Vec<String>,
    pub print_show_header: bool,
    pub print_show_footer: bool,
    pub print_hide_line_numbers: bool,
    pub print_ignore_text_color: bool,
    pub print_start_page: u32,
    pub print_margin_left_cm: f64,
    pub print_margin_right_cm: f64,
    pub print_margin_top_cm: f64,
    pub print_margin_bottom_cm: f64,
    pub show_line_numbers: bool,
    pub show_ruler: bool,
    pub show_cursor_indicator: bool,
    pub show_whitespace: bool,
    pub tab_use_spaces: bool,
    pub tab_spaces_count: u32,
    pub editor_font_preset: usize,
    pub editor_font_zoom: i32,
    pub zoom_with_ctrl_wheel: bool,
    pub individual_zoom_per_tab: bool,
    pub window_width: u32,
    pub window_height: u32,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            language: "en".into(),
            default_author: String::new(),
            theme: "dark".into(),
            color_overrides: HashMap::new(),
            show_toolbar: true,
            toolbar_icon_color: String::new(),
            scrollbar_width: 11,
            block_cursor: false,
            block_cursor_color: "#14B8A6".into(),
            block_cursor_transparency: 3,
            master_password_enabled: false,
            master_password_verifier: None,
            master_password_verifier_dpapi: None,
            auto_encrypt_with_master: false,
            kdf_preset: "standard".into(),
            auto_lock_minutes: 0,
            lock_screen_matrix_rain: true,
            clear_clipboard_on_lock: true,
            lock_on_windows_lock: true,
            quick_password_length: 20,
            enforce_encryption: false,
            working_folder: String::new(),
            backup_on_save: false,
            backup_folder: String::new(),
            backup_filename_suffix: String::new(),
            archive_folder: String::new(),
            archive_move_file: true,
            archive_confirm_move: true,
            reload_files_on_startup: false,
            last_open_files: Vec::new(),
            last_active_file: None,
            read_only_files: Vec::new(),
            pinned_files: Vec::new(),
            recent_files_limit: 20,
            recent_files: Vec::new(),
            print_show_header: true,
            print_show_footer: true,
            print_hide_line_numbers: false,
            print_ignore_text_color: true,
            print_start_page: 1,
            print_margin_left_cm: 1.25,
            print_margin_right_cm: 1.25,
            print_margin_top_cm: 1.25,
            print_margin_bottom_cm: 1.25,
            show_line_numbers: true,
            show_ruler: false,
            show_cursor_indicator: false,
            show_whitespace: false,
            tab_use_spaces: false,
            tab_spaces_count: 6,
            editor_font_preset: 0,
            editor_font_zoom: 0,
            zoom_with_ctrl_wheel: true,
            individual_zoom_per_tab: false,
            window_width: 1020,
            window_height: 700,
            extra: HashMap::new(),
        }
    }
}

impl AppSettings {
    pub fn sanitize_colors(&mut self) {
        let tb = self.toolbar_icon_color.trim().to_string();
        if tb.is_empty() || !is_valid_hex_color(&tb) {
            self.toolbar_icon_color.clear();
        } else {
            self.toolbar_icon_color = tb;
        }

        let bc = self.block_cursor_color.trim().to_string();
        if is_valid_hex_color(&bc) {
            self.block_cursor_color = bc;
        } else {
            self.block_cursor_color = "#14B8A6".to_string();
        }

        for palette_map in self.color_overrides.values_mut() {
            palette_map.retain(|_, v| is_valid_hex_color(v.trim()));
            for v in palette_map.values_mut() {
                *v = v.trim().to_string();
            }
        }
    }
}

#[cfg(windows)]
fn roaming_appdata_dir() -> Option<PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use std::ptr;
    use windows_sys::Win32::System::Com::CoTaskMemFree;
    use windows_sys::Win32::UI::Shell::{FOLDERID_RoamingAppData, SHGetKnownFolderPath};

    let mut raw_ptr: *mut u16 = ptr::null_mut();
    // SAFETY: FOLDERID_RoamingAppData is a valid static GUID, `raw_ptr` receives a
    // CoTaskMem-allocated null-terminated UTF-16 string freed via CoTaskMemFree.
    let hr = unsafe { SHGetKnownFolderPath(&FOLDERID_RoamingAppData, 0, ptr::null_mut(), &mut raw_ptr) };
    if hr != 0 || raw_ptr.is_null() {
        return None;
    }
    let path = unsafe {
        let mut len = 0usize;
        while *raw_ptr.add(len) != 0 {
            len += 1;
        }
        let slice = std::slice::from_raw_parts(raw_ptr, len);
        let os = OsString::from_wide(slice);
        CoTaskMemFree(raw_ptr as *const core::ffi::c_void);
        PathBuf::from(os)
    };
    Some(path)
}

pub fn settings_path() -> PathBuf {
    #[cfg(windows)]
    if let Some(roaming) = roaming_appdata_dir() {
        return roaming.join("Sifreli").join("settings.json");
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        PathBuf::from(appdata).join("Sifreli").join("settings.json")
    } else if let Ok(home) = std::env::var("HOME") {
        PathBuf::from(home).join(".sifreli").join("settings.json")
    } else {
        PathBuf::from("settings.json")
    }
}

fn decode_settings_json(raw: &str) -> (AppSettings, bool) {
    let mut s: AppSettings = serde_json::from_str(raw).unwrap_or_default();
    let mut needs_dpapi_migration = false;

    if let Some(blob) = s.master_password_verifier_dpapi.take() {
        // When a DPAPI-sealed verifier is present, never fall back to any plaintext verifier
        s.master_password_verifier = dpapi_unprotect(&blob)
            .ok()
            .and_then(|plain| serde_json::from_slice::<MasterVerifier>(&plain).ok());
    } else if s.master_password_verifier.is_some() {
        // Legacy plaintext verifier on disk -> migrate immediately to DPAPI
        needs_dpapi_migration = true;
    }

    s.sanitize_colors();
    (s, needs_dpapi_migration)
}

fn encode_settings_json(settings: &AppSettings) -> Result<String, String> {
    let mut to_save = settings.clone();
    to_save.sanitize_colors();
    to_save.master_password_verifier_dpapi = None;

    if let Some(verifier) = to_save.master_password_verifier.take() {
        let plain = Zeroizing::new(
            serde_json::to_vec(&verifier)
                .map_err(|e| format!("Could not serialize MasterVerifier: {e}"))?,
        );
        let sealed = dpapi_protect(&plain)?;
        to_save.master_password_verifier_dpapi = Some(sealed);
    }

    serde_json::to_string_pretty(&to_save)
        .map_err(|e| format!("Could not serialize settings: {e}"))
}

pub const MAX_SETTINGS_BYTES: u64 = 1024 * 1024; // 1 MiB read cap
const MAX_SETTINGS_WRITE_BYTES: usize = 512 * 1024; // 512 KiB write cap

/// Strictly loads `settings.json` from disk without failing open to `Default` if the
/// file exists but is unreadable, oversized, symlinked, or malformed JSON.
pub fn load_settings_strict() -> Result<AppSettings, String> {
    let path = settings_path();
    crate::file_ops::reject_ancestor_symlinks(&path)?;
    match fs::symlink_metadata(&path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err("Refusing to load settings.json through a symbolic link.".to_string());
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(AppSettings::default());
        }
        Err(e) => return Err(format!("Could not inspect settings.json: {e}")),
    }
    let raw_bytes = crate::file_ops::read_file_capped(&path, MAX_SETTINGS_BYTES)?;
    let raw = std::str::from_utf8(&raw_bytes)
        .map_err(|e| format!("settings.json is not valid UTF-8: {e}"))?;
    let val: Value =
        serde_json::from_str(raw).map_err(|e| format!("settings.json is malformed JSON: {e}"))?;
    if !val.is_object() {
        return Err("settings.json root must be a JSON object.".to_string());
    }
    let (settings, needs_migration) = decode_settings_json(raw);
    if needs_migration {
        let _ = save_settings(&settings);
    }
    Ok(settings)
}

pub fn load_settings() -> AppSettings {
    load_settings_strict().unwrap_or_default()
}

pub fn save_settings(settings: &AppSettings) -> Result<(), String> {
    let path = settings_path();
    if let Some(parent) = path.parent() {
        crate::file_ops::reject_ancestor_symlinks(parent)?;
        fs::create_dir_all(parent).map_err(|e| format!("Could not create config dir: {e}"))?;
    }
    let json = encode_settings_json(settings)?;
    if json.len() > MAX_SETTINGS_WRITE_BYTES {
        return Err("Settings payload exceeds maximum allowed size (512 KiB).".to_string());
    }
    crate::file_ops::atomic_write_settings(&path, json.as_bytes())
        .map_err(|e| format!("Could not write settings: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::{create_master_verifier, verify_master_password};

    #[test]
    fn dpapi_seals_verifier_on_disk_and_rejects_tampering() {
        let verifier = create_master_verifier("DPAPITest!2026").unwrap();
        let raw_salt = verifier.salt.clone();
        let raw_hash = verifier.hash.clone();

        let mut s = AppSettings {
            master_password_enabled: true,
            master_password_verifier: Some(verifier),
            toolbar_icon_color: "\"><img src=x onerror=alert(1)>".into(),
            block_cursor_color: "not-a-color".into(),
            ..Default::default()
        };
        let mut dark_overrides = HashMap::new();
        dark_overrides.insert("editor_fg".into(), "#E6EAF0".into());
        dark_overrides.insert("editor_bg".into(), "\" onload=\"evil()".into());
        s.color_overrides.insert("dark".into(), dark_overrides);

        let disk_json = encode_settings_json(&s).expect("encode_settings_json");
        assert!(
            !disk_json.contains(&raw_salt),
            "raw salt must never appear in on-disk settings.json"
        );
        assert!(
            !disk_json.contains(&raw_hash),
            "raw hash must never appear in on-disk settings.json"
        );
        assert!(disk_json.contains("master_password_verifier_dpapi"));

        let (loaded, needs_migration) = decode_settings_json(&disk_json);
        assert!(!needs_migration);
        assert_eq!(loaded.toolbar_icon_color, "");
        assert_eq!(loaded.block_cursor_color, "#14B8A6");
        assert_eq!(loaded.color_overrides["dark"].len(), 1);
        assert_eq!(loaded.color_overrides["dark"]["editor_fg"], "#E6EAF0");
        assert!(loaded.master_password_verifier_dpapi.is_none());
        let loaded_v = loaded
            .master_password_verifier
            .expect("DPAPI unprotect verifier");
        assert!(verify_master_password("DPAPITest!2026", &loaded_v));

        // Tampered DPAPI blob + injected plaintext verifier -> must reject BOTH
        let mut val: serde_json::Value = serde_json::from_str(&disk_json).unwrap();
        val["master_password_verifier_dpapi"] = serde_json::json!("AAAA_tampered_blob_AAAA");
        val["master_password_verifier"] = serde_json::to_value(&loaded_v).unwrap();
        let tampered_json = serde_json::to_string(&val).unwrap();
        let (tampered_loaded, _) = decode_settings_json(&tampered_json);
        assert!(tampered_loaded.master_password_verifier.is_none());

        // Valid DPAPI blob sealing 0 bytes must return Err cleanly (no UB/panic)
        if let Ok(empty_sealed) = dpapi_protect(b"") {
            assert!(dpapi_unprotect(&empty_sealed).is_err());
        }
    }
}
