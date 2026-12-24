-- SmartView Authorization Incremental Migration (0002)
-- Safe for existing iptv-ultra-db without dropping or resetting any table.

ALTER TABLE devices ADD COLUMN customer_email TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN custom_price TEXT NOT NULL DEFAULT '';
ALTER TABLE devices ADD COLUMN platform TEXT NOT NULL DEFAULT '';

ALTER TABLE licenses ADD COLUMN expires_at TEXT;
ALTER TABLE licenses ADD COLUMN is_lifetime INTEGER NOT NULL DEFAULT 1;

ALTER TABLE payments ADD COLUMN customer_email TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN screenshot_id INTEGER;

ALTER TABLE app_settings ADD COLUMN allow_payment_proof INTEGER NOT NULL DEFAULT 1;

-- Private payment proof screenshot storage (R2 is not enabled on this account).
-- Only owner-authenticated /api/admin/payment/screenshot/:id may read this table.
CREATE TABLE IF NOT EXISTS payment_screenshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id TEXT NOT NULL,
  payment_id INTEGER,
  mime_type TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE,
  FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE
);

-- Short-lived hashed tokens enabling mobile QR payment proof upload for Android TV.
CREATE TABLE IF NOT EXISTS mobile_upload_tokens (
  token_hash TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  activation_code TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_payment_screenshots_device ON payment_screenshots(device_id);
CREATE INDEX IF NOT EXISTS idx_payment_screenshots_payment ON payment_screenshots(payment_id);
CREATE INDEX IF NOT EXISTS idx_mobile_upload_tokens_device ON mobile_upload_tokens(device_id);
CREATE INDEX IF NOT EXISTS idx_mobile_upload_tokens_expires ON mobile_upload_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_licenses_expires ON licenses(expires_at);

-- Update legacy default branding values only when still set to old defaults.
UPDATE app_settings
SET upi_payee_name = 'SmartView',
    upi_id = CASE WHEN TRIM(upi_id) = '' THEN 'ravipatidar.patel-1@oksbi' ELSE upi_id END,
    support_contact = CASE
      WHEN TRIM(support_contact) = '' OR LOWER(TRIM(support_contact)) = 'shlokpatel303345@gmail.com'
      THEN 'Made by Ravi Patidar'
      ELSE support_contact
    END,
    allow_payment_proof = 1
WHERE id = 1;
