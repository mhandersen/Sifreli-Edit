//! Cryptography engine: AES-256-GCM + Argon2id
//! 100% compatible with the Python `.sifr` JSON envelope format.

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

pub const FILE_MAGIC: &str = "SIFRELI";
pub const FORMAT_VERSION: u32 = 2;
pub const KDF_NAME: &str = "Argon2id";
pub const CIPHER_NAME: &str = "AES-256-GCM";

pub const ARGON2_ITERATIONS: u32 = 3;
pub const ARGON2_LANES: u32 = 4;
pub const ARGON2_MEMORY_COST: u32 = 64 * 1024; // 64 MiB in KiB
pub const MAX_ARGON2_MEMORY_COST: u32 = 512 * 1024; // 512 MiB hard ceiling (DoS guard)
pub const MAX_ARGON2_ITERATIONS: u32 = 20;
pub const MAX_ARGON2_LANES: u32 = 16;
pub const SALT_SIZE: usize = 16;
pub const NONCE_SIZE: usize = 12;
pub const KEY_SIZE: usize = 32;
pub const GCM_TAG_SIZE: usize = 16;

const MAX_B64_SALT_LEN: usize = 32;
const MAX_B64_NONCE_LEN: usize = 24;
const MAX_B64_HASH_LEN: usize = 64;

const AAD_PREFIX: &str = "sifreli";

fn build_body_aad(kdf: &str, cipher: &str, params: KdfParams, has_meta: bool) -> Vec<u8> {
    format!(
        "{AAD_PREFIX}:v{FORMAT_VERSION}:body:{kdf}:{cipher}:{}:{}:{}:meta={}",
        params.iterations,
        params.lanes,
        params.memory_cost,
        if has_meta { 1 } else { 0 }
    )
    .into_bytes()
}

fn build_meta_aad(kdf: &str, cipher: &str, params: KdfParams) -> Vec<u8> {
    format!(
        "{AAD_PREFIX}:v{FORMAT_VERSION}:meta:{kdf}:{cipher}:{}:{}:{}",
        params.iterations, params.lanes, params.memory_cost
    )
    .into_bytes()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KdfParams {
    pub memory_cost: u32,
    pub iterations: u32,
    pub lanes: u32,
}

impl Default for KdfParams {
    fn default() -> Self {
        Self {
            memory_cost: ARGON2_MEMORY_COST,
            iterations: ARGON2_ITERATIONS,
            lanes: ARGON2_LANES,
        }
    }
}

pub fn kdf_params_for_preset(preset: Option<&str>) -> KdfParams {
    match preset.unwrap_or("standard").to_ascii_lowercase().as_str() {
        "high" => KdfParams {
            memory_cost: 128 * 1024, // 128 MiB
            iterations: 4,
            lanes: 4,
        },
        "paranoid" => KdfParams {
            memory_cost: 256 * 1024, // 256 MiB
            iterations: 6,
            lanes: 4,
        },
        _ => KdfParams::default(), // Standard: 64 MiB, 3 iterations, 4 lanes
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CryptoError {
    WrongPassword,
    CorruptedFile(String),
    Internal(String),
}

impl std::fmt::Display for CryptoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CryptoError::WrongPassword => write!(f, "Wrong password or tampered file."),
            CryptoError::CorruptedFile(msg) => write!(f, "Corrupted file: {msg}"),
            CryptoError::Internal(msg) => write!(f, "Crypto error: {msg}"),
        }
    }
}

impl std::error::Error for CryptoError {}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileMetadata {
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub word_wrap: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub read_only: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub archived: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_path: Option<String>,
}

fn is_false(b: &bool) -> bool {
    !*b
}

