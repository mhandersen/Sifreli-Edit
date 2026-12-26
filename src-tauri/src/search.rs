//! Folder-wide search across plaintext `.txt` and Master-Password `.sifr` files.

use std::path::Path;

use serde::Serialize;
use walkdir::WalkDir;
use zeroize::Zeroizing;

use crate::crypto::{self, FileMetadata};
use crate::file_ops;

#[derive(Debug, Clone, Serialize)]
pub struct FolderSearchHit {
    pub path: String,
    pub file_name: String,
    pub line: usize,
    pub col: usize,
    pub length: usize,
    pub preview: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub match_source: Option<String>,
}

const MAX_RETURNED_HITS: usize = 2_000;
const MAX_SEARCH_FILE_BYTES: u64 = 25 * 1024 * 1024; // 25 MiB cap per file during folder search

#[derive(Debug, Clone, Serialize)]
pub struct FolderSearchResult {
    pub hits: Vec<FolderSearchHit>,
    pub total_matches: usize,
    pub matched_files: usize,
    pub skipped_locked: usize,
    pub truncated: bool,
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn find_line_matches(
    text: &str,
    query: &str,
    case_sensitive: bool,
    whole_word: bool,
) -> Vec<(usize, usize, usize, String)> {
    let mut matches = Vec::new();
    if query.is_empty() {
        return matches;
    }

    let needle = if case_sensitive {
        query.to_string()
    } else {
        query.to_lowercase()
    };
    let query_utf16_len = query.encode_utf16().count();

    for (idx, line) in text.lines().enumerate() {
        let line_num = idx + 1;

        if case_sensitive || line.is_ascii() {
            let owned_lower;
            let haystack: &str = if case_sensitive {
                line
            } else {
                owned_lower = line.to_ascii_lowercase();
                &owned_lower
            };
            let is_ascii = line.is_ascii();
            let mut last_byte = 0usize;
            let mut last_utf16 = 0usize;
            let mut search_from = 0usize;
            while search_from < haystack.len() {
                let Some(rel_pos) = haystack[search_from..].find(&needle) else {
                    break;
                };
                let byte_pos = search_from + rel_pos;
                let byte_end = byte_pos + needle.len();

                if whole_word {
                    let before_ok = haystack[..byte_pos]
                        .chars()
                        .next_back()
                        .map(|c| !is_word_char(c))
                        .unwrap_or(true);
                    let after_ok = haystack[byte_end..]
                        .chars()
                        .next()
                        .map(|c| !is_word_char(c))
                        .unwrap_or(true);
                    if !(before_ok && after_ok) {
                        let step = haystack[byte_pos..]
                            .chars()
                            .next()
                            .map(|c| c.len_utf8())
                            .unwrap_or(1);
                        search_from = byte_pos + step;
                        continue;
                    }
                }

                let col_utf16 = if is_ascii {
                    byte_pos
                } else {
                    last_utf16 += haystack[last_byte..byte_pos].encode_utf16().count();
                    last_byte = byte_pos;
                    last_utf16
                };
                matches.push((line_num, col_utf16, query_utf16_len, line.trim().to_string()));
                search_from = byte_end.max(byte_pos + 1);
            }
            continue;
        }

        // Non-ASCII case-insensitive path: map lowered byte positions back to original
        // UTF-8 byte offsets and UTF-16 columns so length-changing case folds (e.g. İ -> i\u{0307})
        // never drift match offsets or whole-word boundaries.
        let mut haystack = String::with_capacity(line.len());
        let mut orig_byte_map: Vec<usize> = Vec::with_capacity(line.len() + 1);
        let mut orig_utf16_map: Vec<usize> = Vec::with_capacity(line.len() + 1);
        let mut orig_utf16 = 0usize;
        for (orig_b, ch) in line.char_indices() {
            let start_len = haystack.len();
            for lc in ch.to_lowercase() {
                haystack.push(lc);
            }
            let added_bytes = haystack.len() - start_len;
            for _ in 0..added_bytes {
                orig_byte_map.push(orig_b);
                orig_utf16_map.push(orig_utf16);
            }
            orig_utf16 += ch.len_utf16();
        }
        orig_byte_map.push(line.len());
        orig_utf16_map.push(orig_utf16);

        let mut search_from = 0usize;
        while search_from < haystack.len() {
            let Some(rel_pos) = haystack[search_from..].find(&needle) else {
                break;
            };
            let byte_pos = search_from + rel_pos;
            let byte_end = byte_pos + needle.len();

            if whole_word {
                let orig_start = orig_byte_map[byte_pos];
                let orig_end = orig_byte_map[byte_end];
                let before_ok = line[..orig_start]
                    .chars()
                    .next_back()
                    .map(|c| !is_word_char(c))
                    .unwrap_or(true);
                let after_ok = line[orig_end..]
                    .chars()
                    .next()
                    .map(|c| !is_word_char(c))
                    .unwrap_or(true);
                if !(before_ok && after_ok) {
                    let step = haystack[byte_pos..]
                        .chars()
                        .next()
                        .map(|c| c.len_utf8())
                        .unwrap_or(1);
                    search_from = byte_pos + step;
                    continue;
                }
            }

            let col_utf16 = orig_utf16_map[byte_pos];
            let match_utf16_len = orig_utf16_map[byte_end]
                .saturating_sub(col_utf16)
                .max(1);
            matches.push((line_num, col_utf16, match_utf16_len, line.trim().to_string()));
            search_from = byte_end.max(byte_pos + 1);
        }
    }

    matches
}

pub fn search_folder_blocking(
    folder: &str,
    query: &str,
    case_sensitive: bool,
    whole_word: bool,
    include_metadata: bool,
    master_password: Option<&str>,
) -> Result<FolderSearchResult, String> {
    if !crate::file_ops::is_safe_local_dir(folder) {
        return Err("Search folder must be a valid local directory (UNC/remote paths are blocked).".to_string());
    }
    let root = Path::new(folder);
    file_ops::reject_ancestor_symlinks(root)?;
    if !root.is_dir() {
        return Err(format!("Folder does not exist: {folder}"));
    }
    let _ = file_ops::ensure_canonical_local_dir(root)?;
    if query.is_empty() {
        return Ok(FolderSearchResult {
            hits: Vec::new(),
            total_matches: 0,
            matched_files: 0,
            skipped_locked: 0,
            truncated: false,
        });
    }

    let mut hits = Vec::new();
    let mut total_matches = 0usize;
    let mut matched_files = 0usize;
    let mut skipped_locked = 0usize;
    let mut truncated = false;

    for entry in WalkDir::new(root)
        .sort_by_file_name()
        .into_iter()
        .filter_map(|e| e.ok())
    {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if ext != "sifr" && ext != "txt" {
            continue;
        }
        if entry
            .metadata()
            .map(|m| m.len() > MAX_SEARCH_FILE_BYTES)
            .unwrap_or(true)
        {
            continue;
        }

        let Ok(raw_vec) = file_ops::read_file_capped(path, MAX_SEARCH_FILE_BYTES) else {
            continue;
        };
        let raw = Zeroizing::new(raw_vec);

        let (text, metadata): (Zeroizing<String>, FileMetadata) =
            if ext == "sifr" || crypto::is_sifr_payload(&raw) {
                if let Some(mpw) = master_password {
                    match crypto::decrypt_file(&raw, mpw) {
                        Ok(pair) => pair,
                        Err(_) => {
                            skipped_locked += 1;
                            continue;
                        }
                    }
                } else {
                    skipped_locked += 1;
                    continue;
                }
            } else {
                let (txt, _) = file_ops::decode_plaintext_bytes(&raw);
                (txt, FileMetadata::default())
            };

        let mut file_hit_count = 0usize;
        let path_str = path.to_string_lossy().into_owned();
        let file_name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&path_str)
            .to_string();

        if include_metadata {
            let tags_joined = metadata.tags.join(", ");
            let meta_fields: [(&str, &str); 3] = [
                ("Author", metadata.author.as_str()),
                ("Description", metadata.description.as_str()),
                ("Tags", tags_joined.as_str()),
            ];
            for (label, value) in meta_fields {
                if value.trim().is_empty() {
                    continue;
                }
                if !find_line_matches(value, query, case_sensitive, whole_word).is_empty() {
                    file_hit_count += 1;
                    if hits.len() < MAX_RETURNED_HITS {
                        hits.push(FolderSearchHit {
                            path: path_str.clone(),
                            file_name: file_name.clone(),
                            line: 1,
                            col: 0,
                            length: 0,
                            preview: value.replace('\n', " ").trim().to_string(),
                            match_source: Some(label.to_string()),
                        });
                    } else {
                        truncated = true;
                    }
                }
            }
        }

        let line_hits = find_line_matches(&text, query, case_sensitive, whole_word);
        file_hit_count += line_hits.len();
        for (line, col, length, preview) in line_hits {
            if hits.len() < MAX_RETURNED_HITS {
                hits.push(FolderSearchHit {
                    path: path_str.clone(),
                    file_name: file_name.clone(),
                    line,
                    col,
                    length,
                    preview,
                    match_source: None,
                });
            } else {
                truncated = true;
            }
        }

        if file_hit_count > 0 {
            matched_files += 1;
            total_matches += file_hit_count;
        }
    }

