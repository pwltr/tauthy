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

> **Before updating to Tauthy 0.7.0**, export a backup of your accounts from your current app.
> If the update won’t install or Tauthy can’t open your accounts afterward, follow the
> [upgrade guide](#upgrading-to-070).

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

<a name="upgrading-a-stronghold-vault-to-070"></a>

### Upgrading to 0.7.0

#### If the update won’t install

On Windows and Linux, Tauthy 0.2.8 and earlier need a manual download. Use the `.msi` installer
on Windows. If Windows lists the original 0.2.7 `.exe` installation alongside the newer copy,
export a backup and remove the older copy in Windows Settings.

#### If Tauthy can’t open your accounts

- **Keep your existing vault.** Tauthy 0.5.0 introduced the new storage format. If your vault is
  from v0.4.2 or earlier or the storage upgrade is still pending, back up your vault files and
  unlock in [Tauthy 0.6.0](https://github.com/pwltr/tauthy/releases/tag/v0.6.0). Select **Try again**
  if offered. Check that the upgrade finished and your accounts are available before installing v0.7.0.
- **Restore an account export.** Quit Tauthy and rename the entire `tauthy`
  [data folder](#tauthy-data-folder) to an unused name such as `tauthy-before-0.7`. Open v0.7.0 to
  create a fresh vault and import your account export. Keep the renamed folder until you’ve checked
  your accounts. Set up sync again if you use it.
- **Recover a copy of an old vault file.** Keep the originals. Restore a known-good copy as
  `vault.stronghold` in a clean v0.6.0 data directory, then unlock and complete the storage upgrade.
- **Unsupported Windows volume.** Use supported local NTFS storage to complete the upgrade. If
  v0.6.0 can open your existing vault, you can also export an account backup there and restore it
  in a fresh vault on a supported drive.

#### Tauthy data folder

- **Windows** `%APPDATA%\tauthy`
- **macOS** `~/Library/Application Support/tauthy`
- **Linux** `$XDG_DATA_HOME/tauthy` if set, otherwise `~/.local/share/tauthy`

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
