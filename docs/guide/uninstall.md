# Uninstall

## Before you remove it

1. **Settings → General → Start at login**: off. Otherwise its entry can stay behind.
2. If you use Hue: **Devices → your bridge → … → Forget**. This removes the bridge's keys from your computer. Then remove
   LumaSync from the bridge at [account.meethue.com/apps](https://account.meethue.com/apps).
3. Choose **Quit LumaSync** from the menu of its icon.

## Remove the app

- **Windows:** Settings → Apps → Installed apps → LumaSync → Uninstall.
- **macOS:** move LumaSync from Applications to the Bin.
- **Linux:** `sudo apt remove luma-sync` or `sudo dnf remove luma-sync`, or delete the AppImage.

## Remove your settings

Your settings can stay behind, so that a new install finds them. To delete them too:

| System | Folders |
|---|---|
| Windows | `%APPDATA%\com.lumasync.app` and `%LOCALAPPDATA%\com.lumasync.app` |
| macOS | `~/Library/Application Support/com.lumasync.app` and `~/Library/Logs/com.lumasync.app` |
| Linux | `~/.local/share/com.lumasync.app` and `~/.config/com.lumasync.app` |

If you skipped the first part, these can be left:

| System | Start at login | Hue keys |
|---|---|---|
| Windows | `LumaSync` under Task Manager → Startup apps | Credential Manager → Windows Credentials, entries with `com.lumasync.app` |
| macOS | `~/Library/LaunchAgents/LumaSync.plist` | Keychain Access, search `com.lumasync.app` |
| Linux | `~/.config/autostart/LumaSync.desktop` | Your keyring app, search `com.lumasync.app` |

macOS also keeps LumaSync in the lists under **System Settings → Privacy & Security**. Remove it there with **−**.
