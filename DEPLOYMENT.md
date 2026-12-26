# SyncLingo deployment

SyncLingo requires Node.js 20.12 or newer. The application serves plain HTTP and
is intended to run behind a trusted HTTPS reverse proxy. TLS certificates and
public HTTPS termination belong at the proxy or hosting platform.

## Production checklist

1. Install production dependencies with `npm ci --omit=dev`.
2. Set `HOST=127.0.0.1` when the reverse proxy runs on the same machine.
3. Set `PUBLIC_ADDON_BASE_URL` to the public HTTPS origin, without a trailing
   slash.
4. Set `REQUIRE_HTTPS=true`.
5. Preserve the generated key in persistent storage at
   `cache/.translation-url-secret`, or supply `TRANSLATION_URL_SECRET` from at
   least 32 cryptographically random bytes through the platform's secret
   manager. Back it up: changing it makes settings, configurations and signed
   translation URLs unusable. Do not publish or rotate it through the admin UI.
6. Keep `TRUST_PROXY=loopback` for a same-host proxy. Configure an explicit
   trusted proxy range when the proxy is on another network. Do not use
   `TRUST_PROXY=true` on an internet-facing Node process.
7. Mount the `cache` and configuration directory on persistent storage, but do
   not include them in source releases or container images.
8. Back up encrypted configurations together with the external signing secret.
9. Monitor HTTP 429/5xx responses, disk use, provider failures and translation
   latency.

Example Caddy configuration:

```caddyfile
synclingo.example.com {
    reverse_proxy 127.0.0.1:7000
}
```

The proxy must preserve `Host` and `X-Forwarded-Proto`. Caddy does this by
default. SyncLingo emits HSTS on requests recognized as HTTPS.

## Admin setup

On first start without an admin account, SyncLingo writes a one-time setup link
to its log (`journalctl -u synclingo`, `docker logs`, or the terminal). Open it
over HTTPS, or on the server itself, within 60 minutes and choose the admin
password. Without that link, remote setup is refused, including through a
localhost reverse proxy or tunnel; only someone who can read the server log can
claim the first account. The code is in the URL fragment (after `#`), so
browsers never send it to the proxy or server logs. The server stores only a
hash of it, and it works once.

For a new link, or to replace a forgotten password, run `npm run admin:reset`
on the server. With the provided systemd unit, run it as root
(`cd /opt/synclingo && sudo npm run admin:reset`). It reads
`/etc/synclingo/synclingo.env` automatically, uses the same storage as the
service, and gives the files it writes to the service account. Pass
`-- --env-file /path/to/file` for another settings file. SyncLingo can keep
running: the new password applies immediately and older admin sessions are
signed out. `npm run admin:password` does the same with a password typed in the
terminal. The localhost admin route remains available when `REQUIRE_HTTPS=true`.

Server settings saved in the admin page are encrypted in
`cache/.server-settings.enc`. Runtime settings apply immediately; hosting
fields marked **Restart** are applied after a restart. Explicit environment or
`.env` values take priority and are marked as locked. By default remote admin
requires HTTPS, a password and a session cookie. To lock the admin page to the
server itself, set `ADMIN_LOCAL_ONLY=true`; the one-time links then work only
through the `127.0.0.1` address, for example over an SSH tunnel. Only trust the actual proxy: the admin
route relies on Express's trusted-proxy configuration for HTTPS/client-IP checks.

Shared provider credentials are resolved internally and are not exposed in
user configurations. This includes an optional `GEMINI_API_KEY`, which lets
users translate without entering a personal key. Users can override shared
credentials from the public configuration page. The admin backup covers
encrypted private configurations only; use filesystem backups for complete
migration, and preserve the original encryption secret.

Admin sessions and request limits are process-local. Run a single process or
configure sticky routing and shared protections at the proxy for multiple
instances. The diagnostics activity list is intentionally limited to admin
events without credentials; detailed application logs remain in the console.

## Testing from a home server

A small home server with a static public IP is suitable for a limited real-world
test. Point a domain or subdomain at the public IP, terminate HTTPS with a
reverse proxy such as Caddy, and proxy only that hostname to
`127.0.0.1:7000`. Forward public TCP ports 80 and 443 to the reverse proxy if
certificate issuance requires them; do not expose port 7000 directly to the
internet.

If Home Assistant uses the same machine, keep both applications isolated as
separate services or containers and route them through different hostnames.
Use persistent storage for SyncLingo's `cache` directory, keep its secrets out
of the project and container image, and begin with access limited to a few
known testers. A static IP makes routing stable but does not itself provide
HTTPS, authentication, isolation, backups or firewall protection.

## Limits and retention

Defaults are intentionally generous for a single small public instance:

- 20 configuration mutations per IP per hour.
- 30 Gemini key tests per IP per hour.
- 240 subtitle searches per IP/configuration per 10 minutes.
- 120 translation-file requests per IP per 10 minutes.
- 20 server-Gemini translation jobs per IP per 10 minutes.
- 30 server-Gemini translation jobs per configuration per 10 minutes.
- 2 concurrent server-Gemini translations.
- 500,000 estimated shared-Gemini input tokens per server per UTC day.
- 100,000 estimated shared-Gemini input tokens per configuration per UTC day.
- 5,000 saved configurations using at most 64 MB in total.
- Configurations expire after 365 days without use.
- Completed translations expire after 30 days without use.
- Translation cache size is capped at 2 GB; least-recently-used files are
  removed first when the limit is exceeded.
- Incomplete translation progress expires after at most 24 hours.
- Hash-verified release metadata expires after 180 days and is limited to
  10,000 entries.

The admin diagnostics page can also remove unfinished translation progress
immediately. Active translation jobs and completed subtitle files are protected.

All values can be changed with the variables documented in `.env.example`.
Rate limits are held in process memory and therefore apply per process. A
multi-instance deployment needs shared rate limiting at the reverse proxy or a
shared store.

The two daily token limits use a conservative estimate from subtitle text and
cue formatting. Set either daily limit to `0` to disable that particular
budget. These Gemini protections apply only when the server's shared Gemini
key is being used; a user's personal key is not charged against the server
owner's shared budget.

## Health and shutdown

`GET /health` remains available to local health checks even when HTTPS is
required for public routes. Use a process manager that restarts Node after an
unexpected exit and gives active requests time to finish during deployment.
