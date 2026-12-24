export const SMARTVIEW_AUTH_API_URL =
    'https://iptv-ultra-api.shlokpatel303345.workers.dev';

export const SMARTVIEW_DEFAULT_UPI_ID = 'ravipatidar.patel-1@oksbi';
export const SMARTVIEW_DEFAULT_PAYEE_NAME = 'SmartView';
export const SMARTVIEW_DEFAULT_INSTRUCTIONS =
    'Submit an activation request. Payment details and payment proof are optional.';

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