    Ok(FolderSearchResult {
        hits,
        total_matches,
        matched_files,
        skipped_locked,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::file_ops::save_file_blocking;
    use std::{env, fs};

    #[test]
    fn search_folder_finds_plaintext_and_master_sifr_and_skips_other_sifr() {
        let dir = env::temp_dir().join("sifreli_tauri_search_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        let txt = dir.join("alpha.txt");
        let sifr_master = dir.join("beta.sifr");
        let sifr_other = dir.join("gamma.sifr");

        save_file_blocking(
            txt.to_str().unwrap(),
            "Hello world\nSecret token here",
            false,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let beta_meta = FileMetadata {
            author: "Alice".into(),
            description: "Production vault".into(),
            tags: vec!["finance".into(), "quarterly".into()],
            ..Default::default()
        };
        save_file_blocking(
            sifr_master.to_str().unwrap(),
            "Another secret token inside",
            true,
            Some("master-pw"),
            None,
            Some(&beta_meta),
            None,
        )
        .unwrap();
        save_file_blocking(
            sifr_other.to_str().unwrap(),
            "Hidden secret token",
            true,
            Some("other-pw"),
            None,
            None,
            None,
        )
        .unwrap();

        let res = search_folder_blocking(
            dir.to_str().unwrap(),
            "secret",
            false,
            true,
            true,
            Some("master-pw"),
        )
        .unwrap();

        assert_eq!(res.matched_files, 2);
        assert_eq!(res.skipped_locked, 1);
        assert_eq!(res.hits.len(), 2);

        // Search by tag metadata
        let tag_res = search_folder_blocking(
            dir.to_str().unwrap(),
            "finance",
            false,
            true,
            true,
            Some("master-pw"),
        )
        .unwrap();
        assert_eq!(tag_res.matched_files, 1);
        assert_eq!(tag_res.hits.len(), 1);
        assert_eq!(tag_res.hits[0].match_source.as_deref(), Some("Tags"));

        // Search by author metadata
        let author_res = search_folder_blocking(
            dir.to_str().unwrap(),
            "alice",
            false,
            false,
            true,
            Some("master-pw"),
        )
        .unwrap();
        assert_eq!(author_res.matched_files, 1);
        assert_eq!(author_res.hits[0].match_source.as_deref(), Some("Author"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn search_folder_handles_utf16le_win1252_and_turkish_case_folding_offsets() {
        let dir = env::temp_dir().join("sifreli_tauri_search_unicode_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();

        // 1. UTF-16LE BOM file
        let u16_path = dir.join("u16.txt");
        let mut u16_bytes = vec![0xFFu8, 0xFEu8];
        for u in "Secret runbook\r\nLine 2".encode_utf16() {
            u16_bytes.extend_from_slice(&u.to_le_bytes());
        }
        fs::write(&u16_path, &u16_bytes).unwrap();

        // 2. Windows-1252 file ("café æøå")
        let cp_path = dir.join("cp1252.txt");
        fs::write(&cp_path, [b'c', b'a', b'f', 0xE9, b' ', 0xE6, 0xF8, 0xE5]).unwrap();

        // 3. Turkish İ case-folding offset test
        let tr_path = dir.join("turkish.txt");
        fs::write(&tr_path, "İstanbul İstanbul secret").unwrap();

        let res_secret = search_folder_blocking(
            dir.to_str().unwrap(),
            "secret",
            false,
            true,
            false,
            None,
        )
        .unwrap();
        assert_eq!(res_secret.matched_files, 2);
        let tr_hit = res_secret
            .hits
            .iter()
            .find(|h| h.file_name == "turkish.txt")
            .expect("turkish.txt hit");
        assert_eq!(tr_hit.col, "İstanbul İstanbul ".encode_utf16().count());
        assert_eq!(tr_hit.length, "secret".encode_utf16().count());

        let u16_hit = res_secret
            .hits
            .iter()
            .find(|h| h.file_name == "u16.txt")
            .expect("u16.txt hit");
        assert_eq!(u16_hit.line, 1);
        assert_eq!(u16_hit.col, 0);

        let res_cafe = search_folder_blocking(
            dir.to_str().unwrap(),
            "café",
            false,
            true,
            false,
            None,
        )
        .unwrap();
        assert_eq!(res_cafe.matched_files, 1);
        assert_eq!(res_cafe.hits[0].file_name, "cp1252.txt");

        let _ = fs::remove_dir_all(&dir);
    }
}
