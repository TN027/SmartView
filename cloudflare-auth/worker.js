/**
 * ============================================================================
 * SmartView — Cloudflare Worker Authorization API & SmartView Admin Panel
 * Developed by RaviPatidar
 * ============================================================================
 * Target Worker Name : iptv-ultra-api
 * Target D1 Database : iptv-ultra-db
 * Target D1 Binding  : env.MY_DB
 * Dependencies       : ZERO (100% native Cloudflare Workers + Web Crypto API)
 *
 * Required Encrypted Secrets (preserved from existing deployment):
 *   LICENSE_SIGNING_PRIVATE_KEY_JWK  (ECDSA P-256 private JWK for signing grants)
 *   ADMIN_PASSWORD_HASH              (pbkdf2_sha256$<iters>$<b64salt>$<b64hash>)
 * Optional Encrypted Secrets:
 *   ADMIN_USERNAME                   (Owner login username; defaults to "admin")
 *   ALLOW_ADMIN_BOOTSTRAP            ("true" ONLY during initial first-run setup)
 *   IPTV_CONFIG_ENCRYPTION_KEY       (32-byte base64 or hex AES-256-GCM key for
 *                                     owner-managed IPTV configs at rest)
 *   IPTV_CONFIG_ENCRYPTION_KEY_VERSION (Optional key version label; default "v1")
 *   IPTV_CONFIG_ENCRYPTION_KEYS_PREV (Optional JSON map {"v1":"<old-key>"} for rotation)
 *
 * Security & Privacy:
 *   - Owner-managed IPTV configs are stored ONLY as AES-256-GCM ciphertext with
 *     unique 12-byte IVs and AAD bound to device_id:source_key. Plaintext
 *     credentials are never logged in audit logs or returned without auth.
 *   - Never proxies customer video streams through this Worker.
 *   - All authorization verifications return ECDSA P-256 (ES256) signed payloads.
 *   - Only the PUBLIC JWK (kty, crv, x, y) is ever exposed at /api/auth/public-key.
 *   - Invalidates legacy ULTRA-* activation codes and old session cookies.
 *   - All optional customer submission fields may be left empty.
 *   - Payment screenshots are validated by magic bytes, capped at 700 KB binary,
 *     stored privately in D1 BLOB table payment_screenshots, and served ONLY to
 *     authenticated owners via /api/admin/payment/screenshot/:id.
 *   - Never auto-approves payments from screenshots or submissions.
 *   - Admin and mobile HTML UIs use DOM createElement + textContent exclusively.
 * ============================================================================
 */

const SESSION_COOKIE_NAME = "smartview_admin_sid";
const SESSION_TTL_SEC = 12 * 60 * 60; // 12 hours
const CHALLENGE_TTL_MS = 2 * 60 * 1000; // 2 minutes
const MOBILE_TOKEN_TTL_MS = 30 * 60 * 1000; // 30 minutes
const LICENSE_OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const LICENSE_REFRESH_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const ACTIVATION_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DEFAULT_PAYEE_NAME = "SmartView";
const DEFAULT_SUPPORT = "Developed by RaviPatidar";
const DEFAULT_CONTACT_NAME = "SHLOK07";
const DEFAULT_WHATSAPP_NUMBER = "+91 6353017537";
const DEFAULT_WHATSAPP_URL = "https://wa.me/916353017537";
const DEFAULT_INSTRUCTIONS =
  "Your request will be reviewed within 24 hours. Contact: SHLOK07 · WhatsApp: +91 6353017537.";
const MAX_SCREENSHOT_BYTES = 700 * 1024; // 700 KB binary
const ALLOWED_SCREENSHOT_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp"
]);

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, "") || "/";
      const method = request.method.toUpperCase();

      if (!env.MY_DB) {
        return jsonResponse(
          { ok: false, error: "D1 binding MY_DB is not configured." },
          503,
          isPublicCorsPath(path)
        );
      }

      // ── CORS Preflight for Public Customer Endpoints ONLY ─────────────────
      if (method === "OPTIONS" && isPublicCorsPath(path)) {
        return new Response(null, { status: 204, headers: corsHeaders() });
      }

      // ── Favicon (avoid browser 404 console noise) ─────────────────────────
      if (method === "GET" && path === "/favicon.ico") {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2563EB"/><stop offset="100%" stop-color="#7C3AED"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="url(#g)"/><text x="32" y="42" text-anchor="middle" font-family="system-ui,sans-serif" font-size="26" font-weight="800" fill="#fff">SV</text></svg>`;
        const h = baseSecurityHeaders("image/svg+xml; charset=utf-8", false);
        h.set("Cache-Control", "public, max-age=86400");
        return new Response(svg, { status: 200, headers: h });
      }

      // ── Public Health, Settings & Signing Public Key ──────────────────────
      if (method === "GET" && path === "/health") {
        return await handleHealth(env);
      }
      if (method === "GET" && path === "/api/app/settings") {
        return await handlePublicSettings(env);
      }
      if (method === "GET" && path === "/api/auth/public-key") {
        return await handlePublicKey(env);
      }

      // ── Public Customer Device & Payment Endpoints ────────────────────────
      if (method === "POST" && path === "/api/device/register") {
        return await handleDeviceRegister(request, env);
      }
      if (method === "POST" && path === "/api/device/challenge") {
        return await handleDeviceChallenge(request, env);
      }
      if (method === "POST" && path === "/api/device/verify") {
        return await handleDeviceVerify(request, env);
      }
      if (method === "POST" && path === "/api/device/iptv-config") {
        return await handleDeviceIptvConfigFetch(request, env);
      }
      if (method === "POST" && path === "/api/device/iptv-config/ack") {
        return await handleDeviceIptvConfigAck(request, env);
      }
      if (method === "POST" && path === "/api/device/permissions") {
        return await handleDevicePermissionsFetch(request, env);
      }
      if (method === "POST" && path === "/api/device/permissions/ack") {
        return await handleDevicePermissionsAck(request, env);
      }
      if (method === "POST" && path === "/api/device/catalog-prep") {
        return await handleDeviceCatalogPrepFetch(request, env);
      }
      if (method === "POST" && path === "/api/device/catalog-upload") {
        return await handleDeviceCatalogUpload(request, env);
      }
      if (method === "POST" && path === "/api/device/catalog-error") {
        return await handleDeviceCatalogError(request, env);
      }
      if (method === "POST" && path === "/api/device/mobile-upload-link") {
        return await handleDeviceMobileUploadLink(request, env, url.origin);
      }
      if (method === "POST" && path === "/api/payment/submit") {
        return await handlePaymentSubmit(request, env);
      }

      // ── Mobile QR Payment Proof Upload Page & Endpoints ───────────────────
      if (method === "GET" && path.startsWith("/pay/")) {
        const token = path.slice("/pay/".length).trim();
        return htmlResponse(renderMobileUploadHtml(token));
      }
      if (method === "GET" && path === "/api/mobile/info") {
        return await handleMobileInfo(url, env);
      }
      if (method === "POST" && path === "/api/mobile/submit") {
        return await handleMobileSubmit(request, env);
      }

      // ── Private Owner Admin Panel UI ──────────────────────────────────────
      if (method === "GET" && (path === "/admin" || path === "/")) {
        return htmlResponse(renderAdminHtml());
      }

      // ── Owner Admin Authentication Endpoints ──────────────────────────────
      if (method === "GET" && path === "/api/admin/me") {
        return await handleAdminMe(request, env);
      }
      if (method === "POST" && path === "/api/admin/bootstrap") {
        return await handleAdminBootstrap(request, env);
      }
      if (method === "POST" && path === "/api/admin/login") {
        return await handleAdminLogin(request, env);
      }
      if (method === "POST" && path === "/api/admin/logout") {
        return await handleAdminLogout(request, env);
      }

      // ── Protected Owner Admin API Endpoints ───────────────────────────────
      if (path.startsWith("/api/admin/")) {
        const auth = await requireAdminSession(request, env, method !== "GET");
        if (auth.errorResponse) return auth.errorResponse;
        const session = auth.session;

        if (method === "GET" && path === "/api/admin/dashboard") {
          return await handleAdminDashboard(env);
        }
        if (method === "GET" && path === "/api/admin/devices") {
          return await handleAdminDevices(url, env);
        }
        if (method === "GET" && path === "/api/admin/payments") {
          return await handleAdminPayments(url, env);
        }
        if (method === "GET" && path.startsWith("/api/admin/payment/screenshot/")) {
          const idStr = path.slice("/api/admin/payment/screenshot/".length);
          return await handleAdminPaymentScreenshot(idStr, env);
        }
        if (method === "GET" && path === "/api/admin/device/approval-summary") {
          return await handleAdminDeviceApprovalSummary(url, env);
        }
        if (method === "POST" && path === "/api/admin/device/approve") {
          return await handleAdminDeviceApprove(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/reject") {
          return await handleAdminDeviceReject(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/suspend") {
          return await handleAdminDeviceSuspend(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/reactivate") {
          return await handleAdminDeviceReactivate(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/revoke") {
          return await handleAdminDeviceRevoke(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/extend") {
          return await handleAdminDeviceExtend(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/price") {
          return await handleAdminDevicePrice(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/delete") {
          return await handleAdminDeviceDelete(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/transfer") {
          return await handleAdminDeviceTransfer(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/reset") {
          return await handleAdminDeviceReset(request, env, session);
        }
        if (method === "GET" && path === "/api/admin/device/iptv-config") {
          return await handleAdminGetIptvConfig(url, env);
        }
        if (method === "POST" && path === "/api/admin/device/iptv-config/save") {
          return await handleAdminSaveIptvConfig(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/iptv-config/toggle") {
          return await handleAdminToggleIptvConfig(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/iptv-config/delete") {
          return await handleAdminDeleteIptvConfig(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/iptv-config/refresh") {
          return await handleAdminRefreshIptvConfig(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/iptv-config/policy") {
          return await handleAdminIptvPolicy(request, env, session);
        }
        if (method === "GET" && path === "/api/admin/device/permissions") {
          return await handleAdminGetPermissions(url, env);
        }
        if (method === "POST" && path === "/api/admin/device/permissions/save") {
          return await handleAdminSavePermissions(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/permissions/bulk-set") {
          return await handleAdminBulkSetPermissions(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/permissions/copy") {
          return await handleAdminCopyPermissions(request, env, session);
        }
        if (method === "GET" && path === "/api/admin/device/catalog") {
          return await handleAdminGetCatalog(url, env);
        }
        if (method === "POST" && path === "/api/admin/device/catalog/refresh") {
          return await handleAdminRefreshCatalog(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/catalog/load-direct") {
          return await handleAdminLoadCatalogDirect(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/customer-edit") {
          return await handleAdminDeviceCustomerEdit(request, env, session);
        }
        if (method === "POST" && path === "/api/admin/device/display-mode") {
          return await handleAdminDeviceDisplayMode(request, env, session);
        }
        if (method === "GET" && path === "/api/admin/device/audit") {
          return await handleAdminDeviceAuditLogs(url, env);
        }
        if (method === "POST" && path === "/api/admin/settings") {
          return await handleAdminUpdateSettings(request, env, session);
        }
        if (method === "GET" && path === "/api/admin/audit-logs") {
          return await handleAdminAuditLogs(url, env);
        }
      }

      return jsonResponse({ ok: false, error: "Endpoint not found." }, 404);
    } catch (_) {
      return jsonResponse({ ok: false, error: "Internal server error." }, 500);
    }
  }
};

function isPublicCorsPath(path) {
  return (
    path === "/health" ||
    path === "/api/app/settings" ||
    path === "/api/auth/public-key" ||
    path.startsWith("/api/device/") ||
    path.startsWith("/api/payment/") ||
    path.startsWith("/api/mobile/")
  );
}

// ============================================================================
// Health, Public Settings & Public Signing Key
// ============================================================================

async function handleHealth(env) {
  let dbConnected = false;
  let schemaReady = false;
  let screenshotTableReady = false;
  let iptvConfigTableReady = false;
  let contentPermTableReady = false;
  try {
    const ping = await env.MY_DB.prepare("SELECT 1 AS ok").first();
    dbConnected = Boolean(ping && ping.ok === 1);
    if (dbConnected) {
      const tbls = (
        await env.MY_DB.prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('devices','payment_screenshots','mobile_upload_tokens','device_iptv_configs','device_iptv_policies','device_content_permissions','device_catalog_items','device_permission_sync_state','device_catalog_sync_state','device_display_policies')"
        ).all()
      ).results || [];
      const names = new Set(tbls.map((t) => t.name));
      schemaReady = names.has("devices");
      screenshotTableReady = names.has("payment_screenshots") && names.has("mobile_upload_tokens");
      iptvConfigTableReady = names.has("device_iptv_configs") && names.has("device_iptv_policies");
      contentPermTableReady =
        names.has("device_content_permissions") &&
        names.has("device_catalog_items") &&
        names.has("device_permission_sync_state") &&
        names.has("device_catalog_sync_state") &&
        names.has("device_display_policies");
    }
  } catch (_) {
    dbConnected = false;
  }

  let signingConfigured = false;
  try {
    if (env.LICENSE_SIGNING_PRIVATE_KEY_JWK) {
      await importSigningPrivateKey(env.LICENSE_SIGNING_PRIVATE_KEY_JWK);
      signingConfigured = true;
    }
  } catch (_) {
    signingConfigured = false;
  }

  let iptvEncryptionConfigured = false;
  try {
    if (env.IPTV_CONFIG_ENCRYPTION_KEY) {
      await importAesGcmKey(env.IPTV_CONFIG_ENCRYPTION_KEY);
      iptvEncryptionConfigured = true;
    }
  } catch (_) {
    iptvEncryptionConfigured = false;
  }

  const ok = dbConnected && schemaReady;
  return jsonResponse(
    {
      ok,
      service: "smartview-api",
      app: "SmartView",
      publisher: "TN027",
      developer: "RaviPatidar",
      contact_name: DEFAULT_CONTACT_NAME,
      database: dbConnected ? "connected" : "error",
      schema_ready: schemaReady,
      smartview_migration_ready: screenshotTableReady,
      iptv_config_migration_ready: iptvConfigTableReady,
      iptv_encryption_configured: iptvEncryptionConfigured,
      content_permission_migration_ready: contentPermTableReady,
      content_permission_api_available: true,
      signing_configured: signingConfigured,
      timestamp: new Date().toISOString()
    },
    ok ? 200 : 503,
    true
  );
}

function sanitizePublicSupportText(raw) {
  const s = cleanStr(raw, 200);
  if (!s || /made by ravi patidar/i.test(s) || /oksbi/i.test(s)) {
    return DEFAULT_SUPPORT;
  }
  return s;
}

function sanitizePublicInstructions(raw) {
  const s = cleanStr(raw, 1200);
  if (!s || /upi|oksbi|payment proof|payment screenshot/i.test(s)) {
    return DEFAULT_INSTRUCTIONS;
  }
  return s;
}

async function handlePublicSettings(env) {
  const row = await loadAppSettings(env);
  // Customer-facing settings NEVER expose legacy UPI IDs, payee names, or UPI QR codes.
  return jsonResponse(
    {
      ok: true,
      settings: {
        purchase_price: "",
        currency: row.currency || "INR",
        whatsapp_number: DEFAULT_WHATSAPP_NUMBER,
        whatsapp_url: DEFAULT_WHATSAPP_URL,
        contact_name: DEFAULT_CONTACT_NAME,
        approval_message: DEFAULT_INSTRUCTIONS,
        payment_instructions: sanitizePublicInstructions(row.payment_instructions),
        allow_payment_proof: false,
        support_contact: sanitizePublicSupportText(row.support_contact),
        min_supported_version: row.min_supported_version || "1.0.0",
        latest_app_version: row.latest_app_version || "1.0.0",
        update_message: row.update_message || "",
        maintenance_mode: row.maintenance_mode === 1,
        maintenance_message: row.maintenance_message || "",
        updated_at: row.updated_at || ""
      }
    },
    200,
    true
  );
}

async function handlePublicKey(env) {
  if (!env.LICENSE_SIGNING_PRIVATE_KEY_JWK) {
    return jsonResponse({ ok: false, error: "Signing key not configured." }, 503, true);
  }
  try {
    const raw = JSON.parse(env.LICENSE_SIGNING_PRIVATE_KEY_JWK);
    if (!raw || raw.kty !== "EC" || raw.crv !== "P-256" || !raw.x || !raw.y) {
      return jsonResponse({ ok: false, error: "Invalid signing key configuration." }, 500, true);
    }
    // Strictly return public EC coordinates only — never include private scalar "d".
    const publicJwk = {
      kty: raw.kty,
      crv: raw.crv,
      x: raw.x,
      y: raw.y
    };
    return jsonResponse({ ok: true, alg: "ES256", public_jwk: publicJwk }, 200, true);
  } catch (_) {
    return jsonResponse({ ok: false, error: "Could not export public key." }, 500, true);
  }
}

async function loadAppSettings(env) {
  const row = await env.MY_DB.prepare(
    `SELECT purchase_price, currency, upi_id, upi_payee_name, qr_code_url,
            payment_instructions, allow_payment_proof, support_contact,
            min_supported_version, latest_app_version, update_message,
            maintenance_mode, maintenance_message, updated_at
     FROM app_settings WHERE id = 1`
  ).first();
  return row || {
    purchase_price: "",
    currency: "INR",
    upi_id: "",
    upi_payee_name: DEFAULT_PAYEE_NAME,
    qr_code_url: "",
    payment_instructions: DEFAULT_INSTRUCTIONS,
    allow_payment_proof: 0,
    support_contact: DEFAULT_SUPPORT,
    min_supported_version: "1.0.0",
    latest_app_version: "1.0.0",
    update_message: "",
    maintenance_mode: 0,
    maintenance_message: "",
    updated_at: ""
  };
}

// ============================================================================
// Public Customer Device Registration, Verification & Payment Proof
// ============================================================================

async function handleDeviceRegister(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `reg:${ip}`, 30, 300))) {
    return jsonResponse({ ok: false, error: "Too many registration requests. Please try again shortly." }, 429, true);
  }

  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, true);

  // Reject legacy client identifiers explicitly
  const legacyCode = cleanStr(body.legacy_code || body.activation_code, 64);
  if (legacyCode && /^ULTRA-/i.test(legacyCode)) {
    return jsonResponse(
      { ok: false, error: "Legacy activation codes are no longer accepted. Please update to SmartView." },
      403,
      true
    );
  }

  const deviceId = cleanStr(body.device_id, 128);
  const publicKeySpki = cleanStr(body.public_key_spki, 2048);
  const deviceName = cleanStr(body.device_name, 120);
  const deviceModel = cleanStr(body.device_model, 120);
  const androidVersion = cleanStr(body.android_version, 40);
  const appVersion = cleanStr(body.app_version, 40);
  const platform = cleanStr(body.platform, 40) || "unknown";

  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400, true);
  }
  if (!publicKeySpki || publicKeySpki.length < 40) {
    return jsonResponse({ ok: false, error: "Valid ECDSA P-256 public_key_spki is required." }, 400, true);
  }

  let publicKeyHash;
  try {
    await importDeviceVerifyPublicKey(publicKeySpki);
    publicKeyHash = await sha256Hex(publicKeySpki);
  } catch (_) {
    return jsonResponse({ ok: false, error: "Invalid ECDSA P-256 public key format." }, 400, true);
  }

  const existing = await env.MY_DB.prepare(
    `SELECT device_id, activation_code, public_key_hash, status, status_reason, custom_price
     FROM devices WHERE device_id = ?`
  ).bind(deviceId).first();

  const nowIso = new Date().toISOString();

  if (existing) {
    if (existing.public_key_hash !== publicKeyHash) {
      return jsonResponse(
        {
          ok: false,
          license_status: "TRANSFER_REQUIRED",
          error: "Installation security key mismatch. Contact the SmartView owner to transfer or reset this device."
        },
        409,
        true
      );
    }

    // Rotate any legacy non-SV activation code to SV-XXXX-XXXX automatically
    let activationCode = existing.activation_code;
    if (!activationCode || !activationCode.startsWith("SV-")) {
      activationCode = await allocateUniqueActivationCode(env);
      if (!activationCode) {
        return jsonResponse({ ok: false, error: "Could not allocate activation code. Retry." }, 500, true);
      }
    }

    await env.MY_DB.prepare(
      `UPDATE devices
       SET activation_code = ?, device_name = ?, device_model = ?,
           android_version = ?, app_version = ?, platform = ?, updated_at = ?
       WHERE device_id = ?`
    ).bind(activationCode, deviceName, deviceModel, androidVersion, appVersion, platform, nowIso, deviceId).run();

    const eff = await resolveDeviceStatus(env, deviceId);
    const settings = await loadAppSettings(env);
    return jsonResponse(
      {
        ok: true,
        device_id: existing.device_id,
        activation_code: activationCode,
        license_status: eff.effectiveStatus,
        status_reason: eff.statusReason,
        custom_price: existing.custom_price || "",
        effective_price: existing.custom_price || settings.purchase_price || "",
        currency: settings.currency || "INR",
        expires_at: eff.expiresAt,
        is_lifetime: eff.isLifetime
      },
      200,
      true
    );
  }

  const activationCode = await allocateUniqueActivationCode(env);
  if (!activationCode) {
    return jsonResponse({ ok: false, error: "Could not allocate activation code. Retry." }, 500, true);
  }

  await env.MY_DB.batch([
    env.MY_DB.prepare(
      `INSERT INTO devices (
         device_id, activation_code, public_key_spki, public_key_hash,
         device_name, device_model, android_version, app_version, platform,
         status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT', ?, ?)`
    ).bind(
      deviceId, activationCode, publicKeySpki, publicKeyHash,
      deviceName, deviceModel, androidVersion, appVersion, platform,
      nowIso, nowIso
    ),
    // Mandatory owner-managed-only policy for all newly registered devices.
    env.MY_DB.prepare(
      `INSERT INTO device_iptv_policies (device_id, managed_only, config_revision, updated_by, updated_at)
       VALUES (?, 1, 0, 'system', ?)
       ON CONFLICT(device_id) DO NOTHING`
    ).bind(deviceId, nowIso)
  ]);

  const settings = await loadAppSettings(env);
  return jsonResponse(
    {
      ok: true,
      device_id: deviceId,
      activation_code: activationCode,
      license_status: "PENDING_PAYMENT",
      status_reason: "",
      custom_price: "",
      effective_price: settings.purchase_price || "",
      currency: settings.currency || "INR",
      expires_at: null,
      is_lifetime: false
    },
    201,
    true
  );
}

async function handleDeviceChallenge(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `chal:${ip}`, 90, 300))) {
    return jsonResponse({ ok: false, error: "Too many verification requests. Try again shortly." }, 429, true);
  }

  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, true);

  const deviceId = cleanStr(body.device_id, 128);
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400, true);
  }

  const device = await env.MY_DB.prepare(
    "SELECT device_id FROM devices WHERE device_id = ?"
  ).bind(deviceId).first();
  if (!device) {
    return jsonResponse({ ok: false, error: "Device is not registered yet." }, 404, true);
  }

  const nowMs = Date.now();
  const expiresAt = nowMs + CHALLENGE_TTL_MS;
  const nonce = randomHex(24);

  await env.MY_DB.prepare("DELETE FROM device_challenges WHERE expires_at < ?").bind(nowMs).run();
  await env.MY_DB.prepare(
    "INSERT INTO device_challenges (nonce, device_id, expires_at, used) VALUES (?, ?, ?, 0)"
  ).bind(nonce, deviceId, expiresAt).run();

  return jsonResponse({ ok: true, nonce, expires_at: expiresAt, server_time_ms: nowMs }, 200, true);
}

async function handleDeviceVerify(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `ver:${ip}`, 90, 300))) {
    return jsonResponse({ ok: false, error: "Too many verification requests. Try again shortly." }, 429, true);
  }

  if (!env.LICENSE_SIGNING_PRIVATE_KEY_JWK) {
    return jsonResponse({ ok: false, error: "Server signing key is not configured." }, 503, true);
  }

  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, true);

  const deviceId = cleanStr(body.device_id, 128);
  const nonce = cleanStr(body.nonce, 128);
  const challengeSignatureB64 = cleanStr(body.challenge_signature, 512);
  const appVersion = cleanStr(body.app_version, 40);

  if (!isValidDeviceId(deviceId) || !nonce || !challengeSignatureB64) {
    return jsonResponse({ ok: false, error: "device_id, nonce, and challenge_signature are required." }, 400, true);
  }

  const device = await env.MY_DB.prepare(
    `SELECT device_id, activation_code, public_key_spki, public_key_hash,
            status, status_reason, custom_price
     FROM devices WHERE device_id = ?`
  ).bind(deviceId).first();
  if (!device) {
    return jsonResponse({ ok: false, error: "Device not registered." }, 404, true);
  }

  const nowMs = Date.now();
  const chal = await env.MY_DB.prepare(
    "SELECT nonce, device_id, expires_at, used FROM device_challenges WHERE nonce = ?"
  ).bind(nonce).first();

  if (!chal || chal.device_id !== deviceId || chal.used !== 0 || chal.expires_at < nowMs) {
    return jsonResponse({ ok: false, error: "Verification challenge expired or invalid. Retry." }, 401, true);
  }

  const consumeRes = await env.MY_DB.prepare(
    "UPDATE device_challenges SET used = 1 WHERE nonce = ? AND used = 0"
  ).bind(nonce).run();
  if (!consumeRes.meta || consumeRes.meta.changes !== 1) {
    return jsonResponse({ ok: false, error: "Challenge replay rejected." }, 401, true);
  }

  const expectedMessage = `${deviceId}:${nonce}`;
  const sigValid = await verifyDeviceSignature(
    device.public_key_spki,
    expectedMessage,
    challengeSignatureB64
  );
  if (!sigValid) {
    return jsonResponse({ ok: false, error: "Device cryptographic signature verification failed." }, 401, true);
  }

  const eff = await resolveDeviceStatus(env, deviceId, nowMs);
  const settings = await loadAppSettings(env);
  const nowIso = new Date(nowMs).toISOString();

  await env.MY_DB.prepare(
    `UPDATE devices
     SET last_verified_at = ?, app_version = COALESCE(NULLIF(?, ''), app_version), updated_at = ?
     WHERE device_id = ?`
  ).bind(nowIso, appVersion, nowIso, deviceId).run();

  // Compute offline grace cap: never exceed license expiry if non-lifetime
  let offlineExpiresAtMs = nowMs;
  if (eff.effectiveStatus === "ACTIVE") {
    offlineExpiresAtMs = nowMs + LICENSE_OFFLINE_GRACE_MS;
    if (!eff.isLifetime && eff.expiresAt) {
      const licExpMs = Date.parse(eff.expiresAt);
      if (Number.isFinite(licExpMs) && licExpMs < offlineExpiresAtMs) {
        offlineExpiresAtMs = licExpMs;
      }
    }
  }

  const payload = {
    v: 2,
    app: "SmartView",
    device_id: device.device_id,
    public_key_hash: device.public_key_hash,
    activation_code: device.activation_code,
    license_key: eff.licenseKey,
    license_status: eff.effectiveStatus,
    license_type: eff.licenseType,
    is_lifetime: eff.isLifetime,
    license_expires_at: eff.expiresAt,
    status_reason: eff.statusReason,
    issued_at_ms: nowMs,
    refresh_after_ms: nowMs + LICENSE_REFRESH_INTERVAL_MS,
    expires_at_ms: offlineExpiresAtMs,
    nonce
  };

  const payloadB64 = utf8ToBase64Url(JSON.stringify(payload));
  const signatureB64 = await signLicensePayload(env.LICENSE_SIGNING_PRIVATE_KEY_JWK, payloadB64);

  return jsonResponse(
    {
      ok: true,
      payload_b64: payloadB64,
      signature_b64: signatureB64,
      server_time_ms: nowMs,
      license_status: eff.effectiveStatus,
      license_type: eff.licenseType,
      is_lifetime: eff.isLifetime,
      license_expires_at: eff.expiresAt,
      status_reason: eff.statusReason,
      custom_price: device.custom_price || "",
      effective_price: device.custom_price || settings.purchase_price || "",
      currency: settings.currency || "INR"
    },
    200,
    true
  );
}

async function resolveDeviceStatus(env, deviceId, nowMs = Date.now()) {
  const device = await env.MY_DB.prepare(
    "SELECT device_id, status, status_reason FROM devices WHERE device_id = ?"
  ).bind(deviceId).first();
  if (!device) {
    return {
      effectiveStatus: "PENDING_PAYMENT",
      statusReason: "",
      licenseKey: "",
      licenseType: "",
      isLifetime: false,
      expiresAt: null
    };
  }

  const license = await env.MY_DB.prepare(
    `SELECT id, license_key, status, license_type, status_reason, expires_at, is_lifetime
     FROM licenses
     WHERE active_device_id = ?
     ORDER BY id DESC LIMIT 1`
  ).bind(deviceId).first();

  let effectiveStatus = device.status || "PENDING_PAYMENT";
  let statusReason = device.status_reason || "";
  let licenseKey = "";
  let licenseType = "";
  let isLifetime = false;
  let expiresAt = null;

  if (license) {
    licenseKey = license.license_key;
    licenseType = license.license_type || "";
    expiresAt = license.expires_at || null;
    isLifetime = license.is_lifetime === 1 || !expiresAt;

    if (license.status === "REVOKED" || device.status === "REVOKED") {
      effectiveStatus = "REVOKED";
      statusReason = license.status_reason || device.status_reason || "Access revoked by owner.";
    } else if (license.status === "SUSPENDED" || device.status === "SUSPENDED") {
      effectiveStatus = "SUSPENDED";
      statusReason = license.status_reason || device.status_reason || "Access blocked by owner.";
    } else if (license.status === "ACTIVE" && device.status === "ACTIVE") {
      if (!isLifetime && expiresAt) {
        const expMs = Date.parse(expiresAt);
        if (Number.isFinite(expMs) && expMs <= nowMs) {
          effectiveStatus = "EXPIRED";
          statusReason = `License expired on ${expiresAt.slice(0, 10)}.`;
        } else {
          effectiveStatus = "ACTIVE";
        }
      } else {
        effectiveStatus = "ACTIVE";
      }
    } else if (license.status === "EXPIRED") {
      effectiveStatus = "EXPIRED";
      statusReason = license.status_reason || "License has expired.";
    }
  } else if (device.status === "ACTIVE") {
    effectiveStatus = "TRANSFER_REQUIRED";
    statusReason = "This authorization is active on another device. Contact owner to transfer.";
  }

  return { effectiveStatus, statusReason, licenseKey, licenseType, isLifetime, expiresAt };
}

async function handleDeviceMobileUploadLink(request, env, origin) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `mlink:${ip}`, 30, 300))) {
    return jsonResponse({ ok: false, error: "Too many link requests. Try again shortly." }, 429, true);
  }

  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, true);

  const deviceId = cleanStr(body.device_id, 128);
  const deviceSignatureB64 = cleanStr(body.device_signature, 512);
  const timestampMs = Number(body.timestamp_ms || 0);

  if (!isValidDeviceId(deviceId) || !deviceSignatureB64 || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return jsonResponse({ ok: false, error: "Device cryptographic signature is required." }, 401, true);
  }
  if (Math.abs(Date.now() - timestampMs) > 15 * 60 * 1000) {
    return jsonResponse({ ok: false, error: "Device clock is out of sync. Check date/time and retry." }, 401, true);
  }

  const device = await env.MY_DB.prepare(
    "SELECT device_id, activation_code, public_key_spki FROM devices WHERE device_id = ?"
  ).bind(deviceId).first();
  if (!device) {
    return jsonResponse({ ok: false, error: "Device not registered." }, 404, true);
  }

  const sigValid = await verifyDeviceSignature(
    device.public_key_spki,
    `${deviceId}:sv1:mobile:${timestampMs}`,
    deviceSignatureB64
  );
  if (!sigValid) {
    return jsonResponse({ ok: false, error: "Device ownership signature verification failed." }, 401, true);
  }

  const rawToken = randomHex(24);
  const tokenHash = await sha256Hex(rawToken);
  const nowMs = Date.now();
  const expiresAt = nowMs + MOBILE_TOKEN_TTL_MS;

  await env.MY_DB.prepare("DELETE FROM mobile_upload_tokens WHERE expires_at < ?").bind(nowMs).run();
  await env.MY_DB.prepare(
    `INSERT INTO mobile_upload_tokens (token_hash, device_id, activation_code, expires_at)
     VALUES (?, ?, ?, ?)`
  ).bind(tokenHash, device.device_id, device.activation_code, expiresAt).run();

  return jsonResponse(
    {
      ok: true,
      upload_url: `${origin}/pay/${rawToken}`,
      activation_code: device.activation_code,
      expires_at: expiresAt
    },
    200,
    true
  );
}

async function handlePaymentSubmit(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `pay:${ip}`, 20, 600))) {
    return jsonResponse({ ok: false, error: "Too many submissions. Please wait a few minutes." }, 429, true);
  }

  const body = await readJsonBody(request, 1250000);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload or screenshot too large." }, 400, true);

  const deviceId = cleanStr(body.device_id, 128);
  const paymentReference = cleanStr(body.payment_reference, 120);
  const deviceSignatureB64 = cleanStr(body.device_signature, 512);
  const timestampMs = Number(body.timestamp_ms || 0);

  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400, true);
  }
  if (!deviceSignatureB64 || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return jsonResponse({ ok: false, error: "Device cryptographic ownership proof is required." }, 401, true);
  }
  if (Math.abs(Date.now() - timestampMs) > 15 * 60 * 1000) {
    return jsonResponse({ ok: false, error: "Device clock is out of sync or request expired. Retry." }, 401, true);
  }

  const device = await env.MY_DB.prepare(
    "SELECT device_id, activation_code, public_key_spki, status, custom_price FROM devices WHERE device_id = ?"
  ).bind(deviceId).first();
  if (!device) {
    return jsonResponse({ ok: false, error: "Device is not registered yet." }, 404, true);
  }

  // Strict SmartView v1 signed payload binding device + UTR + timestamp
  const sigValid = await verifyDeviceSignature(
    device.public_key_spki,
    `${deviceId}:sv1:${paymentReference}:${timestampMs}`,
    deviceSignatureB64
  );
  if (!sigValid) {
    return jsonResponse({ ok: false, error: "Device ownership signature verification failed." }, 401, true);
  }

  return await processActivationSubmission(env, device, body);
}

