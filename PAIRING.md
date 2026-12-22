# Pairing the TV

Use the same 1.3.0 preview APK on both devices. The preview is a separate installation and cannot read an existing production app's stored credentials. Keep your original installation. Configure the preview phone once using the TMDB read access token.

1. Connect both devices to the same trusted LAN. Ethernet on TV and Wi-Fi on phone work when the router permits traffic between them.
2. On TV, choose **Get Access Token from Mobile** on the setup screen or under Settings → TMDB.
3. On the phone, choose **Share Access Token** under Settings → TMDB and allow camera access. Scan your own TV. Verify the device name and network address, then confirm.
4. The TV validates the token with TMDB before saving it and reloading. If a code expires or a transfer fails, generate a new one. Check guest network isolation, VPNs, camera permission and the device clocks.

The two-minute code carries the local IPv4 address, ephemeral TLS certificate fingerprint, device model, expiry, port and random 256-bit secret. Treat it as private while visible. Only the phone sends the TMDB credential, inside the pinned TLS connection. The TV closes its listener after authentication, cancellation or timeout. A lost acknowledgment can occur after the TV has saved the token. Check the TV before retrying.

The Android Keystore holds the AES key used for authenticated encryption of credentials. Only existing app installations with the same package and signer can migrate previous preferences. A separate preview has its own vault.

## Subtitles

Add a user-owned Wyzie or SubDL key in Settings → Subtitles. During playback, choose Audio & Subtitles → Look for Subtitles, or open a local subtitle file. For hands-free use enable automatic search, download and display. Set the preferred language and optional fallback language. Delay applies when loading a file. Matching uses the current TMDB movie or show, season and episode. Anime depends on the provider's TMDB coverage. ASS styling is flattened to text.

The GPL-3.0 [StreamBert source](https://github.com/truelockmc/streambert/blob/b61acee6e77c735cf4fc94d5adef289be1d7b1d8/src/ipc/subtitles.js) used the same TMDB parameters, language mapping, ZIP handling and provider fallback as the original desktop download UI. Neither tested Wyzie host accepted an anonymous request. Superstream now shares the provider search between desktop and Android and sends normalized WebVTT to the active player. Subtitle files are cached in memory for this session. The stream site's own tracks remain available.
