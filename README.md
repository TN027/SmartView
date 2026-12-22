# SmartView

**SmartView** (`com.smartview.player`) is a completely independent, native Kotlin Android TV IPTV player built with **Media3 ExoPlayer**, **Room + SQLite FTS4**, **OkHttp**, and **Coil**.

## Key Features
- **Native Android TV UI** with full D-pad / remote navigation, direct channel number entry (`0–9`), `CH+/CH-` zapping, focus rings, and crisp original SmartView branding (adaptive icon + `320×180` Leanback TV banner).
- **Protocols Supported:**
  - **Stalker / Ministra Portal** (MAC address, Device ID, Device ID2, Serial Number, Signature, automatic Bearer token refresh)
  - **Xtream Codes API** (`player_api.php`, live/movie/series endpoints, XMLTV & timeshift catch-up)
  - **M3U / M3U8 Playlists** (streaming constant-memory parser for large catalogs + XMLTV/GZIP EPG)
- **Strict Content Separation:** Live TV, Movies, and Series are stored and queried separately (no mixed catalogs, no Recently Watching / Continue Watching sections).
- **Fast Search Across 200,000–300,000 Items:** SQLite **FTS4** full-text index synced automatically by Room with incremental `LIMIT/OFFSET` pagination.
- **EPG & Catch-up:** Short EPG and XMLTV guide support with catch-up replay launch for archived programs.
- **Multi-View (2–4 Simultaneous Streams):** Independent ExoPlayer instances with D-pad audio focus switching, slot channel swapping, and graceful hardware/provider limit handling.
- **Optimized Playback:** Configurable buffer presets (`Low Latency`, `Balanced`, `High Stability`), pause/resume/rewind/forward, audio/subtitle track picker, aspect ratio modes, and **automatic next-episode playback**.
- **Error Recovery:** Typed handling for HTTP `401`, `403`, `404`, session expiration, and stream timeouts, with automatic single-flight Stalker token refresh.
- **External Players:** Launch streams in **VLC** or **MX Player**.
- **Parental Controls:** Salted SHA-256 4-digit PIN protection to lock/hide adult categories.

## Build `SmartView.apk` Without Android Studio (GitHub Actions)
1. Create a new GitHub repository and push this entire `SmartView` folder to `main`.
2. Open the **Actions** tab on GitHub — the **Build SmartView APK** workflow runs automatically (or trigger it manually via **Run workflow**).
3. Download the **SmartView-APK** artifact containing `SmartView.apk`.

### Optional Release Signing Secrets
By default, GitHub Actions builds a valid installable `SmartView.apk` signed with the debug keystore. To sign with your own release keystore, add these repository secrets under **Settings → Secrets and variables → Actions**:
- `SMARTVIEW_KEYSTORE_BASE64`
- `SMARTVIEW_KEYSTORE_PASSWORD`
- `SMARTVIEW_KEY_ALIAS`
- `SMARTVIEW_KEY_PASSWORD`

## Project Structure
- `app/src/main/java/com/smartview/player/data/db/` — Room entities, FTS4 index, DAOs, database
- `app/src/main/java/com/smartview/player/data/protocol/` — Stalker, Xtream, M3U, and XMLTV clients
- `app/src/main/java/com/smartview/player/data/repository/` — Sync engine, token refresh, search, stream resolution
- `app/src/main/java/com/smartview/player/data/security/` — Settings & parental controls
- `app/src/main/java/com/smartview/player/player/` — Media3 ExoPlayer factory, Multi-View manager, external player launcher
- `app/src/main/java/com/smartview/player/ui/` — TV Activities, adapters, and dialogs
- `.github/workflows/build-apk.yml` — Automated cloud APK build workflow