async function handleMobileInfo(url, env) {
  const token = cleanStr(url.searchParams.get("token"), 128);
  if (!token || token.length < 32) {
    return jsonResponse({ ok: false, error: "Invalid upload link." }, 400, true);
  }
  const tokenHash = await sha256Hex(token);
  const nowMs = Date.now();
  const row = await env.MY_DB.prepare(
    `SELECT t.device_id, t.activation_code, t.expires_at, d.status, d.custom_price,
            d.device_model, d.platform
     FROM mobile_upload_tokens t
     JOIN devices d ON d.device_id = t.device_id
     WHERE t.token_hash = ?`
  ).bind(tokenHash).first();

  if (!row || row.expires_at < nowMs) {
    return jsonResponse({ ok: false, error: "This upload link has expired. Generate a new QR code on your TV." }, 404, true);
  }

  const settings = await loadAppSettings(env);
  return jsonResponse(
    {
      ok: true,
      activation_code: row.activation_code,
      status: row.status,
      device_label: row.device_model || row.platform || "SmartView Device",
      expires_at: row.expires_at,
      purchase_price: "",
      currency: settings.currency || "INR",
      whatsapp_number: DEFAULT_WHATSAPP_NUMBER,
      whatsapp_url: DEFAULT_WHATSAPP_URL,
      contact_name: DEFAULT_CONTACT_NAME,
      approval_message: DEFAULT_INSTRUCTIONS,
      payment_instructions: sanitizePublicInstructions(settings.payment_instructions),
      allow_payment_proof: false
    },
    200,
    true
  );
}

async function handleMobileSubmit(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `mobpay:${ip}`, 20, 600))) {
    return jsonResponse({ ok: false, error: "Too many submissions. Please wait a few minutes." }, 429, true);
  }

  const body = await readJsonBody(request, 1250000);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload or screenshot too large." }, 400, true);

  const token = cleanStr(body.token, 128);
  if (!token || token.length < 32) {
    return jsonResponse({ ok: false, error: "Invalid upload link." }, 400, true);
  }

  const tokenHash = await sha256Hex(token);
  const tokenRow = await env.MY_DB.prepare(
    "SELECT device_id, expires_at FROM mobile_upload_tokens WHERE token_hash = ?"
  ).bind(tokenHash).first();
  if (!tokenRow || tokenRow.expires_at < Date.now()) {
    return jsonResponse({ ok: false, error: "Upload link expired. Please scan a fresh QR code from SmartView." }, 401, true);
  }

  const device = await env.MY_DB.prepare(
    "SELECT device_id, activation_code, status, custom_price FROM devices WHERE device_id = ?"
  ).bind(tokenRow.device_id).first();
  if (!device) {
    return jsonResponse({ ok: false, error: "Associated device not found." }, 404, true);
  }

  return await processActivationSubmission(env, device, body);
}

async function processActivationSubmission(env, device, body) {
  const customerName = cleanStr(body.customer_name, 120);
  const customerContact = cleanStr(body.customer_contact || body.customer_mobile, 120);
  const customerEmail = cleanStr(body.customer_email, 160);
  const paymentReference = cleanStr(body.payment_reference, 120);
  const notes = cleanStr(body.notes || body.customer_message, 500);
  const screenshotBase64 = typeof body.screenshot_base64 === "string" ? body.screenshot_base64.trim() : "";
  const screenshotMime = cleanStr(body.screenshot_mime, 40).toLowerCase();

  if (device.status === "ACTIVE") {
    return jsonResponse({ ok: true, license_status: "ACTIVE", message: "This device is already approved." }, 200, true);
  }
  if (device.status === "REVOKED") {
    return jsonResponse({ ok: false, error: "This device has been blocked/revoked. Contact the owner." }, 403, true);
  }
  if (device.status === "SUSPENDED") {
    return jsonResponse({ ok: false, error: "This device is currently blocked. Contact the owner." }, 403, true);
  }

  const settings = await loadAppSettings(env);
  const proofEnabled = settings.allow_payment_proof !== 0;

  if (!proofEnabled && (paymentReference || screenshotBase64)) {
    return jsonResponse(
      { ok: false, error: "Payment proof submission is currently disabled by the owner." },
      403,
      true
    );
  }

  // Validate NONEMPTY payment reference length and duplicates only.
  // Empty payment reference is explicitly permitted so all optional fields may be blank.
  if (paymentReference) {
    if (paymentReference.length < 4 || paymentReference.length > 80) {
      return jsonResponse(
        { ok: false, error: "Transaction ID must be 4–80 characters, or leave it empty." },
        400,
        true
      );
    }
    const normalizedRef = paymentReference.trim().toUpperCase();
    const duplicate = await env.MY_DB.prepare(
      `SELECT id, device_id, status FROM payments
       WHERE TRIM(payment_reference) != ''
         AND UPPER(TRIM(payment_reference)) = ?
         AND status IN ('SUBMITTED', 'APPROVED')
       LIMIT 1`
    ).bind(normalizedRef).first();

    if (duplicate) {
      const msg =
        duplicate.device_id === device.device_id
          ? "This transaction ID was already submitted for this device and is awaiting review."
          : "This transaction ID has already been used for another activation.";
      return jsonResponse({ ok: false, error: msg }, 409, true);
    }
  }

  // Validate optional screenshot attachment (magic bytes + MIME + size cap)
  let validatedScreenshot = null;
  if (screenshotBase64) {
    validatedScreenshot = decodeAndValidateScreenshot(screenshotBase64, screenshotMime);
    if (validatedScreenshot.error) {
      return jsonResponse({ ok: false, error: validatedScreenshot.error }, 400, true);
    }
  }

  const effectivePriceStr = device.custom_price || settings.purchase_price || "0";
  const amount = parseFloat(effectivePriceStr) || 0;
  const currency = settings.currency || "INR";
  const nowIso = new Date().toISOString();

  // Insert payment submission row (NEVER auto-approves!)
  const payInsert = await env.MY_DB.prepare(
    `INSERT INTO payments (
       device_id, activation_code, customer_name, customer_contact, customer_email,
       payment_method, payment_reference, amount, currency, notes, status,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'UPI', ?, ?, ?, ?, 'SUBMITTED', ?, ?)`
  ).bind(
    device.device_id,
    device.activation_code,
    customerName,
    customerContact,
    customerEmail,
    paymentReference,
    amount,
    currency,
    notes,
    nowIso,
    nowIso
  ).run();

  const paymentId = payInsert?.meta?.last_row_id || null;
  let screenshotId = null;

  if (validatedScreenshot && paymentId) {
    const ssInsert = await env.MY_DB.prepare(
      `INSERT INTO payment_screenshots (device_id, payment_id, mime_type, file_size, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(
      device.device_id,
      paymentId,
      validatedScreenshot.mime,
      validatedScreenshot.bytes.byteLength,
      validatedScreenshot.bytes,
      nowIso
    ).run();
    screenshotId = ssInsert?.meta?.last_row_id || null;
    if (screenshotId) {
      await env.MY_DB.prepare("UPDATE payments SET screenshot_id = ? WHERE id = ?")
        .bind(screenshotId, paymentId)
        .run();
    }
  }

  await env.MY_DB.prepare(
    `UPDATE devices
     SET status = 'PAYMENT_SUBMITTED',
         status_reason = 'Activation request received. Awaiting owner approval.',
         customer_name = COALESCE(NULLIF(?, ''), customer_name),
         customer_contact = COALESCE(NULLIF(?, ''), customer_contact),
         customer_email = COALESCE(NULLIF(?, ''), customer_email),
         notes = COALESCE(NULLIF(?, ''), notes),
         updated_at = ?
     WHERE device_id = ?`
  ).bind(customerName, customerContact, customerEmail, notes, nowIso, device.device_id).run();

  return jsonResponse(
    {
      ok: true,
      license_status: "PAYMENT_SUBMITTED",
      activation_code: device.activation_code,
      payment_id: paymentId,
      screenshot_attached: Boolean(screenshotId),
      message: "Activation request submitted. SmartView will unlock automatically once approved by the owner."
    },
    200,
    true
  );
}

function decodeAndValidateScreenshot(rawInput, declaredMime) {
  let b64 = rawInput;
  let mime = declaredMime;
  const dataUrlMatch = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([\s\S]+)$/i.exec(rawInput);
  if (dataUrlMatch) {
    mime = dataUrlMatch[1].toLowerCase() === "image/jpg" ? "image/jpeg" : dataUrlMatch[1].toLowerCase();
    b64 = dataUrlMatch[2].replace(/\s+/g, "");
  } else {
    if (mime === "image/jpg") mime = "image/jpeg";
    b64 = rawInput.replace(/\s+/g, "");
  }

  if (!ALLOWED_SCREENSHOT_MIMES.has(mime)) {
    return { error: "Only JPG, PNG, and WEBP screenshots are supported." };
  }
  if (b64.length > Math.ceil(MAX_SCREENSHOT_BYTES * 1.38) + 64) {
    return { error: "Screenshot exceeds maximum allowed size (700 KB after compression)." };
  }

  let bytes;
  try {
    bytes = base64ToBytes(b64);
  } catch (_) {
    return { error: "Invalid screenshot image encoding." };
  }
  if (!bytes || bytes.byteLength < 32 || bytes.byteLength > MAX_SCREENSHOT_BYTES) {
    return { error: "Screenshot must be between 32 bytes and 700 KB." };
  }

  // Verify real file magic bytes to prevent disguised uploads
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng =
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  const isWebp =
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;

  if (mime === "image/jpeg" && !isJpeg) return { error: "Uploaded file is not a valid JPG image." };
  if (mime === "image/png" && !isPng) return { error: "Uploaded file is not a valid PNG image." };
  if (mime === "image/webp" && !isWebp) return { error: "Uploaded file is not a valid WEBP image." };

  return { bytes, mime };
}

// ============================================================================
// Owner Admin Authentication (PBKDF2-SHA256 + HttpOnly Cookie + CSRF)
// ============================================================================

async function isBootstrapRequired(env) {
  if (String(env.ALLOW_ADMIN_BOOTSTRAP || "").toLowerCase() !== "true") return false;
  if (env.ADMIN_PASSWORD_HASH) return false;
  const countRow = await env.MY_DB.prepare("SELECT COUNT(*) AS cnt FROM admin_accounts").first();
  return !countRow || countRow.cnt === 0;
}

async function handleAdminMe(request, env) {
  const bootstrapNeeded = await isBootstrapRequired(env);
  const auth = await requireAdminSession(request, env, false);
  if (auth.errorResponse) {
    return jsonResponse({ ok: true, authenticated: false, bootstrap_required: bootstrapNeeded });
  }
  return jsonResponse({
    ok: true,
    authenticated: true,
    bootstrap_required: false,
    username: auth.session.username,
    csrf_token: auth.session.csrf_token
  });
}

async function handleAdminBootstrap(request, env) {
  if (!isSameOriginRequest(request)) {
    return jsonResponse({ ok: false, error: "Invalid request origin." }, 403);
  }
  if (!(await isBootstrapRequired(env))) {
    return jsonResponse({ ok: false, error: "Admin bootstrap is disabled or an owner account is already configured." }, 403);
  }

  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const username = cleanStr(body.username, 64);
  const password = typeof body.password === "string" ? body.password : "";
  if (username.length < 3 || password.length < 10) {
    return jsonResponse({ ok: false, error: "Username (3+ chars) and strong password (10+ chars) are required." }, 400);
  }

  const passwordHash = await hashPasswordPbkdf2(password);
  const nowIso = new Date().toISOString();

  const res = await env.MY_DB.prepare(
    `INSERT INTO admin_accounts (username, password_hash, role, is_active, created_at, updated_at)
     SELECT ?, ?, 'OWNER', 1, ?, ?
     WHERE NOT EXISTS (SELECT 1 FROM admin_accounts)`
  ).bind(username, passwordHash, nowIso, nowIso).run();

  if (!res.meta || res.meta.changes !== 1) {
    return jsonResponse({ ok: false, error: "Admin account already exists." }, 409);
  }

  await writeAuditLog(env, username, "ADMIN_BOOTSTRAP", "", "", "Initial owner account created", getClientIp(request));
  return await createAdminSessionResponse(request, env, username);
}

async function handleAdminLogin(request, env) {
  if (!isSameOriginRequest(request)) {
    return jsonResponse({ ok: false, error: "Invalid request origin." }, 403);
  }
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `admin_login:${ip}`, 10, 600))) {
    return jsonResponse({ ok: false, error: "Too many login attempts. Wait 10 minutes." }, 429);
  }

  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const username = cleanStr(body.username, 64);
  const password = typeof body.password === "string" ? body.password : "";
  if (!username || !password) {
    return jsonResponse({ ok: false, error: "Username and password are required." }, 400);
  }

  let valid = false;
  if (env.ADMIN_PASSWORD_HASH) {
    const expectedUser = (env.ADMIN_USERNAME || "admin").trim();
    if (constantTimeEqual(username, expectedUser)) {
      valid = await verifyPasswordPbkdf2(password, env.ADMIN_PASSWORD_HASH);
    }
  } else {
    const acct = await env.MY_DB.prepare(
      "SELECT username, password_hash, is_active FROM admin_accounts WHERE username = ?"
    ).bind(username).first();
    if (acct && acct.is_active === 1) {
      valid = await verifyPasswordPbkdf2(password, acct.password_hash);
    }
  }

  if (!valid) {
    await writeAuditLog(env, username, "ADMIN_LOGIN_FAILED", "", "", "Invalid credentials", ip);
    return jsonResponse({ ok: false, error: "Invalid username or password." }, 401);
  }

  await writeAuditLog(env, username, "ADMIN_LOGIN", "", "", "Owner logged in", ip);
  return await createAdminSessionResponse(request, env, username);
}

async function createAdminSessionResponse(request, env, username) {
  const sessionToken = randomHex(32);
  const sessionHash = await sha256Hex(sessionToken);
  const csrfToken = randomHex(24);
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAt = nowSec + SESSION_TTL_SEC;
  const ip = getClientIp(request);
  const ua = (request.headers.get("User-Agent") || "").slice(0, 180);

  await env.MY_DB.prepare("DELETE FROM admin_sessions WHERE expires_at < ?").bind(nowSec).run();
  await env.MY_DB.prepare(
    `INSERT INTO admin_sessions (session_token_hash, csrf_token, username, ip_address, user_agent, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(sessionHash, csrfToken, username, ip, ua, expiresAt).run();

  const headers = baseSecurityHeaders("application/json; charset=utf-8");
  headers.set(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=${sessionToken}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_SEC}`
  );
  return new Response(
    JSON.stringify({ ok: true, authenticated: true, username, csrf_token: csrfToken }),
    { status: 200, headers }
  );
}

async function handleAdminLogout(request, env) {
  const token = getCookie(request, SESSION_COOKIE_NAME);
  if (token) {
    const tokenHash = await sha256Hex(token);
    await env.MY_DB.prepare("DELETE FROM admin_sessions WHERE session_token_hash = ?").bind(tokenHash).run();
  }
  const headers = baseSecurityHeaders("application/json; charset=utf-8");
  headers.set(
    "Set-Cookie",
    `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`
  );
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
}

async function requireAdminSession(request, env, requireCsrf) {
  const token = getCookie(request, SESSION_COOKIE_NAME);
  if (!token) {
    return { errorResponse: jsonResponse({ ok: false, error: "Authentication required." }, 401) };
  }
  const tokenHash = await sha256Hex(token);
  const nowSec = Math.floor(Date.now() / 1000);
  const sess = await env.MY_DB.prepare(
    "SELECT username, csrf_token, expires_at FROM admin_sessions WHERE session_token_hash = ?"
  ).bind(tokenHash).first();

  if (!sess || sess.expires_at < nowSec) {
    return { errorResponse: jsonResponse({ ok: false, error: "Session expired. Please sign in again." }, 401) };
  }

  if (requireCsrf) {
    if (!isSameOriginRequest(request)) {
      return { errorResponse: jsonResponse({ ok: false, error: "Cross-origin admin request blocked." }, 403) };
    }
    const headerCsrf = request.headers.get("X-CSRF-Token") || "";
    if (!constantTimeEqual(headerCsrf, sess.csrf_token)) {
      return { errorResponse: jsonResponse({ ok: false, error: "Invalid CSRF token." }, 403) };
    }
  }

  return { session: sess };
}

// ============================================================================
// Protected Owner Admin API Endpoints
// ============================================================================

async function handleAdminDashboard(env) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const recentIso = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
  const stats = await env.MY_DB.prepare(
    `SELECT
       COUNT(*) AS total_devices,
       SUM(CASE WHEN d.status = 'ACTIVE' AND (l.is_lifetime = 1 OR l.expires_at IS NULL OR l.expires_at > ?) THEN 1 ELSE 0 END) AS active_devices,
       SUM(CASE WHEN d.status = 'ACTIVE' AND (l.is_lifetime = 1 OR l.expires_at IS NULL) THEN 1 ELSE 0 END) AS lifetime_devices,
       SUM(CASE WHEN d.last_verified_at IS NOT NULL AND d.last_verified_at >= ? THEN 1 ELSE 0 END) AS online_recent_devices,
       SUM(CASE WHEN d.status IN ('PAYMENT_SUBMITTED', 'PENDING_PAYMENT') THEN 1 ELSE 0 END) AS pending_devices,
       SUM(CASE WHEN d.status = 'PAYMENT_SUBMITTED' THEN 1 ELSE 0 END) AS pending_review,
       SUM(CASE WHEN d.status IN ('SUSPENDED', 'REVOKED') THEN 1 ELSE 0 END) AS blocked_devices,
       SUM(CASE WHEN d.status = 'ACTIVE' AND l.is_lifetime = 0 AND l.expires_at IS NOT NULL AND l.expires_at <= ? THEN 1 ELSE 0 END) AS expired_devices,
       SUM(CASE WHEN d.status = 'REJECTED' THEN 1 ELSE 0 END) AS rejected_devices
     FROM devices d
     LEFT JOIN licenses l ON l.active_device_id = d.device_id`
  ).bind(nowIso, recentIso, nowIso).first();

  const payStats = await env.MY_DB.prepare(
    `SELECT COUNT(*) AS total_submissions,
            COALESCE(SUM(CASE WHEN status = 'APPROVED' THEN amount ELSE 0 END), 0) AS approved_payment_sum
     FROM payments`
  ).first();

  const rev = await env.MY_DB.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN license_type = 'PAID_ONE_TIME' THEN amount_paid ELSE 0 END), 0) AS total_revenue,
       SUM(CASE WHEN license_type = 'COMPLIMENTARY' THEN 1 ELSE 0 END) AS complimentary_count,
       COUNT(*) AS total_licenses
     FROM licenses`
  ).first();

  const settings = await loadAppSettings(env);

  return jsonResponse({
    ok: true,
    summary: {
      total_devices: stats?.total_devices || 0,
      pending_devices: stats?.pending_devices || 0,
      pending_review: stats?.pending_review || 0,
      active_devices: stats?.active_devices || 0,
      lifetime_devices: stats?.lifetime_devices || 0,
      online_recent_devices: stats?.online_recent_devices || 0,
      blocked_devices: stats?.blocked_devices || 0,
      expired_devices: stats?.expired_devices || 0,
      rejected_devices: stats?.rejected_devices || 0,
      payment_submissions: payStats?.total_submissions || 0,
      complimentary_count: rev?.complimentary_count || 0,
      total_licenses: rev?.total_licenses || 0,
      total_revenue: Math.max(rev?.total_revenue || 0, payStats?.approved_payment_sum || 0),
      currency: settings.currency || "INR"
    },
    settings
  });
}

async function handleAdminDevices(url, env) {
  const q = (url.searchParams.get("q") || "").trim().toLowerCase();
  const statusFilter = (url.searchParams.get("status") || "ALL").trim().toUpperCase();
  const format = (url.searchParams.get("format") || "json").trim().toLowerCase();
  const nowIso = new Date().toISOString();

  let sql = `
    SELECT
      d.device_id, d.activation_code, d.device_name, d.device_model,
      d.android_version, d.app_version, d.platform, d.status, d.status_reason,
      d.customer_name, d.customer_contact, d.customer_email, d.custom_price,
      d.notes, d.last_verified_at, d.created_at, d.updated_at,
      l.license_key, l.status AS license_status, l.license_type, l.amount_paid,
      l.currency AS license_currency, l.complimentary_reason, l.approved_at,
      l.expires_at, l.is_lifetime,
      (SELECT p.id FROM payments p WHERE p.device_id = d.device_id ORDER BY p.id DESC LIMIT 1) AS latest_payment_id,
      (SELECT p.payment_reference FROM payments p WHERE p.device_id = d.device_id ORDER BY p.id DESC LIMIT 1) AS latest_payment_ref,
      (SELECT p.status FROM payments p WHERE p.device_id = d.device_id ORDER BY p.id DESC LIMIT 1) AS latest_payment_status,
      (SELECT p.screenshot_id FROM payments p WHERE p.device_id = d.device_id AND p.screenshot_id IS NOT NULL ORDER BY p.id DESC LIMIT 1) AS latest_screenshot_id,
      COALESCE((SELECT COUNT(*) FROM device_iptv_configs c WHERE c.device_id = d.device_id), 0) AS iptv_source_count,
      COALESCE((SELECT COUNT(*) FROM device_iptv_configs c WHERE c.device_id = d.device_id AND c.enabled = 1), 0) AS iptv_enabled_count,
      COALESCE((SELECT pol.config_revision FROM device_iptv_policies pol WHERE pol.device_id = d.device_id), 0) AS iptv_config_revision,
      (SELECT MAX(c.last_synced_at) FROM device_iptv_configs c WHERE c.device_id = d.device_id) AS iptv_last_synced_at,
      COALESCE((SELECT dp.display_mode FROM device_display_policies dp WHERE dp.device_id = d.device_id), '') AS display_mode,
      COALESCE((SELECT ps.permission_revision FROM device_permission_sync_state ps WHERE ps.device_id = d.device_id), 0) AS permission_revision,
      (SELECT ps.sync_status FROM device_permission_sync_state ps WHERE ps.device_id = d.device_id) AS permission_sync_status,
      (SELECT ps.last_synced_at FROM device_permission_sync_state ps WHERE ps.device_id = d.device_id) AS permission_last_synced_at,
      (SELECT MAX(cs.last_catalog_refresh_at) FROM device_catalog_sync_state cs WHERE cs.device_id = d.device_id) AS catalog_last_refresh_at
    FROM devices d
    LEFT JOIN licenses l ON l.active_device_id = d.device_id
    WHERE 1=1
  `;
  const binds = [];

  if (statusFilter === "EXPIRED") {
    sql += " AND d.status = 'ACTIVE' AND l.is_lifetime = 0 AND l.expires_at IS NOT NULL AND l.expires_at <= ?";
    binds.push(nowIso);
  } else if (statusFilter === "ACTIVE") {
    sql += " AND d.status = 'ACTIVE' AND (l.is_lifetime = 1 OR l.expires_at IS NULL OR l.expires_at > ?)";
    binds.push(nowIso);
  } else if (statusFilter === "BLOCKED") {
    sql += " AND d.status IN ('SUSPENDED', 'REVOKED')";
  } else if (statusFilter === "PENDING") {
    sql += " AND d.status IN ('PENDING_PAYMENT', 'PAYMENT_SUBMITTED')";
  } else if (statusFilter && statusFilter !== "ALL") {
    sql += " AND d.status = ?";
    binds.push(statusFilter);
  }

  if (q) {
    const like = `%${q}%`;
    sql += ` AND (
      LOWER(d.device_id) LIKE ? OR
      LOWER(d.activation_code) LIKE ? OR
      LOWER(d.customer_name) LIKE ? OR
      LOWER(d.customer_contact) LIKE ? OR
      LOWER(d.customer_email) LIKE ? OR
      LOWER(d.device_model) LIKE ? OR
      LOWER(d.platform) LIKE ? OR
      EXISTS (SELECT 1 FROM payments p2 WHERE p2.device_id = d.device_id AND LOWER(p2.payment_reference) LIKE ?)
    )`;
    binds.push(like, like, like, like, like, like, like, like);
  }
  sql += " ORDER BY d.updated_at DESC LIMIT 300";

  const rows = (await env.MY_DB.prepare(sql).bind(...binds).all()).results || [];

  // Derive display effective_status for expired licenses
  const enriched = rows.map((r) => {
    const expired = r.status === "ACTIVE" && r.is_lifetime === 0 && r.expires_at && r.expires_at <= nowIso;
    return { ...r, effective_status: expired ? "EXPIRED" : r.status };
  });

  if (format === "csv") {
    const header = [
      "activation_code", "device_id", "platform", "effective_status", "customer_name",
      "customer_contact", "customer_email", "custom_price", "device_model", "app_version",
      "license_key", "license_type", "is_lifetime", "expires_at", "amount_paid",
      "latest_payment_ref", "last_verified_at", "created_at"
    ];
    const lines = [header.join(",")];
    for (const r of enriched) {
      lines.push(header.map((col) => csvEscape(r[col])).join(","));
    }
    const headers = baseSecurityHeaders("text/csv; charset=utf-8");
    headers.set("Content-Disposition", 'attachment; filename="smartview_devices.csv"');
    return new Response(lines.join("\n"), { status: 200, headers });
  }

  return jsonResponse({ ok: true, devices: enriched });
}

async function handleAdminPayments(url, env) {
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "200", 10) || 200, 1), 500);
  const rows = (
    await env.MY_DB.prepare(
      `SELECT p.id, p.device_id, p.activation_code, p.customer_name, p.customer_contact,
              p.customer_email, p.payment_method, p.payment_reference, p.amount, p.currency,
              p.notes, p.status, p.screenshot_id, p.reviewed_by, p.review_reason,
              p.reviewed_at, p.created_at, d.platform, d.device_model
       FROM payments p
       LEFT JOIN devices d ON d.device_id = p.device_id
       ORDER BY p.id DESC LIMIT ?`
    ).bind(limit).all()
  ).results || [];
  return jsonResponse({ ok: true, payments: rows });
}

async function handleAdminPaymentScreenshot(idStr, env) {
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id) || id <= 0) {
    return jsonResponse({ ok: false, error: "Invalid screenshot id." }, 400);
  }
  const row = await env.MY_DB.prepare(
    "SELECT mime_type, data FROM payment_screenshots WHERE id = ?"
  ).bind(id).first();
  if (!row || !row.data) {
    return jsonResponse({ ok: false, error: "Screenshot not found." }, 404);
  }
  const raw = row.data;
  const bytes =
    raw instanceof Uint8Array
      ? raw
      : raw instanceof ArrayBuffer
        ? new Uint8Array(raw)
        : Array.isArray(raw)
          ? new Uint8Array(raw)
          : new Uint8Array(0);

  const headers = baseSecurityHeaders(row.mime_type || "application/octet-stream");
  headers.set("Content-Disposition", `inline; filename="smartview-proof-${id}"`);
  return new Response(bytes, { status: 200, headers });
}

async function buildDeviceApprovalSummary(env, deviceId) {
  const sources = (
    await env.MY_DB.prepare(
      "SELECT source_key, source_type, display_name, enabled, revision, sync_status FROM device_iptv_configs WHERE device_id = ? ORDER BY id ASC"
    ).bind(deviceId).all()
  ).results || [];
  const catalogStates = (
    await env.MY_DB.prepare(
      "SELECT * FROM device_catalog_sync_state WHERE device_id = ?"
    ).bind(deviceId).all()
  ).results || [];
  const rules = (
    await env.MY_DB.prepare(
      "SELECT source_key, content_type, mode, selected_ids_json, selected_categories_json FROM device_content_permissions WHERE device_id = ?"
    ).bind(deviceId).all()
  ).results || [];

  const totals = {
    live: { total: 0, allowed: 0, blocked: 0, mode: "DISABLE_ALL" },
    movie: { total: 0, allowed: 0, blocked: 0, mode: "DISABLE_ALL" },
    series: { total: 0, allowed: 0, blocked: 0, mode: "DISABLE_ALL" },
    catchup: { total: 0, allowed: 0, blocked: 0, mode: "DISABLE_ALL" }
  };

  for (const cs of catalogStates) {
    totals.live.total += Number(cs.live_count || 0);
    totals.movie.total += Number(cs.movie_count || 0);
    totals.series.total += Number(cs.series_count || 0);
    totals.catchup.total += Number(cs.catchup_count || 0);
  }

  for (const src of sources) {
    for (const ct of ["live", "movie", "series", "catchup"]) {
      const cs = catalogStates.find((c) => c.source_key === src.source_key);
      const count = cs ? Number(cs[`${ct}_count`] || 0) : 0;
      const rule = rules.find((r) => r.source_key === src.source_key && r.content_type === ct);
      const mode = rule ? rule.mode : "DISABLE_ALL";
      totals[ct].mode = mode;
      if (mode === "ALLOW_ALL") {
        totals[ct].allowed += count;
      } else if (mode === "DISABLE_ALL") {
        totals[ct].blocked += count;
      } else {
        let selIds = new Set();
        let selCats = new Set();
        try { selIds = new Set(JSON.parse(rule.selected_ids_json || "[]").map(String)); } catch (_) {}
        try { selCats = new Set(JSON.parse(rule.selected_categories_json || "[]").map(String)); } catch (_) {}
        if (count > 0) {
          const rows = (
            await env.MY_DB.prepare(
              "SELECT content_id, category_id FROM device_catalog_items WHERE device_id = ? AND source_key = ? AND content_type = ? LIMIT 10000"
            ).bind(deviceId, src.source_key, ct).all()
          ).results || [];
          for (const r of rows) {
            const matched = selIds.has(String(r.content_id)) || (r.category_id && selCats.has(String(r.category_id)));
            const isAllowed = mode === "ALLOW_SELECTED" ? matched : !matched;
            if (isAllowed) totals[ct].allowed += 1;
            else totals[ct].blocked += 1;
          }
        }
      }
    }
  }

  let catalogStatus = "NOT_LOADED";
  if (catalogStates.some((c) => c.sync_status === "ERROR")) catalogStatus = "ERROR";
  else if (catalogStates.some((c) => c.refresh_requested_at)) catalogStatus = "PENDING";
  else if (catalogStates.some((c) => c.sync_status === "SYNCED")) {
    const sum = totals.live.total + totals.movie.total + totals.series.total;
    catalogStatus = sum > 0 ? "SYNCED" : "EMPTY";
  }

  return {
    sources,
    catalog_status: catalogStatus,
    has_explicit_permissions: rules.length > 0,
    totals,
    catalog_states: catalogStates
  };
}

async function handleAdminDeviceApprovalSummary(url, env) {
  const deviceId = cleanStr(url.searchParams.get("device_id"), 128);
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400);
  }
  const summary = await buildDeviceApprovalSummary(env, deviceId);
  return jsonResponse({ ok: true, ...summary });
}

