pub mod crypto;
pub mod file_ops;
pub mod search;
pub mod settings;

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{Emitter, Manager, State};
use zeroize::Zeroizing;

use crate::crypto::{FileMetadata, MasterVerifier, CIPHER_NAME, KDF_NAME};
use crate::file_ops::{
    ArchiveFileResponse, ArchivedFileEntry, BackupOptions, OpenFileResponse, SaveFileResponse,
    UnarchiveFileResponse,
};
use crate::search::FolderSearchResult;
use crate::settings::AppSettings;

pub struct AppState {
    /// Unlocked Master Password held strictly in Rust memory and wiped on lock.
    pub master_password: Mutex<Option<Zeroizing<String>>>,
    /// Per-tab encryption passwords held strictly in Rust memory (keyed by tab_id) and wiped on lock.
    pub tab_passwords: Mutex<HashMap<String, Zeroizing<String>>>,
    /// Verified local file paths currently associated with open editor tabs (keyed by tab_id).
    pub open_tab_paths: Mutex<HashMap<String, String>>,
    /// Backend-enforced lock state.
    pub locked: Mutex<bool>,
    /// Serializes Master Password verification calls so parallel IPC cannot bypass backoff or OOM.
    pub unlock_gate: tauri::async_runtime::Mutex<()>,
    /// Consecutive failed unlock attempts for progressive throttling.
    pub failed_unlocks: Mutex<u32>,
    /// Earliest timestamp when the next Master Password verification may start.
    pub next_unlock_at: Mutex<Option<Instant>>,
    /// File paths passed via command line at launch.
    pub cli_files: Mutex<Vec<String>>,
}

impl Default for AppState {
    fn default() -> Self {
        let cli_files = std::env::args()
            .skip(1)
            .filter(|a| file_ops::is_safe_restore_path(a) && Path::new(a).is_file())
            .collect();
        Self {
            master_password: Mutex::new(None),
            tab_passwords: Mutex::new(HashMap::new()),
            open_tab_paths: Mutex::new(HashMap::new()),
            locked: Mutex::new(false),
            unlock_gate: tauri::async_runtime::Mutex::new(()),
            failed_unlocks: Mutex::new(0),
            next_unlock_at: Mutex::new(None),
            cli_files: Mutex::new(cli_files),
        }
    }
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

    // Rust backend is the sole authority for master_password_verifier;
    // only cmd_set_master_password may create or rotate it.
    let on_disk = settings::load_settings();
    new_settings.master_password_verifier = on_disk.master_password_verifier.clone();
    new_settings.master_password_verifier_dpapi = None;
    new_settings.sanitize_colors();
    new_settings
        .recent_files
        .retain(|p| file_ops::is_safe_restore_path(p));
    new_settings
        .last_open_files
        .retain(|p| file_ops::is_safe_restore_path(p));
    new_settings
        .read_only_files
        .retain(|p| file_ops::is_safe_restore_path(p));
    new_settings
        .pinned_files
        .retain(|p| file_ops::is_safe_restore_path(p));
    if new_settings
        .last_active_file
        .as_deref()
        .is_some_and(|p| !file_ops::is_safe_restore_path(p))
    {
        new_settings.last_active_file = None;
    }