impl FileMetadata {
    pub fn is_empty(&self) -> bool {
        self.author.trim().is_empty()
            && self.description.trim().is_empty()
            && self.tags.iter().all(|t| t.trim().is_empty())
            && !self.word_wrap
            && !self.read_only
            && !self.archived
            && self.archived_at.is_none()
            && self.original_path.is_none()
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SifrEnvelope {
    magic: String,
    version: u32,
    kdf: String,
    iterations: u32,
    lanes: u32,
    memory_cost: u32,
    cipher: String,
    salt: String,
    nonce: String,
    ciphertext: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    meta_nonce: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    meta_ciphertext: Option<String>,
}

fn default_iterations() -> u32 {
    ARGON2_ITERATIONS
}
fn default_lanes() -> u32 {
    ARGON2_LANES
}
fn default_memory_cost() -> u32 {
    ARGON2_MEMORY_COST
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MasterVerifier {
    pub kdf: String,
    pub salt: String,
    pub hash: String,
    #[serde(default = "default_iterations")]
    pub iterations: u32,
    #[serde(default = "default_lanes")]
    pub lanes: u32,
    #[serde(default = "default_memory_cost")]
    pub memory_cost: u32,
}

impl MasterVerifier {
    /// Returns a copy with `salt` and `hash` redacted so raw verifier material
    /// never crosses the Tauri IPC boundary into the WebView2 JS heap.
    pub fn redacted_for_ipc(&self) -> Self {
        Self {
            kdf: self.kdf.clone(),
            salt: "[DPAPI]".to_string(),
            hash: "[DPAPI]".to_string(),
            iterations: self.iterations,
            lanes: self.lanes,
            memory_cost: self.memory_cost,
        }
    }
}

pub fn derive_key(
    password: &str,
    salt: &[u8],
    iterations: u32,
    lanes: u32,
    memory_cost: u32,
) -> Result<Zeroizing<[u8; KEY_SIZE]>, CryptoError> {
    if iterations < 1
        || lanes < 1
        || memory_cost < 8
        || iterations > MAX_ARGON2_ITERATIONS
        || lanes > MAX_ARGON2_LANES
        || memory_cost > MAX_ARGON2_MEMORY_COST
    {
        return Err(CryptoError::CorruptedFile(
            "KDF parameters out of safe bounds.".into(),
        ));
    }
    let params = Params::new(memory_cost, iterations, lanes, Some(KEY_SIZE))
        .map_err(|e| CryptoError::CorruptedFile(format!("Invalid Argon2id params: {e}")))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; KEY_SIZE]);
    argon2
        .hash_password_into(password.as_bytes(), salt, &mut *key)
        .map_err(|e| CryptoError::Internal(format!("Argon2id failed: {e}")))?;
    Ok(key)
}

pub fn encrypt_text(plaintext: &str, password: &str) -> Result<Vec<u8>, CryptoError> {
    encrypt_file(plaintext, None, password)
}

pub fn encrypt_file(
    plaintext: &str,
    metadata: Option<&FileMetadata>,
    password: &str,
) -> Result<Vec<u8>, CryptoError> {
    encrypt_file_with_params(plaintext, metadata, password, KdfParams::default())
}

pub fn encrypt_file_with_params(
    plaintext: &str,
    metadata: Option<&FileMetadata>,
    password: &str,
    kdf: KdfParams,
) -> Result<Vec<u8>, CryptoError> {
    if password.is_empty() {
        return Err(CryptoError::Internal(
            "Encryption password cannot be empty.".into(),
        ));
    }
    let mut salt = [0u8; SALT_SIZE];
    let mut nonce_bytes = [0u8; NONCE_SIZE];
    let mut rng = rand::thread_rng();
    rng.fill_bytes(&mut salt);
    rng.fill_bytes(&mut nonce_bytes);

    let key = derive_key(password, &salt, kdf.iterations, kdf.lanes, kdf.memory_cost)?;

    let has_meta = matches!(metadata, Some(m) if !m.is_empty());
    let body_aad = build_body_aad(KDF_NAME, CIPHER_NAME, kdf, has_meta);
    let meta_aad = build_meta_aad(KDF_NAME, CIPHER_NAME, kdf);

    let cipher = Aes256Gcm::new_from_slice(&*key)
        .map_err(|e| CryptoError::Internal(format!("AES key init failed: {e}")))?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext.as_bytes(),
                aad: &body_aad,
            },
        )
        .map_err(|e| CryptoError::Internal(format!("AES-GCM encrypt failed: {e}")))?;

    let (meta_nonce, meta_ciphertext) = match metadata {
        Some(meta) if !meta.is_empty() => {
            let mut m_nonce_bytes = [0u8; NONCE_SIZE];
            loop {
                rng.fill_bytes(&mut m_nonce_bytes);
                if m_nonce_bytes != nonce_bytes {
                    break;
                }
            }
            let meta_json = Zeroizing::new(serde_json::to_vec(meta).map_err(|e| {
                CryptoError::Internal(format!("Metadata JSON serialize failed: {e}"))
            })?);
            let m_nonce = Nonce::from_slice(&m_nonce_bytes);
            let m_ct = cipher
                .encrypt(
                    m_nonce,
                    Payload {
                        msg: meta_json.as_ref(),
                        aad: &meta_aad,
                    },
                )
                .map_err(|e| {
                    CryptoError::Internal(format!("Metadata AES-GCM encrypt failed: {e}"))
                })?;
            (Some(BASE64.encode(m_nonce_bytes)), Some(BASE64.encode(m_ct)))
        }
        _ => (None, None),
    };

    let envelope = SifrEnvelope {
        magic: FILE_MAGIC.to_string(),
        version: FORMAT_VERSION,
        kdf: KDF_NAME.to_string(),
        iterations: kdf.iterations,
        lanes: kdf.lanes,
        memory_cost: kdf.memory_cost,
        cipher: CIPHER_NAME.to_string(),
        salt: BASE64.encode(salt),
        nonce: BASE64.encode(nonce_bytes),
        ciphertext: BASE64.encode(ciphertext),
        meta_nonce,
        meta_ciphertext,
    };

    serde_json::to_vec_pretty(&envelope)
        .map_err(|e| CryptoError::Internal(format!("JSON serialize failed: {e}")))
}

