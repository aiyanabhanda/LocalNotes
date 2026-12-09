use crate::config::{
    build_client_config, now_ms, CertVerifyMode, DeviceIdentity, PairedPeer,
};
use crate::sync::protocol::SyncMessage;
use futures_util::{SinkExt, StreamExt};
use rand::Rng;
use rustls::pki_types::ServerName;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tokio_tungstenite::tungstenite::Message;

pub const PIN_TTL_MS: u64 = 120_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PinSession {
    pub pin: String,
    pub expires_at_ms: u64,
}

#[derive(Clone, Default)]
pub struct PairingManager {
    session: Arc<Mutex<Option<PinSession>>>,
}

impl PairingManager {
    pub fn generate_pin(&self) -> PinSession {
        let code: u32 = rand::thread_rng().gen_range(0..1_000_000);
        let pin = format!("{code:06}");
        let session = PinSession {
            pin,
            expires_at_ms: now_ms() + PIN_TTL_MS,
        };
        if let Ok(mut guard) = self.session.lock() {
            *guard = Some(session.clone());
        }
        session
    }

    pub fn cancel(&self) {
        if let Ok(mut guard) = self.session.lock() {
            *guard = None;
        }
    }

    pub fn verify_and_consume(&self, candidate: &str) -> Result<(), String> {
        self.verify_and_consume_at(candidate, now_ms())
    }

    pub fn verify_and_consume_at(&self, candidate: &str, now: u64) -> Result<(), String> {
        let mut guard = self
            .session
            .lock()
            .map_err(|_| "Pairing mutex poisoned".to_string())?;
        let current = match guard.as_ref() {
            Some(s) => s,
            None => return Err("Нет активного PIN для сопряжения".to_string()),
        };

        if now > current.expires_at_ms {
            *guard = None;
            return Err("Срок действия PIN истёк".to_string());
        }

        if current.pin != candidate.trim() {
            return Err("Неверный PIN-код".to_string());
        }

        *guard = None;
        Ok(())
    }

    #[cfg(test)]
    pub fn set_test_session(&self, session: PinSession) {
        if let Ok(mut guard) = self.session.lock() {
            *guard = Some(session);
        }
    }
}

pub fn parse_host_port(raw: &str) -> Result<(String, u16), String> {
    let cleaned = raw
        .trim()
        .trim_start_matches("wss://")
        .trim_start_matches("ws://")
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap_or("")
        .trim();

    if cleaned.is_empty() {
        return Err("Введите адрес в формате IP:Порт (например, 192.168.1.42:54321)".to_string());
    }

    let (host, port_str) = if cleaned.starts_with('[') {
        let end_bracket = cleaned
            .find(']')
            .ok_or_else(|| "Неверный формат IPv6 адреса".to_string())?;
        let host_part = cleaned[1..end_bracket].trim();
        let rest = cleaned[end_bracket + 1..].trim();
        let port_part = rest
            .strip_prefix(':')
            .ok_or_else(|| "Укажите порт после адреса, например [::1]:54321".to_string())?;
        (host_part.to_string(), port_part)
    } else {
        let idx = cleaned
            .rfind(':')
            .ok_or_else(|| "Укажите порт в формате IP:Порт (например, 192.168.1.42:54321)".to_string())?;
        (cleaned[..idx].trim().to_string(), cleaned[idx + 1..].trim())
    };

    if host.is_empty() {
        return Err("Не указан IP-адрес или хост".to_string());
    }

    let port: u16 = port_str
        .parse()
        .map_err(|_| format!("Неверный порт: «{port_str}»"))?;
    if port == 0 {
        return Err("Порт должен быть в диапазоне 1..65535".to_string());
    }

    Ok((host, port))
}

