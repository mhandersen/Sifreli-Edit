//! Async file I/O, encrypted open/save, and CLI file helpers.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::crypto::{self, CryptoError, FileMetadata};

#[derive(Debug, Clone, Deserialize)]
pub struct BackupOptions {
    pub enabled: bool,
    pub folder: String,
    pub suffix: String,
}

#[derive(Debug, Serialize)]
pub struct SaveFileResponse {
    pub mtime: u64,
    pub backup_error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status")]
pub enum OpenFileResponse {
    #[serde(rename = "ok")]
    Ok {
        path: String,
        content: String,
        is_encrypted: bool,
        used_master: bool,
        mtime: u64,
        metadata: FileMetadata,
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

pub fn file_mtime_secs(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn open_file_blocking(
    path_str: &str,
    explicit_password: Option<&str>,
    master_password: Option<&str>,
) -> OpenFileResponse {
    let path = Path::new(path_str);
    let raw = match fs::read(path) {
        Ok(b) => b,
        Err(e) => {
            return OpenFileResponse::Error {
                path: path_str.to_string(),
                message: e.to_string(),
            }
        }
    };
    let mtime = file_mtime_secs(path);

    let is_sifr = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("sifr"))
        .unwrap_or(false)
        || crypto::is_sifr_payload(&raw);

    if !is_sifr {
        let content = String::from_utf8(raw)
            .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned());
        return OpenFileResponse::Ok {
            path: path_str.to_string(),
            content,
            is_encrypted: false,
            used_master: false,
            mtime,
            metadata: FileMetadata::default(),
        };
    }

    // 1. Explicit password supplied by user prompt
    if let Some(pw) = explicit_password {
        return match crypto::decrypt_file(&raw, pw) {
            Ok((content, metadata)) => OpenFileResponse::Ok {
                path: path_str.to_string(),
                content,
                is_encrypted: true,
                used_master: false,
                mtime,
                metadata,
            },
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
            Ok((content, metadata)) => OpenFileResponse::Ok {
                path: path_str.to_string(),
                content,
                is_encrypted: true,
                used_master: true,
                mtime,
                metadata,
            },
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
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect();
    let backup_name = match source_path.extension().and_then(|e| e.to_str()) {
        Some(ext) if !ext.is_empty() => format!("{stem}{safe_suffix}.{ext}"),
        _ => format!("{stem}{safe_suffix}"),
    };
    Ok(PathBuf::from(backup_folder.trim()).join(backup_name))
}

fn write_backup_file(
    source_path: &Path,
    bytes: &[u8],
    folder: &str,
    suffix: &str,
) -> Result<(), String> {
    let dest_dir = Path::new(folder);
    fs::create_dir_all(dest_dir)
        .map_err(|e| format!("Could not access backup folder '{folder}': {e}"))?;

    let backup_path = build_backup_path(source_path, folder, suffix)?;

    // Avoid redundantly overwriting if the backup resolves to the exact same file
    if let (Ok(canon_src), Ok(canon_dir), Some(fname)) = (
        fs::canonicalize(source_path),
        fs::canonicalize(dest_dir),
        backup_path.file_name(),
    ) {
        let canon_dest = canon_dir.join(fname);
        if canon_src == canon_dest {
            return Ok(());
        }
    }

    fs::write(&backup_path, bytes)
        .map_err(|e| format!("Could not write backup '{}': {e}", backup_path.display()))?;
    Ok(())
}

pub fn save_file_blocking(
    path_str: &str,
    content: &str,
    encrypted: bool,
    password: Option<&str>,
    backup: Option<&BackupOptions>,
    metadata: Option<&FileMetadata>,
) -> Result<SaveFileResponse, String> {
    let path = Path::new(path_str);
    let bytes: Vec<u8> = if encrypted {
        let pw = password.ok_or_else(|| "Missing encryption password.".to_string())?;
        crypto::encrypt_file(content, metadata, pw).map_err(|e| e.to_string())?
    } else {
        content.as_bytes().to_vec()
    };
    fs::write(path, &bytes).map_err(|e| e.to_string())?;
    let mtime = file_mtime_secs(path);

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
        mtime,
        backup_error,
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
        let save_res =
            save_file_blocking(txt_str, "Hello plain text", false, None, None, None).unwrap();
        assert!(save_res.mtime > 0);
        assert!(save_res.backup_error.is_none());
        match open_file_blocking(txt_str, None, Some("master")) {
            OpenFileResponse::Ok {
                content,
                is_encrypted,
                used_master,
                ..
            } => {
                assert_eq!(content, "Hello plain text");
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
        )
        .unwrap();
        match open_file_blocking(sifr_str, None, Some("master-pw")) {
            OpenFileResponse::Ok {
                content,
                is_encrypted,
                used_master,
                ..
            } => {
                assert_eq!(content, "Top secret æøå");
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
                assert_eq!(content, "Top secret æøå");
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
        let r1 = save_file_blocking(src_str, "Version 1", true, Some("pw123"), Some(&bk), None)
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
                assert_eq!(content, "Version 1");
            }
            other => panic!("Expected decrypted backup v1, got {other:?}"),
        }

        // Second save overwrites hejsa-backup.sifr with Version 2
        let r2 = save_file_blocking(src_str, "Version 2", true, Some("pw123"), Some(&bk), None)
            .unwrap();
        assert!(r2.backup_error.is_none());
        match open_file_blocking(expected_bk.to_str().unwrap(), Some("pw123"), None) {
            OpenFileResponse::Ok { content, .. } => assert_eq!(content, "Version 2"),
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
        )
        .unwrap();
        assert!(r4.backup_error.is_some());

        let _ = fs::remove_dir_all(&base);
    }
}
