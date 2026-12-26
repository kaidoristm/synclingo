SyncLingo v0.8.10

SELF-HOSTING AND ADMINISTRATION
Start with README.md for installation and /admin setup. The optional .env file
loads automatically at startup. Admin-saved server settings are encrypted;
runtime settings apply immediately, while hosting fields marked Restart require
a manual restart. Explicit environment/.env settings take priority.

LICENSE AND ACKNOWLEDGEMENT
SyncLingo is available under the MIT License. See LICENSE for the complete
terms.

SyncLingo was designed, directed and tested by its maintainer, with
implementation developed collaboratively using OpenAI Codex and Claude Code.

PUBLIC HOSTING
Production deployment, HTTPS, secret management, retention and rate-limit
settings are documented in DEPLOYMENT.md. Default data handling and user
deletion behavior are documented in PRIVACY.md. The cache directory,
node_modules, local environment files, logs and HAR files are excluded by
.gitignore and must not be included in release archives.

WEB CONFIGURATION UI
Open http://127.0.0.1:7000/configure after starting the addon. Choose the
target language, optionally enter a Gemini key, optionally add subtitle-provider
keys, and adjust matching or batching options. If the server has a shared
Gemini key, users can leave the personal key blank. Creating the addon produces a
private manifest URL and an Open in Stremio button.

Source language selection is automatic. Every configured installation searches
the complete supported language set, and Gemini detects the language of the
best synchronized subtitle chosen by the ranking system.

Credentials are not embedded in the manifest URL. Each setup is stored as an
AES-256-GCM encrypted file under cache/configurations and identified by a
random bearer token. Treat the configuration and manifest URLs as private,
because anyone with the token can open that saved configuration. Editing and
saving creates a new immutable installation URL, leaving the old installation
unchanged.

Configured manifest format:

  http://127.0.0.1:7000/addon/<private-token>/manifest.json

The original environment variables remain available as server defaults, but
UI-created installations use their own settings.

STREAM-SPECIFIC REFRESH AND FALLBACK
Every new stream is searched and ranked again using its own filename, size and
video hash. A successful new selection replaces the previous result. If the
new search, hash confirmation or translation fails, the last ready translation
for the same movie or episode may be returned as a CACHED fallback. It is
never used to replace a successful match for the new stream. Returned subtitle
IDs and URLs include the stream identity so Stremio does not reuse an entry
from a different stream by accident. When a new candidate is found, its score
is compared with the previous ready selection for the same content. A strictly
higher score is translated; an equal or lower score reuses the cached
translation without spending Gemini quota. An explicit hash match on the new
candidate always wins. A cached hash match is only treated as stronger when
the cached result belongs to the exact same stream identity; cached hashes from
different resolutions or releases do not automatically override the new
stream's score. If a new hash is supplied, the cached hash must also agree
before it can be reused as the same-stream hash result.

English preference only overrides a non-English hash candidate when downloaded
cue timings have the exact same fingerprint. If the highest-scoring candidate
is already English, it remains selected.

When both a cached selection and a current match exist, the log prints both
scores, both filenames and whether they use the same translation source. The
selection score metadata is persisted in the cache directory so it remains
available after an addon restart.

Hash-verified release mappings created before v0.5.35 are ignored because the
older metadata association could transfer hash evidence by release-name
similarity. Completed translated VTT files remain cached and are not deleted.

Score reuse is disabled when the current and cached stream have conflicting
known source families, resolutions or codecs. The current stream is then
translated even if its numeric score is lower. The cached subtitle remains a
last-resort fallback only when the new search or translation cannot produce a
result.

TRANSLATION QUALITY GUIDANCE
Advanced settings include editable translation instructions prefilled with
SyncLingo's recommended guidance. The default asks Gemini to use natural native
phrasing, preserve tone and context, protect people and place names, titles,
brands, invented terms and foreign words used as names, and silently proofread
every cue. Use `{targetLanguage}` in custom instructions to insert the selected
target language name. "Restore default instructions" restores only this field;
"Restore recommended defaults" restores the complete Advanced section.
Proofreading covers spelling, grammar, agreement, case/inflection, punctuation,
typographical errors and unnatural phrasing without changing intentional slang,
names or meaning. The source subtitle filename is also provided as limited
program context. The editable instructions are limited to 8,000 characters
because they consume input tokens in every Gemini batch.