async fn pair_over_wss_with_mode(
    identity: &DeviceIdentity,
    host: &str,
    port: u16,
    verify_mode: CertVerifyMode,
    pin: &str,
) -> Result<PairedPeer, String> {
    let addr = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };

    let tcp = tokio::time::timeout(std::time::Duration::from_secs(8), TcpStream::connect(&addr))
        .await
        .map_err(|_| format!("Превышено время ожидания подключения к {addr}"))?
        .map_err(|e| format!("Не удалось подключиться к {addr}: {e}"))?;

    let (client_cfg, captured_fp) = build_client_config(verify_mode);
    let connector = TlsConnector::from(client_cfg);
    let server_name = ServerName::try_from("localhost")
        .map_err(|e| format!("Invalid server name: {e}"))?
        .to_owned();

    let tls_stream = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        connector.connect(server_name, tcp),
    )
    .await
    .map_err(|_| format!("Превышено время ожидания TLS-рукопожатия с {addr}"))?
    .map_err(|e| format!("TLS handshake / проверка отпечатка не пройдены: {e}"))?;

    let actual_fp = captured_fp
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .ok_or_else(|| "Не получен отпечаток TLS сертификата сервера".to_string())?;

    let (mut ws, _) = tokio_tungstenite::client_async("wss://localhost/sync", tls_stream)
        .await
        .map_err(|e| format!("WebSocket handshake failed: {e}"))?;

    let req = SyncMessage::PairRequest {
        device_id: identity.device_id.clone(),
        device_name: identity.device_name.clone(),
        pin: pin.trim().to_string(),
        cert_fingerprint: identity.cert_fingerprint.clone(),
    };
    let req_json = serde_json::to_string(&req).map_err(|e| e.to_string())?;
    ws.send(Message::Text(req_json.into()))
        .await
        .map_err(|e| format!("Failed to send PairRequest: {e}"))?;

    while let Some(msg_res) = ws.next().await {
        let msg = msg_res.map_err(|e| format!("Failed to read PairResponse: {e}"))?;
        if let Message::Text(txt) = msg {
            let parsed: SyncMessage = serde_json::from_str(&txt)
                .map_err(|e| format!("Invalid PairResponse JSON: {e}"))?;
            match parsed {
                SyncMessage::PairResponse {
                    accepted,
                    device_id,
                    device_name,
                    cert_fingerprint,
                    reason,
                } => {
                    let _ = ws.close(None).await;
                    if !accepted {
                        return Err(reason.unwrap_or_else(|| "Сопряжение отклонено".to_string()));
                    }
                    if !cert_fingerprint.eq_ignore_ascii_case(&actual_fp) {
                        return Err(
                            "Отпечаток сертификата в ответе не совпадает с TLS-соединением"
                                .to_string(),
                        );
                    }
                    return Ok(PairedPeer {
                        device_id,
                        device_name,
                        cert_fingerprint: actual_fp,
                        last_seen: now_ms(),
                        last_known_addr: Some(addr),
                    });
                }
                SyncMessage::Error { message } => {
                    return Err(message);
                }
                _ => {}
            }
        }
    }

    Err("Соединение закрыто без ответа PairResponse".to_string())
}

pub async fn pair_with_peer_over_wss(
    identity: &DeviceIdentity,
    host: &str,
    port: u16,
    expected_fp_prefix: &str,
    pin: &str,
) -> Result<PairedPeer, String> {
    pair_over_wss_with_mode(
        identity,
        host,
        port,
        CertVerifyMode::Prefix(expected_fp_prefix.to_string()),
        pin,
    )
    .await
}

