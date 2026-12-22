# Superstream

Movies, shows and anime in one app for **Windows**, **Android** and **Android TV**.

## Features

- Several streaming servers; if one doesn't load, the app moves on to the next.
- **Quality picker**: choose the resolution or Auto when the server offers several (Vidrift through its official quality API, other servers through their player's own renditions).
- Audio language and subtitle choice, with a preferred audio language setting (all dubbed languages on Android and Android TV).
- Profiles, Watch Together (needs a secure `wss://` relay) and full remote control on Android TV.
- Interface in English, German, Spanish, French, Italian and Chinese.

## Download

Get the latest version from [Releases](https://github.com/tezivindh/superstream/releases/latest):

| Platform | File |
| --- | --- |
| Windows 10/11 | `Superstream-<version>-win-x64.exe` |
| Android phone, tablet and Android TV | `Superstream-<version>.apk` |

Official builds download and verify stable updates in the background. Open Settings → Updates to check progress or install. See [release and signing instructions](UPDATES.md).

## First start

For the preview, see [TV pairing and subtitle setup](PAIRING.md).

Superstream uses [TMDB](https://www.themoviedb.org/) for titles and artwork. Create a free account, open
[Settings → API](https://www.themoviedb.org/settings/api) and paste the **API Read Access Token** into the app.

## Building

```sh
npm install
npm run dist:win              # Windows installer -> dist/
npm run android:release:apk   # Android APK (needs JDK 21+ and android/keystore.properties)
```

## License

Superstream is free software under the [GNU General Public License v3.0](LICENSE).
It is based on [Streambert](https://github.com/truelockmc/streambert) by truelockmc (GPL-3.0) and has been
modified: renamed, ported to Android and Android TV, with a new player and interface.
