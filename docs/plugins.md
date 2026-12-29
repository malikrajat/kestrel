# Kestrel plugin API v1

> **Phase 14.06.** Plugins are declarative folders under the app config directory. Every action/provider runs
> out-of-process with an argv array (never a shell string), a timeout, an output cap and an explicit
> permission list. The plugin system is additive: core browsing, operations and previews do not depend on it.

## Where plugins live

Plugins are discovered under `<config>/plugins/<plugin-id>/plugin.json`:

| Platform | Config directory |
|---|---|
| Windows | `%APPDATA%\Kestrel` |
| Linux | `$XDG_CONFIG_HOME/kestrel` (normally `~/.config/kestrel`) |
| Any (override) | `%KESTREL_HOME%\config` when `KESTREL_HOME` is set |

The desktop app reads the catalog from Settings → **Plugins**. The **Install sample plugins** button writes
the bundled samples (`plugins/samples/` at build time, embedded as `crates/kestrel-power/samples.json`) into
that directory without overwriting files you already edited. Plugins can also be installed by copying a folder
containing `plugin.json` and its scripts into `<config>/plugins/`.

Plugins are **not** downloaded from a marketplace and there is no network installation path. Only install
plugins whose scripts you have reviewed — see [Security model](#security-model).

## Sample plugins

| Plugin | Folder | What it demonstrates |
|---|---|---|
| `sample.hello` | `plugins/samples/sample.hello/` | A `node` action (`action.mjs`) that prints a JSON summary (`name`, `kind`, `bytes`, exported permissions) for each selected path. Read-only permission (`filesystem:read`), confirm before running. |
| `sample.notes-preview` | `plugins/samples/sample.notes-preview/` | A `node` preview provider (`preview.mjs`) for `.kestrelnote` files that outputs a JSON payload with `type`, `fileName`, `lineCount` and the first 12 lines. |

Both samples read `process.argv[2]` (the selected path) and never invoke a shell. Install them from
Settings → Plugins, select a file in the browser, then press **Run** next to the action or **Test** next to
the preview provider. The captured stdout/stderr or provider output is shown under the plugin list.

## Manifest reference (`plugin.json`)

All fields are camelCase JSON. Unknown fields are ignored; omitted fields default as shown.

| Field | Type | Required | Notes |
|---|---|---|---|
| `apiVersion` | number | yes | Must be `1` (`PLUGIN_API_VERSION`). `0` or a future version is rejected with a clear error instead of being partially executed. |
| `id` | string | yes | 1–80 characters: ASCII letters, digits, `.`, `_`, `-`. Must match the folder name for actions to resolve. |
| `name` | string | yes | Display name, 1–120 characters. |
| `version` | string | yes | Plugin version, 1–40 characters (not interpreted by the host). |
| `description` | string | no | Shown in the Plugins manager. |
| `author` | string | no | Informational. |
| `permissions` | string[] | no | Subset of `filesystem:read`, `filesystem:write`, `process:spawn`, `network`, `clipboard`. Unknown tokens reject the manifest. |
| `enabled` | boolean | no (default `true`) | Toggled from the Plugins manager; disabled plugins refuse to run. |
| `actions` | Action[] | no | See below. |
| `previewProviders` | PreviewProvider[] | no | See below. |
| `columnProviders` | ColumnProvider[] | no | See below. |
| `archiveProviders` | ArchiveProvider[] | no | See below. |

Action ids must be unique within a manifest. Provider arrays currently do not enforce cross-kind id
uniqueness, but keeping ids unique is recommended.

### Actions

```json
{
  "id": "echo-info",
  "name": "Sample: Echo File Info",
  "description": "Prints a JSON summary for each selected item.",
  "runtime": "node",
  "entry": "action.mjs",
  "args": ["{path}"],
  "confirm": true,
  "readOnly": true
}
```

| Field | Type | Notes |
|---|---|---|
| `id` | string | 1–80 characters, `[A-Za-z0-9._-]`. |
| `name` | string | Display label. |
| `description` | string | Optional. |
| `runtime` | string | `node`, `python`, `pwsh`, `sh` or `executable`. |
| `entry` | string | Relative path to a file inside the plugin folder. Absolute paths, `..` and symlink escapes are rejected. |
| `args` | string[] | Up to 64 argument templates (see [Placeholders](#argument-placeholders)). No NUL bytes. |
| `confirm` | boolean | Default `true`; the UI surfaces confirmation guidance (the sample asks before running). `readOnly` defaults to `false` and is advisory metadata for the manager. |

### Providers

```json
{
  "id": "notes",
  "name": "Note preview",
  "extensions": [".kestrelnote"],
  "runtime": "node",
  "entry": "preview.mjs",
  "args": ["{path}"]
}
```

| Kind | Array key | Extra validation | Invocation command |
|---|---|---|---|
| Preview | `previewProviders` | `extensions` must be non-empty and each entry must start with `.` and contain no path separators (for example `.kestrelnote`). | `run_plugin_provider(pluginId, "preview", providerId, paths)` |
| Column | `columnProviders` | `id`, `name`, `runtime`, `entry`, `args`. | `run_plugin_provider(pluginId, "column", providerId, paths)` |
| Archive | `archiveProviders` | `extensions` must be non-empty (same rules as preview). | `run_plugin_provider(pluginId, "archive", providerId, paths)` |

A provider's stdout becomes `PluginProviderResult.output` (trimmed, one invocation per selected path joined
with newlines). The desktop UI parses these response shapes and falls back to plain-text rendering:

- **Preview:** JSON `{ "title"?: string, "preview" | "text" | "content"?: string }`; other JSON or raw text is shown as text.
- **Column:** JSON `{ "value" | "text" | "label" | "result" | "summary"?: string | number }`; raw text is shown trimmed.
- **Archive:** JSON array of `{ "name": string, "isDir"?: boolean, "size"?: number }` or `{ "entries": [...] }`; raw text is shown when no entries parse.

See [Current desktop integration](#current-desktop-integration) for where each provider is surfaced.

## Runtimes and process execution

Supported `runtime` values are resolved to an argv array — no shell is involved at any point:

| Runtime | Program resolution | Arguments passed to the process |
|---|---|---|
| `node` | `node` on `PATH` | `[resolved-entry, ...expanded-args]` |
| `python` | `python3` then `python` on `PATH` | `[resolved-entry, ...expanded-args]` |
| `pwsh` | `pwsh`, `powershell` or `pwsh.exe`; Windows PowerShell adds `-NoProfile -ExecutionPolicy Bypass` | `[-File, resolved-entry, ...expanded-args]` |
| `sh` | `sh` on `PATH` | `[resolved-entry, ...expanded-args]` |
| `executable` | the resolved entry file itself | `[...expanded-args]` |

When a runtime program is missing, the command fails with an `UNSUPPORTED`/typed error explaining which
program was not found.

Process rules:

- The resolved entry is canonicalized and must stay inside the plugin folder; symlinks that escape or a
  missing entry mark the plugin invalid in the catalog.
- Working directory is the plugin folder.
- `stdin` is closed (`null`). `stdout`/`stderr` are captured up to **64 KiB each** per invocation.
- Default timeout is **15 s** (`DEFAULT_TIMEOUT_MS`); the typed command accepts an optional timeout clamped to
  100 ms–120 s. Timed-out processes are killed and reported with `timedOut: true`, `success: false`.
- At most **256 selected paths** are allowed per run.
- `KESTREL_PLUGIN_ID`, `KESTREL_PLUGIN_DIR` and `KESTREL_PLUGIN_PERMISSIONS` (comma-separated) are set for
  the child process.

### Argument placeholders

Each entry in `args` is expanded as a plain argv element (spaces, quotes and newlines stay within one
argument — there is no shell parsing):

| Token | Replaced with |
|---|---|
| `{path}` | Current selected absolute path. |
| `{paths}` | When used as the whole argument (trimmed equals `{paths}`), expands to every selected path — one process total. |
| `{name}` | Base file name of the current path. |
| `{dir}` | Parent directory of the current path. |
| `{pluginDir}` | Absolute plugin folder path. |

If **any** template contains `{path}`, the action/provider runs once per selected path with that path bound.
Otherwise it runs once using the first selected path (and `{paths}` still expands to every selection). For
provider kinds the per-path behavior is the same.

## Current desktop integration

- Settings → **Plugins** lists every plugin with validity, declared permissions, enable switch, Remove,
  **Run** buttons for actions, and **Test** buttons for preview, column and archive providers. Target paths
  come from the active tab's selection (or its active item when nothing is selected).
- **Item context menus → Plugin actions:** enabled plugins contribute their actions to a dedicated submenu
  and to the Quick Look actions panel. Actions with `confirm: true` (the default) open a confirmation dialog
  listing plugin/permissions/targets before spawning. Results/errors are surfaced as explicit action toasts.
- **Preview providers:** a matching enabled preview provider renders in Quick Look and the Preview pane by
  extension (sample `.kestrelnote`), replacing the generic fallback; errors fall back to a typed error card.
- **Column providers:** enabled column providers appear as toggleable Details-view columns (default visible)
  and resolve lazily per visible row with a per-session cache.
- **Archive providers:** files matching an enabled archive provider extension expose **Browse with …** in the
  context menu (opening a read-only archive dialog) and render in Quick Look/Preview with an entry table.
  Built-in ZIP/7z/TAR extraction and compression remain unchanged.
- **Enablement:** providers/actions only run for valid plugins with `enabled: true`; disabling/removing a
  plugin in Settings immediately refreshes the shared catalog and clears provider caches.
- The palette exposes a `registerPaletteCommand` seam (`apps/desktop/src/lib/palette.ts`) so plugins or future
  features can contribute commands without modifying the palette component.
- **Remaining limits:** plugins still execute as the current user with advisory permissions (no OS sandbox);
  installable third-party icon packs and API v2 sandboxing remain parked in `KESTREL-PLAN.md` item 14.10.

## Permission and capability model

Declared permissions are shown in the manager before you run anything and are passed to the child in
`KESTREL_PLUGIN_PERMISSIONS`:

- `filesystem:read` — the plugin intends to read selected files/folders.
- `filesystem:write` — the plugin intends to create/modify files.
- `process:spawn` — the plugin intends to launch other processes.
- `network` — the plugin intends to use the network.
- `clipboard` — the plugin intends to read/write the clipboard.

## Security model

- **Out-of-process by construction:** each invocation is a fresh child process with an argv array. The host
  never concatenates a shell command, and plugin manifests cannot specify a shell string.
- **Confinement at resolution time:** `entry` must be relative and the canonical entry must remain inside the
  plugin folder; `remove_plugin` also canonicalizes and refuses to delete outside `<config>/plugins`.
- **Bounded execution:** per-invocation timeout, 64 KiB stdout/stderr caps, at most 256 items per run and an
  overall process kill on timeout.
- **Permissions are advisory, not an OS sandbox:** Kestrel does not ship a container/VM sandbox for plugins.
  A plugin process runs with your user account's normal rights. The permission list is a disclosed capability
  contract for the UI/child script and should not be treated as kernel-enforced isolation. Only install
  plugins you trust. Future API versions may add an opt-in sandboxed runtime without breaking v1 manifests.

## Versioning

- The host advertises `apiVersion: 1` (`PluginCatalog.apiVersion`).
- Manifests declaring `apiVersion > 1` are rejected as invalid rather than run with unknown semantics.
- New optional manifest fields and new provider metadata can be added within v1 because parsing uses
  defaults for omitted fields; removing fields, changing placeholder semantics, or adding new runtimes or
  permission tokens that alter trust decisions requires a new API version.
- There is no auto-update or remote registry in v1.

## Manual test checklist

1. Settings → Plugins → **Install sample plugins**; verify `sample.hello` and `sample.notes-preview` appear.
2. Select a file, run `Sample: Echo File Info`; stdout matches the file name/size and declared permissions.
3. Select a `.kestrelnote` file, press **Test** on the note preview provider; output contains JSON with `type` and
   `lineCount`.
4. Disable a plugin; Run/Test become disabled and direct invocation returns an error.
5. Remove a plugin; it disappears from the catalog and its folder is gone.
6. Add a manifest with an unknown permission or `../escape.mjs` entry; the manager shows it invalid with a
   clear error and refuses to run it.