async function handleAdminDeviceApprove(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const deviceId = cleanStr(body.device_id, 128);
  const isComplimentary = Boolean(body.complimentary);
  const reason = cleanStr(body.reason, 300);
  const isLifetime = body.is_lifetime !== false && !body.expires_at;
  const expiresAtRaw = cleanStr(body.expires_at, 64);
  const requirePermissionsSaved = body.require_permissions_saved === true;
  const allowAllConfirmed = body.allow_all_confirmed === true;

  if (!deviceId) return jsonResponse({ ok: false, error: "device_id is required." }, 400);

  // Fail-closed pre-approval check: never silently approve unrestricted when owner required saved rules.
  if (requirePermissionsSaved && !allowAllConfirmed) {
    const summary = await buildDeviceApprovalSummary(env, deviceId);
    if (summary.sources.length === 0) {
      return jsonResponse({ ok: false, error: "Assign an IPTV source before approving with required configuration." }, 400);
    }
    if (!summary.has_explicit_permissions) {
      return jsonResponse({ ok: false, error: "Save content permissions in Manage Channels & Content before approving (or explicitly confirm Allow All)." }, 400);
    }
  }

  let expiresAtIso = null;
  if (!isLifetime && expiresAtRaw) {
    const parsedMs = Date.parse(expiresAtRaw);
    if (!Number.isFinite(parsedMs) || parsedMs <= Date.now()) {
      return jsonResponse({ ok: false, error: "Custom expiry date must be a valid future date/time." }, 400);
    }
    expiresAtIso = new Date(parsedMs).toISOString();
  }

  const device = await env.MY_DB.prepare("SELECT * FROM devices WHERE device_id = ?").bind(deviceId).first();
  if (!device) return jsonResponse({ ok: false, error: "Device not found." }, 404);

  // Check duplicate nonempty UTR across other approved devices
  if (!isComplimentary) {
    const latestSubmitted = await env.MY_DB.prepare(
      `SELECT id, payment_reference FROM payments
       WHERE device_id = ? AND status = 'SUBMITTED' AND TRIM(payment_reference) != ''
       ORDER BY id DESC LIMIT 1`
    ).bind(deviceId).first();

    if (latestSubmitted?.payment_reference) {
      const reusedElsewhere = await env.MY_DB.prepare(
        `SELECT id, device_id FROM payments
         WHERE TRIM(payment_reference) != ''
           AND UPPER(TRIM(payment_reference)) = ?
           AND status = 'APPROVED'
           AND device_id != ?
         LIMIT 1`
      ).bind(latestSubmitted.payment_reference.trim().toUpperCase(), deviceId).first();
      if (reusedElsewhere) {
        return jsonResponse({
          ok: false,
          error: `Duplicate UTR detected: "${latestSubmitted.payment_reference}" was already approved for another device.`
        }, 409);
      }
    }
  }

  const settings = await loadAppSettings(env);
  const defaultPrice = parseFloat(device.custom_price || settings.purchase_price || "0") || 0;
  const parsedAmount =
    body.amount_paid !== undefined && body.amount_paid !== ""
      ? parseFloat(body.amount_paid) || 0
      : isComplimentary
        ? 0
        : defaultPrice;
  const currency = cleanStr(body.currency, 12) || settings.currency || "INR";
  const licenseType = isComplimentary ? "COMPLIMENTARY" : "PAID_ONE_TIME";
  const finalReason = reason || (isComplimentary ? "Free activation by owner" : "Approved by owner");
  const nowIso = new Date().toISOString();

  const existingLicense = await env.MY_DB.prepare(
    "SELECT id, license_key FROM licenses WHERE active_device_id = ? ORDER BY id DESC LIMIT 1"
  ).bind(deviceId).first();

  const licenseKey = existingLicense?.license_key || `SVL-${randomCode(4)}-${randomCode(4)}-${randomCode(4)}`;
  const statements = [];

  if (existingLicense) {
    statements.push(
      env.MY_DB.prepare(
        `UPDATE licenses
         SET status = 'ACTIVE', license_type = ?, amount_paid = ?, currency = ?,
             complimentary_reason = ?, approved_by = ?, approved_at = ?,
             expires_at = ?, is_lifetime = ?, status_reason = ?, updated_at = ?
         WHERE id = ?`
      ).bind(
        licenseType, parsedAmount, currency,
        isComplimentary ? finalReason : "",
        session.username, nowIso,
        expiresAtIso, expiresAtIso ? 0 : 1,
        finalReason, nowIso, existingLicense.id
      )
    );
  } else {
    statements.push(
      env.MY_DB.prepare(
        `INSERT INTO licenses (
           license_key, active_device_id, status, license_type, amount_paid, currency,
           complimentary_reason, approved_by, approved_at, expires_at, is_lifetime,
           status_reason, created_at, updated_at
         ) VALUES (?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        licenseKey, deviceId, licenseType, parsedAmount, currency,
        isComplimentary ? finalReason : "",
        session.username, nowIso, expiresAtIso, expiresAtIso ? 0 : 1,
        finalReason, nowIso, nowIso
      )
    );
  }

  statements.push(
    env.MY_DB.prepare(
      "UPDATE devices SET status = 'ACTIVE', status_reason = ?, updated_at = ? WHERE device_id = ?"
    ).bind(
      isComplimentary ? `Free activation: ${finalReason}` : "Approved by owner",
      nowIso,
      deviceId
    )
  );

  statements.push(
    env.MY_DB.prepare(
      `UPDATE payments
       SET status = 'APPROVED', reviewed_by = ?, review_reason = ?, reviewed_at = ?, updated_at = ?
       WHERE device_id = ? AND status = 'SUBMITTED'`
    ).bind(session.username, finalReason, nowIso, nowIso, deviceId)
  );

  await env.MY_DB.batch(statements);
  await writeAuditLog(
    env,
    session.username,
    isComplimentary ? "DEVICE_APPROVED_FREE" : "DEVICE_APPROVED",
    deviceId,
    licenseKey,
    `${expiresAtIso ? "Expires " + expiresAtIso : "Lifetime"} · ${finalReason} · ${parsedAmount} ${currency}`,
    getClientIp(request)
  );

  return jsonResponse({
    ok: true,
    device_id: deviceId,
    license_key: licenseKey,
    status: "ACTIVE",
    is_lifetime: !expiresAtIso,
    expires_at: expiresAtIso
  });
}

async function handleAdminDeviceExtend(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const deviceId = cleanStr(body.device_id, 128);
  const isLifetime = Boolean(body.is_lifetime);
  const expiresAtRaw = cleanStr(body.expires_at, 64);
  if (!deviceId) return jsonResponse({ ok: false, error: "device_id is required." }, 400);

  const lic = await env.MY_DB.prepare(
    "SELECT id, license_key FROM licenses WHERE active_device_id = ? ORDER BY id DESC LIMIT 1"
  ).bind(deviceId).first();
  if (!lic) {
    return jsonResponse({ ok: false, error: "No license exists yet for this device. Use Approve first." }, 404);
  }

  let expiresAtIso = null;
  if (!isLifetime) {
    const parsedMs = Date.parse(expiresAtRaw);
    if (!Number.isFinite(parsedMs) || parsedMs <= Date.now()) {
      return jsonResponse({ ok: false, error: "Please provide a valid future expiry date." }, 400);
    }
    expiresAtIso = new Date(parsedMs).toISOString();
  }

  const nowIso = new Date().toISOString();
  const note = expiresAtIso ? `Extended until ${expiresAtIso.slice(0, 10)}` : "Converted to lifetime license";
  await env.MY_DB.batch([
    env.MY_DB.prepare(
      `UPDATE licenses
       SET status = 'ACTIVE', expires_at = ?, is_lifetime = ?, status_reason = ?, updated_at = ?
       WHERE id = ?`
    ).bind(expiresAtIso, isLifetime ? 1 : 0, note, nowIso, lic.id),
    env.MY_DB.prepare(
      "UPDATE devices SET status = 'ACTIVE', status_reason = ?, updated_at = ? WHERE device_id = ?"
    ).bind(note, nowIso, deviceId)
  ]);

  await writeAuditLog(env, session.username, "LICENSE_EXTENDED", deviceId, lic.license_key, note, getClientIp(request));
  return jsonResponse({ ok: true, device_id: deviceId, is_lifetime: isLifetime, expires_at: expiresAtIso });
}

async function handleAdminDevicePrice(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const deviceId = cleanStr(body.device_id, 128);
  const customPrice = cleanStr(body.custom_price, 32);
  if (!deviceId) return jsonResponse({ ok: false, error: "device_id is required." }, 400);

  const nowIso = new Date().toISOString();
  await env.MY_DB.prepare(
    "UPDATE devices SET custom_price = ?, updated_at = ? WHERE device_id = ?"
  ).bind(customPrice, nowIso, deviceId).run();

  await writeAuditLog(
    env,
    session.username,
    "DEVICE_PRICE_UPDATED",
    deviceId,
    "",
    customPrice ? `Custom price set to ${customPrice}` : "Cleared custom price (uses default)",
    getClientIp(request)
  );
  return jsonResponse({ ok: true, device_id: deviceId, custom_price: customPrice });
}

async function handleAdminDeviceReject(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const deviceId = cleanStr(body.device_id, 128);
  const reason = cleanStr(body.reason, 300) || "Activation request rejected by owner.";
  if (!deviceId) return jsonResponse({ ok: false, error: "device_id is required." }, 400);

  const nowIso = new Date().toISOString();
  await env.MY_DB.batch([
    env.MY_DB.prepare(
      "UPDATE devices SET status = 'REJECTED', status_reason = ?, updated_at = ? WHERE device_id = ?"
    ).bind(reason, nowIso, deviceId),
    env.MY_DB.prepare(
      `UPDATE payments
       SET status = 'REJECTED', reviewed_by = ?, review_reason = ?, reviewed_at = ?, updated_at = ?
       WHERE device_id = ? AND status = 'SUBMITTED'`
    ).bind(session.username, reason, nowIso, nowIso, deviceId)
  ]);

  await writeAuditLog(env, session.username, "PAYMENT_REJECTED", deviceId, "", reason, getClientIp(request));
  return jsonResponse({ ok: true, device_id: deviceId, status: "REJECTED" });
}

async function handleAdminDeviceSuspend(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const deviceId = cleanStr(body.device_id, 128);
  const reason = cleanStr(body.reason, 300) || "Device blocked by owner.";
  if (!deviceId) return jsonResponse({ ok: false, error: "device_id is required." }, 400);

  const nowIso = new Date().toISOString();
  await env.MY_DB.batch([
    env.MY_DB.prepare(
      "UPDATE devices SET status = 'SUSPENDED', status_reason = ?, updated_at = ? WHERE device_id = ?"
    ).bind(reason, nowIso, deviceId),
    env.MY_DB.prepare(
      "UPDATE licenses SET status = 'SUSPENDED', suspended_at = ?, status_reason = ?, updated_at = ? WHERE active_device_id = ?"
    ).bind(nowIso, reason, nowIso, deviceId)
  ]);

  await writeAuditLog(env, session.username, "DEVICE_BLOCKED", deviceId, "", reason, getClientIp(request));
  return jsonResponse({ ok: true, device_id: deviceId, status: "SUSPENDED" });
}

async function handleAdminDeviceReactivate(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const deviceId = cleanStr(body.device_id, 128);
  const reason = cleanStr(body.reason, 300) || "Device unblocked by owner.";
  if (!deviceId) return jsonResponse({ ok: false, error: "device_id is required." }, 400);

  const lic = await env.MY_DB.prepare(
    "SELECT id, license_key FROM licenses WHERE active_device_id = ? ORDER BY id DESC LIMIT 1"
  ).bind(deviceId).first();
  if (!lic) {
    return jsonResponse({ ok: false, error: "No license exists for this device. Use Approve instead." }, 404);
  }

  const nowIso = new Date().toISOString();
  await env.MY_DB.batch([
    env.MY_DB.prepare(
      "UPDATE licenses SET status = 'ACTIVE', status_reason = ?, updated_at = ? WHERE id = ?"
    ).bind(reason, nowIso, lic.id),
    env.MY_DB.prepare(
      "UPDATE devices SET status = 'ACTIVE', status_reason = ?, updated_at = ? WHERE device_id = ?"
    ).bind(reason, nowIso, deviceId)
  ]);

  await writeAuditLog(env, session.username, "DEVICE_UNBLOCKED", deviceId, lic.license_key, reason, getClientIp(request));
  return jsonResponse({ ok: true, device_id: deviceId, status: "ACTIVE" });
}

async function handleAdminDeviceRevoke(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const deviceId = cleanStr(body.device_id, 128);
  const reason = cleanStr(body.reason, 300) || "License permanently revoked by owner.";
  if (!deviceId) return jsonResponse({ ok: false, error: "device_id is required." }, 400);

  const nowIso = new Date().toISOString();
  await env.MY_DB.batch([
    env.MY_DB.prepare(
      "UPDATE devices SET status = 'REVOKED', status_reason = ?, updated_at = ? WHERE device_id = ?"
    ).bind(reason, nowIso, deviceId),
    env.MY_DB.prepare(
      "UPDATE licenses SET status = 'REVOKED', revoked_at = ?, status_reason = ?, updated_at = ? WHERE active_device_id = ?"
    ).bind(nowIso, reason, nowIso, deviceId)
  ]);

  await writeAuditLog(env, session.username, "DEVICE_REVOKED", deviceId, "", reason, getClientIp(request));
  return jsonResponse({ ok: true, device_id: deviceId, status: "REVOKED" });
}

async function handleAdminDeviceDelete(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const deviceId = cleanStr(body.device_id, 128);
  if (!deviceId) return jsonResponse({ ok: false, error: "device_id is required." }, 400);

  const dev = await env.MY_DB.prepare(
    "SELECT device_id, activation_code FROM devices WHERE device_id = ?"
  ).bind(deviceId).first();
  if (!dev) return jsonResponse({ ok: false, error: "Device not found." }, 404);

  await env.MY_DB.batch([
    env.MY_DB.prepare("DELETE FROM device_catalog_items WHERE device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM device_catalog_sync_state WHERE device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM device_content_permissions WHERE device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM device_permission_sync_state WHERE device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM device_display_policies WHERE device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM device_iptv_configs WHERE device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM device_iptv_policies WHERE device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM mobile_upload_tokens WHERE device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM payment_screenshots WHERE device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM payments WHERE device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM device_challenges WHERE device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM licenses WHERE active_device_id = ?").bind(deviceId),
    env.MY_DB.prepare("DELETE FROM devices WHERE device_id = ?").bind(deviceId)
  ]);

  await writeAuditLog(
    env,
    session.username,
    "DEVICE_DELETED",
    deviceId,
    "",
    `Deleted device ${dev.activation_code} and associated records`,
    getClientIp(request)
  );
  return jsonResponse({ ok: true, deleted_device_id: deviceId });
}

async function handleAdminDeviceTransfer(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const fromDeviceId = cleanStr(body.from_device_id, 128);
  const toIdentifier = cleanStr(body.to_device_id_or_code, 128);
  const reason = cleanStr(body.reason, 300) || "Customer hardware replacement transfer";

  if (!fromDeviceId || !toIdentifier) {
    return jsonResponse({ ok: false, error: "from_device_id and target device ID or SV-XXXX-XXXX code are required." }, 400);
  }
  if (/^ULTRA-/i.test(toIdentifier)) {
    return jsonResponse({ ok: false, error: "Legacy ULTRA- activation codes are invalid. Use a SmartView SV- code." }, 400);
  }

  const lic = await env.MY_DB.prepare(
    "SELECT id, license_key, status FROM licenses WHERE active_device_id = ? AND status IN ('ACTIVE', 'SUSPENDED') ORDER BY id DESC LIMIT 1"
  ).bind(fromDeviceId).first();
  if (!lic) {
    return jsonResponse({ ok: false, error: "No transferable license found on the source device." }, 404);
  }

  const target = await env.MY_DB.prepare(
    "SELECT device_id, activation_code, status FROM devices WHERE device_id = ? OR UPPER(activation_code) = UPPER(?)"
  ).bind(toIdentifier, toIdentifier).first();
  if (!target) {
    return jsonResponse({ ok: false, error: "Target device not found. Open SmartView on the new device first." }, 404);
  }
  if (target.device_id === fromDeviceId) {
    return jsonResponse({ ok: false, error: "Target device must be different from the current device." }, 400);
  }

  const targetExistingLic = await env.MY_DB.prepare(
    "SELECT id FROM licenses WHERE active_device_id = ? AND status = 'ACTIVE'"
  ).bind(target.device_id).first();
  if (targetExistingLic) {
    return jsonResponse({ ok: false, error: "Target device already has an active license." }, 409);
  }

  const nowIso = new Date().toISOString();
  await env.MY_DB.batch([
    env.MY_DB.prepare(
      `UPDATE devices
       SET status = 'TRANSFER_REQUIRED',
           status_reason = 'This license was transferred to another device.',
           updated_at = ?
       WHERE device_id = ?`
    ).bind(nowIso, fromDeviceId),
    env.MY_DB.prepare(
      `UPDATE licenses
       SET active_device_id = ?, status = 'ACTIVE', status_reason = ?, updated_at = ?
       WHERE id = ?`
    ).bind(target.device_id, `Transferred from ${fromDeviceId}: ${reason}`, nowIso, lic.id),
    env.MY_DB.prepare(
      "UPDATE devices SET status = 'ACTIVE', status_reason = 'License transferred and activated.', updated_at = ? WHERE device_id = ?"
    ).bind(nowIso, target.device_id),
    env.MY_DB.prepare(
      `INSERT INTO device_transfers (license_id, license_key, from_device_id, to_device_id, reason, transferred_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(lic.id, lic.license_key, fromDeviceId, target.device_id, reason, session.username, nowIso)
  ]);

  await writeAuditLog(
    env,
    session.username,
    "LICENSE_TRANSFERRED",
    target.device_id,
    lic.license_key,
    `From ${fromDeviceId} -> ${target.device_id} (${reason})`,
    getClientIp(request)
  );
  return jsonResponse({
    ok: true,
    license_key: lic.license_key,
    from_device_id: fromDeviceId,
    to_device_id: target.device_id,
    status: "ACTIVE"
  });
}

async function handleAdminDeviceReset(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const deviceId = cleanStr(body.device_id, 128);
  const reason = cleanStr(body.reason, 300) || "Reset to pending payment by owner.";
  if (!deviceId) return jsonResponse({ ok: false, error: "device_id is required." }, 400);

  const nowIso = new Date().toISOString();
  await env.MY_DB.batch([
    env.MY_DB.prepare(
      "UPDATE licenses SET status = 'REVOKED', active_device_id = NULL, status_reason = ?, updated_at = ? WHERE active_device_id = ?"
    ).bind(reason, nowIso, deviceId),
    env.MY_DB.prepare(
      "UPDATE devices SET status = 'PENDING_PAYMENT', status_reason = '', updated_at = ? WHERE device_id = ?"
    ).bind(nowIso, deviceId)
  ]);

  await writeAuditLog(env, session.username, "DEVICE_RESET", deviceId, "", reason, getClientIp(request));
  return jsonResponse({ ok: true, device_id: deviceId, status: "PENDING_PAYMENT" });
}

async function handleAdminUpdateSettings(request, env, session) {
  const body = await readJsonBody(request, 180000);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload or QR image too large." }, 400);

  const purchasePrice = cleanStr(body.purchase_price, 32);
  const currency = cleanStr(body.currency, 12) || "INR";
  const upiId = cleanStr(body.upi_id, 120);
  const upiPayeeName = cleanStr(body.upi_payee_name, 120) || DEFAULT_PAYEE_NAME;
  const qrCodeUrl = cleanStr(body.qr_code_url, 150000);
  const paymentInstructions = cleanStr(body.payment_instructions, 1200);
  const allowPaymentProof = body.allow_payment_proof === false ? 0 : 1;
  const supportContact = cleanStr(body.support_contact, 200) || DEFAULT_SUPPORT;
  const minSupportedVersion = cleanStr(body.min_supported_version, 32) || "1.0.0";
  const latestAppVersion = cleanStr(body.latest_app_version, 32) || "1.0.0";
  const updateMessage = cleanStr(body.update_message, 300);
  const maintenanceMode = body.maintenance_mode ? 1 : 0;
  const maintenanceMessage = cleanStr(body.maintenance_message, 300);

  const isValidQr =
    !qrCodeUrl ||
    qrCodeUrl.startsWith("https://") ||
    /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(qrCodeUrl);
  if (!isValidQr) {
    return jsonResponse(
      { ok: false, error: "QR Code must be an https:// URL or a PNG/JPG/WEBP image upload." },
      400
    );
  }

  const nowIso = new Date().toISOString();
  await env.MY_DB.prepare(
    `INSERT INTO app_settings (
       id, purchase_price, currency, upi_id, upi_payee_name, qr_code_url,
       payment_instructions, allow_payment_proof, support_contact,
       min_supported_version, latest_app_version, update_message,
       maintenance_mode, maintenance_message, updated_by, updated_at
     ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       purchase_price = excluded.purchase_price,
       currency = excluded.currency,
       upi_id = excluded.upi_id,
       upi_payee_name = excluded.upi_payee_name,
       qr_code_url = excluded.qr_code_url,
       payment_instructions = excluded.payment_instructions,
       allow_payment_proof = excluded.allow_payment_proof,
       support_contact = excluded.support_contact,
       min_supported_version = excluded.min_supported_version,
       latest_app_version = excluded.latest_app_version,
       update_message = excluded.update_message,
       maintenance_mode = excluded.maintenance_mode,
       maintenance_message = excluded.maintenance_message,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).bind(
    purchasePrice, currency, upiId, upiPayeeName, qrCodeUrl,
    paymentInstructions, allowPaymentProof, supportContact,
    minSupportedVersion, latestAppVersion, updateMessage,
    maintenanceMode, maintenanceMessage, session.username, nowIso
  ).run();

  await writeAuditLog(
    env,
    session.username,
    "SETTINGS_UPDATED",
    "",
    "",
    `Price=${purchasePrice} ${currency}, Proof=${allowPaymentProof ? "ON" : "OFF"}, Maintenance=${maintenanceMode}`,
    getClientIp(request)
  );
  return jsonResponse({ ok: true, message: "Settings saved." });
}

async function handleAdminAuditLogs(url, env) {
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "100", 10) || 100, 1), 300);
  const rows = (
    await env.MY_DB.prepare(
      `SELECT id, actor, action, target_device_id, target_license_key, details, ip_address, created_at
       FROM audit_logs ORDER BY id DESC LIMIT ?`
    ).bind(limit).all()
  ).results || [];
  return jsonResponse({ ok: true, logs: rows });
}

// ============================================================================
// Owner-Managed IPTV Configuration (AES-256-GCM at rest + Signed Retrieval)
// ============================================================================

async function importAesGcmKey(rawKey) {
  if (!rawKey || typeof rawKey !== "string") {
    throw new Error("IPTV_CONFIG_ENCRYPTION_KEY is not configured.");
  }
  const trimmed = rawKey.trim();
  let bytes;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      bytes[i] = parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
    }
  } else {
    bytes = base64ToBytes(trimmed);
  }
  if (!bytes || bytes.byteLength !== 32) {
    throw new Error("IPTV_CONFIG_ENCRYPTION_KEY must be a 32-byte base64 or 64-char hex key.");
  }
  return await crypto.subtle.importKey(
    "raw",
    bytes,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

function getActiveEncryptionKeyVersion(env) {
  return cleanStr(env.IPTV_CONFIG_ENCRYPTION_KEY_VERSION, 16) || "v1";
}

async function resolveDecryptKeyForVersion(env, keyVersion) {
  const activeVersion = getActiveEncryptionKeyVersion(env);
  if (!keyVersion || keyVersion === activeVersion) {
    return await importAesGcmKey(env.IPTV_CONFIG_ENCRYPTION_KEY);
  }
  if (env.IPTV_CONFIG_ENCRYPTION_KEYS_PREV) {
    try {
      const map = JSON.parse(env.IPTV_CONFIG_ENCRYPTION_KEYS_PREV);
      if (map && typeof map[keyVersion] === "string") {
        return await importAesGcmKey(map[keyVersion]);
      }
    } catch (_) {
      // Fall through to error
    }
  }
  throw new Error(`No decryption key available for version ${keyVersion}.`);
}

async function encryptIptvConfig(env, deviceId, sourceKey, configObj) {
  const keyVersion = getActiveEncryptionKeyVersion(env);
  const key = await importAesGcmKey(env.IPTV_CONFIG_ENCRYPTION_KEY);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const aad = new TextEncoder().encode(`${deviceId}:${sourceKey}`);
  const plaintext = new TextEncoder().encode(JSON.stringify(configObj));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    key,
    plaintext
  );
  return {
    configEncrypted: bytesToBase64Url(new Uint8Array(ciphertext)),
    configIv: bytesToBase64Url(iv),
    keyVersion
  };
}

async function decryptIptvConfig(env, deviceId, sourceKey, configEncrypted, configIv, keyVersion) {
  const key = await resolveDecryptKeyForVersion(env, keyVersion);
  const iv = base64ToBytes(configIv);
  const ct = base64ToBytes(configEncrypted);
  const aad = new TextEncoder().encode(`${deviceId}:${sourceKey}`);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    key,
    ct
  );
  return JSON.parse(new TextDecoder().decode(new Uint8Array(plaintext)));
}

function isValidHttpUrl(raw) {
  if (!raw || typeof raw !== "string") return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch (_) {
    return false;
  }
}

function sanitizeSourceKey(raw) {
  const cleaned = cleanStr(raw, 64).replace(/[^a-zA-Z0-9_-]/g, "");
  return cleaned.length >= 6 ? cleaned : "";
}

function validateAndNormalizeIptvConfig(sourceType, rawConfig) {
  if (!rawConfig || typeof rawConfig !== "object") {
    return { error: "Configuration details are required." };
  }
  const displayName = cleanStr(rawConfig.displayName || rawConfig.title, 120);
  if (!displayName) {
    return { error: "Source display name is required." };
  }

  if (sourceType === "stalker") {
    const portalUrl = cleanStr(rawConfig.portalUrl, 500);
    const macAddress = cleanStr(rawConfig.macAddress, 32);
    if (!isValidHttpUrl(portalUrl)) {
      return { error: "Valid http:// or https:// Stalker Portal URL is required." };
    }
    if (!macAddress || macAddress.length < 12) {
      return { error: "Valid MAC address is required for Stalker Portal." };
    }
    return {
      displayName,
      config: {
        displayName,
        portalUrl,
        macAddress,
        isFullStalkerPortal: rawConfig.isFullStalkerPortal !== false,
        stalkerSerialNumber: cleanStr(rawConfig.stalkerSerialNumber, 120),
        stalkerDeviceId1: cleanStr(rawConfig.stalkerDeviceId1, 160),
        stalkerDeviceId2: cleanStr(rawConfig.stalkerDeviceId2, 160),
        stalkerSignature1: cleanStr(rawConfig.stalkerSignature1, 256),
        stalkerSignature2: cleanStr(rawConfig.stalkerSignature2, 256),
        username: cleanStr(rawConfig.username, 160),
        password: cleanStr(rawConfig.password, 200),
        userAgent: cleanStr(rawConfig.userAgent, 300),
        referrer: cleanStr(rawConfig.referrer, 400),
        origin: cleanStr(rawConfig.origin, 300)
      }
    };
  }

  if (sourceType === "xtream") {
    const serverUrl = cleanStr(rawConfig.serverUrl, 500);
    const username = cleanStr(rawConfig.username, 160);
    const password = cleanStr(rawConfig.password, 200);
    if (!isValidHttpUrl(serverUrl)) {
      return { error: "Valid http:// or https:// Xtream server URL is required." };
    }
    if (!username || !password) {
      return { error: "Username and password are required for Xtream Codes." };
    }
    return {
      displayName,
      config: {
        displayName,
        serverUrl,
        username,
        password,
        userAgent: cleanStr(rawConfig.userAgent, 300)
      }
    };
  }

  if (sourceType === "m3u") {
    const url = cleanStr(rawConfig.url, 1000);
    if (!isValidHttpUrl(url)) {
      return { error: "Valid http:// or https:// M3U playlist URL is required." };
    }
    const epgUrl = cleanStr(rawConfig.epgUrl, 1000);
    if (epgUrl && !isValidHttpUrl(epgUrl)) {
      return { error: "EPG URL must start with http:// or https://." };
    }
    return {
      displayName,
      config: {
        displayName,
        url,
        epgUrls: epgUrl ? [epgUrl] : [],
        userAgent: cleanStr(rawConfig.userAgent, 300),
        referrer: cleanStr(rawConfig.referrer, 400),
        origin: cleanStr(rawConfig.origin, 300),
        autoRefresh: rawConfig.autoRefresh !== false
      }
    };
  }

  return { error: "Unsupported source type. Use stalker, xtream, or m3u." };
}

async function ensureAndBumpDeviceIptvPolicy(env, deviceId, actor) {
  const nowIso = new Date().toISOString();
  await env.MY_DB.prepare(
    `INSERT INTO device_iptv_policies (device_id, managed_only, config_revision, updated_by, updated_at)
     VALUES (?, 1, 1, ?, ?)
     ON CONFLICT(device_id) DO UPDATE SET
       managed_only = 1,
       config_revision = device_iptv_policies.config_revision + 1,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).bind(deviceId, actor, nowIso).run();
  const row = await env.MY_DB.prepare(
    "SELECT managed_only, config_revision, refresh_requested_at FROM device_iptv_policies WHERE device_id = ?"
  ).bind(deviceId).first();
  return row || { managed_only: 1, config_revision: 1, refresh_requested_at: null };
}

/**
 * Narrowly-scoped challenge verifier for PRE-APPROVAL catalog preparation ONLY.
 * Permits PENDING_PAYMENT / PAYMENT_SUBMITTED / ACTIVE devices to upload
 * metadata-only catalogs or fulfill owner-requested catalog prep.
 * Blocks SUSPENDED, REVOKED, REJECTED, EXPIRED, and unregistered devices.
 * NEVER grants normal playback authorization or unlocks customer UI.
 */
async function verifyDeviceChallengeForCatalogPrep(env, body) {
  const deviceId = cleanStr(body.device_id, 128);
  const nonce = cleanStr(body.nonce, 128);
  const challengeSignatureB64 = cleanStr(body.challenge_signature, 512);
  if (!isValidDeviceId(deviceId) || !nonce || !challengeSignatureB64) {
    return { errorResponse: jsonResponse({ ok: false, error: "device_id, nonce, and challenge_signature are required." }, 400, true) };
  }
  const device = await env.MY_DB.prepare(
    "SELECT device_id, public_key_spki FROM devices WHERE device_id = ?"
  ).bind(deviceId).first();
  if (!device) {
    return { errorResponse: jsonResponse({ ok: false, error: "Device not registered." }, 404, true) };
  }
  const nowMs = Date.now();
  const chal = await env.MY_DB.prepare(
    "SELECT nonce, device_id, expires_at, used FROM device_challenges WHERE nonce = ?"
  ).bind(nonce).first();
  if (!chal || chal.device_id !== deviceId || chal.used !== 0 || chal.expires_at < nowMs) {
    return { errorResponse: jsonResponse({ ok: false, error: "Challenge expired or invalid." }, 401, true) };
  }
  const consumeRes = await env.MY_DB.prepare(
    "UPDATE device_challenges SET used = 1 WHERE nonce = ? AND used = 0"
  ).bind(nonce).run();
  if (!consumeRes.meta || consumeRes.meta.changes !== 1) {
    return { errorResponse: jsonResponse({ ok: false, error: "Challenge replay rejected." }, 401, true) };
  }
  const sigValid = await verifyDeviceSignature(device.public_key_spki, `${deviceId}:${nonce}`, challengeSignatureB64);
  if (!sigValid) {
    return { errorResponse: jsonResponse({ ok: false, error: "Device signature verification failed." }, 401, true) };
  }
  const eff = await resolveDeviceStatus(env, deviceId, nowMs);
  if (!["PENDING_PAYMENT", "PAYMENT_SUBMITTED", "ACTIVE"].includes(eff.effectiveStatus)) {
    return {
      errorResponse: jsonResponse(
        { ok: false, license_status: eff.effectiveStatus, error: "Device is not eligible for catalog preparation." },
        403,
        true
      )
    };
  }
  return { deviceId, nowMs, effectiveStatus: eff.effectiveStatus };
}

async function handleDeviceCatalogPrepFetch(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `catprep:${ip}`, 60, 300))) {
    return jsonResponse({ ok: false, error: "Too many catalog prep requests." }, 429, true);
  }
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, true);
  const auth = await verifyDeviceChallengeForCatalogPrep(env, body);
  if (auth.errorResponse) return auth.errorResponse;
  const { deviceId } = auth;

  // ONLY return sources where the OWNER explicitly requested a catalog refresh!
  const pending = (
    await env.MY_DB.prepare(
      `SELECT c.source_key, c.source_type, c.config_encrypted, c.config_iv, c.key_version
       FROM device_catalog_sync_state s
       INNER JOIN device_iptv_configs c
         ON c.device_id = s.device_id AND c.source_key = s.source_key
       WHERE s.device_id = ? AND s.refresh_requested_at IS NOT NULL AND c.enabled = 1
       LIMIT 5`
    ).bind(deviceId).all()
  ).results || [];

  if (!pending.length) {
    return jsonResponse({ ok: true, jobs: [], playback_authorized: false }, 200, true);
  }
  if (!env.IPTV_CONFIG_ENCRYPTION_KEY) {
    return jsonResponse({ ok: false, error: "Encryption key not configured." }, 503, true);
  }
  const jobs = [];
  for (const row of pending) {
    try {
      const cfg = await decryptIptvConfig(env, deviceId, row.source_key, row.config_encrypted, row.config_iv, row.key_version);
      jobs.push({
        source_key: row.source_key,
        source_type: row.source_type,
        config: cfg
      });
    } catch (_) {
      // Skip undecryptable source without crashing other jobs.
    }
  }
  return jsonResponse({ ok: true, jobs, playback_authorized: false }, 200, true);
}

async function verifyDeviceChallengeForConfig(env, body) {
  const deviceId = cleanStr(body.device_id, 128);
  const nonce = cleanStr(body.nonce, 128);
  const challengeSignatureB64 = cleanStr(body.challenge_signature, 512);
  if (!isValidDeviceId(deviceId) || !nonce || !challengeSignatureB64) {
    return { errorResponse: jsonResponse({ ok: false, error: "device_id, nonce, and challenge_signature are required." }, 400, true) };
  }
  const device = await env.MY_DB.prepare(
    "SELECT device_id, public_key_spki FROM devices WHERE device_id = ?"
  ).bind(deviceId).first();
  if (!device) {
    return { errorResponse: jsonResponse({ ok: false, error: "Device not registered." }, 404, true) };
  }
  const nowMs = Date.now();
  const chal = await env.MY_DB.prepare(
    "SELECT nonce, device_id, expires_at, used FROM device_challenges WHERE nonce = ?"
  ).bind(nonce).first();
  if (!chal || chal.device_id !== deviceId || chal.used !== 0 || chal.expires_at < nowMs) {
    return { errorResponse: jsonResponse({ ok: false, error: "Challenge expired or invalid." }, 401, true) };
  }
  const consumeRes = await env.MY_DB.prepare(
    "UPDATE device_challenges SET used = 1 WHERE nonce = ? AND used = 0"
  ).bind(nonce).run();
  if (!consumeRes.meta || consumeRes.meta.changes !== 1) {
    return { errorResponse: jsonResponse({ ok: false, error: "Challenge replay rejected." }, 401, true) };
  }
  const sigValid = await verifyDeviceSignature(device.public_key_spki, `${deviceId}:${nonce}`, challengeSignatureB64);
  if (!sigValid) {
    return { errorResponse: jsonResponse({ ok: false, error: "Device signature verification failed." }, 401, true) };
  }
  const eff = await resolveDeviceStatus(env, deviceId, nowMs);
  if (eff.effectiveStatus !== "ACTIVE") {
    return {
      errorResponse: jsonResponse(
        { ok: false, license_status: eff.effectiveStatus, error: "Device is not authorized for IPTV configuration." },
        403,
        true
      )
    };
  }
  return { deviceId, nowMs };
}