Target language, meaning preservation, cue markers, cue order and structured
JSON output remain internal rules. Custom instructions cannot replace those
requirements. The instructions are included in translation cache identity, so
changing them never reuses a translation created with previous guidance.

Each cue is sent as a string beginning with an immutable ASCII marker such as
`[[CUE_ID=42]]`. Responses are rejected if a marker is changed, missing,
duplicated or out of order. Gemini is explicitly forbidden from moving dialogue
between markers. This keeps the broadly compatible string-array response schema
while preventing an equal-length response from silently shifting translated
dialogue onto the wrong timestamps in the middle of a batch.

UNICODE MUSIC-NOTE REPAIR
Some AI responses can return the music note U+266A as mojibake. The addon
repairs common music-note mojibake in new and already cached VTT subtitles
without requiring another Gemini translation.

SUBTITLE DOWNLOAD RATE-LIMITING
Timing fingerprint downloads run two at a time by default instead of all at
once. Requests for the same subtitle URL share one in-flight download, and
successful source text is kept in memory for translation. HTTP 429 and
temporary server/network failures are retried up to three times with
Retry-After-aware exponential backoff and jitter.

Each installation can choose its download concurrency under Advanced. Because
all downloads leave from the server's IP address, the server setting
TIMING_FINGERPRINT_DOWNLOAD_CONCURRENCY (1 to 4, default 2) is also a ceiling
for every installation and the default for new ones. On a shared or public
server, set it to 1 to reduce HTTP 429 responses from subtitle providers.

TWO-STAGE HASH BEHAVIOUR
Stremio normally requests subtitles once before it has calculated the
OpenSubtitles video hash, then may request them again with videoHash. Stremio
does not always make the second request, so the addon supports both stages.

Without a hash, the addon uses filename, size, release, episode-title, source
language and timing-group evidence. With a valid 16-character videoHash, hash
confirmed candidates are preferred and OpenSubtitles hash metadata is queried.

Search and ranking start immediately. Before translating a no-hash selection,
the addon waits for the configurable hash grace period (15 seconds by default,
measured from the first request for that stream). A hash request arriving during
the wait takes over and both requests share its finished subtitle response. If
no hash arrives, the filename/size selection is translated. If the hash search
produces no usable subtitle, the first-stage selection remains available.
Switching streams cancels the waiting request. Existing in-flight translation
and completed-cache reuse still apply.

The UI setting "Wait for video hash" accepts 0 to 60 seconds; 0 disables waiting.
Existing saved configurations without the setting default to 15 seconds. For
environment-based installations, set HASH_GRACE_PERIOD_SECONDS instead.

The no-hash result is provisional because filename/size matching cannot prove
exact synchronization. If Stremio later sends a hash, the second-stage result
is stronger and may use a different source subtitle.

If the hash retry arrives while the no-hash translation is still running, and
no provider confirms that hash, the addon preserves the same stream's
provisional selection and waits for it to finish. This prevents Stremio from
replacing a usable first response with an empty second response. An explicit
hash match still takes priority.

To disable the no-hash stage:

  ALLOW_NO_HASH_FALLBACK=false

When a hash exists but no provider confirms a matching subtitle, the addon
automatically continues with filename/release/size ranking. This is enabled by
default. To require a strict hash or explicit size-ID match for testing, set:

  ALLOW_UNCONFIRMED_FALLBACK=false

Set it to true, or leave it unset, for normal automatic fallback behaviour.

WHY THIS VERSION EXISTS
v0.3.5 proved the direct V3 Plus endpoint is too restrictive to use as the
only subtitle source. Some language config codes are rejected and some titles
return zero V3 Plus results even when Official OpenSubtitles V3 has subtitles.

NEW PROVIDER STRATEGY
Official OpenSubtitles V3 is always enabled. Other providers are skipped unless
their own credential/token is configured. The official REST API metadata search
uses the videoHash when available. Without a hash, it can also use the Stremio
media ID, season/episode and moviebytesize as a lower-confidence signal.

