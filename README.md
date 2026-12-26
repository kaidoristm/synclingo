# SyncLingo

SyncLingo finds subtitles for a selected Stremio video release and translates
them into the user's chosen language with Gemini, preserving source timings.
SRT is the default output. Matching improves the chance of synchronization;
it cannot guarantee sync when providers do not have a suitable source.

> **Try it:** a public test instance runs at
> **https://synclingo.otabyte.com/configure**. It is best effort and may be
> slow, limited or reset at any time. You need your own Gemini key (free from
> Google AI Studio). For better matching, add your own free SubDL or SubSource
> key on the same page. For regular use, please host your own copy.

![SyncLingo configuration page: choose the target language and install a private addon in Stremio](docs/screenshots/configure.png)

<table>
  <tr>
    <td width="66%"><img src="docs/screenshots/configure-translation.png" alt="Translation AI settings: a shared Gemini key provided by the server and the model fallback order"></td>
    <td width="34%"><img src="docs/screenshots/configure-mobile.png" alt="The configuration page on a phone"></td>
  </tr>
  <tr>
    <td>Translation settings, with a Gemini key shared by the server</td>
    <td>On a phone</td>
  </tr>
</table>

![SyncLingo server administration: status overview and hosting settings](docs/screenshots/admin.png)

## Run locally

Install a supported Node.js LTS release (Node.js 20.12 or newer is required),
download the source, and open a terminal in the project directory:

```sh
npm ci
npm start
```

In Windows PowerShell, use `npm.cmd` instead of `npm` if execution policy blocks
the npm PowerShell script.

## Open the admin page

On first start, SyncLingo prints a one-time setup link in its log:

```text
No admin account yet. Create it within 60 minutes by opening:
  https://synclingo.example.com/admin#code=…
  http://127.0.0.1:7000/admin#code=…  (on this machine)
```

Open either link and choose an admin password with at least 12 characters.
On a service, read the log with `journalctl -u synclingo` (systemd) or
`docker logs <container>`. A remote browser needs HTTPS. The link works once and
expires after 60 minutes; run `npm run admin:reset` on the server for a new one.
Opening **http://127.0.0.1:7000/admin** directly on the server also works
without a link.

After setup, sign in at `/admin` with the password. **Forgot it?** Run
`npm run admin:reset` on the server and open the one-time link it prints to
choose a new password. SyncLingo can keep running; other admin sessions are
signed out. With the provided systemd unit, run it as root so it can read
`/etc/synclingo/synclingo.env`:

```sh
cd /opt/synclingo && sudo npm run admin:reset
```

Both admin commands read that file automatically. For a settings file
elsewhere, add `-- --env-file /path/to/file`.

The admin page lets the owner set hosting URLs, default translation settings,
shared Gemini/subtitle-provider keys, storage retention and request limits. It
also shows health/storage information, checks OpenSubtitles connections and
handles encrypted configuration backups. Runtime settings apply immediately;
hosting fields marked **Restart** take effect after a manual restart. Existing
private installations keep their saved translation choices; defaults apply to
newly created installations.

When a shared provider key is configured, the user configuration page shows
that the provider is supplied by the server. Users can enable **Use my own key**
to override it. The public options response exposes only provider availability,
never the shared credential itself.

Open **http://127.0.0.1:7000/configure**, select a language, optionally enter your
Gemini key, save, and install the private manifest in Stremio. Normal users do
not need the admin password. If the server has a shared Gemini key, users can
use the service without entering a personal key; they can still enable **Use my
own key** to override it.

## Use from a TV or another device

Keep SyncLingo running on the host and expose it through HTTPS with a reverse
proxy or Cloudflare Tunnel. Open `/configure` using the HTTPS address and install
that configuration in Stremio. A temporary tunnel can change its URL; when it
does, create/install a configuration using the new address. See
[DEPLOYMENT.md](DEPLOYMENT.md) for permanent hosting and proxy settings.

The admin page accepts direct localhost HTTP or authenticated remote HTTPS.
Enable **Allow admin access only on localhost** for a server where the owner
does not need remote administration. HTTPS certificates and router/proxy setup
are managed outside SyncLingo.

## Settings and storage

No `.env` is necessary for the local first run. For advanced deployment,
[.env.example](.env.example) lists environment settings. `.env` loads on startup;
OS/process-manager environment values take priority, followed by `.env`, then
admin-saved settings. Environment-managed fields are locked in the admin page.

Server settings are encrypted in `cache/.server-settings.enc`. The admin
password is stored as a salted scrypt hash in `cache/.admin-account.json`.
Private addon configurations are encrypted under `cache/configurations`.
The key is generated in `cache/.translation-url-secret` unless an external
`TRANSLATION_URL_SECRET` is supplied. Existing keys/configurations are retained.
`CACHE_DIRECTORY` and `CONFIGURATION_DIRECTORY` can relocate storage at startup;
copy the existing storage and preserve its key before changing paths.

Back up the whole cache, any separately located configuration directory, and
any externally supplied encryption secret. The admin download backs up private
configurations only, and can be restored only with the same key. Restore keeps
existing installations and adds missing ones. Large installations should use
filesystem backups. Retention cleanup removes expired/excess data and cannot be
undone without a backup. The admin page also provides a separate action to
remove unfinished translation progress immediately while protecting active jobs
and completed subtitles.

To recover a forgotten admin password, use `npm run admin:reset` as described
above. To type a new password in the server terminal instead, run
`npm run admin:password`; the running server picks it up and signs out other
admin sessions. Admin sessions expire after 30 minutes idle or two hours total and are revoked
on restart. Authentication is rate limited and protected against cross-site
requests. Admin activity contains no API keys or private configuration URLs;
translation logs remain in the console.

## Development and distribution

```sh
npm test
```

Publish source files, the `public` and `test` directories, package lockfiles,
and documentation. Do not publish `cache`, `node_modules`, `.env`, logs, HAR
files or private browser conversations. [.gitignore](.gitignore) excludes local
data. Container/hosting platforms must persist the cache rather than baking
it into an image. [README.txt](README.txt) contains detailed matching/translation
notes; [PRIVACY.md](PRIVACY.md) describes user data handling.

Available under the [MIT License](LICENSE).

SyncLingo was designed, directed and tested by its maintainer, with
implementation developed collaboratively using OpenAI Codex and Claude Code.

Optional support: [Ko-fi](https://ko-fi.com/kaidor).
