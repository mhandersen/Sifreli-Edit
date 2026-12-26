pub mod crypto;
pub mod file_ops;
pub mod search;
pub mod settings;

use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;
use zeroize::Zeroizing;

use crate::crypto::{FileMetadata, MasterVerifier, CIPHER_NAME, KDF_NAME};
use crate::file_ops::{
    ArchiveFileResponse, ArchivedFileEntry, BackupOptions, FileStamp, OpenFileResponse,
    SaveFileResponse, UnarchiveFileResponse,
};
use crate::search::FolderSearchResult;
use crate::settings::AppSettings;

fn norm_path_key(path: &str) -> String {
    Path::new(path.trim())
        .components()
        .filter(|c| !matches!(c, std::path::Component::CurDir))
        .map(|c| c.as_os_str().to_string_lossy().to_ascii_lowercase())
        .collect::<Vec<_>>()
        .join("\\")
}

fn with_sifr_ext(path_str: &str) -> String {
    let trimmed = path_str.trim();
    if trimmed.to_ascii_lowercase().ends_with(".sifr") {
        return trimmed.to_string();
    }
    let sep = trimmed.rfind(['\\', '/']).map(|i| i as isize).unwrap_or(-1);
    if let Some(dot) = trimmed.rfind('.') {
        if (dot as isize) > sep {
            return format!("{}.sifr", &trimmed[..dot]);
        }
    }
    format!("{trimmed}.sifr")
}

/// Safely resolves a CLI file argument (including relative paths like `notes.sifr` or
/// `.\runbook.txt`) to an absolute local disk path while strictly blocking flags, UNC,
/// device namespaces, symlinks, and `settings.json`.
pub(crate) fn resolve_cli_file_arg(arg: &str) -> Option<String> {
    let trimmed = arg.trim();
    if trimmed.is_empty()
        || trimmed.starts_with('-')
        || trimmed.starts_with("\\\\")
        || trimmed.starts_with("//")
        || trimmed.starts_with("\\/")
        || trimmed.starts_with("/\\")
        || trimmed.starts_with("\\??\\")
    {
        return None;
    }
    let raw_path = Path::new(trimmed);
    let abs_candidate = if raw_path.is_absolute() {
        raw_path.to_path_buf()
    } else {
        std::env::current_dir().ok()?.join(raw_path)
    };
    let mut normalized = PathBuf::new();
    for comp in abs_candidate.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if !normalized.pop() {
                    return None;
                }
            }
            other => normalized.push(other),
        }
    }
    let candidate_str = normalized.to_string_lossy().into_owned();
    if !file_ops::is_safe_restore_path(&candidate_str) {
        return None;
    }
    file_ops::reject_ancestor_symlinks(&normalized).ok()?;
    let meta = std::fs::symlink_metadata(&normalized).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    Some(candidate_str)
}

pub struct AppState {
    /// Unlocked Master Password held strictly in Rust memory and wiped on lock.
    pub master_password: Mutex<Option<Zeroizing<String>>>,
    /// Per-tab encryption passwords held strictly in Rust memory (keyed by tab_id) and wiped on lock.
    pub tab_passwords: Mutex<HashMap<String, Zeroizing<String>>>,
    /// Verified local file paths currently associated with open editor tabs (keyed by tab_id).
    pub open_tab_paths: Mutex<HashMap<String, String>>,
    /// Backend-approved local file paths (from native dialogs, CLI args, OS drag-drop, search hits, unarchive).
    pub approved_files: Mutex<HashSet<String>>,
    /// Backend-approved local directories (from native folder picker).
    pub approved_dirs: Mutex<HashSet<String>>,
    /// Backend-enforced lock state.
    pub locked: Mutex<bool>,
    /// Serializes Master Password verification calls so parallel IPC cannot bypass backoff or OOM.
    pub unlock_gate: tauri::async_runtime::Mutex<()>,
    /// Bounds concurrent Argon2id KDF derivations across file/archive/search commands to prevent OOM DoS.
    pub kdf_gate: Arc<tauri::async_runtime::Mutex<()>>,
    /// Cancellation flag for the currently running folder search (if any).
    pub search_cancel: Mutex<Option<Arc<AtomicBool>>>,
    /// Consecutive failed unlock attempts for progressive throttling.
    pub failed_unlocks: Mutex<u32>,
    /// Earliest timestamp when the next Master Password verification may start.
    pub next_unlock_at: Mutex<Option<Instant>>,
    /// File paths passed via command line at launch.
    pub cli_files: Mutex<Vec<String>>,
}

impl Default for AppState {
    fn default() -> Self {
        let cli_files: Vec<String> = std::env::args()
            .skip(1)
            .filter_map(|a| resolve_cli_file_arg(&a))
            .collect();
        let approved_files: HashSet<String> =
            cli_files.iter().map(|p| norm_path_key(p)).collect();
        Self {
            master_password: Mutex::new(None),
            tab_passwords: Mutex::new(HashMap::new()),
            open_tab_paths: Mutex::new(HashMap::new()),
            approved_files: Mutex::new(approved_files),
            approved_dirs: Mutex::new(HashSet::new()),
            locked: Mutex::new(false),
            unlock_gate: tauri::async_runtime::Mutex::new(()),
            kdf_gate: Arc::new(tauri::async_runtime::Mutex::new(())),
            search_cancel: Mutex::new(None),
            failed_unlocks: Mutex::new(0),
            next_unlock_at: Mutex::new(None),
            cli_files: Mutex::new(cli_files),
        }
    }
}

fn approve_file_path(state: &AppState, path: &str) {
    if file_ops::is_safe_restore_path(path) {
        if let Ok(mut set) = state.approved_files.lock() {
            set.insert(norm_path_key(path));
        }
    }
}

fn approve_dir_path(state: &AppState, dir: &str) {
    if file_ops::is_safe_local_dir(dir) {
        if let Ok(mut set) = state.approved_dirs.lock() {
            set.insert(norm_path_key(dir));
        }
    }
}

fn is_file_approved(state: &AppState, path: &str) -> bool {
    if !file_ops::is_safe_restore_path(path) {
        return false;
    }
    let key = norm_path_key(path);
    if state
        .approved_files
        .lock()
        .map(|s| s.contains(&key))
        .unwrap_or(false)
    {
        return true;
    }
    if state
        .open_tab_paths
        .lock()
        .map(|m| m.values().any(|p| file_ops::same_local_path(p, path)))
        .unwrap_or(false)
    {
        return true;
    }
    let disk = settings::load_settings();
    if disk
        .recent_files
        .iter()
        .chain(disk.last_open_files.iter())
        .chain(disk.last_active_file.iter())
        .any(|p| file_ops::same_local_path(p, path))
    {
        return true;
    }
    if !disk.archive_folder.trim().is_empty()
        && file_ops::is_direct_child_of_local_dir(path, &disk.archive_folder)
    {
        return true;
    }
    false
}

