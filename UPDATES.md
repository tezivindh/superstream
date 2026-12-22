# Superstream updates

## Distribution

The installed application checks GitHub's latest stable release at startup and on a 30-minute schedule. Settings → Updates requests a check and shows native progress. The renderer cannot supply a URL, hash, path or executable. Closing the dialog leaves the download running. A partial file resumes on the next check if the server supports byte ranges. A ready package is verified again before installation. Release notes are rendered as plain text.

Android uses one universal APK for both launchers. WorkManager runs the network-constrained periodic job and retries transient failures with exponential backoff. The system installer handles replacement and confirmation. A denied unknown-source request leaves the APK available for retry. The installed app and APK must have matching signatures and package IDs. The version name must match the tag and the code must increase. Devices with notifications disabled still get an in-app banner. There is no Play flavor in this project. Play installations are excluded from sideloading.

Desktop uses the main process and a per-user cache. Windows Task Scheduler, macOS LaunchAgents and Linux systemd user timers request background checks while signed in. OS policy, sleep, force-stop, battery restrictions and unavailable desktop sessions can defer or prevent checks. Existing installations must first move to a build containing this updater. No release can retroactively enable automatic downloading in older builds.

On Windows the external helper verifies the installer, waits for matching executable paths to exit, backs up the install directory, runs NSIS silently and waits up to 60 seconds for the target version to mount its UI. Failure triggers a file restore and restart. It does not roll back the registry, shortcuts or changes to user databases. Use a dedicated installation directory separate from user files. Machine-wide installations can require UAC and rollback can require write permissions. Linux package installations need PolicyKit and the appropriate package manager. AppImage replacement needs a writable directory. macOS stages the verified app beside the installed bundle, checks its code signature and metadata, replaces it and relaunches. The containing directory must be writable.

## Publishing

1. Protect the release branch, workflow and version tags. Set a repository variable named UPDATE_PUBLIC_KEY containing the PEM Ed25519 public key. Store the matching private PKCS#8 PEM in the UPDATE_PRIVATE_KEY Actions secret. Generate and back up the pair outside the checkout using a trusted signing environment. Keep the public key stable across releases. To rotate keys, ship a transition release trusted by existing clients first.
2. Set ANDROID_KEYSTORE_BASE64 to the release keystore for app.superstream.android encoded as base64. Set ANDROID_KEYSTORE_PROPERTIES to Java properties containing storePassword, keyAlias and keyPassword on separate lines. The workflow supplies storeFile. It checks the signing certificate against the certificate fingerprint pinned for the new Android identity starting with 1.3.1. Never create a replacement Android identity to work around a signing failure.
3. Configure WINDOWS_CERTIFICATE and MAC_CERTIFICATE with electron-builder compatible certificate data and their corresponding WINDOWS_CERTIFICATE_PASSWORD and MAC_CERTIFICATE_PASSWORD secrets. Detached update signatures are mandatory even when platform code signing is unavailable. Configure Apple notarization before distributing macOS builds outside a controlled test environment.
4. Update package.json and package-lock.json together. Use a strictly increasing x.y.z with minor and patch in 0–99. Android uses 10000 × major + 100 × minor + patch. Push a matching vX.Y.Z tag only after reviewing the release commit. The workflow creates a draft, uploads all artifacts, then publishes it. Check the release before retrying a partially completed publish.
5. Confirm GitHub reports a sha256 digest for each package. Each binary has a raw Ed25519 .sig over the corresponding SHA256SUMS line including the trailing LF. The authenticated filename binds the version and platform. GitHub supplies the release description and latest-version pointer over HTTPS. Do not rename or replace published files. Publish a higher version to correct a release.

The CI configure step embeds only the public key. For a local desktop build with update support, set GITHUB_REF_NAME to the matching tag and UPDATE_PUBLIC_KEY to the trusted public PEM and run `node scripts/release.cjs configure` in a disposable checkout before packaging. Ordinary local desktop builds without a key refuse future downloads. Vite empties dist on each build, so archive installers before building another target.

## Validation

Run `npm ci`, `node --test test/updates.test.cjs`, `npm run android:build` and `node scripts/gradle.cjs :app:testDebugUnitTest :app:assembleDebug :app:assembleRelease` with Java 21+ and Android SDK 36. Build desktop artifacts on their respective hosts with `npm run dist:win`, `npm run dist:mac` and `npm run dist:linux`.

Before rollout, test two signed versions on isolated installations. Record settings, login, watch history and downloaded content before and after. Test a concurrent launch, locked files, failed startup and restored installation on Windows. On mobile and TV test denial, retry, permission return, system confirmation, D-pad focus, canceled installation and relaunch. On every platform test closed-app scheduling, offline recovery, reboot, interrupted transfer, insufficient space, repeated clicks, corrupted cache and the already-current case. Verify that Update Now reuses the cached bytes. Do not publish test releases to production.

## Android-only fixes

Tag android-vX.Y.Z to build and publish only the signed universal APK. This keeps the latest cross-platform release selected for desktop and existing Android clients. Install an Android-only fix from its GitHub release. The next full tag must have a higher version.
