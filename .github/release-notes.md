## What's new in 0.7.0

- Automatic updates on Windows and Linux now use signed installers and AppImages
  directly. The legacy updater ZIPs and AppImage archive have been retired.
- Stronghold vaults now require the storage upgrade in Tauthy 0.6.0.

### Before upgrading to 0.7.0

- **If you're on Tauthy 0.2.8 or earlier**, export a backup and manually install
  [Tauthy 0.6.0](https://github.com/pwltr/tauthy/releases/tag/v0.6.0) first. Use
  the `.msi` installer on Windows.
- **If you still have a Stronghold vault or an unfinished storage upgrade**,
  back up your vault files and unlock in Tauthy 0.6.0. Select **Try again** if
  prompted. Verify that the storage upgrade has finished and your accounts are
  available before installing 0.7.0. See the
  [vault upgrade guide](https://github.com/pwltr/tauthy#upgrading-a-stronghold-vault-to-070)
  for recovery and unsupported Windows volumes.

### Windows upgrade notice

Automatic updates from Tauthy 0.2.7 may repeatedly offer the update when the
existing app was installed with the `.exe` installer. Tauthy now uses the
Windows Installer (`.msi`) package for automatic updates, and Windows can keep
the older `.exe` installation alongside it instead of replacing it.

If the update prompt keeps reappearing:

1. Export a Tauthy backup.
2. Close Tauthy and uninstall the older Tauthy installation from Windows
   Settings. If both the old and current versions are listed, uninstall both.
3. Install the v0.6.0 `.msi` package and follow the storage upgrade steps above.
