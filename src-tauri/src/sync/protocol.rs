use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ManifestEntry {
    pub rel_path: String,
    pub sha256: String,
    pub modified_ms: u64,
    pub size: u64,
    pub deleted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileChunkMeta {
    pub rel_path: String,
    pub offset: u64,
    pub total_size: u64,
    pub sha256: String,
    pub modified_ms: u64,
    pub is_last: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum SyncMessage {
    Hello {
        device_id: String,
        device_name: String,
        cert_fingerprint: String,
    },
    PairRequest {
        device_id: String,
        device_name: String,
        pin: String,
        cert_fingerprint: String,
    },
    PairResponse {
        accepted: bool,
        device_id: String,
        device_name: String,
        cert_fingerprint: String,
        reason: Option<String>,
    },
    Manifest {
        entries: Vec<ManifestEntry>,
    },
    FileRequest {
        rel_path: String,
    },
    Ack {
        rel_path: String,
        sha256: String,
    },
    SyncComplete,
    Error {
        message: String,
    },
}

pub fn encode_binary_chunk(meta: &FileChunkMeta, data: &[u8]) -> Result<Vec<u8>, String> {
    let meta_bytes =
        serde_json::to_vec(meta).map_err(|e| format!("Failed to serialize FileChunkMeta: {e}"))?;
    let meta_len = meta_bytes.len() as u32;
    let mut out = Vec::with_capacity(4 + meta_bytes.len() + data.len());
    out.extend_from_slice(&meta_len.to_be_bytes());
    out.extend_from_slice(&meta_bytes);
    out.extend_from_slice(data);
    Ok(out)
}

pub fn decode_binary_chunk(frame: &[u8]) -> Result<(FileChunkMeta, &[u8]), String> {
    if frame.len() < 4 {
        return Err("Binary chunk frame too short".to_string());
    }
    let meta_len = u32::from_be_bytes([frame[0], frame[1], frame[2], frame[3]]) as usize;
    if frame.len() < 4 + meta_len {
        return Err("Binary chunk frame truncated metadata".to_string());
    }
    let meta: FileChunkMeta = serde_json::from_slice(&frame[4..4 + meta_len])
        .map_err(|e| format!("Invalid FileChunkMeta JSON: {e}"))?;
    let payload = &frame[4 + meta_len..];
    Ok((meta, payload))
}