fn is_dir_approved(state: &AppState, dir: &str) -> bool {
    if !file_ops::is_safe_local_dir(dir) {
        return false;
    }
    let key = norm_path_key(dir);
    if state
        .approved_dirs
        .lock()
        .map(|s| s.contains(&key))
        .unwrap_or(false)
    {
        return true;
    }
    let disk = settings::load_settings();
    [
        disk.archive_folder.as_str(),
        disk.working_folder.as_str(),
        disk.backup_folder.as_str(),
    ]
    .iter()
    .any(|cfg| !cfg.trim().is_empty() && file_ops::same_local_path(cfg, dir))
}

fn ensure_unlocked(state: &State<'_, AppState>) -> Result<(), String> {
    let is_locked = state
        .locked
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?;
    if *is_locked {
        return Err("Editor is locked.".to_string());
    }
    Ok(())
}

async fn enforce_unlock_cooldown(state: &State<'_, AppState>) -> Result<(), String> {
    let wait_dur = {
        let guard = state
            .next_unlock_at
            .lock()
            .map_err(|_| "State lock poisoned".to_string())?;
        guard.and_then(|until| {
            let now = Instant::now();
            if until > now {
                Some(until - now)
            } else {
                None
            }
        })
    };
    if let Some(dur) = wait_dur {
        tauri::async_runtime::spawn_blocking(move || std::thread::sleep(dur))
            .await
            .map_err(|e| format!("Task join error: {e}"))?;
    }
    Ok(())
}

fn record_failed_unlock(state: &State<'_, AppState>) -> Result<(), String> {
    let fails = {
        let mut f = state
            .failed_unlocks
            .lock()
            .map_err(|_| "State lock poisoned".to_string())?;
        *f = f.saturating_add(1);
        *f
    };
    let delay_ms = (u64::from(fails) * 500).min(5_000);
    let mut next = state
        .next_unlock_at
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?;
    *next = Some(Instant::now() + Duration::from_millis(delay_ms));
    Ok(())
}

fn reset_failed_unlocks(state: &State<'_, AppState>) {
    if let Ok(mut f) = state.failed_unlocks.lock() {
        *f = 0;
    }
    if let Ok(mut next) = state.next_unlock_at.lock() {
        *next = None;
    }
}

#[derive(Debug, Serialize)]
pub struct AppInfo {
    pub name: &'static str,
    pub version: &'static str,
    pub author: &'static str,
    pub company: &'static str,
    pub website: &'static str,
    pub manual_url: &'static str,
    pub license: &'static str,
    pub license_url: &'static str,
    pub kdf: &'static str,
    pub cipher: &'static str,
}

#[tauri::command]
fn get_app_info() -> AppInfo {
    AppInfo {
        name: "Sifreli Edit",
        version: "1.0.0",
        author: "Michael Holm Andersen",
        company: "Zorkytech Inc.",
        website: "https://sifreliedit.com/",
        manual_url: "https://sifreliedit.com/manual/",
        license: "GNU General Public License v3.0 or later",
        license_url: "https://www.gnu.org/licenses/gpl-3.0.html",
        kdf: KDF_NAME,
        cipher: CIPHER_NAME,
    }
}

fn validate_settings_transfer_path(path: &str) -> Result<(), String> {
    if !file_ops::is_safe_restore_path(path) {
        return Err("Settings file must be a valid local disk path (UNC/remote paths are blocked).".to_string());
    }
    let is_json = Path::new(path.trim())
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("json"));
    if !is_json {
        return Err("Settings export/import file must use the '.json' extension.".to_string());
    }
    Ok(())
}

#[tauri::command]
fn cmd_load_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    ensure_unlocked(&state)?;
    let mut s = settings::load_settings();
    s.master_password_verifier = s.master_password_verifier.map(|v| v.redacted_for_ipc());
    s.master_password_verifier_dpapi = None;
    Ok(s)
}

#[tauri::command]
fn cmd_save_settings(
    mut new_settings: AppSettings,
    state: State<'_, AppState>,
) -> Result<(), String> {
    ensure_unlocked(&state)?;
    if !new_settings.backup_folder.trim().is_empty()
        && !file_ops::is_safe_local_dir(&new_settings.backup_folder)
    {
        return Err("Backup folder must be a valid local disk directory (UNC/remote paths are blocked).".to_string());
    }
    if !new_settings.archive_folder.trim().is_empty()
        && !file_ops::is_safe_local_dir(&new_settings.archive_folder)
    {
        return Err("Archive folder must be a valid local disk directory (UNC/remote paths are blocked).".to_string());
    }
    if !new_settings.working_folder.trim().is_empty()
        && !file_ops::is_safe_local_dir(&new_settings.working_folder)
    {
        return Err("Working folder must be a valid local disk directory (UNC/remote paths are blocked).".to_string());
    }

    // Rust backend is the sole authority for master_password_verifier and unknown `extra` keys;
    // fail closed if an existing settings.json is unreadable or malformed.
    let on_disk = settings::load_settings_strict()?;

    // Require configured folders to be unchanged from on-disk settings or explicitly
    // chosen via the native Rust folder picker (prevents XSS from redirecting backups/search).
    for (label, next_dir, prev_dir) in [
        ("Backup folder", &new_settings.backup_folder, &on_disk.backup_folder),
        ("Archive folder", &new_settings.archive_folder, &on_disk.archive_folder),
        ("Working folder", &new_settings.working_folder, &on_disk.working_folder),
    ] {
        let trimmed = next_dir.trim();
        if !trimmed.is_empty()
            && !file_ops::same_local_path(trimmed, prev_dir)
            && !is_dir_approved(&state, trimmed)
        {
            return Err(format!(
                "{label} must be selected using the Browse... button."
            ));
        }
    }

    new_settings.master_password_verifier = on_disk.master_password_verifier.clone();
    new_settings.master_password_verifier_dpapi = None;
    new_settings.extra = on_disk.extra.clone();
    new_settings.sanitize_colors();
    let is_persisted_or_approved = |p: &str| -> bool {
        if !file_ops::is_safe_restore_path(p) {
            return false;
        }
        on_disk
            .recent_files
            .iter()
            .chain(on_disk.last_open_files.iter())
            .chain(on_disk.last_active_file.iter())
            .chain(on_disk.read_only_files.iter())
            .chain(on_disk.pinned_files.iter())
            .any(|existing| file_ops::same_local_path(existing, p))
            || is_file_approved(&state, p)
    };
    new_settings
        .recent_files
        .retain(|p| is_persisted_or_approved(p));
    new_settings
        .last_open_files
        .retain(|p| is_persisted_or_approved(p));
    new_settings
        .read_only_files
        .retain(|p| is_persisted_or_approved(p));
    new_settings
        .pinned_files
        .retain(|p| is_persisted_or_approved(p));
    if new_settings
        .last_active_file
        .as_deref()
        .is_some_and(|p| !is_persisted_or_approved(p))
    {
        new_settings.last_active_file = None;
    }

    // Prevent weakening Master Password or security policies unless Master Password is unlocked
    if on_disk.master_password_enabled && on_disk.master_password_verifier.is_some() {
        let is_master_unlocked = state
            .master_password
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false);
        if !is_master_unlocked {
            let weakened = !new_settings.master_password_enabled
                || (on_disk.enforce_encryption && !new_settings.enforce_encryption)
                || (on_disk.lock_on_windows_lock && !new_settings.lock_on_windows_lock)
                || (on_disk.clear_clipboard_on_lock && !new_settings.clear_clipboard_on_lock)
                || (on_disk.auto_lock_minutes > 0
                    && (new_settings.auto_lock_minutes == 0
                        || new_settings.auto_lock_minutes > on_disk.auto_lock_minutes))
                || !new_settings
                    .kdf_preset
                    .eq_ignore_ascii_case(&on_disk.kdf_preset);
            if weakened {
                return Err(
                    "Unlock or verify your Master Password before changing security policies."
                        .to_string(),
                );
            }
        }
    }

    settings::save_settings(&new_settings)
}