async function handleDeviceIptvConfigFetch(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `cfg:${ip}`, 60, 300))) {
    return jsonResponse({ ok: false, error: "Too many configuration sync requests." }, 429, true);
  }
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, true);

  const auth = await verifyDeviceChallengeForConfig(env, body);
  if (auth.errorResponse) return auth.errorResponse;
  const { deviceId } = auth;

  const knownRevision = Number.isFinite(Number(body.known_revision))
    ? Number(body.known_revision)
    : -1;

  const policy = await env.MY_DB.prepare(
    "SELECT managed_only, config_revision, refresh_requested_at FROM device_iptv_policies WHERE device_id = ?"
  ).bind(deviceId).first();
  const configRevision = policy ? Number(policy.config_revision || 0) : 0;
  // Mandatory owner-managed-only mode for all SmartView customer devices.
  const managedOnly = true;

  if (knownRevision >= 0 && knownRevision === configRevision) {
    return jsonResponse(
      { ok: true, unchanged: true, config_revision: configRevision, managed_only: managedOnly },
      200,
      true
    );
  }

  const rows = (
    await env.MY_DB.prepare(
      `SELECT source_key, source_type, display_name, enabled, revision,
              config_encrypted, config_iv, key_version
       FROM device_iptv_configs
       WHERE device_id = ? AND enabled = 1
       ORDER BY id ASC`
    ).bind(deviceId).all()
  ).results || [];

  if (rows.length > 0 && !env.IPTV_CONFIG_ENCRYPTION_KEY) {
    return jsonResponse({ ok: false, error: "Configuration encryption key is not configured on server." }, 503, true);
  }

  const sources = [];
  for (const row of rows) {
    try {
      const cfg = await decryptIptvConfig(
        env,
        deviceId,
        row.source_key,
        row.config_encrypted,
        row.config_iv,
        row.key_version
      );
      sources.push({
        source_key: row.source_key,
        source_type: row.source_type,
        display_name: row.display_name,
        revision: row.revision,
        config: cfg
      });
    } catch (_) {
      return jsonResponse({ ok: false, error: "Could not decrypt assigned IPTV configuration." }, 500, true);
    }
  }

  return jsonResponse(
    {
      ok: true,
      unchanged: false,
      config_revision: configRevision,
      managed_only: managedOnly,
      sources
    },
    200,
    true
  );
}

async function handleDeviceIptvConfigAck(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `cfgack:${ip}`, 60, 300))) {
    return jsonResponse({ ok: false, error: "Too many sync acknowledgements." }, 429, true);
  }
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, true);

  const auth = await verifyDeviceChallengeForConfig(env, body);
  if (auth.errorResponse) return auth.errorResponse;
  const { deviceId } = auth;

  const appliedRevision = Number(body.applied_revision || 0);
  const status = cleanStr(body.status, 16).toUpperCase() === "ERROR" ? "ERROR" : "SYNCED";
  const errorMsg = status === "ERROR" ? cleanStr(body.error_message, 240) : "";
  const nowIso = new Date().toISOString();

  await env.MY_DB.prepare(
    `UPDATE device_iptv_configs
     SET last_synced_revision = CASE WHEN enabled = 1 THEN ? ELSE last_synced_revision END,
         last_synced_at = CASE WHEN enabled = 1 THEN ? ELSE last_synced_at END,
         sync_status = CASE WHEN enabled = 1 THEN ? ELSE 'DISABLED' END,
         sync_error = CASE WHEN enabled = 1 THEN ? ELSE '' END
     WHERE device_id = ?`
  ).bind(appliedRevision, nowIso, status, errorMsg, deviceId).run();

  return jsonResponse({ ok: true, applied_revision: appliedRevision, sync_status: status }, 200, true);
}

async function handleAdminGetIptvConfig(url, env) {
  const deviceId = cleanStr(url.searchParams.get("device_id"), 128);
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400);
  }
  const device = await env.MY_DB.prepare(
    "SELECT device_id, activation_code, status, device_model, platform, customer_name FROM devices WHERE device_id = ?"
  ).bind(deviceId).first();
  if (!device) {
    return jsonResponse({ ok: false, error: "Device not found." }, 404);
  }
  const policy = await env.MY_DB.prepare(
    "SELECT managed_only, config_revision, refresh_requested_at, updated_at FROM device_iptv_policies WHERE device_id = ?"
  ).bind(deviceId).first();
  const rows = (
    await env.MY_DB.prepare(
      `SELECT id, source_key, source_type, display_name, enabled, revision,
              config_encrypted, config_iv, key_version, last_synced_revision,
              last_synced_at, sync_status, sync_error, updated_by, updated_at
       FROM device_iptv_configs
       WHERE device_id = ?
       ORDER BY id ASC`
    ).bind(deviceId).all()
  ).results || [];

  const encryptionReady = Boolean(env.IPTV_CONFIG_ENCRYPTION_KEY);
  const sources = [];
  for (const row of rows) {
    let config = null;
    let decryptError = "";
    if (encryptionReady) {
      try {
        config = await decryptIptvConfig(
          env,
          deviceId,
          row.source_key,
          row.config_encrypted,
          row.config_iv,
          row.key_version
        );
      } catch (_) {
        decryptError = "Could not decrypt with current key.";
      }
    } else {
      decryptError = "IPTV_CONFIG_ENCRYPTION_KEY secret is not configured.";
    }
    sources.push({
      id: row.id,
      source_key: row.source_key,
      source_type: row.source_type,
      display_name: row.display_name,
      enabled: row.enabled === 1,
      revision: row.revision,
      key_version: row.key_version,
      last_synced_revision: row.last_synced_revision,
      last_synced_at: row.last_synced_at,
      sync_status: row.sync_status,
      sync_error: row.sync_error,
      updated_by: row.updated_by,
      updated_at: row.updated_at,
      config,
      decrypt_error: decryptError
    });
  }

  return jsonResponse({
    ok: true,
    encryption_configured: encryptionReady,
    device,
    policy: {
      managed_only: Boolean(policy && policy.managed_only === 1),
      config_revision: policy ? Number(policy.config_revision || 0) : 0,
      refresh_requested_at: policy ? policy.refresh_requested_at : null,
      updated_at: policy ? policy.updated_at : null
    },
    sources
  });
}

async function handleAdminSaveIptvConfig(request, env, session) {
  if (!env.IPTV_CONFIG_ENCRYPTION_KEY) {
    return jsonResponse(
      { ok: false, error: "Set Cloudflare Worker secret IPTV_CONFIG_ENCRYPTION_KEY before saving IPTV configurations." },
      503
    );
  }
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);

  const deviceId = cleanStr(body.device_id, 128);
  const sourceType = cleanStr(body.source_type, 16).toLowerCase();
  const enabled = body.enabled !== false;
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400);
  }
  const device = await env.MY_DB.prepare(
    "SELECT device_id, activation_code FROM devices WHERE device_id = ?"
  ).bind(deviceId).first();
  if (!device) {
    return jsonResponse({ ok: false, error: "Device not found." }, 404);
  }

  const validated = validateAndNormalizeIptvConfig(sourceType, body.config);
  if (validated.error) {
    return jsonResponse({ ok: false, error: validated.error }, 400);
  }

  const existingKey = sanitizeSourceKey(body.source_key);
  const sourceKey = existingKey || `src_${randomHex(8)}`;
  const existingRow = await env.MY_DB.prepare(
    "SELECT id, revision FROM device_iptv_configs WHERE device_id = ? AND source_key = ?"
  ).bind(deviceId, sourceKey).first();

  const encrypted = await encryptIptvConfig(env, deviceId, sourceKey, validated.config);
  const nowIso = new Date().toISOString();
  const nextRevision = existingRow ? Number(existingRow.revision || 0) + 1 : 1;
  const syncStatus = enabled ? "PENDING" : "DISABLED";

  if (existingRow) {
    await env.MY_DB.prepare(
      `UPDATE device_iptv_configs
       SET source_type = ?, display_name = ?, enabled = ?, revision = ?,
           config_encrypted = ?, config_iv = ?, key_version = ?,
           sync_status = ?, sync_error = '', updated_by = ?, updated_at = ?
       WHERE id = ? AND device_id = ?`
    ).bind(
      sourceType, validated.displayName, enabled ? 1 : 0, nextRevision,
      encrypted.configEncrypted, encrypted.configIv, encrypted.keyVersion,
      syncStatus, session.username, nowIso, existingRow.id, deviceId
    ).run();
  } else {
    await env.MY_DB.prepare(
      `INSERT INTO device_iptv_configs (
         device_id, source_key, source_type, display_name, enabled, revision,
         config_encrypted, config_iv, key_version, sync_status, updated_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      deviceId, sourceKey, sourceType, validated.displayName, enabled ? 1 : 0, nextRevision,
      encrypted.configEncrypted, encrypted.configIv, encrypted.keyVersion,
      syncStatus, session.username, nowIso, nowIso
    ).run();
    // Default-deny for newly assigned sources (never overwrites existing explicit owner rules!).
    const devRow = await env.MY_DB.prepare("SELECT status FROM devices WHERE device_id = ?").bind(deviceId).first();
    if (devRow && devRow.status !== "ACTIVE") {
      await env.MY_DB.batch(
        ["live", "movie", "series", "catchup"].map((ct) =>
          env.MY_DB.prepare(
            `INSERT INTO device_content_permissions (
               device_id, source_key, content_type, mode, selected_ids_json, selected_categories_json,
               policy_revision, sync_status, updated_by, updated_at
             ) VALUES (?, ?, ?, 'DISABLE_ALL', '[]', '[]', 1, 'PENDING', ?, ?)
             ON CONFLICT(device_id, source_key, content_type) DO NOTHING`
          ).bind(deviceId, sourceKey, ct, session.username, nowIso)
        )
      );
      await bumpDevicePermissionRevision(env, deviceId);
    }
  }

  const policy = await ensureAndBumpDeviceIptvPolicy(env, deviceId, session.username);
  // NEVER write URLs, MACs, usernames, passwords, or device IDs into audit logs.
  await writeAuditLog(
    env,
    session.username,
    existingRow ? "IPTV_CONFIG_UPDATED" : "IPTV_CONFIG_CREATED",
    deviceId,
    "",
    `Type=${sourceType} Source=${sourceKey} Rev=${nextRevision} Enabled=${enabled ? "YES" : "NO"}`,
    getClientIp(request)
  );
  return jsonResponse({
    ok: true,
    source_key: sourceKey,
    revision: nextRevision,
    config_revision: policy.config_revision
  });
}

async function handleAdminToggleIptvConfig(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);
  const deviceId = cleanStr(body.device_id, 128);
  const sourceKey = sanitizeSourceKey(body.source_key);
  const enabled = Boolean(body.enabled);
  if (!isValidDeviceId(deviceId) || !sourceKey) {
    return jsonResponse({ ok: false, error: "device_id and source_key are required." }, 400);
  }
  const nowIso = new Date().toISOString();
  const res = await env.MY_DB.prepare(
    `UPDATE device_iptv_configs
     SET enabled = ?, revision = revision + 1, sync_status = ?, updated_by = ?, updated_at = ?
     WHERE device_id = ? AND source_key = ?`
  ).bind(enabled ? 1 : 0, enabled ? "PENDING" : "DISABLED", session.username, nowIso, deviceId, sourceKey).run();
  if (!res.meta || res.meta.changes !== 1) {
    return jsonResponse({ ok: false, error: "IPTV source not found." }, 404);
  }
  const policy = await ensureAndBumpDeviceIptvPolicy(env, deviceId, session.username);
  await writeAuditLog(
    env,
    session.username,
    enabled ? "IPTV_CONFIG_ENABLED" : "IPTV_CONFIG_DISABLED",
    deviceId,
    "",
    `Source=${sourceKey} PolicyRev=${policy.config_revision}`,
    getClientIp(request)
  );
  return jsonResponse({ ok: true, enabled, config_revision: policy.config_revision });
}

async function handleAdminDeleteIptvConfig(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);
  const deviceId = cleanStr(body.device_id, 128);
  const sourceKey = sanitizeSourceKey(body.source_key);
  if (!isValidDeviceId(deviceId) || !sourceKey || body.confirm !== true) {
    return jsonResponse({ ok: false, error: "device_id, source_key, and confirm=true are required." }, 400);
  }
  const res = await env.MY_DB.prepare(
    "DELETE FROM device_iptv_configs WHERE device_id = ? AND source_key = ?"
  ).bind(deviceId, sourceKey).run();
  if (!res.meta || res.meta.changes !== 1) {
    return jsonResponse({ ok: false, error: "IPTV source not found." }, 404);
  }
  const policy = await ensureAndBumpDeviceIptvPolicy(env, deviceId, session.username);
  await writeAuditLog(
    env,
    session.username,
    "IPTV_CONFIG_DELETED",
    deviceId,
    "",
    `Deleted source=${sourceKey} PolicyRev=${policy.config_revision}`,
    getClientIp(request)
  );
  return jsonResponse({ ok: true, deleted_source_key: sourceKey, config_revision: policy.config_revision });
}

async function handleAdminRefreshIptvConfig(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);
  const deviceId = cleanStr(body.device_id, 128);
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400);
  }
  const nowIso = new Date().toISOString();
  const policy = await ensureAndBumpDeviceIptvPolicy(env, deviceId, session.username);
  await env.MY_DB.prepare(
    "UPDATE device_iptv_policies SET refresh_requested_at = ?, updated_at = ? WHERE device_id = ?"
  ).bind(nowIso, nowIso, deviceId).run();
  await env.MY_DB.prepare(
    "UPDATE device_iptv_configs SET sync_status = 'PENDING' WHERE device_id = ? AND enabled = 1"
  ).bind(deviceId).run();
  await writeAuditLog(
    env,
    session.username,
    "IPTV_CONFIG_REFRESH_REQUESTED",
    deviceId,
    "",
    `PolicyRev=${policy.config_revision}`,
    getClientIp(request)
  );
  return jsonResponse({ ok: true, config_revision: policy.config_revision, refresh_requested_at: nowIso });
}

async function handleAdminIptvPolicy(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);
  const deviceId = cleanStr(body.device_id, 128);
  // Mandatory owner-managed-only mode cannot be disabled for customer devices.
  const managedOnly = true;
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400);
  }
  const policy = await ensureAndBumpDeviceIptvPolicy(env, deviceId, session.username);
  await env.MY_DB.prepare(
    "UPDATE device_iptv_policies SET managed_only = ? WHERE device_id = ?"
  ).bind(managedOnly ? 1 : 0, deviceId).run();
  await writeAuditLog(
    env,
    session.username,
    "IPTV_POLICY_UPDATED",
    deviceId,
    "",
    `ManagedOnly=${managedOnly ? "ON" : "OFF"} PolicyRev=${policy.config_revision}`,
    getClientIp(request)
  );
  return jsonResponse({ ok: true, managed_only: managedOnly, config_revision: policy.config_revision });
}

// ============================================================================
// Device-Wise Content Permissions, Catalog Sync & Device Settings (0004)
// ============================================================================

const VALID_CONTENT_TYPES = new Set(["live", "movie", "series", "catchup"]);
const VALID_PERMISSION_MODES = new Set([
  "ALLOW_ALL",
  "ALLOW_SELECTED",
  "BLOCK_SELECTED",
  "DISABLE_ALL"
]);
const VALID_DISPLAY_MODES = new Set([
  "",
  "original",
  "auto-landscape",
  "phone-landscape",
  "tablet-landscape",
  "tv"
]);
const DEFAULT_POLICY_OFFLINE_GRACE_MS = 24 * 60 * 60 * 1000;
const MAX_PERMISSION_IDS = 10000;
const MAX_PERMISSION_CATEGORIES = 1000;
const MAX_CATALOG_UPLOAD_BATCH = 500;

function sanitizeStringIdList(raw, maxLen) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    if (out.length >= maxLen) break;
    const val = cleanStr(String(item === null || item === undefined ? "" : item), 120);
    if (val && !seen.has(val)) {
      seen.add(val);
      out.push(val);
    }
  }
  return out;
}

async function bumpDevicePermissionRevision(env, deviceId) {
  const nowIso = new Date().toISOString();
  await env.MY_DB.prepare(
    `INSERT INTO device_permission_sync_state (
       device_id, permission_revision, sync_status, offline_grace_ms, updated_at
     ) VALUES (?, 1, 'PENDING', ?, ?)
     ON CONFLICT(device_id) DO UPDATE SET
       permission_revision = device_permission_sync_state.permission_revision + 1,
       sync_status = 'PENDING',
       updated_at = excluded.updated_at`
  ).bind(deviceId, DEFAULT_POLICY_OFFLINE_GRACE_MS, nowIso).run();
  const row = await env.MY_DB.prepare(
    "SELECT permission_revision, offline_grace_ms FROM device_permission_sync_state WHERE device_id = ?"
  ).bind(deviceId).first();
  return row || { permission_revision: 1, offline_grace_ms: DEFAULT_POLICY_OFFLINE_GRACE_MS };
}

async function handleDevicePermissionsFetch(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `perm:${ip}`, 90, 300))) {
    return jsonResponse({ ok: false, error: "Too many permission sync requests." }, 429, true);
  }
  if (!env.LICENSE_SIGNING_PRIVATE_KEY_JWK) {
    return jsonResponse({ ok: false, error: "Server signing key is not configured." }, 503, true);
  }
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, true);

  const auth = await verifyDeviceChallengeForConfig(env, body);
  if (auth.errorResponse) return auth.errorResponse;
  const { deviceId, nowMs } = auth;

  const device = await env.MY_DB.prepare(
    "SELECT public_key_hash FROM devices WHERE device_id = ?"
  ).bind(deviceId).first();

  const knownRevision = Number.isFinite(Number(body.known_revision))
    ? Number(body.known_revision)
    : -1;

  const syncState = await env.MY_DB.prepare(
    "SELECT permission_revision, offline_grace_ms FROM device_permission_sync_state WHERE device_id = ?"
  ).bind(deviceId).first();
  const iptvPolicy = await env.MY_DB.prepare(
    "SELECT managed_only, config_revision FROM device_iptv_policies WHERE device_id = ?"
  ).bind(deviceId).first();
  const displayPolicy = await env.MY_DB.prepare(
    "SELECT display_mode FROM device_display_policies WHERE device_id = ?"
  ).bind(deviceId).first();

  const permissionRevision = syncState ? Number(syncState.permission_revision || 0) : 0;
  // Mandatory owner-managed-only mode for all SmartView customer devices.
  const managedOnly = true;
  const displayMode = (displayPolicy && displayPolicy.display_mode) || "";
  const offlineGraceMs =
    syncState && Number(syncState.offline_grace_ms) > 0
      ? Number(syncState.offline_grace_ms)
      : DEFAULT_POLICY_OFFLINE_GRACE_MS;

  const catalogRequests = (
    await env.MY_DB.prepare(
      `SELECT source_key, catalog_revision, refresh_requested_at
       FROM device_catalog_sync_state
       WHERE device_id = ? AND refresh_requested_at IS NOT NULL`
    ).bind(deviceId).all()
  ).results || [];

  if (knownRevision >= 0 && knownRevision === permissionRevision) {
    return jsonResponse(
      {
        ok: true,
        unchanged: true,
        permission_revision: permissionRevision,
        managed_only: managedOnly,
        display_mode: displayMode,
        config_revision: iptvPolicy ? Number(iptvPolicy.config_revision || 0) : 0,
        catalog_refresh_requests: catalogRequests
      },
      200,
      true
    );
  }

  const ruleRows = (
    await env.MY_DB.prepare(
      `SELECT source_key, content_type, mode, selected_ids_json, selected_categories_json, policy_revision
       FROM device_content_permissions
       WHERE device_id = ?`
    ).bind(deviceId).all()
  ).results || [];

  const rules = ruleRows.map((r) => {
    let ids = [];
    let cats = [];
    try { ids = JSON.parse(r.selected_ids_json || "[]"); } catch (_) { ids = []; }
    try { cats = JSON.parse(r.selected_categories_json || "[]"); } catch (_) { cats = []; }
    return {
      source_key: r.source_key,
      content_type: r.content_type,
      mode: r.mode,
      selected_ids: Array.isArray(ids) ? ids : [],
      selected_categories: Array.isArray(cats) ? cats : [],
      policy_revision: Number(r.policy_revision || 1)
    };
  });

  const payload = {
    v: 1,
    app: "SmartView",
    device_id: deviceId,
    public_key_hash: device ? device.public_key_hash : "",
    permission_revision: permissionRevision,
    managed_only: managedOnly,
    display_mode: displayMode,
    issued_at_ms: nowMs,
    offline_grace_ms: offlineGraceMs,
    nonce: cleanStr(body.nonce, 128),
    rules
  };
  const payloadB64 = utf8ToBase64Url(JSON.stringify(payload));
  const signatureB64 = await signLicensePayload(env.LICENSE_SIGNING_PRIVATE_KEY_JWK, payloadB64);

  return jsonResponse(
    {
      ok: true,
      unchanged: false,
      payload_b64: payloadB64,
      signature_b64: signatureB64,
      permission_revision: permissionRevision,
      managed_only: managedOnly,
      display_mode: displayMode,
      config_revision: iptvPolicy ? Number(iptvPolicy.config_revision || 0) : 0,
      catalog_refresh_requests: catalogRequests
    },
    200,
    true
  );
}

async function handleDevicePermissionsAck(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `permack:${ip}`, 90, 300))) {
    return jsonResponse({ ok: false, error: "Too many permission acks." }, 429, true);
  }
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, true);

  const auth = await verifyDeviceChallengeForConfig(env, body);
  if (auth.errorResponse) return auth.errorResponse;
  const { deviceId } = auth;

  const appliedRevision = Number(body.applied_revision || 0);
  const status = cleanStr(body.status, 16).toUpperCase() === "ERROR" ? "ERROR" : "SYNCED";
  const errorMsg = status === "ERROR" ? cleanStr(body.error_message, 240) : "";
  const nowIso = new Date().toISOString();

  await env.MY_DB.batch([
    env.MY_DB.prepare(
      `INSERT INTO device_permission_sync_state (
         device_id, permission_revision, last_synced_revision, last_synced_at, sync_status, sync_error, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(device_id) DO UPDATE SET
         last_synced_revision = excluded.last_synced_revision,
         last_synced_at = excluded.last_synced_at,
         sync_status = excluded.sync_status,
         sync_error = excluded.sync_error,
         updated_at = excluded.updated_at`
    ).bind(deviceId, appliedRevision, appliedRevision, nowIso, status, errorMsg, nowIso),
    env.MY_DB.prepare(
      `UPDATE device_content_permissions
       SET last_synced_revision = ?, last_synced_at = ?, sync_status = ?
       WHERE device_id = ?`
    ).bind(appliedRevision, nowIso, status, deviceId)
  ]);

  return jsonResponse({ ok: true, applied_revision: appliedRevision, sync_status: status }, 200, true);
}

async function handleDeviceCatalogUpload(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `catup:${ip}`, 120, 300))) {
    return jsonResponse({ ok: false, error: "Too many catalog upload requests." }, 429, true);
  }
  const body = await readJsonBody(request, 512000);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, true);

  const auth = await verifyDeviceChallengeForCatalogPrep(env, body);
  if (auth.errorResponse) return auth.errorResponse;
  const { deviceId } = auth;

  const sourceKey = sanitizeSourceKey(body.source_key);
  const contentType = cleanStr(body.content_type, 16).toLowerCase();
  if (!sourceKey || !VALID_CONTENT_TYPES.has(contentType)) {
    return jsonResponse({ ok: false, error: "Valid source_key and content_type are required." }, 400, true);
  }

  // Verify the source actually belongs to this device.
  const srcExists = await env.MY_DB.prepare(
    "SELECT 1 FROM device_iptv_configs WHERE device_id = ? AND source_key = ?"
  ).bind(deviceId, sourceKey).first();
  if (!srcExists) {
    return jsonResponse({ ok: false, error: "Assigned IPTV source not found for this device." }, 404, true);
  }

  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length > MAX_CATALOG_UPLOAD_BATCH) {
    return jsonResponse({ ok: false, error: `Maximum ${MAX_CATALOG_UPLOAD_BATCH} items per upload chunk.` }, 400, true);
  }

  const replaceType = body.replace === true;
  const finalChunk = body.final_chunk === true;
  const nowIso = new Date().toISOString();
  const statements = [];

  if (replaceType) {
    statements.push(
      env.MY_DB.prepare(
        "DELETE FROM device_catalog_items WHERE device_id = ? AND source_key = ? AND content_type = ?"
      ).bind(deviceId, sourceKey, contentType)
    );
  }

  // Metadata ONLY: raw stream URLs, cmd, passwords, tokens, and MACs are NEVER stored.
  for (const item of rawItems) {
    if (!item || typeof item !== "object") continue;
    const contentId = cleanStr(String(item.content_id || ""), 120);
    const title = cleanStr(String(item.title || ""), 200);
    if (!contentId || !title) continue;
    const categoryId = cleanStr(String(item.category_id || ""), 120);
    const categoryName = cleanStr(String(item.category_name || ""), 120);
    const hasCatchup = item.has_catchup ? 1 : 0;
    statements.push(
      env.MY_DB.prepare(
        `INSERT INTO device_catalog_items (
           device_id, source_key, content_type, content_id, category_id, category_name, title, has_catchup, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, source_key, content_type, content_id) DO UPDATE SET
           category_id = excluded.category_id,
           category_name = excluded.category_name,
           title = excluded.title,
           has_catchup = excluded.has_catchup,
           updated_at = excluded.updated_at`
      ).bind(deviceId, sourceKey, contentType, contentId, categoryId, categoryName, title, hasCatchup, nowIso)
    );
  }

  if (statements.length > 0) {
    await env.MY_DB.batch(statements);
  }

  if (finalChunk) {
    const counts = (
      await env.MY_DB.prepare(
        `SELECT content_type, COUNT(*) AS cnt
         FROM device_catalog_items
         WHERE device_id = ? AND source_key = ?
         GROUP BY content_type`
      ).bind(deviceId, sourceKey).all()
    ).results || [];
    const byType = { live: 0, movie: 0, series: 0, catchup: 0 };
    for (const c of counts) {
      if (c.content_type in byType) byType[c.content_type] = Number(c.cnt || 0);
    }
    await env.MY_DB.prepare(
      `INSERT INTO device_catalog_sync_state (
         device_id, source_key, catalog_revision, live_count, movie_count, series_count, catchup_count,
         refresh_requested_at, last_catalog_refresh_at, sync_status, updated_at
       ) VALUES (?, ?, 1, ?, ?, ?, ?, NULL, ?, 'SYNCED', ?)
       ON CONFLICT(device_id, source_key) DO UPDATE SET
         live_count = excluded.live_count,
         movie_count = excluded.movie_count,
         series_count = excluded.series_count,
         catchup_count = excluded.catchup_count,
         refresh_requested_at = NULL,
         last_catalog_refresh_at = excluded.last_catalog_refresh_at,
         sync_status = 'SYNCED',
         updated_at = excluded.updated_at`
    ).bind(
      deviceId, sourceKey, byType.live, byType.movie, byType.series, byType.catchup,
      nowIso, nowIso
    ).run();
  }

  return jsonResponse({ ok: true, stored: statements.length - (replaceType ? 1 : 0), final_chunk: finalChunk }, 200, true);
}

async function handleDeviceCatalogError(request, env) {
  const ip = getClientIp(request);
  if (!(await checkRateLimit(env, `caterr:${ip}`, 60, 300))) {
    return jsonResponse({ ok: false, error: "Too many catalog error reports." }, 429, true);
  }
  const body = await readJsonBody(request, 16384);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400, true);
  const auth = await verifyDeviceChallengeForCatalogPrep(env, body);
  if (auth.errorResponse) return auth.errorResponse;
  const { deviceId } = auth;

  const sourceKey = sanitizeSourceKey(body.source_key);
  if (!sourceKey) {
    return jsonResponse({ ok: false, error: "Valid source_key is required." }, 400, true);
  }
  const srcExists = await env.MY_DB.prepare(
    "SELECT 1 FROM device_iptv_configs WHERE device_id = ? AND source_key = ?"
  ).bind(deviceId, sourceKey).first();
  if (!srcExists) {
    return jsonResponse({ ok: false, error: "Assigned IPTV source not found for this device." }, 404, true);
  }

  const stage = cleanStr(String(body.stage || "unknown").replace(/[^a-zA-Z0-9_-]/g, "_"), 40) || "unknown";
  const httpStatus = Number.isFinite(Number(body.http_status)) ? Number(body.http_status) : 0;
  const rawCode = cleanStr(String(body.code || "device_sync_error").replace(/[^a-zA-Z0-9_-]/g, "_"), 40);
  const safeMsg = cleanStr(String(body.message || "Device-assisted catalog sync failed."), 240);
  const diag = `Device sync failed at stage=${stage}${httpStatus ? ` (HTTP ${httpStatus})` : ""}: ${safeMsg}`;
  const nowIso = new Date().toISOString();

  // Clear refresh_requested_at so neither device nor admin polls/retries infinitely.
  // Preserves previously valid catalog items and last_catalog_refresh_at.
  await env.MY_DB.prepare(
    `INSERT INTO device_catalog_sync_state (
       device_id, source_key, catalog_revision, refresh_requested_at, sync_status, updated_at
     ) VALUES (?, ?, 1, NULL, 'ERROR', ?)
     ON CONFLICT(device_id, source_key) DO UPDATE SET
       refresh_requested_at = NULL,
       sync_status = 'ERROR',
       updated_at = excluded.updated_at`
  ).bind(deviceId, sourceKey, nowIso).run();

  await writeAuditLog(
    env,
    "device",
    "CATALOG_LOAD_ERROR",
    deviceId,
    "",
    `Source=${sourceKey} Code=${rawCode} ${diag}`,
    ip
  );
  return jsonResponse({ ok: true, recorded: true }, 200, true);
}

async function handleAdminGetPermissions(url, env) {
  const deviceId = cleanStr(url.searchParams.get("device_id"), 128);
  const sourceKey = sanitizeSourceKey(url.searchParams.get("source_key"));
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400);
  }
  const device = await env.MY_DB.prepare(
    "SELECT device_id, activation_code, platform, device_model, status FROM devices WHERE device_id = ?"
  ).bind(deviceId).first();
  if (!device) return jsonResponse({ ok: false, error: "Device not found." }, 404);

  const sources = (
    await env.MY_DB.prepare(
      "SELECT source_key, source_type, display_name, enabled FROM device_iptv_configs WHERE device_id = ? ORDER BY id ASC"
    ).bind(deviceId).all()
  ).results || [];

  const permRows = (
    await env.MY_DB.prepare(
      sourceKey
        ? "SELECT * FROM device_content_permissions WHERE device_id = ? AND source_key = ?"
        : "SELECT * FROM device_content_permissions WHERE device_id = ?"
    ).bind(...(sourceKey ? [deviceId, sourceKey] : [deviceId])).all()
  ).results || [];

  const rules = permRows.map((r) => {
    let ids = [];
    let cats = [];
    try { ids = JSON.parse(r.selected_ids_json || "[]"); } catch (_) { ids = []; }
    try { cats = JSON.parse(r.selected_categories_json || "[]"); } catch (_) { cats = []; }
    return {
      source_key: r.source_key,
      content_type: r.content_type,
      mode: r.mode,
      selected_ids: ids,
      selected_categories: cats,
      policy_revision: r.policy_revision,
      last_synced_revision: r.last_synced_revision,
      last_synced_at: r.last_synced_at,
      sync_status: r.sync_status
    };
  });

  const syncState = await env.MY_DB.prepare(
    "SELECT * FROM device_permission_sync_state WHERE device_id = ?"
  ).bind(deviceId).first();
  const catalogStates = (
    await env.MY_DB.prepare(
      "SELECT * FROM device_catalog_sync_state WHERE device_id = ?"
    ).bind(deviceId).all()
  ).results || [];
  const displayPolicy = await env.MY_DB.prepare(
    "SELECT display_mode FROM device_display_policies WHERE device_id = ?"
  ).bind(deviceId).first();

  return jsonResponse({
    ok: true,
    device,
    sources,
    rules,
    sync_state: syncState || { permission_revision: 0, sync_status: "SYNCED", last_synced_at: null },
    catalog_states: catalogStates,
    display_mode: displayPolicy ? displayPolicy.display_mode : ""
  });
}

async function handleAdminSavePermissions(request, env, session) {
  const body = await readJsonBody(request, 512000);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);
  const deviceId = cleanStr(body.device_id, 128);
  const sourceKey = sanitizeSourceKey(body.source_key);
  const contentType = cleanStr(body.content_type, 16).toLowerCase();
  const mode = cleanStr(body.mode, 24).toUpperCase();
  if (!isValidDeviceId(deviceId) || !sourceKey) {
    return jsonResponse({ ok: false, error: "Valid device_id and source_key are required." }, 400);
  }
  if (!VALID_CONTENT_TYPES.has(contentType)) {
    return jsonResponse({ ok: false, error: "Invalid content_type." }, 400);
  }
  if (!VALID_PERMISSION_MODES.has(mode)) {
    return jsonResponse({ ok: false, error: "Invalid permission mode." }, 400);
  }

  const selectedIds = sanitizeStringIdList(body.selected_ids, MAX_PERMISSION_IDS);
  const selectedCats = sanitizeStringIdList(body.selected_categories, MAX_PERMISSION_CATEGORIES);
  const nowIso = new Date().toISOString();

  await env.MY_DB.prepare(
    `INSERT INTO device_content_permissions (
       device_id, source_key, content_type, mode, selected_ids_json, selected_categories_json,
       policy_revision, sync_status, updated_by, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 1, 'PENDING', ?, ?)
     ON CONFLICT(device_id, source_key, content_type) DO UPDATE SET
       mode = excluded.mode,
       selected_ids_json = excluded.selected_ids_json,
       selected_categories_json = excluded.selected_categories_json,
       policy_revision = device_content_permissions.policy_revision + 1,
       sync_status = 'PENDING',
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).bind(
    deviceId, sourceKey, contentType, mode,
    JSON.stringify(selectedIds), JSON.stringify(selectedCats),
    session.username, nowIso
  ).run();

  const state = await bumpDevicePermissionRevision(env, deviceId);
  await writeAuditLog(
    env,
    session.username,
    "CONTENT_PERMISSION_UPDATED",
    deviceId,
    "",
    `Source=${sourceKey} Type=${contentType} Mode=${mode} IDs=${selectedIds.length} Cats=${selectedCats.length} PermRev=${state.permission_revision}`,
    getClientIp(request)
  );
  return jsonResponse({
    ok: true,
    permission_revision: state.permission_revision,
    selected_count: selectedIds.length,
    category_count: selectedCats.length
  });
}

async function handleAdminCopyPermissions(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);
  const fromDeviceId = cleanStr(body.from_device_id, 128);
  const fromSourceKey = sanitizeSourceKey(body.from_source_key);
  const toDeviceId = cleanStr(body.to_device_id, 128);
  const toSourceKey = sanitizeSourceKey(body.to_source_key);
  if (!isValidDeviceId(fromDeviceId) || !isValidDeviceId(toDeviceId) || !fromSourceKey || !toSourceKey) {
    return jsonResponse({ ok: false, error: "Valid source and target device/source keys are required." }, 400);
  }
  const sourceRules = (
    await env.MY_DB.prepare(
      "SELECT content_type, mode, selected_ids_json, selected_categories_json FROM device_content_permissions WHERE device_id = ? AND source_key = ?"
    ).bind(fromDeviceId, fromSourceKey).all()
  ).results || [];
  if (!sourceRules.length) {
    return jsonResponse({ ok: false, error: "No permissions found on the source device/source." }, 404);
  }
  const nowIso = new Date().toISOString();
  const stmts = sourceRules.map((r) =>
    env.MY_DB.prepare(
      `INSERT INTO device_content_permissions (
         device_id, source_key, content_type, mode, selected_ids_json, selected_categories_json,
         policy_revision, sync_status, updated_by, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, 1, 'PENDING', ?, ?)
       ON CONFLICT(device_id, source_key, content_type) DO UPDATE SET
         mode = excluded.mode,
         selected_ids_json = excluded.selected_ids_json,
         selected_categories_json = excluded.selected_categories_json,
         policy_revision = device_content_permissions.policy_revision + 1,
         sync_status = 'PENDING',
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    ).bind(toDeviceId, toSourceKey, r.content_type, r.mode, r.selected_ids_json, r.selected_categories_json, session.username, nowIso)
  );
  await env.MY_DB.batch(stmts);
  const state = await bumpDevicePermissionRevision(env, toDeviceId);
  await writeAuditLog(
    env,
    session.username,
    "CONTENT_PERMISSION_COPIED",
    toDeviceId,
    "",
    `From=${fromDeviceId}/${fromSourceKey} To=${toSourceKey} Rules=${sourceRules.length} PermRev=${state.permission_revision}`,
    getClientIp(request)
  );
  return jsonResponse({ ok: true, copied: sourceRules.length, permission_revision: state.permission_revision });
}

async function handleAdminBulkSetPermissions(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);
  const deviceId = cleanStr(body.device_id, 128);
  const sourceKey = sanitizeSourceKey(body.source_key);
  const contentType = cleanStr(body.content_type, 16).toLowerCase();
  const action = cleanStr(body.action, 24).toLowerCase();
  const q = cleanStr(body.q || "", 120).toLowerCase();
  const category = cleanStr(body.category || "", 120);
  const requestedMode = cleanStr(body.mode || "", 24).toUpperCase();

  if (!isValidDeviceId(deviceId) || !sourceKey || !VALID_CONTENT_TYPES.has(contentType)) {
    return jsonResponse({ ok: false, error: "Valid device_id, source_key, and content_type are required." }, 400);
  }
  if (!["check_all", "uncheck_all", "check_category", "uncheck_category"].includes(action)) {
    return jsonResponse({ ok: false, error: "Invalid bulk action." }, 400);
  }
  if ((action === "check_category" || action === "uncheck_category") && !category) {
    return jsonResponse({ ok: false, error: "Category is required for category bulk action." }, 400);
  }

  const existing = await env.MY_DB.prepare(
    "SELECT mode, selected_ids_json, selected_categories_json FROM device_content_permissions WHERE device_id = ? AND source_key = ? AND content_type = ?"
  ).bind(deviceId, sourceKey, contentType).first();

  let mode = VALID_PERMISSION_MODES.has(requestedMode)
    ? requestedMode
    : (existing && VALID_PERMISSION_MODES.has(existing.mode) ? existing.mode : "ALLOW_SELECTED");
  let selectedIds = new Set();
  let selectedCats = new Set();
  try {
    const parsedIds = JSON.parse(existing?.selected_ids_json || "[]");
    if (Array.isArray(parsedIds)) parsedIds.forEach((id) => selectedIds.add(String(id)));
  } catch (_) {}
  try {
    const parsedCats = JSON.parse(existing?.selected_categories_json || "[]");
    if (Array.isArray(parsedCats)) parsedCats.forEach((c) => selectedCats.add(String(c)));
  } catch (_) {}

  // Build full-catalog filter scope (NOT limited to current pagination page!).
  let whereSql = "WHERE device_id = ? AND source_key = ? AND content_type = ?";
  const binds = [deviceId, sourceKey, contentType];
  if (category) {
    whereSql += " AND (category_id = ? OR LOWER(category_name) = LOWER(?))";
    binds.push(category, category);
  }
  if (q && (action === "check_all" || action === "uncheck_all")) {
    const like = `%${q}%`;
    whereSql += " AND (LOWER(title) LIKE ? OR LOWER(category_name) LIKE ?)";
    binds.push(like, like);
  }

  const isFiltered = Boolean(category || q);
  let totalAffected = 0;

  if (!isFiltered && action === "check_all") {
    mode = "ALLOW_ALL";
    selectedIds.clear();
    selectedCats.clear();
    const row = await env.MY_DB.prepare(`SELECT COUNT(*) AS cnt FROM device_catalog_items ${whereSql}`).bind(...binds).first();
    totalAffected = Number(row?.cnt || 0);
  } else if (!isFiltered && action === "uncheck_all") {
    mode = "DISABLE_ALL";
    selectedIds.clear();
    selectedCats.clear();
    const row = await env.MY_DB.prepare(`SELECT COUNT(*) AS cnt FROM device_catalog_items ${whereSql}`).bind(...binds).first();
    totalAffected = Number(row?.cnt || 0);
  } else {
    // Switching out of ALLOW_ALL / DISABLE_ALL requires explicit item tracking.
    if (mode === "ALLOW_ALL" || mode === "DISABLE_ALL") {
      mode = "ALLOW_SELECTED";
      selectedIds.clear();
      selectedCats.clear();
    }
    const matchingRows = (
      await env.MY_DB.prepare(
        `SELECT content_id, category_id FROM device_catalog_items ${whereSql} LIMIT ${MAX_PERMISSION_IDS}`
      ).bind(...binds).all()
    ).results || [];
    totalAffected = matchingRows.length;

    const wantChecked = action === "check_all" || action === "check_category";
    // In ALLOW_SELECTED: checked === in selected set.
    // In BLOCK_SELECTED: checked === NOT in selected set (selected set stores blocked items).
    const addToSet = mode === "BLOCK_SELECTED" ? !wantChecked : wantChecked;

    if (action === "check_category" || action === "uncheck_category") {
      const catId = (matchingRows[0] && matchingRows[0].category_id) || category;
      if (addToSet) {
        selectedCats.add(catId);
        matchingRows.forEach((r) => selectedIds.add(String(r.content_id)));
      } else {
        selectedCats.delete(catId);
        selectedCats.delete(category);
        matchingRows.forEach((r) => selectedIds.delete(String(r.content_id)));
      }
    } else {
      matchingRows.forEach((r) => {
        const cid = String(r.content_id);
        if (addToSet) selectedIds.add(cid);
        else selectedIds.delete(cid);
      });
      if (!addToSet && category) {
        selectedCats.delete(category);
      }
    }
  }

  const finalIds = Array.from(selectedIds).slice(0, MAX_PERMISSION_IDS);
  const finalCats = Array.from(selectedCats).slice(0, MAX_PERMISSION_CATEGORIES);
  const nowIso = new Date().toISOString();

  await env.MY_DB.prepare(
    `INSERT INTO device_content_permissions (
       device_id, source_key, content_type, mode, selected_ids_json, selected_categories_json,
       policy_revision, sync_status, updated_by, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 1, 'PENDING', ?, ?)
     ON CONFLICT(device_id, source_key, content_type) DO UPDATE SET
       mode = excluded.mode,
       selected_ids_json = excluded.selected_ids_json,
       selected_categories_json = excluded.selected_categories_json,
       policy_revision = device_content_permissions.policy_revision + 1,
       sync_status = 'PENDING',
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).bind(
    deviceId, sourceKey, contentType, mode,
    JSON.stringify(finalIds), JSON.stringify(finalCats),
    session.username, nowIso
  ).run();

  const state = await bumpDevicePermissionRevision(env, deviceId);
  await writeAuditLog(
    env,
    session.username,
    "CONTENT_PERMISSION_BULK_UPDATED",
    deviceId,
    "",
    `Source=${sourceKey} Type=${contentType} Action=${action} Mode=${mode} Affected=${totalAffected} PermRev=${state.permission_revision}`,
    getClientIp(request)
  );
  return jsonResponse({
    ok: true,
    mode,
    selected_ids: finalIds,
    selected_categories: finalCats,
    total_affected: totalAffected,
    permission_revision: state.permission_revision
  });
}

async function handleAdminGetCatalog(url, env) {
  const deviceId = cleanStr(url.searchParams.get("device_id"), 128);
  const sourceKey = sanitizeSourceKey(url.searchParams.get("source_key"));
  const contentType = cleanStr(url.searchParams.get("type") || "live", 16).toLowerCase();
  const q = cleanStr(url.searchParams.get("q") || "", 120).toLowerCase();
  const category = cleanStr(url.searchParams.get("category") || "", 120);
  const filter = cleanStr(url.searchParams.get("filter") || "all", 16).toLowerCase();
  const page = Math.max(parseInt(url.searchParams.get("page") || "1", 10) || 1, 1);
  const pageSize = Math.min(Math.max(parseInt(url.searchParams.get("page_size") || "100", 10) || 100, 10), 200);
  const offset = (page - 1) * pageSize;

  if (!isValidDeviceId(deviceId) || !sourceKey || !VALID_CONTENT_TYPES.has(contentType)) {
    return jsonResponse({ ok: false, error: "Valid device_id, source_key, and type are required." }, 400);
  }

  let whereSql = "WHERE device_id = ? AND source_key = ? AND content_type = ?";
  const binds = [deviceId, sourceKey, contentType];
  if (category) {
    whereSql += " AND (category_id = ? OR LOWER(category_name) = LOWER(?))";
    binds.push(category, category);
  }
  if (q) {
    const like = `%${q}%`;
    whereSql += " AND (LOWER(title) LIKE ? OR LOWER(category_name) LIKE ?)";
    binds.push(like, like);
  }

  // Load saved rule for accurate enabled/disabled counts & filtering.
  const permRow = await env.MY_DB.prepare(
    "SELECT mode, selected_ids_json, selected_categories_json FROM device_content_permissions WHERE device_id = ? AND source_key = ? AND content_type = ?"
  ).bind(deviceId, sourceKey, contentType).first();
  const mode = (permRow && permRow.mode) || "ALLOW_ALL";
  const selectedIds = new Set();
  const selectedCats = new Set();
  try {
    const arr = JSON.parse(permRow?.selected_ids_json || "[]");
    if (Array.isArray(arr)) arr.forEach((x) => selectedIds.add(String(x)));
  } catch (_) {}
  try {
    const arr = JSON.parse(permRow?.selected_categories_json || "[]");
    if (Array.isArray(arr)) arr.forEach((x) => selectedCats.add(String(x)));
  } catch (_) {}

  const isItemEnabled = (it) => {
    const inSel = selectedIds.has(String(it.content_id)) || (it.category_id && selectedCats.has(String(it.category_id)));
    if (mode === "ALLOW_ALL") return true;
    if (mode === "DISABLE_ALL") return false;
    if (mode === "ALLOW_SELECTED") return Boolean(inSel);
    if (mode === "BLOCK_SELECTED") return !inSel;
    return true;
  };

  let total = 0;
  let items = [];
  if (filter === "enabled" || filter === "disabled") {
    const wantEnabled = filter === "enabled";
    const allFiltered = (
      await env.MY_DB.prepare(
        `SELECT content_id, category_id, category_name, title, has_catchup
         FROM device_catalog_items ${whereSql}
         ORDER BY category_name ASC, title ASC
         LIMIT ${MAX_PERMISSION_IDS}`
      ).bind(...binds).all()
    ).results || [];
    const matched = allFiltered.filter((it) => isItemEnabled(it) === wantEnabled);
    total = matched.length;
    items = matched.slice(offset, offset + pageSize);
  } else {
    const totalRow = await env.MY_DB.prepare(
      `SELECT COUNT(*) AS cnt FROM device_catalog_items ${whereSql}`
    ).bind(...binds).first();
    total = Number(totalRow?.cnt || 0);
    items = (
      await env.MY_DB.prepare(
        `SELECT content_id, category_id, category_name, title, has_catchup
         FROM device_catalog_items ${whereSql}
         ORDER BY category_name ASC, title ASC
         LIMIT ? OFFSET ?`
      ).bind(...binds, pageSize, offset).all()
    ).results || [];
  }

  // Compute per-category item counts + enabled counts for true tri-state checkboxes.
  const catCountRows = (
    await env.MY_DB.prepare(
      `SELECT category_id, category_name, COUNT(*) AS item_count
       FROM device_catalog_items
       WHERE device_id = ? AND source_key = ? AND content_type = ?
       GROUP BY category_id, category_name
       ORDER BY category_name ASC
       LIMIT 500`
    ).bind(deviceId, sourceKey, contentType).all()
  ).results || [];

  const catEnabledMap = new Map();
  let totalEnabledCount = 0;
  let totalCatalogCount = 0;
  if (mode === "ALLOW_ALL") {
    for (const c of catCountRows) {
      const cnt = Number(c.item_count || 0);
      catEnabledMap.set(c.category_id || c.category_name, cnt);
      totalEnabledCount += cnt;
      totalCatalogCount += cnt;
    }
  } else if (mode === "DISABLE_ALL") {
    for (const c of catCountRows) {
      const cnt = Number(c.item_count || 0);
      catEnabledMap.set(c.category_id || c.category_name, 0);
      totalCatalogCount += cnt;
    }
  } else {
    const allMetaRows = (
      await env.MY_DB.prepare(
        `SELECT content_id, category_id, category_name
         FROM device_catalog_items
         WHERE device_id = ? AND source_key = ? AND content_type = ?
         LIMIT ${MAX_PERMISSION_IDS}`
      ).bind(deviceId, sourceKey, contentType).all()
    ).results || [];
    for (const r of allMetaRows) {
      const key = r.category_id || r.category_name;
      totalCatalogCount += 1;
      if (isItemEnabled(r)) {
        totalEnabledCount += 1;
        catEnabledMap.set(key, (catEnabledMap.get(key) || 0) + 1);
      }
    }
  }

  const categories = catCountRows.map((c) => {
    const key = c.category_id || c.category_name;
    const itemCount = Number(c.item_count || 0);
    const enabledCount = catEnabledMap.get(key) || 0;
    return {
      category_id: c.category_id,
      category_name: c.category_name,
      item_count: itemCount,
      enabled_count: enabledCount
    };
  });

  const syncState = await env.MY_DB.prepare(
    "SELECT * FROM device_catalog_sync_state WHERE device_id = ? AND source_key = ?"
  ).bind(deviceId, sourceKey).first();

  let lastCatalogError = "";
  if (syncState && syncState.sync_status === "ERROR") {
    const errRow = await env.MY_DB.prepare(
      `SELECT details FROM audit_logs
       WHERE target_device_id = ? AND action = 'CATALOG_LOAD_ERROR' AND details LIKE ?
       ORDER BY id DESC LIMIT 1`
    ).bind(deviceId, `Source=${sourceKey}%`).first();
    if (errRow && errRow.details) {
      lastCatalogError = String(errRow.details).replace(/^Source=[^\s]+\s+/, "");
    }
  }

  return jsonResponse({
    ok: true,
    page,
    page_size: pageSize,
    total,
    total_catalog: totalCatalogCount,
    total_enabled: totalEnabledCount,
    total_disabled: Math.max(0, totalCatalogCount - totalEnabledCount),
    items,
    categories,
    mode,
    sync_state: syncState ? { ...syncState, sync_error: lastCatalogError } : null
  });
}

// ============================================================================
// Direct Provider Catalog Loader (Strict SSRF Guard + Metadata-Only Storage)
// ============================================================================

function isPublicProviderUrl(raw) {
  if (!raw || typeof raw !== "string") return false;
  let u;
  try {
    u = new URL(raw.trim());
  } catch (_) {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal" ||
    host === "::1" ||
    host === "::" ||
    host === "0.0.0.0"
  ) {
    return false;
  }
  // Reject IPv6 private/link-local/loopback literals.
  if (host.includes(":")) {
    if (/^(fc|fd|fe80|::1|::ffff:127\.|::ffff:10\.|::ffff:192\.168\.|::ffff:169\.254\.)/i.test(host)) {
      return false;
    }
    return true;
  }
  // Reject hex/octal/integer obfuscated IPv4 literals.
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return false;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]), b = Number(ipv4[2]), c = Number(ipv4[3]), d = Number(ipv4[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a >= 224) return false;
  }
  return true;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal, redirect: "follow" });
  } finally {
    clearTimeout(timer);
  }
}

