# Travel Photo Album — Android client

Native Kotlin + Jetpack Compose app for LAN browsing and uploads against the photo server.

## Features (Phase 1)

- Configure server URL, optional upload token, and collection (`/api/sections`)
- Large paged timeline gallery (`/api/media`) with date bounds / month scrubber (`/api/media/bounds`) and day headers; swipe horizontally on the gallery to jump to the next/previous day
- Day overview (`/api/media/days`) showing one cover image per day, with scrollable year and month badges; tap a day to jump straight into its timeline photos
- Navigation drawer from the top-left hamburger menu: Day overview on top and every configured server collection as a menu item
- Collapsing top app bar and collapsible date/month selector chips that scroll out of view when browsing
- Fullscreen swipe viewer with pinch zoom and ExoPlayer video playback
- Share button in the viewer downloads the current photo/video to app cache and opens the Android share sheet via `FileProvider`
- Upload view scans every photo in `/DCIM/Camera` via MediaStore, compares filenames/sizes with the server (`POST /api/uploads/check`), shows the latest missing photo and pending count, then uploads pending photos sequentially through WorkManager
- Resumable chunked uploads (`/api/uploads/init`, `PUT /api/uploads/{id}?offset=`, `GET` status, `/complete`)
- Upload path is decided by the server from EXIF capture date: `<year>/<year>-<month>/<original-filename>`
- Identical content at the same path is treated as success; different content returns `409` and is never overwritten

## Build

```bash
cd android
ANDROID_HOME="$HOME/Library/Android/sdk" ./gradlew :app:assembleDebug
```

APK output: `android/app/build/outputs/apk/debug/app-debug.apk`

Install with `adb install -r android/app/build/outputs/apk/debug/app-debug.apk`.

## Development notes

- `minSdk` is 26; target/compile SDK 36.
- Cleartext HTTP is permitted via `res/xml/network_security_config.xml` for LAN-only servers.
- Upload sessions are persisted on-device by WorkManager and resumed from the server-reported offset.