pub fn is_sifr_payload(raw_bytes: &[u8]) -> bool {
    // Fast pre-check so large plaintext files never allocate a JSON AST
    let trimmed = raw_bytes
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .map(|i| &raw_bytes[i..])
        .unwrap_or(&[]);
    if !trimmed.starts_with(b"{") {
        return false;
    }
    let prefix_len = trimmed.len().min(512);
    let Ok(prefix) = std::str::from_utf8(&trimmed[..prefix_len]) else {
        return false;
    };
    if !prefix.contains(FILE_MAGIC) {
        return false;
    }
    let Ok(text) = std::str::from_utf8(trimmed) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(text) else {
        return false;
    };
    let Some(obj) = val.as_object() else {
        return false;
    };
    obj.get("magic").and_then(|v| v.as_str()) == Some(FILE_MAGIC)
        && obj.contains_key("salt")
        && obj.contains_key("nonce")
        && obj.contains_key("ciphertext")
}

pub fn extract_kdf_params(raw_bytes: &[u8]) -> Option<KdfParams> {
    let env: SifrEnvelope = serde_json::from_slice(raw_bytes).ok()?;
    if env.magic != FILE_MAGIC
        || env.memory_cost < 8
        || env.memory_cost > MAX_ARGON2_MEMORY_COST
        || env.iterations < 1
        || env.iterations > MAX_ARGON2_ITERATIONS
        || env.lanes < 1
        || env.lanes > MAX_ARGON2_LANES
    {
        return None;
    }
    Some(KdfParams {
        memory_cost: env.memory_cost,
        iterations: env.iterations,
        lanes: env.lanes,
    })
}