const STALKER_MAG_USER_AGENT = "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG250";
const LEGACY_DEFAULT_STALKER_SERIAL = "BEDACD4569BAF";
const STALKER_STB_PROFILE_PARAMS = Object.freeze({
  ver: "ImageDescription: 0.2.18-r14-pub-250; ImageDate: Fri Jan 15 15:20:44 EET 2016; PORTAL version: 5.6.0; API Version: JS API version: 328; STB API version: 134; Player Engine version: 0x566",
  stb_type: "MAG250",
  hw_version: "1.7-BD-00",
  image_version: "218",
  client_type: "STB",
  num_banks: "2",
  video_out: "hdmi",
  hd: "1"
});

function normalizeStalkerSerial(serialNumber) {
  const trimmed = String(serialNumber || "").trim();
  if (!trimmed || trimmed.toUpperCase() === LEGACY_DEFAULT_STALKER_SERIAL) return "";
  return trimmed;
}

function buildStalkerCfduid(serialNumber) {
  const prefix = String(serialNumber || "").toLowerCase().replace(/[^a-f0-9]/g, "");
  return `${prefix}e030245495acd6ebfc1`.slice(0, 32).padEnd(32, "0");
}

async function sha1HexUpper(input) {
  const buf = new TextEncoder().encode(String(input || ""));
  const hash = await crypto.subtle.digest("SHA-1", buf);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

function classifyProviderBlock(res, bodyPreview) {
  const server = String(res?.headers?.get?.("server") || "").toLowerCase();
  const cfRay = res?.headers?.get?.("cf-ray") || "";
  const cfMitigated = String(res?.headers?.get?.("cf-mitigated") || "").toLowerCase();
  const ctype = String(res?.headers?.get?.("content-type") || "").toLowerCase();
  const preview = String(bodyPreview || "").toLowerCase();
  if (cfMitigated === "challenge" || (server.includes("cloudflare") && (preview.includes("just a moment") || preview.includes("cf-browser-verification") || preview.includes("attention required") || ctype.includes("text/html")))) {
    return { code: "cloudflare_waf_403", serverHint: "cloudflare", hint: "Provider firewall/Cloudflare WAF blocked server-side access. Use Refresh via Device." };
  }
  if (preview.includes("authorization failed") || preview.includes("access denied") || preview.includes("invalid mac") || preview.includes("blocked")) {
    return { code: "provider_auth_403", serverHint: server.slice(0, 40) || "portal", hint: "Provider rejected authentication/MAC/device identity or blocked access." };
  }
  if (cfRay && server.includes("cloudflare")) {
    return { code: "cloudflare_ip_403", serverHint: "cloudflare", hint: "Provider behind Cloudflare refused Worker request (HTTP 403). Use Refresh via Device." };
  }
  return { code: "provider_refused_403", serverHint: server.slice(0, 40) || "unknown", hint: "Provider refused server-side connection (HTTP 403). Verify MAC/portal/IP rules or click Refresh via Device." };
}

function buildStalkerHeaders(cfg, token, opts = {}) {
  const mac = String(cfg.macAddress || "").trim();
  const sn = normalizeStalkerSerial(cfg.stalkerSerialNumber);
  // Match SmartView StalkerIdentity.java & stalker-request-identity.util.ts verbatim:
  // raw MAC (never percent-encode colons!), stb_lang, timezone, optional __cfduid.
  const cookieParts = [
    `mac=${mac}`,
    "stb_lang=en_US@rg=dezzzz",
    "timezone=Europe/Berlin"
  ];
  if (sn) cookieParts.push(`__cfduid=${buildStalkerCfduid(sn)}`);
  const ua = (cfg.userAgent && String(cfg.userAgent).trim()) || opts.userAgentOverride || STALKER_MAG_USER_AGENT;
  const h = {
    Cookie: cookieParts.join("; "),
    "User-Agent": ua,
    "X-User-Agent": opts.xUserAgentOverride || ua,
    Accept: "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    Connection: "keep-alive"
  };
  if (sn) h["SN"] = sn;
  if (token) h["Authorization"] = `Bearer ${token}`;
  if (cfg.referrer) h["Referer"] = String(cfg.referrer).trim();
  else if (opts.refererOverride) h["Referer"] = opts.refererOverride;
  if (cfg.origin) h["Origin"] = String(cfg.origin).trim();
  return h;
}

async function fetchJsonSafely(url, headers = {}, stage = "request") {
  const res = await fetchWithTimeout(url, { headers });
  const text = await res.text();
  if (!res.ok) {
    const cls = res.status === 403 ? classifyProviderBlock(res, text.slice(0, 800)) : null;
    const msg = cls
      ? `Provider returned HTTP 403 at ${stage} (${cls.serverHint}). ${cls.hint}`
      : `Provider returned HTTP ${res.status} at ${stage}.`;
    const err = new Error(msg);
    err.status = res.status;
    err.stage = stage;
    err.code = cls ? cls.code : (res.status === 401 ? "auth_failed" : "provider_error");
    err.serverHint = cls ? cls.serverHint : "";
    throw err;
  }
  const trimmed = text.trim();
  if (/^(authorization failed|access denied)\b/i.test(trimmed)) {
    const err = new Error(`Provider rejected authentication at ${stage}.`);
    err.status = 403;
    err.stage = stage;
    err.code = "provider_auth_403";
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch (_) {
    const ctype = String(res.headers?.get?.("content-type") || "").split(";")[0];
    const err = new Error(`Provider returned non-JSON (${ctype || "unknown"}) at ${stage} (possible firewall, HTML login/challenge, or wrong endpoint).`);
    err.stage = stage;
    err.code = "non_json_response";
    throw err;
  }
}

function buildProviderHeaders(cfg, extra = {}) {
  const h = { Accept: "application/json, text/plain, */*", ...extra };
  if (cfg.userAgent) h["User-Agent"] = cfg.userAgent;
  else h["User-Agent"] = "Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG200 stbapp ver: 2 rev: 250 Safari/533.3";
  if (cfg.referrer) h["Referer"] = cfg.referrer;
  if (cfg.origin) h["Origin"] = cfg.origin;
  return h;
}

function parseM3uMetadata(text, maxItems = 15000) {
  const lines = text.split(/\r?\n/);
  const items = [];
  const seen = new Set();
  for (let i = 0; i < lines.length && items.length < maxItems; i++) {
    const line = lines[i].trim();
    if (!line.startsWith("#EXTINF:")) continue;
    const commaIdx = line.lastIndexOf(",");
    const attrs = commaIdx >= 0 ? line.slice(0, commaIdx) : line;
    const rawTitle = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : "";
    const tvgId = (/tvg-id="([^"]*)"/i.exec(attrs)?.[1] || "").trim();
    const tvgName = (/tvg-name="([^"]*)"/i.exec(attrs)?.[1] || "").trim();
    const groupTitle = (/group-title="([^"]*)"/i.exec(attrs)?.[1] || "Uncategorized").trim();
    const catchupAttr = (/catchup="([^"]*)"/i.exec(attrs)?.[1] || "").trim();
    const catchupDays = Number(/catchup-days="(\d+)"/i.exec(attrs)?.[1] || 0);
    const title = cleanStr(rawTitle || tvgName || tvgId, 200);
    if (!title) continue;
    const baseId = tvgId || `${groupTitle}:${title}`;
    const contentId = cleanStr(baseId.replace(/[^a-zA-Z0-9_.:-]/g, "_"), 120) || `m3u_${items.length + 1}`;
    const uniqueId = seen.has(contentId) ? `${contentId}_${items.length + 1}`.slice(0, 120) : contentId;
    seen.add(uniqueId);
    const categoryId = cleanStr(groupTitle.toLowerCase().replace(/[^a-z0-9]+/g, "_"), 100) || "uncategorized";
    items.push({
      content_type: "live",
      content_id: uniqueId,
      category_id: categoryId,
      category_name: cleanStr(groupTitle, 120) || "Uncategorized",
      title,
      has_catchup: Boolean(catchupAttr || catchupDays > 0)
    });
  }
  return items;
}

async function fetchXtreamCatalogDirect(cfg) {
  const base = cfg.serverUrl.replace(/\/+$/, "");
  if (!isPublicProviderUrl(base)) {
    const err = new Error("Blocked non-public provider URL.");
    err.code = "ssrf_blocked";
    throw err;
  }
  const authQs = `username=${encodeURIComponent(cfg.username)}&password=${encodeURIComponent(cfg.password)}`;
  const headers = buildProviderHeaders(cfg);
  const apiBase = `${base}/player_api.php?${authQs}`;

  const [liveCats, liveStreams, vodCats, vodStreams, seriesCats, seriesList] = await Promise.all([
    fetchJsonSafely(`${apiBase}&action=get_live_categories`, headers).catch(() => []),
    fetchJsonSafely(`${apiBase}&action=get_live_streams`, headers),
    fetchJsonSafely(`${apiBase}&action=get_vod_categories`, headers).catch(() => []),
    fetchJsonSafely(`${apiBase}&action=get_vod_streams`, headers).catch(() => []),
    fetchJsonSafely(`${apiBase}&action=get_series_categories`, headers).catch(() => []),
    fetchJsonSafely(`${apiBase}&action=get_series`, headers).catch(() => [])
  ]);

  const toCatMap = (arr) => {
    const m = new Map();
    if (Array.isArray(arr)) {
      arr.forEach((c) => {
        if (c && c.category_id !== undefined) {
          m.set(String(c.category_id), cleanStr(String(c.category_name || c.category_id), 120));
        }
      });
    }
    return m;
  };
  const liveMap = toCatMap(liveCats);
  const vodMap = toCatMap(vodCats);
  const serMap = toCatMap(seriesCats);

  const items = [];
  if (Array.isArray(liveStreams)) {
    for (const s of liveStreams.slice(0, 15000)) {
      if (!s || s.stream_id === undefined) continue;
      const cid = String(s.category_id || "");
      const hasCatchup = Number(s.tv_archive || 0) === 1;
      const item = {
        content_type: "live",
        content_id: cleanStr(String(s.stream_id), 120),
        category_id: cleanStr(cid, 120),
        category_name: liveMap.get(cid) || cid || "Live TV",
        title: cleanStr(String(s.name || s.stream_id), 200),
        has_catchup: hasCatchup
      };
      items.push(item);
      if (hasCatchup) {
        items.push({ ...item, content_type: "catchup" });
      }
    }
  }
  if (Array.isArray(vodStreams)) {
    for (const s of vodStreams.slice(0, 10000)) {
      if (!s || s.stream_id === undefined) continue;
      const cid = String(s.category_id || "");
      items.push({
        content_type: "movie",
        content_id: cleanStr(String(s.stream_id), 120),
        category_id: cleanStr(cid, 120),
        category_name: vodMap.get(cid) || cid || "Movies",
        title: cleanStr(String(s.name || s.stream_id), 200),
        has_catchup: false
      });
    }
  }
  if (Array.isArray(seriesList)) {
    for (const s of seriesList.slice(0, 10000)) {
      if (!s || s.series_id === undefined) continue;
      const cid = String(s.category_id || "");
      items.push({
        content_type: "series",
        content_id: cleanStr(String(s.series_id), 120),
        category_id: cleanStr(cid, 120),
        category_name: serMap.get(cid) || cid || "Series",
        title: cleanStr(String(s.name || s.series_id), 200),
        has_catchup: false
      });
    }
  }
  return items;
}

function stalkerApiCandidates(portalUrl) {
  const clean = String(portalUrl || "").trim().replace(/\/+$/, "");
  if (/\.php(\?|$)/i.test(clean)) return [clean];
  // Strip trailing /c or /stalker_portal/c UI path if owner pasted the browser URL.
  const withoutC = clean.replace(/\/stalker_portal\/c$/i, "/stalker_portal").replace(/\/c$/i, "");
  const cands = [
    `${withoutC}/portal.php`,
    `${withoutC}/server/load.php`,
    `${withoutC}/stalker_portal/server/load.php`
  ];
  if (withoutC !== clean) {
    cands.push(`${clean}/portal.php`);
  }
  return Array.from(new Set(cands));
}