Configured providers are queried in parallel:

  Official OpenSubtitles V3
      https://opensubtitles-v3.strem.io
      - broad source
      - already proven to return languages such as POB
      - primary reliable candidate source

  Official OpenSubtitles REST API
      https://api.opensubtitles.com/api/v1
      - enabled when OPENSUBTITLES_API_KEY is provided
      - makes a dedicated all-language moviehash_match=only query when a hash
        is available, and reads up to 10 reported result pages
      - separately sends parent_imdb_id (or imdb_id for movies), season/episode
        and moviebytesize as lower-confidence metadata
      - reads moviehash_match, release, feature title, FPS, trust and rating metadata
      - a returned candidate is marked `SIZE-ID` only if OpenSubtitles returns
        an explicit candidate moviebytesize equal to the stream size
      - otherwise an exact ID/release association is only `SIZE-QUERY`, because
        sending moviebytesize does not prove every returned result matched it
      - enriches V3 metadata by file ID, subtitle ID or normalized release
        name, but transfers hash confirmation only through an exact file/ID
      - metadata-only: this addon never calls the OpenSubtitles download endpoint

  OpenSubtitles V3 Plus
      https://opensubtitles.stremio.homes
      - disabled by default because it is an unauthenticated community endpoint
      - enable explicitly with ENABLE_V3_PLUS=true
      - better release/title metadata when available
      - enrichment only; not proof of an exact stream match

  Stremio Community Subtitles
      https://stremio-community-subtitles.top
      - optional SCS_MANIFEST_TOKEN
      - receives the real videoHash, videoSize, and filename
      - server-side community/provider ranking

  Wyzie
      https://sub.wyzie.io
      - optional WYZIE_API_KEY
      - IMDb/TMDB, episode, language, and release-based search

  SubDL
      https://api.subdl.com
      - optional SUBDL_API_KEY
      - IMDb, episode, language, and release-based search
      - ZIP subtitle downloads are extracted cross-platform; when an archive
        contains several files, release/episode matching selects the entry

  SubSource
      https://api.subsource.net
      - optional SUBSOURCE_API_KEY
      - IMDb-to-provider-ID lookup followed by language search
      - ZIP subtitle downloads use the same release/episode entry selection

Providers without a user key or shared server credential are skipped.
V3 Plus is the exception: it has no user API-key flow, so it is opt-in only.
The provider keys remain server-side and are never sent to Stremio.
When a shared key is configured, the UI shows "Provided by server" and lets a
user enable "Use my own key" to override it. Only availability flags are exposed
to the public configuration page; the shared credentials themselves are not.

Example PowerShell configuration before npm.cmd start:

  $env:OPENSUBTITLES_API_KEY="your-api-key"       # enables metadata-only search
  $env:ALLOW_NO_HASH_FALLBACK="true"              # default; use filename/size first
  $env:PREFER_ENGLISH_SOURCE="true"               # default within exact timing fingerprints
  $env:ENABLE_V3_PLUS="true"
  $env:SCS_MANIFEST_TOKEN="your-community-token"
  $env:SUBDL_API_KEY="your-subdl-key"
  $env:WYZIE_API_KEY="your-wyzie-key"
  $env:SUBSOURCE_API_KEY="your-subsource-key"

Only configure providers for which you have permission and valid credentials.

Official V3 and V3 Plus candidates are merged by OpenSubtitles sub_id. IDs
from unrelated providers are namespaced so an accidental numeric-ID collision
cannot merge two different subtitle files.

If the same subtitle exists in both:
  - keep the reliable Official V3 download URL
  - enrich it with V3 Plus title/trust metadata
  - inspect BOTH URLs for explicit moviehash=<videoHash>

HASH RULE
A subtitle counts as hash matched ONLY if the returned data explicitly confirms
the exact current videoHash, including in either provider URL.

Community, Wyzie, SubDL, and SubSource candidates are marked as
provider-ranked unless their response explicitly contains a hash confirmation.
They can improve availability, but they are not treated as hash-confirmed.
When no exact hash match exists, normal filename/release/size ranking decides
whether one of these candidates is the best available fallback.

