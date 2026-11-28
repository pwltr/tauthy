<h1 align="center">
  <img src="./assets/app-icons/icon-round-bordered.png" alt="Tauthy" width="128" />
  <br>
  <div>Tauthy</div>
</h1>

<h3 align="center">
A private desktop authenticator that keeps your codes within reach.
</h3>

<div align="center">
  
[![Download for Windows](https://img.shields.io/badge/Windows-0078D4?style=for-the-badge&logo=windows11&logoColor=white)](https://github.com/pwltr/tauthy/releases/latest)
[![Download for macOS](https://img.shields.io/badge/macOS-000000?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/pwltr/tauthy/releases/latest)
[![Download for Linux](https://img.shields.io/badge/Linux-FCC624?style=for-the-badge&logo=linux&logoColor=black)](https://github.com/pwltr/tauthy/releases/latest)

</div>

## Screenshots

<div align="center">
  <img src="./screenshots/light.png" alt="Tauthy in light mode" width="32%" />
  <img src="./screenshots/dark.png" alt="Tauthy in dark mode" width="32%" />
  <img src="./screenshots/black.png" alt="Tauthy in true black mode" width="32%" />
</div>

## Features

- **Private and offline:** Generate codes without an internet connection or cloud account.
- **Secure local vault:** Add password protection and automatically lock Tauthy when it is idle.
- **Quick Picker:** Quickly find and copy codes without leaving your current app.
- **Encrypted sync:** Optionally sync encrypted accounts through a folder of your choice or Pubky.
- **Easy migration:** Import accounts from other authenticators.
- **Encrypted backups:** Create password-protected backups, with reminders to keep them current.
- **Cross-platform:** Runs on macOS, Windows, and Linux, with automatic updates and system-aware
  themes.

## Security & Privacy

Tauthy stores authentication secrets locally in an encrypted vault. No cloud account is required,
and code generation works offline. You can add password protection and automatic idle locking for
additional protection.

Password-protected backups are encrypted locally and are the recommended way to keep a portable
copy. Plain JSON exports remain available for interoperability and should be stored securely and
deleted when no longer needed. The formats are documented in
[Tauthy backup format v1](./docs/tauthy-backup-v1.md) and
[Tauthy encrypted backup format v1](./docs/tauthy-encrypted-backup-v1.md).

## Installation

[Download](https://github.com/pwltr/tauthy/releases/latest) or [Build it from source](./Build.md).

### Linux

Tauthy provides x86-64 packages for the main Linux distribution families. Download the appropriate
file from the [latest release](https://github.com/pwltr/tauthy/releases/latest), then install it from
your download directory.

Debian, Ubuntu, Linux Mint, Pop!_OS, and derivatives:

```sh
sudo apt install ./Tauthy_*_amd64.deb
```

Fedora and derivatives:

```sh
sudo dnf install ./Tauthy-*.x86_64.rpm
```

openSUSE:

```sh
sudo zypper install ./Tauthy-*.x86_64.rpm
```

For other x86-64 distributions, use the AppImage:

```sh
chmod +x Tauthy_*_amd64.AppImage
./Tauthy_*_amd64.AppImage
```

If the AppImage reports a FUSE error, install your distribution's FUSE 2 compatibility package
(usually `libfuse2` or `fuse2`) and try again.

### Upgrading a Stronghold vault to 0.7.0

Back up your vault files and use [Tauthy 0.6.0](https://github.com/pwltr/tauthy/releases/tag/v0.6.0)
for the storage upgrade.

- **Existing vault or unfinished upgrade.** Unlock in v0.6.0 and select **Try again** if Tauthy
  offers to retry the storage upgrade. Verify that the upgrade has finished and your accounts are
  available before installing v0.7.0.
- **Only backup or recovery files remain.** Keep the originals. Restore an account export in a
  fresh vault, or recover a copy of a known-good Stronghold snapshot as `vault.stronghold` in a
  clean v0.6.0 data directory. Unlock and complete the storage upgrade there.
- **Unsupported Windows volume.** Use supported local NTFS storage to complete the upgrade. If
  v0.6.0 can open your existing vault, you can also export an account backup there and restore it
  in a fresh vault on a supported drive.

## Credits

The name **Tauthy** combines [Tauri](https://tauri.app), the framework it is built with, and
authenticator.

- [Aegis](https://github.com/beemdevelopment/Aegis)
- [aegis-icons](https://github.com/aegis-icons/aegis-icons)
- [Tauri](https://tauri.app)

## Support

[![Donate](https://img.shields.io/badge/donate-buy%20me%20a%20coffee-orange)](https://www.buymeacoffee.com/pwltr)

## License

GPL-3.0 License. See [License](./LICENSE).