async function fetchStalkerCatalogDirect(cfg) {
  if (!isPublicProviderUrl(cfg.portalUrl)) {
    const err = new Error("Blocked non-public Stalker portal URL.");
    err.code = "ssrf_blocked";
    err.stage = "validate_url";
    throw err;
  }
  const mac = String(cfg.macAddress || "").trim();
  const sn = normalizeStalkerSerial(cfg.stalkerSerialNumber);
  const prehash = mac ? await sha1HexUpper(mac) : "";
  const portalOrigin = (() => {
    try { return new URL(String(cfg.portalUrl).trim()).origin; } catch (_) { return ""; }
  })();

  const headerProfiles = [
    { name: "mag250", opts: {} },
    {
      name: "mag250-alt",
      opts: {
        xUserAgentOverride: "Model: MAG250; Link: WiFi",
        refererOverride: portalOrigin ? `${portalOrigin}/c/` : undefined
      }
    }
  ];

  let endpoint = "";
  let token = "";
  let handshakeRandom = "";
  let notValidToken = false;
  let activeOpts = {};
  let lastErr = new Error("Could not connect to Stalker portal.");
  lastErr.stage = "handshake";

  for (const cand of stalkerApiCandidates(cfg.portalUrl)) {
    for (const prof of headerProfiles) {
      const hsHeaders = buildStalkerHeaders(cfg, "", prof.opts);
      const hsParams = new URLSearchParams({
        type: "stb",
        action: "handshake",
        token: "",
        ...(prehash ? { prehash } : {}),
        JsHttpRequest: "1-xml"
      });
      try {
        const hs = await fetchJsonSafely(`${cand}?${hsParams.toString()}`, hsHeaders, "handshake");
        const t = hs?.js?.token;
        if (t) {
          endpoint = cand;
          token = String(t);
          handshakeRandom = String(hs?.js?.random || "");
          notValidToken = Number(hs?.js?.not_valid || 0) === 1;
          activeOpts = prof.opts;
          break;
        }
      } catch (e) {
        lastErr = e;
        // Only try alternate header profile on HTTP 403; never spam 404/network timeouts.
        if (e.status !== 403) break;
      }
    }
    if (endpoint && token) break;
    // If Cloudflare WAF blocked the origin itself with 403 on first candidate, stop early.
    if (lastErr.code === "cloudflare_waf_403") break;
  }

  if (!endpoint || !token) {
    const err = new Error(lastErr.message || "Stalker handshake failed.");
    err.code = lastErr.code || (lastErr.status === 401 || lastErr.status === 403 ? "auth_failed" : "provider_error");
    err.status = lastErr.status || 0;
    err.stage = lastErr.stage || "handshake";
    err.serverHint = lastErr.serverHint || "";
    throw err;
  }

  const authHeaders = buildStalkerHeaders(cfg, token, activeOpts);
  const runGetProfile = async (authSecondStep) => {
    const metrics = {
      mac,
      model: "MAG250",
      type: "STB",
      ...(handshakeRandom ? { random: handshakeRandom } : {}),
      ...(sn ? { sn } : {})
    };
    const p = new URLSearchParams({
      type: "stb",
      action: "get_profile",
      ...STALKER_STB_PROFILE_PARAMS,
      not_valid_token: notValidToken ? "1" : "0",
      auth_second_step: authSecondStep ? "1" : "0",
      metrics: JSON.stringify(metrics),
      ...(sn ? { sn } : {}),
      ...(cfg.stalkerDeviceId1 ? { device_id: String(cfg.stalkerDeviceId1).trim() } : {}),
      ...(cfg.stalkerDeviceId2 ? { device_id2: String(cfg.stalkerDeviceId2).trim() } : {}),
      ...(cfg.stalkerSignature1 ? { signature: String(cfg.stalkerSignature1).trim() } : {}),
      ...(cfg.stalkerSignature2 ? { signature2: String(cfg.stalkerSignature2).trim() } : {}),
      ...(prehash ? { prehash } : {}),
      JsHttpRequest: "1-xml"
    });
    return fetchJsonSafely(`${endpoint}?${p.toString()}`, authHeaders, "get_profile");
  };

  let profileResp = null;
  try {
    profileResp = await runGetProfile(false);
  } catch (e) {
    if (e.status === 401 || e.status === 403) throw e;
    // Some portals omit/fail get_profile while allowing catalog APIs; keep going only for non-auth errors.
  }

  if (profileResp?.js && Number(profileResp.js.status) === 2 && cfg.username && cfg.password) {
    const doAuthParams = new URLSearchParams({
      type: "stb",
      action: "do_auth",
      login: String(cfg.username),
      password: String(cfg.password),
      ...(cfg.stalkerDeviceId1 ? { device_id: String(cfg.stalkerDeviceId1).trim() } : {}),
      ...(cfg.stalkerDeviceId2 ? { device_id2: String(cfg.stalkerDeviceId2).trim() } : {}),
      JsHttpRequest: "1-xml"
    });
    const doAuthResp = await fetchJsonSafely(`${endpoint}?${doAuthParams.toString()}`, authHeaders, "do_auth");
    if (doAuthResp?.js === true) {
      profileResp = await runGetProfile(true);
    } else {
      const err = new Error("Portal login/password authentication (do_auth) failed.");
      err.code = "auth_failed";
      err.stage = "do_auth";
      throw err;
    }
  }
  if (profileResp?.js && Number(profileResp.js.status) === 1) {
    const msg = cleanStr(String(profileResp.js.block_msg || profileResp.js.msg || "Account or device blocked by provider."), 180);
    const err = new Error(`Provider refused profile: ${msg}`);
    err.code = "provider_auth_403";
    err.status = 403;
    err.stage = "get_profile";
    throw err;
  }

  const genresResp = await fetchJsonSafely(
    `${endpoint}?type=itv&action=get_genres&JsHttpRequest=1-xml`,
    authHeaders,
    "get_genres"
  ).catch(() => ({}));

  let channelsResp = null;
  let channelsErr = null;
  try {
    channelsResp = await fetchJsonSafely(
      `${endpoint}?type=itv&action=get_all_channels&JsHttpRequest=1-xml`,
      authHeaders,
      "get_all_channels"
    );
  } catch (e) {
    channelsErr = e;
  }

  let rawList = Array.isArray(channelsResp?.js?.data)
    ? channelsResp.js.data
    : (Array.isArray(channelsResp?.js) ? channelsResp.js : []);

  // Fallback to paginated itv get_ordered_list if get_all_channels failed (non-403) or was empty.
  if (!rawList.length && (!channelsErr || channelsErr.status !== 403)) {
    const fallbackItems = [];
    for (let p = 1; p <= 20; p++) {
      const listResp = await fetchJsonSafely(
        `${endpoint}?type=itv&action=get_ordered_list&genre=*&p=${p}&JsHttpRequest=1-xml`,
        authHeaders,
        "get_ordered_list"
      ).catch((e) => {
        if (!channelsErr) channelsErr = e;
        return null;
      });
      const pageItems = Array.isArray(listResp?.js?.data) ? listResp.js.data : [];
      if (!pageItems.length) break;
      fallbackItems.push(...pageItems);
      const total = Number(listResp?.js?.total_items || 0);
      const perPage = Number(listResp?.js?.max_page_items || pageItems.length || 14);
      if (total > 0 && p * perPage >= total) break;
    }
    rawList = fallbackItems;
  }

  if (!rawList.length && channelsErr) {
    throw channelsErr;
  }

  const genreMap = new Map();
  const genres = Array.isArray(genresResp?.js) ? genresResp.js : [];
  for (const g of genres) {
    if (g && g.id !== undefined) {
      genreMap.set(String(g.id), cleanStr(String(g.title || g.name || g.id), 120));
    }
  }

  const items = [];
  for (const ch of rawList.slice(0, 15000)) {
    if (!ch || ch.id === undefined) continue;
    const catId = String(ch.tv_genre_id || ch.genre_id || "");
    const title = cleanStr(String(ch.name || ch.title || ch.id), 200);
    if (!title) continue;
    const hasCatchup = Number(ch.enable_tv_archive || ch.tv_archive || 0) === 1;
    // Metadata ONLY: NEVER store cmd, stream URLs, tokens, or MAC.
    const item = {
      content_type: "live",
      content_id: cleanStr(String(ch.id), 120),
      category_id: cleanStr(catId, 120),
      category_name: genreMap.get(catId) || cleanStr(String(ch.genre_title || catId || "Live TV"), 120),
      title,
      has_catchup: hasCatchup
    };
    items.push(item);
    if (hasCatchup) items.push({ ...item, content_type: "catchup" });
  }

  // Also fetch Stalker Movies (VOD) & Series with bounded pagination (metadata only).
  for (const [stalkerType, mappedType, defaultCat] of [["vod", "movie", "Movies"], ["series", "series", "Series"]]) {
    try {
      const catResp = await fetchJsonSafely(`${endpoint}?type=${stalkerType}&action=get_categories&JsHttpRequest=1-xml`, authHeaders, `${stalkerType}_categories`).catch(() => ({}));
      const catMap = new Map();
      if (Array.isArray(catResp?.js)) {
        for (const c of catResp.js) {
          if (c && c.id !== undefined) {
            catMap.set(String(c.id), cleanStr(String(c.title || c.name || c.id), 120));
          }
        }
      }
      const maxPages = 15; // Safe bounded ceiling for Worker CPU/subrequest limits
      for (let p = 1; p <= maxPages; p++) {
        const listResp = await fetchJsonSafely(
          `${endpoint}?type=${stalkerType}&action=get_ordered_list&category=*&p=${p}&JsHttpRequest=1-xml`,
          authHeaders,
          `${stalkerType}_list`
        ).catch(() => null);
        const pageItems = Array.isArray(listResp?.js?.data) ? listResp.js.data : [];
        if (!pageItems.length) break;
        for (const entry of pageItems) {
          if (!entry || entry.id === undefined) continue;
          const cid = String(entry.category_id || "");
          const title = cleanStr(String(entry.name || entry.o_name || entry.title || entry.id), 200);
          if (!title) continue;
          items.push({
            content_type: mappedType,
            content_id: cleanStr(String(entry.id), 120),
            category_id: cleanStr(cid, 120),
            category_name: catMap.get(cid) || cleanStr(String(entry.category_title || cid || defaultCat), 120),
            title,
            has_catchup: false
          });
        }
        const total = Number(listResp?.js?.total_items || 0);
        const perPage = Number(listResp?.js?.max_page_items || pageItems.length || 14);
        if (total > 0 && p * perPage >= total) break;
      }
    } catch (_) {
      // Keep live items if a portal restricts vod/series endpoints.
    }
  }
  return items;
}

async function handleAdminLoadCatalogDirect(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);
  const deviceId = cleanStr(body.device_id, 128);
  const sourceKey = sanitizeSourceKey(body.source_key);
  if (!isValidDeviceId(deviceId) || !sourceKey) {
    return jsonResponse({ ok: false, error: "Valid device_id and source_key are required." }, 400);
  }
  if (!env.IPTV_CONFIG_ENCRYPTION_KEY) {
    return jsonResponse({ ok: false, error: "IPTV encryption key is not configured." }, 503);
  }

  const row = await env.MY_DB.prepare(
    `SELECT source_type, display_name, config_encrypted, config_iv, key_version
     FROM device_iptv_configs
     WHERE device_id = ? AND source_key = ?`
  ).bind(deviceId, sourceKey).first();
  if (!row) {
    return jsonResponse({ ok: false, error: "Assigned IPTV source not found." }, 404);
  }

  let cfg;
  try {
    cfg = await decryptIptvConfig(env, deviceId, sourceKey, row.config_encrypted, row.config_iv, row.key_version);
  } catch (_) {
    return jsonResponse({ ok: false, error: "Could not decrypt assigned IPTV configuration." }, 500);
  }

  const nowIso = new Date().toISOString();
  let items = [];
  try {
    if (row.source_type === "xtream") {
      items = await fetchXtreamCatalogDirect(cfg);
    } else if (row.source_type === "m3u") {
      if (!isPublicProviderUrl(cfg.url)) {
        const err = new Error("Blocked non-public M3U URL.");
        err.code = "ssrf_blocked";
        throw err;
      }
      const res = await fetchWithTimeout(cfg.url, { headers: buildProviderHeaders(cfg) }, 15000);
      if (!res.ok) {
        const err = new Error(`M3U server returned HTTP ${res.status}.`);
        err.status = res.status;
        throw err;
      }
      const text = await res.text();
      if (text.length > 12 * 1024 * 1024) {
        throw new Error("M3U playlist is too large for direct Worker load. Use device-assisted refresh instead.");
      }
      items = parseM3uMetadata(text);
    } else if (row.source_type === "stalker") {
      items = await fetchStalkerCatalogDirect(cfg);
    } else {
      throw new Error("Unsupported IPTV source type.");
    }
  } catch (err) {
    const safeMsg = cleanStr(err?.message || "Provider connection failed.", 240);
    const stage = cleanStr(err?.stage || "unknown", 40);
    const httpStatus = Number.isFinite(Number(err?.status)) ? Number(err.status) : 0;
    const serverHint = cleanStr(err?.serverHint || "", 40);
    const code = err?.code || (httpStatus === 401 || httpStatus === 403 ? "auth_failed" : "provider_error");
    await env.MY_DB.prepare(
      `INSERT INTO device_catalog_sync_state (
         device_id, source_key, catalog_revision, sync_status, updated_at
       ) VALUES (?, ?, 1, 'ERROR', ?)
       ON CONFLICT(device_id, source_key) DO UPDATE SET
         sync_status = 'ERROR',
         updated_at = excluded.updated_at`
    ).bind(deviceId, sourceKey, nowIso).run();
    await writeAuditLog(env, session.username, "CATALOG_LOAD_ERROR", deviceId, "", `Source=${sourceKey} Stage=${stage} Code=${code} ${safeMsg}`, getClientIp(request));
    return jsonResponse(
      {
        ok: false,
        code,
        stage,
        http_status: httpStatus,
        server_hint: serverHint,
        error: safeMsg,
        device_assisted_recommended: code !== "ssrf_blocked"
      },
      code === "ssrf_blocked" ? 400 : 502
    );
  }

  if (!items.length) {
    const emptyMsg = "Provider returned an empty catalog (check credentials, provider IP restrictions, or use device-assisted refresh).";
    await env.MY_DB.prepare(
      `INSERT INTO device_catalog_sync_state (
         device_id, source_key, catalog_revision, sync_status, updated_at
       ) VALUES (?, ?, 1, 'ERROR', ?)
       ON CONFLICT(device_id, source_key) DO UPDATE SET
         sync_status = 'ERROR',
         updated_at = excluded.updated_at`
    ).bind(deviceId, sourceKey, nowIso).run();
    await writeAuditLog(env, session.username, "CATALOG_LOAD_ERROR", deviceId, "", `Source=${sourceKey} ${emptyMsg}`, getClientIp(request));
    return jsonResponse({ ok: false, code: "empty_catalog", error: emptyMsg, device_assisted_recommended: true }, 502);
  }

  // Replace existing catalog items in safe batches (metadata only — zero URLs/passwords).
  const byType = { live: 0, movie: 0, series: 0, catchup: 0 };
  const touchedTypes = new Set(items.map((it) => it.content_type));
  const deleteStmts = Array.from(touchedTypes).map((ct) =>
    env.MY_DB.prepare(
      "DELETE FROM device_catalog_items WHERE device_id = ? AND source_key = ? AND content_type = ?"
    ).bind(deviceId, sourceKey, ct)
  );
  if (deleteStmts.length) await env.MY_DB.batch(deleteStmts);

  const BATCH = 100;
  for (let i = 0; i < items.length; i += BATCH) {
    const slice = items.slice(i, i + BATCH);
    const stmts = slice.map((it) => {
      if (it.content_type in byType) byType[it.content_type] += 1;
      return env.MY_DB.prepare(
        `INSERT INTO device_catalog_items (
           device_id, source_key, content_type, content_id, category_id, category_name, title, has_catchup, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(device_id, source_key, content_type, content_id) DO UPDATE SET
           category_id = excluded.category_id,
           category_name = excluded.category_name,
           title = excluded.title,
           has_catchup = excluded.has_catchup,
           updated_at = excluded.updated_at`
      ).bind(deviceId, sourceKey, it.content_type, it.content_id, it.category_id, it.category_name, it.title, it.has_catchup ? 1 : 0, nowIso);
    });
    await env.MY_DB.batch(stmts);
  }

  await env.MY_DB.prepare(
    `INSERT INTO device_catalog_sync_state (
       device_id, source_key, catalog_revision, live_count, movie_count, series_count, catchup_count,
       refresh_requested_at, last_catalog_refresh_at, sync_status, updated_at
     ) VALUES (?, ?, 1, ?, ?, ?, ?, NULL, ?, 'SYNCED', ?)
     ON CONFLICT(device_id, source_key) DO UPDATE SET
       catalog_revision = device_catalog_sync_state.catalog_revision + 1,
       live_count = excluded.live_count,
       movie_count = excluded.movie_count,
       series_count = excluded.series_count,
       catchup_count = excluded.catchup_count,
       refresh_requested_at = NULL,
       last_catalog_refresh_at = excluded.last_catalog_refresh_at,
       sync_status = 'SYNCED',
       updated_at = excluded.updated_at`
  ).bind(deviceId, sourceKey, byType.live, byType.movie, byType.series, byType.catchup, nowIso, nowIso).run();

  await writeAuditLog(
    env,
    session.username,
    "CATALOG_LOADED_DIRECT",
    deviceId,
    "",
    `Source=${sourceKey} Type=${row.source_type} Live=${byType.live} Movie=${byType.movie} Series=${byType.series} Catchup=${byType.catchup}`,
    getClientIp(request)
  );

  return jsonResponse({
    ok: true,
    counts: byType,
    total: items.length,
    last_catalog_refresh_at: nowIso
  });
}

async function handleAdminRefreshCatalog(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);
  const deviceId = cleanStr(body.device_id, 128);
  const sourceKey = sanitizeSourceKey(body.source_key);
  if (!isValidDeviceId(deviceId) || !sourceKey) {
    return jsonResponse({ ok: false, error: "Valid device_id and source_key are required." }, 400);
  }
  const nowIso = new Date().toISOString();
  await env.MY_DB.prepare(
    `INSERT INTO device_catalog_sync_state (
       device_id, source_key, catalog_revision, refresh_requested_at, sync_status, updated_at
     ) VALUES (?, ?, 1, ?, 'PENDING', ?)
     ON CONFLICT(device_id, source_key) DO UPDATE SET
       catalog_revision = device_catalog_sync_state.catalog_revision + 1,
       refresh_requested_at = excluded.refresh_requested_at,
       sync_status = 'PENDING',
       updated_at = excluded.updated_at`
  ).bind(deviceId, sourceKey, nowIso, nowIso).run();
  await bumpDevicePermissionRevision(env, deviceId);
  await writeAuditLog(
    env,
    session.username,
    "CATALOG_REFRESH_REQUESTED",
    deviceId,
    "",
    `Source=${sourceKey}`,
    getClientIp(request)
  );
  return jsonResponse({ ok: true, refresh_requested_at: nowIso });
}

async function handleAdminDeviceCustomerEdit(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);
  const deviceId = cleanStr(body.device_id, 128);
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400);
  }
  const customerName = cleanStr(body.customer_name, 120);
  const customerContact = cleanStr(body.customer_contact, 120);
  const customerEmail = cleanStr(body.customer_email, 160);
  const notes = cleanStr(body.notes, 500);
  const nowIso = new Date().toISOString();
  const res = await env.MY_DB.prepare(
    `UPDATE devices
     SET customer_name = ?, customer_contact = ?, customer_email = ?, notes = ?, updated_at = ?
     WHERE device_id = ?`
  ).bind(customerName, customerContact, customerEmail, notes, nowIso, deviceId).run();
  if (!res.meta || res.meta.changes !== 1) {
    return jsonResponse({ ok: false, error: "Device not found." }, 404);
  }
  await writeAuditLog(env, session.username, "CUSTOMER_DETAILS_UPDATED", deviceId, "", "Updated optional customer details", getClientIp(request));
  return jsonResponse({ ok: true, device_id: deviceId });
}

async function handleAdminDeviceDisplayMode(request, env, session) {
  const body = await readJsonBody(request, 65536);
  if (!body) return jsonResponse({ ok: false, error: "Invalid JSON payload." }, 400);
  const deviceId = cleanStr(body.device_id, 128);
  const displayMode = cleanStr(body.display_mode, 32).toLowerCase();
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400);
  }
  if (!VALID_DISPLAY_MODES.has(displayMode)) {
    return jsonResponse({ ok: false, error: "Invalid display mode." }, 400);
  }
  const nowIso = new Date().toISOString();
  await env.MY_DB.prepare(
    `INSERT INTO device_display_policies (device_id, display_mode, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(device_id) DO UPDATE SET
       display_mode = excluded.display_mode,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).bind(deviceId, displayMode, session.username, nowIso).run();
  const state = await bumpDevicePermissionRevision(env, deviceId);
  await writeAuditLog(
    env,
    session.username,
    "DISPLAY_MODE_UPDATED",
    deviceId,
    "",
    `Mode=${displayMode || "user-default"} PermRev=${state.permission_revision}`,
    getClientIp(request)
  );
  return jsonResponse({ ok: true, display_mode: displayMode, permission_revision: state.permission_revision });
}

async function handleAdminDeviceAuditLogs(url, env) {
  const deviceId = cleanStr(url.searchParams.get("device_id"), 128);
  if (!isValidDeviceId(deviceId)) {
    return jsonResponse({ ok: false, error: "Valid device_id is required." }, 400);
  }
  const rows = (
    await env.MY_DB.prepare(
      `SELECT id, actor, action, target_device_id, target_license_key, details, ip_address, created_at
       FROM audit_logs WHERE target_device_id = ? ORDER BY id DESC LIMIT 100`
    ).bind(deviceId).all()
  ).results || [];
  return jsonResponse({ ok: true, logs: rows });
}

// ============================================================================
// Web Crypto Primitives (ECDSA P-256 & PBKDF2-SHA256)
// ============================================================================

async function importSigningPrivateKey(jwkString) {
  const jwk = typeof jwkString === "string" ? JSON.parse(jwkString) : jwkString;
  return await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );
}

async function signLicensePayload(jwkString, payloadB64) {
  const privateKey = await importSigningPrivateKey(jwkString);
  const sigBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new TextEncoder().encode(payloadB64)
  );
  return bytesToBase64Url(new Uint8Array(sigBuf));
}

async function importDeviceVerifyPublicKey(spkiB64) {
  return await crypto.subtle.importKey(
    "spki",
    base64ToBytes(spkiB64),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"]
  );
}

async function verifyDeviceSignature(spkiB64, message, sigB64) {
  try {
    const pubKey = await importDeviceVerifyPublicKey(spkiB64);
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pubKey,
      base64ToBytes(sigB64),
      new TextEncoder().encode(message)
    );
  } catch (_) {
    return false;
  }
}

async function hashPasswordPbkdf2(password) {
  const iterations = 100000;
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return `pbkdf2_sha256$${iterations}$${bytesToBase64(salt)}$${bytesToBase64(new Uint8Array(bits))}`;
}

async function verifyPasswordPbkdf2(password, stored) {
  try {
    const parts = stored.split("$");
    if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
    const iterations = parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations < 10000 || iterations > 500000) return false;
    const salt = base64ToBytes(parts[2]);
    const expected = base64ToBytes(parts[3]);
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
      keyMaterial,
      expected.length * 8
    );
    return constantTimeEqualBytes(new Uint8Array(bits), expected);
  } catch (_) {
    return false;
  }
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ============================================================================
// Rate Limiting, Audit Logging & Helpers
// ============================================================================

async function allocateUniqueActivationCode(env) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const candidate = `SV-${randomCode(4)}-${randomCode(4)}`;
    const dup = await env.MY_DB.prepare(
      "SELECT 1 FROM devices WHERE activation_code = ?"
    ).bind(candidate).first();
    if (!dup) return candidate;
  }
  return "";
}

async function checkRateLimit(env, bucketKey, maxHits, windowSec) {
  const nowSec = Math.floor(Date.now() / 1000);
  const row = await env.MY_DB.prepare(
    "SELECT hit_count, window_start FROM rate_limits WHERE bucket_key = ?"
  ).bind(bucketKey).first();

  if (!row || nowSec - row.window_start >= windowSec) {
    await env.MY_DB.prepare(
      `INSERT INTO rate_limits (bucket_key, hit_count, window_start)
       VALUES (?, 1, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET hit_count = 1, window_start = excluded.window_start`
    ).bind(bucketKey, nowSec).run();
    return true;
  }

  if (row.hit_count >= maxHits) return false;
  await env.MY_DB.prepare(
    "UPDATE rate_limits SET hit_count = hit_count + 1 WHERE bucket_key = ?"
  ).bind(bucketKey).run();
  return true;
}

async function writeAuditLog(env, actor, action, deviceId, licenseKey, details, ipAddress) {
  try {
    await env.MY_DB.prepare(
      `INSERT INTO audit_logs (actor, action, target_device_id, target_license_key, details, ip_address)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(actor, action, deviceId || "", licenseKey || "", details || "", ipAddress || "").run();
  } catch (_) {
    // Non-fatal
  }
}

function randomCode(len) {
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += ACTIVATION_ALPHABET[arr[i] % ACTIVATION_ALPHABET.length];
  }
  return out;
}