pub fn decrypt_text(raw_bytes: &[u8], password: &str) -> Result<Zeroizing<String>, CryptoError> {
    decrypt_file(raw_bytes, password).map(|(text, _)| text)
}

struct ParsedEnvelope {
    env: SifrEnvelope,
    salt: Vec<u8>,
    nonce_bytes: Vec<u8>,
    ciphertext: Vec<u8>,
    meta: Option<(Vec<u8>, Vec<u8>)>,
}

fn parse_and_validate_envelope(raw_bytes: &[u8]) -> Result<ParsedEnvelope, CryptoError> {
    let env: SifrEnvelope = serde_json::from_slice(raw_bytes)
        .map_err(|_| CryptoError::CorruptedFile("Invalid JSON structure.".into()))?;

    if env.magic != FILE_MAGIC {
        return Err(CryptoError::CorruptedFile(
            "Missing or invalid Sifreli file header.".into(),
        ));
    }
    if env.version != FORMAT_VERSION {
        return Err(CryptoError::CorruptedFile(format!(
            "Unsupported Sifreli file format version: {}.",
            env.version
        )));
    }
    if env.kdf != KDF_NAME {
        return Err(CryptoError::CorruptedFile(
            "Unsupported key derivation function.".into(),
        ));
    }
    if env.cipher != CIPHER_NAME {
        return Err(CryptoError::CorruptedFile(
            "Unsupported encryption cipher.".into(),
        ));
    }
    if env.memory_cost > MAX_ARGON2_MEMORY_COST
        || env.iterations > MAX_ARGON2_ITERATIONS
        || env.lanes > MAX_ARGON2_LANES
    {
        return Err(CryptoError::CorruptedFile(
            "KDF parameters exceed safe limits.".into(),
        ));
    }
    if env.meta_nonce.is_some() != env.meta_ciphertext.is_some() {
        return Err(CryptoError::CorruptedFile(
            "Incomplete encrypted metadata fields.".into(),
        ));
    }
    if env.salt.len() > MAX_B64_SALT_LEN || env.nonce.len() > MAX_B64_NONCE_LEN {
        return Err(CryptoError::CorruptedFile(
            "Oversized salt or nonce field.".into(),
        ));
    }

    let salt = BASE64
        .decode(&env.salt)
        .map_err(|_| CryptoError::CorruptedFile("Invalid salt base64.".into()))?;
    let nonce_bytes = BASE64
        .decode(&env.nonce)
        .map_err(|_| CryptoError::CorruptedFile("Invalid nonce base64.".into()))?;
    let ciphertext = BASE64
        .decode(&env.ciphertext)
        .map_err(|_| CryptoError::CorruptedFile("Invalid ciphertext base64.".into()))?;

    if salt.len() != SALT_SIZE
        || nonce_bytes.len() != NONCE_SIZE
        || ciphertext.len() < GCM_TAG_SIZE
        || env.iterations < 1
        || env.lanes < 1
        || env.memory_cost < 8
    {
        return Err(CryptoError::CorruptedFile(
            "Invalid salt, nonce, ciphertext, or KDF parameters.".into(),
        ));
    }

    let meta = match (env.meta_nonce.as_deref(), env.meta_ciphertext.as_deref()) {
        (Some(mn_b64), Some(mc_b64)) => {
            if mn_b64.len() > MAX_B64_NONCE_LEN {
                return Err(CryptoError::CorruptedFile(
                    "Oversized metadata nonce field.".into(),
                ));
            }
            let mn_bytes = BASE64
                .decode(mn_b64)
                .map_err(|_| CryptoError::CorruptedFile("Invalid metadata nonce base64.".into()))?;
            let mc_bytes = BASE64
                .decode(mc_b64)
                .map_err(|_| CryptoError::CorruptedFile("Invalid metadata ciphertext base64.".into()))?;
            if mn_bytes.len() != NONCE_SIZE {
                return Err(CryptoError::CorruptedFile("Invalid metadata nonce size.".into()));
            }
            if mn_bytes == nonce_bytes {
                return Err(CryptoError::CorruptedFile(
                    "Metadata nonce must not equal body nonce.".into(),
                ));
            }
            if mc_bytes.len() < GCM_TAG_SIZE {
                return Err(CryptoError::CorruptedFile(
                    "Metadata ciphertext is truncated.".into(),
                ));
            }
            Some((mn_bytes, mc_bytes))
        }
        _ => None,
    };

    Ok(ParsedEnvelope {
        env,
        salt,
        nonce_bytes,
        ciphertext,
        meta,
    })
}

