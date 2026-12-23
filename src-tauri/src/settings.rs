//! Persistent JSON settings stored in `%APPDATA%\Sifreli\settings.json`.
//! Uses `#[serde(flatten)]` so unknown keys from the Python version are preserved.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::crypto::MasterVerifier;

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
    pub master_password_verifier: Option<MasterVerifier>,
    pub auto_encrypt_with_master: bool,
    pub kdf_preset: String,
    pub auto_lock_minutes: u32,
    pub lock_screen_matrix_rain: bool,
    pub enforce_encryption: bool,
    pub working_folder: String,
    pub backup_on_save: bool,
    pub backup_folder: String,
    pub backup_filename_suffix: String,
    pub archive_folder: String,
    pub archive_move_file: bool,
    pub reload_files_on_startup: bool,
    pub last_open_files: Vec<String>,
    pub last_active_file: Option<String>,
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
            auto_encrypt_with_master: false,
            kdf_preset: "standard".into(),
            auto_lock_minutes: 0,
            lock_screen_matrix_rain: true,
            enforce_encryption: false,
            working_folder: String::new(),
            backup_on_save: false,
            backup_folder: String::new(),
            backup_filename_suffix: String::new(),
            archive_folder: String::new(),
            archive_move_file: true,
            reload_files_on_startup: false,
            last_open_files: Vec::new(),
            last_active_file: None,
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

pub fn settings_path() -> PathBuf {
    if let Ok(appdata) = std::env::var("APPDATA") {
        PathBuf::from(appdata).join("Sifreli").join("settings.json")
    } else if let Ok(home) = std::env::var("HOME") {
        PathBuf::from(home).join(".sifreli").join("settings.json")
    } else {
        PathBuf::from("settings.json")
    }
}

pub fn load_settings() -> AppSettings {
    let path = settings_path();
    let Ok(raw) = fs::read_to_string(&path) else {
        return AppSettings::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_settings(settings: &AppSettings) -> Result<(), String> {
    let path = settings_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Could not create config dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Could not serialize settings: {e}"))?;
    crate::file_ops::atomic_write_settings(&path, json.as_bytes())
        .map_err(|e| format!("Could not write settings: {e}"))
}