#[tauri::command]
fn cmd_export_settings(
    path: String,
    mut export_settings: AppSettings,
    state: State<'_, AppState>,
) -> Result<(), String> {
    ensure_unlocked(&state)?;
    validate_settings_transfer_path(&path)?;
    if !is_file_approved(&state, &path) {
        return Err("Export destination must be chosen via the Save dialog.".to_string());
    }
    // Never export Master Password verifier, DPAPI blob, machine-local folders, or file history
    export_settings.master_password_verifier = None;
    export_settings.master_password_verifier_dpapi = None;
    export_settings.master_password_enabled = false;
    export_settings.auto_encrypt_with_master = false;
    export_settings.backup_on_save = false;
    export_settings.backup_folder.clear();
    export_settings.archive_folder.clear();
    export_settings.working_folder.clear();
    export_settings.recent_files.clear();
    export_settings.last_open_files.clear();
    export_settings.last_active_file = None;
    export_settings.read_only_files.clear();
    export_settings.pinned_files.clear();
    export_settings.extra.clear();
    export_settings.sanitize_colors();

    let json = serde_json::to_string_pretty(&export_settings)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    if json.len() > 512 * 1024 {
        return Err("Exported settings exceed maximum allowed size (512 KiB).".to_string());
    }
    file_ops::atomic_write(Path::new(&path), json.as_bytes())
        .map_err(|e| format!("Failed to write settings file: {e}"))
}