V3 PLUS AUTO ADJUSTMENT
Disabled in v0.5.0. If V3 Plus is explicitly enabled, we use it only as
metadata/candidate enrichment
and do not want its optional auto-adjustment feature to affect this experiment.

GEMINI CUE BATCHING
Translation batches always split automatically by estimated input tokens and
the cue ceiling. A new batch starts when either configured limit is reached.
The defaults are 10,000 input tokens and 200 cues, reducing requests while
limiting oversized JSON responses.

The UI exposes both the token target and the cue ceiling. Raising the cue
ceiling can let a compact subtitle fit in one request. Long cue text can still
split earlier at the token target.

Environment overrides:

  TRANSLATION_TARGET_INPUT_TOKENS=12000
      changes the automatic estimated-token target

  TRANSLATION_MAX_CUES_PER_BATCH=250
      changes the automatic cue ceiling

GEMINI MODEL FAILOVER
The default model order is `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`,
`gemini-3.5-flash`, then `gemini-3.6-flash`. The Flash-Lite models are placed
first because subtitle translation is a high-frequency text task and they use
less quota than the larger Flash models.

For temporary HTTP 429/5xx, high-demand and timeout failures, each configured
model is tried before the addon waits and makes one final pass through the
model list. The default cooldown is 30 seconds. Permanent errors such as an
invalid key, unsupported location, invalid model, or repeated malformed output
do not start another complete pass.

To change the cooldown for local testing:

  GEMINI_MODEL_ROUND_COOLDOWN_MS=30000

READY-BEFORE-DISPLAY
Still enabled:
  source selected
      -> Gemini translation completes
      -> full VTT saved
  -> only then the configured target-language subtitle is returned to Stremio

TIMING SAFETY
The canonical translated VTT is checked before it is cached or converted to
the configured delivery format:
  - source and rendered cue counts must be identical
  - every rendered cue must retain the source start/end timing line
  - cache identity includes the source identity, target language, translation
    instructions and translation prompt version
  - the same source subtitle can be reused when Stremio first requests without
    a hash and later repeats with a hash, avoiding duplicate Gemini usage

SHARED TRANSLATION CACHE
Completed translations are shared by every installation on the server. When a
user selects a subtitle that someone already translated into the same target
language, the finished file is returned immediately without calling Gemini.
Installations with custom translation instructions get their own entries, so
their translations never reach other users. Batch sizes and the Gemini model
order do not affect sharing. A translation that is still running belongs to the
installation that started it, so another user switching streams cannot cancel
it. Translations completed before the shared cache are moved into it the next
time they are requested.

SOURCE SELECTION SAFETY
When no explicit movie-hash match exists, candidates are ranked using release
metadata. Season/episode number alone is not enough: when both filenames expose
an episode title, a different title receives a strong penalty. For example,
"S05E01 Tainted Fruit" will not rank above a matching "S05E01" subtitle named
"Market for Murder" merely because the season and episode numbers agree.

OpenSubtitles timing-group metadata (`g`) is also used as a modest ranking and
tie-break signal. A dominant or repeated timing group is preferred, but it
cannot override a clear episode-title mismatch or a stronger release match.

Before Gemini is called, the top candidates are downloaded and their actual cue
timings are fingerprinted. Files with the same rounded cue timing structure are
placed in a verified local timing cluster. English preference can then use that
cluster instead of relying only on provider timing-group metadata.

When several candidates share a timing group, English is preferred as the AI
intermediate language because subtitles translated from English usually retain
more context than subtitles translated through another language. This can be
disabled with:

  PREFER_ENGLISH_SOURCE=false

If a non-English candidate is the only explicit V3 hash match, an English
candidate may replace it only when both downloaded files have the exact same
cue-timing fingerprint. A shared provider timing-group value or matching
release name is not sufficient.

Release identity is checked before the English and timing-group bonuses. The
ranking order is:
  verified mapping learned from an earlier hash-confirmed selection for this
      exact content and stream release
  3 = exact release name, ignoring the file extension and subtitle language/
      annotation suffixes such as `.eng`, `[cc]` or `SDH`
  2 = the same release name after removing the release group
  1 = the same source family, resolution and codec with a different group
  0.5 = the same source family and resolution when codec information is
        missing, without a known codec conflict
  then release compatibility: source family, resolution, codec and group bonus
  then explicit OpenSubtitles media-ID + returned moviebytesize evidence
  then weaker size-query metadata evidence
  then filename overlap, episode/title match, timing group, and language
  preference
  0 = generic fallback

