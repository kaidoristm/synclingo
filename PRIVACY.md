# SyncLingo privacy information

## Server administration

The optional admin account uses a salted scrypt password hash. Admin sessions
use HttpOnly cookies, expire after 30 idle minutes or two hours total, and are
held in server memory. First setup and password resets require a direct
localhost connection or a one-time link from the server log or terminal, which
expires after 60 minutes and is stored only as a hash; remote administration
requires HTTPS. Server preferences and shared
provider credentials are stored encrypted under the same persistent server key
used for private configurations. Shared provider keys are resolved internally
and are not returned in users' private configuration forms.

The admin activity list holds up to 100 generic admin events in memory. It does
not contain passwords, API keys or private configuration tokens. The browser
configuration backup is encrypted and needs the original server key to restore;
it excludes translated subtitles and server settings. Full backups should keep
the cache and any external secret/configuration directory together. Retention
cleanup in the admin page applies the active server limits and deletes expired
or excess data.

This document describes the default server behavior. A public operator must
publish its own contact details, hosting location, retention choices and any
changes to these defaults before accepting users.

## Data processed

SyncLingo may process and store:

- The target language and matching preferences selected by the user.
- User-supplied Gemini and optional subtitle-provider credentials.
- Stremio media identifiers, stream filenames, video sizes and video hashes.
- Downloaded source subtitles and generated translated subtitle files.
- Release-matching metadata used to improve later source selection.
- Network metadata normally available to a web server, including IP address,
  request time and user agent. Default application logs do not intentionally
  print API keys.

## Why it is processed

The data is used only to discover a synchronized subtitle, translate its text,
serve the result to Stremio, cache completed work and protect the service from
abuse.

## Credentials and configuration URLs

Credentials are encrypted at rest with AES-256-GCM. The encryption key is
derived from `TRANSLATION_URL_SECRET`. Production operators must keep that
secret outside the application directory. Encryption at rest does not protect
credentials from a compromised running server.

The random configuration URL is a bearer secret. Anyone possessing it can view
the saved settings and use or delete that configuration. Users must not share
it publicly.

## External services

Depending on configuration, data is sent to Google Gemini, OpenSubtitles and
optional subtitle providers selected by the user. Their own privacy policies
and terms apply. Subtitle text selected for translation is sent to Gemini;
timestamps are preserved locally by SyncLingo.

## Retention and deletion

By default, configurations expire after 365 days without use and translated
subtitle cache files after 30 days without use. Cache size limits can remove
older translations sooner. Incomplete translations expire after at most 24
hours.

Completed translations are shared between installations on the same server:
a subtitle already translated into the same language is served to other users
without calling Gemini again. Cached files contain only subtitle text, not who
requested it. A fast result can show that someone used that subtitle before,
but not who. Translations made with custom instructions are kept separate.

Users can delete a configuration from its private configuration page. Deletion
revokes its manifest and future translated-subtitle requests. Shared cached
subtitle files and non-identifying aggregate release metadata may remain until
normal cache expiry. Hash-verified release metadata expires after 180 days by
default.

Operators can change retention settings through environment variables and
must disclose different values to their users.
