# Kestrel — Privacy Policy

**Effective date:** 15 December 2026
**Applies to:** Kestrel for Windows 11 and newer (desktop installer, portable build and Microsoft Store/MSIX package) and Kestrel for Linux.

**Developer:** Rajat Malik · [https://rajatmalik.dev](https://rajatmalik.dev)  
**Product website:** [https://kestrel.rajatmalik.dev](https://kestrel.rajatmalik.dev)

Kestrel is built to keep your files and activity on your own computer. This policy explains, in plain language, exactly what the app stores locally and the limited network requests it can make.

## Summary

- **No telemetry, no analytics, no crash reporting to any server, no advertising, no user accounts, no tracking.**
- **Your files never leave your computer.** Kestrel does not upload file names, paths, contents, tags, comments or previews anywhere.
- **Local logs only.** Diagnostics are written locally on your PC and are only shared if you choose to export and send them yourself.
- **One optional network feature:** update notifications from the public GitHub Releases API for the repository configured in Settings → About & Updates (default: `malikrajat/kestrel`). This can be turned off, or the repository can be cleared, at any time.

## What Kestrel stores on your computer

All of the following stays in your local user profile:

| Data | Location (Windows) | Purpose |
|---|---|---|
| Settings | `%APPDATA%\Kestrel\config\settings.json` (plus backup) | Theme, layout, update preferences and other app settings |
| App data and metadata | `%LOCALAPPDATA%\Kestrel\app.db` and related files | Tags, comments, saved view preferences, recent items, favorites, tab session restore and operation recovery journal |
| Logs | `%LOCALAPPDATA%\Kestrel\logs\` | Rotating diagnostic logs, `panic.log` and `ui-errors.log` which record app version, error message and developer contact information when something fails |
| Diagnostics exports | `%LOCALAPPDATA%\Kestrel\diagnostics\` | Only created when you click **Export diagnostics**; a zip of logs, versions and settings (never file contents; paths are redacted if you enabled that option) |
| Downloaded updates | `%LOCALAPPDATA%\Kestrel\updates\` | Installer packages downloaded after an update notification, verified by SHA-256 when GitHub publishes a digest |
| Thumbnail/icons/view cache | `%LOCALAPPDATA%\Kestrel\cache\` | Local caching so browsing stays fast; automatically pruned (age/size caps) by the built-in maintenance sweep |

On Linux the equivalent files live under the XDG directories used by `kestrel-core` (`~/.config/kestrel`, `~/.local/share/kestrel`, `~/.cache/kestrel`, `~/.local/state/kestrel/logs`). Portable mode stores its data next to the application executable.

You can delete these folders at any time; uninstalling the app removes the program but leaves your settings, tags and logs in place unless you remove them yourself. Kestrel also performs local, automatic cleanup of its own caches, rotated logs (14-day retention, 10-file cap), diagnostics exports (14-day retention, 5-file cap), old update downloads, expired undo backups, temporary files, old metadata-cache rows and SQLite WAL files; this cleanup never touches your files, Trash, tags, comments or settings.

## Network requests

Kestrel makes network requests only in these cases:

1. **Update checks (optional, on by default).** When update checks are enabled, Kestrel requests the public GitHub Releases API for the repository in Settings → About & Updates:
   - `https://api.github.com/repos/<owner>/<repo>/releases/latest` (Stable channel)
   - `https://api.github.com/repos/<owner>/<repo>/releases?per_page=20` (Beta channel)
   - If a newer release exists and you choose to download it, Kestrel downloads the matching installer asset from `https://github.com/<owner>/<repo>/releases/download/...` and verifies its size and SHA-256 digest when published. Nothing is downloaded or installed automatically.
   As with any HTTPS request, GitHub receives your IP address, the app's User-Agent (`Kestrel/<version>`) and standard request metadata under [GitHub's Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement). Kestrel sends no identifiers, file names or usage data with these requests. You can disable automatic checks and downloads, or clear the repository field, in Settings → About & Updates.
2. **Links you click.** Buttons such as the Kestrel website (`https://kestrel.rajatmalik.dev`), the developer portfolio (`https://rajatmalik.dev`), GitHub repository or bug report link open in your default browser only when you click them.
3. **Microsoft Store builds.** If you installed Kestrel from the Microsoft Store, updates are delivered by the Microsoft Store; the app itself does not download or install Store updates.

Kestrel contains no third-party analytics, advertising, session-recording or crash-reporting SDKs. It does not bundle a browser or any remote code.

## Permissions and why they are needed

- **Internet (`internetClient`)**: only for the optional GitHub update checks and links you open.
- **Full trust (`runFullTrust`) on Windows/MSIX**: Kestrel is a desktop file manager; it needs normal access to the files and folders you browse, copy, move, tag or move to the Recycle Bin, and to local storage for its metadata database.
- Kestrel does not request camera, microphone, location, contacts, calendar, phone calls or background-task permissions.

## Diagnostics and error logs

When an error occurs, Kestrel writes a local entry to its rotating logs and/or `ui-errors.log`. Entries include the app version, operating system, error message/stack, and developer contact details so issues can be understood; they never include file contents. Nothing is uploaded automatically. **Export diagnostics** creates a local zip that you can choose to share with the developer (for example via the GitHub issue tracker). If you enable **Redact paths**, configured path-like fields and log file paths are replaced in the export.

## Children and sensitive data

Kestrel does not knowingly collect personal information from anyone, including children. It does not process payment data, health data, location data or biometric data.

## International users

Because Kestrel does not collect or transmit personal data to the developer, there is no international transfer of your data by the app. GitHub update requests are handled by GitHub as described above.

## Changes to this policy

If this policy changes, the updated version will be published at the same address with a new effective date and, where appropriate, noted in the app's release notes.

## Contact

Questions about privacy can be sent to the developer through [https://rajatmalik.dev](https://rajatmalik.dev), the Kestrel website at [https://kestrel.rajatmalik.dev](https://kestrel.rajatmalik.dev) or the repository's issue tracker.
