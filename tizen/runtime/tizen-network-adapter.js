/*
 * SmartView — Samsung Tizen local networking adapter.
 *
 * Packaged Samsung Tizen widgets run from file:// with
 *   <access origin="*" subdomains="true"/>
 *   <tizen:privilege name="http://tizen.org/privilege/internet"/>
 * so direct requests to http(s) IPTV portals bypass browser CORS without
 * routing customer video or API traffic through any external proxy or
 * Cloudflare Worker.
 *
 * Implements the same HTTP contract as tv-shell WebBackend.java:
 *   GET  /health
 *   POST /provider-targets
 *   POST /connectivity-guard/reset
 *   GET  /xtream
 *   GET  /stalker
 *   GET  /parse
 *   POST /parse/cancel
 *   GET  /parse-xml (501)
 *
 * Note: Tizen WebKit forbids JS fetch/XHR from overriding forbidden headers
 * (Cookie, User-Agent, Referer, Origin). X-User-Agent and Authorization are
 * sent where permitted; stream-level USER_AGENT and COOKIE are applied on
 * Samsung AVPlay via setStreamingProperty.
 */
(function (root) {
    'use strict';

    var LOCAL_BACKEND_ORIGIN = 'https://tizen-local.smartview.invalid';
    var LOCAL_BACKEND_URL = LOCAL_BACKEND_ORIGIN + '/api';
    var STALKER_MAG_UA =
        'Mozilla/5.0 (QtEmbedded; U; Linux; C) AppleWebKit/533.3 (KHTML, like Gecko) MAG250';
    var DEFAULT_TIMEOUT_MS = 20000;
    var CREATE_LINK_TIMEOUT_MS = 30000;
    var PLAYLIST_TIMEOUT_MS = 60000;
    var LEGACY_DEFAULT_SERIAL = 'BEDACD4569BAF';

    function hashString(input) {
        // Fast deterministic 64-bit hex hash (matches targetId contract).
        var h1 = 0xdeadbeef ^ input.length;
        var h2 = 0x41c6ce57 ^ input.length;
        for (var i = 0; i < input.length; i += 1) {
            var ch = input.charCodeAt(i);
            h1 = Math.imul(h1 ^ ch, 2654435761);
            h2 = Math.imul(h2 ^ ch, 1597334677);
        }
        h1 =
            Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
            Math.imul(h2 ^ (h2 >>> 13), 3266489909);
        h2 =
            Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
            Math.imul(h1 ^ (h1 >>> 13), 3266489909);
        return (
            (h2 >>> 0).toString(16).padStart(8, '0') +
            (h1 >>> 0).toString(16).padStart(8, '0')
        );
    }

    function normalizeHttpUrl(raw) {
        if (!raw || typeof raw !== 'string') return null;
        try {
            var url = new URL(raw.trim());
            if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
            return url.href;
        } catch (_err) {
            return null;
        }
    }

    function normalizeXtreamBase(raw) {
        var url = new URL(raw);
        url.pathname = url.pathname.replace(/\/player_api\.php\/?$/i, '').replace(/\/+$/, '');
        url.search = '';
        url.hash = '';
        return url.href.replace(/\/+$/, '');
    }

    function buildStalkerUrl(portalUrl, params) {
        var url = new URL(portalUrl);
        var keys = Object.keys(params || {});
        for (var i = 0; i < keys.length; i += 1) {
            var k = keys[i];
            if (params[k] !== undefined && params[k] !== null && params[k] !== '') {
                url.searchParams.set(k, String(params[k]));
            }
        }
        return url.href;
    }

    function stripBomAndParse(text) {
        if (typeof text !== 'string') return '';
        var trimmed = text.trim();
        if (trimmed.charCodeAt(0) === 0xfeff) {
            trimmed = trimmed.slice(1).trim();
        }
        if (
            trimmed.startsWith('{') ||
            trimmed.startsWith('[') ||
            trimmed.startsWith('"') ||
            trimmed === 'null' ||
            trimmed === 'true' ||
            trimmed === 'false' ||
            /^-?\d/.test(trimmed)
        ) {
            try {
                return JSON.parse(trimmed);
            } catch (_err) {
                return text;
            }
        }
        return text;
    }

    function parseAttr(line, name) {
        var re = new RegExp(name + '="([^"]*)"', 'i');
        var m = re.exec(line);
        return m ? m[1] : '';
    }

    function parseM3uPlaylist(text, sourceUrl, userAgent) {
        var lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
        var items = [];
        var current = null;
        var vlcUa = '';
        var vlcRef = '';
        var kodiProps = {};
        for (var i = 0; i < lines.length; i += 1) {
            var line = lines[i].trim();
            if (!line) continue;
            if (line.startsWith('#EXTINF:')) {
                var comma = line.lastIndexOf(',');
                var name = comma >= 0 ? line.slice(comma + 1).trim() : 'Channel';
                var meta = comma >= 0 ? line.slice(8, comma) : line.slice(8);
                current = {
                    name: name || 'Channel',
                    tvg: {
                        id: parseAttr(meta, 'tvg-id'),
                        name: parseAttr(meta, 'tvg-name') || name,
                        logo: parseAttr(meta, 'tvg-logo'),
                        url: parseAttr(meta, 'tvg-url'),
                        rec: parseAttr(meta, 'tvg-rec'),
                    },
                    group: {
                        title: parseAttr(meta, 'group-title') || 'Uncategorized',
                    },
                    http: {
                        referrer: '',
                        'user-agent': '',
                    },
                };
                vlcUa = '';
                vlcRef = '';
                kodiProps = {};
            } else if (line.startsWith('#EXTVLCOPT:')) {
                var opt = line.slice(11);
                var eq = opt.indexOf('=');
                if (eq > 0) {
                    var ok = opt.slice(0, eq).trim().toLowerCase();
                    var ov = opt.slice(eq + 1).trim();
                    if (ok === 'http-user-agent') vlcUa = ov;
                    if (ok === 'http-referrer' || ok === 'http-referer') vlcRef = ov;
                }
            } else if (line.startsWith('#KODIPROP:')) {
                var prop = line.slice(10);
                var peq = prop.indexOf('=');
                if (peq > 0) {
                    kodiProps[prop.slice(0, peq).trim().toLowerCase()] = prop
                        .slice(peq + 1)
                        .trim();
                }
            } else if (!line.startsWith('#') && current) {
                var headers = {};
                var ua = vlcUa || current.http['user-agent'] || userAgent || '';
                var ref = vlcRef || current.http.referrer || '';
                if (ua) headers['user-agent'] = ua;
                if (ref) headers.referer = ref;
                items.push({
                    id: hashString(line + '|' + items.length),
                    name: current.name,
                    tvg: current.tvg,
                    group: current.group,
                    http: {
                        'user-agent': ua,
                        referrer: ref,
                    },
                    url: line,
                    line: i + 1,
                    raw: '',
                    catchup: { type: '', days: '', source: '' },
                    headers: Object.keys(headers).length ? headers : undefined,
                    timeshift: '',
                    lang: '',
                    kodiprop: Object.keys(kodiProps).length ? kodiProps : undefined,
                });
                current = null;
                vlcUa = '';
                vlcRef = '';
                kodiProps = {};
            }
        }
        var title = 'Playlist';
        try {
            var seg = new URL(sourceUrl).pathname.split('/').filter(Boolean).pop();
            if (seg) title = decodeURIComponent(seg);
        } catch (_err) {
            /* keep default */
        }
        return {
            _id: 'tizen-' + hashString(sourceUrl),
            title: title,
            filename: title,
            url: sourceUrl,
            userAgent: userAgent || undefined,
            count: items.length,
            importDate: new Date().toISOString(),
            autoRefresh: false,
            playlist: {
                header: { attrs: {}, raw: '' },
                items: items,
            },
        };
    }

    function createAdapter(fetchImpl) {
        var targets = new Map();
        var doFetch =
            fetchImpl ||
            function (url, init) {
                return root.fetch(url, init);
            };

        function fetchWithTimeout(url, headers, timeoutMs) {
            var controller =
                typeof AbortController !== 'undefined' ? new AbortController() : null;
            var timer = controller
                ? setTimeout(function () {
                      controller.abort();
                  }, timeoutMs)
                : null;
            return doFetch(url, {
                method: 'GET',
                headers: headers || {},
                redirect: 'follow',
                signal: controller ? controller.signal : undefined,
            }).finally(function () {
                if (timer !== null) clearTimeout(timer);
            });
        }

        function jsonResponse(status, body) {
            return {
                status: status,
                headers: {
                    'content-type': 'application/json; charset=utf-8',
                    'cache-control': 'no-store',
                },
                bodyText: JSON.stringify(body),
            };
        }

        function isLocalBackendUrl(rawUrl) {
            if (!rawUrl || typeof rawUrl !== 'string') return false;
            return rawUrl.indexOf(LOCAL_BACKEND_URL) === 0;
        }

        async function handle(method, rawUrl, rawBody) {
            var parsed = new URL(rawUrl);
            var route = parsed.pathname.replace(/^\/api/, '') || '/';
            var q = parsed.searchParams;

            if (method === 'OPTIONS') {
                return { status: 200, headers: {}, bodyText: '' };
            }
            if (method === 'GET' && (route === '/' || route === '/health')) {
                return jsonResponse(200, {
                    status: 'ok',
                    service: 'smartview-tizen-local-backend',
                });
            }
            if (method === 'POST' && route === '/provider-targets') {
                var payload = {};
                try {
                    payload = rawBody ? JSON.parse(rawBody) : {};
                } catch (_err) {
                    return jsonResponse(400, { status: 400, message: 'Invalid JSON' });
                }
                var href = normalizeHttpUrl(payload.url);
                if (!href) {
                    return jsonResponse(400, {
                        status: 400,
                        message: 'Only http and https provider URLs are supported',
                    });
                }
                var id = hashString(href);
                targets.set(id, href);
                return jsonResponse(200, { targetId: id });
            }
            if (method === 'POST' && route === '/connectivity-guard/reset') {
                return jsonResponse(200, { reset: false });
            }
            if (method === 'POST' && route === '/parse/cancel') {
                return { status: 204, headers: {}, bodyText: '' };
            }
            if (method === 'GET' && route === '/parse-xml') {
                return jsonResponse(501, {
                    status: 501,
                    message: 'XMLTV EPG parser is unavailable in packaged Tizen runtime',
                });
            }

            var targetId = q.get('targetId');
            var targetUrl = targetId ? targets.get(targetId) : null;
            if (!targetId) return jsonResponse(400, { status: 400, message: 'Missing targetId' });
            if (!targetUrl) {
                return jsonResponse(404, { status: 404, message: 'Provider target not found' });
            }

            if (method === 'GET' && route === '/parse') {
                var ua = q.get('userAgent') || '';
                var timeout = q.get('background') === '1' ? 30000 : PLAYLIST_TIMEOUT_MS;
                try {
                    var pRes = await fetchWithTimeout(targetUrl, { Accept: '*/*' }, timeout);
                    if (!pRes.ok) {
                        return jsonResponse(pRes.status, {
                            status: pRes.status,
                            message: pRes.statusText || 'HTTP ' + pRes.status,
                        });
                    }
                    var pText = await pRes.text();
                    return jsonResponse(200, parseM3uPlaylist(pText, targetUrl, ua));
                } catch (err) {
                    return jsonResponse(500, {
                        status: 500,
                        message: (err && err.message) || 'Playlist fetch failed',
                        code: err && err.name === 'AbortError' ? 'ETIMEDOUT' : 'EIO',
                    });
                }
            }

            if (method === 'GET' && route === '/xtream') {
                var action = q.get('action') || '';
                var connectionTest = q.get('connectionTest') === 'true';
                try {
                    var base = normalizeXtreamBase(targetUrl);
                    var xUrl = new URL(base + '/player_api.php');
                    q.forEach(function (val, key) {
                        if (key !== 'targetId' && key !== 'connectionTest' && key !== 'userAgent') {
                            xUrl.searchParams.set(key, val);
                        }
                    });
                    var xRes = await fetchWithTimeout(
                        xUrl.href,
                        { Accept: 'application/json, text/plain, */*' },
                        DEFAULT_TIMEOUT_MS
                    );
                    if (!xRes.ok) {
                        if (connectionTest) {
                            return jsonResponse(200, {
                                connectionFailure: {
                                    kind: 'http',
                                    status: xRes.status,
                                    canTryHttp: false,
                                },
                            });
                        }
                        return jsonResponse(200, {
                            status: xRes.status,
                            message: xRes.statusText || 'HTTP ' + xRes.status,
                        });
                    }
                    var xText = await xRes.text();
                    return jsonResponse(200, {
                        action: action,
                        payload: stripBomAndParse(xText),
                    });
                } catch (err) {
                    if (connectionTest) {
                        return jsonResponse(200, {
                            connectionFailure: {
                                kind: 'connection',
                                canTryHttp: false,
                            },
                        });
                    }
                    return jsonResponse(200, {
                        status: 502,
                        message: (err && err.message) || 'Xtream connection failed',
                        code: err && err.name === 'AbortError' ? 'ETIMEDOUT' : 'EIO',
                    });
                }
            }

            if (method === 'GET' && route === '/stalker') {
                var sAction = q.get('action') || '';
                var token = q.get('token') || '';
                var serial = (q.get('serialNumber') || '').trim();
                var effectiveSerial =
                    serial && serial.toUpperCase() !== LEGACY_DEFAULT_SERIAL ? serial : '';
                var params = {};
                q.forEach(function (val, key) {
                    if (
                        key !== 'targetId' &&
                        key !== 'macAddress' &&
                        key !== 'token' &&
                        key !== 'serialNumber' &&
                        key !== 'skipConnectionGuard'
                    ) {
                        params[key] = val;
                    }
                });
                if (sAction === 'handshake' && token) {
                    params.token = token;
                }
                if (params.type === 'stb' && params.action === 'get_profile') {
                    if (effectiveSerial) params.sn = effectiveSerial;
                    else delete params.sn;
                    if (params.metrics) {
                        try {
                            var metrics = JSON.parse(params.metrics);
                            if (effectiveSerial) metrics.sn = effectiveSerial;
                            else delete metrics.sn;
                            params.metrics = JSON.stringify(metrics);
                        } catch (_err) {
                            /* keep original metrics */
                        }
                    }
                } else {
                    delete params.sn;
                }
                var headers = {
                    Accept: '*/*',
                    'X-User-Agent': STALKER_MAG_UA,
                };
                if (effectiveSerial) headers.SN = effectiveSerial;
                if (token) headers.Authorization = 'Bearer ' + token;
                var sTimeout =
                    params.action === 'create_link' ? CREATE_LINK_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
                try {
                    var sUrl = buildStalkerUrl(targetUrl, params);
                    var sRes = await fetchWithTimeout(sUrl, headers, sTimeout);
                    if (!sRes.ok) {
                        return jsonResponse(200, {
                            status: sRes.status,
                            message: sRes.statusText || 'HTTP ' + sRes.status,
                        });
                    }
                    var sText = await sRes.text();
                    return jsonResponse(200, {
                        action: sAction,
                        payload: stripBomAndParse(sText),
                    });
                } catch (err) {
                    return jsonResponse(200, {
                        status: 502,
                        message: (err && err.message) || 'Stalker request failed',
                        code: err && err.name === 'AbortError' ? 'ETIMEDOUT' : 'EIO',
                    });
                }
            }

            return jsonResponse(404, { status: 404, message: 'Not found' });
        }

        function install(win) {
            var w = win || root;
            w.__IPTVNATOR_CONFIG__ = Object.assign({}, w.__IPTVNATOR_CONFIG__, {
                BACKEND_URL: LOCAL_BACKEND_URL,
            });
            if (typeof w.fetch === 'function') {
                var nativeFetch = w.fetch.bind(w);
                w.fetch = function (input, init) {
                    var url =
                        typeof input === 'string'
                            ? input
                            : input && input.url
                              ? input.url
                              : '';
                    if (!isLocalBackendUrl(url)) {
                        return nativeFetch(input, init);
                    }
                    var method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
                    var body = init && typeof init.body === 'string' ? init.body : '';
                    return handle(method, url, body).then(function (res) {
                        return new w.Response(res.status === 204 ? null : res.bodyText, {
                            status: res.status,
                            headers: res.headers,
                        });
                    });
                };
            }
            if (typeof w.XMLHttpRequest === 'function') {
                var NativeXHR = w.XMLHttpRequest;
                var origOpen = NativeXHR.prototype.open;
                var origSend = NativeXHR.prototype.send;
                var origSetRequestHeader = NativeXHR.prototype.setRequestHeader;
                var origAbort = NativeXHR.prototype.abort;
                var EventCtor = w.Event || (typeof Event !== 'undefined' ? Event : null);
                var emitXhrEvent = function (xhr, name) {
                    if (EventCtor && typeof xhr.dispatchEvent === 'function') {
                        xhr.dispatchEvent(new EventCtor(name));
                    }
                };
                NativeXHR.prototype.open = function (method, url) {
                    this.__svTizenMethod = String(method || 'GET').toUpperCase();
                    this.__svTizenUrl = typeof url === 'string' ? url : String(url || '');
                    this.__svTizenAborted = false;
                    if (isLocalBackendUrl(this.__svTizenUrl)) {
                        this.__svTizenLocal = true;
                        this.__svTizenHeaders = {};
                        Object.defineProperty(this, 'readyState', {
                            configurable: true,
                            value: 1,
                        });
                        return;
                    }
                    this.__svTizenLocal = false;
                    return origOpen.apply(this, arguments);
                };
                NativeXHR.prototype.setRequestHeader = function (name, value) {
                    if (this.__svTizenLocal) {
                        this.__svTizenHeaders[String(name || '').toLowerCase()] =
                            String(value || '');
                        return;
                    }
                    return origSetRequestHeader.apply(this, arguments);
                };
                NativeXHR.prototype.abort = function () {
                    if (this.__svTizenLocal) {
                        this.__svTizenAborted = true;
                        Object.defineProperty(this, 'readyState', {
                            configurable: true,
                            value: 4,
                        });
                        Object.defineProperty(this, 'status', {
                            configurable: true,
                            value: 0,
                        });
                        if (typeof this.onabort === 'function') this.onabort();
                        emitXhrEvent(this, 'abort');
                        if (typeof this.onloadend === 'function') this.onloadend();
                        emitXhrEvent(this, 'loadend');
                        return;
                    }
                    return origAbort.apply(this, arguments);
                };
                NativeXHR.prototype.send = function (body) {
                    if (!this.__svTizenLocal) {
                        return origSend.apply(this, arguments);
                    }
                    var xhr = this;
                    var rawBody = typeof body === 'string' ? body : '';
                    handle(xhr.__svTizenMethod, xhr.__svTizenUrl, rawBody).then(
                        function (res) {
                            if (xhr.__svTizenAborted) return;
                            Object.defineProperty(xhr, 'readyState', { configurable: true, value: 4 });
                            Object.defineProperty(xhr, 'status', { configurable: true, value: res.status });
                            Object.defineProperty(xhr, 'statusText', {
                                configurable: true,
                                value: res.status >= 200 && res.status < 300 ? 'OK' : 'Error',
                            });
                            Object.defineProperty(xhr, 'responseText', {
                                configurable: true,
                                value: res.bodyText,
                            });
                            Object.defineProperty(xhr, 'response', {
                                configurable: true,
                                value:
                                    xhr.responseType === 'json'
                                        ? stripBomAndParse(res.bodyText)
                                        : res.bodyText,
                            });
                            Object.defineProperty(xhr, 'responseURL', {
                                configurable: true,
                                value: xhr.__svTizenUrl,
                            });
                            xhr.getAllResponseHeaders = function () {
                                return 'content-type: application/json; charset=utf-8\r\n';
                            };
                            xhr.getResponseHeader = function (name) {
                                var key = String(name || '').toLowerCase();
                                return (res.headers && res.headers[key]) || null;
                            };
                            if (typeof xhr.onreadystatechange === 'function') xhr.onreadystatechange();
                            emitXhrEvent(xhr, 'readystatechange');
                            if (typeof xhr.onload === 'function') xhr.onload();
                            emitXhrEvent(xhr, 'load');
                            if (typeof xhr.onloadend === 'function') xhr.onloadend();
                            emitXhrEvent(xhr, 'loadend');
                        },
                        function () {
                            if (xhr.__svTizenAborted) return;
                            Object.defineProperty(xhr, 'readyState', { configurable: true, value: 4 });
                            Object.defineProperty(xhr, 'status', { configurable: true, value: 0 });
                            if (typeof xhr.onerror === 'function') xhr.onerror();
                            emitXhrEvent(xhr, 'error');
                            if (typeof xhr.onloadend === 'function') xhr.onloadend();
                            emitXhrEvent(xhr, 'loadend');
                        }
                    );
                };
            }
        }

        return {
            LOCAL_BACKEND_URL: LOCAL_BACKEND_URL,
            isLocalBackendUrl: isLocalBackendUrl,
            handle: handle,
            install: install,
            parseM3uPlaylist: parseM3uPlaylist,
        };
    }

    var adapter = createAdapter();
    root.__smartViewTizenNetwork = {
        LOCAL_BACKEND_URL: LOCAL_BACKEND_URL,
        createAdapter: createAdapter,
        parseM3uPlaylist: parseM3uPlaylist,
        init: function () {
            adapter.install(root);
        },
    };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            LOCAL_BACKEND_URL: LOCAL_BACKEND_URL,
            createAdapter: createAdapter,
            parseM3uPlaylist: parseM3uPlaylist,
        };
    }
})(typeof window !== 'undefined' ? window : globalThis);
