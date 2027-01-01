# Trestl Desktop

Trestl Desktop runs the existing workspace in a native Tauri v2 window on macOS,
Windows, and Linux. The application includes its runtime, frontend, and PGlite
embedded PostgreSQL database. End users do not need Node.js, Docker, PostgreSQL,
or a web server. Core project, task, roadmap, and canvas features work offline;
remote repository and documentation integrations still need a connection.

## Install and get started

The desktop app and bundled server use **v0.8.2**, matching the web app and CLI.
Download the installer for your computer from the
[latest release](https://github.com/saynain/trestl/releases/latest). Desktop
installers start with v0.8.2:

| Platform      | Architecture                             | Installer                      |
| ------------- | ---------------------------------------- | ------------------------------ |
| macOS 12+     | Apple Silicon and Intel, separate builds | `.dmg` containing `Trestl.app` |
| Windows 10/11 | x64                                      | NSIS `.exe` or `.msi`          |
| Linux         | x64                                      | `.AppImage`, `.deb`, `.rpm`    |

The installers are not signed by Apple or Microsoft yet, so the system stops the app
the first time:

- **macOS:** move Trestl to Applications and open it. macOS says it could not verify the
  app. Choose **Done**, open **System Settings → Privacy & Security**, and choose
  **Open Anyway** next to Trestl.
- **Windows:** if SmartScreen appears, choose **More info → Run anyway**.
- **Linux:** make the AppImage executable, or install the package, for example with
  `sudo apt install ./trestl-desktop-<version>-x86_64-unknown-linux-gnu.deb`.

To check a download first, compare it with `desktop-SHA256SUMS` from the same release;
see [checksums](#verify-a-download).

Windows installers include an offline WebView2 installer. Linux packages use the
system WebKitGTK 4.1 runtime. AppImages may need FUSE or the distribution's
AppImage extraction option. The app checks for updates in the background. You can also choose
**Check for Updates…**, in the **Trestl** menu on macOS and in the account menu at the bottom
of the sidebar on Windows and Linux. Download an update, then choose **Install and Restart**
when you are ready. Linux `.deb` and `.rpm` users update through their package
manager or download the newer package; AppImage installations update in the app.

Open the application and create your local administrator account. Choose an
empty workspace or the example projects. This account belongs to this desktop
installation. It does not require a Trestl cloud account. Desktop installations
use local accounts; organization OIDC/Google/proxy sign-in belongs to the hosted
web version.

Choose **Open Data Folder** in the same menu to find your data. Standard
editing shortcuts, window size/position restoration, external links in your
browser, and native download dialogs are supported. Closing the application
also stops the local database process. Launching a second copy focuses the
existing window.

The workspace fills the whole window, without a separate title bar. macOS keeps its
traffic lights and menu bar. On Windows and most Linux desktops Trestl draws the
minimize, maximize and close buttons itself. Tiling window managers such as Hyprland,
Sway and i3 place and close windows themselves, so no buttons are drawn there. The
window opens at once in the theme you last used and shows your workspace as soon as
the local service is ready.

## Connect the CLI and agents

Coding agents, the CLI and scripts on this computer can use your desktop workspace
while Trestl is open. Install the [Trestl CLI](https://trestl.dev/docs/integrations/cli/)
(Node.js 22.9+), then sign in:

```sh
trestl login --desktop --profile desktop
```

The Trestl window comes forward and asks for the code your terminal shows. Type it, check
the request, and click **Approve CLI access**. The window never fills in the code itself, so
a program you did not start cannot be approved with one click; the name it shows is the one
the program asking chose. Then add Trestl to your agent as an MCP server:

```sh
claude mcp add trestl -- trestl mcp --profile desktop
codex mcp add trestl -- trestl mcp --profile desktop
```

Agents can then find ready work, claim it, hand it off for review and update items,
as you. **Connect** (the plug button at the bottom of the sidebar) shows these commands
for each app. See [Trestl for AI clients](mcp.md).

Clients without the CLI can use the local API at `http://127.0.0.1:<port>/api/v1` and
MCP at `http://127.0.0.1:<port>/mcp`, with a personal API token from
**Account settings → API tokens** sent as `Authorization: Bearer <token>`. The Raycast
extension accepts the same URL and token. The port is in the `port` file in the data
folder. It stays the same across restarts unless another program has taken it; CLI
desktop profiles follow it automatically, while other clients need the new address.

Local access works only on this computer and only while Trestl is open. Tokens follow
your account's permissions. Revoke one in **Account settings → API tokens**; `trestl
logout` only removes the CLI's saved copy.

## Updates

The footer of the **Check for Updates…** window shows the installed version, even when
the release feed is unavailable. On macOS, **Trestl → About Trestl** shows it too.

Updates need a release with an update feed, `latest.json`. If the latest release has
none, **Check for Updates…** opens the downloads on GitHub instead: quit Trestl and
install the newer version over the old one. Your data stays in the data folder.
Test builds from workflow runs trust a key of their own, so install releases over them
by hand. Development builds can share a version number:
replacing a local `0.8.2` build with a newer `0.8.2` build requires a manual
installation because the updater only offers higher versions.

Trestl checks once after startup and every six hours while open. Checks that find
no update or cannot reach GitHub stay quiet. A newly available version opens a
small update window without taking keyboard focus. **Check for Updates…** always
lets you check manually.

The update window shows the new version, release notes, download progress, and
**Install and Restart**. Downloads are verified against the public key shipped
with the app. Downloading does not interrupt your work. Before installation,
save and close open forms or editors; the app flushes canvas autosaves, waits for
pending API writes, and requires the database process to exit successfully. A
save failure or shutdown timeout stops installation. Local data and the persistent
encryption key remain in the app-data folder, outside the replaced application.

Updates work for macOS, Windows NSIS/MSI (preserving the installed package type),
and Linux AppImage. Linux `.deb`/`.rpm` installations show a link to downloads
instead of replacing files managed by the package manager. Updater downloads use
public GitHub Releases; a private repository's downloads will not work without
GitHub authentication, and no GitHub credential is bundled into the app.

Before publishing, rehearse an update with two separately versioned test builds
using the same dedicated test bundle identifier and signing key. Use a separate
app-data folder and a test feed configured only in a disposable source copy;
keep the production GitHub endpoint and download restrictions unchanged.
Create a task in the older build, check for updates, download, install, and
verify the automatic restart reports the newer version with the task and
`app-secret` preserved. Also verify a modified download is rejected and an
unsaved draft prevents installation. Repeat the check after upgrading to ensure
the same version is not offered again. Local feed testing does not replace
testing the published installers and public GitHub downloads on each platform.

## Local data and backups

| System  | Data folder                                            |
| ------- | ------------------------------------------------------ |
| macOS   | `~/Library/Application Support/app.trestl.desktop/`    |
| Windows | `%APPDATA%\app.trestl.desktop\`                        |
| Linux   | `${XDG_DATA_HOME:-~/.local/share}/app.trestl.desktop/` |

The folder contains `database/`, `app-secret`, `port`, and `desktop.log`.
`desktop.lock` exists while the database is running. The persistent `app-secret`
encrypts integration credentials: back it up together with the database. The
webview also retains account cookies and appearance preferences in its own
operating-system storage. The desktop database is separate from development
`.data/` and all hosted installations.

For a full backup, **quit Trestl**, wait for it to stop, and copy the entire data
folder to a safe location. To restore, quit Trestl and replace the data folder
with that backup. Preserve the original before replacing anything. Do not copy
a live database or run an older version against data migrated by a newer one.
Uninstalling the application is not a request to erase your workspace.

For selective transfer between desktop and web installations, use
[project export/import](project-transfer.md). The administration JSON export is
an inspection/export format, not a full database restore.

## Build from source

Install Node.js 22.23.4+, pnpm 10.7.1, stable Rust, and the
[Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/).
macOS requires Xcode command-line tools, Windows requires MSVC C++ build tools,
and Linux requires WebKitGTK 4.1 and GTK development libraries (see the workflow).

```sh
pnpm install --frozen-lockfile
pnpm desktop:dev
```

`desktop:dev` builds the desktop frontend and starts the native shell. Rust changes
reload through Tauri; restart the command after frontend/server changes to rebuild
the packaged resources. Use `pnpm dev` for the regular web hot-reload workflow.

```sh
pnpm typecheck
pnpm test:desktop
pnpm desktop:prepare
pnpm test:desktop-package
pnpm desktop:build
```

Build on each target OS and architecture; the preparation script deliberately
rejects a mismatched runtime target. It downloads official Node.js 22.23.4,
checks its SHA-256 against Node's published checksum manifest, and caches it in
`node_modules/.cache/trestl-desktop/`. A first build needs network access;
installed applications do not. Generated runtime/resources live in ignored
`src-tauri/binaries/` and `src-tauri/resources/`. Tauri emits installers under
`src-tauri/target/release/bundle/` (or the target triple's release directory).

## Release v0.8.2

Merge the tested release into `main` before tagging. The app, CLI, and desktop
share one version and release tag, which must point to a commit already in
main's history.

Before tagging, run `pnpm desktop:version`. The root package, CLI package,
Tauri config, Cargo manifest, and Cargo lockfile must all say `0.8.2`. The workflow
also checks the tag equals `v0.8.2`. Desktop installer releases currently use
stable `major.minor.patch` versions; use manual workflow artifacts for candidates.

Pushing the `v0.8.2` tag starts the image, CLI, and desktop workflows. Desktop
publication waits for the reusable application/container/Raycast CI and all four
native build jobs (Apple Silicon, Intel Mac, Windows x64, Linux x64). Each native
runner tests the bundled service, including first setup, writing a project and
task, restart persistence, origin isolation, and parent-process shutdown. macOS
also tests the runtime inside the finished `.app`; Windows extracts the MSI and
tests its shipped runtime and resources. Each runner then installs the finished
package as a user would, opens the app, and fails unless its window loads the
workspace: the `.dmg` on both Macs, the NSIS setup on Windows, and the `.deb` and
`.AppImage` on Linux. Screenshots are kept as `desktop-window-<target>` workflow
artifacts. When Windows signing is configured, release builds also verify the
signatures of that extracted application and runtime.

The seven installers are named
`trestl-desktop-0.8.2-<target-triple>.<extension>`. The publishing job validates the
complete set, calculates SHA-256 checksums, and attaches the files to the shared
GitHub Release. With the updater key it also verifies the updater signatures, with
the same Minisign verifier used by Tauri, and uploads `latest.json` last, after every
referenced artifact. The feed includes separate Windows MSI and NSIS entries and both
Mac architectures. `desktop-SHA256SUMS` is separate from the CLI's `SHA256SUMS`.
The CLI and desktop jobs can finish in either order without racing release
creation. Installers are never silently overwritten. For a partial upload, inspect
existing assets before retrying; do not move published tags or replace downloads
with a different build under the same version.

### Verify a download

Put the installer and `desktop-SHA256SUMS` in the same folder. On Linux, run
`sha256sum --ignore-missing -c desktop-SHA256SUMS`. On macOS, compare
`shasum -a 256 <installer>` with its line in the file. On Windows, compare
`Get-FileHash .\trestl-desktop-0.8.2-x86_64-pc-windows-msvc.exe -Algorithm SHA256`
with the matching line in the checksum file.

## Signing setup

Signing is optional, and each kind is separate. Without the Apple settings the macOS
apps get an ad-hoc signature: it identifies nobody, but it seals the app, so macOS
offers **Open Anyway** instead of calling the app damaged. Without the Azure settings
the Windows installers are unsigned. Without the [updater key](#updater-signing-key)
the release has no update feed. The workflow summary of a release says which of these
apply. Settings that are only partly filled in, or invalid, fail the build.

Configure these repository secrets to sign the installers:

| Secret                       | Purpose                                               |
| ---------------------------- | ----------------------------------------------------- |
| `APPLE_CERTIFICATE`          | Base64-encoded Developer ID Application `.p12`        |
| `APPLE_CERTIFICATE_PASSWORD` | Password for the exported certificate                 |
| `APPLE_SIGNING_IDENTITY`     | Full `Developer ID Application: …` identity           |
| `APPLE_ID`                   | Apple account email for notarization                  |
| `APPLE_PASSWORD`             | Apple app-specific password, not the account password |
| `APPLE_TEAM_ID`              | Apple Developer team ID                               |
| `AZURE_CLIENT_ID`            | Windows signing service principal client ID           |
| `AZURE_CLIENT_SECRET`        | Service principal credential                          |
| `AZURE_TENANT_ID`            | Azure directory ID                                    |

For Windows, configure an Azure Artifact Signing account and certificate profile,
grant the service principal signing access, and set these repository variables:
`AZURE_SIGNING_ENDPOINT` (for example `https://wus2.codesigning.azure.net`),
`AZURE_SIGNING_ACCOUNT`, and `AZURE_SIGNING_PROFILE`. The workflow installs a
pinned `artifact-signing-cli` and uses Tauri's custom signing hook to sign the
application and both installers. It verifies Authenticode before uploading.
See [Tauri's Windows signing guide](https://v2.tauri.app/distribute/sign/windows/).
A valid signature does not guarantee immediate SmartScreen reputation.

Tauri imports the Apple certificate, signs the application and Node sidecar with
the included hardened-runtime/JIT entitlements, notarizes, and staples the app.
The workflow independently verifies code signatures, the notarization ticket,
and Gatekeeper assessment. See
[Tauri's macOS signing guide](https://v2.tauri.app/distribute/sign/macos/).
Credentials are never committed to the repository and signing runs only on
trusted version tags, not pull requests.

New signing settings apply from the next version. Do not move a tag or replace the
installers of a published release, and do not generate a new updater key.

## Updater signing key

Updater signatures are separate from Apple/Windows code signing. The public key
is committed in `src-tauri/updater.pub` and `tauri.conf.json`; the native updater
and bundler must use the same key. The release workflow needs the private half in
the repository secret `TAURI_SIGNING_PRIVATE_KEY`, and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if the key is password-protected. PR, branch and
manual builds cannot read it. They sign with a throwaway key made in the job, which
rehearses the release steps and produces nothing that an installed release accepts.

The key was replaced in v0.8.2, the first release with desktop installers, because the
private half of the earlier one was lost. Nobody had installed a release that trusted it.

Keep a secure backup of the private key. **Do not generate a replacement key for
each release.** Installed apps trust the public key they shipped with. Losing or
replacing its private key breaks the update path for those users unless a key
migration is shipped first. Never commit the private key or place it in an app
bundle, log, release asset, or public environment variable.

For a local signed updater build, point `TAURI_SIGNING_PRIVATE_KEY` to the private
key file, set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (an empty string for an
unprotected key to prevent an interactive prompt), run
`node scripts/desktop-release.mjs configure-updater`, then build
with `--config src-tauri/updater.release.json`. The generated override enables
`createUpdaterArtifacts`; ordinary local builds leave it disabled. Release CI
collects `.app.tar.gz` archives for macOS and signatures for those archives, both
Windows installers, and the Linux AppImage. It verifies all five signatures
before publishing any update manifest.

## Platform acceptance checks

Before publishing each platform's installers, validate installation, first-run
setup, restart persistence, import/export (including cancellation of the save
dialog), canvas editing/export, external links, second-launch focus, offline
operation, quit, and upgrade with a copied database. CI installs each package and
opens the workspace in its window, but does not click through it, and does not
install the `.msi` or `.rpm`.

To run the same launch check on a Linux build, with a throwaway data folder:

```sh
node scripts/test-desktop-launch.mjs src-tauri/target/release/trestl-desktop window.png
```

On macOS and Windows it runs only in CI, because there the app would open your own data folder.

## Architecture and troubleshooting

Rust owns the native window and bundled Node process. Node starts the same
Fastify application and PGlite database used by the web version, listens only on
`127.0.0.1`, and announces readiness over a private pipe. A random one-use launch
credential establishes an HttpOnly session cookie before assets or API endpoints
are accessible. Requests validate Host and Origin. Only the exact local origin
receives permission to drag, minimize, maximize or close its own window, remember its
theme for the next start, open the data folder, and open the update window; the
webview receives no native filesystem or shell IPC capabilities. Its only additional
update permission is to acknowledge save readiness. Update installation commands are
restricted to the separate bundled update window, whose navigation is locked to
local app content. Arbitrary web pages cannot use the local
API.

Local tools (the CLI, MCP clients and scripts) reach only the token-authenticated API
(`/api/v1`, including MCP) and the CLI sign-in endpoints, on the loopback host, without
the window's cookie. Every API request needs a valid personal API token. Requests with a
browser `Origin` or `Sec-Fetch-Site` header are refused, and the service grants no CORS,
so a web page cannot act as a local tool. A CLI sign-in is approved only in the app
window: the service asks the native shell, over the same private pipe, to bring the
window forward with the request. Other accounts on a shared computer can reach the
loopback port, but nothing on it without a token. The CLI sends a desktop profile's token
only to the port recorded by the running service, never to a stale one.

The service reuses its last local port to preserve webview preferences, or chooses
a free one if it is occupied. A changed port can reset appearance/view preferences
but does not affect database contents. The shell passes only OS runtime variables,
and the service ignores inherited database and authentication configuration.

Quit requests a database flush and waits up to 15 seconds before forcing an
unresponsive process to exit. The stdin pipe closing also triggers a graceful
shutdown if the native shell crashes. A per-database lock prevents concurrent
writers; stale locks are recovered only when their process no longer exists.
If startup fails or the service stops, the window says so, shows the last line of
`desktop.log`, and offers to open the data folder that contains the full log. Do not delete a lock
while a Trestl/trestl-node process is still running. Retain backups before trying
to repair a damaged database or secret file.