pub async fn pair_manual_peer_over_wss(
    identity: &DeviceIdentity,
    host: &str,
    port: u16,
    pin: &str,
) -> Result<PairedPeer, String> {
    pair_over_wss_with_mode(identity, host, port, CertVerifyMode::Tofu, pin).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{generate_device_identity, load_paired_peers};
    use crate::sync::server::{start_wss_server, ServerContext};
    use crate::vault::watcher::IgnoreWatcherSet;
    use std::path::PathBuf;
    use uuid::Uuid;

    struct TestDir(PathBuf);
    impl TestDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("localnotes_test_{}", Uuid::new_v4()));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn test_pin_generation_and_verification() {
        let mgr = PairingManager::default();
        let session = mgr.generate_pin();
        assert_eq!(session.pin.len(), 6);
        assert!(session.pin.chars().all(|c| c.is_ascii_digit()));

        if session.pin != "999999" {
            assert!(mgr.verify_and_consume("999999").is_err());
        } else {
            assert!(mgr.verify_and_consume("111111").is_err());
        }

        // Exact PIN succeeds and consumes
        assert!(mgr.verify_and_consume(&session.pin).is_ok());
        // Replay fails
        assert!(mgr.verify_and_consume(&session.pin).is_err());
    }

    #[test]
    fn test_pin_expiration() {
        let mgr = PairingManager::default();
        mgr.set_test_session(PinSession {
            pin: "123456".to_string(),
            expires_at_ms: 1000,
        });
        let err = mgr.verify_and_consume_at("123456", 1001).unwrap_err();
        assert!(err.contains("истёк"));
    }

    #[tokio::test]
    async fn test_loopback_wss_tls_pairing_flow() {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();

        let dir_a = TestDir::new();
        let id_a = generate_device_identity(Some("DeviceA".to_string())).unwrap();
        let id_b = generate_device_identity(Some("DeviceB".to_string())).unwrap();
        let pairing_a = PairingManager::default();

        let ctx_a = Arc::new(ServerContext {
            identity: id_a.clone(),
            app_data_dir: dir_a.path().to_path_buf(),
            pairing: pairing_a.clone(),
            vault_path: Arc::new(Mutex::new(None)),
            ignore_set: IgnoreWatcherSet::default(),
            app_handle: None,
        });

        let port_a = start_wss_server("127.0.0.1:0", ctx_a).await.unwrap();

        // 1. Wrong PIN is rejected
        let session = pairing_a.generate_pin();
        let wrong_pin = if session.pin == "111111" {
            "222222"
        } else {
            "111111"
        };
        let fp_short_a: String = id_a.cert_fingerprint.chars().take(16).collect();
        let wrong_res =
            pair_with_peer_over_wss(&id_b, "127.0.0.1", port_a, &fp_short_a, wrong_pin).await;
        assert!(wrong_res.is_err());

        // 2. Wrong cert fingerprint prefix fails TLS verification
        let bad_fp_res =
            pair_with_peer_over_wss(&id_b, "127.0.0.1", port_a, "deadbeefdeadbeef", &session.pin)
                .await;
        assert!(bad_fp_res.is_err());

        // 3. Valid PIN and fingerprint succeeds and stores B on A
        let paired_a =
            pair_with_peer_over_wss(&id_b, "127.0.0.1", port_a, &fp_short_a, &session.pin)
                .await
                .unwrap();
        assert_eq!(paired_a.device_id, id_a.device_id);
        assert_eq!(paired_a.cert_fingerprint, id_a.cert_fingerprint);

        let peers_on_a = load_paired_peers(dir_a.path());
        assert_eq!(peers_on_a.len(), 1);
        assert_eq!(peers_on_a[0].device_id, id_b.device_id);
        assert_eq!(peers_on_a[0].cert_fingerprint, id_b.cert_fingerprint);

        // 4. Manual TOFU pairing with IP:Port + PIN (without prior cert fingerprint)
        let session2 = pairing_a.generate_pin();
        let (parsed_host, parsed_port) =
            parse_host_port(&format!("127.0.0.1:{port_a}")).unwrap();
        assert_eq!(parsed_host, "127.0.0.1");
        assert_eq!(parsed_port, port_a);

        let manual_paired =
            pair_manual_peer_over_wss(&id_b, &parsed_host, parsed_port, &session2.pin)
                .await
                .unwrap();
        assert_eq!(manual_paired.device_id, id_a.device_id);
        assert_eq!(manual_paired.cert_fingerprint, id_a.cert_fingerprint);
        assert_eq!(
            manual_paired.last_known_addr.as_deref(),
            Some(format!("127.0.0.1:{port_a}").as_str())
        );
    }
}