pub fn decrypt_file(
    raw_bytes: &[u8],
    password: &str,
) -> Result<(Zeroizing<String>, FileMetadata), CryptoError> {
    let parsed = parse_and_validate_envelope(raw_bytes)?;
    let env = &parsed.env;
    let has_meta = parsed.meta.is_some();
    let kdf_params = KdfParams {
        memory_cost: env.memory_cost,
        iterations: env.iterations,
        lanes: env.lanes,
    };
    let body_aad = build_body_aad(&env.kdf, &env.cipher, kdf_params, has_meta);
    let meta_aad = build_meta_aad(&env.kdf, &env.cipher, kdf_params);

    let key = derive_key(password, &parsed.salt, env.iterations, env.lanes, env.memory_cost)?;
    let cipher = Aes256Gcm::new_from_slice(&*key)
        .map_err(|e| CryptoError::Internal(format!("AES key init failed: {e}")))?;
    let nonce = Nonce::from_slice(&parsed.nonce_bytes);

    let raw_plain = cipher
        .decrypt(
            nonce,
            Payload {
                msg: parsed.ciphertext.as_ref(),
                aad: &body_aad,
            },
        )
        .map_err(|_| CryptoError::WrongPassword)?;

    // Move Vec<u8> directly into Zeroizing<String> without intermediate copies;
    // on invalid UTF-8, wrap the rejected bytes in Zeroizing so they are wiped immediately.
    let text = match String::from_utf8(raw_plain) {
        Ok(s) => Zeroizing::new(s),
        Err(e) => {
            let _wipe = Zeroizing::new(e.into_bytes());
            return Err(CryptoError::CorruptedFile(
                "Decrypted content is not valid UTF-8.".into(),
            ));
        }
    };

    let metadata = match parsed.meta.as_ref() {
        Some((mn_bytes, mc_bytes)) => {
            let m_nonce = Nonce::from_slice(mn_bytes);
            let m_plain = Zeroizing::new(
                cipher
                    .decrypt(
                        m_nonce,
                        Payload {
                            msg: mc_bytes.as_ref(),
                            aad: &meta_aad,
                        },
                    )
                    .map_err(|_| CryptoError::WrongPassword)?,
            );
            serde_json::from_slice::<FileMetadata>(&m_plain)
                .map_err(|_| CryptoError::CorruptedFile("Invalid encrypted metadata JSON.".into()))?
        }
        None => FileMetadata::default(),
    };

    Ok((text, metadata))
}