    // Prevent disabling Master Password unless it has been unlocked in this session
    if on_disk.master_password_enabled
        && on_disk.master_password_verifier.is_some()
        && !new_settings.master_password_enabled
    {
        let is_master_unlocked = state
            .master_password
            .lock()
            .map(|g| g.is_some())
            .unwrap_or(false);
        if !is_master_unlocked {
            return Err(
                "Unlock or verify your Master Password before disabling it.".to_string(),
            );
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
    // Never export Master Password verifier, DPAPI blob, or machine-local file history
    export_settings.master_password_verifier = None;
    export_settings.master_password_verifier_dpapi = None;
    export_settings.master_password_enabled = false;
    export_settings.auto_encrypt_with_master = false;
    export_settings.recent_files.clear();
    export_settings.last_open_files.clear();
    export_settings.last_active_file = None;
    export_settings.read_only_files.clear();
    export_settings.pinned_files.clear();
    export_settings.sanitize_colors();

    let json = serde_json::to_string_pretty(&export_settings)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    file_ops::atomic_write(Path::new(&path), json.as_bytes())
        .map_err(|e| format!("Failed to write settings file: {e}"))
}

#[tauri::command]
fn cmd_import_settings(path: String, state: State<'_, AppState>) -> Result<AppSettings, String> {
    ensure_unlocked(&state)?;
    validate_settings_transfer_path(&path)?;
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
    if !imported.backup_folder.trim().is_empty()
        && !file_ops::is_safe_local_dir(&imported.backup_folder)
    {
        imported.backup_folder.clear();
        imported.backup_on_save = false;
    }
    if !imported.archive_folder.trim().is_empty()
        && !file_ops::is_safe_local_dir(&imported.archive_folder)
    {
        imported.archive_folder.clear();
    }
    if !imported.working_folder.trim().is_empty()
        && !file_ops::is_safe_local_dir(&imported.working_folder)
    {
        imported.working_folder.clear();
    }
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
        .filter(|p| file_ops::is_safe_restore_path(p) && Path::new(p).is_file())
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
    let mut existing_settings = settings::load_settings();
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
    if clear_clipboard {
        clear_windows_clipboard();
    }
    Ok(())
}

#[cfg(windows)]
static SESSION_APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();

#[cfg(windows)]
fn handle_windows_session_lock(handle: &tauri::AppHandle) {
    let cfg = settings::load_settings();
    if !cfg.lock_on_windows_lock
        || !cfg.master_password_enabled
        || cfg.master_password_verifier.is_none()
    {
        return;
    }
    let state = handle.state::<AppState>();
    let _ = lock_app_state(&state, cfg.clear_clipboard_on_lock);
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
            if msg == WM_WTSSESSION_CHANGE {
                let reason = wparam as u32;
                if reason == WTS_SESSION_LOCK || reason == WTS_SESSION_LOGOFF {
                    if let Some(app_handle) = SESSION_APP_HANDLE.get() {
                        handle_windows_session_lock(app_handle);
                    }
                }
            }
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
    let clear_cb = settings::load_settings().clear_clipboard_on_lock;
    lock_app_state(&state, clear_cb)
}

#[tauri::command]
fn cmd_check_file_mtime(
    path: String,
    state: State<'_, AppState>,
) -> Result<Option<u64>, String> {
    ensure_unlocked(&state)?;
    if !file_ops::is_safe_restore_path(&path) {
        return Err("Refusing to inspect unsafe or remote (UNC) path.".to_string());
    }
    let p = Path::new(path.trim());
    let Ok(sym) = std::fs::symlink_metadata(p) else {
        return Ok(None);
    };
    if sym.file_type().is_symlink() || !sym.is_file() {
        return Ok(None);
    }
    Ok(Some(file_ops::file_mtime_secs(p)))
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

#[tauri::command]
async fn cmd_open_file(
    tab_id: String,
    path: String,
    password: Option<String>,
    use_session_password: Option<bool>,
    state: State<'_, AppState>,
) -> Result<OpenFileResponse, String> {
    ensure_unlocked(&state)?;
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

    if let OpenFileResponse::Ok {
        path: opened_path,
        is_encrypted,
        used_master,
        ..
    } = &resp
    {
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
                if let Ok(mut map) = state.tab_passwords.lock() {
                    map.insert(tab_id, pw);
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
    backup: Option<BackupOptions>,
    metadata: Option<FileMetadata>,
    kdf_preset: Option<String>,
    state: State<'_, AppState>,
) -> Result<SaveFileResponse, String> {
    ensure_unlocked(&state)?;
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
        file_ops::save_file_blocking(
            &path,
            &content,
            encrypted,
            resolved_pw.as_deref().map(|s| s.as_str()),
            backup.as_ref(),
            metadata.as_ref(),
            kdf_preset.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))??;

    if let Ok(mut open_map) = state.open_tab_paths.lock() {
        open_map.insert(tab_id.clone(), saved_path);
    }
    if let Ok(mut map) = state.tab_passwords.lock() {
        if encrypted {
            if let Some(pw) = pw_for_store {
                map.insert(tab_id, pw);
            }
        } else {
            map.remove(&tab_id);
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
    kdf_preset: Option<String>,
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
    let configured_archive = settings::load_settings().archive_folder;
    if configured_archive.trim().is_empty()
        || !file_ops::same_local_path(&configured_archive, &archive_folder)
    {
        return Err("Archive folder does not match configured Settings → Files.".to_string());
    }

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

    let res = tauri::async_runtime::spawn_blocking(move || {
        file_ops::archive_file_blocking(
            &source_path,
            &content,
            encrypted,
            resolved_pw.as_deref().map(|s| s.as_str()),
            &metadata,
            &archive_folder,
            move_file,
            overwrite,
            kdf_preset.as_deref(),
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

    let mpw = state
        .master_password
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?
        .clone();
    let explicit_pw = password.map(Zeroizing::new);
    let confirmed = confirm_destination.unwrap_or(false);
    let require_archived_meta = !in_archive_dir;

    tauri::async_runtime::spawn_blocking(move || {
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
    .map_err(|e| format!("Task join error: {e}"))?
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
    let mpw = state
        .master_password
        .lock()
        .map_err(|_| "State lock poisoned".to_string())?
        .clone();
    let search_meta = include_metadata.unwrap_or(true);

    tauri::async_runtime::spawn_blocking(move || {
        search::search_folder_blocking(
            &folder,
            &query,
            case_sensitive,
            whole_word,
            search_meta,
            mpw.as_deref().map(|s| s.as_str()),
        )
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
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
        .setup(|app| {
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
            cmd_open_file,
            cmd_save_file,
            cmd_archive_file,
            cmd_list_archived_files,
            cmd_unarchive_file,
            cmd_search_folder,
            cmd_format_now,
            cmd_set_always_on_top,
            cmd_exit_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Sifreli Edit");
}