function randomHex(bytesLen) {
  const arr = new Uint8Array(bytesLen);
  crypto.getRandomValues(arr);
  return Array.from(arr).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function isValidDeviceId(id) {
  return typeof id === "string" && /^[a-zA-Z0-9._-]{16,128}$/.test(id);
}

function cleanStr(val, maxLen) {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

async function readJsonBody(request, maxBytes) {
  try {
    const text = await request.text();
    if (!text || text.length > maxBytes) return null;
    return JSON.parse(text);
  } catch (_) {
    return null;
  }
}

function getClientIp(request) {
  return request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
}

function getCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0 && part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return "";
}

function isSameOriginRequest(request) {
  const reqUrl = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (origin) return origin === reqUrl.origin;
  const referer = request.headers.get("Referer");
  if (referer) {
    try {
      return new URL(referer).origin === reqUrl.origin;
    } catch (_) {
      return false;
    }
  }
  return false;
}

function constantTimeEqual(a, b) {
  const ea = new TextEncoder().encode(String(a || ""));
  const eb = new TextEncoder().encode(String(b || ""));
  return constantTimeEqualBytes(ea, eb);
}

function constantTimeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function bytesToBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function utf8ToBase64Url(str) {
  return bytesToBase64Url(new TextEncoder().encode(str));
}

function base64ToBytes(b64) {
  const norm = b64.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function csvEscape(val) {
  const s = String(val === null || val === undefined ? "" : val);
  return `"${s.replace(/"/g, '""')}"`;
}

function corsHeaders() {
  const h = new Headers();
  h.set("Access-Control-Allow-Origin", "*");
  h.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  h.set("Access-Control-Allow-Headers", "Content-Type");
  h.set("Access-Control-Max-Age", "86400");
  return h;
}

function baseSecurityHeaders(contentType, includeCors = false) {
  const h = new Headers();
  h.set("Content-Type", contentType);
  h.set("X-Content-Type-Options", "nosniff");
  h.set("X-Frame-Options", "DENY");
  h.set("Referrer-Policy", "no-referrer");
  h.set("Cache-Control", "no-store");
  h.set(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; form-action 'self'; frame-ancestors 'none';"
  );
  if (includeCors) {
    h.set("Access-Control-Allow-Origin", "*");
    h.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    h.set("Access-Control-Allow-Headers", "Content-Type");
  }
  return h;
}

function jsonResponse(data, status = 200, includeCors = false) {
  return new Response(JSON.stringify(data), {
    status,
    headers: baseSecurityHeaders("application/json; charset=utf-8", includeCors)
  });
}

function htmlResponse(html, status = 200) {
  return new Response(html, {
    status,
    headers: baseSecurityHeaders("text/html; charset=utf-8", false)
  });
}

// ============================================================================
// Mobile QR Payment Proof Upload Page (/pay/:token) — XSS-Safe DOM
// ============================================================================

function renderMobileUploadHtml(token) {
  const safeTokenJson = JSON.stringify(String(token || "").replace(/[^a-f0-9]/gi, ""));
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>SmartView — Activation Request</title>
<style>
  :root {
    --bg: #0b1020; --panel: #131b31; --card: #192442; --border: #2a3963;
    --accent: #3b82f6; --accent2: #7c3aed; --text: #f1f5f9; --muted: #94a3b8;
    --ok: #22c55e; --err: #ef4444;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); padding: 16px; }
  .box { max-width: 480px; margin: 0 auto; background: var(--panel); border: 1px solid var(--border); border-radius: 16px; padding: 20px; }
  .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 4px; }
  .logo { width: 34px; height: 34px; border-radius: 9px; background: linear-gradient(135deg, var(--accent), var(--accent2)); display: flex; align-items: center; justify-content: center; font-weight: 800; }
  h1 { margin: 0; font-size: 20px; }
  .muted { color: var(--muted); font-size: 13px; }
  .info { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 12px; margin: 14px 0; }
  .code { font-family: ui-monospace, monospace; font-size: 18px; font-weight: 700; letter-spacing: 1px; }
  .upi-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
  .qr { display: block; max-width: 190px; max-height: 190px; margin: 10px auto; border-radius: 10px; background: #fff; padding: 6px; }
  label { display: block; font-size: 12px; color: var(--muted); margin: 12px 0 4px; }
  input, textarea { width: 100%; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 9px; padding: 10px 12px; font-size: 14px; }
  button { background: var(--card); color: var(--text); border: 1px solid var(--border); border-radius: 9px; padding: 10px 14px; font-size: 14px; font-weight: 600; cursor: pointer; }
  button.primary { width: 100%; margin-top: 16px; background: linear-gradient(135deg, var(--accent), var(--accent2)); border: 0; }
  .preview { max-width: 100%; max-height: 220px; border-radius: 10px; border: 1px solid var(--border); margin-top: 8px; display: block; }
  .hidden { display: none !important; }
  .msg { margin-top: 12px; padding: 10px 12px; border-radius: 9px; font-size: 13px; }
  .msg.ok { background: #14532d; border: 1px solid var(--ok); color: #dcfce7; }
  .msg.err { background: #7f1d1d; border: 1px solid var(--err); color: #fee2e2; }
</style>
</head>
<body>
<div class="box">
  <div class="brand">
    <div class="logo">SV</div>
    <div>
      <h1>SmartView</h1>
      <div class="muted">Developed by RaviPatidar · Owner Approval Required</div>
    </div>
  </div>

  <div id="loading" class="muted" style="margin-top:14px;">Loading activation details...</div>
  <div id="fatalErr" class="msg err hidden"></div>

  <div id="content" class="hidden">
    <div class="info">
      <div class="muted">Device Code</div>
      <div id="devCode" class="code"></div>
      <div id="instrLine" class="muted" style="margin-top:8px;">Your request will be reviewed within 24 hours. Please contact us on WhatsApp and share your activation code.</div>
      <div class="upi-row" style="margin-top:10px;">
        <div>
          <div class="muted">WhatsApp Owner Support</div>
          <div id="waVal" style="font-family: ui-monospace, monospace; font-size: 14px; font-weight:700;">+91 6353017537</div>
        </div>
        <a id="btnOpenWa" href="https://wa.me/916353017537" target="_blank" rel="noopener noreferrer" style="background:#16a34a;color:#fff;padding:9px 14px;border-radius:9px;text-decoration:none;font-weight:700;font-size:13px;">Contact on WhatsApp</a>
      </div>
    </div>

    <div class="muted">All fields below are optional. You may submit with every field blank.</div>

    <label for="fName">Customer Name (Optional)</label>
    <input id="fName" maxlength="120" />
    <label for="fMobile">Mobile Number (Optional)</label>
    <input id="fMobile" maxlength="40" />
    <label for="fEmail">Email (Optional)</label>
    <input id="fEmail" type="email" maxlength="160" />

    <div id="proofWrap" class="hidden">
      <input id="fRef" type="hidden" value="" />
      <input id="fFile" type="file" class="hidden" accept="image/jpeg,image/png,image/webp" />
      <div id="previewWrap" class="hidden">
        <img id="ssPreview" class="preview" alt="Screenshot preview" />
        <button id="btnRemoveSs" type="button" style="margin-top:6px;">Remove</button>
      </div>
    </div>

    <label for="fNotes">Message (Optional)</label>
    <textarea id="fNotes" rows="2" maxlength="500"></textarea>

    <button id="btnSubmit" class="primary" type="button">Submit Activation Request</button>
    <div id="statusMsg" class="msg hidden"></div>
  </div>
</div>

<script>
(function () {
  const TOKEN = ${safeTokenJson};
  const $ = (id) => document.getElementById(id);
  let ssBase64 = "";
  let ssMime = "";

  function setMsg(text, ok) {
    const el = $("statusMsg");
    el.textContent = text;
    el.className = "msg " + (ok ? "ok" : "err");
  }

  async function compressImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Could not read image."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Invalid image file."));
        img.onload = () => {
          const maxDim = 1280;
          let w = img.width, h = img.height;
          if (w > maxDim || h > maxDim) {
            const s = Math.min(maxDim / w, maxDim / h);
            w = Math.round(w * s);
            h = Math.round(h * s);
          }
          const c = document.createElement("canvas");
          c.width = w; c.height = h;
          const ctx = c.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          const mime = file.type === "image/png" ? "image/png" : "image/jpeg";
          let q = 0.82;
          let dataUrl = c.toDataURL(mime, q);
          while (dataUrl.length > 900000 && q > 0.4) {
            q -= 0.12;
            dataUrl = c.toDataURL("image/jpeg", q);
          }
          const outMime = dataUrl.startsWith("data:image/png") ? "image/png" : "image/jpeg";
          resolve({ dataUrl, mime: outMime });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function init() {
    try {
      const res = await fetch("/api/mobile/info?token=" + encodeURIComponent(TOKEN));
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Invalid link.");
      $("loading").classList.add("hidden");
      $("content").classList.remove("hidden");
      $("devCode").textContent = data.activation_code;
      $("instrLine").textContent = data.approval_message || "Your request will be reviewed within 24 hours. Please contact us on WhatsApp and share your activation code.";
      const waNum = data.whatsapp_number || "+91 6353017537";
      const waUrl = data.whatsapp_url || "https://wa.me/916353017537";
      $("waVal").textContent = waNum;
      $("btnOpenWa").href = waUrl + "?text=" + encodeURIComponent("Hello SmartView, please approve my activation code: " + data.activation_code);
    } catch (e) {
      $("loading").classList.add("hidden");
      $("fatalErr").textContent = e.message;
      $("fatalErr").classList.remove("hidden");
    }
  }

  $("fFile").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    try {
      const out = await compressImage(file);
      ssBase64 = out.dataUrl;
      ssMime = out.mime;
      $("ssPreview").src = out.dataUrl;
      $("previewWrap").classList.remove("hidden");
    } catch (err) {
      setMsg(err.message, false);
    }
  });

  $("btnRemoveSs").addEventListener("click", () => {
    ssBase64 = ""; ssMime = "";
    $("fFile").value = "";
    $("previewWrap").classList.add("hidden");
  });

  $("btnSubmit").addEventListener("click", async () => {
    $("btnSubmit").disabled = true;
    try {
      const res = await fetch("/api/mobile/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: TOKEN,
          customer_name: $("fName").value.trim(),
          customer_contact: $("fMobile").value.trim(),
          customer_email: $("fEmail").value.trim(),
          payment_reference: $("fRef").value.trim(),
          notes: $("fNotes").value.trim(),
          screenshot_base64: ssBase64,
          screenshot_mime: ssMime
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Submission failed.");
      setMsg(data.message || "Submitted! Your TV will unlock once approved by the owner.", true);
    } catch (e) {
      setMsg(e.message, false);
      $("btnSubmit").disabled = false;
    }
  });

  init();
})();
</script>
</body>
</html>`;
}

// ============================================================================
// SmartView Admin Web Panel — Zero Dependencies, XSS-Safe DOM
// ============================================================================

function renderAdminHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>SmartView Admin</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%232563EB'/%3E%3Ctext x='32' y='42' text-anchor='middle' font-family='system-ui,sans-serif' font-size='26' font-weight='800' fill='%23fff'%3ESV%3C/text%3E%3C/svg%3E" />
<style>
  :root {
    --bg: #080E1E; --panel: #101A33; --card: #162344; --border: #253660;
    --accent: #2563EB; --accent-hi: #3B82F6; --accent2: #7C3AED;
    --text: #F1F5F9; --muted: #94A3B8;
    --ok: #22C55E; --warn: #F59E0B; --err: #EF4444;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--text); }
  header { background: var(--panel); border-bottom: 1px solid var(--border); padding: 14px 20px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; }
  .brand { display: flex; align-items: center; gap: 11px; }
  .logo { width: 34px; height: 34px; border-radius: 9px; background: linear-gradient(135deg, var(--accent), var(--accent2)); display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 13px; letter-spacing: 0.5px; }
  h1 { margin: 0; font-size: 18px; letter-spacing: 0.3px; }
  .wrap { max-width: 1320px; margin: 0 auto; padding: 20px; }
  .card { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 18px; margin-bottom: 16px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .kpi { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 14px; }
  .kpi .lbl { font-size: 12px; color: var(--muted); }
  .kpi .val { font-size: 24px; font-weight: 700; margin-top: 4px; }
  .tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
  button { background: var(--card); color: var(--text); border: 1px solid var(--border); border-radius: 9px; padding: 9px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
  button.primary, button.active { background: var(--accent); border-color: var(--accent-hi); }
  button.ok { background: #14532D; border-color: var(--ok); }
  button.warn { background: #78350F; border-color: var(--warn); }
  button.err { background: #7F1D1D; border-color: var(--err); }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  input, select, textarea { width: 100%; background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 8px; padding: 9px 11px; font-size: 14px; }
  label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 5px; margin-top: 10px; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: flex-end; }
  .row > * { flex: 1; min-width: 170px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; }
  .table-wrap { overflow-x: auto; }
  .pill { display: inline-block; padding: 3px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; background: var(--card); border: 1px solid var(--border); }
  .pill.ACTIVE { background: #14532D; border-color: var(--ok); color: #DCFCE7; }
  .pill.PAYMENT_SUBMITTED { background: #1E3A8A; border-color: var(--accent-hi); color: #DBEAFE; }
  .pill.PENDING_PAYMENT { background: #1E293B; color: #CBD5E1; }
  .pill.EXPIRED, .pill.SUSPENDED, .pill.TRANSFER_REQUIRED { background: #78350F; border-color: var(--warn); color: #FEF3C7; }
  .pill.REVOKED, .pill.REJECTED { background: #7F1D1D; border-color: var(--err); color: #FEE2E2; }
  .pill.APPROVED { background: #14532D; border-color: var(--ok); color: #DCFCE7; }
  .pill.SUBMITTED { background: #1E3A8A; border-color: var(--accent-hi); color: #DBEAFE; }
  .actions { display: flex; flex-wrap: wrap; gap: 5px; }
  .actions button { padding: 5px 9px; font-size: 12px; }
  .hidden { display: none !important; }
  .toast { position: fixed; right: 18px; bottom: 18px; background: var(--card); border: 1px solid var(--accent-hi); padding: 12px 16px; border-radius: 10px; font-size: 13px; max-width: 400px; z-index: 60; }
  .login-box { max-width: 420px; margin: 60px auto; }
  .muted { color: var(--muted); font-size: 12px; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .modal-bg { position: fixed; inset: 0; background: rgba(4, 7, 16, 0.78); display: flex; align-items: center; justify-content: center; padding: 16px; z-index: 50; }
  .modal { background: var(--panel); border: 1px solid var(--border); border-radius: 14px; padding: 20px; width: 100%; max-width: 480px; max-height: 90vh; overflow-y: auto; }
  .modal h3 { margin: 0 0 8px; }
  .qr-preview { max-width: 160px; max-height: 160px; border-radius: 8px; background: #fff; padding: 6px; margin-top: 8px; display: block; }
  .ss-img { max-width: 100%; max-height: 65vh; border-radius: 8px; border: 1px solid var(--border); display: block; margin: 10px auto; }
</style>
</head>
<body>
<header>
  <div class="brand">
    <div class="logo">SV</div>
    <div>
      <h1>SmartView Admin</h1>
      <div class="muted">Developed by RaviPatidar</div>
    </div>
  </div>
  <div class="row" style="flex:0; min-width:auto; align-items:center;">
    <span id="hdrUser" class="muted"></span>
    <button id="btnLogout" class="hidden">Sign Out</button>
  </div>
</header>

<div class="wrap">
  <div id="authSection" class="card login-box">
    <h2 id="authTitle" style="margin-top:0;">Owner Sign In</h2>
    <p id="authDesc" class="muted">Private SmartView Admin console. Authorized owner access only.</p>
    <form id="authForm" novalidate>
      <label for="inUser">Username</label>
      <input id="inUser" name="username" autocomplete="username" />
      <label for="inPass">Password</label>
      <input id="inPass" name="password" type="password" autocomplete="current-password" />
      <div style="margin-top:14px;">
        <button id="btnAuthSubmit" type="submit" class="primary" style="width:100%;">Sign In</button>
      </div>
    </form>
    <p id="authErr" role="alert" style="color:var(--err); font-size:13px;"></p>
  </div>

  <div id="appSection" class="hidden">
    <div class="tabs">
      <button class="active" data-tab="devices">Devices</button>
      <button data-tab="payments">Payments &amp; Proofs</button>
      <button data-tab="settings">Settings &amp; QR</button>
      <button data-tab="audit">Audit Log</button>
      <button id="btnRefreshAll">Refresh</button>
    </div>

    <div id="kpiGrid" class="grid"></div>

    <!-- Tab: Devices -->
    <div id="tabDevices" class="card">
      <div class="row" style="margin-bottom:12px;">
        <input id="searchQ" placeholder="Search SV code, device ID, name, mobile, email, model, UTR..." />
        <select id="filterStatus" style="max-width:220px;">
          <option value="ALL">All Statuses</option>
          <option value="PENDING">Pending (All)</option>
          <option value="PAYMENT_SUBMITTED">Payment Submitted</option>
          <option value="PENDING_PAYMENT">Awaiting Request</option>
          <option value="ACTIVE">Approved (Active)</option>
          <option value="EXPIRED">Expired</option>
          <option value="BLOCKED">Blocked (Suspended/Revoked)</option>
          <option value="REJECTED">Rejected</option>
        </select>
        <button id="btnSearch" class="primary" style="flex:0;">Search</button>
        <button id="btnExportCsv" style="flex:0;">Export CSV</button>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Code &amp; Device</th>
              <th>Customer</th>
              <th>Status &amp; Expiry</th>
              <th>Price / Proof / License</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="devicesBody"></tbody>
        </table>
      </div>
    </div>

    <!-- Tab: Payments -->
    <div id="tabPayments" class="card hidden">
      <h2 style="margin-top:0;">Payment Submissions &amp; History</h2>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Code &amp; Device</th>
              <th>Customer</th>
              <th>Reference / Amount</th>
              <th>Status &amp; Proof</th>
            </tr>
          </thead>
          <tbody id="paymentsBody"></tbody>
        </table>
      </div>
    </div>

    <!-- Tab: Settings -->
    <div id="tabSettings" class="card hidden">
      <h2 style="margin-top:0;">SmartView Approval &amp; App Settings</h2>
      <div class="kpi" style="margin-bottom:14px;">
        <div class="lbl">Customer Approval Channel (WhatsApp Only)</div>
        <div style="margin-top:4px;font-size:14px;">Contact: <strong>SHLOK07</strong> · WhatsApp: <strong class="mono">+91 6353017537</strong> · <span class="muted">https://wa.me/916353017537</span> · Review target: 24 hours.</div>
        <div class="muted" style="margin-top:4px;">Mandatory owner-managed-only mode is active on all platforms. Legacy UPI details are never exposed to customers or public API responses.</div>
      </div>
      <div class="row">
        <div><label>Default Price (Owner Internal)</label><input id="setPrice" placeholder="e.g. 499 (or blank)" /></div>
        <div><label>Currency</label><input id="setCurrency" placeholder="INR" /></div>
        <div><label>Legacy UPI ID (Archived / Private)</label><input id="setUpi" placeholder="Not shown to customers" /></div>
        <div><label>Payee Name</label><input id="setPayee" placeholder="SmartView" /></div>
      </div>
      <div class="row">
        <div>
          <label>Upload / Replace Payment QR Image (PNG / JPG / WEBP)</label>
          <input id="setQrFile" type="file" accept="image/png,image/jpeg,image/webp" />
          <div style="margin-top:6px;">
            <button id="btnClearQr" type="button">Clear QR Image</button>
          </div>
          <img id="setQrPreview" class="qr-preview hidden" alt="Payment QR Preview" />
        </div>
        <div>
          <label>Or QR Image URL (https:// or data:image/...)</label>
          <input id="setQr" placeholder="https://..." />
          <label>Allow Payment Proof Submission</label>
          <select id="setAllowProof">
            <option value="1">Enabled (Customers can attach UTR/screenshot)</option>
            <option value="0">Disabled (Request only)</option>
          </select>
        </div>
      </div>
      <label>Payment Instructions</label>
      <textarea id="setInstructions" rows="3"></textarea>
      <div class="row">
        <div><label>Developer / Support Label</label><input id="setSupport" placeholder="Developed by RaviPatidar" /></div>
        <div><label>Min Supported Version</label><input id="setMinVer" placeholder="1.0.0" /></div>
        <div><label>Latest Version</label><input id="setLatestVer" placeholder="1.0.0" /></div>
      </div>
      <div class="row">
        <div><label>Update Notice</label><input id="setUpdateMsg" /></div>
        <div>
          <label>Maintenance Mode</label>
          <select id="setMaint">
            <option value="0">Off</option>
            <option value="1">On</option>
          </select>
        </div>
        <div><label>Maintenance Message</label><input id="setMaintMsg" /></div>
      </div>
      <div style="margin-top:16px;">
        <button id="btnSaveSettings" class="primary">Save Settings</button>
      </div>
    </div>

    <!-- Tab: Audit -->
    <div id="tabAudit" class="card hidden">
      <h2 style="margin-top:0;">Admin Audit Log</h2>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Device / License</th><th>Details</th></tr></thead>
          <tbody id="auditBody"></tbody>
        </table>
      </div>
    </div>
  </div>
</div>

<!-- Modal Backdrop -->
<div id="modalBg" class="modal-bg hidden">
  <div id="modalBox" class="modal"></div>
</div>

<div id="toast" class="toast hidden"></div>

<script>
(function () {
  let csrfToken = "";
  let bootstrapMode = false;
  let activeBlobUrl = "";

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add("hidden"), 4500);
  }

  function clearEl(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function mk(tag, text, cls) {
    const el = document.createElement(tag);
    if (text !== undefined && text !== null) el.textContent = String(text);
    if (cls) el.className = cls;
    return el;
  }

  function closeModal() {
    $("modalBg").classList.add("hidden");
    clearEl($("modalBox"));
    if (activeBlobUrl) {
      URL.revokeObjectURL(activeBlobUrl);
      activeBlobUrl = "";
    }
  }

  function openModal(title, buildFn) {
    const box = $("modalBox");
    clearEl(box);
    box.appendChild(mk("h3", title));
    buildFn(box);
    $("modalBg").classList.remove("hidden");
  }

  $("modalBg").addEventListener("click", (e) => {
    if (e.target === $("modalBg")) closeModal();
  });

  async function api(url, method = "GET", body = null) {
    const opts = { method, credentials: "same-origin", headers: {} };
    if (method !== "GET") {
      opts.headers["Content-Type"] = "application/json";
      if (csrfToken) opts.headers["X-CSRF-Token"] = csrfToken;
      opts.body = JSON.stringify(body || {});
    }
    const res = await fetch(url, opts);
    const data = await res.json().catch(() => ({ ok: false, error: "Invalid server response" }));
    if (!res.ok || data.ok === false) throw new Error(data.error || ("HTTP " + res.status));
    return data;
  }

  async function openScreenshotModal(screenshotId) {
    openModal("Payment Proof Screenshot #" + screenshotId, (box) => {
      const status = mk("div", "Loading screenshot securely...", "muted");
      box.appendChild(status);
      const closeBtn = mk("button", "Close");
      closeBtn.style.marginTop = "12px";
      closeBtn.addEventListener("click", closeModal);
      fetch("/api/admin/payment/screenshot/" + encodeURIComponent(screenshotId), { credentials: "same-origin" })
        .then((r) => {
          if (!r.ok) throw new Error("Could not load screenshot (HTTP " + r.status + ")");
          return r.blob();
        })
        .then((blob) => {
          activeBlobUrl = URL.createObjectURL(blob);
          const img = document.createElement("img");
          img.src = activeBlobUrl;
          img.className = "ss-img";
          img.alt = "Payment Proof";
          status.textContent = "Private owner-verified image:";
          box.insertBefore(img, closeBtn);
        })
        .catch((err) => { status.textContent = err.message; });
      box.appendChild(closeBtn);
    });
  }

  function openApproveModal(d, defaultFree) {
    openModal((defaultFree ? "Free Activation: " : "Save Config & Approve Device: ") + d.activation_code, async (box) => {
      box.style.maxWidth = "560px";
      const sumBox = mk("div", "Loading pre-approval summary...", "kpi");
      sumBox.style.marginBottom = "12px";
      box.appendChild(sumBox);

      let allowAllCheck = null;
      let summary = null;
      try {
        summary = await api("/api/admin/device/approval-summary?device_id=" + encodeURIComponent(d.device_id));
        clearEl(sumBox);
        const srcText = (summary.sources || []).length
          ? summary.sources.map((s) => s.display_name + " (" + s.source_type.toUpperCase() + ")").join(", ")
          : "None assigned yet";
        sumBox.appendChild(mk("div", "Assigned IPTV Source: " + srcText, ""));
        sumBox.appendChild(mk("div", "Catalog Status: " + summary.catalog_status, "muted"));
        const t = summary.totals || {};
        ["live", "movie", "series", "catchup"].forEach((ct) => {
          const r = t[ct] || { total: 0, allowed: 0, blocked: 0, mode: "DISABLE_ALL" };
          sumBox.appendChild(mk("div", ct.toUpperCase() + ": Allowed " + r.allowed + " · Blocked " + r.blocked + " (Total " + r.total + " · " + r.mode + ")", "muted mono"));
        });
        if (!summary.has_explicit_permissions) {
          const warnLbl = mk("label", ""); warnLbl.style.display = "flex"; warnLbl.style.alignItems = "center"; warnLbl.style.gap = "8px"; warnLbl.style.marginTop = "8px"; warnLbl.style.color = "var(--warn)";
          allowAllCheck = document.createElement("input"); allowAllCheck.type = "checkbox"; allowAllCheck.style.width = "auto";
          warnLbl.appendChild(allowAllCheck);
          warnLbl.appendChild(mk("span", "Explicitly confirm approving with no saved per-channel restrictions."));
          sumBox.appendChild(warnLbl);
        }
      } catch (err) {
        sumBox.textContent = "Could not load approval summary: " + err.message;
      }

      const lType = mk("label", "Activation Type");
      const sType = document.createElement("select");
      [["paid", "Paid Activation"], ["free", "Free / Complimentary Activation"]].forEach(([v, t]) => {
        const o = document.createElement("option"); o.value = v; o.textContent = t; sType.appendChild(o);
      });
      sType.value = defaultFree ? "free" : "paid";

      const lDur = mk("label", "Duration");
      const sDur = document.createElement("select");
      [["lifetime", "Lifetime (Never Expires)"], ["custom", "Custom Expiry Date"]].forEach(([v, t]) => {
        const o = document.createElement("option"); o.value = v; o.textContent = t; sDur.appendChild(o);
      });

      const lExp = mk("label", "Expiry Date & Time");
      const inExp = document.createElement("input");
      inExp.type = "datetime-local";
      lExp.classList.add("hidden"); inExp.classList.add("hidden");
      sDur.addEventListener("change", () => {
        const show = sDur.value === "custom";
        lExp.classList.toggle("hidden", !show);
        inExp.classList.toggle("hidden", !show);
      });

      const lAmt = mk("label", "Amount Paid (optional override)");
      const inAmt = document.createElement("input");
      inAmt.value = defaultFree ? "0" : (d.custom_price || "");
      inAmt.placeholder = "Defaults to custom or global price";

      const lNote = mk("label", "Owner Note (optional)");
      const inNote = document.createElement("input");
      inNote.value = defaultFree ? "Free activation by owner" : "Approved by owner";

      const btns = mk("div", "", "row");
      btns.style.marginTop = "16px";
      const okBtn = mk("button", "Save Configuration & Approve", "ok");
      const cancelBtn = mk("button", "Cancel");
      cancelBtn.addEventListener("click", () => { box.style.maxWidth = ""; closeModal(); });
      okBtn.addEventListener("click", async () => {
        const payload = {
          device_id: d.device_id,
          complimentary: sType.value === "free",
          is_lifetime: sDur.value === "lifetime",
          expires_at: sDur.value === "custom" && inExp.value ? new Date(inExp.value).toISOString() : "",
          amount_paid: inAmt.value.trim(),
          reason: inNote.value.trim(),
          require_permissions_saved: Boolean(summary && summary.sources && summary.sources.length > 0),
          allow_all_confirmed: Boolean(allowAllCheck && allowAllCheck.checked)
        };
        try {
          await api("/api/admin/device/approve", "POST", payload);
          box.style.maxWidth = "";
          closeModal();
          showToast("Device approved with configured permissions.");
          await loadAll();
        } catch (err) {
          showToast("Approval blocked: " + err.message);
        }
      });
      btns.appendChild(okBtn); btns.appendChild(cancelBtn);
      [lType, sType, lDur, sDur, lExp, inExp, lAmt, inAmt, lNote, inNote, btns].forEach((el) => box.appendChild(el));
    });
  }

  function openExtendModal(d) {
    openModal("Extend License: " + d.activation_code, (box) => {
      const lDur = mk("label", "New Validity");
      const sDur = document.createElement("select");
      [["custom", "Set New Expiry Date"], ["lifetime", "Convert to Lifetime"]].forEach(([v, t]) => {
        const o = document.createElement("option"); o.value = v; o.textContent = t; sDur.appendChild(o);
      });
      const lExp = mk("label", "Expiry Date & Time");
      const inExp = document.createElement("input");
      inExp.type = "datetime-local";
      sDur.addEventListener("change", () => {
        const show = sDur.value === "custom";
        lExp.classList.toggle("hidden", !show);
        inExp.classList.toggle("hidden", !show);
      });
      const btns = mk("div", "", "row");
      btns.style.marginTop = "16px";
      const okBtn = mk("button", "Save Expiry", "primary");
      const cancelBtn = mk("button", "Cancel");
      cancelBtn.addEventListener("click", closeModal);
      okBtn.addEventListener("click", async () => {
        const payload = {
          device_id: d.device_id,
          is_lifetime: sDur.value === "lifetime",
          expires_at: sDur.value === "custom" && inExp.value ? new Date(inExp.value).toISOString() : ""
        };
        closeModal();
        await runAction("/api/admin/device/extend", payload);
      });
      btns.appendChild(okBtn); btns.appendChild(cancelBtn);
      [lDur, sDur, lExp, inExp, btns].forEach((el) => box.appendChild(el));
    });
  }

  function openIptvConfigModal(d) {
    openModal("IPTV Configuration: " + d.activation_code, async (box) => {
      box.style.maxWidth = "680px";
      const idNote = mk("div", "Activation Code: " + d.activation_code + "  ·  Device ID: " + d.device_id, "muted mono");
      idNote.style.marginBottom = "8px";
      const statusEl = mk("div", "Loading encrypted configuration...", "muted");
      const bodyWrap = mk("div", "");
      const closeBtn = mk("button", "Close");
      closeBtn.style.marginTop = "14px";
      closeBtn.addEventListener("click", () => {
        box.style.maxWidth = "";
        closeModal();
      });
      box.appendChild(idNote);
      box.appendChild(statusEl);
      box.appendChild(bodyWrap);
      box.appendChild(closeBtn);

      let editingKey = "";
      async function refreshPanel() {
        clearEl(bodyWrap);
        statusEl.textContent = "Loading...";
        let resp;
        try {
          resp = await api("/api/admin/device/iptv-config?device_id=" + encodeURIComponent(d.device_id));
        } catch (err) {
          statusEl.textContent = "Error: " + err.message;
          return;
        }
        statusEl.textContent = resp.encryption_configured
          ? ("Encrypted at rest (AES-256-GCM) · Config Rev: " + (resp.policy?.config_revision || 0) + (resp.policy?.refresh_requested_at ? " · Refresh pending" : ""))
          : "WARNING: Set Cloudflare secret IPTV_CONFIG_ENCRYPTION_KEY before saving IPTV sources.";

        // Mandatory owner-managed-only policy (enforced for all customer devices) + Force Refresh
        const polBar = mk("div", "", "row");
        polBar.style.margin = "10px 0 14px";
        const polBadge = mk("div", "Managed-Only Mode: MANDATORY (ON)", "pill ACTIVE");
        polBadge.style.display = "inline-flex"; polBadge.style.alignItems = "center"; polBadge.style.justifyContent = "center";
        const refBtn = mk("button", "Request Sync Refresh", "");
        refBtn.addEventListener("click", async () => {
          await api("/api/admin/device/iptv-config/refresh", "POST", { device_id: d.device_id });
          showToast("Configuration refresh requested for customer device.");
          await refreshPanel();
          await loadDevices();
        });
        polBar.appendChild(polBadge);
        polBar.appendChild(refBtn);
        bodyWrap.appendChild(polBar);

        // Existing assigned sources
        const list = resp.sources || [];
        const listTitle = mk("div", "Assigned Sources (" + list.length + ")", "");
        listTitle.style.fontWeight = "600";
        listTitle.style.marginBottom = "6px";
        bodyWrap.appendChild(listTitle);

        if (!list.length) {
          bodyWrap.appendChild(mk("div", "No owner-managed IPTV sources assigned to this device yet.", "muted"));
        } else {
          list.forEach((src) => {
            const card = mk("div", "", "kpi");
            card.style.marginBottom = "8px";
            const head = mk("div", src.display_name + " [" + src.source_type.toUpperCase() + "] · " + (src.enabled ? "ENABLED" : "DISABLED") + " · " + src.sync_status, "");
            head.style.fontWeight = "600";
            card.appendChild(head);
            card.appendChild(mk("div", "Key: " + src.source_key + " · Rev " + src.revision + " · Last sync: " + (src.last_synced_at ? src.last_synced_at.slice(0, 19).replace("T", " ") : "Never"), "muted mono"));
            if (src.decrypt_error) card.appendChild(mk("div", src.decrypt_error, "muted"));
            if (src.sync_error) card.appendChild(mk("div", "Last sync error: " + src.sync_error, "muted"));
            const acts = mk("div", "", "actions");
            acts.style.marginTop = "8px";
            const bEdit = mk("button", "Edit / Replace", "primary");
            bEdit.addEventListener("click", () => populateForm(src));
            const bToggle = mk("button", src.enabled ? "Disable" : "Enable", src.enabled ? "warn" : "ok");
            bToggle.addEventListener("click", async () => {
              await api("/api/admin/device/iptv-config/toggle", "POST", {
                device_id: d.device_id,
                source_key: src.source_key,
                enabled: !src.enabled
              });
              showToast(src.enabled ? "Source disabled." : "Source enabled.");
              await refreshPanel();
              await loadDevices();
            });
            const bDel = mk("button", "Remove", "err");
            bDel.addEventListener("click", async () => {
              if (!confirm("Remove IPTV source '" + src.display_name + "' from " + d.activation_code + "?")) return;
              await api("/api/admin/device/iptv-config/delete", "POST", {
                device_id: d.device_id,
                source_key: src.source_key,
                confirm: true
              });
              showToast("Source removed.");
              await refreshPanel();
              await loadDevices();
            });
            acts.appendChild(bEdit);
            acts.appendChild(bToggle);
            acts.appendChild(bDel);
            card.appendChild(acts);
            bodyWrap.appendChild(card);
          });
        }

        // Add / Edit form
        const formBox = mk("div", "", "kpi");
        formBox.style.marginTop = "14px";
        const formHeading = mk("div", "Add New IPTV Source", "");
        formHeading.style.fontWeight = "600";
        formBox.appendChild(formHeading);

        const mkField = (labelText, tag = "input", type = "text", placeholder = "") => {
          const l = mk("label", labelText);
          const el = document.createElement(tag);
          if (tag === "input") el.type = type;
          if (placeholder) el.placeholder = placeholder;
          return { l, el };
        };

        const fType = mkField("Source Type", "select");
        [["stalker", "Stalker Portal"], ["xtream", "Xtream Codes"], ["m3u", "M3U Playlist"]].forEach(([v, t]) => {
          const o = document.createElement("option"); o.value = v; o.textContent = t; fType.el.appendChild(o);
        });
        const fName = mkField("Source Display Name", "input", "text", "e.g. SmartView Live TV");
        const fPortal = mkField("Portal URL (Stalker)", "input", "url", "http://portal.example.com/stalker_portal/c/");
        const fMac = mkField("MAC Address (Stalker)", "input", "text", "00:1A:79:XX:XX:XX");
        const fSerial = mkField("Serial Number (optional)", "input");
        const fDev1 = mkField("Device ID 1 (optional)", "input");
        const fDev2 = mkField("Device ID 2 (optional)", "input");
        const fSig1 = mkField("Signature 1 (optional)", "input");
        const fSig2 = mkField("Signature 2 (optional)", "input");
        const fServer = mkField("Server URL (Xtream)", "input", "url", "http://xtream.example.com:8080");
        const fM3uUrl = mkField("M3U Playlist URL", "input", "url", "https://example.com/playlist.m3u8");
        const fEpgUrl = mkField("EPG URL (optional)", "input", "url", "https://example.com/epg.xml");
        const fUser = mkField("Username (required for Xtream / optional for Stalker)", "input");
        const fPass = mkField("Password (required for Xtream / optional for Stalker)", "input", "password");
        const fUa = mkField("User-Agent (optional)", "input");
        const fRef = mkField("Referer (optional)", "input");
        const fOrigin = mkField("Origin (optional)", "input");
        const fEnabled = mkField("Source State", "select");
        [["1", "Enabled"], ["0", "Disabled"]].forEach(([v, t]) => {
          const o = document.createElement("option"); o.value = v; o.textContent = t; fEnabled.el.appendChild(o);
        });

        const stalkerFields = [fPortal, fMac, fSerial, fDev1, fDev2, fSig1, fSig2];
        const xtreamFields = [fServer];
        const m3uFields = [fM3uUrl, fEpgUrl];
        const authFields = [fUser, fPass];
        const headerFields = [fUa, fRef, fOrigin];

        function syncVisibility() {
          const t = fType.el.value;
          const toggle = (list, show) => list.forEach((f) => {
            f.l.classList.toggle("hidden", !show);
            f.el.classList.toggle("hidden", !show);
          });
          toggle(stalkerFields, t === "stalker");
          toggle(xtreamFields, t === "xtream");
          toggle(m3uFields, t === "m3u");
          toggle(authFields, t === "stalker" || t === "xtream");
          toggle(headerFields, t === "stalker" || t === "m3u");
        }
        fType.el.addEventListener("change", syncVisibility);

        function populateForm(src) {
          editingKey = src.source_key;
          formHeading.textContent = "Edit IPTV Source: " + src.display_name + " (" + src.source_key + ")";
          fType.el.value = src.source_type;
          const c = src.config || {};
          fName.el.value = src.display_name || c.displayName || "";
          fPortal.el.value = c.portalUrl || "";
          fMac.el.value = c.macAddress || "";
          fSerial.el.value = c.stalkerSerialNumber || "";
          fDev1.el.value = c.stalkerDeviceId1 || "";
          fDev2.el.value = c.stalkerDeviceId2 || "";
          fSig1.el.value = c.stalkerSignature1 || "";
          fSig2.el.value = c.stalkerSignature2 || "";
          fServer.el.value = c.serverUrl || "";
          fM3uUrl.el.value = c.url || "";
          fEpgUrl.el.value = (Array.isArray(c.epgUrls) && c.epgUrls[0]) || "";
          fUser.el.value = c.username || "";
          fPass.el.value = c.password || "";
          fUa.el.value = c.userAgent || "";
          fRef.el.value = c.referrer || "";
          fOrigin.el.value = c.origin || "";
          fEnabled.el.value = src.enabled ? "1" : "0";
          syncVisibility();
        }

        [fType, fName, ...stalkerFields, ...xtreamFields, ...m3uFields, ...authFields, ...headerFields, fEnabled].forEach((f) => {
          formBox.appendChild(f.l);
          formBox.appendChild(f.el);
        });
        syncVisibility();

        const btnRow = mk("div", "", "row");
        btnRow.style.marginTop = "14px";
        const saveBtn = mk("button", "Save Encrypted Source", "ok");
        const clearBtn = mk("button", "New Source");
        clearBtn.addEventListener("click", () => {
          editingKey = "";
          formHeading.textContent = "Add New IPTV Source";
          [fName, fPortal, fMac, fSerial, fDev1, fDev2, fSig1, fSig2, fServer, fM3uUrl, fEpgUrl, fUser, fPass, fUa, fRef, fOrigin].forEach((f) => { f.el.value = ""; });
          fEnabled.el.value = "1";
        });
        saveBtn.addEventListener("click", async () => {
          const t = fType.el.value;
          const cfg = { displayName: fName.el.value.trim(), userAgent: fUa.el.value.trim() };
          if (t === "stalker") {
            cfg.portalUrl = fPortal.el.value.trim();
            cfg.macAddress = fMac.el.value.trim();
            cfg.stalkerSerialNumber = fSerial.el.value.trim();
            cfg.stalkerDeviceId1 = fDev1.el.value.trim();
            cfg.stalkerDeviceId2 = fDev2.el.value.trim();
            cfg.stalkerSignature1 = fSig1.el.value.trim();
            cfg.stalkerSignature2 = fSig2.el.value.trim();
            cfg.username = fUser.el.value.trim();
            cfg.password = fPass.el.value;
            cfg.referrer = fRef.el.value.trim();
            cfg.origin = fOrigin.el.value.trim();
            cfg.isFullStalkerPortal = true;
          } else if (t === "xtream") {
            cfg.serverUrl = fServer.el.value.trim();
            cfg.username = fUser.el.value.trim();
            cfg.password = fPass.el.value;
          } else {
            cfg.url = fM3uUrl.el.value.trim();
            cfg.epgUrl = fEpgUrl.el.value.trim();
            cfg.referrer = fRef.el.value.trim();
            cfg.origin = fOrigin.el.value.trim();
            cfg.autoRefresh = true;
          }
          try {
            await api("/api/admin/device/iptv-config/save", "POST", {
              device_id: d.device_id,
              source_key: editingKey,
              source_type: t,
              enabled: fEnabled.el.value === "1",
              config: cfg
            });
            editingKey = "";
            showToast("Encrypted IPTV configuration saved.");
            await refreshPanel();
            await loadDevices();
          } catch (err) {
            showToast("Error: " + err.message);
          }
        });
        btnRow.appendChild(saveBtn);
        btnRow.appendChild(clearBtn);
        formBox.appendChild(btnRow);
        bodyWrap.appendChild(formBox);
      }

      await refreshPanel();
    });
  }

  function openCustomerEditModal(d) {
    openModal("Edit Customer Details: " + d.activation_code, (box) => {
      const fName = mk("input"); fName.value = d.customer_name || ""; fName.placeholder = "Optional";
      const fMob = mk("input"); fMob.value = d.customer_contact || ""; fMob.placeholder = "Optional";
      const fEmail = mk("input"); fEmail.value = d.customer_email || ""; fEmail.placeholder = "Optional";
      const fNotes = mk("textarea"); fNotes.rows = 3; fNotes.value = d.notes || "";
      const btns = mk("div", "", "row"); btns.style.marginTop = "14px";
      const save = mk("button", "Save Details", "primary");
      const cancel = mk("button", "Cancel"); cancel.addEventListener("click", closeModal);
      save.addEventListener("click", async () => {
        closeModal();
        await runAction("/api/admin/device/customer-edit", {
          device_id: d.device_id,
          customer_name: fName.value.trim(),
          customer_contact: fMob.value.trim(),
          customer_email: fEmail.value.trim(),
          notes: fNotes.value.trim()
        });
      });
      btns.appendChild(save); btns.appendChild(cancel);
      [mk("label", "Customer Name"), fName, mk("label", "Mobile Number"), fMob, mk("label", "Email"), fEmail, mk("label", "Notes"), fNotes, btns].forEach((el) => box.appendChild(el));
    });
  }

  function openDisplayModeModal(d) {
    openModal("Owner Display Mode: " + d.activation_code, (box) => {
      box.appendChild(mk("div", "Optional per-device default. Leave blank to let customer choose (Original default).", "muted"));
      const sel = document.createElement("select");
      [
        ["", "Customer Choice / Default"],
        ["original", "Original"],
        ["auto-landscape", "Auto Landscape"],
        ["phone-landscape", "Phone Landscape"],
        ["tablet-landscape", "Tablet Landscape"],
        ["tv", "TV Mode"]
      ].forEach(([v, t]) => { const o = document.createElement("option"); o.value = v; o.textContent = t; sel.appendChild(o); });
      sel.value = d.display_mode || "";
      const btns = mk("div", "", "row"); btns.style.marginTop = "14px";
      const save = mk("button", "Save Display Mode", "primary");
      const cancel = mk("button", "Cancel"); cancel.addEventListener("click", closeModal);
      save.addEventListener("click", async () => {
        closeModal();
        await runAction("/api/admin/device/display-mode", { device_id: d.device_id, display_mode: sel.value });
      });
      btns.appendChild(save); btns.appendChild(cancel);
      [mk("label", "Display Mode"), sel, btns].forEach((el) => box.appendChild(el));
    });
  }

  function openDeviceAuditModal(d) {
    openModal("Device Audit History: " + d.activation_code, async (box) => {
      box.style.maxWidth = "680px";
      const out = mk("div", "Loading audit logs...", "muted");
      const closeBtn = mk("button", "Close"); closeBtn.style.marginTop = "12px";
      closeBtn.addEventListener("click", () => { box.style.maxWidth = ""; closeModal(); });
      box.appendChild(out); box.appendChild(closeBtn);
      try {
        const data = await api("/api/admin/device/audit?device_id=" + encodeURIComponent(d.device_id));
        clearEl(out);
        if (!data.logs || !data.logs.length) { out.textContent = "No audit entries for this device."; return; }
        data.logs.forEach((l) => {
          const row = mk("div", "", "kpi"); row.style.marginBottom = "6px";
          row.appendChild(mk("div", (l.created_at || "").slice(0, 19).replace("T", " ") + " · " + l.actor + " · " + l.action, "mono"));
          row.appendChild(mk("div", l.details || "", "muted"));
          out.appendChild(row);
        });
      } catch (e) { out.textContent = "Error: " + e.message; }
    });
  }

  function openContentPermissionsModal(d) {
    openModal("Manage Channels & Content: " + d.activation_code, async (box) => {
      box.style.maxWidth = "980px";
      let pollTimer = null;
      const stopPoll = () => { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } };
      const statusEl = mk("div", "Loading permissions and real provider catalog...", "muted");
      const unsavedBadge = mk("span", "Unsaved changes", "pill SUSPENDED hidden");
      const syncBanner = mk("div", "", "muted"); syncBanner.style.margin = "6px 0";
      const wrap = mk("div", "");
      const closeBtn = mk("button", "Close"); closeBtn.style.marginTop = "12px";
      closeBtn.addEventListener("click", () => { stopPoll(); box.style.maxWidth = ""; closeModal(); });
      const headRow = mk("div", ""); headRow.style.display = "flex"; headRow.style.alignItems = "center"; headRow.style.gap = "8px"; headRow.style.flexWrap = "wrap";
      headRow.appendChild(statusEl); headRow.appendChild(unsavedBadge);
      box.appendChild(headRow); box.appendChild(syncBanner); box.appendChild(wrap); box.appendChild(closeBtn);

      let permData;
      try {
        permData = await api("/api/admin/device/permissions?device_id=" + encodeURIComponent(d.device_id));
      } catch (e) { statusEl.textContent = "Error: " + e.message; return; }
      const sources = permData.sources || [];
      if (!sources.length) {
        statusEl.textContent = "Assign an IPTV source first via IPTV Config.";
        return;
      }

      let activeSource = sources[0].source_key;
      let activeType = "live";
      let page = 1;
      let mode = "ALLOW_ALL";
      let selectedIds = new Set();
      let selectedCats = new Set();
      let dirty = false;
      let lastItems = [];
      let lastCategories = [];
      let totalFiltered = 0;
      let totalCatalog = 0;
      let totalEnabledServer = 0;
      let totalDisabledServer = 0;
      let lastSyncState = null;

      function setDirty(flag) {
        dirty = flag;
        unsavedBadge.classList.toggle("hidden", !flag);
      }

      function loadLocalRule() {
        const r = (permData.rules || []).find((x) => x.source_key === activeSource && x.content_type === activeType);
        mode = r ? r.mode : "ALLOW_ALL";
        selectedIds = new Set((r && r.selected_ids) || []);
        selectedCats = new Set((r && r.selected_categories) || []);
        setDirty(false);
      }
      loadLocalRule();

      function isCheckedByRule(it) {
        const inSel = selectedIds.has(it.content_id) || (it.category_id && selectedCats.has(it.category_id));
        if (mode === "ALLOW_ALL") return true;
        if (mode === "DISABLE_ALL") return false;
        if (mode === "ALLOW_SELECTED") return Boolean(inSel);
        if (mode === "BLOCK_SELECTED") return !inSel;
        return true;
      }

      const topRow = mk("div", "", "row");
      const selSource = document.createElement("select");
      sources.forEach((s) => { const o = document.createElement("option"); o.value = s.source_key; o.textContent = s.display_name + " (" + s.source_type.toUpperCase() + ")"; selSource.appendChild(o); });
      const selType = document.createElement("select");
      [["live", "Live TV"], ["movie", "Movies"], ["series", "Series"], ["catchup", "Catch-up"]].forEach(([v, t]) => {
        const o = document.createElement("option"); o.value = v; o.textContent = t; selType.appendChild(o);
      });
      const selMode = document.createElement("select");
      [
        ["ALLOW_ALL", "Allow All Content"],
        ["ALLOW_SELECTED", "Allow Selected Only (New Stay Blocked)"],
        ["BLOCK_SELECTED", "Block Selected Content"],
        ["DISABLE_ALL", "Disable All Content"]
      ].forEach(([v, t]) => { const o = document.createElement("option"); o.value = v; o.textContent = t; selMode.appendChild(o); });
      selMode.value = mode;
      const btnLoadDirect = mk("button", "Load Channels", "primary"); btnLoadDirect.style.flex = "0";
      const btnRefreshCat = mk("button", "Refresh via Device"); btnRefreshCat.style.flex = "0";
      topRow.appendChild(selSource); topRow.appendChild(selType); topRow.appendChild(selMode); topRow.appendChild(btnLoadDirect); topRow.appendChild(btnRefreshCat);

      const filterRow = mk("div", "", "row"); filterRow.style.marginTop = "8px";
      const inSearch = mk("input"); inSearch.placeholder = "Search channel name or category...";
      const selCat = document.createElement("select");
      const selFilter = document.createElement("select");
      [["all", "Show All"], ["enabled", "Show Enabled Only"], ["disabled", "Show Disabled Only"]].forEach(([v, t]) => {
        const o = document.createElement("option"); o.value = v; o.textContent = t; selFilter.appendChild(o);
      });
      const btnSearch = mk("button", "Search", "primary"); btnSearch.style.flex = "0";
      filterRow.appendChild(inSearch); filterRow.appendChild(selCat); filterRow.appendChild(selFilter); filterRow.appendChild(btnSearch);

      const bulkRow = mk("div", "", "actions"); bulkRow.style.marginTop = "8px";
      const bCheckAll = mk("button", "Check All (Full Catalog)");
      const bUncheckAll = mk("button", "Uncheck All (Full Catalog)");
      const bSave = mk("button", "Save Changes", "ok");
      const bCopy = mk("button", "Copy To Device...");
      bulkRow.appendChild(bCheckAll); bulkRow.appendChild(bUncheckAll); bulkRow.appendChild(bSave); bulkRow.appendChild(bCopy);

      const countsLine = mk("div", "", "muted"); countsLine.style.margin = "8px 0";
      const split = mk("div", ""); split.style.display = "grid"; split.style.gridTemplateColumns = "minmax(220px, 280px) 1fr"; split.style.gap = "12px"; split.style.marginTop = "6px";
      const catPanel = mk("div", ""); catPanel.style.maxHeight = "340px"; catPanel.style.overflowY = "auto"; catPanel.style.border = "1px solid var(--border)"; catPanel.style.borderRadius = "10px"; catPanel.style.padding = "8px";
      const listBox = mk("div", ""); listBox.style.maxHeight = "340px"; listBox.style.overflowY = "auto"; listBox.style.border = "1px solid var(--border)"; listBox.style.borderRadius = "10px"; listBox.style.padding = "8px";
      split.appendChild(catPanel); split.appendChild(listBox);
      const pager = mk("div", "", "actions"); pager.style.marginTop = "8px";

      wrap.appendChild(topRow); wrap.appendChild(filterRow); wrap.appendChild(bulkRow); wrap.appendChild(countsLine); wrap.appendChild(split); wrap.appendChild(pager);

      function updateMetaLine() {
        const cs = lastSyncState || (permData.catalog_states || []).find((x) => x.source_key === activeSource);
        const lastCat = cs && cs.last_catalog_refresh_at ? cs.last_catalog_refresh_at.slice(0, 19).replace("T", " ") : "Never";
        const catStatus = cs && cs.sync_status ? cs.sync_status : "EMPTY";
        const lastPerm = permData.sync_state && permData.sync_state.last_synced_at ? permData.sync_state.last_synced_at.slice(0, 19).replace("T", " ") : "Never";
        statusEl.textContent = "Perm Rev: " + (permData.sync_state?.permission_revision || 0) + " (" + (permData.sync_state?.sync_status || "SYNCED") + ") · Last perm sync: " + lastPerm + " · Catalog: " + catStatus + " (Last refresh: " + lastCat + ")";
        if (cs && cs.sync_status === "ERROR" && cs.sync_error) {
          syncBanner.style.color = "var(--err)";
          syncBanner.textContent = "Provider / Catalog Error: " + cs.sync_error;
        } else if (cs && cs.refresh_requested_at) {
          syncBanner.style.color = "var(--warn)";
          syncBanner.textContent = "Device-assisted catalog refresh requested. Waiting for the customer device to upload its real channel list...";
        } else if (mode === "ALLOW_SELECTED") {
          syncBanner.style.color = "var(--muted)";
          syncBanner.textContent = "Mode: Allow Selected Only — newly discovered channels stay blocked until explicitly checked.";
        } else {
          syncBanner.style.color = "var(--muted)";
          syncBanner.textContent = "";
        }
        const scopeLabel = (selCat.value || inSearch.value.trim()) ? ("Filtered: " + totalFiltered) : ("Full catalog: " + totalCatalog);
        countsLine.textContent = scopeLabel + " · Enabled: " + totalEnabledServer + " · Disabled: " + totalDisabledServer + " · Explicit IDs: " + selectedIds.size + " · Explicit Categories: " + selectedCats.size;
        bCheckAll.textContent = (selCat.value || inSearch.value.trim()) ? "Check All Filtered (" + totalFiltered + ")" : "Check All (" + totalCatalog + ")";
        bUncheckAll.textContent = (selCat.value || inSearch.value.trim()) ? "Uncheck All Filtered (" + totalFiltered + ")" : "Uncheck All (" + totalCatalog + ")";
      }

      function renderCategories() {
        clearEl(catPanel);
        catPanel.appendChild(mk("div", "Categories", "muted"));
        if (!lastCategories.length) {
          catPanel.appendChild(mk("div", "No categories loaded yet.", "muted"));
          return;
        }
        lastCategories.forEach((c) => {
          const catKey = c.category_id || c.category_name;
          const cnt = Number(c.item_count || 0);
          const enCnt = Number(c.enabled_count !== undefined ? c.enabled_count : (mode === "ALLOW_ALL" ? cnt : 0));
          const row = mk("div", ""); row.style.display = "flex"; row.style.alignItems = "center"; row.style.gap = "6px"; row.style.padding = "4px 2px";
          const cb = document.createElement("input"); cb.type = "checkbox"; cb.style.width = "auto";
          cb.checked = cnt > 0 && enCnt >= cnt;
          cb.indeterminate = enCnt > 0 && enCnt < cnt;
          cb.addEventListener("change", async () => {
            const action = cb.checked ? "check_category" : "uncheck_category";
            await applyBulk(action, catKey);
          });
          const label = mk("button", (c.category_name || catKey) + " (" + enCnt + "/" + cnt + ")", "");
          label.style.flex = "1"; label.style.textAlign = "left"; label.style.padding = "4px 6px"; label.style.fontSize = "12px";
          if (selCat.value === catKey) label.classList.add("primary");
          label.addEventListener("click", () => { selCat.value = selCat.value === catKey ? "" : catKey; page = 1; loadCatalog(); });
          row.appendChild(cb); row.appendChild(label);
          catPanel.appendChild(row);
        });
      }

      async function applyBulk(action, categoryOverride) {
        try {
          const res = await api("/api/admin/device/permissions/bulk-set", "POST", {
            device_id: d.device_id,
            source_key: activeSource,
            content_type: activeType,
            action,
            category: categoryOverride !== undefined ? categoryOverride : selCat.value,
            q: inSearch.value.trim(),
            mode
          });
          mode = res.mode;
          selMode.value = mode;
          selectedIds = new Set(res.selected_ids || []);
          selectedCats = new Set(res.selected_categories || []);
          setDirty(false);
          showToast("Updated " + res.total_affected + " items (rev " + res.permission_revision + ").");
          permData = await api("/api/admin/device/permissions?device_id=" + encodeURIComponent(d.device_id));
          await loadCatalog();
          await loadDevices();
        } catch (err) {
          showToast("Error: " + err.message);
        }
      }

      async function loadCatalog() {
        clearEl(listBox); clearEl(pager);
        const q = encodeURIComponent(inSearch.value.trim());
        const cat = encodeURIComponent(selCat.value);
        const filt = encodeURIComponent(selFilter.value);
        let resp;
        try {
          resp = await api("/api/admin/device/catalog?device_id=" + encodeURIComponent(d.device_id) + "&source_key=" + encodeURIComponent(activeSource) + "&type=" + activeType + "&q=" + q + "&category=" + cat + "&filter=" + filt + "&page=" + page + "&page_size=100");
        } catch (e) { listBox.appendChild(mk("div", "Error: " + e.message, "muted")); return; }
        lastItems = resp.items || [];
        lastCategories = resp.categories || [];
        totalFiltered = Number(resp.total || 0);
        totalCatalog = Number(resp.total_catalog !== undefined ? resp.total_catalog : totalFiltered);
        totalEnabledServer = Number(resp.total_enabled || 0);
        totalDisabledServer = Number(resp.total_disabled || 0);
        lastSyncState = resp.sync_state || null;

        const prevCat = selCat.value;
        clearEl(selCat);
        const allOpt = document.createElement("option"); allOpt.value = ""; allOpt.textContent = "All Categories"; selCat.appendChild(allOpt);
        lastCategories.forEach((c) => {
          const o = document.createElement("option"); o.value = c.category_id || c.category_name; o.textContent = (c.category_name || c.category_id) + " (" + c.item_count + ")"; selCat.appendChild(o);
        });
        selCat.value = prevCat;

        renderCategories();

        if (!lastItems.length) {
          listBox.appendChild(mk("div", totalCatalog === 0
            ? "No channels loaded yet. Click 'Load Channels' to fetch directly from the IPTV provider, or 'Refresh via Device' if the provider restricts server connections."
            : "No channels match the current search / filter.", "muted"));
        } else {
          lastItems.forEach((it) => {
            const row = mk("label", ""); row.style.display = "flex"; row.style.alignItems = "center"; row.style.gap = "8px"; row.style.padding = "5px 6px"; row.style.margin = "0"; row.style.cursor = "pointer"; row.style.borderBottom = "1px solid rgba(255,255,255,0.05)";
            const cb = document.createElement("input"); cb.type = "checkbox"; cb.style.width = "auto";
            cb.checked = isCheckedByRule(it);
            cb.addEventListener("change", () => {
              if (mode === "ALLOW_ALL" || mode === "DISABLE_ALL") {
                mode = cb.checked ? "ALLOW_SELECTED" : "BLOCK_SELECTED";
                selMode.value = mode;
                selectedIds.clear();
                selectedCats.clear();
              }
              if (mode === "ALLOW_SELECTED") {
                if (cb.checked) selectedIds.add(it.content_id);
                else { selectedIds.delete(it.content_id); if (it.category_id) selectedCats.delete(it.category_id); }
              } else if (mode === "BLOCK_SELECTED") {
                if (cb.checked) { selectedIds.delete(it.content_id); if (it.category_id) selectedCats.delete(it.category_id); }
                else selectedIds.add(it.content_id);
              }
              setDirty(true);
              updateMetaLine();
            });
            row.appendChild(cb);
            row.appendChild(mk("span", it.title + (it.category_name ? (" — " + it.category_name) : "")));
            listBox.appendChild(row);
          });
        }
        const pages = Math.max(1, Math.ceil(totalFiltered / 100));
        const bPrev = mk("button", "Prev"); bPrev.disabled = page <= 1; bPrev.addEventListener("click", () => { page -= 1; loadCatalog(); });
        const bNext = mk("button", "Next"); bNext.disabled = page >= pages; bNext.addEventListener("click", () => { page += 1; loadCatalog(); });
        pager.appendChild(bPrev); pager.appendChild(mk("span", " Page " + page + " / " + pages + " ", "muted")); pager.appendChild(bNext);
        updateMetaLine();
      }

      selSource.addEventListener("change", () => { activeSource = selSource.value; page = 1; loadLocalRule(); selMode.value = mode; loadCatalog(); });
      selType.addEventListener("change", () => { activeType = selType.value; page = 1; loadLocalRule(); selMode.value = mode; loadCatalog(); });
      selMode.addEventListener("change", () => { mode = selMode.value; setDirty(true); updateMetaLine(); });
      btnSearch.addEventListener("click", () => { page = 1; loadCatalog(); });
      selCat.addEventListener("change", () => { page = 1; loadCatalog(); });
      selFilter.addEventListener("change", () => { page = 1; loadCatalog(); });
      bCheckAll.addEventListener("click", () => applyBulk("check_all"));
      bUncheckAll.addEventListener("click", () => applyBulk("uncheck_all"));

      btnLoadDirect.addEventListener("click", async () => {
        btnLoadDirect.disabled = true;
        btnLoadDirect.textContent = "Loading...";
        syncBanner.style.color = "var(--muted)";
        syncBanner.textContent = "Connecting to provider & authenticating (handshake → profile → channels → movies → series)...";
        try {
          const res = await api("/api/admin/device/catalog/load-direct", "POST", { device_id: d.device_id, source_key: activeSource });
          const c = res.counts || {};
          showToast("Loaded " + res.total + " items (Live: " + (c.live || 0) + ", Movies: " + (c.movie || 0) + ", Series: " + (c.series || 0) + ").");
          permData = await api("/api/admin/device/permissions?device_id=" + encodeURIComponent(d.device_id));
          page = 1;
          await loadCatalog();
        } catch (err) {
          syncBanner.style.color = "var(--err)";
          syncBanner.textContent = "Direct load failed: " + err.message + " — If the provider blocks Cloudflare server IPs (HTTP 403), click 'Refresh via Device' so the customer's device loads it through its native IPTV client.";
          showToast("Direct load failed: " + err.message);
          await loadCatalog();
        } finally {
          btnLoadDirect.disabled = false;
          btnLoadDirect.textContent = "Load Channels";
        }
      });

      btnRefreshCat.addEventListener("click", async () => {
        try {
          await api("/api/admin/device/catalog/refresh", "POST", { device_id: d.device_id, source_key: activeSource });
          showToast("Device-assisted catalog refresh requested.");
          permData = await api("/api/admin/device/permissions?device_id=" + encodeURIComponent(d.device_id));
          lastSyncState = (permData.catalog_states || []).find((x) => x.source_key === activeSource) || lastSyncState;
          updateMetaLine();
          stopPoll();
          let ticks = 0;
          pollTimer = setInterval(async () => {
            ticks += 1;
            if (ticks > 20) {
              stopPoll();
              syncBanner.style.color = "var(--warn)";
              syncBanner.textContent = "Still waiting for the customer device to finish syncing. Keep SmartView open on the device (even on the approval screen) and click Refresh once online.";
              return;
            }
            try {
              const p = await api("/api/admin/device/permissions?device_id=" + encodeURIComponent(d.device_id));
              permData = p;
              const cs = (p.catalog_states || []).find((x) => x.source_key === activeSource);
              if (cs && cs.sync_status === "SYNCED" && !cs.refresh_requested_at) {
                stopPoll();
                showToast("Catalog synced from customer device!");
                await loadCatalog();
              } else if (cs && cs.sync_status === "ERROR" && !cs.refresh_requested_at) {
                stopPoll();
                showToast("Device-assisted catalog sync reported an error.");
                await loadCatalog();
              }
            } catch (_) {}
          }, 3000);
        } catch (err) {
          showToast("Error: " + err.message);
        }
      });

      bSave.addEventListener("click", async () => {
        try {
          const res = await api("/api/admin/device/permissions/save", "POST", {
            device_id: d.device_id,
            source_key: activeSource,
            content_type: activeType,
            mode,
            selected_ids: Array.from(selectedIds),
            selected_categories: Array.from(selectedCats)
          });
          setDirty(false);
          showToast("Saved! Permission revision " + res.permission_revision + " queued for device sync.");
          permData = await api("/api/admin/device/permissions?device_id=" + encodeURIComponent(d.device_id));
          await loadCatalog();
          await loadDevices();
        } catch (err) {
          showToast("Save error: " + err.message);
        }
      });

      bCopy.addEventListener("click", async () => {
        const toDev = prompt("Target Device ID to copy permissions to:");
        if (!toDev) return;
        const toSrc = prompt("Target Source Key on that device:", activeSource);
        if (!toSrc) return;
        try {
          const res = await api("/api/admin/device/permissions/copy", "POST", {
            from_device_id: d.device_id,
            from_source_key: activeSource,
            to_device_id: toDev.trim(),
            to_source_key: toSrc.trim()
          });
          showToast("Copied " + res.copied + " permission rules.");
        } catch (err) {
          showToast("Copy error: " + err.message);
        }
      });

      await loadCatalog();
    });
  }

  function openPriceModal(d) {
    openModal("Individual Price: " + d.activation_code, (box) => {
      box.appendChild(mk("div", "Leave blank to use the global default price.", "muted"));
      const lP = mk("label", "Custom Price");
      const inP = document.createElement("input");
      inP.value = d.custom_price || "";
      inP.placeholder = "e.g. 299";
      const btns = mk("div", "", "row");
      btns.style.marginTop = "16px";
      const okBtn = mk("button", "Save Price", "primary");
      const cancelBtn = mk("button", "Cancel");
      cancelBtn.addEventListener("click", closeModal);
      okBtn.addEventListener("click", async () => {
        closeModal();
        await runAction("/api/admin/device/price", { device_id: d.device_id, custom_price: inP.value.trim() });
      });
      btns.appendChild(okBtn); btns.appendChild(cancelBtn);
      [lP, inP, btns].forEach((el) => box.appendChild(el));
    });
  }

  async function checkSession() {
    try {
      const me = await api("/api/admin/me");
      if (me.authenticated) {
        csrfToken = me.csrf_token || "";
        $("hdrUser").textContent = "Signed in as " + me.username;
        $("btnLogout").classList.remove("hidden");
        $("authSection").classList.add("hidden");
        $("appSection").classList.remove("hidden");
        await loadAll();
      } else {
        bootstrapMode = Boolean(me.bootstrap_required);
        $("authTitle").textContent = bootstrapMode ? "Create Owner Account" : "Owner Sign In";
        $("authDesc").textContent = bootstrapMode
          ? "First-run setup: create your private SmartView Admin account."
          : "Private SmartView Admin console. Authorized owner access only.";
        $("btnAuthSubmit").textContent = bootstrapMode ? "Create Account" : "Sign In";
        $("authSection").classList.remove("hidden");
        $("appSection").classList.add("hidden");
        $("btnLogout").classList.add("hidden");
      }
    } catch (e) {
      $("authErr").textContent = e.message;
    }
  }

  async function loadAll() {
    await Promise.all([loadDashboard(), loadDevices(), loadPayments(), loadAudit()]);
  }

  async function loadDashboard() {
    const data = await api("/api/admin/dashboard");
    const s = data.summary || {};
    const grid = $("kpiGrid");
    clearEl(grid);
    const kpis = [
      ["Total Devices", s.total_devices],
      ["Pending Devices", s.pending_devices],
      ["Approved Devices", s.active_devices],
      ["Lifetime Devices", s.lifetime_devices],
      ["Active (24h)", s.online_recent_devices],
      ["Blocked Devices", s.blocked_devices],
      ["Expired Licenses", s.expired_devices],
      ["Payment Submissions", s.payment_submissions],
      ["Verified Revenue", (s.currency || "INR") + " " + (s.total_revenue || 0)]
    ];
    kpis.forEach(([label, val]) => {
      const box = mk("div", "", "kpi");
      box.appendChild(mk("div", label, "lbl"));
      box.appendChild(mk("div", val, "val"));
      grid.appendChild(box);
    });

    const st = data.settings || {};
    $("setPrice").value = st.purchase_price || "";
    $("setCurrency").value = st.currency || "INR";
    $("setUpi").value = st.upi_id || "";
    $("setPayee").value = st.upi_payee_name || "SmartView";
    $("setQr").value = st.qr_code_url || "";
    updateQrPreview(st.qr_code_url || "");
    $("setAllowProof").value = st.allow_payment_proof === 0 ? "0" : "1";
    $("setInstructions").value = st.payment_instructions || "";
    $("setSupport").value = st.support_contact || "Developed by RaviPatidar";
    $("setMinVer").value = st.min_supported_version || "1.0.0";
    $("setLatestVer").value = st.latest_app_version || "1.0.0";
    $("setUpdateMsg").value = st.update_message || "";
    $("setMaint").value = st.maintenance_mode === 1 ? "1" : "0";
    $("setMaintMsg").value = st.maintenance_message || "";
  }

  function updateQrPreview(val) {
    const img = $("setQrPreview");
    if (val && (val.startsWith("https://") || val.startsWith("data:image/"))) {
      img.src = val;
      img.classList.remove("hidden");
    } else {
      img.classList.add("hidden");
    }
  }

  async function loadDevices() {
    const q = encodeURIComponent($("searchQ").value.trim());
    const st = encodeURIComponent($("filterStatus").value);
    const data = await api("/api/admin/devices?q=" + q + "&status=" + st);
    const body = $("devicesBody");
    clearEl(body);
    const rows = data.devices || [];
    if (!rows.length) {
      const tr = document.createElement("tr");
      const td = mk("td", "No devices matched.", "muted");
      td.colSpan = 5; tr.appendChild(td); body.appendChild(tr); return;
    }

    rows.forEach((d) => {
      const tr = document.createElement("tr");
      const td1 = document.createElement("td");
      td1.appendChild(mk("div", d.activation_code, "mono"));
      td1.appendChild(mk("div", (d.device_model || d.device_name || "Device") + " · " + (d.platform || "unknown") + " v" + (d.app_version || "?"), "muted"));
      td1.appendChild(mk("div", d.device_id, "muted mono"));
      tr.appendChild(td1);

      const td2 = document.createElement("td");
      td2.appendChild(mk("div", d.customer_name || "—"));
      if (d.customer_contact) td2.appendChild(mk("div", d.customer_contact, "muted"));
      if (d.customer_email) td2.appendChild(mk("div", d.customer_email, "muted"));
      tr.appendChild(td2);

      const td3 = document.createElement("td");
      const effStatus = d.effective_status || d.status;
      td3.appendChild(mk("span", effStatus, "pill " + effStatus));
      if (d.license_key) {
        td3.appendChild(mk("div", d.is_lifetime === 1 || !d.expires_at ? "Lifetime" : ("Expires: " + d.expires_at.slice(0, 10)), "muted"));
      }
      if (d.status_reason) td3.appendChild(mk("div", d.status_reason, "muted"));
      tr.appendChild(td3);

      const td4 = document.createElement("td");
      if (d.custom_price) td4.appendChild(mk("div", "Custom price: " + d.custom_price));
      if (d.latest_payment_ref) td4.appendChild(mk("div", "UTR: " + d.latest_payment_ref, "mono"));
      if (d.latest_screenshot_id) {
        const vb = mk("button", "View Screenshot", "");
        vb.style.marginTop = "4px";
        vb.addEventListener("click", () => openScreenshotModal(d.latest_screenshot_id));
        td4.appendChild(vb);
      }
      if (d.license_key) td4.appendChild(mk("div", d.license_key + " (" + (d.license_type || "") + ")", "muted mono"));
      if (d.iptv_source_count > 0) {
        td4.appendChild(mk("div", "IPTV: " + d.iptv_enabled_count + "/" + d.iptv_source_count + " active (rev " + (d.iptv_config_revision || 0) + ")", "muted"));
        if (d.iptv_last_synced_at) td4.appendChild(mk("div", "Synced: " + String(d.iptv_last_synced_at).slice(0, 16).replace("T", " "), "muted"));
      }
      if (d.permission_revision > 0) {
        td4.appendChild(mk("div", "Perms rev " + d.permission_revision + " · " + (d.permission_sync_status || "PENDING"), "muted"));
      }
      if (d.display_mode) {
        td4.appendChild(mk("div", "Display: " + d.display_mode, "muted"));
      }
      tr.appendChild(td4);

      const td5 = document.createElement("td");
      const act = mk("div", "", "actions");
      const addBtn = (label, cls, fn) => {
        const b = mk("button", label, cls); b.addEventListener("click", fn); act.appendChild(b);
      };

      addBtn("IPTV Config", "primary", () => openIptvConfigModal(d));
      addBtn("Manage Channels & Content", "primary", () => openContentPermissionsModal(d));
      addBtn("Edit Customer", "", () => openCustomerEditModal(d));
      addBtn("Display Mode", "", () => openDisplayModeModal(d));
      addBtn("Device Audit", "", () => openDeviceAuditModal(d));

      if (effStatus !== "ACTIVE") {
        addBtn("Approve", "ok", () => openApproveModal(d, false));
        addBtn("Free Activate", "primary", () => openApproveModal(d, true));
      }
      if (d.status === "PAYMENT_SUBMITTED") {
        addBtn("Reject", "err", async () => {
          const reason = prompt("Rejection reason:", "Could not verify payment");
          if (reason === null) return;
          await runAction("/api/admin/device/reject", { device_id: d.device_id, reason });
        });
      }
      if (d.license_key) {
        addBtn("Extend", "", () => openExtendModal(d));
      }
      addBtn("Set Price", "", () => openPriceModal(d));
      if (d.status === "ACTIVE") {
        addBtn("Block", "warn", async () => {
          const reason = prompt("Block reason:", "Blocked by owner");
          if (reason === null) return;
          await runAction("/api/admin/device/suspend", { device_id: d.device_id, reason });
        });
      }
      if (d.status === "SUSPENDED" || d.status === "REVOKED") {
        addBtn("Unblock", "ok", async () => {
          await runAction("/api/admin/device/reactivate", { device_id: d.device_id, reason: "Unblocked by owner" });
        });
      }
      addBtn("Delete", "err", () => {
        openModal("Delete Device: " + d.activation_code, (box) => {
          box.appendChild(mk("p", "Permanently delete this device, its license, payment records, and screenshots? This cannot be undone."));
          const btns = mk("div", "", "row");
          const del = mk("button", "Confirm Delete", "err");
          const cancel = mk("button", "Cancel");
          cancel.addEventListener("click", closeModal);
          del.addEventListener("click", async () => {
            closeModal();
            await runAction("/api/admin/device/delete", { device_id: d.device_id });
          });
          btns.appendChild(del); btns.appendChild(cancel); box.appendChild(btns);
        });
      });

      td5.appendChild(act); tr.appendChild(td5); body.appendChild(tr);
    });
  }

  async function loadPayments() {
    const data = await api("/api/admin/payments?limit=200");
    const body = $("paymentsBody");
    clearEl(body);
    const rows = data.payments || [];
    if (!rows.length) {
      const tr = document.createElement("tr");
      const td = mk("td", "No payment submissions yet.", "muted");
      td.colSpan = 5; tr.appendChild(td); body.appendChild(tr); return;
    }
    rows.forEach((p) => {
      const tr = document.createElement("tr");
      tr.appendChild(mk("td", (p.created_at || "").slice(0, 19), "muted mono"));
      const td2 = document.createElement("td");
      td2.appendChild(mk("div", p.activation_code, "mono"));
      td2.appendChild(mk("div", p.platform || "", "muted"));
      tr.appendChild(td2);
      const td3 = document.createElement("td");
      td3.appendChild(mk("div", p.customer_name || "—"));
      if (p.customer_contact) td3.appendChild(mk("div", p.customer_contact, "muted"));
      if (p.customer_email) td3.appendChild(mk("div", p.customer_email, "muted"));
      tr.appendChild(td3);
      const td4 = document.createElement("td");
      td4.appendChild(mk("div", p.payment_reference ? ("UTR: " + p.payment_reference) : "(No UTR provided)", "mono"));
      td4.appendChild(mk("div", (p.currency || "INR") + " " + (p.amount || 0), "muted"));
      if (p.notes) td4.appendChild(mk("div", p.notes, "muted"));
      tr.appendChild(td4);
      const td5 = document.createElement("td");
      td5.appendChild(mk("span", p.status, "pill " + p.status));
      if (p.screenshot_id) {
        const vb = mk("button", "View Screenshot", "");
        vb.style.display = "block"; vb.style.marginTop = "6px";
        vb.addEventListener("click", () => openScreenshotModal(p.screenshot_id));
        td5.appendChild(vb);
      }
      tr.appendChild(td5);
      body.appendChild(tr);
    });
  }

  async function loadAudit() {
    const data = await api("/api/admin/audit-logs?limit=100");
    const body = $("auditBody");
    clearEl(body);
    (data.logs || []).forEach((log) => {
      const tr = document.createElement("tr");
      tr.appendChild(mk("td", (log.created_at || "").slice(0, 19), "muted mono"));
      tr.appendChild(mk("td", log.actor));
      tr.appendChild(mk("td", log.action, "mono"));
      tr.appendChild(mk("td", [log.target_device_id, log.target_license_key].filter(Boolean).join(" / "), "muted mono"));
      tr.appendChild(mk("td", log.details || ""));
      body.appendChild(tr);
    });
  }

  async function runAction(url, payload) {
    try {
      await api(url, "POST", payload);
      showToast("Action completed.");
      await loadAll();
    } catch (e) {
      showToast("Error: " + e.message);
    }
  }

  let authInFlight = false;
  async function handleAuthSubmit(event) {
    if (event && typeof event.preventDefault === "function") event.preventDefault();
    if (authInFlight) return;
    const errEl = $("authErr");
    const btn = $("btnAuthSubmit");
    const username = $("inUser").value.trim();
    const password = $("inPass").value;
    errEl.textContent = "";
    if (!username || !password) {
      errEl.textContent = "Please enter both username and password.";
      return;
    }
    authInFlight = true;
    const prevLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = bootstrapMode ? "Creating account..." : "Signing in...";
    try {
      const endpoint = bootstrapMode ? "/api/admin/bootstrap" : "/api/admin/login";
      const data = await api(endpoint, "POST", { username, password });
      csrfToken = data.csrf_token || "";
      $("inPass").value = "";
      await checkSession();
    } catch (e) {
      errEl.textContent = (e && e.message) ? e.message : "Unable to sign in. Check your network connection and retry.";
    } finally {
      authInFlight = false;
      btn.disabled = false;
      btn.textContent = prevLabel || (bootstrapMode ? "Create Account" : "Sign In");
    }
  }
  $("authForm").addEventListener("submit", handleAuthSubmit);

  $("btnLogout").addEventListener("click", async () => {
    await api("/api/admin/logout", "POST", {}).catch(() => {});
    csrfToken = "";
    await checkSession();
  });

  $("btnSearch").addEventListener("click", () => loadDevices());
  $("filterStatus").addEventListener("change", () => loadDevices());
  $("btnRefreshAll").addEventListener("click", () => loadAll());
  $("btnExportCsv").addEventListener("click", () => {
    const q = encodeURIComponent($("searchQ").value.trim());
    const st = encodeURIComponent($("filterStatus").value);
    window.location.href = "/api/admin/devices?format=csv&q=" + q + "&status=" + st;
  });

  $("setQr").addEventListener("input", () => updateQrPreview($("setQr").value.trim()));
  $("btnClearQr").addEventListener("click", () => {
    $("setQr").value = "";
    $("setQrFile").value = "";
    updateQrPreview("");
  });
  $("setQrFile").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 512;
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          const s = Math.min(maxDim / w, maxDim / h);
          w = Math.round(w * s); h = Math.round(h * s);
        }
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        c.getContext("2d").drawImage(img, 0, 0, w, h);
        const dataUrl = c.toDataURL("image/png");
        $("setQr").value = dataUrl;
        updateQrPreview(dataUrl);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

  $("btnSaveSettings").addEventListener("click", async () => {
    await runAction("/api/admin/settings", {
      purchase_price: $("setPrice").value.trim(),
      currency: $("setCurrency").value.trim(),
      upi_id: $("setUpi").value.trim(),
      upi_payee_name: $("setPayee").value.trim(),
      qr_code_url: $("setQr").value.trim(),
      allow_payment_proof: $("setAllowProof").value === "1",
      payment_instructions: $("setInstructions").value.trim(),
      support_contact: $("setSupport").value.trim(),
      min_supported_version: $("setMinVer").value.trim(),
      latest_app_version: $("setLatestVer").value.trim(),
      update_message: $("setUpdateMsg").value.trim(),
      maintenance_mode: $("setMaint").value === "1",
      maintenance_message: $("setMaintMsg").value.trim()
    });
  });

  document.querySelectorAll(".tabs button[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tabs button[data-tab]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.getAttribute("data-tab");
      $("tabDevices").classList.toggle("hidden", target !== "devices");
      $("tabPayments").classList.toggle("hidden", target !== "payments");
      $("tabSettings").classList.toggle("hidden", target !== "settings");
      $("tabAudit").classList.toggle("hidden", target !== "audit");
    });
  });

  checkSession();
})();
</script>
</body>
</html>`;
}
