# Contribute to PoliswagPTCAuth

## Project layout

```text
server/      Helper (Go) and its Dockerfile
extension/   Browser extension (worker)
android/     Android app (worker)
deploy/      Docker Compose example
docs/        Worker messages, and advanced settings
```

[`docs/worker-protocol.md`](docs/worker-protocol.md) describes the messages
between the helper and the workers.

## Build from source

You need:

- Go, for the helper
- Node.js, for the extension tests
- JDK 17, 21 or 25, for the Android app

```bash
(cd server && go test ./... && go build -o ../poliswag-passport)
(cd server && docker build -t poliswag-passport .)
(cd extension && node --test --test-force-exit test/*.js)
(cd android && ./gradlew assembleDebug testDebugUnitTest)
```

The debug APK is in `android/app/build/outputs/apk/debug/`.

Release builds minify the extension JavaScript and the Android page scripts with
esbuild, and the Android release build runs R8 obfuscation/shrinking. Install the
extension build dependency first:

```bash
(cd extension && npm ci --include=dev)
(cd extension && npm run build:release)   # writes dist/extension
(cd android && ./gradlew assembleRelease)
```

The extension release zip contains the minified `dist/extension` output; the
readable source in `extension/` is the source of truth for tests and reviews.

The Android build copies `extension/lib/*.js` into the app. Thus the
browser extension and the Android app run the same page logic and input
simulation code.

Git ignores the generated files: the binary, `dist/`, local cert and key files, and
`server/.env`. Do not commit them.

## Signed Android release build

1. Set `POLISWAG_KEYSTORE_FILE`, `POLISWAG_KEYSTORE_PASSWORD`,
   `POLISWAG_KEY_ALIAS` and `POLISWAG_KEY_PASSWORD`.
   Optionally set `POLISWAG_CERT_SHA256` (SHA-256 of the signing certificate) to
   make release builds refuse to run if the APK was re-signed with another key.
2. In `android/`, run `./gradlew assembleRelease`.

The release workflow gets the key from these GitHub secrets: `POLISWAG_KEYSTORE_B64` (the
key file in base64), `POLISWAG_KEYSTORE_PASSWORD`, `POLISWAG_KEY_ALIAS` and
`POLISWAG_KEY_PASSWORD`. If one is missing, the workflow makes a debug APK with a
temporary key. Android then refuses that APK as an update.

## Change the maximum number of logins at the same time

Android must know each login process before the app starts. Thus the app contains a
list of processes. The list has 100 processes. To change this number:

1. Change `MAX` in `android/app/src/main/java/com/poliswag/passport/Parallel.kt`.
2. Run `python3 android/tools/gen_slots.py`.

## Publish a release

Push a version tag, for example `v1.0.0`. GitHub then builds and publishes:

- the Docker image
- the binaries
- the extension zip
- the APK