Within a tier, the addon compares source family (BluRay, WEB, HDTV, DVD or
Remux), resolution, codec and release-group evidence. A subtitle from the same
release family is therefore preferred over a more popular subtitle from a
different encode family. A clearly different release family receives a strong
penalty, because matching the video release is usually more important for
synchronization than subtitle language.

The selection log includes `verifiedRelease=...`, `sizeIdMatch=...`,
`sizeQueryMatch=...`, `timingFingerprint=...`, `releaseMatchTier=...`,
`releaseCompatibility=...`, and `filenameOverlap=...` so a test can show why a
candidate was ranked above another one. Tier 3 is the strongest result.

Streaming-platform labels such as Apple TV+, Netflix and Amazon are treated as
WEB evidence. When the video filename clearly identifies a release family, a
subtitle with no recognizable release metadata receives a modest penalty so it
cannot beat a better-described candidate solely because its name is vague.

The important test is whether the provisional no-hash source is synchronized,
and whether the later hash request upgrades it when Stremio provides one.

When the selected candidate is explicitly confirmed by the current video hash,
the displayed target-language subtitle ID ends in `-H`. This marker is only a visual aid
in Stremio; it does not change the translated subtitle URL or its cache key.

The displayed subtitle ID ends in `-SIZE` only when an explicit candidate size
returned by the official API equals the stream size. A size-filtered query by
itself is logged as `SIZE-QUERY` and does not receive that marker.

The generated subtitle URL also contains an internal identity for the selected
stream and a tamper-resistant signature. This prevents Stremio from reusing the
previous stream's subtitle result when the user switches to another stream and
prevents edited URLs from making the local translation server fetch arbitrary
sources. The signing key is created in cache/.translation-url-secret unless
TRANSLATION_URL_SECRET is configured. The translation cache still reuses work
when both streams select the same source subtitle.

If a different stream is selected while Gemini is translating, the active
translation request is cancelled, incomplete progress is deleted and the new
stream starts its own translation. Completed VTT files remain in the cache.
If the same stream later receives a hash-stage result that selects a different
source, the provisional translation is cancelled in the same way—even when no
exact hash subtitle exists. Exact hash-confirmed release mappings are persisted
for later no-hash requests for that same content and normalized stream release.

Subtitle listing responses use `cacheMaxAge=0`, requesting that Stremio does
not cache the source selection between stream switches. This is separate from
the translation cache: an identical source subtitle can still reuse its
completed translation safely.

Gemini output is also checked for excessive unchanged source text. If a batch
is returned in the original language instead of the configured target language, it is rejected and
the next configured Gemini model is tried. The translation prompt/cache
version is advanced when this guard changes, preventing an older bad result
from being reused.

SUBTITLE OUTPUT FORMAT
UI-created installations use SRT by default because it is more reliable on
Android TV. Disable "Use SRT subtitle formatting" only when a player needs
WebVTT. SRT output uses a .srt URL and application/x-subrip content type.
Translation and timestamp validation remain shared with the internal VTT
cache, so changing the delivery format does not alter cue synchronization.

ASS/SSA override tags such as `\\an8` are removed when converting to WebVTT.
They otherwise appear as literal text in some Stremio clients.

INSTALL
Run from the SyncLingo project directory:
  npm.cmd start

Expected startup:
  Startup sanity check: OK
  Official OpenSubtitles V3 root: ...
  OpenSubtitles V3 Plus enrichment root: ...

Expected stream output:
  Official V3 OK: N subtitle(s)
  ...
  Merged candidates: N unique (Official V3=X, V3 Plus=Y, Community=Z, ...)
  #1 ... provider=official-v3 / official-v3+v3-plus
  READY-BEFORE-DISPLAY MODE
  ...
  Subtitle is fully READY ... Returning it to Stremio now.
If no previous selection score is available, the current score is still
printed with cached=UNAVAILABLE.
