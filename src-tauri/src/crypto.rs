//! Cryptography engine: AES-256-GCM + Argon2id
//! 100% compatible with the Python `.sifr` JSON envelope format.

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

pub const FILE_MAGIC: &str = "SIFRELI";
pub const FORMAT_VERSION: u32 = 1;
pub const KDF_NAME: &str = "Argon2id";
pub const CIPHER_NAME: &str = "AES-256-GCM";

pub const ARGON2_ITERATIONS: u32 = 3;
pub const ARGON2_LANES: u32 = 4;
pub const ARGON2_MEMORY_COST: u32 = 64 * 1024; // 64 MiB in KiB
pub const SALT_SIZE: usize = 16;
pub const NONCE_SIZE: usize = 12;
pub const KEY_SIZE: usize = 32;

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

#[derive(Debug, Serialize, Deserialize)]
struct SifrEnvelope {
    magic: String,
    version: u32,
    kdf: String,
    #[serde(default = "default_iterations")]
    iterations: u32,
    #[serde(default = "default_lanes")]
    lanes: u32,
    #[serde(default = "default_memory_cost")]
    memory_cost: u32,
    #[serde(default = "default_cipher")]
    cipher: String,
    salt: String,
    nonce: String,
    ciphertext: String,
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
fn default_cipher() -> String {
    CIPHER_NAME.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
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

pub fn derive_key(
    password: &str,
    salt: &[u8],
    iterations: u32,
    lanes: u32,
    memory_cost: u32,
) -> Result<Zeroizing<[u8; KEY_SIZE]>, CryptoError> {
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
    let mut salt = [0u8; SALT_SIZE];
    let mut nonce_bytes = [0u8; NONCE_SIZE];
    let mut rng = rand::thread_rng();
    rng.fill_bytes(&mut salt);
    rng.fill_bytes(&mut nonce_bytes);

    let key = derive_key(
        password,
        &salt,
        ARGON2_ITERATIONS,
        ARGON2_LANES,
        ARGON2_MEMORY_COST,
    )?;

    let cipher = Aes256Gcm::new_from_slice(&*key)
        .map_err(|e| CryptoError::Internal(format!("AES key init failed: {e}")))?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|e| CryptoError::Internal(format!("AES-GCM encrypt failed: {e}")))?;

    let envelope = SifrEnvelope {
        magic: FILE_MAGIC.to_string(),
        version: FORMAT_VERSION,
        kdf: KDF_NAME.to_string(),
        iterations: ARGON2_ITERATIONS,
        lanes: ARGON2_LANES,
        memory_cost: ARGON2_MEMORY_COST,
        cipher: CIPHER_NAME.to_string(),
        salt: BASE64.encode(salt),
        nonce: BASE64.encode(nonce_bytes),
        ciphertext: BASE64.encode(ciphertext),
    };

    serde_json::to_vec_pretty(&envelope)
        .map_err(|e| CryptoError::Internal(format!("JSON serialize failed: {e}")))
}

pub fn is_sifr_payload(raw_bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(raw_bytes) else {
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

pub fn decrypt_text(raw_bytes: &[u8], password: &str) -> Result<String, CryptoError> {
    let env: SifrEnvelope = serde_json::from_slice(raw_bytes)
        .map_err(|_| CryptoError::CorruptedFile("Invalid JSON structure.".into()))?;

    if env.magic != FILE_MAGIC {
        return Err(CryptoError::CorruptedFile(
            "Missing or invalid Sifreli file header.".into(),
        ));
    }
    if env.kdf != KDF_NAME {
        return Err(CryptoError::CorruptedFile(
            "Unsupported key derivation function.".into(),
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
        || env.iterations < 1
        || env.lanes < 1
        || env.memory_cost < 8
    {
        return Err(CryptoError::CorruptedFile(
            "Invalid salt, nonce, or KDF parameters.".into(),
        ));
    }

    let key = derive_key(password, &salt, env.iterations, env.lanes, env.memory_cost)?;
    let cipher = Aes256Gcm::new_from_slice(&*key)
        .map_err(|e| CryptoError::Internal(format!("AES key init failed: {e}")))?;
    let nonce = Nonce::from_slice(&nonce_bytes);

    let plaintext_bytes = cipher
        .decrypt(nonce, ciphertext.as_ref())
        .map_err(|_| CryptoError::WrongPassword)?;

    String::from_utf8(plaintext_bytes)
        .map_err(|_| CryptoError::CorruptedFile("Decrypted content is not valid UTF-8.".into()))
}

pub fn create_master_verifier(password: &str) -> Result<MasterVerifier, CryptoError> {
    let mut salt = [0u8; SALT_SIZE];
    rand::thread_rng().fill_bytes(&mut salt);
    let digest = derive_key(
        password,
        &salt,
        ARGON2_ITERATIONS,
        ARGON2_LANES,
        ARGON2_MEMORY_COST,
    )?;
    Ok(MasterVerifier {
        kdf: KDF_NAME.to_string(),
        salt: BASE64.encode(salt),
        hash: BASE64.encode(&*digest),
        iterations: ARGON2_ITERATIONS,
        lanes: ARGON2_LANES,
        memory_cost: ARGON2_MEMORY_COST,
    })
}

pub fn verify_master_password(password: &str, verifier: &MasterVerifier) -> bool {
    if verifier.kdf != KDF_NAME {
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
        assert_eq!(decrypt_text(&c1, pw).expect("decrypt c1"), msg);
        assert_eq!(decrypt_text(&c2, pw).expect("decrypt c2"), msg);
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
        let v = create_master_verifier("MyMaster!2026").expect("verifier");
        assert!(verify_master_password("MyMaster!2026", &v));
        assert!(!verify_master_password("wrong", &v));
    }

    #[test]
    fn decrypt_python_sifr_fixture_if_present() {
        let fixture = std::path::Path::new("py_compat_test.sifr");
        if fixture.is_file() {
            let raw = std::fs::read(fixture).expect("read fixture");
            assert!(is_sifr_payload(&raw));
            let text = decrypt_text(&raw, "PythonRust2026!").expect("decrypt python fixture");
            assert_eq!(text, "Cross-compat Python -> Rust æøå 🔒");
        }
    }
}
