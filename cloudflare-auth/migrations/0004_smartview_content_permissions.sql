-- SmartView Device-Wise Content Permissions & Catalog Management (0004)
-- Additive and backward-compatible for existing iptv-ultra-db.
-- Does NOT alter, drop, truncate, or delete any existing table or record.
--
-- Security & Privacy:
--   - device_catalog_items stores metadata ONLY (content_id, category, title,
--     has_catchup). Raw stream URLs, portal passwords, MAC addresses, and tokens
--     are NEVER stored in catalog tables.
--   - device_content_permissions enforces independent per-device, per-source,
--     per-content-type rules (live, movie, series, catchup).
--   - Unrestricted devices have no restriction rows and retain 100% original
--     SmartView behavior.

CREATE TABLE IF NOT EXISTS device_display_policies (
  device_id TEXT PRIMARY KEY,
  display_mode TEXT NOT NULL DEFAULT '' CHECK (
    display_mode IN ('', 'original', 'auto-landscape', 'phone-landscape', 'tablet-landscape', 'tv')
  ),
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS device_permission_sync_state (
  device_id TEXT PRIMARY KEY,
  permission_revision INTEGER NOT NULL DEFAULT 0,
  last_synced_revision INTEGER NOT NULL DEFAULT 0,
  last_synced_at TEXT,
  sync_status TEXT NOT NULL DEFAULT 'SYNCED' CHECK (sync_status IN ('PENDING', 'SYNCED', 'ERROR')),
  sync_error TEXT NOT NULL DEFAULT '',
  offline_grace_ms INTEGER NOT NULL DEFAULT 86400000,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS device_content_permissions (
  device_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('live', 'movie', 'series', 'catchup')),
  mode TEXT NOT NULL DEFAULT 'ALLOW_ALL' CHECK (
    mode IN ('ALLOW_ALL', 'ALLOW_SELECTED', 'BLOCK_SELECTED', 'DISABLE_ALL')
  ),
  selected_ids_json TEXT NOT NULL DEFAULT '[]',
  selected_categories_json TEXT NOT NULL DEFAULT '[]',
  policy_revision INTEGER NOT NULL DEFAULT 1,
  last_synced_revision INTEGER NOT NULL DEFAULT 0,
  last_synced_at TEXT,
  sync_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (sync_status IN ('PENDING', 'SYNCED', 'ERROR')),
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (device_id, source_key, content_type),
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS device_catalog_sync_state (
  device_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  catalog_revision INTEGER NOT NULL DEFAULT 0,
  live_count INTEGER NOT NULL DEFAULT 0,
  movie_count INTEGER NOT NULL DEFAULT 0,
  series_count INTEGER NOT NULL DEFAULT 0,
  catchup_count INTEGER NOT NULL DEFAULT 0,
  refresh_requested_at TEXT,
  last_catalog_refresh_at TEXT,
  sync_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (sync_status IN ('PENDING', 'SYNCED', 'ERROR')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (device_id, source_key),
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS device_catalog_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  content_type TEXT NOT NULL CHECK (content_type IN ('live', 'movie', 'series', 'catchup')),
  content_id TEXT NOT NULL,
  category_id TEXT NOT NULL DEFAULT '',
  category_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  has_catchup INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE(device_id, source_key, content_type, content_id),
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_device_content_perms_device ON device_content_permissions(device_id);
CREATE INDEX IF NOT EXISTS idx_device_catalog_items_lookup ON device_catalog_items(device_id, source_key, content_type, category_id);
CREATE INDEX IF NOT EXISTS idx_device_catalog_items_title ON device_catalog_items(device_id, source_key, content_type, title);
