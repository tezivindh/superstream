# Update implementation and validation

Base commit `8093fd9` on main. The source and latest published release both reported 1.2.6. Changes are local. No tags, releases, installed user applications, repository settings or signing secrets were changed.

## Findings and file map

| Area | Root cause and change | Files |
| --- | --- | --- |
| Shared UI | Startup checked once, Settings fetched independently, and the modal owned the transfer. A shared status store now reads the native state and exposes review, progress, retry and install. Automatic checking replaces the former opt-out. | src/App.jsx, src/pages/SettingsPage.jsx, src/components/UpdateModal.jsx, src/components/updates.css, src/utils/updates.js, src/utils/useRemoteNav.js |
| Desktop | The renderer selected arbitrary matching extensions and the old IPC combined download and install. The main process now selects an exact target, checks a signed checksum, resumes transfers and owns scheduling. | index.js, preload.js, src/ipc/player.js, src/ipc/release.js, src/ipc/updater.js |
| Windows | The old installer was started while the app was running. A detached PowerShell helper waits for file release, runs silent NSIS, checks the new UI version and attempts file rollback. The custom NSIS hook removes the stock image-name kill. | src/ipc/install.ps1, build/installer.nsh, package.json |
| Android | The old thread deleted partial downloads, accepted an unverified APK and required a second click after permission. WorkManager downloads, verifies and notifies. The plugin handles permission return and the system installer. | android/app/build.gradle, android/app/src/main/java/app/superstream/update/{AppUpdaterPlugin,UpdateWorker,ReleaseVersion}.java, src/platform/androidShim.js |
| Release | No tracked release workflow existed. A tag workflow builds all targets, checks the historical Android signer, normalizes filenames and signs package checksums. Linux needed a package maintainer. | .github/workflows/release.yml, scripts/release.cjs, package.json, .gitignore, README.md, UPDATES.md |
| Tests | Added coverage for stable tags, monotonic version codes, package selection, transport restrictions, signatures, partial transfers, caching and tampering. | test/updates.test.cjs, android/app/src/test/java/app/superstream/update/ReleaseVersionTest.java |

## Evidence

- Eight Node tests and two new Android JUnit tests passed. The existing Android example test also passed. Vite built successfully. PowerShell parsed the helper. The workflow YAML parsed locally.
- Windows x64 NSIS built. The application archive contains the helper and updater modules. Local Windows builds are unsigned and lack the production update public key.
- Android debug and unsigned release variants built. The SDK verified the debug signature, both launchers and version code 10206. The public APK matched its GitHub SHA-256 digest and the fingerprint now enforced by CI.
- Clean debug installs and cold launches on Android phone and TV emulators succeeded. Both native workers returned success and cached GitHub version code 10206. The phone scheduler listed the periodic job and deferred an early forced run. Neither emulator installed a newer release.
- WSL built the x64 AppImage, DEB, RPM and Pacman packages. Verified the AppImage ELF architecture, Debian and Arch metadata and app archives, and RPM version and digests. Windows and Linux release staging produced the expected filenames. Desktop builds are under temp/check/out and APKs under android/app/build/outputs/apk. None are production-signed.

## Release gates

The signing credentials and repository variable described in UPDATES.md must be configured. The new workflow has not run on GitHub. Local build success does not validate signed upgrades. Existing clients need one transition release containing the new updater.

Outstanding tests include a full scheduled interval while closed, device reboot, actual connectivity loss, rate limiting, storage exhaustion, repeated clicks, OS permission denial and return, TV remote focus, locked files, concurrent Windows launches, rollback, UAC, launch verification and preservation of real profiles. No physical Android devices, authenticated production signing environment or macOS host were available. No Play variant exists. macOS bundle replacement requires a writable install location. The updater is pending production acceptance testing.
