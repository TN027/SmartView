export const SMARTVIEW_AUTH_API_URL =
    'https://iptv-ultra-api.shlokpatel303345.workers.dev';

export const SMARTVIEW_DEVELOPER_CREDIT = 'Developed by RaviPatidar';
export const SMARTVIEW_CONTACT_NAME = 'SHLOK07';
export const SMARTVIEW_WHATSAPP_NUMBER = '+91 6353017537';
export const SMARTVIEW_WHATSAPP_URL = 'https://wa.me/916353017537';
export const SMARTVIEW_APPROVAL_SLA_MESSAGE =
    'Your request will be reviewed within 24 hours. Please contact SHLOK07 on WhatsApp and share your activation code.';
export const SMARTVIEW_DEFAULT_PAYEE_NAME = 'SmartView';
export const SMARTVIEW_DEFAULT_INSTRUCTIONS = SMARTVIEW_APPROVAL_SLA_MESSAGE;

export const SMARTVIEW_AUTH_DB_NAME = 'smartview_auth_db';
export const SMARTVIEW_AUTH_DB_VERSION = 1;
export const SMARTVIEW_AUTH_STORE_NAME = 'identity';
export const SMARTVIEW_AUTH_RECORD_KEY = 'device_identity_v1';

/** Poll interval while locked so owner approval unlocks automatically. */
export const SMARTVIEW_AUTH_POLL_MS = 12_000;

/** Background re-verification interval while unlocked. */
export const SMARTVIEW_AUTH_REVERIFY_MS = 60 * 60 * 1000;

/** Offline grace window for previously server-verified ACTIVE grants. */
export const SMARTVIEW_AUTH_OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

/** Client-side screenshot compression ceiling (~650 KB binary). */
export const SMARTVIEW_MAX_SCREENSHOT_DATA_URL_LEN = 900_000;

export const SMARTVIEW_APP_VERSION = '1.0.0';
