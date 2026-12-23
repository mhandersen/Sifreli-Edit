//! Async file I/O, encrypted open/save, and CLI file helpers.

use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::crypto::{self, CryptoError};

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
        };
    }

    // 1. Explicit password supplied by user prompt
    if let Some(pw) = explicit_password {
        return match crypto::decrypt_text(&raw, pw) {
            Ok(content) => OpenFileResponse::Ok {
                path: path_str.to_string(),
                content,
                is_encrypted: true,
                used_master: false,
                mtime,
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
        return match crypto::decrypt_text(&raw, mpw) {
            Ok(content) => OpenFileResponse::Ok {
                path: path_str.to_string(),
                content,
                is_encrypted: true,
                used_master: true,
                mtime,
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

pub fn save_file_blocking(
    path_str: &str,
    content: &str,
    encrypted: bool,
    password: Option<&str>,
) -> Result<u64, String> {
    let path = Path::new(path_str);
    if encrypted {
        let pw = password.ok_or_else(|| "Missing encryption password.".to_string())?;
        let bytes = crypto::encrypt_text(content, pw).map_err(|e| e.to_string())?;
        fs::write(path, bytes).map_err(|e| e.to_string())?;
    } else {
        fs::write(path, content.as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(file_mtime_secs(path))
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
        let mtime = save_file_blocking(txt_str, "Hello plain text", false, None).unwrap();
        assert!(mtime > 0);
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
        save_file_blocking(sifr_str, "Top secret æøå", true, Some("master-pw")).unwrap();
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
}