/// Decrypts and authenticates only the `FileMetadata` of a `.sifr` file without
/// allocating or leaving the potentially large body plaintext in heap memory.
pub fn decrypt_metadata_only(
    raw_bytes: &[u8],
    password: &str,
) -> Result<FileMetadata, CryptoError> {
    let parsed = parse_and_validate_envelope(raw_bytes)?;
    let env = &parsed.env;
    let has_meta = parsed.meta.is_some();
    let kdf_params = KdfParams {
        memory_cost: env.memory_cost,
        iterations: env.iterations,
        lanes: env.lanes,
    };

    let key = derive_key(password, &parsed.salt, env.iterations, env.lanes, env.memory_cost)?;
    let cipher = Aes256Gcm::new_from_slice(&*key)
        .map_err(|e| CryptoError::Internal(format!("AES key init failed: {e}")))?;

    if let Some((mn_bytes, mc_bytes)) = parsed.meta.as_ref() {
        let meta_aad = build_meta_aad(&env.kdf, &env.cipher, kdf_params);
        let m_nonce = Nonce::from_slice(mn_bytes);
        let m_plain = Zeroizing::new(
            cipher
                .decrypt(
                    m_nonce,
                    Payload {
                        msg: mc_bytes.as_ref(),
                        aad: &meta_aad,
                    },
                )
                .map_err(|_| CryptoError::WrongPassword)?,
        );
        return serde_json::from_slice::<FileMetadata>(&m_plain)
            .map_err(|_| CryptoError::CorruptedFile("Invalid encrypted metadata JSON.".into()));
    }

    // No metadata attached: verify password against body ciphertext into a Zeroizing buffer
    let body_aad = build_body_aad(&env.kdf, &env.cipher, kdf_params, has_meta);
    let nonce = Nonce::from_slice(&parsed.nonce_bytes);
    let _verified = Zeroizing::new(
        cipher
            .decrypt(
                nonce,
                Payload {
                    msg: parsed.ciphertext.as_ref(),
                    aad: &body_aad,
                },
            )
            .map_err(|_| CryptoError::WrongPassword)?,
    );
    Ok(FileMetadata::default())
}

pub fn create_master_verifier(password: &str) -> Result<MasterVerifier, CryptoError> {
    create_master_verifier_with_params(password, KdfParams::default())
}

pub fn create_master_verifier_with_params(
    password: &str,
    kdf: KdfParams,
) -> Result<MasterVerifier, CryptoError> {
    if password.is_empty() {
        return Err(CryptoError::Internal(
            "Master Password cannot be empty.".into(),
        ));
    }
    let mut salt = [0u8; SALT_SIZE];
    rand::thread_rng().fill_bytes(&mut salt);
    let digest = derive_key(password, &salt, kdf.iterations, kdf.lanes, kdf.memory_cost)?;
    Ok(MasterVerifier {
        kdf: KDF_NAME.to_string(),
        salt: BASE64.encode(salt),
        hash: BASE64.encode(*digest),
        iterations: kdf.iterations,
        lanes: kdf.lanes,
        memory_cost: kdf.memory_cost,
    })
}