#[tauri::command]
fn cmd_import_settings(path: String, state: State<'_, AppState>) -> Result<AppSettings, String> {
    ensure_unlocked(&state)?;
    validate_settings_transfer_path(&path)?;
    if !is_file_approved(&state, &path) {
        return Err("Import source must be chosen via the Open dialog.".to_string());
    }
    const MAX_SETTINGS_IMPORT_BYTES: u64 = 1024 * 1024; // 1 MiB
    let raw_bytes = file_ops::read_file_capped(Path::new(&path), MAX_SETTINGS_IMPORT_BYTES)
        .map_err(|e| format!("Failed to read settings file: {e}"))?;
    let raw = std::str::from_utf8(&raw_bytes)
        .map_err(|e| format!("Settings file is not valid UTF-8: {e}"))?;
    let val: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| format!("Invalid JSON file: {e}"))?;
    if !val.is_object() {
        return Err("Invalid settings file: expected a JSON object.".to_string());
    }
    let mut imported = serde_json::from_value::<AppSettings>(val)
        .map_err(|e| format!("Invalid settings format: {e}"))?;
    // Strip security/unknown/history fields and reject remote/UNC paths (prevents SMB leaks & XSS)
    imported.master_password_verifier = None;
    imported.master_password_verifier_dpapi = None;
    imported.master_password_enabled = false;
    imported.auto_encrypt_with_master = false;
    imported.extra.clear();
    imported.recent_files.clear();
    imported.last_open_files.clear();
    imported.last_active_file = None;
    imported.read_only_files.clear();
    imported.pinned_files.clear();
    imported.sanitize_colors();
    imported.backup_filename_suffix = imported
        .backup_filename_suffix
        .chars()
        .filter(|c| {
            (*c as u32) >= 0x20
                && !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
        .collect();
    // Never import or auto-approve machine-local folder paths from untrusted JSON
    imported.backup_on_save = false;
    imported.backup_folder.clear();
    imported.archive_folder.clear();
    imported.working_folder.clear();
    Ok(imported)
}

#[tauri::command]
fn cmd_get_cli_files(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    ensure_unlocked(&state)?;
    Ok(state
        .cli_files
        .lock()
        .map(|mut g| std::mem::take(&mut *g))
        .unwrap_or_default())
}

#[tauri::command]
fn cmd_filter_existing_files(
    paths: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    ensure_unlocked(&state)?;
    Ok(paths
        .into_iter()
        .take(256)
        .filter(|p| {
            if !is_file_approved(&state, p) {
                return false;
            }
            let path = Path::new(p.trim());
            file_ops::reject_ancestor_symlinks(path).is_ok()
                && std::fs::symlink_metadata(path)
                    .map(|m| !m.file_type().is_symlink() && m.is_file())
                    .unwrap_or(false)
        })
        .collect())
}

#[tauri::command]
fn cmd_get_master_unlocked(state: State<'_, AppState>) -> bool {
    state
        .master_password
        .lock()
        .map(|guard| guard.is_some())
        .unwrap_or(false)
}

#[tauri::command]
async fn cmd_set_master_password(
    current_password: Option<String>,
    password: String,
    state: State<'_, AppState>,
) -> Result<MasterVerifier, String> {
    ensure_unlocked(&state)?;
    let pw = Zeroizing::new(password);
    if pw.is_empty() {
        return Err("Master Password cannot be empty.".to_string());
    }

    let _gate = state.unlock_gate.lock().await;
    enforce_unlock_cooldown(&state).await?;

    // If a Master Password is already configured, verify the current password first
    let mut existing_settings = settings::load_settings_strict()?;
    if let Some(existing_verifier) = existing_settings.master_password_verifier.clone() {
        let cur_pw = current_password
            .map(Zeroizing::new)
            .ok_or_else(|| "Current Master Password is required.".to_string())?;
        let cur_clone = cur_pw.clone();
        let valid = tauri::async_runtime::spawn_blocking(move || {
            crypto::verify_master_password(&cur_clone, &existing_verifier)
        })
        .await
        .map_err(|e| format!("Task join error: {e}"))?;

        if !valid {
            record_failed_unlock(&state)?;
            return Err("Incorrect current Master Password.".to_string());
        }
    }

    let kdf = crypto::kdf_params_for_preset(Some(&existing_settings.kdf_preset));
    let pw_clone = pw.clone();
    let verifier = tauri::async_runtime::spawn_blocking(move || {
        crypto::create_master_verifier_with_params(&pw_clone, kdf).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    let redacted = verifier.redacted_for_ipc();
    existing_settings.master_password_verifier = Some(verifier);
    settings::save_settings(&existing_settings)?;

    let mut guard = state
        .master_password
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?;
    *guard = Some(pw);
    reset_failed_unlocks(&state);
    Ok(redacted)
}

#[tauri::command]
async fn cmd_unlock_master(
    password: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let candidate = Zeroizing::new(password);
    let _gate = state.unlock_gate.lock().await;
    enforce_unlock_cooldown(&state).await?;

    let verifier = settings::load_settings().master_password_verifier;
    let Some(v) = verifier else {
        return Ok(false);
    };
    let candidate_clone = candidate.clone();
    let ok = tauri::async_runtime::spawn_blocking(move || {
        crypto::verify_master_password(&candidate_clone, &v)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?;

    if ok {
        let mut guard = state
            .master_password
            .lock()
            .map_err(|_| "State lock poisoned".to_string())?;
        *guard = Some(candidate);
        reset_failed_unlocks(&state);
        if let Ok(mut l) = state.locked.lock() {
            *l = false;
        }
    } else {
        record_failed_unlock(&state)?;
    }
    Ok(ok)
}

#[cfg(windows)]
fn clear_windows_clipboard() {
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard,
    };
    for _ in 0..5 {
        // SAFETY: Passing NULL HWND to OpenClipboard associates it with the current task,
        // and CloseClipboard is always called when OpenClipboard succeeds.
        let opened = unsafe { OpenClipboard(std::ptr::null_mut()) };
        if opened != 0 {
            unsafe {
                let _ = EmptyClipboard();
                let _ = CloseClipboard();
            }
            return;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

#[cfg(not(windows))]
fn clear_windows_clipboard() {}

fn lock_app_state(state: &AppState, clear_clipboard: bool) -> Result<(), String> {
    {
        let mut l = state
            .locked
            .lock()
            .map_err(|_| "State lock poisoned".to_string())?;
        *l = true;
    }
    {
        let mut guard = state
            .master_password
            .lock()
            .map_err(|_| "State lock poisoned".to_string())?;
        *guard = None;
    }
    if let Ok(mut map) = state.tab_passwords.lock() {
        map.clear();
    }
    if let Ok(mut cancel_guard) = state.search_cancel.lock() {
        if let Some(flag) = cancel_guard.take() {
            flag.store(true, Ordering::Relaxed);
        }
    }
    if clear_clipboard {
        clear_windows_clipboard();
    }
    Ok(())
}

#[cfg(windows)]
static SESSION_APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();

#[cfg(windows)]
fn handle_windows_session_lock(handle: &tauri::AppHandle) {
    let state = handle.state::<AppState>();
    let (should_lock, clear_cb) = match settings::load_settings_strict() {
        Ok(cfg) => (
            cfg.lock_on_windows_lock
                && cfg.master_password_enabled
                && cfg.master_password_verifier.is_some(),
            cfg.clear_clipboard_on_lock,
        ),
        Err(_) => {
            // Fail closed if settings.json is transiently unreadable while Master Password is unlocked
            let has_master = state
                .master_password
                .lock()
                .map(|g| g.is_some())
                .unwrap_or(false);
            (has_master, true)
        }
    };
    if !should_lock {
        return;
    }
    let _ = lock_app_state(&state, clear_cb);
    let _ = handle.emit("sifreli://session-locked", ());
}

#[cfg(windows)]
fn start_windows_session_watcher(handle: tauri::AppHandle) {
    let _ = SESSION_APP_HANDLE.set(handle);
    std::thread::spawn(|| {
        use std::ptr;
        use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
        use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
        use windows_sys::Win32::System::RemoteDesktop::{
            WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
            TranslateMessage, HWND_MESSAGE, MSG, WM_WTSSESSION_CHANGE, WNDCLASSW,
            WTS_SESSION_LOCK, WTS_SESSION_LOGOFF,
        };

        unsafe extern "system" fn wnd_proc(
            hwnd: HWND,
            msg: u32,
            wparam: WPARAM,
            lparam: LPARAM,
        ) -> LRESULT {
            let _ = std::panic::catch_unwind(|| {
                if msg == WM_WTSSESSION_CHANGE {
                    let reason = wparam as u32;
                    if reason == WTS_SESSION_LOCK || reason == WTS_SESSION_LOGOFF {
                        if let Some(app_handle) = SESSION_APP_HANDLE.get().cloned() {
                            tauri::async_runtime::spawn_blocking(move || {
                                handle_windows_session_lock(&app_handle);
                            });
                        }
                    }
                }
            });
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }

        let class_name: Vec<u16> = "SifreliSessionWatcherClass\0".encode_utf16().collect();
        unsafe {
            let hinstance = GetModuleHandleW(ptr::null());
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinstance,
                hIcon: ptr::null_mut(),
                hCursor: ptr::null_mut(),
                hbrBackground: ptr::null_mut(),
                lpszMenuName: ptr::null(),
                lpszClassName: class_name.as_ptr(),
            };
            let _ = RegisterClassW(&wc);
            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                ptr::null(),
                0,
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                ptr::null_mut(),
                hinstance,
                ptr::null(),
            );
            if hwnd.is_null() {
                return;
            }
            let _ = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, hwnd, 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    });
}

#[tauri::command]
fn cmd_lock_master(state: State<'_, AppState>) -> Result<(), String> {
    let cfg = settings::load_settings_strict()?;
    if !cfg.master_password_enabled || cfg.master_password_verifier.is_none() {
        return Err("Master Password is not enabled.".to_string());
    }
    lock_app_state(&state, cfg.clear_clipboard_on_lock)
}

#[tauri::command]
fn cmd_check_file_mtime(
    path: String,
    state: State<'_, AppState>,
) -> Result<Option<FileStamp>, String> {
    ensure_unlocked(&state)?;
    if !is_file_approved(&state, &path) {
        return Err("Refusing to inspect unapproved, unsafe, or remote (UNC) path.".to_string());
    }
    let p = Path::new(path.trim());
    if file_ops::reject_ancestor_symlinks(p).is_err() {
        return Ok(None);
    }
    Ok(file_ops::file_stamp(p))
}

#[tauri::command]
fn cmd_clear_tab_password(tab_id: String, state: State<'_, AppState>) -> Result<(), String> {
    ensure_unlocked(&state)?;
    if let Ok(mut map) = state.tab_passwords.lock() {
        map.remove(&tab_id);
    }
    if let Ok(mut open_map) = state.open_tab_paths.lock() {
        open_map.remove(&tab_id);
    }
    Ok(())
}

#[tauri::command]
fn cmd_has_tab_password(tab_id: String, state: State<'_, AppState>) -> Result<bool, String> {
    ensure_unlocked(&state)?;
    Ok(state
        .tab_passwords
        .lock()
        .map(|m| m.contains_key(&tab_id))
        .unwrap_or(false))
}

#[derive(Debug, Deserialize)]
pub struct DialogFilterSpec {
    pub name: String,
    pub extensions: Vec<String>,
}

#[tauri::command]
async fn cmd_pick_open_files(
    app: tauri::AppHandle,
    title: String,
    multiple: bool,
    filters: Vec<DialogFilterSpec>,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    ensure_unlocked(&state)?;
    let picked: Vec<PathBuf> = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app.dialog().file().set_title(&title);
        for f in &filters {
            let exts: Vec<&str> = f.extensions.iter().map(|s| s.as_str()).collect();
            builder = builder.add_filter(&f.name, &exts);
        }
        if multiple {
            builder
                .blocking_pick_files()
                .unwrap_or_default()
                .into_iter()
                .filter_map(|fp| fp.into_path().ok())
                .collect()
        } else {
            builder
                .blocking_pick_file()
                .and_then(|fp| fp.into_path().ok())
                .into_iter()
                .collect()
        }
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?;

    let mut out = Vec::new();
    for p in picked {
        let s = p.to_string_lossy().into_owned();
        if file_ops::is_safe_restore_path(&s) {
            approve_file_path(&state, &s);
            out.push(s);
        }
    }
    Ok(out)
}

#[tauri::command]
async fn cmd_pick_save_file(
    app: tauri::AppHandle,
    title: String,
    default_path: Option<String>,
    filters: Vec<DialogFilterSpec>,
    enforce_sifr: Option<bool>,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    ensure_unlocked(&state)?;
    let is_json_export = filters.iter().any(|f| {
        f.extensions
            .iter()
            .any(|e| e.eq_ignore_ascii_case("json"))
    });
    let force_sifr = enforce_sifr.unwrap_or(false)
        || (!is_json_export && settings::load_settings().enforce_encryption);
    let app_for_dialog = app.clone();
    let chosen: Option<PathBuf> = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app_for_dialog.dialog().file().set_title(&title);
        if let Some(def) = default_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let p = Path::new(def);
            if let Some(parent) = p.parent().filter(|d| !d.as_os_str().is_empty()) {
                if file_ops::is_safe_local_dir(&parent.to_string_lossy())
                    && file_ops::reject_ancestor_symlinks(parent).is_ok()
                    && parent.is_dir()
                {
                    builder = builder.set_directory(parent);
                }
            }
            if let Some(fname) = p.file_name().and_then(|n| n.to_str()) {
                builder = builder.set_file_name(fname);
            }
        }
        for f in &filters {
            let exts: Vec<&str> = f.extensions.iter().map(|s| s.as_str()).collect();
            builder = builder.add_filter(&f.name, &exts);
        }
        builder.blocking_save_file().and_then(|fp| fp.into_path().ok())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?;

    let Some(p) = chosen else {
        return Ok(None);
    };
    let raw = p.to_string_lossy().into_owned();
    let final_path = if force_sifr {
        with_sifr_ext(&raw)
    } else {
        raw.clone()
    };
    file_ops::validate_user_save_target(&final_path)?;

    // If enforcing `.sifr` changed the chosen filename and the rewritten `.sifr` path
    // already exists on disk, confirm overwrite so an existing encrypted file is never
    // silently clobbered.
    if force_sifr
        && !file_ops::same_local_path(&raw, &final_path)
        && Path::new(&final_path).exists()
    {
        let fname = Path::new(&final_path)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&final_path)
            .to_string();
        let confirmed = tauri::async_runtime::spawn_blocking(move || {
            app.dialog()
                .message(format!(
                    "Because encryption is enforced, this file will be saved as '{fname}', which already exists.\n\nDo you want to overwrite it?"
                ))
                .title("Confirm Overwrite")
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Overwrite".to_string(),
                    "Cancel".to_string(),
                ))
                .blocking_show()
        })
        .await
        .map_err(|e| format!("Task join error: {e}"))?;
        if !confirmed {
            return Ok(None);
        }
    }

    approve_file_path(&state, &final_path);
    Ok(Some(final_path))
}

#[tauri::command]
async fn cmd_pick_folder(
    app: tauri::AppHandle,
    title: String,
    default_path: Option<String>,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    ensure_unlocked(&state)?;
    let app_for_dialog = app.clone();
    let chosen: Option<PathBuf> = tauri::async_runtime::spawn_blocking(move || {
        let mut builder = app_for_dialog.dialog().file().set_title(&title);
        if let Some(def) = default_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let def_path = Path::new(def);
            if file_ops::is_safe_local_dir(def)
                && file_ops::reject_ancestor_symlinks(def_path).is_ok()
                && def_path.is_dir()
            {
                builder = builder.set_directory(def_path);
            }
        }
        builder
            .blocking_pick_folder()
            .and_then(|fp| fp.into_path().ok())
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?;

    let Some(p) = chosen else {
        return Ok(None);
    };
    let s = p.to_string_lossy().into_owned();
    if !file_ops::is_safe_local_dir(&s) {
        return Err("Selected folder must be a valid local disk directory (UNC/remote paths are blocked).".to_string());
    }
    approve_dir_path(&state, &s);
    Ok(Some(s))
}

#[tauri::command]
async fn cmd_open_file(
    tab_id: String,
    path: String,
    password: Option<String>,
    use_session_password: Option<bool>,
    state: State<'_, AppState>,
) -> Result<OpenFileResponse, String> {
    ensure_unlocked(&state)?;
    if !is_file_approved(&state, &path) {
        return Ok(OpenFileResponse::Error {
            path,
            message: "Refusing to open an unapproved file path. Use File → Open or drag-and-drop.".to_string(),
        });
    }
    let _kdf_guard = state.kdf_gate.lock().await;
    let master_clone: Option<Zeroizing<String>> = state
        .master_password
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?
        .clone();

    let explicit_pw = if let Some(pw) = password {
        Some(Zeroizing::new(pw))
    } else if use_session_password.unwrap_or(false) {
        state
            .tab_passwords
            .lock()
            .map_err(|_| "State lock poisoned".to_string())?
            .get(&tab_id)
            .cloned()
    } else {
        None
    };
    let explicit_for_store = explicit_pw.clone();
    let master_for_store = master_clone.clone();
    let path_clone = path.clone();

    let resp = tauri::async_runtime::spawn_blocking(move || {
        file_ops::open_file_blocking(
            &path_clone,
            explicit_pw.as_deref().map(|s| s.as_str()),
            master_clone.as_deref().map(|s| s.as_str()),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?;

    // Re-check lock state AFTER async KDF/disk I/O so a mid-operation Lock (Win+L / Ctrl+Alt+L)
    // can never leak plaintext back to the WebView or re-insert passwords into `tab_passwords`.
    ensure_unlocked(&state)?;

    if let OpenFileResponse::Ok {
        path: opened_path,
        is_encrypted,
        used_master,
        ..
    } = &resp
    {
        approve_file_path(&state, opened_path);
        if let Ok(mut open_map) = state.open_tab_paths.lock() {
            open_map.insert(tab_id.clone(), opened_path.clone());
        }
        if *is_encrypted {
            let chosen = if *used_master {
                master_for_store
            } else {
                explicit_for_store
            };
            if let Some(pw) = chosen {
                let locked_now = state.locked.lock().map(|g| *g).unwrap_or(true);
                if !locked_now {
                    if let Ok(mut map) = state.tab_passwords.lock() {
                        map.insert(tab_id, pw);
                    }
                }
            }
        }
    }

    Ok(resp)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn cmd_save_file(
    tab_id: String,
    path: String,
    content: String,
    encrypted: bool,
    password: Option<String>,
    use_master: bool,
    use_session_password: bool,
    metadata: Option<FileMetadata>,
    encoding: Option<String>,
    state: State<'_, AppState>,
) -> Result<SaveFileResponse, String> {
    ensure_unlocked(&state)?;
    if !is_file_approved(&state, &path) {
        return Err("Refusing to save to an unapproved file path. Use Save / Save As...".to_string());
    }
    if (content.len() as u64) > file_ops::MAX_OPEN_FILE_BYTES {
        return Err(format!(
            "Document exceeds maximum supported size ({} MiB).",
            file_ops::MAX_OPEN_FILE_BYTES / (1024 * 1024)
        ));
    }

    // Enforce encryption policy, KDF strength, and backup settings strictly from on-disk settings
    let disk_cfg = settings::load_settings();
    if disk_cfg.enforce_encryption {
        if !encrypted {
            return Err(
                "Encryption is enforced in Settings → Files; refusing to write plaintext."
                    .to_string(),
            );
        }
        let is_sifr_ext = Path::new(path.trim())
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("sifr"));
        if !is_sifr_ext {
            return Err(
                "Encryption is enforced in Settings → Files; file must use the '.sifr' extension."
                    .to_string(),
            );
        }
    }
    let kdf_preset = Some(disk_cfg.kdf_preset.clone());
    let backup = if disk_cfg.backup_on_save {
        Some(BackupOptions {
            enabled: true,
            folder: disk_cfg.backup_folder,
            suffix: disk_cfg.backup_filename_suffix,
        })
    } else {
        None
    };

    let _kdf_guard = state.kdf_gate.lock().await;
    let content = Zeroizing::new(content);
    let resolved_pw: Option<Zeroizing<String>> = if !encrypted {
        None
    } else if let Some(pw) = password {
        Some(Zeroizing::new(pw))
    } else if use_master {
        state
            .master_password
            .lock()
            .map_err(|_| "State lock poisoned".to_string())?
            .clone()
    } else if use_session_password {
        state
            .tab_passwords
            .lock()
            .map_err(|_| "State lock poisoned".to_string())?
            .get(&tab_id)
            .cloned()
    } else {
        None
    };

    if encrypted && resolved_pw.is_none() {
        return Err("Missing encryption password.".to_string());
    }

    let pw_for_store = resolved_pw.clone();
    let saved_path = path.clone();
    let resp = tauri::async_runtime::spawn_blocking(move || {
        file_ops::save_file_blocking_with_encoding(
            &path,
            &content,
            encrypted,
            resolved_pw.as_deref().map(|s| s.as_str()),
            backup.as_ref(),
            metadata.as_ref(),
            kdf_preset.as_deref(),
            encoding.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    approve_file_path(&state, &saved_path);
    if let Ok(mut open_map) = state.open_tab_paths.lock() {
        open_map.insert(tab_id.clone(), saved_path);
    }
    let locked_now = state.locked.lock().map(|g| *g).unwrap_or(true);
    if !locked_now {
        if let Ok(mut map) = state.tab_passwords.lock() {
            if encrypted {
                if let Some(pw) = pw_for_store {
                    map.insert(tab_id, pw);
                }
            } else {
                map.remove(&tab_id);
            }
        }
    }

    Ok(resp)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn cmd_archive_file(
    tab_id: String,
    source_path: String,
    content: String,
    encrypted: bool,
    password: Option<String>,
    use_master: bool,
    use_session_password: bool,
    metadata: FileMetadata,
    archive_folder: String,
    move_file: bool,
    overwrite: bool,
    encoding: Option<String>,
    state: State<'_, AppState>,
) -> Result<ArchiveFileResponse, String> {
    ensure_unlocked(&state)?;
    let owns_source = state
        .open_tab_paths
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?
        .get(&tab_id)
        .is_some_and(|registered| file_ops::same_local_path(registered, &source_path));
    if !owns_source {
        return Err("Source file does not match the active open tab.".to_string());
    }
    if (content.len() as u64) > file_ops::MAX_OPEN_FILE_BYTES {
        return Err(format!(
            "Document exceeds maximum supported size ({} MiB).",
            file_ops::MAX_OPEN_FILE_BYTES / (1024 * 1024)
        ));
    }
    let disk_cfg = settings::load_settings();
    let configured_archive = disk_cfg.archive_folder;
    if configured_archive.trim().is_empty()
        || !file_ops::same_local_path(&configured_archive, &archive_folder)
    {
        return Err("Archive folder does not match configured Settings → Files.".to_string());
    }
    if disk_cfg.enforce_encryption && !encrypted {
        return Err(
            "Encryption is enforced in Settings → Files; refusing to archive plaintext."
                .to_string(),
        );
    }
    let kdf_preset = Some(disk_cfg.kdf_preset);

    let content = Zeroizing::new(content);
    let resolved_pw: Option<Zeroizing<String>> = if !encrypted {
        None
    } else if let Some(pw) = password {
        Some(Zeroizing::new(pw))
    } else if use_master {
        state
            .master_password
            .lock()
            .map_err(|_| "State lock poisoned".to_string())?
            .clone()
    } else if use_session_password {
        state
            .tab_passwords
            .lock()
            .map_err(|_| "State lock poisoned".to_string())?
            .get(&tab_id)
            .cloned()
    } else {
        None
    };

    if encrypted && resolved_pw.is_none() {
        return Err("Missing encryption password.".to_string());
    }

    let _kdf_guard = state.kdf_gate.lock().await;
    let res = tauri::async_runtime::spawn_blocking(move || {
        file_ops::archive_file_blocking_with_encoding(
            &source_path,
            &content,
            encrypted,
            resolved_pw.as_deref().map(|s| s.as_str()),
            &metadata,
            &archive_folder,
            move_file,
            overwrite,
            kdf_preset.as_deref(),
            encoding.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    if move_file && matches!(res, ArchiveFileResponse::Archived { .. }) {
        if let Ok(mut open_map) = state.open_tab_paths.lock() {
            open_map.remove(&tab_id);
        }
    }

    Ok(res)
}

#[tauri::command]
async fn cmd_list_archived_files(
    archive_folder: String,
    state: State<'_, AppState>,
) -> Result<Vec<ArchivedFileEntry>, String> {
    ensure_unlocked(&state)?;
    let configured_archive = settings::load_settings().archive_folder;
    if configured_archive.trim().is_empty()
        || !file_ops::same_local_path(&configured_archive, &archive_folder)
    {
        return Err("Archive folder does not match configured Settings → Files.".to_string());
    }
    let _kdf_guard = state.kdf_gate.lock().await;
    let mpw = state
        .master_password
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?
        .clone();

    tauri::async_runtime::spawn_blocking(move || {
        file_ops::list_archived_files_blocking(
            &archive_folder,
            mpw.as_deref().map(|s| s.as_str()),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

#[tauri::command]
async fn cmd_unarchive_file(
    archive_path: String,
    password: Option<String>,
    target_override: Option<String>,
    overwrite: bool,
    confirm_destination: Option<bool>,
    state: State<'_, AppState>,
) -> Result<UnarchiveFileResponse, String> {
    ensure_unlocked(&state)?;
    let configured_archive = settings::load_settings().archive_folder;
    let in_archive_dir = !configured_archive.trim().is_empty()
        && file_ops::is_direct_child_of_local_dir(&archive_path, &configured_archive);
    let is_open_tab = state
        .open_tab_paths
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?
        .values()
        .any(|registered| file_ops::same_local_path(registered, &archive_path));
    if !in_archive_dir && !is_open_tab {
        return Err(
            "Refusing to unarchive a file located outside the configured Archive folder."
                .to_string(),
        );
    }
    if let Some(ref ovr) = target_override {
        if !ovr.trim().is_empty() && !is_file_approved(&state, ovr) {
            return Err("Restore target path must be chosen via the Save dialog.".to_string());
        }
    }

    let _kdf_guard = state.kdf_gate.lock().await;
    let mpw = state
        .master_password
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?
        .clone();
    let explicit_pw = password.map(Zeroizing::new);
    let confirmed = confirm_destination.unwrap_or(false);
    let require_archived_meta = !in_archive_dir;

    let res = tauri::async_runtime::spawn_blocking(move || {
        file_ops::unarchive_file_blocking(
            &archive_path,
            explicit_pw.as_deref().map(|s| s.as_str()),
            mpw.as_deref().map(|s| s.as_str()),
            target_override.as_deref(),
            overwrite,
            confirmed,
            require_archived_meta,
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    if let UnarchiveFileResponse::Unarchived { ref restored_path } = res {
        approve_file_path(&state, restored_path);
    }

    Ok(res)
}

#[tauri::command]
fn cmd_cancel_search_folder(state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut guard) = state.search_cancel.lock() {
        if let Some(flag) = guard.take() {
            flag.store(true, Ordering::Relaxed);
        }
    }
    Ok(())
}

#[tauri::command]
async fn cmd_search_folder(
    folder: String,
    query: String,
    case_sensitive: bool,
    whole_word: bool,
    include_metadata: Option<bool>,
    state: State<'_, AppState>,
) -> Result<FolderSearchResult, String> {
    ensure_unlocked(&state)?;
    if !is_dir_approved(&state, &folder) {
        return Err(
            "Search folder must be selected using the Browse... button or configured in Settings → Files."
                .to_string(),
        );
    }
    let mpw = state
        .master_password
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?
        .clone();
    let search_meta = include_metadata.unwrap_or(true);

    // Cancel any previous folder search and register a fresh cancellation token
    let cancel_flag = Arc::new(AtomicBool::new(false));
    {
        let mut guard = state
            .search_cancel
            .lock()
            .map_err(|_| "State lock poisoned".to_string())?;
        if let Some(prev) = guard.replace(Arc::clone(&cancel_flag)) {
            prev.store(true, Ordering::Relaxed);
        }
    }
    let cancel_for_worker = Arc::clone(&cancel_flag);
    let kdf_gate = Arc::clone(&state.kdf_gate);

    let res = tauri::async_runtime::spawn_blocking(move || {
        search::search_folder_with_controls(
            &folder,
            &query,
            case_sensitive,
            whole_word,
            search_meta,
            mpw.as_deref().map(|s| s.as_str()),
            Some(&cancel_for_worker),
            Some(&kdf_gate),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    if let Ok(mut guard) = state.search_cancel.lock() {
        if guard
            .as_ref()
            .is_some_and(|cur| Arc::ptr_eq(cur, &cancel_flag))
        {
            *guard = None;
        }
    }

    ensure_unlocked(&state)?;
    for hit in &res.hits {
        approve_file_path(&state, &hit.path);
    }

    Ok(res)
}

#[cfg(windows)]
fn set_clipboard_bytes(format: u32, bytes: &[u8]) -> Result<(), String> {
    use windows_sys::Win32::Foundation::GlobalFree;
    use windows_sys::Win32::System::DataExchange::SetClipboardData;
    use windows_sys::Win32::System::Memory::{
        GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE,
    };

    unsafe {
        let hmem = GlobalAlloc(GMEM_MOVEABLE, bytes.len());
        if hmem.is_null() {
            return Err("GlobalAlloc failed for clipboard.".to_string());
        }
        let ptr = GlobalLock(hmem);
        if ptr.is_null() {
            let _ = GlobalFree(hmem);
            return Err("GlobalLock failed for clipboard.".to_string());
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr as *mut u8, bytes.len());
        let _ = GlobalUnlock(hmem);
        // On success the OS assumes ownership of `hmem`; only free on failure.
        if SetClipboardData(format, hmem).is_null() {
            let _ = GlobalFree(hmem);
            return Err("SetClipboardData failed.".to_string());
        }
    }
    Ok(())
}

#[tauri::command]
async fn cmd_copy_sensitive_text(
    text: String,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<(), String> {
    const MAX_CLIPBOARD_BYTES: usize = 10 * 1024 * 1024; // 10 MiB
    ensure_unlocked(&state)?;
    let secret = Zeroizing::new(text);
    if secret.len() > MAX_CLIPBOARD_BYTES {
        return Err("Selection exceeds maximum clipboard copy size (10 MiB).".to_string());
    }

    #[cfg(windows)]
    {
        let hwnd_raw = window
            .hwnd()
            .map(|h| h.0 as isize)
            .map_err(|e| format!("Could not resolve window handle for clipboard: {e}"))?;
        if hwnd_raw == 0 {
            return Err("Invalid window handle for clipboard.".to_string());
        }
        tauri::async_runtime::spawn_blocking(move || {
            use windows_sys::Win32::Foundation::HWND;
            use windows_sys::Win32::System::DataExchange::{
                CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW,
            };
            const CF_UNICODETEXT: u32 = 13;

            let hwnd = hwnd_raw as HWND;
            let mut wide: Zeroizing<Vec<u16>> = Zeroizing::new(secret.encode_utf16().collect());
            wide.push(0);
            let text_bytes = unsafe {
                std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2)
            };

            let mut opened = false;
            for _ in 0..5 {
                if unsafe { OpenClipboard(hwnd) } != 0 {
                    opened = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            if !opened {
                return Err("Could not open Windows clipboard.".to_string());
            }

            let res = (|| -> Result<(), String> {
                if unsafe { EmptyClipboard() } == 0 {
                    return Err("Could not empty Windows clipboard.".to_string());
                }
                set_clipboard_bytes(CF_UNICODETEXT, text_bytes)?;

                // Exclude copied passwords/notes from Windows 10/11 Clipboard History (Win+V)
                // and Cloud Clipboard sync.
                let zero_dword = 0u32.to_ne_bytes();
                for fmt_name in [
                    "ExcludeClipboardContentFromMonitorProcessing\0",
                    "CanIncludeInClipboardHistory\0",
                    "CanUploadToCloudClipboard\0",
                ] {
                    let name_w: Vec<u16> = fmt_name.encode_utf16().collect();
                    let fmt_id = unsafe { RegisterClipboardFormatW(name_w.as_ptr()) };
                    if fmt_id != 0 {
                        let _ = set_clipboard_bytes(fmt_id, &zero_dword);
                    }
                }
                Ok(())
            })();

            unsafe {
                let _ = CloseClipboard();
            }
            res
        })
        .await
        .map_err(|e| format!("Task join error: {e}"))?
    }

    #[cfg(not(windows))]
    {
        let _ = (secret, window);
        Err("Sensitive clipboard copy is only supported on Windows.".to_string())
    }
}

#[tauri::command]
fn cmd_open_help_link(
    app: tauri::AppHandle,
    target: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    ensure_unlocked(&state)?;
    let url = match target.as_str() {
        "website" => "https://sifreliedit.com/",
        "manual" => "https://sifreliedit.com/manual/",
        "license" => "https://www.gnu.org/licenses/gpl-3.0.html",
        _ => return Err("Unknown help link target.".to_string()),
    };
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("Could not open URL: {e}"))
}

#[tauri::command]
fn cmd_format_now(kind: String) -> String {
    let now = chrono::Local::now();
    match kind.as_str() {
        "date" => now.format("%d-%m-%Y").to_string(),
        "date_long" => now.format("%A, %d %B %Y").to_string(),
        "time" => now.format("%H:%M").to_string(),
        "time_long" => now.format("%H:%M:%S").to_string(),
        "date_time_full" => now.format("%A, %d %B %Y %H:%M:%S").to_string(),
        _ => String::new(),
    }
}

#[tauri::command]
fn cmd_set_always_on_top(
    window: tauri::WebviewWindow,
    always_on_top: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    ensure_unlocked(&state)?;
    window
        .set_always_on_top(always_on_top)
        .map_err(|e| format!("Failed to update always-on-top: {e}"))
}

#[tauri::command]
fn cmd_exit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                let state = window.state::<AppState>();
                let is_locked = state.locked.lock().map(|g| *g).unwrap_or(true);
                if !is_locked {
                    for p in paths {
                        let s = p.to_string_lossy();
                        if file_ops::is_safe_restore_path(&s)
                            && file_ops::reject_ancestor_symlinks(p).is_ok()
                        {
                            approve_file_path(&state, &s);
                        }
                    }
                }
            }
        })
        .setup(|app| {
            // Restore persisted window dimensions within safe bounds
            let cfg = settings::load_settings();
            let w = cfg.window_width.clamp(640, 3840);
            let h = cfg.window_height.clamp(420, 2160);
            if let Some(main_win) = app.get_webview_window("main") {
                let _ = main_win.set_size(tauri::LogicalSize::new(f64::from(w), f64::from(h)));
            }
            #[cfg(windows)]
            start_windows_session_watcher(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_info,
            cmd_load_settings,
            cmd_save_settings,
            cmd_export_settings,
            cmd_import_settings,
            cmd_get_cli_files,
            cmd_filter_existing_files,
            cmd_check_file_mtime,
            cmd_get_master_unlocked,
            cmd_set_master_password,
            cmd_unlock_master,
            cmd_lock_master,
            cmd_clear_tab_password,
            cmd_has_tab_password,
            cmd_pick_open_files,
            cmd_pick_save_file,
            cmd_pick_folder,
            cmd_open_file,
            cmd_save_file,
            cmd_archive_file,
            cmd_list_archived_files,
            cmd_unarchive_file,
            cmd_search_folder,
            cmd_cancel_search_folder,
            cmd_copy_sensitive_text,
            cmd_open_help_link,
            cmd_format_now,
            cmd_set_always_on_top,
            cmd_exit_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Sifreli Edit");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_cli_file_arg_handles_relative_paths_and_blocks_unsafe() {
        assert!(resolve_cli_file_arg("--flag").is_none());
        assert!(resolve_cli_file_arg(r"\\server\share\secret.sifr").is_none());
        assert!(resolve_cli_file_arg(r"\\?\C:\Windows\win.ini").is_none());

        // Relative path to Cargo.toml inside CWD (src-tauri or workspace root)
        let cwd = std::env::current_dir().unwrap();
        let rel = if cwd.join("Cargo.toml").is_file() {
            r".\Cargo.toml"
        } else {
            r".\package.json"
        };
        let resolved = resolve_cli_file_arg(rel).expect("relative CLI file should resolve");
        assert!(Path::new(&resolved).is_absolute());
        assert!(Path::new(&resolved).is_file());
    }
}
