export interface FileNode {
  name: string;
  rel_path: string;
  is_dir: boolean;
  is_markdown: boolean;
  is_conflict: boolean;
  size: number;
  modified_ms: number;
  children?: FileNode[];
}

export interface NoteMeta {
  rel_path: string;
  title: string;
  sha256: string;
  modified_ms: number;
  size: number;
  links: string[];
  tags: string[];
  snippet: string;
  is_conflict: boolean;
}

export interface BacklinkItem {
  source_path: string;
  source_title: string;
  line_number: number;
  context: string;
}

export interface VaultIndex {
  vault_path: string;
  vault_name: string;
  tree: FileNode[];
  notes: NoteMeta[];
  backlinks: Record<string, BacklinkItem[]>;
  all_tags: string[];
}

export interface SearchHit {
  rel_path: string;
  title: string;
  score: number;
  matched_line?: string;
  line_number?: number;
}

export type DocumentKind = 'markdown' | 'pdf' | 'book' | 'other';

export interface OpenTab {
  rel_path: string;
  title: string;
  content: string;
  saved_content: string;
  dirty: boolean;
  is_markdown: boolean;
  kind: DocumentKind;
}

export interface ReadingProgress {
  page: number;
  total_pages: number;
  chapter_index: number;
  percent: number;
  scroll_top: number;
  updated_at_ms: number;
}

export interface DeviceInfo {
  device_id: string;
  device_name: string;
  cert_fingerprint: string;
  cert_fp_short: string;
  listen_port: number;
  local_ip?: string | null;
  local_addr?: string | null;
}

export interface DiscoveredPeer {
  device_id: string;
  device_name: string;
  host: string;
  port: number;
  cert_fp_short: string;
  last_seen_ms: number;
}

export interface PairedPeer {
  device_id: string;
  device_name: string;
  cert_fingerprint: string;
  last_seen: number;
  last_known_addr?: string | null;
}

export interface PinSession {
  pin: string;
  expires_at_ms: number;
}

export type SyncStateKind = 'idle' | 'syncing' | 'error' | 'synced';

export interface SyncStatus {
  state: SyncStateKind;
  message: string;
  last_sync_ms?: number;
  active_peer?: string;
}

export interface SyncResult {
  peer_id: string;
  peer_name: string;
  downloaded: number;
  uploaded: number;
  trashed: number;
  conflicts: string[];
}

export interface AppBootstrap {
  vault_index: VaultIndex | null;
  device_info: DeviceInfo;
  paired_peers: PairedPeer[];
  discovered_peers: DiscoveredPeer[];
}

export type EditorViewMode = 'live' | 'source' | 'graph';
export type ThemeMode = 'dark' | 'light';

export interface UpdateInfo {
  update_available: boolean;
  current_version: string;
  latest_version: string;
  release_title: string;
  release_notes: string;
  published_at: string;
  html_url: string;
  platform: 'windows' | 'android' | 'desktop' | string;
  asset_name: string;
  download_url: string;
  asset_size: number;
}

export type UpdateStage =
  | 'idle'
  | 'downloading'
  | 'ready'
  | 'needs_permission'
  | 'installing'
  | 'error';

export interface UpdateDownloadProgress {
  downloaded: number;
  total: number;
  percent: number;
  stage: UpdateStage;
  file_path?: string | null;
  error?: string | null;
}