pub fn verify_master_password(password: &str, verifier: &MasterVerifier) -> bool {
    if verifier.kdf != KDF_NAME
        || verifier.salt.len() > MAX_B64_SALT_LEN
        || verifier.hash.len() > MAX_B64_HASH_LEN
    {
        return false;
    }
    let Ok(salt) = BASE64.decode(&verifier.salt) else {
        return false;
    };
    let Ok(expected) = BASE64.decode(&verifier.hash) else {
        return false;
    };
    if salt.len() != SALT_SIZE || expected.len() != KEY_SIZE {
        return false;
    }
    let Ok(candidate) = derive_key(
        password,
        &salt,
        verifier.iterations,
        verifier.lanes,
        verifier.memory_cost,
    ) else {
        return false;
    };
    candidate.as_slice().ct_eq(expected.as_slice()).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_encrypt_decrypt() {
        let msg = "Hello Sifreli Edit — æøå 🔒";
        let pw = "CorrectHorseBattery99!";
        let c1 = encrypt_text(msg, pw).expect("encrypt c1");
        let c2 = encrypt_text(msg, pw).expect("encrypt c2");
        assert_ne!(c1, c2, "fresh salt & nonce must differ");
        assert!(is_sifr_payload(&c1));
        assert_eq!(decrypt_text(&c1, pw).expect("decrypt c1").as_str(), msg);
        assert_eq!(decrypt_text(&c2, pw).expect("decrypt c2").as_str(), msg);
    }

    #[test]
    fn round_trip_encrypt_decrypt_with_metadata() {
        let meta = FileMetadata {
            author: "Michael Holm Andersen".into(),
            description: "Server credentials and recovery notes".into(),
            tags: vec!["work".into(), "servers".into(), "2026".into()],
            word_wrap: true,
            read_only: true,
            archived: true,
            archived_at: Some(1_735_000_000),
            original_path: Some(r"C:\Work\creds.sifr".into()),
        };
        let raw = encrypt_file("Body text here", Some(&meta), "SecretPw!2026").expect("encrypt");
        let raw_str = String::from_utf8_lossy(&raw);
        assert!(!raw_str.contains("Michael"), "metadata must be encrypted");
        assert!(!raw_str.contains("servers"), "tags must be encrypted");

        let (text, decoded_meta) = decrypt_file(&raw, "SecretPw!2026").expect("decrypt");
        assert_eq!(text.as_str(), "Body text here");
        assert_eq!(decoded_meta, meta);
        assert_eq!(
            decrypt_metadata_only(&raw, "SecretPw!2026").expect("meta only"),
            meta
        );
    }

    #[test]
    fn kdf_presets_embed_expected_params_and_round_trip() {
        let high = kdf_params_for_preset(Some("high"));
        assert_eq!(high.memory_cost, 128 * 1024);
        assert_eq!(high.iterations, 4);
        assert_eq!(high.lanes, 4);

        let paranoid = kdf_params_for_preset(Some("paranoid"));
        assert_eq!(paranoid.memory_cost, 256 * 1024);
        assert_eq!(paranoid.iterations, 6);
        assert_eq!(paranoid.lanes, 4);

        // Unknown preset falls back to Standard
        let def = kdf_params_for_preset(Some("unknown"));
        assert_eq!(def, KdfParams::default());

        let raw = encrypt_file_with_params("High tier secret", None, "pw", high).unwrap();
        let env: SifrEnvelope = serde_json::from_slice(&raw).unwrap();
        assert_eq!(env.memory_cost, 128 * 1024);
        assert_eq!(env.iterations, 4);
        assert_eq!(decrypt_text(&raw, "pw").unwrap().as_str(), "High tier secret");
    }

    #[test]
    fn wrong_password_and_tamper_rejected() {
        let mut raw = encrypt_text("top secret", "good-pw").expect("encrypt");
        assert_eq!(decrypt_text(&raw, "bad-pw"), Err(CryptoError::WrongPassword));

        // Corrupt JSON structure
        raw.truncate(10);
        assert!(matches!(
            decrypt_text(&raw, "good-pw"),
            Err(CryptoError::CorruptedFile(_))
        ));
    }

    #[test]
    fn master_verifier_round_trip() {
        let high = kdf_params_for_preset(Some("high"));
        let v = create_master_verifier_with_params("MyMaster!2026", high).expect("verifier");
        assert_eq!(v.memory_cost, 128 * 1024);
        assert_eq!(v.iterations, 4);
        assert!(verify_master_password("MyMaster!2026", &v));
        assert!(!verify_master_password("wrong", &v));

        // Redacted IPC copy must never validate or leak salt/hash
        let redacted = v.redacted_for_ipc();
        assert_eq!(redacted.salt, "[DPAPI]");
        assert_eq!(redacted.hash, "[DPAPI]");
        assert!(!verify_master_password("MyMaster!2026", &redacted));

        // Unknown extra JSON fields on MasterVerifier must be rejected
        let mut raw_val = serde_json::to_value(&v).unwrap();
        raw_val["extra_injected"] = serde_json::json!(true);
        assert!(serde_json::from_value::<MasterVerifier>(raw_val).is_err());
    }

    #[test]
    fn rejects_oversized_base64_header_fields() {
        let raw = encrypt_text("safe text", "pw").unwrap();
        let mut val: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        val["salt"] = serde_json::json!("A".repeat(128));
        let bad_salt = serde_json::to_vec(&val).unwrap();
        assert!(matches!(
            decrypt_file(&bad_salt, "pw"),
            Err(CryptoError::CorruptedFile(_))
        ));

        let mut val2: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        val2["nonce"] = serde_json::json!("A".repeat(128));
        let bad_nonce = serde_json::to_vec(&val2).unwrap();
        assert!(matches!(
            decrypt_file(&bad_nonce, "pw"),
            Err(CryptoError::CorruptedFile(_))
        ));
    }

    #[test]
    fn rejects_oversized_kdf_params() {
        let raw = encrypt_text("safe text", "pw").unwrap();
        let mut val: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        val["memory_cost"] = serde_json::json!(4 * 1024 * 1024); // 4 GiB DoS attempt
        let malicious = serde_json::to_vec(&val).unwrap();
        assert!(matches!(
            decrypt_file(&malicious, "pw"),
            Err(CryptoError::CorruptedFile(_))
        ));

        let mut val2: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        val2["iterations"] = serde_json::json!(500);
        let malicious2 = serde_json::to_vec(&val2).unwrap();
        assert!(matches!(
            decrypt_file(&malicious2, "pw"),
            Err(CryptoError::CorruptedFile(_))
        ));
    }

    #[test]
    fn rejects_metadata_strip_and_ciphertext_swap() {
        let meta = FileMetadata {
            author: "MHA".into(),
            description: "Archived secret".into(),
            tags: vec!["top".into()],
            word_wrap: false,
            read_only: false,
            archived: true,
            archived_at: Some(1_735_000_000),
            original_path: Some(r"C:\Work\a.sifr".into()),
        };
        let raw = encrypt_file("Body content", Some(&meta), "StrongPw!").unwrap();

        // 1. Strip metadata fields -> AAD mismatch must fail decryption
        let mut stripped: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        stripped.as_object_mut().unwrap().remove("meta_nonce");
        stripped.as_object_mut().unwrap().remove("meta_ciphertext");
        let stripped_bytes = serde_json::to_vec(&stripped).unwrap();
        assert_eq!(
            decrypt_file(&stripped_bytes, "StrongPw!"),
            Err(CryptoError::WrongPassword)
        );

        // 2. Swap body ciphertext/nonce with metadata ciphertext/nonce -> AAD mismatch must fail
        let mut swapped: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        let bn = swapped["nonce"].clone();
        let bc = swapped["ciphertext"].clone();
        swapped["nonce"] = swapped["meta_nonce"].clone();
        swapped["ciphertext"] = swapped["meta_ciphertext"].clone();
        swapped["meta_nonce"] = bn;
        swapped["meta_ciphertext"] = bc;
        let swapped_bytes = serde_json::to_vec(&swapped).unwrap();
        assert_eq!(
            decrypt_file(&swapped_bytes, "StrongPw!"),
            Err(CryptoError::WrongPassword)
        );

        // 3. Inject unknown extra JSON field -> deny_unknown_fields must reject envelope
        let mut extra_field: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        extra_field["injected_unauthenticated"] = serde_json::json!("evil");
        let extra_bytes = serde_json::to_vec(&extra_field).unwrap();
        assert!(matches!(
            decrypt_file(&extra_bytes, "StrongPw!"),
            Err(CryptoError::CorruptedFile(_))
        ));

        // 4. Duplicate nonce across body and metadata -> must reject before decryption
        let mut dup_nonce: serde_json::Value = serde_json::from_slice(&raw).unwrap();
        dup_nonce["meta_nonce"] = dup_nonce["nonce"].clone();
        let dup_bytes = serde_json::to_vec(&dup_nonce).unwrap();
        assert!(matches!(
            decrypt_file(&dup_bytes, "StrongPw!"),
            Err(CryptoError::CorruptedFile(_))
        ));
        assert!(matches!(
            decrypt_metadata_only(&dup_bytes, "StrongPw!"),
            Err(CryptoError::CorruptedFile(_))
        ));
    }
}
