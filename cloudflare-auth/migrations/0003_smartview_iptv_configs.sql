-- SmartView Owner-Managed IPTV Configuration Migration (0003)
-- Additive and backward-compatible for existing iptv-ultra-db.
-- Does NOT alter, drop, or reset any existing table or customer data.
--
-- Sensitive IPTV connection details are stored ONLY as AES-256-GCM ciphertext
-- inside config_encrypted with a unique 12-byte random IV (config_iv) and AAD
-- bound to (device_id:source_key). The encryption key lives exclusively in the
-- Cloudflare Worker secret IPTV_CONFIG_ENCRYPTION_KEY — never in D1 or code.

CREATE TABLE IF NOT EXISTS device_iptv_policies (
  device_id TEXT PRIMARY KEY,
  managed_only INTEGER NOT NULL DEFAULT 0,
  config_revision INTEGER NOT NULL DEFAULT 0,
  refresh_requested_at TEXT,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS device_iptv_configs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('stalker', 'xtream', 'm3u')),
  display_name TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  revision INTEGER NOT NULL DEFAULT 1,
  config_encrypted TEXT NOT NULL,
  config_iv TEXT NOT NULL,
  key_version TEXT NOT NULL DEFAULT 'v1',
  last_synced_revision INTEGER NOT NULL DEFAULT 0,
  last_synced_at TEXT,
  sync_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (sync_status IN ('PENDING', 'SYNCED', 'DISABLED', 'ERROR')),
  sync_error TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(device_id, source_key),
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_device_iptv_configs_device ON device_iptv_configs(device_id);
CREATE INDEX IF NOT EXISTS idx_device_iptv_configs_enabled ON device_iptv_configs(device_id, enabled);
