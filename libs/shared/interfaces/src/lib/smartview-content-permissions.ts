/**
 * Shared SmartView device-specific content permission evaluator.
 *
 * Pure, zero-dependency module safe across Angular (Android / Windows / Web),
 * Samsung Tizen, and Node.js automated tests.
 *
 * Performance: compilePermissionIndex() builds O(1) Set lookups once per
 * policy revision so filtering 200,000-300,000 catalog items never re-parses
 * rules inside render loops.
 */

export type ContentPermissionType = 'live' | 'movie' | 'series' | 'catchup';

export type ContentPermissionMode =
    | 'ALLOW_ALL'
    | 'ALLOW_SELECTED'
    | 'BLOCK_SELECTED'
    | 'DISABLE_ALL';

export interface SourceContentPermissionRule {
    source_key: string;
    content_type: ContentPermissionType;
    mode: ContentPermissionMode;
    selected_ids: string[];
    selected_categories: string[];
    policy_revision?: number;
}

export interface DeviceContentPermissionPolicy {
    v: number;
    app: 'SmartView';
    device_id: string;
    public_key_hash: string;
    permission_revision: number;
    managed_only: boolean;
    display_mode?: string;
    issued_at_ms: number;
    offline_grace_ms: number;
    nonce?: string;
    rules: SourceContentPermissionRule[];
}

export interface CompiledPermissionRule {
    mode: ContentPermissionMode;
    ids: ReadonlySet<string>;
    categories: ReadonlySet<string>;
}

export interface CompiledPermissionIndex {
    deviceId: string;
    permissionRevision: number;
    managedOnly: boolean;
    hasRestrictions: boolean;
    displayMode: string;
    fetchedAtMs: number;
    offlineGraceMs: number;
    rulesByKey: ReadonlyMap<string, CompiledPermissionRule>;
}

export interface PermissionDecision {
    allowed: boolean;
    reason:
        | 'unrestricted'
        | 'allowed'
        | 'managed-only-source-blocked'
        | 'policy-expired'
        | 'disabled-all'
        | 'not-in-allowlist'
        | 'blocked';
}

export const DEFAULT_POLICY_OFFLINE_GRACE_MS = 24 * 60 * 60 * 1000; // 24 hours

function ruleMapKey(
    sourceKey: string,
    contentType: ContentPermissionType
): string {
    return `${sourceKey}\0${contentType}`;
}

export function normalizePermissionMode(raw: unknown): ContentPermissionMode {
    if (
        raw === 'ALLOW_ALL' ||
        raw === 'ALLOW_SELECTED' ||
        raw === 'BLOCK_SELECTED' ||
        raw === 'DISABLE_ALL'
    ) {
        return raw;
    }
    return 'ALLOW_ALL';
}

export function normalizeContentPermissionType(
    raw: unknown
): ContentPermissionType | null {
    if (
        raw === 'live' ||
        raw === 'movie' ||
        raw === 'series' ||
        raw === 'catchup'
    ) {
        return raw;
    }
    return null;
}

export function compilePermissionIndex(
    policy: DeviceContentPermissionPolicy | null | undefined,
    fetchedAtMs: number = Date.now()
): CompiledPermissionIndex | null {
    if (!policy || !Array.isArray(policy.rules)) {
        return null;
    }
    const rulesByKey = new Map<string, CompiledPermissionRule>();
    let hasRuleRestriction = false;
    for (const r of policy.rules) {
        const type = normalizeContentPermissionType(r?.content_type);
        const key = typeof r?.source_key === 'string' ? r.source_key.trim() : '';
        if (!type || !key) continue;
        const mode = normalizePermissionMode(r.mode);
        if (mode !== 'ALLOW_ALL') {
            hasRuleRestriction = true;
        }
        const ids = new Set<string>(
            Array.isArray(r.selected_ids)
                ? r.selected_ids
                      .map((id) => String(id ?? '').trim())
                      .filter(Boolean)
                : []
        );
        const categories = new Set<string>(
            Array.isArray(r.selected_categories)
                ? r.selected_categories
                      .map((c) => String(c ?? '').trim())
                      .filter(Boolean)
                : []
        );
        rulesByKey.set(ruleMapKey(key, type), { mode, ids, categories });
    }
    // Mandatory owner-managed-only mode for all SmartView customer devices.
    const managedOnly = true;
    const grace =
        Number.isFinite(policy.offline_grace_ms) && policy.offline_grace_ms > 0
            ? Math.min(policy.offline_grace_ms, 7 * 24 * 60 * 60 * 1000)
            : DEFAULT_POLICY_OFFLINE_GRACE_MS;

    return {
        deviceId: policy.device_id,
        permissionRevision: Number(policy.permission_revision || 0),
        managedOnly,
        hasRestrictions: managedOnly || hasRuleRestriction,
        displayMode: typeof policy.display_mode === 'string' ? policy.display_mode : '',
        fetchedAtMs,
        offlineGraceMs: grace,
        rulesByKey,
    };
}

export function isPolicyExpired(
    index: CompiledPermissionIndex | null | undefined,
    nowMs: number = Date.now()
): boolean {
    if (!index || !index.hasRestrictions) {
        return false;
    }
    return nowMs > index.fetchedAtMs + index.offlineGraceMs;
}

export function evaluateSourceAllowed(
    index: CompiledPermissionIndex | null | undefined,
    source: { ownerManaged?: boolean; ownerManagedSourceKey?: string } | null | undefined,
    nowMs: number = Date.now()
): PermissionDecision {
    if (!index || !index.hasRestrictions) {
        return { allowed: true, reason: 'unrestricted' };
    }
    if (isPolicyExpired(index, nowMs)) {
        return { allowed: false, reason: 'policy-expired' };
    }
    if (index.managedOnly && !source?.ownerManaged) {
        return { allowed: false, reason: 'managed-only-source-blocked' };
    }
    return { allowed: true, reason: 'allowed' };
}

export function evaluateContentPermission(
    index: CompiledPermissionIndex | null | undefined,
    source: { ownerManaged?: boolean; ownerManagedSourceKey?: string } | null | undefined,
    contentType: ContentPermissionType,
    contentId: string,
    categoryId = '',
    nowMs: number = Date.now()
): PermissionDecision {
    const sourceDecision = evaluateSourceAllowed(index, source, nowMs);
    if (!sourceDecision.allowed || !index || !index.hasRestrictions) {
        return sourceDecision;
    }

    const sourceKey = source?.ownerManagedSourceKey?.trim() ?? '';
    if (!sourceKey) {
        return sourceDecision;
    }

    const rule = index.rulesByKey.get(ruleMapKey(sourceKey, contentType));
    if (!rule || rule.mode === 'ALLOW_ALL') {
        return { allowed: true, reason: 'allowed' };
    }
    if (rule.mode === 'DISABLE_ALL') {
        return { allowed: false, reason: 'disabled-all' };
    }

    const normalizedId = String(contentId ?? '').trim();
    const normalizedCategory = String(categoryId ?? '').trim();
    const idMatched = normalizedId !== '' && rule.ids.has(normalizedId);
    const catMatched =
        normalizedCategory !== '' && rule.categories.has(normalizedCategory);

    if (rule.mode === 'ALLOW_SELECTED') {
        // New channels remain blocked in ALLOW_SELECTED mode until explicitly enabled.
        return idMatched || catMatched
            ? { allowed: true, reason: 'allowed' }
            : { allowed: false, reason: 'not-in-allowlist' };
    }

    // BLOCK_SELECTED
    return idMatched || catMatched
        ? { allowed: false, reason: 'blocked' }
        : { allowed: true, reason: 'allowed' };
}
