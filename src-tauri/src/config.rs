use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, ServerConfig, SignatureScheme};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::BufReader;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct AppSettings {
    pub last_vault_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceIdentity {
    pub device_id: String,
    pub device_name: String,
    pub cert_pem: String,
    pub key_pem: String,
    pub cert_fingerprint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceInfo {
    pub device_id: String,
    pub device_name: String,
    pub cert_fingerprint: String,
    pub cert_fp_short: String,
    pub listen_port: u16,
    #[serde(default)]
    pub local_ip: Option<String>,
    #[serde(default)]
    pub local_addr: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PairedPeer {
    pub device_id: String,
    pub device_name: String,
    pub cert_fingerprint: String,
    pub last_seen: u64,
    #[serde(default)]
    pub last_known_addr: Option<String>,
}

/// Detect the device's real local LAN IPv4 address using a non-blocking UDP socket
/// connect (no packets are sent over the wire). Never returns 0.0.0.0 or 127.0.0.1.
pub fn get_local_ipv4() -> Option<String> {
    let probes = ["8.8.8.8:80", "1.1.1.1:80", "192.168.1.1:80", "10.0.0.1:80"];
    for target in probes {
        if let Ok(socket) = std::net::UdpSocket::bind("0.0.0.0:0") {
            let _ = socket.set_nonblocking(true);
            if socket.connect(target).is_ok() {
                if let Ok(std::net::SocketAddr::V4(v4)) = socket.local_addr() {
                    let ip = v4.ip();
                    if !ip.is_unspecified() && !ip.is_loopback() && !ip.is_link_local() {
                        return Some(ip.to_string());
                    }
                }
            }
        }
    }
    None
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn load_settings(app_data_dir: &Path) -> AppSettings {
    let path = app_data_dir.join("settings.json");
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => AppSettings::default(),
    }
}

pub fn save_settings(app_data_dir: &Path, settings: &AppSettings) -> Result<(), String> {
    fs::create_dir_all(app_data_dir).map_err(|e| format!("Failed to create app_data_dir: {e}"))?;
    let path = app_data_dir.join("settings.json");
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Failed to write settings.json: {e}"))
}

pub fn generate_device_identity(device_name_override: Option<String>) -> Result<DeviceIdentity, String> {
    let device_id = Uuid::new_v4().to_string();
    let device_name = device_name_override.unwrap_or_else(|| {
        let host = hostname::get()
            .ok()
            .and_then(|s| s.into_string().ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("localhost"));
        match host {
            Some(name) => name,
            None => {
                #[cfg(target_os = "android")]
                {
                    format!("Android-{}", &device_id[..4].to_uppercase())
                }
                #[cfg(not(target_os = "android"))]
                {
                    format!("LocalNotes-{}", &device_id[..6])
                }
            }
        }
    });

    let certified = rcgen::generate_simple_self_signed(vec![
        "localhost".to_string(),
        "localnotes.local".to_string(),
        "127.0.0.1".to_string(),
    ])
    .map_err(|e| format!("Failed to generate TLS certificate: {e}"))?;

    let cert_fingerprint = sha256_hex(certified.cert.der().as_ref());
    let cert_pem = certified.cert.pem();
    let key_pem = certified.key_pair.serialize_pem();

    Ok(DeviceIdentity {
        device_id,
        device_name,
        cert_pem,
        key_pem,
        cert_fingerprint,
    })
}

pub fn load_or_create_identity(app_data_dir: &Path) -> Result<DeviceIdentity, String> {
    fs::create_dir_all(app_data_dir).map_err(|e| format!("Failed to create app_data_dir: {e}"))?;
    let path = app_data_dir.join("identity.json");
    if path.exists() {
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(id) = serde_json::from_str::<DeviceIdentity>(&raw) {
                if !id.device_id.is_empty() && !id.cert_pem.is_empty() && !id.key_pem.is_empty() {
                    return Ok(id);
                }
            }
        }
    }

    let identity = generate_device_identity(None)?;
    let json = serde_json::to_string_pretty(&identity)
        .map_err(|e| format!("Failed to serialize identity: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Failed to write identity.json: {e}"))?;
    Ok(identity)
}

pub fn short_fingerprint(fp: &str) -> String {
    fp.chars().take(16).collect()
}

pub fn load_paired_peers(app_data_dir: &Path) -> Vec<PairedPeer> {
    let path = app_data_dir.join("peers.json");
    match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str(&raw).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

pub fn save_paired_peers(app_data_dir: &Path, peers: &[PairedPeer]) -> Result<(), String> {
    fs::create_dir_all(app_data_dir).map_err(|e| format!("Failed to create app_data_dir: {e}"))?;
    let path = app_data_dir.join("peers.json");
    let json = serde_json::to_string_pretty(peers)
        .map_err(|e| format!("Failed to serialize peers.json: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Failed to write peers.json: {e}"))
}

pub fn upsert_paired_peer(app_data_dir: &Path, mut peer: PairedPeer) -> Result<Vec<PairedPeer>, String> {
    let mut peers = load_paired_peers(app_data_dir);
    if let Some(existing) = peers.iter_mut().find(|p| p.device_id == peer.device_id) {
        if peer.last_known_addr.is_none() {
            peer.last_known_addr = existing.last_known_addr.clone();
        }
        *existing = peer;
    } else {
        peers.push(peer);
    }
    save_paired_peers(app_data_dir, &peers)?;
    Ok(peers)
}

pub fn remove_paired_peer_from_disk(
    app_data_dir: &Path,
    device_id: &str,
) -> Result<Vec<PairedPeer>, String> {
    let mut peers = load_paired_peers(app_data_dir);
    peers.retain(|p| p.device_id != device_id);
    save_paired_peers(app_data_dir, &peers)?;
    Ok(peers)
}

pub fn find_paired_peer(app_data_dir: &Path, device_id: &str) -> Option<PairedPeer> {
    load_paired_peers(app_data_dir)
        .into_iter()
        .find(|p| p.device_id == device_id)
}

pub fn build_server_config(identity: &DeviceIdentity) -> Result<Arc<ServerConfig>, String> {
    let certs: Vec<CertificateDer<'static>> =
        rustls_pemfile::certs(&mut BufReader::new(identity.cert_pem.as_bytes()))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to parse server cert PEM: {e}"))?;

    let key: PrivateKeyDer<'static> =
        rustls_pemfile::private_key(&mut BufReader::new(identity.key_pem.as_bytes()))
            .map_err(|e| format!("Failed to parse server key PEM: {e}"))?
            .ok_or_else(|| "No private key found in identity.key_pem".to_string())?;

    let config = ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .map_err(|e| format!("Failed to build TLS ServerConfig: {e}"))?;

    Ok(Arc::new(config))
}

#[derive(Debug, Clone)]
pub enum CertVerifyMode {
    Exact(String),
    Prefix(String),
    /// Trust-On-First-Use for manual IP:Port pairing where authenticity is proved via 6-digit PIN.
    Tofu,
}

#[derive(Debug)]
pub struct FingerprintCertVerifier {
    mode: CertVerifyMode,
    captured_fingerprint: Arc<Mutex<Option<String>>>,
}

impl FingerprintCertVerifier {
    pub fn new(mode: CertVerifyMode) -> (Self, Arc<Mutex<Option<String>>>) {
        let captured = Arc::new(Mutex::new(None));
        (
            Self {
                mode,
                captured_fingerprint: captured.clone(),
            },
            captured,
        )
    }
}

impl ServerCertVerifier for FingerprintCertVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let actual_fp = sha256_hex(end_entity.as_ref());
        let matches = match &self.mode {
            CertVerifyMode::Exact(expected) => {
                !expected.is_empty() && actual_fp.eq_ignore_ascii_case(expected)
            }
            CertVerifyMode::Prefix(prefix) => {
                !prefix.is_empty()
                    && actual_fp
                        .to_ascii_lowercase()
                        .starts_with(&prefix.to_ascii_lowercase())
            }
            CertVerifyMode::Tofu => !actual_fp.is_empty(),
        };

        if !matches {
            return Err(rustls::Error::InvalidCertificate(
                rustls::CertificateError::ApplicationVerificationFailure,
            ));
        }

        if let Ok(mut guard) = self.captured_fingerprint.lock() {
            *guard = Some(actual_fp);
        }
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        #[allow(deprecated)]
        let algs = rustls::crypto::ring::default_provider().signature_verification_algorithms;
        rustls::crypto::verify_tls12_signature(message, cert, dss, &algs)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        #[allow(deprecated)]
        let algs = rustls::crypto::ring::default_provider().signature_verification_algorithms;
        rustls::crypto::verify_tls13_signature(message, cert, dss, &algs)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        #[allow(deprecated)]
        let algs = rustls::crypto::ring::default_provider().signature_verification_algorithms;
        algs.supported_schemes()
    }
}

pub fn build_client_config(mode: CertVerifyMode) -> (Arc<ClientConfig>, Arc<Mutex<Option<String>>>) {
    let (verifier, captured) = FingerprintCertVerifier::new(mode);
    let config = ClientConfig::builder()
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth();
    (Arc::new(config), captured)
}
