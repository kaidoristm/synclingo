const { addonBuilder, getRouter } = require("stremio-addon-sdk");
const express = require("express");
const http = require("http");
const { AsyncLocalStorage } = require("async_hooks");
const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const AdmZip = require("adm-zip");
const { createHashGrace } = require("./hash-grace");
const { initializeSettings } = require("./server-settings");
const { createAdminRouter } = require("./admin");
const serverSettings = initializeSettings(__dirname);

const originalConsoleLog = console.log.bind(console);
const originalConsoleError = console.error.bind(console);
const originalConsoleWarn = console.warn.bind(console);

function logTimestamp() {
    return new Date().toLocaleString("sv-SE", { hour12: false }).replace(",", "");
}

console.log = (...args) => originalConsoleLog(`[${logTimestamp()}]`, ...args);
console.error = (...args) => originalConsoleError(`[${logTimestamp()}]`, ...args);
console.warn = (...args) => originalConsoleWarn(`[${logTimestamp()}]`, ...args);

function environmentInteger(name, fallback, minimum, maximum) {
    const parsed = Number.parseInt(process.env[name] || "", 10);
    return Number.isFinite(parsed)
        ? Math.min(maximum, Math.max(minimum, parsed))
        : fallback;
}

const PORT = environmentInteger("PORT", 7000, 1, 65535);
const HOST = safeText(process.env.HOST || "0.0.0.0").trim() || "0.0.0.0";
const REQUIRE_HTTPS = /^(1|true|yes)$/i.test(
    safeText(process.env.REQUIRE_HTTPS)
);
const TRUST_PROXY = safeText(process.env.TRUST_PROXY || "loopback").trim();
const APP_VERSION = "0.8.10";
const OFFICIAL_V3_ROOT =
    process.env.OPENSUBTITLES_V3_URL || "https://opensubtitles-v3.strem.io";

const V3_PLUS_ROOT =
    process.env.OPENSUBTITLES_V3_PLUS_URL || "https://opensubtitles.stremio.homes";
let ENABLE_V3_PLUS = /^(1|true|yes)$/i.test(
    safeText(process.env.ENABLE_V3_PLUS)
);
let USE_SRT_SUBTITLE_FORMAT = !/^(0|false|no)$/i.test(
    safeText(process.env.USE_SRT_SUBTITLE_FORMAT || "true")
);

const OPENSUBTITLES_API_ROOT = "https://api.opensubtitles.com/api/v1";
let GEMINI_API_KEY = safeText(process.env.GEMINI_API_KEY).trim();
let OPENSUBTITLES_API_KEY = safeText(process.env.OPENSUBTITLES_API_KEY).trim();

const SCS_ROOT =
    process.env.STREMIO_COMMUNITY_SUBTITLES_URL ||
    "https://stremio-community-subtitles.top";
let SCS_MANIFEST_TOKEN = safeText(process.env.SCS_MANIFEST_TOKEN).trim();
let WYZIE_API_KEY = safeText(process.env.WYZIE_API_KEY).trim();
let SUBDL_API_KEY = safeText(process.env.SUBDL_API_KEY).trim();
let SUBSOURCE_API_KEY = safeText(process.env.SUBSOURCE_API_KEY).trim();

const DEFAULT_PUBLIC_BASE_URL =
    process.env.PUBLIC_ADDON_BASE_URL || `http://127.0.0.1:${PORT}`;

let CONFIGURATION_MAX_ENTRIES = environmentInteger(
    "CONFIGURATION_MAX_ENTRIES", 5000, 1, 1000000
);
let CONFIGURATION_MAX_STORAGE_BYTES = environmentInteger(
    "CONFIGURATION_MAX_STORAGE_MB", 64, 1, 10240
) * 1024 * 1024;
let CONFIGURATION_MAX_AGE_MS = environmentInteger(
    "CONFIGURATION_MAX_AGE_DAYS", 365, 0, 3650
) * 24 * 60 * 60 * 1000;
let TRANSLATION_CACHE_MAX_AGE_MS = environmentInteger(
    "TRANSLATION_CACHE_MAX_AGE_DAYS", 30, 1, 3650
) * 24 * 60 * 60 * 1000;
let TRANSLATION_CACHE_MAX_BYTES = environmentInteger(
    "TRANSLATION_CACHE_MAX_MB", 2048, 16, 102400
) * 1024 * 1024;
let RELEASE_METADATA_MAX_AGE_MS = environmentInteger(
    "RELEASE_METADATA_MAX_AGE_DAYS", 180, 1, 3650
) * 24 * 60 * 60 * 1000;
let RELEASE_METADATA_MAX_ENTRIES = environmentInteger(
    "RELEASE_METADATA_MAX_ENTRIES", 10000, 100, 1000000
);
let STORAGE_MAINTENANCE_INTERVAL_MS = environmentInteger(
    "STORAGE_MAINTENANCE_HOURS", 6, 1, 168
) * 60 * 60 * 1000;
let CONFIGURATION_CREATE_RATE_LIMIT = environmentInteger(
    "CONFIGURATION_CREATE_RATE_LIMIT", 20, 1, 10000
);
let GEMINI_TEST_RATE_LIMIT = environmentInteger(
    "GEMINI_TEST_RATE_LIMIT", 30, 1, 10000
);
let SUBTITLE_SEARCH_RATE_LIMIT = environmentInteger(
    "SUBTITLE_SEARCH_RATE_LIMIT", 240, 1, 100000
);
let TRANSLATION_RATE_LIMIT = environmentInteger(
    "TRANSLATION_RATE_LIMIT", 120, 1, 100000
);
let GEMINI_TRANSLATION_IP_RATE_LIMIT = environmentInteger(
    "GEMINI_TRANSLATION_IP_RATE_LIMIT", 20, 1, 10000
);
let GEMINI_TRANSLATION_CONFIGURATION_RATE_LIMIT = environmentInteger(
    "GEMINI_TRANSLATION_CONFIGURATION_RATE_LIMIT", 30, 1, 10000
);
let GEMINI_TRANSLATION_CONCURRENCY = environmentInteger(
    "GEMINI_TRANSLATION_CONCURRENCY", 2, 1, 32
);
let GEMINI_TRANSLATION_DAILY_TOKEN_LIMIT = environmentInteger(
    "GEMINI_TRANSLATION_DAILY_TOKEN_LIMIT", 500000, 0, 100000000
);
let GEMINI_TRANSLATION_CONFIGURATION_DAILY_TOKEN_LIMIT = environmentInteger(
    "GEMINI_TRANSLATION_CONFIGURATION_DAILY_TOKEN_LIMIT", 100000, 0, 100000000
);

// V3 Plus supports up to 10 languages per configured instance. Query the
// complete supported language set in independent groups, then merge them.
const DEFAULT_SOURCE_LANGUAGE_GROUPS = [
    ["en", "et", "es", "fr", "de", "it", "fi", "sv", "no", "da"],
    ["nl", "pl", "cs", "hu", "ro", "tr", "ru", "uk", "ar", "he"],
    ["el", "bg", "sr", "hr", "sl", "sk", "mk", "sq", "ja", "ko"],
    ["id", "vi", "th", "ms", "hi", "bn", "fa", "pt", "pob", "zh"],
    ["lv", "lt"]
];

const unsupportedV3PlusLanguages = new Set();
const validV3PlusLanguageGroups = new Map();

const GEMINI_BATCH_TIMEOUT_MS = 30000;
const GEMINI_ALL_TIMEOUT_MS = 180000;
let HASH_GRACE_PERIOD_SECONDS = environmentInteger(
    "HASH_GRACE_PERIOD_SECONDS", 15, 0, 60
);
// A temporary Gemini outage can affect every model at once. After one full
// model round has failed only with retryable errors, wait briefly and make one
// final round before returning the error to Stremio. Keep this bounded so a
// subtitle request cannot remain pending indefinitely.
let GEMINI_MODEL_ROUND_COOLDOWN_MS = environmentInteger(
    "GEMINI_MODEL_ROUND_COOLDOWN_MS", 30000, 1000, 120000
);
const GEMINI_MODEL_ROUNDS = 2;
const SUBTITLE_DOWNLOAD_TIMEOUT_MS = 20000;
const SUBTITLE_DOWNLOAD_MAX_ATTEMPTS = 3;
const MAX_SUBTITLE_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const MAX_SUBTITLE_TEXT_BYTES = 20 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 15000;
const OPTIONAL_PROVIDER_TIMEOUT_MS = 12000;
let TIMING_FINGERPRINT_CANDIDATE_LIMIT = Math.max(
    2,
    Number.parseInt(process.env.TIMING_FINGERPRINT_CANDIDATE_LIMIT || "8", 10) || 8
);
let TIMING_FINGERPRINT_DOWNLOAD_CONCURRENCY = Math.max(
    1,
    Math.min(
        4,
        Number.parseInt(
            process.env.TIMING_FINGERPRINT_DOWNLOAD_CONCURRENCY || "2",
            10
        ) || 2
    )
);
const TRANSLATION_PROMPT_VERSION = "v10";
const SELECTION_SCORING_VERSION = "v0.6.0";
const VERIFIED_RELEASE_MAPPING_VERSION = "v2-exact-hash-identity";
const MAX_TRANSLATION_INSTRUCTIONS_LENGTH = 8000;
const DEFAULT_TRANSLATION_INSTRUCTIONS = [
    "Use natural modern spoken {targetLanguage} suitable for subtitles.",
    "Avoid literal source word order, unnatural calques and unnecessarily formal wording. Prefer idiomatic expressions used by native speakers.",
    "Treat people, place and geographical names, organizations, brands, titles, invented terms, and foreign or Latin words used as names as proper names.",
    "Preserve their original spelling and capitalization unless there is a well-established localized form.",
    "Never phonetically rewrite or translate an uncertain proper name merely because it resembles an ordinary word.",
    "Translate a foreign or Latin term only when the surrounding context clearly shows it is an ordinary word or phrase rather than a name or title.",
    "Preserve humor, sarcasm, emotion, register, slang and profanity.",
    "Keep fragments as fragments when the original is a fragment.",
    "For singing, use the proper Unicode music note U+266A only when the source clearly indicates lyrics; never output mojibake.",
    "Before returning, silently proofread every translated cue in {targetLanguage}.",
    "Correct spelling, grammar, agreement, case and inflection, punctuation and typographical errors, and improve unnatural phrasing.",
    "Do not alter intentional slang, character names, meaning or formatting while proofreading."
].join("\n");
let GEMINI_MODELS = [...serverSettings.active.GEMINI_MODELS];
// Prefer an explicit hash match, but continue with filename/release/size
// ranking when providers return no subtitle confirmed for that hash. Set the
// variable to false only when strict hash-only behaviour is wanted for tests.
let ALLOW_UNCONFIRMED_FALLBACK = !/^(0|false|no)$/i.test(
    safeText(process.env.ALLOW_UNCONFIRMED_FALLBACK || "true")
);

// English is usually the cleanest intermediate language for translation,
// especially when the source video itself is English. Prefer it among
// candidates that share a timing group, while keeping the behavior optional.
let PREFER_ENGLISH_SOURCE = !/^(0|false|no)$/i.test(
    safeText(process.env.PREFER_ENGLISH_SOURCE || "true")
);

// Stremio may never send a second request containing videoHash. In that case
// use the available filename/size/release evidence so the addon is still
// usable; once a hash arrives, hash-aware ranking remains the stronger path.
let ALLOW_NO_HASH_FALLBACK = !/^(0|false|no)$/i.test(
    safeText(process.env.ALLOW_NO_HASH_FALLBACK || "true")
);

// Gemini requests always split automatically at the first token or cue limit.
let TRANSLATION_TARGET_INPUT_TOKENS = Math.max(
    1000,
    Number.parseInt(process.env.TRANSLATION_TARGET_INPUT_TOKENS || "10000", 10) || 10000
);
let TRANSLATION_MAX_CUES_PER_BATCH = Math.max(
    25,
    Number.parseInt(process.env.TRANSLATION_MAX_CUES_PER_BATCH || "200", 10) || 200
);

const TARGET_LANGUAGES = Object.freeze({
    ara: "Arabic", ben: "Bengali", bul: "Bulgarian", chi: "Chinese",
    hrv: "Croatian", cze: "Czech", dan: "Danish", dut: "Dutch",
    eng: "English", est: "Estonian", fin: "Finnish", fre: "French",
    ger: "German", gre: "Greek", heb: "Hebrew", hin: "Hindi",
    hun: "Hungarian", ind: "Indonesian", ita: "Italian", jpn: "Japanese",
    kor: "Korean", lav: "Latvian", lit: "Lithuanian", may: "Malay",
    nor: "Norwegian", per: "Persian", pol: "Polish", por: "Portuguese",
    pob: "Portuguese (Brazil)", rum: "Romanian", rus: "Russian",
    srp: "Serbian", slo: "Slovak", slv: "Slovenian", spa: "Spanish",
    swe: "Swedish", tha: "Thai", tur: "Turkish", ukr: "Ukrainian",
    vie: "Vietnamese"
});

let configuredDefaultTargetLanguage = safeText(
    process.env.TARGET_LANGUAGE || "eng"
).trim().toLowerCase();
let DEFAULT_TARGET_LANGUAGE_CODE = TARGET_LANGUAGES[configuredDefaultTargetLanguage]
    ? configuredDefaultTargetLanguage
    : "eng";
let DEFAULT_TARGET_LANGUAGE_NAME = TARGET_LANGUAGES[DEFAULT_TARGET_LANGUAGE_CODE];

const runtimeConfigurationStorage = new AsyncLocalStorage();
const DEFAULT_RUNTIME_CONFIGURATION = {
    token: "environment",
    targetLanguage: DEFAULT_TARGET_LANGUAGE_CODE,
    targetLanguageName: DEFAULT_TARGET_LANGUAGE_NAME,
    geminiApiKey: GEMINI_API_KEY,
    geminiModels: GEMINI_MODELS,
    translationInstructions: normalizedTranslationInstructions(
        process.env.TRANSLATION_INSTRUCTIONS,
        DEFAULT_TRANSLATION_INSTRUCTIONS
    ),
    hashGracePeriodSeconds: HASH_GRACE_PERIOD_SECONDS,
    openSubtitlesApiKey: OPENSUBTITLES_API_KEY,
    scsManifestToken: SCS_MANIFEST_TOKEN,
    wyzieApiKey: WYZIE_API_KEY,
    subDlApiKey: SUBDL_API_KEY,
    subSourceApiKey: SUBSOURCE_API_KEY,
    enableV3Plus: ENABLE_V3_PLUS,
    sourceLanguageGroups: DEFAULT_SOURCE_LANGUAGE_GROUPS,
    allowUnconfirmedFallback: ALLOW_UNCONFIRMED_FALLBACK,
    allowNoHashFallback: ALLOW_NO_HASH_FALLBACK,
    preferEnglishSource: PREFER_ENGLISH_SOURCE,
    useSrtFormat: USE_SRT_SUBTITLE_FORMAT,
    translationTargetInputTokens: TRANSLATION_TARGET_INPUT_TOKENS,
    translationMaxCuesPerBatch: TRANSLATION_MAX_CUES_PER_BATCH,
    timingFingerprintCandidateLimit: TIMING_FINGERPRINT_CANDIDATE_LIMIT,
    timingFingerprintDownloadConcurrency: TIMING_FINGERPRINT_DOWNLOAD_CONCURRENCY,
    optionalProviderTimeoutMs: OPTIONAL_PROVIDER_TIMEOUT_MS,
    subtitleDownloadTimeoutMs: SUBTITLE_DOWNLOAD_TIMEOUT_MS,
    geminiBatchTimeoutMs: GEMINI_BATCH_TIMEOUT_MS,
    geminiAllTimeoutMs: GEMINI_ALL_TIMEOUT_MS
};

function liveIntegerSetting(name, fallback, minimum, maximum) {
    const parsed = Number.parseInt(serverSettings.active[name], 10);
    return Number.isFinite(parsed)
        ? Math.min(maximum, Math.max(minimum, parsed))
        : fallback;
}

function liveBooleanSetting(name, fallback) {
    const value = serverSettings.active[name];
    if (typeof value === "boolean") return value;
    if (/^(1|true|yes|on)$/i.test(safeText(value))) return true;
    if (/^(0|false|no|off)$/i.test(safeText(value))) return false;
    return fallback;
}

function applyLiveServerSettings() {
    const active = serverSettings.active;
    GEMINI_MODELS = Array.isArray(active.GEMINI_MODELS)
        ? [...active.GEMINI_MODELS]
        : GEMINI_MODELS;
    GEMINI_MODEL_ROUND_COOLDOWN_MS = liveIntegerSetting(
        "GEMINI_MODEL_ROUND_COOLDOWN_MS", GEMINI_MODEL_ROUND_COOLDOWN_MS, 1000, 120000
    );
    GEMINI_API_KEY = safeText(active.GEMINI_API_KEY).trim();
    OPENSUBTITLES_API_KEY = safeText(active.OPENSUBTITLES_API_KEY).trim();
    SCS_MANIFEST_TOKEN = safeText(active.SCS_MANIFEST_TOKEN).trim();
    WYZIE_API_KEY = safeText(active.WYZIE_API_KEY).trim();
    SUBDL_API_KEY = safeText(active.SUBDL_API_KEY).trim();
    SUBSOURCE_API_KEY = safeText(active.SUBSOURCE_API_KEY).trim();
    ENABLE_V3_PLUS = liveBooleanSetting("ENABLE_V3_PLUS", ENABLE_V3_PLUS);
    USE_SRT_SUBTITLE_FORMAT = liveBooleanSetting(
        "USE_SRT_SUBTITLE_FORMAT", USE_SRT_SUBTITLE_FORMAT
    );
    HASH_GRACE_PERIOD_SECONDS = liveIntegerSetting(
        "HASH_GRACE_PERIOD_SECONDS", HASH_GRACE_PERIOD_SECONDS, 0, 60
    );
    ALLOW_UNCONFIRMED_FALLBACK = liveBooleanSetting(
        "ALLOW_UNCONFIRMED_FALLBACK", ALLOW_UNCONFIRMED_FALLBACK
    );
    PREFER_ENGLISH_SOURCE = liveBooleanSetting(
        "PREFER_ENGLISH_SOURCE", PREFER_ENGLISH_SOURCE
    );
    ALLOW_NO_HASH_FALLBACK = liveBooleanSetting(
        "ALLOW_NO_HASH_FALLBACK", ALLOW_NO_HASH_FALLBACK
    );
    TRANSLATION_TARGET_INPUT_TOKENS = liveIntegerSetting(
        "TRANSLATION_TARGET_INPUT_TOKENS", TRANSLATION_TARGET_INPUT_TOKENS, 1000, 50000
    );
    TRANSLATION_MAX_CUES_PER_BATCH = liveIntegerSetting(
        "TRANSLATION_MAX_CUES_PER_BATCH", TRANSLATION_MAX_CUES_PER_BATCH, 25, 500
    );
    CONFIGURATION_MAX_ENTRIES = liveIntegerSetting(
        "CONFIGURATION_MAX_ENTRIES", CONFIGURATION_MAX_ENTRIES, 1, 1000000
    );
    CONFIGURATION_MAX_STORAGE_BYTES = liveIntegerSetting(
        "CONFIGURATION_MAX_STORAGE_MB", CONFIGURATION_MAX_STORAGE_BYTES / 1024 / 1024, 1, 10240
    ) * 1024 * 1024;
    CONFIGURATION_MAX_AGE_MS = liveIntegerSetting(
        "CONFIGURATION_MAX_AGE_DAYS", CONFIGURATION_MAX_AGE_MS / 86400000, 0, 3650
    ) * 86400000;
    TRANSLATION_CACHE_MAX_AGE_MS = liveIntegerSetting(
        "TRANSLATION_CACHE_MAX_AGE_DAYS", TRANSLATION_CACHE_MAX_AGE_MS / 86400000, 1, 3650
    ) * 86400000;
    TRANSLATION_CACHE_MAX_BYTES = liveIntegerSetting(
        "TRANSLATION_CACHE_MAX_MB", TRANSLATION_CACHE_MAX_BYTES / 1024 / 1024, 16, 102400
    ) * 1024 * 1024;
    RELEASE_METADATA_MAX_AGE_MS = liveIntegerSetting(
        "RELEASE_METADATA_MAX_AGE_DAYS", RELEASE_METADATA_MAX_AGE_MS / 86400000, 1, 3650
    ) * 86400000;
    RELEASE_METADATA_MAX_ENTRIES = liveIntegerSetting(
        "RELEASE_METADATA_MAX_ENTRIES", RELEASE_METADATA_MAX_ENTRIES, 100, 1000000
    );
    STORAGE_MAINTENANCE_INTERVAL_MS = liveIntegerSetting(
        "STORAGE_MAINTENANCE_HOURS", STORAGE_MAINTENANCE_INTERVAL_MS / 3600000, 1, 168
    ) * 3600000;
    CONFIGURATION_CREATE_RATE_LIMIT = liveIntegerSetting(
        "CONFIGURATION_CREATE_RATE_LIMIT", CONFIGURATION_CREATE_RATE_LIMIT, 1, 10000
    );
    GEMINI_TEST_RATE_LIMIT = liveIntegerSetting(
        "GEMINI_TEST_RATE_LIMIT", GEMINI_TEST_RATE_LIMIT, 1, 10000
    );
    SUBTITLE_SEARCH_RATE_LIMIT = liveIntegerSetting(
        "SUBTITLE_SEARCH_RATE_LIMIT", SUBTITLE_SEARCH_RATE_LIMIT, 1, 100000
    );
    TRANSLATION_RATE_LIMIT = liveIntegerSetting(
        "TRANSLATION_RATE_LIMIT", TRANSLATION_RATE_LIMIT, 1, 100000
    );
    GEMINI_TRANSLATION_IP_RATE_LIMIT = liveIntegerSetting(
        "GEMINI_TRANSLATION_IP_RATE_LIMIT", GEMINI_TRANSLATION_IP_RATE_LIMIT, 1, 10000
    );
    GEMINI_TRANSLATION_CONFIGURATION_RATE_LIMIT = liveIntegerSetting(
        "GEMINI_TRANSLATION_CONFIGURATION_RATE_LIMIT",
        GEMINI_TRANSLATION_CONFIGURATION_RATE_LIMIT, 1, 10000
    );
    GEMINI_TRANSLATION_CONCURRENCY = liveIntegerSetting(
        "GEMINI_TRANSLATION_CONCURRENCY", GEMINI_TRANSLATION_CONCURRENCY, 1, 32
    );
    GEMINI_TRANSLATION_DAILY_TOKEN_LIMIT = liveIntegerSetting(
        "GEMINI_TRANSLATION_DAILY_TOKEN_LIMIT", GEMINI_TRANSLATION_DAILY_TOKEN_LIMIT, 0, 100000000
    );
    GEMINI_TRANSLATION_CONFIGURATION_DAILY_TOKEN_LIMIT = liveIntegerSetting(
        "GEMINI_TRANSLATION_CONFIGURATION_DAILY_TOKEN_LIMIT",
        GEMINI_TRANSLATION_CONFIGURATION_DAILY_TOKEN_LIMIT, 0, 100000000
    );

    const requestedTarget = safeText(active.TARGET_LANGUAGE).trim().toLowerCase();
    if (TARGET_LANGUAGES[requestedTarget]) {
        configuredDefaultTargetLanguage = requestedTarget;
        DEFAULT_TARGET_LANGUAGE_CODE = requestedTarget;
        DEFAULT_TARGET_LANGUAGE_NAME = TARGET_LANGUAGES[requestedTarget];
    }

    Object.assign(DEFAULT_RUNTIME_CONFIGURATION, {
        targetLanguage: DEFAULT_TARGET_LANGUAGE_CODE,
        targetLanguageName: DEFAULT_TARGET_LANGUAGE_NAME,
        geminiApiKey: GEMINI_API_KEY,
        geminiModels: GEMINI_MODELS,
        hashGracePeriodSeconds: HASH_GRACE_PERIOD_SECONDS,
        openSubtitlesApiKey: OPENSUBTITLES_API_KEY,
        scsManifestToken: SCS_MANIFEST_TOKEN,
        wyzieApiKey: WYZIE_API_KEY,
        subDlApiKey: SUBDL_API_KEY,
        subSourceApiKey: SUBSOURCE_API_KEY,
        enableV3Plus: ENABLE_V3_PLUS,
        allowUnconfirmedFallback: ALLOW_UNCONFIRMED_FALLBACK,
        allowNoHashFallback: ALLOW_NO_HASH_FALLBACK,
        preferEnglishSource: PREFER_ENGLISH_SOURCE,
        useSrtFormat: USE_SRT_SUBTITLE_FORMAT,
        translationTargetInputTokens: TRANSLATION_TARGET_INPUT_TOKENS,
        translationMaxCuesPerBatch: TRANSLATION_MAX_CUES_PER_BATCH
    });
}

serverSettings.onChange(() => {
    const previousMaintenanceInterval = STORAGE_MAINTENANCE_INTERVAL_MS;
    applyLiveServerSettings();
    if (previousMaintenanceInterval !== STORAGE_MAINTENANCE_INTERVAL_MS) {
        rescheduleStorageMaintenance();
    }
});
applyLiveServerSettings();

function runtimeConfiguration() {
    const configuration = runtimeConfigurationStorage.getStore() || DEFAULT_RUNTIME_CONFIGURATION;
    const usesServerGemini = configuration.token === "environment"
        ? Boolean(GEMINI_API_KEY)
        : !safeText(configuration.geminiApiKey).trim() && Boolean(GEMINI_API_KEY);
    // Shared server credentials are resolved only during provider calls. They
    // must never be stored in or returned by a user's editable configuration.
    return {
        ...configuration,
        geminiApiKey: configuration.geminiApiKey || GEMINI_API_KEY,
        geminiProvidedByServer: usesServerGemini,
        openSubtitlesApiKey: configuration.openSubtitlesApiKey || OPENSUBTITLES_API_KEY,
        scsManifestToken: configuration.scsManifestToken || SCS_MANIFEST_TOKEN,
        wyzieApiKey: configuration.wyzieApiKey || WYZIE_API_KEY,
        subDlApiKey: configuration.subDlApiKey || SUBDL_API_KEY,
        subSourceApiKey: configuration.subSourceApiKey || SUBSOURCE_API_KEY
    };
}

function targetLanguageCode() { return runtimeConfiguration().targetLanguage; }
function targetLanguageName() { return runtimeConfiguration().targetLanguageName; }
function geminiModels() { return runtimeConfiguration().geminiModels; }
function sourceLanguageGroups() { return runtimeConfiguration().sourceLanguageGroups; }
function providerLanguageCodeList() {
    return sourceLanguageGroups().flat();
}

function clampInteger(value, minimum, maximum, fallback) {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed)
        ? Math.min(maximum, Math.max(minimum, parsed))
        : fallback;
}

function booleanSetting(value, fallback) {
    if (typeof value === "boolean") return value;
    if (/^(1|true|yes|on)$/i.test(safeText(value))) return true;
    if (/^(0|false|no|off)$/i.test(safeText(value))) return false;
    return fallback;
}

function normalizedTranslationInstructions(value, fallback) {
    if (value === undefined || value === null) return fallback;
    return safeText(value)
        .replace(/\r\n?/g, "\n")
        .trim()
        .slice(0, MAX_TRANSLATION_INSTRUCTIONS_LENGTH);
}

function normalizedRuntimeConfiguration(input = {}, token = "") {
    const targetLanguage = TARGET_LANGUAGES[safeText(input.targetLanguage).toLowerCase()]
        ? safeText(input.targetLanguage).toLowerCase()
        : DEFAULT_TARGET_LANGUAGE_CODE;
    const configuredModels = (Array.isArray(input.geminiModels)
        ? input.geminiModels
        : safeText(input.geminiModels).split(","))
        .map(value => safeText(value).trim())
        .filter(value => /^gemini-[a-z0-9.-]+$/i.test(value));
    const legacyBatchSetting = safeText(input.translationBatchSetting || "auto")
        .trim()
        .toLowerCase();
    const configuredCueCeiling = clampInteger(
        input.translationMaxCuesPerBatch, 25, 500, TRANSLATION_MAX_CUES_PER_BATCH
    );
    const effectiveCueCeiling = /^\d{2,4}$/.test(legacyBatchSetting)
        ? Math.min(
            configuredCueCeiling,
            clampInteger(legacyBatchSetting, 25, 500, configuredCueCeiling)
        )
        : configuredCueCeiling;

    return Object.freeze({
        token: safeText(token),
        targetLanguage,
        targetLanguageName: TARGET_LANGUAGES[targetLanguage],
        geminiApiKey: safeText(input.geminiApiKey).trim(),
        geminiModels: configuredModels.length ? configuredModels.slice(0, 5) : GEMINI_MODELS,
        translationInstructions: normalizedTranslationInstructions(
            input.translationInstructions,
            DEFAULT_TRANSLATION_INSTRUCTIONS
        ),
        hashGracePeriodSeconds: clampInteger(input.hashGracePeriodSeconds, 0, 60, HASH_GRACE_PERIOD_SECONDS),
        openSubtitlesApiKey: safeText(input.openSubtitlesApiKey).trim(),
        scsManifestToken: safeText(input.scsManifestToken).trim(),
        wyzieApiKey: safeText(input.wyzieApiKey).trim(),
        subDlApiKey: safeText(input.subDlApiKey).trim(),
        subSourceApiKey: safeText(input.subSourceApiKey).trim(),
        enableV3Plus: booleanSetting(input.enableV3Plus, ENABLE_V3_PLUS),
        // Source selection is deliberately not a user setting. Searching the
        // complete supported set maximizes the chance of finding matching
        // timings, while Gemini auto-detects the chosen subtitle language.
        sourceLanguageGroups: DEFAULT_SOURCE_LANGUAGE_GROUPS.map(
            group => Object.freeze([...group])
        ),
        allowUnconfirmedFallback: booleanSetting(input.allowUnconfirmedFallback, ALLOW_UNCONFIRMED_FALLBACK),
        allowNoHashFallback: booleanSetting(input.allowNoHashFallback, ALLOW_NO_HASH_FALLBACK),
        preferEnglishSource: booleanSetting(input.preferEnglishSource, PREFER_ENGLISH_SOURCE),
        useSrtFormat: booleanSetting(input.useSrtFormat, USE_SRT_SUBTITLE_FORMAT),
        translationTargetInputTokens: clampInteger(
            input.translationTargetInputTokens, 1000, 50000, TRANSLATION_TARGET_INPUT_TOKENS
        ),
        translationMaxCuesPerBatch: clampInteger(
            effectiveCueCeiling, 25, 500, 200
        ),
        timingFingerprintCandidateLimit: clampInteger(
            input.timingFingerprintCandidateLimit, 2, 20, 8
        ),
        timingFingerprintDownloadConcurrency: clampInteger(
            input.timingFingerprintDownloadConcurrency, 1, 4, 2
        ),
        optionalProviderTimeoutMs: clampInteger(
            input.optionalProviderTimeoutSeconds, 5, 60, 12
        ) * 1000,
        subtitleDownloadTimeoutMs: clampInteger(
            input.subtitleDownloadTimeoutSeconds, 5, 60, 20
        ) * 1000,
        geminiBatchTimeoutMs: clampInteger(
            input.geminiBatchTimeoutSeconds, 15, 180, 30
        ) * 1000,
        geminiAllTimeoutMs: clampInteger(
            input.geminiAllTimeoutSeconds, 30, 600, 180
        ) * 1000
    });
}

const activeStreamStateByConfiguration = new Map();
const ACTIVE_CONFIGURATION_STATE_MAX_ENTRIES = 250;

function runtimeConfigurationKey() {
    return safeText(runtimeConfiguration().token || "environment");
}

function activeStreamState(configurationKey = runtimeConfigurationKey()) {
    if (!activeStreamStateByConfiguration.has(configurationKey)) {
        activeStreamStateByConfiguration.set(configurationKey, {
            currentStreamKey: null,
            generation: 0,
            touchedAt: Date.now()
        });
    }

    const state = activeStreamStateByConfiguration.get(configurationKey);
    state.touchedAt = Date.now();

    while (activeStreamStateByConfiguration.size > ACTIVE_CONFIGURATION_STATE_MAX_ENTRIES) {
        const oldestKey = [...activeStreamStateByConfiguration.entries()]
            .sort((a, b) => a[1].touchedAt - b[1].touchedAt)[0]?.[0];
        if (!oldestKey || oldestKey === configurationKey) break;
        activeStreamStateByConfiguration.get(oldestKey)?.hashGrace?.cancel();
        activeStreamStateByConfiguration.delete(oldestKey);
    }

    return state;
}
// Stremio can send the hash request while the no-hash translation is still
// running. Keep that first-stage selection available so an unconfirmed hash
// retry does not replace a usable provisional result with an empty response.
const provisionalTranslations = new Map();
const readyTranslationsByContent = new Map();
const PROVISIONAL_TRANSLATION_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const PROVISIONAL_TRANSLATION_MAX_ENTRIES = 100;
const READY_TRANSLATION_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const READY_TRANSLATION_MAX_ENTRIES = 250;

function pruneProvisionalTranslations() {
    const now = Date.now();

    for (const [streamKey, record] of provisionalTranslations) {
        if (now - record.createdAt > PROVISIONAL_TRANSLATION_MAX_AGE_MS) {
            provisionalTranslations.delete(streamKey);
        }
    }

    while (provisionalTranslations.size > PROVISIONAL_TRANSLATION_MAX_ENTRIES) {
        provisionalTranslations.delete(provisionalTranslations.keys().next().value);
    }
}

const CACHE_DIR = serverSettings.cacheDirectory;
fs.mkdirSync(CACHE_DIR, { recursive: true });
const READY_SELECTION_INDEX_FILE = path.join(CACHE_DIR, "ready-selections.json");
const VERIFIED_RELEASE_INDEX_FILE = path.join(CACHE_DIR, "verified-release-matches.json");
let readySelectionIndexLoaded = false;
let verifiedReleaseIndexLoaded = false;
const verifiedReleaseMatches = new Map();

const manifest = {
    id: "com.synclingo.stremio",
    version: APP_VERSION,
    name: "SyncLingo",
    description:
        "Release-aware multilingual subtitles with timestamp-preserving translation",
    resources: ["subtitles"],
    types: ["movie", "series"],
    catalogs: [],
    idPrefixes: ["tt"],
    behaviorHints: {
        configurable: true,
        configurationRequired: true
    }
};

const builder = new addonBuilder(manifest);
const inFlightTranslations = new Map();
const activeTranslationJobs = new Map();
const subtitleSourceTextCache = new Map();
const subtitleSourceTextInFlight = new Map();
const SUBTITLE_SOURCE_TEXT_CACHE_MAX_ENTRIES = 50;

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function sleepWithSignal(ms, signal) {
    if (!signal) return sleep(ms);
    if (signal.aborted) return Promise.reject(backgroundCancellationError());

    return new Promise((resolve, reject) => {
        const timeoutId = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timeoutId);
            signal.removeEventListener("abort", onAbort);
            reject(backgroundCancellationError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
    });
}

function waitForPromiseWithSignal(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(backgroundCancellationError());

    return new Promise((resolve, reject) => {
        const finish = callback => value => {
            signal.removeEventListener("abort", onAbort);
            callback(value);
        };
        const onAbort = () => {
            signal.removeEventListener("abort", onAbort);
            reject(backgroundCancellationError());
        };

        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(finish(resolve), finish(reject));
    });
}

function backgroundCancellationError() {
    const error = new Error(
        "Translation cancelled because a different stream became active."
    );
    error.code = "BACKGROUND_CANCELLED";
    return error;
}

function linkedAbortSignal(externalSignal, timeoutMs) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    let onExternalAbort = null;

    if (externalSignal) {
        onExternalAbort = () => controller.abort();
        if (externalSignal.aborted) {
            controller.abort();
        } else {
            externalSignal.addEventListener("abort", onExternalAbort, { once: true });
        }
    }

    return {
        signal: controller.signal,
        cleanup() {
            clearTimeout(timeoutId);
            if (externalSignal && onExternalAbort) {
                externalSignal.removeEventListener("abort", onExternalAbort);
            }
        }
    };
}

function cancelTranslationJob(cacheKey, job, reason) {
    console.log(
        `Cancelling incomplete translation (${reason}): ` +
        `${job.sourceName || cacheKey.slice(0, 12)}.`
    );
    job.controller.abort();

    // Partial cue output is deliberately not resumable after a stream/source
    // switch. Completed .vtt files are never removed.
    try {
        fs.unlinkSync(job.progressFile);
    } catch (error) {
        if (error?.code !== "ENOENT") {
            console.warn(`Could not remove cancelled translation progress: ${error.message}`);
        }
    }
    job.progressRemoved = true;

    // Allow a new request for the same source to start immediately rather
    // than joining the promise that is being cancelled.
    if (inFlightTranslations.get(cacheKey) === job.promise) {
        inFlightTranslations.delete(cacheKey);
    }
    if (activeTranslationJobs.get(cacheKey)?.promise === job.promise) {
        activeTranslationJobs.delete(cacheKey);
    }
}

function cancelStaleTranslationJobs(configurationKey, generation) {
    for (const [cacheKey, job] of activeTranslationJobs) {
        if (
            job.configurationKey !== configurationKey ||
            job.generation === generation
        ) {
            continue;
        }
        cancelTranslationJob(cacheKey, job, "different stream became active");
    }
}

function cancelSupersededTranslationForStream(streamKey, nextCacheKey) {
    let cancelled = 0;
    for (const [cacheKey, job] of activeTranslationJobs) {
        if (job.streamKey !== streamKey || cacheKey === nextCacheKey) continue;
        cancelTranslationJob(cacheKey, job, "hash selected a better source");
        cancelled++;
    }
    return cancelled;
}

function sha256(value) {
    return crypto.createHash("sha256").update(value).digest("hex");
}

function makeStreamKey(type, id, extra) {
    // Do NOT include videoHash here. Stremio often requests subtitles first
    // without a hash, then repeats the SAME stream request once the hash has
    // been calculated. That must not cancel the translation already in progress.
    return sha256(JSON.stringify({
        configuration: runtimeConfigurationKey(),
        type,
        id,
        filename: safeText(extra?.filename),
        videoSize: safeText(extra?.videoSize)
    }));
}

function base64UrlEncode(value) {
    return Buffer.from(value, "utf8").toString("base64url");
}

const TRANSLATION_URL_SECRET = serverSettings.secret;

function translationUrlSignature(encodedPayload) {
    return crypto
        .createHmac("sha256", TRANSLATION_URL_SECRET)
        .update(encodedPayload)
        .digest("base64url");
}

function validTranslationUrlSignature(encodedPayload, suppliedSignature) {
    const expected = Buffer.from(translationUrlSignature(encodedPayload), "utf8");
    const supplied = Buffer.from(safeText(suppliedSignature), "utf8");
    return expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
}

function writeTextFileSyncAtomic(targetFile, text) {
    const temporaryFile =
        `${targetFile}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
        fs.writeFileSync(temporaryFile, text, "utf8");
        fs.renameSync(temporaryFile, targetFile);
    } catch (error) {
        try {
            fs.unlinkSync(temporaryFile);
        } catch {}
        throw error;
    }
}

const CONFIGURATION_DIRECTORY = process.env.CONFIGURATION_DIRECTORY
    ? path.resolve(process.env.CONFIGURATION_DIRECTORY)
    : path.join(CACHE_DIR, "configurations");
fs.mkdirSync(CONFIGURATION_DIRECTORY, { recursive: true });
const configurationEncryptionKey = crypto
    .createHash("sha256")
    .update(TRANSLATION_URL_SECRET)
    .update("configuration-v1")
    .digest();
const runtimeConfigurationCache = new Map();
const RUNTIME_CONFIGURATION_CACHE_MAX_ENTRIES = 250;
const configurationLastTouchedAt = new Map();
const CONFIGURATION_TOUCH_INTERVAL_MS = 60 * 60 * 1000;

function cacheRuntimeConfiguration(token, configuration) {
    // Reinserting moves a recently used configuration to the end of the Map.
    runtimeConfigurationCache.delete(token);
    runtimeConfigurationCache.set(token, configuration);
    while (runtimeConfigurationCache.size > RUNTIME_CONFIGURATION_CACHE_MAX_ENTRIES) {
        runtimeConfigurationCache.delete(runtimeConfigurationCache.keys().next().value);
    }
}

function configurationFilePath(token) {
    return path.join(CONFIGURATION_DIRECTORY, `${token}.json.enc`);
}

function configurationFilesSync() {
    return fs.readdirSync(CONFIGURATION_DIRECTORY, { withFileTypes: true })
        .filter(entry => entry.isFile() && /^[A-Za-z0-9_-]{32}\.json\.enc$/.test(entry.name))
        .map(entry => path.join(CONFIGURATION_DIRECTORY, entry.name));
}

function configurationStorageStatsSync() {
    let bytes = 0;
    const files = configurationFilesSync();
    for (const file of files) {
        try {
            bytes += fs.statSync(file).size;
        } catch {}
    }
    return { entries: files.length, bytes };
}

function removeRuntimeConfigurationState(token, reason = "revoked") {
    runtimeConfigurationCache.delete(token);
    configurationLastTouchedAt.delete(token);
    activeStreamStateByConfiguration.get(token)?.hashGrace?.cancel();
    activeStreamStateByConfiguration.delete(token);

    for (const [cacheKey, job] of activeTranslationJobs) {
        if (job.configurationKey === token) {
            cancelTranslationJob(cacheKey, job, `configuration ${reason}`);
        }
    }

    if (typeof configuredRouterCache !== "undefined") {
        for (const cacheKey of configuredRouterCache.keys()) {
            if (cacheKey.startsWith(`${token}|`)) configuredRouterCache.delete(cacheKey);
        }
    }
}

function deleteRuntimeConfiguration(token, reason = "revoked") {
    const normalizedToken = safeText(token).trim();
    if (!/^[A-Za-z0-9_-]{32}$/.test(normalizedToken)) return false;

    let removed = false;
    try {
        fs.unlinkSync(configurationFilePath(normalizedToken));
        removed = true;
    } catch (error) {
        if (error?.code !== "ENOENT") throw error;
    }
    removeRuntimeConfigurationState(normalizedToken, reason);
    return removed;
}

function pruneExpiredConfigurationsSync() {
    if (!CONFIGURATION_MAX_AGE_MS) return 0;
    const cutoff = Date.now() - CONFIGURATION_MAX_AGE_MS;
    let removed = 0;

    for (const file of configurationFilesSync()) {
        try {
            const stats = fs.statSync(file);
            if (stats.mtimeMs >= cutoff) continue;
            const token = path.basename(file, ".json.enc");
            fs.unlinkSync(file);
            removeRuntimeConfigurationState(token, "expired");
            removed++;
        } catch (error) {
            if (error?.code !== "ENOENT") {
                console.warn(`Could not inspect expired configuration: ${error.message}`);
            }
        }
    }
    return removed;
}

function touchRuntimeConfiguration(token, targetFile) {
    const now = Date.now();
    if (now - (configurationLastTouchedAt.get(token) || 0) < CONFIGURATION_TOUCH_INTERVAL_MS) {
        return;
    }
    configurationLastTouchedAt.set(token, now);
    const current = new Date(now);
    fs.utimes(targetFile, current, current, () => {});
}

function encryptedConfigurationText(configuration) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", configurationEncryptionKey, iv);
    const ciphertext = Buffer.concat([
        cipher.update(JSON.stringify(configuration), "utf8"),
        cipher.final()
    ]);
    return JSON.stringify({
        version: 1,
        iv: iv.toString("base64url"),
        tag: cipher.getAuthTag().toString("base64url"),
        data: ciphertext.toString("base64url")
    });
}

function decryptedConfigurationText(text) {
    const envelope = JSON.parse(text);
    if (envelope?.version !== 1) throw new Error("Unsupported configuration version.");
    const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        configurationEncryptionKey,
        Buffer.from(envelope.iv, "base64url")
    );
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64url"));
    return JSON.parse(Buffer.concat([
        decipher.update(Buffer.from(envelope.data, "base64url")),
        decipher.final()
    ]).toString("utf8"));
}

function persistedRuntimeConfiguration(configuration) {
    return {
        ...configuration,
        sourceLanguageGroups: configuration.sourceLanguageGroups.map(group => [...group]),
        geminiModels: [...configuration.geminiModels]
    };
}

function saveRuntimeConfiguration(input) {
    const token = crypto.randomBytes(24).toString("base64url");
    const configuration = normalizedRuntimeConfiguration(input, token);
    if (!configuration.geminiApiKey && !GEMINI_API_KEY) {
        throw new Error("A Gemini API key is required unless the server provides one.");
    }
    const secretLimits = {
        geminiApiKey: 512,
        openSubtitlesApiKey: 512,
        scsManifestToken: 4096,
        wyzieApiKey: 512,
        subDlApiKey: 512,
        subSourceApiKey: 512
    };
    for (const [field, maximumLength] of Object.entries(secretLimits)) {
        if (configuration[field].length > maximumLength) {
            throw new Error(`${field} is longer than the supported limit.`);
        }
    }

    pruneExpiredConfigurationsSync();
    const encryptedText = encryptedConfigurationText(
        persistedRuntimeConfiguration(configuration)
    );
    const storage = configurationStorageStatsSync();
    const requiredBytes = Buffer.byteLength(encryptedText, "utf8");
    if (
        storage.entries >= CONFIGURATION_MAX_ENTRIES ||
        storage.bytes + requiredBytes > CONFIGURATION_MAX_STORAGE_BYTES
    ) {
        const error = new Error(
            "Configuration storage is full. Delete an older configuration or increase the server limit."
        );
        error.status = 507;
        throw error;
    }

    const targetFile = configurationFilePath(token);
    writeTextFileSyncAtomic(targetFile, encryptedText);
    cacheRuntimeConfiguration(token, configuration);
    configurationLastTouchedAt.set(token, Date.now());
    return configuration;
}

function loadRuntimeConfiguration(token) {
    const normalizedToken = safeText(token).trim();
    if (!/^[A-Za-z0-9_-]{32}$/.test(normalizedToken)) return null;
    const targetFile = configurationFilePath(normalizedToken);
    try {
        const stats = fs.statSync(targetFile);
        if (
            CONFIGURATION_MAX_AGE_MS &&
            Date.now() - stats.mtimeMs > CONFIGURATION_MAX_AGE_MS
        ) {
            deleteRuntimeConfiguration(normalizedToken, "expired");
            return null;
        }
    } catch {
        removeRuntimeConfigurationState(normalizedToken, "missing");
        return null;
    }

    if (runtimeConfigurationCache.has(normalizedToken)) {
        const cached = runtimeConfigurationCache.get(normalizedToken);
        cacheRuntimeConfiguration(normalizedToken, cached);
        touchRuntimeConfiguration(normalizedToken, targetFile);
        return cached;
    }

    try {
        const stored = decryptedConfigurationText(
            fs.readFileSync(
                targetFile,
                "utf8"
            )
        );
        const targetLanguage = TARGET_LANGUAGES[stored.targetLanguage]
            ? stored.targetLanguage
            : DEFAULT_TARGET_LANGUAGE_CODE;
        const legacyBatchSetting = safeText(stored.translationBatchSetting).trim();
        const storedCueCeiling = clampInteger(
            stored.translationMaxCuesPerBatch, 25, 500, 200
        );
        const migratedCueCeiling = /^\d{2,4}$/.test(legacyBatchSetting)
            ? Math.min(
                storedCueCeiling,
                clampInteger(legacyBatchSetting, 25, 500, storedCueCeiling)
            )
            : storedCueCeiling;
        const configuration = Object.freeze({
            ...stored,
            token: normalizedToken,
            targetLanguage,
            targetLanguageName: TARGET_LANGUAGES[targetLanguage],
            geminiModels: Object.freeze(
                (Array.isArray(stored.geminiModels) ? stored.geminiModels : GEMINI_MODELS)
                    .filter(value => /^gemini-[a-z0-9.-]+$/i.test(safeText(value)))
                    .slice(0, 5)
            ),
            // Older saved configurations may contain a user-selected subset.
            // Ignore it so every installation now searches all languages.
            sourceLanguageGroups: Object.freeze(
                DEFAULT_SOURCE_LANGUAGE_GROUPS.map(
                    group => Object.freeze([...group])
                )
            ),
            useSrtFormat: booleanSetting(stored.useSrtFormat, true),
            translationMaxCuesPerBatch: migratedCueCeiling,
            translationInstructions: normalizedTranslationInstructions(
                stored.translationInstructions,
                DEFAULT_TRANSLATION_INSTRUCTIONS
            ),
            hashGracePeriodSeconds: clampInteger(stored.hashGracePeriodSeconds, 0, 60, 15)
        });
        cacheRuntimeConfiguration(normalizedToken, configuration);
        touchRuntimeConfiguration(normalizedToken, targetFile);
        return configuration;
    } catch (error) {
        console.warn(`Could not load configuration ${normalizedToken.slice(0, 8)}...: ${error.message}`);
        return null;
    }
}

function editableRuntimeConfiguration(configuration) {
    return {
        targetLanguage: configuration.targetLanguage,
        geminiApiKey: configuration.geminiApiKey,
        geminiModels: [...configuration.geminiModels],
        translationInstructions: configuration.translationInstructions,
        hashGracePeriodSeconds: configuration.hashGracePeriodSeconds,
        openSubtitlesApiKey: configuration.openSubtitlesApiKey,
        scsManifestToken: configuration.scsManifestToken,
        wyzieApiKey: configuration.wyzieApiKey,
        subDlApiKey: configuration.subDlApiKey,
        subSourceApiKey: configuration.subSourceApiKey,
        enableV3Plus: configuration.enableV3Plus,
        allowUnconfirmedFallback: configuration.allowUnconfirmedFallback,
        allowNoHashFallback: configuration.allowNoHashFallback,
        preferEnglishSource: configuration.preferEnglishSource,
        useSrtFormat: configuration.useSrtFormat,
        translationTargetInputTokens: configuration.translationTargetInputTokens,
        translationMaxCuesPerBatch: configuration.translationMaxCuesPerBatch,
        timingFingerprintCandidateLimit: configuration.timingFingerprintCandidateLimit,
        timingFingerprintDownloadConcurrency:
            configuration.timingFingerprintDownloadConcurrency,
        optionalProviderTimeoutSeconds: configuration.optionalProviderTimeoutMs / 1000,
        subtitleDownloadTimeoutSeconds: configuration.subtitleDownloadTimeoutMs / 1000,
        geminiBatchTimeoutSeconds: configuration.geminiBatchTimeoutMs / 1000,
        geminiAllTimeoutSeconds: configuration.geminiAllTimeoutMs / 1000
    };
}

function base64UrlDecode(value) {
    return Buffer.from(value, "base64url").toString("utf8");
}

function safeText(value) {
    return String(value == null ? "" : value);
}

function normalizeVideoHash(value) {
    const hash = safeText(value).trim().toLowerCase();
    return /^[a-f0-9]{16}$/.test(hash) ? hash : "";
}

function parseNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function cleanExtra(extra) {
    const result = {};
    for (const [key, value] of Object.entries(extra || {})) {
        if (value != null && value !== "") result[key] = String(value);
    }
    return result;
}

function v3PlusConfiguredBase(languageGroup) {
    const languagePart = languageGroup.join("%7C");
    const optionsPart =
        "ai-translated=true%7Cfrom=all%7Cauto-adjustment=false";

    return `${V3_PLUS_ROOT.replace(/\/+$/, "")}/${languagePart}/${optionsPart}`;
}

function buildUpstreamUrl(base, type, id, extra) {
    const extras = new URLSearchParams(cleanExtra(extra)).toString();
    return `${base.replace(/\/+$/, "")}/subtitles/${encodeURIComponent(type)}/${encodeURIComponent(id)}` +
        `${extras ? `/${extras}` : ""}.json`;
}

async function fetchJson(url) {
    const response = await fetch(url, {
        headers: {
            accept: "application/json",
            "user-agent": `SyncLingo/${APP_VERSION}`
        },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
    });

    if (!response.ok) {
        let body = "";
        try {
            body = (await response.text()).trim();
        } catch {}

        const error = new Error(
            `Upstream subtitle request failed: HTTP ${response.status}` +
            (body ? ` - ${body.slice(0, 300)}` : "")
        );
        error.status = response.status;
        error.responseBody = body;
        throw error;
    }

    return response.json();
}

async function queryV3PlusLanguageGroup(languageGroup, type, id, extra, depth = 0) {
    const filtered = languageGroup.filter(
        language => !unsupportedV3PlusLanguages.has(language)
    );

    if (!filtered.length) return [];

    const groupKey = filtered.join("|");
    const base = v3PlusConfiguredBase(filtered);
    const url = buildUpstreamUrl(base, type, id, extra);
    const indent = "  ".repeat(depth);

    console.log(
        `${indent}V3 Plus query [${filtered.join(",")}]: ${url}`
    );

    try {
        const payload = await fetchJson(url);
        const subtitles = Array.isArray(payload.subtitles)
            ? payload.subtitles
            : [];

        validV3PlusLanguageGroups.set(groupKey, true);

        console.log(
            `${indent}V3 Plus [${filtered.join(",")}] OK: ` +
            `${subtitles.length} subtitle(s)`
        );

        return subtitles.map(subtitle => {
            const hashMatch = explicitHashMatch(subtitle, extra.videoHash);
            return {
                ...subtitle,
                _provider: "v3-plus",
                _matchType: hashMatch ? "exact-hash" : "provider-ranked",
                _hashEvidence: hashMatch ? "v3-plus:m=h" : ""
            };
        });
    } catch (error) {
        // V3 Plus returns HTTP 400 when a configured language code is invalid.
        // Split the group recursively so one unsupported code does not discard
        // every valid language in that group.
        if (error.status === 400 && filtered.length > 1) {
            console.warn(
                `${indent}V3 Plus rejected group [${filtered.join(",")}] with HTTP 400. ` +
                `Splitting it to isolate unsupported language code(s)...`
            );

            const midpoint = Math.ceil(filtered.length / 2);
            const left = filtered.slice(0, midpoint);
            const right = filtered.slice(midpoint);

            const [leftResults, rightResults] = await Promise.all([
                queryV3PlusLanguageGroup(left, type, id, extra, depth + 1),
                queryV3PlusLanguageGroup(right, type, id, extra, depth + 1)
            ]);

            return [...leftResults, ...rightResults];
        }

        if (error.status === 400 && filtered.length === 1) {
            const badLanguage = filtered[0];
            unsupportedV3PlusLanguages.add(badLanguage);

            console.warn(
                `${indent}V3 Plus language "${badLanguage}" is not accepted by this addon. ` +
                `It will be skipped for the rest of this server session.`
            );

            if (error.responseBody) {
                console.warn(
                    `${indent}Provider response: ${error.responseBody.slice(0, 300)}`
                );
            }

            return [];
        }

        console.warn(
            `${indent}V3 Plus group [${filtered.join(",")}] failed: ${error.message}`
        );
        return [];
    }
}

async function fetchOfficialV3Candidates(type, id, extra) {
    const url = buildUpstreamUrl(OFFICIAL_V3_ROOT, type, id, extra);
    console.log(`Official V3 query: ${url}`);

    try {
        const payload = await fetchJson(url);
        const subtitles = Array.isArray(payload.subtitles)
            ? payload.subtitles
            : [];

        console.log(
            `Official V3 OK: ${subtitles.length} subtitle(s) across provider languages`
        );
        return subtitles.map(subtitle => {
            const hashMatch = explicitHashMatch(subtitle, extra.videoHash);
            return {
                ...subtitle,
                _provider: "official-v3",
                _matchType: hashMatch ? "exact-hash" : "provider-ranked",
                _hashEvidence: hashMatch ? "official-v3:m=h" : ""
            };
        });
    } catch (error) {
        console.warn(`Official V3 failed: ${error.message}`);
        return [];
    }
}

function providerMediaParts(type, id) {
    const parts = safeText(id).split(":");
    const episode = type === "series" && parts.length >= 3;

    return {
        imdbId: parts[0],
        season: episode ? parseNumber(parts[1]) : null,
        episode: episode ? parseNumber(parts[2]) : null,
        isEpisode: episode
    };
}

function numericImdbId(value) {
    const candidate = safeText(value).trim().replace(/^tt/i, "");
    return /^\d+$/.test(candidate) ? candidate : "";
}

function providerLanguageCodes() {
    return [...new Set(providerLanguageCodeList().map(value => safeText(value).toLowerCase()))];
}

function subDlLanguageCodes() {
    const special = {
        "pt-br": "BR_PT",
        pob: "BR_PT",
        ptbr: "BR_PT"
    };
    return [...new Set(providerLanguageCodes().map(code => special[code] || code.toUpperCase()))];
}

function providerLanguageNames() {
    const names = {
        en: "english", et: "estonian", es: "spanish", fr: "french", de: "german",
        it: "italian", fi: "finnish", sv: "swedish", no: "norwegian", da: "danish",
        nl: "dutch", pl: "polish", cs: "czech", hu: "hungarian", ro: "romanian",
        tr: "turkish", ru: "russian", uk: "ukrainian", ar: "arabic", he: "hebrew",
        el: "greek", bg: "bulgarian", sr: "serbian", hr: "croatian", sl: "slovenian",
        sk: "slovak", mk: "macedonian", sq: "albanian", ja: "japanese", ko: "korean",
        id: "indonesian", vi: "vietnamese", th: "thai", ms: "malay", hi: "hindi",
        bn: "bengali", fa: "farsi_persian"
    };

    return [...new Set(providerLanguageCodes().map(code => names[code]).filter(Boolean))];
}

async function fetchProviderJson(url, options = {}) {
    const response = await fetch(url, {
        method: options.method || "GET",
        headers: {
            accept: "application/json",
            "user-agent": `SyncLingo/${APP_VERSION}`,
            ...(options.headers || {})
        },
        body: options.body,
        redirect: "follow",
        signal: AbortSignal.timeout(
            options.timeout || runtimeConfiguration().optionalProviderTimeoutMs
        )
    });

    if (!response.ok) {
        const body = (await response.text().catch(() => "")).trim();
        const error = new Error(
            `${options.provider || "Subtitle provider"} request failed: HTTP ${response.status}` +
            (body ? ` - ${body.slice(0, 240)}` : "")
        );
        error.status = response.status;
        throw error;
    }

    return response.json();
}

function normalizeProviderUrl(value, fallbackRoot = "") {
    const raw = safeText(value).trim();
    if (!raw) return "";

    try {
        return new URL(raw, fallbackRoot || undefined).toString();
    } catch {
        return "";
    }
}

function mapProviderSubtitle(provider, subtitle, defaults = {}) {
    const url = normalizeProviderUrl(
        subtitle?.url || subtitle?.download_url || subtitle?.downloadUrl || subtitle?.link,
        defaults.root
    );
    if (!url) return null;

    const language = safeText(
        subtitle?.lang || subtitle?.language || subtitle?.lang_code || defaults.language || "unknown"
    );
    const explicitHash =
        subtitle?.moviehash_match === true ||
        subtitle?.movieHashMatch === true ||
        subtitle?.hash_match === true ||
        subtitle?.hashMatch === true;

    return {
        id: `${provider}:${safeText(subtitle?.id || subtitle?.sub_id || url)}`,
        sub_id: subtitle?.sub_id || subtitle?.id,
        url,
        lang: language,
        title: subtitle?.title || subtitle?.release || subtitle?.release_name ||
            subtitle?.file_name || subtitle?.filename || subtitle?.name ||
            `${provider} subtitle`,
        moviehash_match: explicitHash,
        hash_match: explicitHash,
        _provider: provider,
        _matchType: explicitHash ? "exact-hash" : "provider-ranked"
    };
}

async function fetchStremioCommunityCandidates(type, id, extra) {
    const scsManifestToken = runtimeConfiguration().scsManifestToken;
    if (!scsManifestToken) return [];

    const stremioType = type === "series" ? "series" : "movie";
    const query = new URLSearchParams();
    query.set("videoHash", extra.videoHash);
    if (extra.videoSize) query.set("videoSize", extra.videoSize);
    if (extra.filename) query.set("filename", extra.filename);

    const token = scsManifestToken.replace(/^\/+|\/+$/g, "");
    const url = `${SCS_ROOT.replace(/\/+$/, "")}/${token}/subtitles/${stremioType}/` +
        `${encodeURIComponent(id)}/${query.toString()}.json`;

    console.log(`Community Subtitles query: ${url.replace(token, "<token>")}`);

    try {
        const payload = await fetchProviderJson(url, { provider: "Community Subtitles" });
        const subtitles = Array.isArray(payload?.subtitles) ? payload.subtitles : [];
        const results = subtitles
            .map(subtitle => mapProviderSubtitle("community", subtitle, { root: SCS_ROOT }))
            .filter(Boolean);

        console.log(`Community Subtitles OK: ${results.length} candidate(s)`);
        return results;
    } catch (error) {
        console.warn(`Community Subtitles failed: ${error.message}`);
        return [];
    }
}

function mapOpenSubtitlesApiMetadata(payload, options = {}) {
    const videoSize = parseNumber(options.videoSize);
    const exactHashOnly = options.exactHashOnly === true;
    const sizeQuery = options.sizeQuery === true;

    return (Array.isArray(payload?.data) ? payload.data : [])
        .map(item => {
            const attributes = item?.attributes || {};
            const files = Array.isArray(attributes.files) ? attributes.files : [];
            const firstFile = files[0] || {};
            const fileIds = files
                .map(file => safeText(file?.file_id))
                .filter(Boolean);
            const identity = item?.id || fileIds[0];
            if (!identity) return null;

            // `moviehash_match=only` is an explicit server-side guarantee even
            // if an individual response record omits the redundant boolean.
            const hashMatch = exactHashOnly || attributes.moviehash_match === true;
            const returnedMovieByteSize = parseNumber(
                attributes.moviebytesize ||
                attributes.movie_byte_size ||
                attributes.video_size ||
                firstFile.moviebytesize ||
                firstFile.movie_byte_size ||
                firstFile.video_size
            );
            const explicitSizeMatch = Boolean(
                videoSize &&
                returnedMovieByteSize &&
                returnedMovieByteSize === videoSize
            );

            return {
                id: String(identity),
                sub_id: String(identity),
                lang: attributes.language || "unknown",
                title: attributes.release || firstFile.file_name ||
                    attributes.feature_details?.title || "OpenSubtitles API",
                release: attributes.release || "",
                file_name: firstFile.file_name || "",
                moviehash_match: hashMatch,
                hash_match: hashMatch,
                moviebytesize: returnedMovieByteSize || "",
                fps: parseNumber(attributes.fps),
                ratings: parseNumber(attributes.ratings),
                download_count: parseNumber(attributes.download_count),
                from_trusted: attributes.from_trusted === true,
                hearing_impaired: attributes.hearing_impaired === true,
                machine_translated: attributes.machine_translated === true,
                ai_translated: attributes.ai_translated === true,
                legacy_subtitle_id: attributes.legacy_subtitle_id || "",
                feature_details: attributes.feature_details || null,
                featureTitle: attributes.feature_details?.title || "",
                featureMovieName: attributes.feature_details?.movie_name || "",
                featureImdbId: attributes.feature_details?.imdb_id || "",
                featureTmdbId: attributes.feature_details?.tmdb_id || "",
                featureYear: attributes.feature_details?.year || "",
                _openSubtitlesFileId: fileIds[0] || "",
                _openSubtitlesFileIds: fileIds,
                _openSubtitlesHashMatch: hashMatch,
                // A generic query containing moviebytesize is useful evidence,
                // but is not itself proof that each returned record matched it.
                _openSubtitlesSizeQuery: sizeQuery,
                _openSubtitlesSizeIdMatch: explicitSizeMatch,
                _openSubtitlesSearchMode: options.searchMode || "metadata",
                _provider: "opensubtitles-api"
            };
        })
        .filter(Boolean);
}

async function queryOpenSubtitlesApiMetadata(query, options = {}) {
    const label = options.label || "metadata";
    const allPages = options.allPages === true;
    const maximumPages = allPages ? 10 : 1;

    try {
        const metadata = [];
        let page = 1;
        let totalPages = 1;
        let totalCount = null;

        do {
            const pageQuery = new URLSearchParams(query);
            if (page > 1) pageQuery.set("page", String(page));

            // Metadata-only by design: this addon never calls /download.
            const payload = await fetchProviderJson(
                `${OPENSUBTITLES_API_ROOT}/subtitles?${pageQuery.toString()}`,
                {
                    provider: `OpenSubtitles API ${label}`,
                    headers: { "api-key": runtimeConfiguration().openSubtitlesApiKey }
                }
            );
            metadata.push(...mapOpenSubtitlesApiMetadata(payload, options));
            totalPages = Math.max(1, parseNumber(payload?.total_pages) || 1);
            totalCount = parseNumber(payload?.total_count);
            page++;
        } while (page <= totalPages && page <= maximumPages);

        console.log(
            `OpenSubtitles API ${label} OK: ${metadata.length} result(s), ` +
            `${Math.min(totalPages, maximumPages)}/${totalPages} page(s)` +
            `${totalCount != null ? `, total=${totalCount}` : ""}`
        );
        if (allPages && totalPages > maximumPages) {
            console.warn(
                `OpenSubtitles API ${label} has ${totalPages} pages; ` +
                `stopped after safety limit ${maximumPages}.`
            );
        }
        return metadata;
    } catch (error) {
        console.warn(`OpenSubtitles API ${label} failed: ${error.message}`);
        return [];
    }
}

function mergeOpenSubtitlesApiMetadata(groups) {
    const byId = new Map();

    for (const record of groups.flat()) {
        const key = safeText(record?.sub_id || record?.id);
        if (!key) continue;

        const existing = byId.get(key);
        if (!existing) {
            byId.set(key, record);
            continue;
        }

        byId.set(key, {
            ...existing,
            ...record,
            _openSubtitlesFileIds: [...new Set([
                ...(existing._openSubtitlesFileIds || []),
                ...(record._openSubtitlesFileIds || [])
            ])],
            _openSubtitlesHashMatch: Boolean(
                existing._openSubtitlesHashMatch || record._openSubtitlesHashMatch
            ),
            moviehash_match: Boolean(
                existing.moviehash_match || record.moviehash_match
            ),
            hash_match: Boolean(existing.hash_match || record.hash_match),
            _openSubtitlesSizeQuery: Boolean(
                existing._openSubtitlesSizeQuery || record._openSubtitlesSizeQuery
            ),
            _openSubtitlesSizeIdMatch: Boolean(
                existing._openSubtitlesSizeIdMatch || record._openSubtitlesSizeIdMatch
            )
        });
    }

    return [...byId.values()];
}

async function fetchOpenSubtitlesApiMetadata(type, id, extra) {
    const videoHash = normalizeVideoHash(extra.videoHash);
    const videoSize = parseNumber(extra.videoSize);

    if (
        !runtimeConfiguration().openSubtitlesApiKey ||
        (!videoHash && !(videoSize && videoSize > 0))
    ) {
        return { candidates: [], metadata: [] };
    }

    const requests = [];

    if (videoHash) {
        // Search all languages. Restricting this request to configured source
        // languages can hide the only exact hash record (for example `pob`).
        const hashQuery = new URLSearchParams({
            moviehash: videoHash,
            moviehash_match: "only"
        });
        requests.push(queryOpenSubtitlesApiMetadata(hashQuery, {
            label: "exact-hash",
            exactHashOnly: true,
            allPages: true,
            searchMode: "exact-hash"
        }));
    }

    const media = providerMediaParts(type, id);
    const apiImdbId = numericImdbId(media.imdbId);
    if (videoSize && videoSize > 0 && apiImdbId) {
        const fallbackQuery = new URLSearchParams({
            languages: providerLanguageCodes().join(","),
            moviebytesize: String(videoSize)
        });

        if (media.isEpisode) {
            fallbackQuery.set("parent_imdb_id", apiImdbId);
            fallbackQuery.set("season_number", String(media.season));
            fallbackQuery.set("episode_number", String(media.episode));
        } else {
            fallbackQuery.set("imdb_id", apiImdbId);
        }

        requests.push(queryOpenSubtitlesApiMetadata(fallbackQuery, {
            label: "media+size",
            videoSize,
            sizeQuery: true,
            searchMode: "media+size"
        }));
    } else if (!videoHash && !apiImdbId) {
        console.warn("OpenSubtitles API skipped: no numeric IMDb ID was available.");
    }

    const metadata = mergeOpenSubtitlesApiMetadata(await Promise.all(requests));
    console.log(
        `OpenSubtitles API combined: ${metadata.length} unique metadata record(s), ` +
        `${metadata.filter(item => item._openSubtitlesHashMatch).length} exact hash match(es), ` +
        `${metadata.filter(item => item._openSubtitlesSizeIdMatch).length} explicit size match(es) ` +
        "(metadata-only; no OpenSubtitles downloads)"
    );
    return { candidates: [], metadata };
}

function openSubtitlesApiNames(subtitle) {
    return [
        subtitle?.title,
        subtitle?.release,
        subtitle?.file_name,
        subtitle?.filename,
        subtitle?.subtitleFileName,
        subtitle?.movieReleaseName
    ].map(safeText).filter(Boolean);
}

function openSubtitlesFileIds(subtitle) {
    const values = [
        subtitle?._openSubtitlesFileId,
        ...(Array.isArray(subtitle?._openSubtitlesFileIds)
            ? subtitle._openSubtitlesFileIds
            : []),
        subtitle?.file_id,
        subtitle?.fileId
    ].map(safeText).filter(Boolean);

    for (const candidateUrl of [subtitle?.url, subtitle?._officialUrl]) {
        const match = safeText(candidateUrl).match(/\/file\/(\d+)(?:[/?#]|$)/);
        if (match) values.push(match[1]);
    }

    return [...new Set(values)];
}

function openSubtitlesRecordMatchQuality(candidate, record) {
    const candidateFileIds = openSubtitlesFileIds(candidate);
    const recordFileIds = openSubtitlesFileIds(record);
    if (candidateFileIds.some(value => recordFileIds.includes(value))) {
        return { level: 5, type: "exact-file" };
    }

    const candidateProvider = safeText(candidate?._provider).toLowerCase();
    const candidateIsOpenSubtitles =
        candidateProvider.includes("official-v3") ||
        candidateProvider.includes("v3-plus");

    const candidateIds = [candidate?.sub_id, candidate?.id]
        .map(value => safeText(value).replace(/^opensubtitles-api:/, ""))
        .filter(Boolean);
    const recordIds = [record?.sub_id, record?.id, record?.legacy_subtitle_id]
        .map(value => safeText(value))
        .filter(Boolean);

    if (
        candidateIsOpenSubtitles &&
        candidateIds.some(value => recordIds.includes(value))
    ) {
        return { level: 4, type: "exact-id" };
    }

    const candidateNames = openSubtitlesApiNames(candidate);
    const recordNames = openSubtitlesApiNames(record);
    if (!candidateNames.length || !recordNames.length) {
        return { level: 0, type: "none" };
    }

    const candidateNormalized = candidateNames
        .map(normalizedReleaseCore)
        .filter(Boolean);
    const recordNormalized = recordNames
        .map(normalizedReleaseCore)
        .filter(Boolean);
    if (candidateNormalized.some(name => recordNormalized.includes(name))) {
        return { level: 3, type: "exact-release" };
    }

    const candidateWithoutGroup = candidateNames
        .map(releaseNameWithoutGroup)
        .filter(Boolean);
    const recordWithoutGroup = recordNames
        .map(releaseNameWithoutGroup)
        .filter(Boolean);
    if (candidateWithoutGroup.some(name => recordWithoutGroup.includes(name))) {
        return { level: 2, type: "release-without-group" };
    }

    const candidateEpisode = episodeMarker(candidateNames[0]);
    const recordEpisode = episodeMarker(recordNames[0]);
    if (candidateEpisode?.key && recordEpisode?.key && candidateEpisode.key !== recordEpisode.key) {
        return { level: 0, type: "episode-conflict" };
    }

    const fuzzy = candidateNames.some(candidateName => recordNames.some(recordName => {
        const a = tokenSet(candidateName);
        const b = tokenSet(recordName);
        const intersection = [...a].filter(token => b.has(token)).length;
        const union = new Set([...a, ...b]).size;
        return union > 0 && intersection / union >= 0.8;
    }));

    return fuzzy
        ? { level: 1, type: "strong-overlap" }
        : { level: 0, type: "none" };
}

function enrichWithOpenSubtitlesApiMetadata(subtitles, metadata) {
    if (!Array.isArray(metadata) || !metadata.length) return subtitles;

    let enriched = 0;
    let hashEnriched = 0;
    let sizeIdEnriched = 0;
    let sizeQueryEnriched = 0;
    const results = subtitles.map(candidate => {
        const matches = metadata
            .map(record => ({
                record,
                quality: openSubtitlesRecordMatchQuality(candidate, record)
            }))
            .filter(match => match.quality.level > 0)
            .sort((a, b) =>
                b.quality.level - a.quality.level ||
                Number(b.record._openSubtitlesHashMatch) -
                    Number(a.record._openSubtitlesHashMatch) ||
                Number(b.record._openSubtitlesSizeIdMatch) -
                    Number(a.record._openSubtitlesSizeIdMatch)
            );
        const best = matches[0];
        if (!best) return candidate;

        const { record, quality } = best;

        enriched++;
        // A hash match belongs to one specific OpenSubtitles record. Never
        // transfer that evidence merely because another subtitle has the same
        // release name: independently uploaded language files can have
        // different timings even when their release labels are identical.
        const hashMatch = Boolean(
            record._openSubtitlesHashMatch === true && quality.level >= 4
        );
        const sizeIdMatch = Boolean(
            record._openSubtitlesSizeIdMatch && quality.level >= 3
        );
        const sizeQueryMatch = Boolean(
            record._openSubtitlesSizeQuery && quality.level >= 2
        );
        if (hashMatch) hashEnriched++;
        if (sizeIdMatch) sizeIdEnriched++;
        if (sizeQueryMatch) sizeQueryEnriched++;

        return {
            ...candidate,
            ...(hashMatch
                ? {
                    moviehash_match: true,
                    hash_match: true,
                    _matchType: "exact-hash",
                    _officialApiHashMatch: true,
                    _hashEvidence: candidate._hashEvidence ||
                        "opensubtitles-api:exact-id"
                }
                : (sizeIdMatch ? { _matchType: "size-id" } : {})),
            ...(sizeIdMatch ? { _officialApiSizeIdMatch: true } : {}),
            ...(sizeQueryMatch ? { _officialApiSizeQueryMatch: true } : {}),
            _officialApiRecordMatch: quality.type,
            _officialApiRelease: record.release || record.file_name || "",
            _officialApiTitle: record.featureTitle || record.featureMovieName || "",
            _officialApiFileName: record.file_name || "",
            _officialApiFps: record.fps,
            _officialApiTrusted: record.from_trusted,
            _officialApiSubtitleId: record.sub_id || record.id,
            _officialApiFileId: record._openSubtitlesFileId
        };
    });

    console.log(
        `OpenSubtitles API metadata associated with ${enriched} candidate(s) by file/ID/release ` +
        `(hash=${hashEnriched}, explicit-size=${sizeIdEnriched}, ` +
        `size-query=${sizeQueryEnriched}).`
    );
    return results;
}

async function fetchWyzieCandidates(type, id, extra) {
    const wyzieApiKey = runtimeConfiguration().wyzieApiKey;
    if (!wyzieApiKey) return [];

    const media = providerMediaParts(type, id);
    const query = new URLSearchParams({
        id: media.imdbId,
        key: wyzieApiKey,
        language: providerLanguageCodes().join(","),
        format: "srt",
        source: "all"
    });
    if (media.isEpisode) {
        query.set("season", String(media.season));
        query.set("episode", String(media.episode));
    }

    const url = `https://sub.wyzie.io/search?${query.toString()}`;
    console.log("Wyzie query: https://sub.wyzie.io/search?...redacted");

    try {
        const payload = await fetchProviderJson(url, { provider: "Wyzie" });
        const subtitles = Array.isArray(payload)
            ? payload
            : (Array.isArray(payload?.results) ? payload.results : []);
        const results = subtitles
            .map(subtitle => mapProviderSubtitle("wyzie", subtitle, { root: "https://sub.wyzie.io" }))
            .filter(Boolean);

        console.log(`Wyzie OK: ${results.length} candidate(s)`);
        return results;
    } catch (error) {
        console.warn(`Wyzie failed: ${error.message}`);
        return [];
    }
}

async function fetchSubDlCandidates(type, id, extra) {
    const subDlApiKey = runtimeConfiguration().subDlApiKey;
    if (!subDlApiKey) return [];

    const media = providerMediaParts(type, id);
    const query = new URLSearchParams({
        api_key: subDlApiKey,
        imdb_id: media.imdbId,
        languages: subDlLanguageCodes().join(","),
        subs_per_page: "30"
    });

    if (media.isEpisode) {
        query.set("type", "tv");
        query.set("season_number", String(media.season));
        query.set("episode_number", String(media.episode));
    } else {
        query.set("type", "movie");
    }

    const url = `https://api.subdl.com/api/v1/subtitles?${query.toString()}`;
    console.log("SubDL query: https://api.subdl.com/api/v1/subtitles?...redacted");

    try {
        const payload = await fetchProviderJson(url, { provider: "SubDL" });
        const subtitles = Array.isArray(payload?.subtitles) ? payload.subtitles : [];
        const results = subtitles
            .map(subtitle => mapProviderSubtitle("subdl", subtitle, { root: "https://dl.subdl.com" }))
            .filter(Boolean);

        console.log(`SubDL OK: ${results.length} candidate(s)`);
        return results;
    } catch (error) {
        console.warn(`SubDL failed: ${error.message}`);
        return [];
    }
}

async function fetchSubSourceCandidates(type, id, extra) {
    const subSourceApiKey = runtimeConfiguration().subSourceApiKey;
    if (!subSourceApiKey) return [];

    const media = providerMediaParts(type, id);
    const headers = {
        "X-API-Key": subSourceApiKey,
        "api-key": subSourceApiKey
    };
    const base = "https://api.subsource.net/api/v1";

    try {
        const movieQuery = new URLSearchParams({
            searchType: "imdb",
            imdb: media.imdbId
        });
        if (media.season != null) movieQuery.set("season", String(media.season));

        const moviePayload = await fetchProviderJson(
            `${base}/movies/search?${movieQuery.toString()}`,
            { provider: "SubSource", headers }
        );
        const movies = Array.isArray(moviePayload)
            ? moviePayload
            : (Array.isArray(moviePayload?.data) ? moviePayload.data : []);
        const movieId = movies[0]?.id || movies[0]?.movieId;
        if (!movieId) return [];

        const query = new URLSearchParams({
            movieId: String(movieId),
            sort: "popular",
            limit: "100",
            language: providerLanguageNames().join(",")
        });
        const payload = await fetchProviderJson(
            `${base}/subtitles?${query.toString()}`,
            { provider: "SubSource", headers }
        );
        const subtitles = Array.isArray(payload)
            ? payload
            : (Array.isArray(payload?.subtitles)
                ? payload.subtitles
                : (Array.isArray(payload?.data) ? payload.data : []));
        const results = subtitles
            .map(subtitle => mapProviderSubtitle("subsource", subtitle, { root: base }))
            .filter(Boolean);

        console.log(`SubSource OK: ${results.length} candidate(s)`);
        return results;
    } catch (error) {
        console.warn(`SubSource failed: ${error.message}`);
        return [];
    }
}

async function fetchOptionalProviderCandidates(type, id, extra) {
    const [officialApiResult, community, wyzie, subdl, subsource] = await Promise.all([
        fetchOpenSubtitlesApiMetadata(type, id, extra),
        fetchStremioCommunityCandidates(type, id, extra),
        fetchWyzieCandidates(type, id, extra),
        fetchSubDlCandidates(type, id, extra),
        fetchSubSourceCandidates(type, id, extra)
    ]);

    return {
        officialApi: officialApiResult.candidates,
        officialApiMetadata: officialApiResult.metadata,
        community,
        wyzie,
        subdl,
        subsource
    };
}

function subtitleIdentity(subtitle) {
    if (!subtitle) return "";

    const provider = safeText(subtitle._provider).toLowerCase();
    const isOpenSubtitlesRecord = ["official-v3", "v3-plus"].includes(provider);
    const namespace = isOpenSubtitlesRecord
        ? "opensubtitles"
        : (provider || "unknown-provider");

    if (subtitle.sub_id != null) {
        return `${namespace}:sub:${subtitle.sub_id}`;
    }

    const id = safeText(subtitle.id);
    const idMatch = id.match(/(?:v3\+\||^)(\d{5,})(?:\||$)/);
    if (idMatch) return `${namespace}:sub:${idMatch[1]}`;

    try {
        const url = new URL(subtitle.url);
        const subId = url.searchParams.get("sub_id");
        if (subId) return `${namespace}:sub:${subId}`;
    } catch {}

    return `${namespace}:url:${safeText(subtitle.url || subtitle.id)}`;
}

function mergeSubtitleRecords(base, enrichment) {
    if (!base) return enrichment;
    if (!enrichment) return base;

    const merged = { ...base };

    for (const [key, value] of Object.entries(enrichment)) {
        if (
            value !== null &&
            value !== undefined &&
            value !== "" &&
            (merged[key] === null ||
             merged[key] === undefined ||
             merged[key] === "" ||
             key === "title" ||
             key === "from_trusted")
        ) {
            merged[key] = value;
        }
    }

    merged.moviehash_match = Boolean(
        base.moviehash_match || enrichment.moviehash_match
    );
    merged.hash_match = Boolean(base.hash_match || enrichment.hash_match);
    merged._hashEvidence =
        enrichment._matchType === "exact-hash"
            ? (enrichment._hashEvidence || base._hashEvidence || "provider")
            : (base._hashEvidence || enrichment._hashEvidence || "");

    // Keep whichever URL explicitly confirms the current movie hash later.
    // When neither does, prefer the official V3 URL because it has already
    // proven to work reliably for subtitle downloads.
    merged._officialUrl = base.url;
    merged._v3PlusUrl = enrichment.url;
    merged._providerUrls = [
        ...(Array.isArray(base._providerUrls) ? base._providerUrls : []),
        ...(Array.isArray(enrichment._providerUrls) ? enrichment._providerUrls : []),
        base.url,
        enrichment.url
    ].filter(Boolean).filter((value, index, values) => values.indexOf(value) === index);

    if (enrichment._matchType === "exact-hash") {
        merged._preferredUrl = enrichment.url;
    } else if (base._matchType === "exact-hash") {
        merged._preferredUrl = base._preferredUrl || base.url;
    }

    return merged;
}

function mergeProviderCandidates(...providerLists) {
    const byKey = new Map();

    for (const list of providerLists) {
        for (const subtitle of Array.isArray(list) ? list : []) {
            const key = subtitleIdentity(subtitle);
            if (!key) continue;

            if (byKey.has(key)) {
                const existing = byKey.get(key);
                const merged = mergeSubtitleRecords(existing, subtitle);
                merged._provider = `${existing._provider || "provider"}+${subtitle._provider || "provider"}`;
                merged._matchType =
                    existing._matchType === "exact-hash" || subtitle._matchType === "exact-hash"
                        ? "exact-hash"
                        : (existing._matchType || subtitle._matchType || "provider-ranked");
                byKey.set(key, merged);
            } else {
                byKey.set(key, { ...subtitle });
            }
        }
    }

    return [...byKey.values()];
}

async function fetchAllV3PlusCandidates(type, id, extra) {
    if (!runtimeConfiguration().enableV3Plus) {
        return [];
    }

    const requests = sourceLanguageGroups().map(languageGroup =>
        queryV3PlusLanguageGroup(languageGroup, type, id, extra)
    );

    const groups = await Promise.all(requests);
    const merged = [];
    const seen = new Set();

    for (const subtitles of groups) {
        for (const subtitle of subtitles) {
            if (!subtitle?.url) continue;

            const key =
                safeText(subtitle.sub_id || subtitle.id || subtitle.url);

            if (seen.has(key)) continue;
            seen.add(key);
            merged.push(subtitle);
        }
    }

    if (unsupportedV3PlusLanguages.size) {
        console.log(
            `V3 Plus unsupported language codes currently skipped: ` +
            `${[...unsupportedV3PlusLanguages].join(", ")}`
        );
    }

    return merged;
}

function subtitleName(subtitle) {
    if (!subtitle) return "";
    const direct =
        subtitle.title ||
        subtitle.release ||
        subtitle.file_name ||
        subtitle.filename ||
        subtitle.subtitleFileName ||
        subtitle.movieReleaseName ||
        subtitle.label ||
        subtitle.id ||
        "";

    if (direct) return safeText(direct);

    try {
        return new URL(subtitle.url).pathname.split("/").filter(Boolean).pop() || "";
    } catch {
        return "";
    }
}

function normalizeRelease(value) {
    return safeText(value)
        .replace(/\.[a-z0-9]{2,5}$/i, "")
        .toLowerCase()
        .replace(/h[ ._-]?264|x264|avc/g, " h264 ")
        .replace(/h[ ._-]?265|x265|hevc/g, " h265 ")
        .replace(/web[ ._-]?dl/g, " webdl ")
        .replace(/web[ ._-]?rip/g, " webrip ")
        .replace(/blu[ ._-]?ray|bdrip|brrip/g, " bluray ")
        .replace(/dolby[ ._-]?digital[ ._-]?plus|e[ ._-]?ac[ ._-]?3/g, " ddp ")
        .replace(/ddp[ ._-]?([0-9.]+)/g, " ddp$1 ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

function tokenSet(value) {
    return new Set(normalizeRelease(value).split(/\s+/).filter(Boolean));
}

const RELEASE_LANGUAGE_SUFFIX_TOKENS = new Set([
    "en", "eng", "et", "est", "es", "spa", "spn", "fr", "fre", "fra",
    "de", "ger", "deu", "it", "ita", "fi", "fin", "sv", "swe", "no", "nor",
    "da", "dan", "nl", "nld", "dut", "pl", "pol", "cs", "cze", "ces",
    "hu", "hun", "ro", "ron", "rum", "tr", "tur", "ru", "rus", "uk", "ukr",
    "ar", "ara", "he", "heb", "el", "ell", "gre", "bg", "bul", "sr", "srp",
    "hr", "hrv", "sl", "slv", "sk", "slo", "slk", "mk", "mkd", "sq", "sqi",
    "ja", "jpn", "ko", "kor", "id", "ind", "vi", "vie", "th", "tha", "ms", "msa",
    "may", "hi", "hin", "bn", "ben", "fa", "fas", "per", "pt", "por", "pob"
]);

const RELEASE_ANNOTATION_SUFFIX_TOKENS = new Set([
    "cc", "sdh", "forced", "hearing", "impaired", "subtitle", "subtitles", "sub", "subs"
]);

function stripReleaseSuffixTokens(tokens) {
    const result = [...tokens];
    while (
        result.length &&
        (RELEASE_LANGUAGE_SUFFIX_TOKENS.has(result[result.length - 1]) ||
            RELEASE_ANNOTATION_SUFFIX_TOKENS.has(result[result.length - 1]))
    ) {
        result.pop();
    }
    return result;
}

function normalizedReleaseCore(value) {
    return stripReleaseSuffixTokens(normalizeRelease(value).split(/\s+/).filter(Boolean)).join(" ");
}

function detectReleaseGroup(value) {
    const base = safeText(value).replace(/\.[a-z0-9]{2,5}$/i, "");
    const parts = base.split("-");
    if (parts.length < 2) return "";

    const tailTokens = stripReleaseSuffixTokens(
        normalizeRelease(parts[parts.length - 1]).split(/\s+/).filter(Boolean)
    );
    return tailTokens.length === 1 ? tailTokens[0] : "";
}

function releaseNameWithoutGroup(value) {
    const group = detectReleaseGroup(value);
    const tokens = normalizedReleaseCore(value).split(/\s+/).filter(Boolean);
    if (!group) return tokens.join(" ");
    return tokens.filter(token => token !== group).join(" ");
}

function technicalReleaseMatchTier(streamFilename, candidateName) {
    const streamSource = releaseSourceFamily(streamFilename);
    const candidateSource = releaseSourceFamily(candidateName);
    const streamResolution = releaseResolution(streamFilename);
    const candidateResolution = releaseResolution(candidateName);

    if (
        !streamSource ||
        !candidateSource ||
        streamSource !== candidateSource ||
        !streamResolution ||
        !candidateResolution ||
        streamResolution !== candidateResolution
    ) {
        return 0;
    }

    const streamCodec = releaseCodec(streamFilename);
    const candidateCodec = releaseCodec(candidateName);

    // A known conflicting codec is evidence against the technical match.
    if (streamCodec && candidateCodec && streamCodec !== candidateCodec) {
        return 0;
    }

    // Full technical agreement is stronger than family/resolution alone.
    if (streamCodec && candidateCodec) return 1;

    // Codec is often omitted from subtitle filenames, so retain a weaker
    // technical tier when family and resolution still agree.
    return 0.5;
}

function releaseMatchTier(streamFilename, candidateName) {
    const streamCore = normalizedReleaseCore(streamFilename);
    const candidateCore = normalizedReleaseCore(candidateName);
    if (!streamCore || !candidateCore) return 0;

    if (streamCore === candidateCore) return 3;

    if (
        releaseNameWithoutGroup(streamFilename) &&
        releaseNameWithoutGroup(streamFilename) === releaseNameWithoutGroup(candidateName)
    ) {
        return 2;
    }

    return technicalReleaseMatchTier(streamFilename, candidateName);
}

const EPISODE_TITLE_TECHNICAL_TOKENS = new Set([
    "2160p", "1440p", "1080p", "720p", "576p", "480p",
    "webdl", "webrip", "bluray", "bdrip", "brrip", "dvdrip",
    "hdtv", "remux", "h264", "h265", "av1", "mpeg2",
    "aac", "ac3", "dd", "ddp", "atvp", "amzn", "amazon",
    "nf", "netflix", "dsnp", "disney", "hmax", "max", "hulu",
    "pcok", "hdr", "dv", "sdr", "10bit", "8bit", "proper", "repack"
]);

function episodeMarker(value) {
    const normalized = normalizeRelease(value);
    const seasonEpisode = normalized.match(/\bs(\d{1,2})e(\d{1,3})\b/);
    if (seasonEpisode) {
        return {
            key: `s${Number(seasonEpisode[1])}e${Number(seasonEpisode[2])}`,
            tail: normalized.slice(seasonEpisode.index + seasonEpisode[0].length)
        };
    }

    const xFormat = normalized.match(/\b(\d{1,2})x(\d{1,3})(?:x\d{1,3})?\b/);
    if (xFormat) {
        return {
            key: `s${Number(xFormat[1])}e${Number(xFormat[2])}`,
            tail: normalized.slice(xFormat.index + xFormat[0].length)
        };
    }

    return null;
}

function episodeTitleTokenSet(value) {
    const marker = episodeMarker(value);
    if (!marker) return { key: "", tokens: new Set() };

    const tokens = marker.tail
        .split(/\s+/)
        .map(token => token.trim())
        .filter(Boolean);

    const titleTokens = [];
    for (const token of tokens) {
        if (EPISODE_TITLE_TECHNICAL_TOKENS.has(token)) break;
        if (/^\d{3,4}$/.test(token)) continue;
        titleTokens.push(token);
    }

    return {
        key: marker.key,
        tokens: new Set(titleTokens.filter(token => token.length > 1))
    };
}

function compareEpisodeTitles(streamFilename, candidateName) {
    const stream = episodeTitleTokenSet(streamFilename);
    const candidate = episodeTitleTokenSet(candidateName);

    if (!stream.key || !candidate.key || stream.key !== candidate.key) {
        return { known: false, match: null, score: 0 };
    }

    if (!stream.tokens.size || !candidate.tokens.size) {
        return { known: false, match: null, score: 0 };
    }

    const intersection = [...stream.tokens].filter(token => candidate.tokens.has(token)).length;
    const union = new Set([...stream.tokens, ...candidate.tokens]).size;
    const similarity = union ? intersection / union : 0;

    if (similarity === 0) {
        return { known: true, match: false, score: -300 };
    }

    return {
        known: true,
        match: similarity >= 0.5,
        score: Math.round(similarity * 80)
    };
}

function candidateTimingGroup(subtitle) {
    return safeText(
        subtitle?._timingCluster ||
        subtitle?.g ||
        subtitle?.timingGroup ||
        subtitle?.subTSGroup ||
        subtitle?.SubTSGroup
    ).trim();
}

function buildTimingGroupStats(subtitles) {
    const stats = new Map();

    for (const subtitle of Array.isArray(subtitles) ? subtitles : []) {
        const group = candidateTimingGroup(subtitle);
        if (!group) continue;

        const current = stats.get(group) || { count: 0, languages: new Set() };
        current.count++;
        current.languages.add(
            safeText(subtitle.lang || subtitle.language || subtitle.lang_code).toLowerCase()
        );
        stats.set(group, current);
    }

    return stats;
}

function timingGroupBonus(subtitle, stats, totalCandidates) {
    const group = candidateTimingGroup(subtitle);
    if (!group || !stats.has(group) || !totalCandidates) return 0;

    const current = stats.get(group);
    const share = current.count / totalCandidates;

    // The original OpenSubtitles/Stremio implementation gives special
    // treatment to a dominant timing group. Keep this bonus deliberately
    // smaller than title and release evidence so a large unrelated group
    // cannot override a clearly better candidate.
    if (share >= 0.7) return 24;
    if (current.count >= 4) return Math.min(12, current.count - 1);
    if (current.count >= 2) return 3;
    return 0;
}

const SIGNAL_GROUPS = [
    ["webdl", "webrip", "bluray", "dvdrip", "hdtv", "remux"],
    ["2160p", "1440p", "1080p", "720p", "480p"],
    ["h264", "h265", "av1", "mpeg2"],
    ["atvp", "amzn", "nf", "netflix", "dsnp", "hmax", "max", "hulu", "pcok"]
];

const RELEASE_SOURCE_FAMILIES = [
    { key: "bluray", tokens: ["bluray", "bdrip", "brrip"] },
    {
        key: "web",
        tokens: [
            "webdl", "webrip", "web", "atvp", "appletv", "amzn", "amazon",
            "nf", "netflix", "dsnp", "disney", "hmax", "max", "hulu", "pcok"
        ]
    },
    { key: "hdtv", tokens: ["hdtv"] },
    { key: "dvd", tokens: ["dvdrip", "dvd"] },
    { key: "remux", tokens: ["remux"] }
];

function releaseSourceFamily(value) {
    const tokens = tokenSet(value);
    return RELEASE_SOURCE_FAMILIES.find(family =>
        family.tokens.some(token => tokens.has(token))
    )?.key || "";
}

function releaseResolution(value) {
    const match = normalizeRelease(value).match(/\b(2160p|1440p|1080p|720p|576p|480p)\b/);
    return match ? match[1] : "";
}

function releaseCodec(value) {
    const tokens = tokenSet(value);
    return ["h264", "h265", "av1", "mpeg2"].find(codec => tokens.has(codec)) || "";
}

function releaseCompatibilityScore(streamFilename, candidateName) {
    let score = 0;
    const streamSource = releaseSourceFamily(streamFilename);
    const candidateSource = releaseSourceFamily(candidateName);

    if (streamSource && candidateSource) {
        score += streamSource === candidateSource ? 140 : -140;
    } else if (streamSource && !candidateSource) {
        // An unidentified subtitle is weaker evidence than a candidate whose
        // release family is known to differ from the stream, but it should not
        // outrank a well-described candidate merely because it has no tags.
        score -= 80;
    }

    const streamResolution = releaseResolution(streamFilename);
    const candidateResolution = releaseResolution(candidateName);
    if (streamResolution && candidateResolution) {
        score += streamResolution === candidateResolution ? 40 : -20;
    }

    const streamCodec = releaseCodec(streamFilename);
    const candidateCodec = releaseCodec(candidateName);
    if (streamCodec && candidateCodec) {
        score += streamCodec === candidateCodec ? 35 : -15;
    }

    const streamGroup = detectReleaseGroup(streamFilename);
    const candidateGroup = detectReleaseGroup(candidateName);
    if (streamGroup && candidateGroup && streamGroup === candidateGroup) {
        score += 90;
    }

    return score;
}

function hasHardReleaseConflict(streamFilename, candidateName) {
    const streamEpisode = episodeMarker(streamFilename);
    const candidateEpisode = episodeMarker(candidateName);
    if (
        streamEpisode?.key &&
        candidateEpisode?.key &&
        streamEpisode.key !== candidateEpisode.key
    ) {
        return true;
    }

    const streamSource = releaseSourceFamily(streamFilename);
    const candidateSource = releaseSourceFamily(candidateName);
    return Boolean(
        streamSource && candidateSource && streamSource !== candidateSource
    );
}

function compareRankedCandidates(a, b) {
    return Number(b.verifiedReleaseMatch) - Number(a.verifiedReleaseMatch) ||
        b.releaseMatchTier - a.releaseMatchTier ||
        b.releaseCompatibility - a.releaseCompatibility ||
        Number(b.officialSizeIdMatch) - Number(a.officialSizeIdMatch) ||
        Number(b.officialSizeQueryMatch) - Number(a.officialSizeQueryMatch) ||
        b.filenameOverlapScore - a.filenameOverlapScore ||
        b.episodeTitleScore - a.episodeTitleScore ||
        b.timingGroupBonus - a.timingGroupBonus ||
        b.englishPreferenceBonus - a.englishPreferenceBonus ||
        sourceLanguageBonus(b.subtitle.lang || b.subtitle.language || b.subtitle.lang_code) -
            sourceLanguageBonus(a.subtitle.lang || a.subtitle.language || a.subtitle.lang_code) ||
        b.fallbackScore - a.fallbackScore ||
        a.upstreamIndex - b.upstreamIndex;
}

function candidateVideoSize(subtitle) {
    const possible = [
        subtitle.videoSize,
        subtitle.video_size,
        subtitle.moviebytesize,
        subtitle.movieByteSize,
        subtitle.movie_byte_size,
        subtitle.file_size,
        subtitle.filesize
    ];

    for (const value of possible) {
        const n = parseNumber(value);
        if (n && n > 0) return n;
    }
    return null;
}

function explicitHashMatch(subtitle, videoHash) {
    const wanted = normalizeVideoHash(videoHash);
    if (!wanted || !subtitle) return false;

    // `_matchType` is assigned only after a provider response has been
    // evaluated for the current request, and survives safe record merging.
    if (subtitle._matchType === "exact-hash") return true;

    // Official OpenSubtitles V3 uses m="h" for a movie-hash match and
    // m="i" for an IMDb/metadata match. This is the same mapping used by
    // the official V3 addon implementation.
    const matchType = safeText(
        subtitle.m || subtitle.matchType || subtitle.matchedBy || subtitle.matched_by
    ).toLowerCase();
    if (["h", "hash", "moviehash"].includes(matchType)) return true;

    if (
        subtitle.moviehash_match === true ||
        subtitle.movieHashMatch === true ||
        subtitle.hash_match === true
    ) {
        return true;
    }

    const returnedHash =
        subtitle.moviehash ||
        subtitle.movieHash ||
        subtitle.videoHash ||
        subtitle.video_hash;

    if (returnedHash && safeText(returnedHash).toLowerCase() === wanted) {
        return true;
    }

    // OpenSubtitles responses often leave "moviehash": null but mark a real
    // hash match in the subtitle URL itself.
    const urls = [
        subtitle.url,
        subtitle._officialUrl,
        subtitle._v3PlusUrl
    ].filter(Boolean);

    for (const candidateUrl of urls) {
        try {
            const url = new URL(candidateUrl);
            const urlHash = safeText(
                url.searchParams.get("moviehash")
            ).toLowerCase();

            if (urlHash && urlHash === wanted) return true;
        } catch {}
    }

    return false;
}

function sourceLanguageBonus(lang) {
    const value = safeText(lang).toLowerCase();

    // Sync/release score dominates. This only breaks close ties.
    if (["est", "et"].includes(value)) return 12;
    if (["eng", "en"].includes(value)) return 10;
    if (["fin", "fi"].includes(value)) return 5;
    return 0;
}

function isEnglishSource(subtitle) {
    return ["eng", "en"].includes(
        safeText(subtitle?.lang || subtitle?.language || subtitle?.lang_code).toLowerCase()
    );
}

function englishTimingGroupBonus(subtitle, timingGroups) {
    if (!runtimeConfiguration().preferEnglishSource || !isEnglishSource(subtitle)) return 0;

    const group = candidateTimingGroup(subtitle);
    const groupSize = timingGroups.get(group)?.count || 0;

    // English is especially useful as the intermediate language when several
    // subtitles share the same timing family. Keep the bonus below the strong
    // release/episode signals, but large enough to beat a weaker-language
    // candidate in the same group.
    if (group && groupSize >= 2) return 90;
    return 0;
}

function scoreCandidate(subtitle, streamFilename, streamSize) {
    const candidateName = subtitleName(subtitle);
    const a = normalizeRelease(streamFilename);
    const b = normalizeRelease(candidateName);

    if (!b) return -9999;

    let score = 0;

    const episodeTitle = compareEpisodeTitles(streamFilename, candidateName);
    if (episodeTitle.known) score += episodeTitle.score;

    if (a === b) score += 500;

    const streamTokens = tokenSet(streamFilename);
    const subTokens = tokenSet(candidateName);

    const intersection = [...streamTokens].filter(token => subTokens.has(token)).length;
    const union = new Set([...streamTokens, ...subTokens]).size;
    if (union) score += (intersection / union) * 120;

    for (const group of SIGNAL_GROUPS) {
        const streamSignal = group.find(token => streamTokens.has(token));
        if (!streamSignal) continue;

        if (subTokens.has(streamSignal)) {
            score += 32;
        } else if (group.some(token => subTokens.has(token))) {
            score -= 24;
        }
    }

    const streamGroup = detectReleaseGroup(streamFilename);
    const subtitleGroup = detectReleaseGroup(candidateName);
    if (streamGroup && subtitleGroup && streamGroup === subtitleGroup) score += 90;

    // Strong episode-number agreement.
    const streamEp = normalizeRelease(streamFilename).match(/\bs(\d{1,2})e(\d{1,3})\b/);
    const subEp = normalizeRelease(candidateName).match(/\bs(\d{1,2})e(\d{1,3})\b/);
    if (streamEp && subEp) {
        if (streamEp[1] === subEp[1] && streamEp[2] === subEp[2]) score += 120;
        else score -= 300;
    }

    const candidateSize = candidateVideoSize(subtitle);
    if (streamSize && candidateSize) {
        const ratio = Math.abs(candidateSize - streamSize) / streamSize;
        if (candidateSize === streamSize) score += 120;
        else if (ratio <= 0.001) score += 80;
        else if (ratio <= 0.01) score += 40;
        else if (ratio <= 0.05) score += 10;
    }

    // OpenSubtitles metadata search was constrained by the exact media ID,
    // season/episode and moviebytesize. This is useful evidence, but remains
    // below exact release/hash evidence and never changes the candidate's
    // technical compatibility classification.
    if (subtitle._officialApiSizeIdMatch === true) score += 180;
    else if (subtitle._officialApiSizeQueryMatch === true) score += 40;

    if (subtitle._verifiedReleaseMatch === true) score += 350;

    score += sourceLanguageBonus(subtitle.lang || subtitle.language || subtitle.lang_code);
    if (subtitle.from_trusted === true) score += 4;
    if (subtitle.ai_translated === true || subtitle.machine_translated === true) score -= 6;

    return score;
}

function filenameOverlapScore(streamFilename, candidateName) {
    const streamTokens = tokenSet(streamFilename);
    const candidateTokens = tokenSet(candidateName);
    const union = new Set([...streamTokens, ...candidateTokens]).size;
    if (!union) return 0;

    const intersection = [...streamTokens].filter(token => candidateTokens.has(token)).length;
    return (intersection / union) * 120;
}

function candidateKey(subtitle) {
    return safeText(subtitle.url || subtitle.id || subtitleName(subtitle));
}

function rankCandidates(subtitles, extra) {
    const filename = safeText(extra.filename);
    const videoSize = parseNumber(extra.videoSize);
    const videoHash = normalizeVideoHash(extra.videoHash);
    const timingGroups = buildTimingGroupStats(subtitles);
    const totalCandidates = Array.isArray(subtitles) ? subtitles.length : 0;

    const candidates = subtitles
        .filter(sub => sub && sub.url)
        .map((subtitle, upstreamIndex) => {
            const timingGroup = candidateTimingGroup(subtitle);
            const timingGroupSize = timingGroups.get(timingGroup)?.count || 0;
            const groupBonus = timingGroupBonus(subtitle, timingGroups, totalCandidates);
            const englishBonus = englishTimingGroupBonus(subtitle, timingGroups);
            const episodeTitle = compareEpisodeTitles(filename, subtitleName(subtitle));
            const releaseCompatibility = releaseCompatibilityScore(
                filename,
                subtitleName(subtitle)
            );
            const releaseMatch = releaseMatchTier(
                filename,
                subtitleName(subtitle)
            );
            const verifiedReleaseMatch = candidateMatchesVerifiedRelease(
                subtitle,
                extra._verifiedReleaseMatch
            );
            subtitle._verifiedReleaseMatch = verifiedReleaseMatch;

            return {
                subtitle,
                upstreamIndex,
                verifiedReleaseMatch,
                explicitHash: explicitHashMatch(subtitle, videoHash),
                officialSizeIdMatch: subtitle._officialApiSizeIdMatch === true,
                officialSizeQueryMatch: subtitle._officialApiSizeQueryMatch === true,
                timingGroup,
                timingGroupSize,
                timingGroupBonus: groupBonus,
                englishPreferenceBonus: englishBonus,
                releaseMatchTier: releaseMatch,
                releaseCompatibility,
                hardReleaseConflict: hasHardReleaseConflict(
                    filename,
                    subtitleName(subtitle)
                ),
                filenameOverlapScore: filenameOverlapScore(
                    filename,
                    subtitleName(subtitle)
                ),
                episodeTitleScore: episodeTitle.score,
                fallbackScore:
                    scoreCandidate(subtitle, filename, videoSize) +
                    groupBonus +
                    englishBonus,
                episodeTitle
            };
        });

    const exact = candidates.filter(item => item.explicitHash);

    if (videoHash && exact.length) {
        exact.sort((x, y) => compareRankedCandidates(x, y));

        // A hash-marked subtitle can still be a poor translation/source file.
        // Prefer an English peer only when downloaded cue timings produced the
        // exact same fingerprint. A provider's broad `g` group or matching
        // release label alone does not prove that two subtitle files share
        // timings throughout the video.
        const exactBest = exact[0];
        const exactTimingGroup = candidateTimingGroup(exactBest?.subtitle);
        const hasExactTimingCluster = exactTimingGroup.startsWith("fp:");
        const englishPeer = runtimeConfiguration().preferEnglishSource && exactBest &&
            hasExactTimingCluster && !isEnglishSource(exactBest.subtitle)
            ? candidates
                .filter(item =>
                    !item.explicitHash &&
                    item.timingGroup &&
                    item.timingGroup === exactTimingGroup &&
                    item.timingGroupSize >= 2 &&
                    isEnglishSource(item.subtitle) &&
                    item.episodeTitle.match !== false
                )
                .sort((x, y) =>
                    compareRankedCandidates(x, y)
                )[0]
            : null;

        if (englishPeer) {
            const remainder = candidates
                .filter(item => item !== englishPeer)
                .sort((x, y) =>
                    Number(y.explicitHash) - Number(x.explicitHash) ||
                    compareRankedCandidates(x, y)
                );

            return {
                reason: "explicit hash timing group found; preferring English source in that group",
                ranked: [englishPeer, ...remainder],
                hashWasSupplied: true,
                explicitHashFound: true,
                sizeIdConfirmed: false
            };
        }

        const remainder = candidates
            .filter(item => !item.explicitHash)
            .sort((x, y) => compareRankedCandidates(x, y));

        return {
            reason: "explicit movie-hash match",
            ranked: exact.concat(remainder),
            hashWasSupplied: true,
            explicitHashFound: true,
            sizeIdConfirmed: false
        };
    }

    const withoutHardConflicts = candidates.filter(item =>
        !item.hardReleaseConflict || item.verifiedReleaseMatch
    );
    if (withoutHardConflicts.length) {
        candidates.length = 0;
        candidates.push(...withoutHardConflicts);
    }

    candidates.sort((x, y) => compareRankedCandidates(x, y));

    const sizeIdMatchFound = candidates.some(item => item.officialSizeIdMatch);

    // When the strongest timing/release family also contains a viable English
    // subtitle, use English as the translation source. This avoids translating
    // an already-translated subtitle (for example Greek -> German) while
    // retaining the stronger release evidence as the family gate.
    const strongest = candidates[0];
    if (
        runtimeConfiguration().preferEnglishSource &&
        strongest?.timingGroup &&
        strongest.timingGroupSize >= 2 &&
        !isEnglishSource(strongest.subtitle)
    ) {
        const englishPeer = candidates
            .filter(item =>
                item !== strongest &&
                isEnglishSource(item.subtitle) &&
                item.timingGroup === strongest.timingGroup &&
                item.timingGroupSize >= 2 &&
                item.releaseMatchTier >= strongest.releaseMatchTier &&
                item.releaseCompatibility >= strongest.releaseCompatibility &&
                (!item.episodeTitle.known || item.episodeTitle.match)
            )
            .sort((x, y) => compareRankedCandidates(x, y))[0];

        if (englishPeer) {
            return {
                reason: videoHash
                    ? (sizeIdMatchFound
                        ? "no explicit hash match; using OpenSubtitles media-ID + moviebytesize evidence and preferring English source in the strongest timing/release family"
                        : "videoHash supplied but NO explicit hash match; preferring English source in the strongest timing/release family")
                    : (sizeIdMatchFound
                        ? "OpenSubtitles media-ID + moviebytesize evidence; preferring English source in the strongest timing/release family"
                        : "filename/release/videoSize fallback; preferring English source in the strongest timing/release family"),
                ranked: [
                    englishPeer,
                    ...candidates.filter(item => item !== englishPeer)
                ],
                hashWasSupplied: Boolean(videoHash),
                explicitHashFound: false,
                // Do not transfer exact-size confirmation through a provider
                // `g` group. Only the selected record itself, or an exact
                // downloaded timing fingerprint shared with the size-matched
                // record, can carry that evidence to the English peer.
                sizeIdConfirmed: Boolean(
                    englishPeer.officialSizeIdMatch ||
                    (strongest.officialSizeIdMatch &&
                        safeText(englishPeer.timingGroup).startsWith("fp:"))
                )
            };
        }
    }

    return {
        reason: videoHash
            ? (sizeIdMatchFound
                ? "no explicit hash match; using OpenSubtitles media-ID + moviebytesize evidence"
                : "videoHash supplied but NO explicit hash match; using filename/release/videoSize fallback")
            : (sizeIdMatchFound
                ? "using OpenSubtitles media-ID + moviebytesize evidence"
                : "filename/release/videoSize fallback"),
        ranked: candidates,
        hashWasSupplied: Boolean(videoHash),
        explicitHashFound: false,
        sizeIdConfirmed: candidates[0]?.officialSizeIdMatch === true
    };
}

function languageLabel(subtitle) {
    return safeText(subtitle.lang || subtitle.language || subtitle.lang_code || "unknown");
}

function bestSubtitleUrl(subtitle, videoHash = "") {
    const wanted = safeText(videoHash).toLowerCase();
    if (subtitle?._preferredUrl) return subtitle._preferredUrl;
    const urls = [
        subtitle?.url,
        subtitle?._officialUrl,
        subtitle?._v3PlusUrl,
        ...(Array.isArray(subtitle?._providerUrls) ? subtitle._providerUrls : [])
    ].filter(Boolean);

    if (wanted) {
        for (const candidateUrl of urls) {
            try {
                const url = new URL(candidateUrl);
                if (
                    safeText(url.searchParams.get("moviehash")).toLowerCase() === wanted
                ) {
                    return candidateUrl;
                }
            } catch {}
        }
    }

    return subtitle?._officialUrl || subtitle?.url || subtitle?._v3PlusUrl;
}

function makePayload(subtitle, videoHash = "", streamKey = "") {
    return {
        sourceUrl: bestSubtitleUrl(subtitle, videoHash),
        sourceLang: languageLabel(subtitle),
        sourceName: subtitleName(subtitle),
        videoHash: normalizeVideoHash(videoHash),
        sourceId: safeText(subtitle?.sub_id || subtitle?.id),
        configurationToken: runtimeConfigurationKey(),
        targetLanguage: targetLanguageCode(),
        // This makes the returned Stremio URL unique per selected stream.
        // translatePayload intentionally excludes it from its cache key, so
        // identical source subtitles can still reuse the same translation.
        streamKey: safeText(streamKey)
    };
}

function translationCacheKey(payload) {
    const sourceId = safeText(payload.sourceId);
    return sha256(
        JSON.stringify({
            configuration: runtimeConfigurationKey(),
            sourceIdentity: sourceId
                ? `id:${sourceId}`
                : `url:${safeText(payload.sourceUrl)}`,
            sourceName: payload.sourceName,
            sourceLang: payload.sourceLang,
            target: targetLanguageCode(),
            promptVersion: TRANSLATION_PROMPT_VERSION,
            translationInstructions: sha256(
                runtimeConfiguration().translationInstructions
            ),
            batchLimits: {
                targetInputTokens: runtimeConfiguration().translationTargetInputTokens,
                maxCues: runtimeConfiguration().translationMaxCuesPerBatch
            },
            models: geminiModels()
        })
    );
}

// Completed translations are shared by every installation. Only what decides
// the translated text is part of this identity: the exact source subtitle, the
// target language, the translation instructions and the prompt version.
// Installation, batch sizes and model order are left out, so users with the
// default instructions reuse each other's finished work. Custom instructions
// get their own entries, so they never reach other users.
function sharedTranslationCacheKey(payload) {
    const sourceId = safeText(payload.sourceId);
    return sha256(
        JSON.stringify({
            scope: "shared-v1",
            sourceIdentity: sourceId
                ? `id:${sourceId}`
                : `url:${safeText(payload.sourceUrl)}`,
            sourceName: payload.sourceName,
            sourceLang: payload.sourceLang,
            target: targetLanguageCode(),
            promptVersion: TRANSLATION_PROMPT_VERSION,
            translationInstructions: sha256(
                runtimeConfiguration().translationInstructions
            )
        })
    );
}

function legacyTranslationCacheKey(payload) {
    return sha256(
        JSON.stringify({
            configuration: runtimeConfigurationKey(),
            sourceUrl: payload.sourceUrl,
            sourceId: payload.sourceId,
            sourceName: payload.sourceName,
            sourceLang: payload.sourceLang,
            target: targetLanguageCode(),
            promptVersion: TRANSLATION_PROMPT_VERSION,
            translationInstructions: sha256(
                runtimeConfiguration().translationInstructions
            ),
            batchLimits: {
                targetInputTokens: runtimeConfiguration().translationTargetInputTokens,
                maxCues: runtimeConfiguration().translationMaxCuesPerBatch
            },
            models: geminiModels()
        })
    );
}

function makeTranslatedUrl(payload) {
    const encoded = base64UrlEncode(JSON.stringify(payload));
    const signature = translationUrlSignature(encoded);
    const baseUrl = safeText(
        runtimeConfiguration().publicBaseUrl || DEFAULT_PUBLIC_BASE_URL
    ).replace(/\/+$/, "");
    const extension = runtimeConfiguration().useSrtFormat ? "srt" : "vtt";
    return `${baseUrl}/translated/${encoded}.${signature}.${extension}`;
}

function subtitleResponse(subtitles) {
    // Stream-specific source selection must not be hidden by Stremio's HTTP
    // cache. The translation VTT itself remains cached by source identity.
    return {
        subtitles,
        cacheMaxAge: 0
    };
}

function translatedSubtitleEntry(
    payload,
    chosen,
    videoHash = "",
    hashConfirmed = false,
    sizeIdConfirmed = false,
    statusOverride = ""
) {
    const status = statusOverride || (videoHash ? "READY" : "PROVISIONAL");
    const streamSuffix = safeText(payload?.streamKey)
        ? `-S${safeText(payload.streamKey).slice(0, 12)}`
        : "";
    return {
        id:
            `SYNCLINGO-${targetLanguageCode().toUpperCase()}-${status}-${languageLabel(chosen)}-` +
            `${safeText(chosen.sub_id || chosen.id || "source").slice(0, 80)}` +
            `${hashConfirmed ? "-H" : sizeIdConfirmed ? "-SIZE" : ""}${streamSuffix}`,
        url: makeTranslatedUrl(payload),
        lang: targetLanguageCode()
    };
}

function contentCacheKey(type, id) {
    return sha256(JSON.stringify({
        configuration: runtimeConfigurationKey(),
        targetLanguage: targetLanguageCode(),
        type: safeText(type),
        id: safeText(id)
    }));
}

function verifiedReleaseKey(type, id, streamFilename) {
    const release = normalizedReleaseCore(streamFilename);
    if (!release) return "";
    return sha256(JSON.stringify({
        type: safeText(type),
        id: safeText(id),
        release
    }));
}

function loadVerifiedReleaseMatches() {
    if (verifiedReleaseIndexLoaded) return;
    verifiedReleaseIndexLoaded = true;

    try {
        const parsed = JSON.parse(
            fs.readFileSync(VERIFIED_RELEASE_INDEX_FILE, "utf8")
        );
        const usableRecords = [];
        for (const [key, record] of Object.entries(parsed)) {
            if (!record?.sourceName && !record?.sourceId) continue;
            if (record.verificationVersion !== VERIFIED_RELEASE_MAPPING_VERSION) {
                continue;
            }
            const verifiedAt = Number(record.verifiedAt);
            if (
                !Number.isFinite(verifiedAt) ||
                Date.now() - verifiedAt > RELEASE_METADATA_MAX_AGE_MS
            ) {
                continue;
            }
            usableRecords.push([key, record]);
        }
        usableRecords
            .sort((left, right) => Number(right[1].verifiedAt) - Number(left[1].verifiedAt))
            .slice(0, RELEASE_METADATA_MAX_ENTRIES)
            .forEach(([key, record]) => verifiedReleaseMatches.set(key, record));

        if (verifiedReleaseMatches.size !== Object.keys(parsed).length) {
            writeTextFileSyncAtomic(
                VERIFIED_RELEASE_INDEX_FILE,
                JSON.stringify(Object.fromEntries(verifiedReleaseMatches), null, 2)
            );
        }
    } catch {
        // Optional learning cache. Hash matching continues normally when the
        // file does not exist or belongs to an older version.
    }
}

function getVerifiedReleaseMatch(type, id, streamFilename) {
    loadVerifiedReleaseMatches();
    const key = verifiedReleaseKey(type, id, streamFilename);
    return key ? verifiedReleaseMatches.get(key) || null : null;
}

function candidateMatchesVerifiedRelease(subtitle, record) {
    if (!subtitle || !record) return false;

    const candidateIds = [subtitle.sub_id, subtitle.id].map(safeText).filter(Boolean);
    if (record.sourceId && candidateIds.includes(safeText(record.sourceId))) return true;

    if (
        record.sourceName &&
        normalizedReleaseCore(record.sourceName) === normalizedReleaseCore(subtitleName(subtitle))
    ) {
        return true;
    }

    return Boolean(
        record.timingFingerprint &&
        subtitle._timingFingerprint &&
        record.timingFingerprint === subtitle._timingFingerprint
    );
}

function rememberVerifiedReleaseMatch(type, id, streamFilename, subtitle, videoHash) {
    const key = verifiedReleaseKey(type, id, streamFilename);
    if (!key) return;

    loadVerifiedReleaseMatches();
    verifiedReleaseMatches.set(key, {
        verificationVersion: VERIFIED_RELEASE_MAPPING_VERSION,
        sourceId: safeText(subtitle?.sub_id || subtitle?.id),
        sourceName: subtitleName(subtitle),
        sourceLang: languageLabel(subtitle),
        timingFingerprint: safeText(subtitle?._timingFingerprint),
        timingGroup: candidateTimingGroup(subtitle),
        videoHash: normalizeVideoHash(videoHash),
        verifiedAt: Date.now()
    });

    while (verifiedReleaseMatches.size > RELEASE_METADATA_MAX_ENTRIES) {
        const oldestKey = [...verifiedReleaseMatches.entries()]
            .sort((left, right) =>
                Number(left[1].verifiedAt) - Number(right[1].verifiedAt)
            )[0]?.[0];
        if (!oldestKey) break;
        verifiedReleaseMatches.delete(oldestKey);
    }

    try {
        writeTextFileSyncAtomic(
            VERIFIED_RELEASE_INDEX_FILE,
            JSON.stringify(Object.fromEntries(verifiedReleaseMatches), null, 2)
        );
        console.log(
            `Learned hash-verified release mapping for ${safeText(streamFilename)}.`
        );
    } catch (error) {
        console.warn(`Could not persist verified-release index: ${error.message}`);
    }
}

function rememberReadyTranslation(
    contentKey,
    payload,
    chosen,
    hashConfirmed,
    sizeIdConfirmed,
    selectionScore,
    streamFilename,
    videoSize
) {
    readyTranslationsByContent.set(contentKey, {
        payload,
        chosen: cacheSafeSubtitle(chosen),
        hashConfirmed: hashConfirmed === true,
        sizeIdConfirmed: sizeIdConfirmed === true,
        selectionScore: Number.isFinite(selectionScore) ? selectionScore : 0,
        streamFilename: safeText(streamFilename),
        videoSize: safeText(videoSize),
        createdAt: Date.now()
    });
    pruneReadyTranslations();
    persistReadyTranslationIndex();
}

function pruneReadyTranslations() {
    const now = Date.now();

    for (const [key, record] of readyTranslationsByContent) {
        if (now - Number(record?.createdAt) > READY_TRANSLATION_MAX_AGE_MS) {
            readyTranslationsByContent.delete(key);
        }
    }

    while (readyTranslationsByContent.size > READY_TRANSLATION_MAX_ENTRIES) {
        readyTranslationsByContent.delete(
            readyTranslationsByContent.keys().next().value
        );
    }
}

function cacheSafeSubtitle(subtitle) {
    const source = subtitle || {};
    return {
        title: safeText(source.title),
        release: safeText(source.release),
        file_name: safeText(source.file_name),
        filename: safeText(source.filename),
        subtitleFileName: safeText(source.subtitleFileName),
        movieReleaseName: safeText(source.movieReleaseName),
        label: safeText(source.label),
        lang: safeText(source.lang),
        language: safeText(source.language),
        lang_code: safeText(source.lang_code),
        sub_id: safeText(source.sub_id),
        id: safeText(source.id)
    };
}

function persistReadyTranslationIndex() {
    try {
        const serialized = Object.fromEntries(
            [...readyTranslationsByContent.entries()].map(([key, record]) => [
                key,
                {
                    payload: record.payload,
                    chosen: cacheSafeSubtitle(record.chosen),
                    hashConfirmed: record.hashConfirmed === true,
                    sizeIdConfirmed: record.sizeIdConfirmed === true,
                    scoringVersion: SELECTION_SCORING_VERSION,
                    selectionScore: record.selectionScore,
                    streamFilename: record.streamFilename,
                    videoSize: record.videoSize,
                    createdAt: record.createdAt
                }
            ])
        );
        writeTextFileSyncAtomic(
            READY_SELECTION_INDEX_FILE,
            JSON.stringify(serialized, null, 2)
        );
    } catch (error) {
        console.warn(`Could not persist ready-selection index: ${error.message}`);
    }
}

function streamParametersDiffer(currentFilename, cachedFilename) {
    const current = {
        family: releaseSourceFamily(currentFilename),
        resolution: releaseResolution(currentFilename),
        codec: releaseCodec(currentFilename)
    };
    const cached = {
        family: releaseSourceFamily(cachedFilename),
        resolution: releaseResolution(cachedFilename),
        codec: releaseCodec(cachedFilename)
    };

    return ["family", "resolution", "codec"].some(key =>
        current[key] && cached[key] && current[key] !== cached[key]
    );
}

function loadReadyTranslationIndex() {
    if (readySelectionIndexLoaded) return;
    readySelectionIndexLoaded = true;

    try {
        const parsed = JSON.parse(
            fs.readFileSync(READY_SELECTION_INDEX_FILE, "utf8")
        );
        for (const [key, record] of Object.entries(parsed)) {
            if (!record?.payload || !record?.chosen) continue;
            if (record.scoringVersion !== SELECTION_SCORING_VERSION) continue;
            const createdAt = Number(record.createdAt);
            const selectionScore = Number(record.selectionScore);
            if (!Number.isFinite(createdAt) || !Number.isFinite(selectionScore)) continue;
            if (Date.now() - createdAt > READY_TRANSLATION_MAX_AGE_MS) continue;

            readyTranslationsByContent.set(key, {
                payload: record.payload,
                chosen: cacheSafeSubtitle(record.chosen),
                hashConfirmed: record.hashConfirmed === true,
                sizeIdConfirmed: record.sizeIdConfirmed === true,
                selectionScore,
                streamFilename: safeText(record.streamFilename),
                videoSize: safeText(record.videoSize),
                createdAt
            });
        }
        pruneReadyTranslations();
    } catch {
        // The index is optional. Existing VTT cache files remain usable even
        // when the metadata index is missing or from an older version.
    }
}

function getReadyTranslation(contentKey) {
    loadReadyTranslationIndex();
    const cached = readyTranslationsByContent.get(contentKey);
    if (!cached) return null;

    if (Date.now() - cached.createdAt > READY_TRANSLATION_MAX_AGE_MS) {
        readyTranslationsByContent.delete(contentKey);
        return null;
    }

    return cached;
}

function sameTranslationSource(left, right) {
    if (!left || !right) return false;

    return ["sourceUrl", "sourceId", "sourceName", "sourceLang"].every(key =>
        safeText(left[key]) === safeText(right[key])
    );
}

function cachedTranslationResponse(contentKey, reason) {
    const cached = getReadyTranslation(contentKey);
    if (!cached) return null;

    console.log(
        `Using last ready translated subtitle as CACHED fallback (${reason}).`
    );
    return subtitleResponse([
        translatedSubtitleEntry(
            cached.payload,
            cached.chosen,
            cached.payload.videoHash,
            cached.hashConfirmed,
            cached.sizeIdConfirmed,
            "CACHED"
        )
    ]);
}

async function provisionalTranslationResponse(streamKey) {
    pruneProvisionalTranslations();
    const provisional = provisionalTranslations.get(streamKey);
    if (!provisional) return null;

    console.log(
        "Preserving this stream's provisional no-hash subtitle while the hash retry is processed."
    );

    try {
        await provisional.promise;
        console.log("Returning the completed provisional subtitle for the same stream.");
        return subtitleResponse([
            translatedSubtitleEntry(
                provisional.payload,
                provisional.chosen,
                provisional.payload.videoHash,
                false,
                provisional.sizeIdConfirmed
            )
        ]);
    } catch (error) {
        console.log(`Provisional subtitle was not available: ${error.message}`);
        return null;
    }
}

function repairSubtitleMojibake(value) {
    // Some translation responses encode Unicode music notes as UTF-8 text
    // decoded one extra time: "â™ª" is the broken form of "♪".
    return safeText(value)
        .replace(/â™ª/g, "♪")
        .replace(/â™«/g, "♫")
        .replace(/â™¬/g, "♬");
}

function sanitizeSubtitleText(value) {
    // ASS/SSA override tags such as {\\an8} are not valid WebVTT text. If
    // left in place, Stremio can display them literally instead of treating
    // them as positioning instructions.
    return repairSubtitleMojibake(value).replace(/\{\\[^}]*\}/g, "");
}

function parseSubtitleDocument(text) {
    const normalized = safeText(text)
        .replace(/^\uFEFF/, "")
        .replace(/\r\n?/g, "\n");

    const rawBlocks = normalized.split(/\n{2,}/);
    const blocks = [];
    const cues = [];

    for (const raw of rawBlocks) {
        const lines = raw.trim().split("\n");
        if (!lines.length || !lines[0]) continue;

        const timingIndex = lines.findIndex(line =>
            /^\s*(?:\d{2}:)?\d{2}:\d{2}[.,]\d{3}\s+-->\s+(?:\d{2}:)?\d{2}:\d{2}[.,]\d{3}/.test(line)
        );

        if (timingIndex === -1) {
            blocks.push({ type: "raw", lines });
            continue;
        }

        const blockIndex = blocks.length;
        const textLines = lines.slice(timingIndex + 1);
        const cueText = sanitizeSubtitleText(textLines.join("\n"));
        blocks.push({
            type: "cue",
            prefixLines: lines.slice(0, timingIndex),
            timingLine: lines[timingIndex],
            text: cueText
        });
        cues.push({
            i: cues.length,
            blockIndex,
            text: cueText
        });
    }

    return { blocks, cues };
}

function renderAsVtt(document, translations) {
    const translated = new Map(translations.map(item => [item.i, item.text]));
    let cueIndex = 0;
    const rendered = [];

    for (const block of document.blocks) {
        if (block.type === "raw") {
            const raw = block.lines.join("\n").trim();
            if (raw && raw !== "WEBVTT") rendered.push(raw);
            continue;
        }

        const prefix = (block.prefixLines || []).filter(
            line => !/^\d+$/.test(safeText(line).trim())
        );

        const text = translated.has(cueIndex)
            ? translated.get(cueIndex)
            : block.text;

        rendered.push([
            ...prefix,
            block.timingLine.replace(/,/g, "."),
            sanitizeSubtitleText(text).trimEnd()
        ].join("\n"));

        cueIndex++;
    }

    return `WEBVTT\n\n${rendered.join("\n\n")}\n`;
}

function normalizeTimingLine(line) {
    return safeText(line)
        .replace(/,/g, ".")
        .replace(/\s+/g, " ")
        .trim();
}

function subtitleTimestampMs(value) {
    const parts = safeText(value).replace(",", ".").split(":");
    if (parts.length < 2 || parts.length > 3) return null;

    const seconds = Number(parts.pop());
    const minutes = Number(parts.pop());
    const hours = parts.length ? Number(parts.pop()) : 0;
    if (![hours, minutes, seconds].every(Number.isFinite)) return null;

    return Math.round(((hours * 60 + minutes) * 60 + seconds) * 1000);
}

function formatSrtTimestamp(value) {
    const totalMs = Math.max(0, Math.round(Number(value) || 0));
    const hours = Math.floor(totalMs / 3600000);
    const minutes = Math.floor((totalMs % 3600000) / 60000);
    const seconds = Math.floor((totalMs % 60000) / 1000);
    const milliseconds = totalMs % 1000;
    return `${String(hours).padStart(2, "0")}:` +
        `${String(minutes).padStart(2, "0")}:` +
        `${String(seconds).padStart(2, "0")},` +
        String(milliseconds).padStart(3, "0");
}

function sanitizeSrtCueText(value) {
    return sanitizeSubtitleText(value)
        // WebVTT voice, class and timestamp tags are not portable SRT markup.
        .replace(/<\/?v(?:\s+[^>]*)?>/gi, "")
        .replace(/<\/?c(?:\.[^>\s]+)*(?:\s+[^>]*)?>/gi, "")
        .replace(/<\/?(?:ruby|rt)(?:\s+[^>]*)?>/gi, "")
        .replace(/<(?:\d{2}:)?\d{2}:\d{2}[.,]\d{3}>/g, "");
}

function renderVttAsSrt(vtt) {
    const document = parseSubtitleDocument(vtt);
    const rendered = [];

    for (let index = 0; index < document.cues.length; index++) {
        const cue = document.cues[index];
        const block = document.blocks[cue.blockIndex];
        const match = safeText(block?.timingLine).match(
            /^\s*((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})/
        );
        if (!match) {
            throw new Error(`Could not serialize subtitle cue ${index + 1} as SRT.`);
        }

        const start = subtitleTimestampMs(match[1]);
        const end = subtitleTimestampMs(match[2]);
        if (start == null || end == null) {
            throw new Error(`Could not serialize subtitle cue ${index + 1} timing as SRT.`);
        }

        rendered.push([
            String(index + 1),
            `${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(end)}`,
            sanitizeSrtCueText(block.text).trimEnd()
        ].join("\n"));
    }

    if (!rendered.length) throw new Error("Translated subtitle contains no SRT cues.");
    return `${rendered.join("\n\n")}\n`;
}

function subtitleTimingProfile(document) {
    const ranges = [];

    for (const block of document?.blocks || []) {
        if (block.type !== "cue") continue;
        const match = safeText(block.timingLine).match(
            /^\s*((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d{2}:)?\d{2}:\d{2}[.,]\d{3})/
        );
        if (!match) continue;

        const start = subtitleTimestampMs(match[1]);
        const end = subtitleTimestampMs(match[2]);
        if (start == null || end == null) continue;

        // Ignore tiny format/rounding differences while retaining offsets and
        // timing drift that matter for synchronization.
        ranges.push([
            Math.round(start / 100) * 100,
            Math.round(end / 100) * 100
        ]);
    }

    if (!ranges.length) return null;

    return {
        fingerprint: sha256(JSON.stringify(ranges)).slice(0, 16),
        cueCount: ranges.length,
        firstMs: ranges[0][0],
        lastMs: ranges[ranges.length - 1][1]
    };
}

async function enrichWithTimingFingerprints(subtitles, extra) {
    if (!Array.isArray(subtitles) || subtitles.length < 2) return subtitles;

    const preliminary = rankCandidates(subtitles, extra).ranked;
    const selected = preliminary.slice(
        0,
        runtimeConfiguration().timingFingerprintCandidateLimit
    );
    const profiled = new Array(selected.length);
    let nextIndex = 0;

    async function fingerprintWorker() {
        while (nextIndex < selected.length) {
            const index = nextIndex++;
            const item = selected[index];
            const subtitle = item.subtitle;
            const sourceUrl = bestSubtitleUrl(subtitle, extra.videoHash);
            if (!sourceUrl) {
                profiled[index] = null;
                continue;
            }

            try {
                const raw = await downloadSubtitleText(
                    sourceUrl,
                    null,
                    subtitleName(subtitle)
                );
                const profile = subtitleTimingProfile(parseSubtitleDocument(raw));
                profiled[index] = profile ? { subtitle, profile } : null;
            } catch (error) {
                console.warn(
                    `Timing fingerprint skipped for ${subtitleName(subtitle)}: ${error.message}`
                );
                profiled[index] = null;
            }
        }
    }

    // Every installation's downloads leave from this server's IP address, so
    // the server setting is a ceiling for all of them, not only a default.
    const workerCount = Math.min(
        runtimeConfiguration().timingFingerprintDownloadConcurrency,
        TIMING_FINGERPRINT_DOWNLOAD_CONCURRENCY,
        selected.length
    );
    await Promise.all(
        Array.from({ length: workerCount }, () => fingerprintWorker())
    );

    const usable = profiled.filter(Boolean);
    const counts = new Map();
    for (const item of usable) {
        counts.set(
            item.profile.fingerprint,
            (counts.get(item.profile.fingerprint) || 0) + 1
        );
    }

    let clustered = 0;
    for (const item of usable) {
        const groupSize = counts.get(item.profile.fingerprint) || 0;
        item.subtitle._timingFingerprint = item.profile.fingerprint;
        item.subtitle._timingCueCount = item.profile.cueCount;
        item.subtitle._timingFirstMs = item.profile.firstMs;
        item.subtitle._timingLastMs = item.profile.lastMs;

        // Only replace provider timing metadata when two independently
        // downloaded files actually share the same timing structure.
        if (groupSize >= 2) {
            item.subtitle._timingCluster = `fp:${item.profile.fingerprint}`;
            item.subtitle._timingFingerprintGroupSize = groupSize;
            clustered++;
        }
    }

    console.log(
        `Timing fingerprints: inspected=${selected.length}, usable=${usable.length}, ` +
        `membersInRepeatedClusters=${clustered}`
    );
    return subtitles;
}

function renderVerifiedVtt(document, translations) {
    const vtt = renderAsVtt(document, translations);
    const renderedDocument = parseSubtitleDocument(vtt);

    if (renderedDocument.cues.length !== document.cues.length) {
        throw new Error(
            `Timing safety check failed: source has ${document.cues.length} cues, ` +
            `rendered VTT has ${renderedDocument.cues.length}.`
        );
    }

    for (let index = 0; index < document.cues.length; index++) {
        const sourceBlock = document.blocks[document.cues[index].blockIndex];
        const renderedBlock = renderedDocument.blocks[renderedDocument.cues[index].blockIndex];

        if (
            normalizeTimingLine(sourceBlock?.timingLine) !==
            normalizeTimingLine(renderedBlock?.timingLine)
        ) {
            throw new Error(
                `Timing safety check failed: cue ${index} timing changed during rendering.`
            );
        }
    }

    return vtt;
}

function extractGeminiText(data) {
    const parts = data?.candidates?.[0]?.content?.parts || [];
    return parts.map(part => part.text || "").join("").trim();
}

function isTargetLanguage(sourceLang) {
    const aliases = {
        ara: ["ara", "ar", "arabic"], ben: ["ben", "bn", "bengali"],
        bul: ["bul", "bg", "bulgarian"], chi: ["chi", "zho", "zh", "chinese"],
        hrv: ["hrv", "hr", "croatian"], cze: ["cze", "ces", "cs", "czech"],
        dan: ["dan", "da", "danish"], dut: ["dut", "nld", "nl", "dutch"],
        eng: ["eng", "en", "english"], est: ["est", "et", "estonian"],
        fin: ["fin", "fi", "finnish"], fre: ["fre", "fra", "fr", "french"],
        ger: ["ger", "deu", "de", "german"], gre: ["gre", "ell", "el", "greek"],
        heb: ["heb", "he", "hebrew"], hin: ["hin", "hi", "hindi"],
        hun: ["hun", "hu", "hungarian"], ind: ["ind", "id", "indonesian"],
        ita: ["ita", "it", "italian"], jpn: ["jpn", "ja", "japanese"],
        kor: ["kor", "ko", "korean"], lav: ["lav", "lv", "latvian"],
        lit: ["lit", "lt", "lithuanian"], may: ["may", "msa", "ms", "malay"],
        nor: ["nor", "no", "norwegian"], per: ["per", "fas", "fa", "persian"],
        pol: ["pol", "pl", "polish"], por: ["por", "pt", "portuguese"],
        pob: ["pob", "pt-br", "portuguese (brazil)"],
        rum: ["rum", "ron", "ro", "romanian"], rus: ["rus", "ru", "russian"],
        srp: ["srp", "sr", "serbian"], slo: ["slo", "slk", "sk", "slovak"],
        slv: ["slv", "sl", "slovenian"], spa: ["spa", "es", "spanish"],
        swe: ["swe", "sv", "swedish"], tha: ["tha", "th", "thai"],
        tur: ["tur", "tr", "turkish"], ukr: ["ukr", "uk", "ukrainian"],
        vie: ["vie", "vi", "vietnamese"]
    };
    return (aliases[targetLanguageCode()] || [targetLanguageCode()])
        .includes(safeText(sourceLang).toLowerCase());
}

function cueMarker(cueId) {
    return `[[CUE_ID=${Number(cueId)}]]`;
}

function estimateCueInputTokens(cue) {
    // Google documents roughly four characters per Gemini token. Include JSON
    // cue marker, quoting, separators and prompt overhead.
    const serialized = JSON.stringify(
        `${cueMarker(cue?.i)} ${safeText(cue?.text)}`
    );
    return Math.max(1, Math.ceil((serialized.length + 4) / 4));
}

function buildTranslationBatches(cues) {
    const allCues = Array.isArray(cues) ? cues : [];
    if (!allCues.length) return [];
    const batches = [];
    let current = [];
    let estimatedTokens = 0;

    for (const cue of allCues) {
        const cueTokens = estimateCueInputTokens(cue);
        const wouldExceedTokenTarget =
            current.length > 0 &&
            estimatedTokens + cueTokens >
                runtimeConfiguration().translationTargetInputTokens;
        const wouldExceedCueTarget =
            current.length >= runtimeConfiguration().translationMaxCuesPerBatch;

        if (current.length && (wouldExceedTokenTarget || wouldExceedCueTarget)) {
            batches.push(current);
            current = [];
            estimatedTokens = 0;
        }

        current.push(cue);
        estimatedTokens += cueTokens;
    }

    if (current.length) batches.push(current);
    return batches;
}

function parseGeminiRetryDelayMs(message) {
    const text = safeText(message);

    // Typical current Gemini error:
    // "Please retry in 51.686866207s."
    let match = text.match(/retry in\s+([0-9.]+)\s*s/i);
    if (match) {
        return Math.ceil(Number(match[1]) * 1000) + 1000;
    }

    match = text.match(/retry in\s+([0-9.]+)\s*m(?:in)?/i);
    if (match) {
        return Math.ceil(Number(match[1]) * 60000) + 1000;
    }

    return null;
}

function geminiTimeoutForCueCount(cueCount, wholeSubtitle) {
    if (wholeSubtitle) return runtimeConfiguration().geminiAllTimeoutMs;

    // Larger batches legitimately need longer than the old 20 second limit.
    if (cueCount >= 100) return 60000;
    return runtimeConfiguration().geminiBatchTimeoutMs;
}

function comparableCueText(value) {
    return safeText(value)
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .toLowerCase();
}

function looksUntranslated(items, parsed) {
    const pairs = items
        .map((item, index) => ({
            source: comparableCueText(item.text),
            output: comparableCueText(parsed[index])
        }))
        .filter(pair => pair.source.length >= 8 && pair.output.length >= 8);

    if (pairs.length < 12) return false;

    const unchanged = pairs.filter(pair => pair.source === pair.output).length;
    return unchanged / pairs.length >= 0.6;
}

function resolvedTranslationInstructions() {
    return safeText(runtimeConfiguration().translationInstructions)
        .replace(/\{targetLanguage\}/g, targetLanguageName())
        .trim();
}

async function callGemini(items, sourceLang, options = {}) {
    const apiKey = runtimeConfiguration().geminiApiKey;
    if (!apiKey) throw new Error("GEMINI_API_KEY is not set.");

    const sourceDescription =
        sourceLang && sourceLang !== "unknown"
            ? `The source subtitle language code/label is "${sourceLang}", but detect the actual language yourself if needed. `
            : "Auto-detect the source language. ";

    const sourceName = safeText(options.sourceName).trim();
    const translationInstructions = resolvedTranslationInstructions();
    const systemInstruction =
        "You are a professional audiovisual subtitle translator. " +
        sourceDescription +
        `Translate every subtitle cue into natural ${targetLanguageName()}. ` +
        "Do not summarize, censor, explain, add translator notes, invent dialogue, or change meaning. " +
        "Never copy source-language sentences into the output; every cue must be translated. " +
        "Preserve names, markup tags, punctuation intent, speaker separation and line breaks where practical. " +
        (translationInstructions
            ? "Follow these configurable translation preferences when they do not conflict with the target language, meaning, cue mapping, or required output format:\n" +
              translationInstructions + "\n"
            : "") +
        "Each input string starts with an immutable ASCII marker such as [[CUE_ID=42]]. " +
        "Copy that marker exactly, translate only the text following it, and keep the marker attached to its own text. " +
        "Never move dialogue to another marker, merge cues, split one cue across markers, omit or duplicate a marker, or reorder strings.";

    // Keep the proven array-of-strings schema for broad GenerateContent model
    // compatibility, but bind every string to an explicit marker. A markerless
    // array can have the correct length while dialogue silently shifts between
    // positions in the middle of a large batch.
    const sourceCues = items.map(item =>
        `${cueMarker(item.i)} ${item.text}`
    );

    const prompt = [
        `Translate these ${items.length} subtitle cues to ${targetLanguageName()}.`,
        sourceName
            ? `The subtitle file context is "${sourceName}". Use it only to understand the program and release context.`
            : "",
        "Use the other cues in this batch as context to resolve pronouns, omitted subjects, jokes and conversational intent.",
        "The input is a JSON array of cue-marker strings. Return a JSON array of strings in exactly the same order and with exactly the same number of elements.",
        "Every output string must begin with the exact unchanged [[CUE_ID=number]] marker from its corresponding input string.",
        "Translate only the text after each marker. Do not merge, split, omit, duplicate or move dialogue between markers.",
        "Do not return explanations, Markdown or anything outside the JSON array.",
        "Input JSON:",
        JSON.stringify(sourceCues)
    ].filter(Boolean).join("\n");

    const wholeSubtitle = options.wholeSubtitle === true;
    const timeoutMs = geminiTimeoutForCueCount(items.length, wholeSubtitle);

    // The simple string-array schema is accepted by all currently configured
    // models. Immutable cue markers are validated after parsing.
    const responseJsonSchema = {
        type: "array",
        minItems: items.length,
        maxItems: items.length,
        items: {
            type: "string"
        }
    };

    let lastError;
    const models = geminiModels();
    let retryAnotherModelRound = true;

    for (let round = 1; round <= GEMINI_MODEL_ROUNDS; round++) {
        if (round > 1) {
            if (!retryAnotherModelRound) break;

            console.log(
                `All ${models.length} Gemini models failed with temporary errors. ` +
                `Waiting ${(GEMINI_MODEL_ROUND_COOLDOWN_MS / 1000).toFixed(1)}s ` +
                `before retrying the model list (round ${round}/${GEMINI_MODEL_ROUNDS})...`
            );
            await sleepWithSignal(
                GEMINI_MODEL_ROUND_COOLDOWN_MS,
                options.signal
            );
        }

        let roundHadTransientFailure = false;
        let roundHadNonTransientFailure = false;

        for (const model of models) {
            let malformedAttempts = 0;

            for (let attempt = 1; attempt <= 3; attempt++) {
            if (options.signal?.aborted) throw backgroundCancellationError();

            try {
                console.log(
                    `Gemini: ${items.length} cues using ${model}` +
                    (round > 1 ? ` (round ${round}/${GEMINI_MODEL_ROUNDS})` : "") +
                    (attempt > 1 ? ` (attempt ${attempt}/3)` : "") +
                    `; watchdog ${timeoutMs / 1000}s`
                );

                const request = linkedAbortSignal(options.signal, timeoutMs);
                let response;
                let data;

                try {
                    response = await fetch(
                        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
                        {
                            method: "POST",
                            headers: {
                                "Content-Type": "application/json",
                                "x-goog-api-key": apiKey
                            },
                            body: JSON.stringify({
                                systemInstruction: {
                                    parts: [{ text: systemInstruction }]
                                },
                                contents: [{
                                    role: "user",
                                    parts: [{ text: prompt }]
                                }],
                                generationConfig: {
                                    responseMimeType: "application/json",
                                    responseJsonSchema,
                                    thinkingConfig: {
                                        thinkingLevel: "minimal"
                                    }
                                }
                            }),
                            signal: request.signal
                        }
                    );
                    const responseText = await response.text();
                    try {
                        data = JSON.parse(responseText);
                    } catch (parseError) {
                        if (!response.ok) {
                            const error = new Error(
                                `Gemini HTTP ${response.status} ${response.statusText}` +
                                (responseText ? ` - ${responseText.slice(0, 300)}` : "")
                            );
                            error.status = response.status;
                            throw error;
                        }
                        throw parseError;
                    }
                } finally {
                    request.cleanup();
                }

                if (!response.ok) {
                    const error = new Error(
                        data?.error?.message ||
                        `Gemini HTTP ${response.status} ${response.statusText}`
                    );
                    error.status = response.status;
                    throw error;
                }

                const text = extractGeminiText(data)
                    .replace(/^```json\s*/i, "")
                    .replace(/^```\s*/i, "")
                    .replace(/\s*```$/i, "")
                    .trim();

                const parsed = JSON.parse(text);

                if (
                    !Array.isArray(parsed) ||
                    parsed.length !== items.length ||
                    parsed.some((value, index) =>
                        typeof value !== "string" ||
                        !value.startsWith(cueMarker(items[index].i))
                    )
                ) {
                    const error = new Error(
                        "Gemini returned invalid cue-marker mapping: " +
                        `${Array.isArray(parsed) ? parsed.length : "non-array"} items; ` +
                        `expected ${items.length} ordered strings with unchanged markers.`
                    );
                    error.code = "MALFORMED_OUTPUT";
                    throw error;
                }

                const translatedTexts = parsed.map((value, index) =>
                    value.slice(cueMarker(items[index].i).length).replace(/^\s+/, "")
                );
                if (translatedTexts.some((translatedText, index) =>
                    comparableCueText(items[index].text).length > 0 &&
                    comparableCueText(translatedText).length === 0
                )) {
                    const error = new Error(
                        "Gemini returned one or more empty translated dialogue cues."
                    );
                    error.code = "MALFORMED_OUTPUT";
                    throw error;
                }
                if (looksUntranslated(items, translatedTexts)) {
                    const error = new Error(
                        `Gemini returned too much unchanged source text instead of ${targetLanguageName()}.`
                    );
                    error.code = "UNTRANSLATED_OUTPUT";
                    throw error;
                }

                const usage = data?.usageMetadata;
                if (usage) {
                    console.log(
                        `Gemini usage: prompt=${usage.promptTokenCount ?? "?"}, ` +
                        `output=${usage.candidatesTokenCount ?? "?"}, ` +
                        `thinking=${usage.thoughtsTokenCount ?? "?"}, ` +
                        `total=${usage.totalTokenCount ?? "?"}`
                    );
                }

                return translatedTexts.map((translatedText, index) => ({
                    i: items[index].i,
                    text: translatedText
                }));
            } catch (error) {
                if (options.signal?.aborted) throw backgroundCancellationError();

                lastError = error;

                const isTimeout =
                    error?.name === "TimeoutError" ||
                    error?.name === "AbortError" ||
                    /timeout|timed out|aborted/i.test(error.message || "");

                const malformedJson =
                    error instanceof SyntaxError ||
                    error?.code === "MALFORMED_OUTPUT" ||
                    /invalid structured output/i.test(error.message || "");

                const retryDelayMs = parseGeminiRetryDelayMs(error.message);

                console.log(
                    `${model} attempt ${attempt} failed` +
                    (isTimeout ? ` after ${timeoutMs / 1000}s timeout` : "") +
                    `: ${error.message}`
                );

                const fatalAccountOrLocationError =
                    [401, 403].includes(Number(error.status)) ||
                    /user location is not supported/i.test(error.message || "");
                if (fatalAccountOrLocationError) {
                    throw error;
                }

                // Malformed structured output: retry SAME model once. This is
                // usually cheaper than immediately consuming another model's quota.
                if (malformedJson && options.splitOnMalformed) {
                    // A large batch is more likely to come back with shifted
                    // markers. Splitting it is cheaper than resending it whole.
                    const splitError = new Error(error.message);
                    splitError.code = "SPLIT_BATCH";
                    splitError.cause = error;
                    throw splitError;
                }

                if (malformedJson) {
                    roundHadNonTransientFailure = true;
                    malformedAttempts++;
                    if (malformedAttempts <= 1 && attempt < 3) {
                        console.log(
                            `Retrying same model once for malformed output in 1s...`
                        );
                        await sleepWithSignal(1000, options.signal);
                        continue;
                    }
                    break;
                }

                const transient =
                    error.status === 429 ||
                    [500, 502, 503, 504].includes(error.status) ||
                    isTimeout ||
                    /high demand|temporar|rate limit|resource exhausted|unavailable|fetch failed|quota exceeded/i.test(
                        error.message || ""
                    );

                if (transient) {
                    roundHadTransientFailure = true;
                } else {
                    roundHadNonTransientFailure = true;
                }

                if (!transient || attempt === 3) break;

                // If Gemini tells us exactly when quota is available again,
                // obey that instead of retrying pointlessly after 1.5 / 3 seconds.
                const waitMs =
                    retryDelayMs ??
                    (1500 * (2 ** (attempt - 1)));

                console.log(
                    `Waiting ${(waitMs / 1000).toFixed(1)}s before retrying same model...`
                );
                await sleepWithSignal(waitMs, options.signal);
            }
        }
        }

        // A second complete pass is useful for temporary high-demand/quotas,
        // but not for malformed output, invalid models, bad keys or other
        // deterministic failures. This also keeps the total retry time bound.
        retryAnotherModelRound =
            roundHadTransientFailure && !roundHadNonTransientFailure;
    }

    throw lastError || new Error("All Gemini models failed.");
}

const MIN_SPLIT_BATCH_CUES = 40;

// Translate one batch. When Gemini returns a broken cue mapping for a large
// batch, split it in half and translate each half separately instead of
// resending the whole batch. Small batches keep the normal retry behaviour.
async function translateCueBatch(items, sourceLang, options = {}, onTranslated = null) {
    const splitOnMalformed = items.length >= MIN_SPLIT_BATCH_CUES;
    try {
        const translated = await callGemini(items, sourceLang, {
            ...options,
            splitOnMalformed
        });
        if (onTranslated) await onTranslated(translated);
        return translated;
    } catch (error) {
        if (error?.code !== "SPLIT_BATCH") throw error;
    }

    const middle = Math.ceil(items.length / 2);
    console.log(
        `Splitting ${items.length}-cue batch into ${middle} + ` +
        `${items.length - middle} cues after malformed output...`
    );
    const halfOptions = { ...options, wholeSubtitle: false };
    const first = await translateCueBatch(
        items.slice(0, middle), sourceLang, halfOptions, onTranslated
    );
    const second = await translateCueBatch(
        items.slice(middle), sourceLang, halfOptions, onTranslated
    );
    return [...first, ...second];
}

function subtitleArchiveEntryScore(entryName, expectedName) {
    if (!expectedName) return 0;

    const entryEpisode = episodeMarker(entryName);
    const expectedEpisode = episodeMarker(expectedName);
    if (
        entryEpisode?.key &&
        expectedEpisode?.key &&
        entryEpisode.key !== expectedEpisode.key
    ) {
        return -10000;
    }

    let score = releaseMatchTier(expectedName, entryName) * 300;
    if (entryEpisode?.key && entryEpisode.key === expectedEpisode?.key) score += 500;
    score += filenameOverlapScore(expectedName, entryName);
    return score;
}

function subtitleBytesToText(bytes, expectedName = "") {
    let text = "";

    if (bytes.length > MAX_SUBTITLE_DOWNLOAD_BYTES) {
        throw new Error(
            `Subtitle response exceeds ${MAX_SUBTITLE_DOWNLOAD_BYTES / 1024 / 1024} MB limit.`
        );
    }

    // SubDL and SubSource commonly return ZIP archives. Extract the first
    // subtitle file without relying on Windows, Android, or any other OS tool.
    if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
        const zip = new AdmZip(bytes);
        const entries = zip.getEntries()
            .filter(entry => !entry.isDirectory)
            .filter(entry => /\.(srt|vtt|ass|ssa|sub)$/i.test(entry.entryName));

        if (!entries.length) {
            throw new Error("Subtitle archive contains no supported subtitle file.");
        }

        entries.sort((a, b) =>
            subtitleArchiveEntryScore(b.entryName, expectedName) -
                subtitleArchiveEntryScore(a.entryName, expectedName) ||
            a.entryName.localeCompare(b.entryName)
        );
        const uncompressedSize = Number(entries[0]?.header?.size);
        if (
            Number.isFinite(uncompressedSize) &&
            uncompressedSize > MAX_SUBTITLE_TEXT_BYTES
        ) {
            throw new Error(
                `Subtitle archive entry exceeds ${MAX_SUBTITLE_TEXT_BYTES / 1024 / 1024} MB limit.`
            );
        }
        // The header size is supplied by the archive itself; check the real
        // extracted size as well.
        const extracted = entries[0].getData();
        if (extracted.length > MAX_SUBTITLE_TEXT_BYTES) {
            throw new Error(
                `Subtitle archive entry exceeds ${MAX_SUBTITLE_TEXT_BYTES / 1024 / 1024} MB limit.`
            );
        }
        text = extracted.toString("utf8");
        console.log(`Extracted subtitle archive entry: ${entries[0].entryName}`);
    } else {
        text = bytes.toString("utf8");
    }

    if (!text.includes("-->") && /^[A-Za-z0-9+/=\r\n]+$/.test(text.trim())) {
        const decoded = Buffer.from(text.trim(), "base64").toString("utf8");
        if (decoded.includes("-->")) text = decoded;
    }

    if (!text.includes("-->")) {
        throw new Error("Downloaded subtitle has no recognizable timed cues.");
    }

    return text;
}

function joinSharedSubtitleDownload(download, signal) {
    download.waiters++;
    let left = false;
    const leave = () => {
        if (left) return;
        left = true;
        download.waiters--;
        if (download.waiters === 0 && !download.settled) {
            download.controller.abort();
        }
    };
    return waitForPromiseWithSignal(download.promise, signal).finally(leave);
}

// Enforce the size limit while reading, so a response without (or with a
// false) Content-Length cannot be buffered in memory beyond the limit.
async function readResponseBytesWithLimit(response, maxBytes) {
    if (!response.body) return Buffer.alloc(0);
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            throw new Error(
                `Subtitle response exceeds ${maxBytes / 1024 / 1024} MB limit.`
            );
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
    return Buffer.concat(chunks, total);
}

async function downloadSubtitleText(sourceUrl, externalSignal = null, expectedName = "") {
    const sourceCacheKey = `${sourceUrl}\n${normalizedReleaseCore(expectedName)}`;
    if (subtitleSourceTextCache.has(sourceCacheKey)) {
        return subtitleSourceTextCache.get(sourceCacheKey);
    }

    const existingDownload = subtitleSourceTextInFlight.get(sourceCacheKey);
    if (existingDownload) {
        console.log("Reusing in-flight subtitle download.");
        return joinSharedSubtitleDownload(existingDownload, externalSignal);
    }

    // The download is shared by every request for the same source, so it has
    // its own cancellation signal. It is aborted only when every waiting
    // request has been cancelled, not when the first requester goes away.
    const download = {
        controller: new AbortController(),
        waiters: 0,
        settled: false,
        promise: null
    };
    const sharedSignal = download.controller.signal;

    download.promise = (async () => {
        let lastError = null;

        for (let attempt = 1; attempt <= SUBTITLE_DOWNLOAD_MAX_ATTEMPTS; attempt++) {
            const request = linkedAbortSignal(
                sharedSignal,
                runtimeConfiguration().subtitleDownloadTimeoutMs
            );

            try {
                const response = await fetch(sourceUrl, {
                    headers: {
                        accept: "text/vtt,text/plain,application/x-subrip,*/*"
                    },
                    redirect: "follow",
                    signal: request.signal
                });

                if (!response.ok) {
                    const error = new Error(
                        `Subtitle download failed: HTTP ${response.status}`
                    );
                    error.status = response.status;
                    error.retryAfter = response.headers.get("retry-after") || "";
                    if (response.body) {
                        await response.body.cancel().catch(() => {});
                    }
                    throw error;
                }

                const contentLength = Number(response.headers.get("content-length"));
                if (
                    Number.isFinite(contentLength) &&
                    contentLength > MAX_SUBTITLE_DOWNLOAD_BYTES
                ) {
                    if (response.body) {
                        await response.body.cancel().catch(() => {});
                    }
                    throw new Error(
                        `Subtitle response exceeds ${MAX_SUBTITLE_DOWNLOAD_BYTES / 1024 / 1024} MB limit.`
                    );
                }

                const text = subtitleBytesToText(
                    await readResponseBytesWithLimit(
                        response,
                        MAX_SUBTITLE_DOWNLOAD_BYTES
                    ),
                    expectedName
                );
                subtitleSourceTextCache.set(sourceCacheKey, text);
                while (
                    subtitleSourceTextCache.size >
                    SUBTITLE_SOURCE_TEXT_CACHE_MAX_ENTRIES
                ) {
                    subtitleSourceTextCache.delete(
                        subtitleSourceTextCache.keys().next().value
                    );
                }
                return text;
            } catch (error) {
                if (sharedSignal.aborted) throw backgroundCancellationError();
                lastError = error;

                const retryable =
                    error?.name === "AbortError" ||
                    error instanceof TypeError ||
                    [429, 500, 502, 503, 504].includes(Number(error?.status));
                if (!retryable || attempt >= SUBTITLE_DOWNLOAD_MAX_ATTEMPTS) {
                    throw error;
                }

                let waitMs = 1000 * (2 ** (attempt - 1));
                const retryAfter = safeText(error?.retryAfter).trim();
                if (/^\d+(?:\.\d+)?$/.test(retryAfter)) {
                    waitMs = Math.max(waitMs, Number(retryAfter) * 1000);
                } else if (retryAfter) {
                    const retryAt = Date.parse(retryAfter);
                    if (Number.isFinite(retryAt)) {
                        waitMs = Math.max(waitMs, retryAt - Date.now());
                    }
                }
                waitMs = Math.min(30000, Math.max(250, waitMs));
                waitMs += Math.floor(Math.random() * 250);

                console.log(
                    `Subtitle download ${error?.status ? `HTTP ${error.status}` : "request"} ` +
                    `failed (attempt ${attempt}/${SUBTITLE_DOWNLOAD_MAX_ATTEMPTS}); ` +
                    `retrying in ${(waitMs / 1000).toFixed(1)}s...`
                );
                await sleepWithSignal(waitMs, sharedSignal);
            } finally {
                request.cleanup();
            }
        }

        throw lastError || new Error("Subtitle download failed.");
    })();

    // Every waiter may leave before the download settles; never let the
    // abandoned promise surface as an unhandled rejection.
    download.promise.catch(() => {});
    download.promise.finally(() => {
        download.settled = true;
        if (subtitleSourceTextInFlight.get(sourceCacheKey) === download) {
            subtitleSourceTextInFlight.delete(sourceCacheKey);
        }
    }).catch(() => {});

    subtitleSourceTextInFlight.set(sourceCacheKey, download);
    return joinSharedSubtitleDownload(download, externalSignal);
}

async function writeTextFileAtomic(targetFile, text) {
    const temporaryFile =
        `${targetFile}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    try {
        await fsp.writeFile(temporaryFile, text, "utf8");
        await fsp.rename(temporaryFile, targetFile);
    } catch (error) {
        await fsp.unlink(temporaryFile).catch(() => {});
        throw error;
    }
}

async function translatePayload(payload, options = {}) {
    const cacheKey = translationCacheKey(payload);
    const translationConfiguration = runtimeConfiguration();

    const backgroundGeneration = options.backgroundGeneration ?? null;
    const backgroundConfigurationKey = safeText(
        options.backgroundConfigurationKey || runtimeConfigurationKey()
    );
    const isBackground = backgroundGeneration !== null;

    function assertStillCurrent() {
        if (
            isBackground &&
            backgroundGeneration !== activeStreamState(backgroundConfigurationKey).generation
        ) {
            throw backgroundCancellationError();
        }
    }

    // A running translation belongs to its installation (cacheKey), so one
    // user switching streams never cancels another user's request. The
    // finished file is shared by every installation.
    const outputFile = path.join(CACHE_DIR, `${sharedTranslationCacheKey(payload)}.vtt`);
    const progressFile = path.join(CACHE_DIR, `${cacheKey}.progress.json`);
    // Translations finished before the shared cache keep working.
    const earlierOutputFiles = [
        path.join(CACHE_DIR, `${cacheKey}.vtt`),
        path.join(CACHE_DIR, `${legacyTranslationCacheKey(payload)}.vtt`)
    ];

    // Join the active writer before touching its destination file. This avoids
    // reading a final VTT while another request is still committing it.
    if (inFlightTranslations.has(cacheKey)) {
        return inFlightTranslations.get(cacheKey);
    }

    if (fs.existsSync(outputFile)) {
        const cachedVtt = await fsp.readFile(outputFile, "utf8");
        const accessedAt = new Date();
        fsp.utimes(outputFile, accessedAt, accessedAt).catch(() => {});
        const repairedVtt = repairSubtitleMojibake(cachedVtt);
        if (repairedVtt !== cachedVtt) {
            await writeTextFileAtomic(outputFile, repairedVtt);
            console.log("Repaired mojibake music-note characters in cached VTT.");
        }
        return repairedVtt;
    }

    for (const earlierOutputFile of earlierOutputFiles) {
        if (earlierOutputFile === outputFile || !fs.existsSync(earlierOutputFile)) continue;
        const earlierVtt = repairSubtitleMojibake(
            await fsp.readFile(earlierOutputFile, "utf8")
        );
        await writeTextFileAtomic(outputFile, earlierVtt);
        console.log("Moved a completed translation into the shared cache.");
        return earlierVtt;
    }

    const controller = new AbortController();
    const job = {
        cacheKey,
        generation: backgroundGeneration,
        controller,
        outputFile,
        progressFile,
        streamKey: safeText(payload.streamKey),
        configurationKey: backgroundConfigurationKey,
        sourceName: safeText(payload.sourceName),
        serverProvidedGemini: Boolean(
            translationConfiguration.geminiProvidedByServer &&
            !isTargetLanguage(payload.sourceLang)
        )
    };

    // Register before starting the async body so the concurrency guard sees
    // this job when another request arrives in the same event-loop turn.
    activeTranslationJobs.set(cacheKey, job);
    const promise = (async () => {
        console.log("\n=== TRANSLATION START ===");
        console.log(`Source language: ${payload.sourceLang}`);
        console.log(`Source: ${payload.sourceName}`);
        console.log(`URL: ${payload.sourceUrl}`);

        if (job.serverProvidedGemini) {
            enforceServerGeminiConcurrency(job);
        }

        assertStillCurrent();
        const raw = await downloadSubtitleText(
            payload.sourceUrl,
            controller.signal,
            payload.sourceName
        );
        assertStillCurrent();
        const document = parseSubtitleDocument(raw);

        if (!document.cues.length) {
            throw new Error("No subtitle cues found.");
        }

        console.log(`Found ${document.cues.length} cues.`);

        // If a subtitle is already in the configured target language, no AI is needed.
        if (isTargetLanguage(payload.sourceLang)) {
            const translations = document.cues.map(cue => ({
                i: cue.i,
                text: cue.text
            }));
            const vtt = renderVerifiedVtt(document, translations);
            assertStillCurrent();
            await writeTextFileAtomic(outputFile, vtt);
            assertStillCurrent();
            console.log(`READY (native ${targetLanguageName()}, no AI): ${outputFile}`);
            return vtt;
        }

        const translatedByIndex = new Map();

        if (fs.existsSync(progressFile)) {
            try {
                const cached = JSON.parse(await fsp.readFile(progressFile, "utf8"));
                for (const [key, value] of Object.entries(cached)) {
                    if (typeof value === "string") {
                        translatedByIndex.set(Number(key), value);
                    }
                }
                console.log(`Resuming ${translatedByIndex.size} cached cues.`);
            } catch {
                console.log("Translation progress cache unreadable; starting fresh.");
            }
        }

        const pendingCues = document.cues.filter(
            cue => !translatedByIndex.has(cue.i)
        );
        if (pendingCues.length && job.serverProvidedGemini) {
            reserveServerGeminiJobLimits(translationConfiguration, job);
        }

        const batches = buildTranslationBatches(document.cues);
        const totalBatches = batches.length;
        const wholeSubtitleMode = totalBatches === 1 && batches[0].length === document.cues.length;

        console.log(
            `Translation mode: ${
                wholeSubtitleMode
                    ? "ALL CUES IN ONE REQUEST"
                    : `${batches.map(batch => batch.length).join("/")} cues/request`
            } (target input budget ~${runtimeConfiguration().translationTargetInputTokens} tokens)`
        );

        let translatedCount = 0;
        for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
            assertStillCurrent();

            const batchNumber = batchIndex + 1;
            const batchStarted = Date.now();
            const batch = batches[batchIndex];
            const missing = batch.filter(cue => !translatedByIndex.has(cue.i));

            console.log(
                `Batch ${batchNumber}/${totalBatches} starting ` +
                `(${missing.length} cues still need translation)`
            );

            if (missing.length) {
                if (job.serverProvidedGemini) {
                    reserveServerGeminiDailyTokens(
                        translationConfiguration,
                        missing
                    );
                }
                // Save progress after every successful request, including
                // each half of a split batch.
                await translateCueBatch(
                    missing.map(cue => ({ i: cue.i, text: cue.text })),
                    payload.sourceLang,
                    {
                        wholeSubtitle:
                            wholeSubtitleMode &&
                            missing.length === document.cues.length,
                        sourceName: payload.sourceName,
                        signal: controller.signal
                    },
                    async translated => {
                        assertStillCurrent();
                        for (const item of translated) {
                            translatedByIndex.set(item.i, item.text);
                        }
                        await fsp.writeFile(
                            progressFile,
                            JSON.stringify(Object.fromEntries(translatedByIndex), null, 2),
                            "utf8"
                        );
                    }
                );

                assertStillCurrent();
            }

            const elapsed = ((Date.now() - batchStarted) / 1000).toFixed(1);
            translatedCount = Math.min(
                document.cues.length,
                translatedCount + batch.length
            );
            console.log(
                `Batch ${batchNumber}/${totalBatches} done in ${elapsed}s - ` +
                `Translated ${translatedCount}` +
                `/${document.cues.length}`
            );
        }

        const translations = document.cues.map(cue => ({
            i: cue.i,
            text: translatedByIndex.get(cue.i) ?? cue.text
        }));

        const vtt = renderVerifiedVtt(document, translations);
        assertStillCurrent();
        await writeTextFileAtomic(outputFile, vtt);
        assertStillCurrent();

        try {
            await fsp.unlink(progressFile);
        } catch {}

        console.log(`READY: ${outputFile}`);
        return vtt;
    })();

    job.promise = promise;
    inFlightTranslations.set(cacheKey, promise);

    try {
        return await promise;
    } catch (error) {
        if (error?.code === "BACKGROUND_CANCELLED") {
            // A stream switch must not leave a resumable partial translation.
            // Completed VTT output is intentionally preserved.
            if (!job.progressRemoved) {
                await fsp.unlink(progressFile).catch(() => {});
                job.progressRemoved = true;
            }
        }
        throw error;
    } finally {
        if (inFlightTranslations.get(cacheKey) === promise) {
            inFlightTranslations.delete(cacheKey);
        }
        if (activeTranslationJobs.get(cacheKey)?.promise === promise) {
            activeTranslationJobs.delete(cacheKey);
        }
    }
}

async function pruneTranslationCache() {
    const protectedFiles = new Set();
    for (const job of activeTranslationJobs.values()) {
        protectedFiles.add(path.resolve(job.outputFile));
        protectedFiles.add(path.resolve(job.progressFile));
    }

    const now = Date.now();
    const candidates = [];
    const entries = await fsp.readdir(CACHE_DIR, { withFileTypes: true });
    for (const entry of entries) {
        if (
            !entry.isFile() ||
            !/^[a-f0-9]{64}\.(?:vtt|progress\.json)$/i.test(entry.name)
        ) {
            continue;
        }
        const file = path.resolve(CACHE_DIR, entry.name);
        if (protectedFiles.has(file)) continue;
        try {
            const stats = await fsp.stat(file);
            candidates.push({
                file,
                bytes: stats.size,
                modifiedAt: stats.mtimeMs,
                progress: entry.name.endsWith(".progress.json")
            });
        } catch {}
    }

    let removedFiles = 0;
    let remainingBytes = candidates.reduce((total, item) => total + item.bytes, 0);
    const retained = [];
    for (const item of candidates) {
        const maximumAge = item.progress
            ? Math.min(TRANSLATION_CACHE_MAX_AGE_MS, 24 * 60 * 60 * 1000)
            : TRANSLATION_CACHE_MAX_AGE_MS;
        if (now - item.modifiedAt > maximumAge) {
            try {
                await fsp.unlink(item.file);
                remainingBytes -= item.bytes;
                removedFiles++;
            } catch {}
        } else {
            retained.push(item);
        }
    }

    retained.sort((left, right) => left.modifiedAt - right.modifiedAt);
    for (const item of retained) {
        if (remainingBytes <= TRANSLATION_CACHE_MAX_BYTES) break;
        try {
            await fsp.unlink(item.file);
            remainingBytes -= item.bytes;
            removedFiles++;
        } catch {}
    }

    return { removedFiles, remainingBytes };
}

async function clearIncompleteTranslations() {
    const protectedFiles = new Set();
    for (const job of activeTranslationJobs.values()) {
        protectedFiles.add(path.resolve(job.progressFile));
    }

    let removedFiles = 0;
    for (const entry of await fsp.readdir(CACHE_DIR, { withFileTypes: true })) {
        if (!entry.isFile() || !/^[a-f0-9]{64}\.progress\.json$/i.test(entry.name)) {
            continue;
        }
        const file = path.resolve(CACHE_DIR, entry.name);
        if (protectedFiles.has(file)) continue;
        try {
            await fsp.unlink(file);
            removedFiles++;
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
        }
    }
    return { removedFiles };
}

async function runStorageMaintenance() {
    const expiredConfigurations = pruneExpiredConfigurationsSync();
    const cache = await pruneTranslationCache();
    if (expiredConfigurations || cache.removedFiles) {
        console.log(
            `Storage maintenance: removed ${expiredConfigurations} expired configuration(s) ` +
            `and ${cache.removedFiles} cached translation file(s).`
        );
    }
    return { expiredConfigurations, ...cache };
}

builder.defineSubtitlesHandler(args => {
    const configurationKey = runtimeConfigurationKey();
    const state = activeStreamState(configurationKey);
    const streamKey = makeStreamKey(args.type, args.id, args.extra || {});
    if (state.currentStreamKey !== streamKey) {
        state.hashGrace?.cancel();
        state.currentStreamKey = streamKey;
        state.generation++;
        state.hashGrace = createHashGrace();
        cancelStaleTranslationJobs(configurationKey, state.generation);
        console.log(`\nNew active stream detected. Background generation = ${state.generation}.`);
    }
    const handleRequest = () => processSubtitleRequest(args).catch(error => {
        if (error?.status === 429) {
            console.warn(`Shared Gemini limit reached: ${error.message}`);
            return subtitleResponse([]);
        }
        throw error;
    });
    if (normalizeVideoHash(args.extra?.videoHash)) {
        return state.hashGrace.startHashRequest(handleRequest);
    }
    return handleRequest();
});

async function processSubtitleRequest(args) {
    const configurationKey = runtimeConfigurationKey();
    const streamState = activeStreamState(configurationKey);
    const incomingStreamKey = makeStreamKey(args.type, args.id, args.extra || {});
    const contentKey = contentCacheKey(args.type, args.id);

    const requestGeneration = streamState.generation;
    const hashGrace = streamState.hashGrace;

    console.log("\n==================================================");
    console.log("CURRENT STREAM SUBTITLE REQUEST");
    console.log(`Type: ${args.type}`);
    console.log(`ID: ${args.id}`);
    console.log(`Filename: ${args.extra?.filename || "(missing)"}`);
    console.log(`videoSize: ${args.extra?.videoSize || "(missing)"}`);
    console.log(`videoHash: ${args.extra?.videoHash || "(missing)"}`);

    try {
        const extra = cleanExtra(args.extra || {});
        const videoHash = normalizeVideoHash(extra.videoHash);

        // Stremio may ask before it has calculated the hash and may not always
        // retry later. Use filename/size evidence first, then upgrade to the
        // stronger hash-aware path if a later request contains videoHash.
        if (extra.videoHash && !videoHash) {
            console.log(
                `Ignoring invalid videoHash "${extra.videoHash}". ` +
                "Using filename/size fallback instead."
            );
        }

        if (!videoHash && !extra.filename && !extra.videoSize) {
            console.log(
                "No videoHash, filename or videoSize available. Returning no subtitles."
            );
            return subtitleResponse([]);
        }

        extra.videoHash = videoHash;

        console.log(
            videoHash
                ? (runtimeConfiguration().enableV3Plus
                    ? `Querying hash-aware Official V3 plus opted-in V3 Plus enrichment ` +
                      `(${sourceLanguageGroups().length} V3+ language groups)...`
                    : "Querying hash-aware Official OpenSubtitles V3 and optional providers...")
                : (runtimeConfiguration().enableV3Plus
                    ? `No hash yet; querying filename/size Official V3 plus enrichment ` +
                      `(${sourceLanguageGroups().length} V3+ language groups)...`
                    : "No hash yet; querying Official OpenSubtitles V3 and optional providers by filename/size...")
        );

        const [officialSubtitles, v3PlusSubtitles, optionalProviders] = await Promise.all([
            fetchOfficialV3Candidates(args.type, args.id, extra),
            fetchAllV3PlusCandidates(args.type, args.id, extra),
            fetchOptionalProviderCandidates(args.type, args.id, extra)
        ]);

        const mergedSubtitles = mergeProviderCandidates(
            officialSubtitles,
            v3PlusSubtitles,
            optionalProviders.officialApi,
            optionalProviders.community,
            optionalProviders.wyzie,
            optionalProviders.subdl,
            optionalProviders.subsource
        );
        let subtitles = enrichWithOpenSubtitlesApiMetadata(
            mergedSubtitles,
            optionalProviders.officialApiMetadata
        );

        extra._verifiedReleaseMatch = getVerifiedReleaseMatch(
            args.type,
            args.id,
            extra.filename
        );
        if (extra._verifiedReleaseMatch) {
            console.log(
                `Found learned hash-verified release mapping: ` +
                `${extra._verifiedReleaseMatch.sourceName || extra._verifiedReleaseMatch.sourceId}`
            );
        }

        subtitles = await enrichWithTimingFingerprints(subtitles, extra);
        if (requestGeneration !== activeStreamState(configurationKey).generation) {
            throw backgroundCancellationError();
        }

        console.log(
            `Merged candidates: ${subtitles.length} unique ` +
            `(Official V3=${officialSubtitles.length}, V3 Plus=${v3PlusSubtitles.length}, ` +
            `Official API=${optionalProviders.officialApi.length}, ` +
            `Community=${optionalProviders.community.length}, Wyzie=${optionalProviders.wyzie.length}, ` +
            `SubDL=${optionalProviders.subdl.length}, SubSource=${optionalProviders.subsource.length})`
        );
        if (optionalProviders.officialApiMetadata.length) {
            console.log(
                `Official API metadata: ${optionalProviders.officialApiMetadata.length} result(s), ` +
                `${optionalProviders.officialApiMetadata.filter(item => item._openSubtitlesHashMatch).length} exact hash match(es), ` +
                `${optionalProviders.officialApiMetadata.filter(item => item._openSubtitlesSizeIdMatch).length} explicit size match(es)`
            );
        }

        if (!subtitles.length) {
            if (videoHash) {
                const provisionalResponse = await provisionalTranslationResponse(
                    incomingStreamKey
                );
                if (provisionalResponse) return provisionalResponse;
            }
            return cachedTranslationResponse(contentKey, "subtitle search returned no candidates") ||
                subtitleResponse([]);
        }

        const result = rankCandidates(subtitles, extra);
        console.log(`Selection strategy: ${result.reason}`);

        const top = result.ranked.slice(0, 8);

        top.forEach((item, index) => {
            console.log(
                `#${index + 1} lang=${languageLabel(item.subtitle)} ` +
                `score=${item.fallbackScore.toFixed(1)} ` +
                `hashMatch=${item.explicitHash ? "YES" : "NO"} ` +
                `hashSource=${item.explicitHash ? (item.subtitle._hashEvidence || "provider") : "-"} ` +
                `verifiedRelease=${item.verifiedReleaseMatch ? "YES" : "NO"} ` +
                `sizeIdMatch=${item.officialSizeIdMatch ? "YES" : "NO"} ` +
                `sizeQueryMatch=${item.officialSizeQueryMatch ? "YES" : "NO"} ` +
                `titleMatch=${item.episodeTitle.known ? (item.episodeTitle.match ? "YES" : "NO") : "N/A"} ` +
                `timingGroup=${item.timingGroup || "-"} ` +
                `groupSize=${item.timingGroupSize || 0} ` +
                `timingFingerprint=${item.subtitle._timingFingerprint || "-"} ` +
                `releaseMatchTier=${item.releaseMatchTier || 0} ` +
                `releaseCompatibility=${item.releaseCompatibility || 0} ` +
                `hardConflict=${item.hardReleaseConflict ? "YES" : "NO"} ` +
                `filenameOverlap=${(item.filenameOverlapScore || 0).toFixed(1)} ` +
                `englishBonus=${item.englishPreferenceBonus || 0} ` +
                `provider=${item.subtitle._provider || "unknown"}`
            );
            console.log(`   ${subtitleName(item.subtitle)}`);
            if (
                item.subtitle._officialApiHashMatch ||
                item.subtitle._officialApiSizeIdMatch ||
                item.subtitle._officialApiSizeQueryMatch
            ) {
                console.log(
                    `   official API: ${item.subtitle._officialApiRelease || "(release unavailable)"} ` +
                    `title=${item.subtitle._officialApiTitle || "(title unavailable)"} ` +
                    `match=${item.subtitle._officialApiHashMatch
                        ? "HASH"
                        : (item.subtitle._officialApiSizeIdMatch ? "SIZE-ID" : "SIZE-QUERY")} ` +
                    `recordMatch=${item.subtitle._officialApiRecordMatch || "unknown"}`
                );
            }
            console.log(`   ${item.subtitle.url}`);
        });

        const selectedSizeIdMatch = result.sizeIdConfirmed === true;

        if (
            !result.explicitHashFound &&
            !selectedSizeIdMatch &&
            ((videoHash && !runtimeConfiguration().allowUnconfirmedFallback) ||
                (!videoHash && !runtimeConfiguration().allowNoHashFallback))
        ) {
            if (videoHash && !runtimeConfiguration().allowUnconfirmedFallback) {
                const provisionalResponse = await provisionalTranslationResponse(
                    incomingStreamKey
                );
                if (provisionalResponse) return provisionalResponse;

                const cachedResponse = cachedTranslationResponse(
                    contentKey,
                    "hash was supplied but no provider confirmed it"
                );
                if (cachedResponse) return cachedResponse;
            } else if (!videoHash && !runtimeConfiguration().allowNoHashFallback) {
                const cachedResponse = cachedTranslationResponse(
                    contentKey,
                    "no-hash fallback is disabled"
                );
                if (cachedResponse) return cachedResponse;
            }

            console.log(
                videoHash
                    ? "No provider explicitly confirmed a subtitle for the current videoHash."
                    : "No videoHash is available and filename/size fallback is disabled."
            );
            console.log(
                videoHash
                    ? "Hash-miss fallback is disabled. Set ALLOW_UNCONFIRMED_FALLBACK=true to enable it."
                    : "Set ALLOW_NO_HASH_FALLBACK=true to enable filename/size fallback."
            );
            return subtitleResponse([]);
        }

        if (!top[0]) {
            if (videoHash) {
                const provisionalResponse = await provisionalTranslationResponse(
                    incomingStreamKey
                );
                if (provisionalResponse) return provisionalResponse;
            }
            return cachedTranslationResponse(contentKey, "ranking returned no usable candidate") ||
                subtitleResponse([]);
        }

        const chosenRanked = top[0];
        const chosen = chosenRanked.subtitle;
        const hashConfirmed = chosenRanked.explicitHash === true;
        const sizeIdConfirmed =
            chosenRanked.officialSizeIdMatch === true ||
            result.sizeIdConfirmed === true;
        const chosenPayload = makePayload(chosen, extra.videoHash, incomingStreamKey);

        if (!videoHash) {
            console.log(
                `Hash grace period: ${runtimeConfiguration().hashGracePeriodSeconds}s ` +
                "from the first stream request; waiting before translation."
            );
            const hashResponse = await hashGrace.wait(
                runtimeConfiguration().hashGracePeriodSeconds * 1000
            );
            if (requestGeneration !== activeStreamState(configurationKey).generation) {
                throw backgroundCancellationError();
            }
            if (hashResponse?.subtitles?.length) {
                const hashElapsedMs = hashGrace.hashArrivalElapsedMs();
                const hashElapsed = hashElapsedMs >= 1000
                    ? `${(hashElapsedMs / 1000).toFixed(1)}s`
                    : `${hashElapsedMs}ms`;
                console.log(
                    `Hash request arrived during grace period after ${hashElapsed}; ` +
                    "returning its completed subtitle selection."
                );
                return hashResponse;
            }
            console.log(hashResponse
                ? "Hash-stage search returned no subtitle; continuing with filename/size selection."
                : "Hash grace period elapsed; continuing with filename/size selection.");
        }

        if (videoHash) {
            const cancelled = cancelSupersededTranslationForStream(
                incomingStreamKey,
                translationCacheKey(chosenPayload)
            );
            if (cancelled) {
                provisionalTranslations.delete(incomingStreamKey);
                console.log(
                    "Hash-stage ranking selected a different source; " +
                    "the older provisional translation was discarded."
                );
            }
        }

        const previousReady = getReadyTranslation(contentKey);
        const cachedHash = normalizeVideoHash(previousReady?.payload?.videoHash);
        const cachedHashMatchesCurrent = Boolean(
            !videoHash || !cachedHash || cachedHash === videoHash
        );
        const cachedHashBelongsToSameStream = Boolean(
            previousReady?.hashConfirmed &&
            safeText(previousReady.payload?.streamKey) === incomingStreamKey &&
            cachedHashMatchesCurrent
        );
        const cachedStreamFilename =
            previousReady?.streamFilename || previousReady?.payload?.sourceName || "";
        const cachedStreamParametersDiffer = Boolean(
            previousReady &&
            streamParametersDiffer(extra.filename, cachedStreamFilename)
        );
        const newScoreIsNotHigher = Boolean(
            previousReady &&
            chosenRanked.fallbackScore <= previousReady.selectionScore
        );

        if (previousReady) {
            console.log(
                `Score comparison: cached=${previousReady.selectionScore.toFixed(1)} ` +
                `([${languageLabel(previousReady.chosen)}] ${subtitleName(previousReady.chosen)}) ` +
                `current=${chosenRanked.fallbackScore.toFixed(1)} ` +
                `([${languageLabel(chosen)}] ${subtitleName(chosen)}) ` +
                `sameTranslation=${sameTranslationSource(previousReady.payload, chosenPayload) ? "YES" : "NO"} ` +
                `parametersCompatible=${cachedStreamParametersDiffer ? "NO" : "YES"}`
            );
        } else {
            console.log(
                `Score comparison: cached=UNAVAILABLE ` +
                `current=${chosenRanked.fallbackScore.toFixed(1)} ` +
                `([${languageLabel(chosen)}] ${subtitleName(chosen)}) ` +
                "sameTranslation=N/A parametersCompatible=N/A"
            );
        }

        if (
            previousReady &&
            !hashConfirmed &&
            !cachedStreamParametersDiffer &&
            (newScoreIsNotHigher || cachedHashBelongsToSameStream)
        ) {
            if (cachedHashBelongsToSameStream) {
                console.log(
                    "Cached subtitle has a confirmed hash for the same stream. " +
                    "Reusing it without another Gemini request."
                );
            } else {
                console.log(
                    `New candidate score ${chosenRanked.fallbackScore.toFixed(1)} ` +
                    `is not higher than cached score ${previousReady.selectionScore.toFixed(1)}. ` +
                    "Reusing cached translation without another Gemini request."
                );
            }
            const cachedResponse = cachedTranslationResponse(
                contentKey,
                cachedHashBelongsToSameStream
                    ? "cached hash belongs to the same stream"
                    : "new stream candidate was not better than the cached selection"
            );
            if (cachedResponse) return cachedResponse;
        } else if (previousReady && cachedStreamParametersDiffer && !hashConfirmed) {
            console.log(
                "Cached score ignored because stream resolution, codec or source family differs. " +
                "Translating the current stream candidate."
            );
        }

        console.log("");
        console.log("READY-BEFORE-DISPLAY MODE");
        console.log(
            `Best source selected. Stremio will NOT receive the ${targetLanguageName()} ` +
            "subtitle entry until translation is complete."
        );
        console.log(
            `Chosen source: [${languageLabel(chosen)}] ${subtitleName(chosen)}`
        );

        const readyStarted = Date.now();

        let translationPromise;
        if (!videoHash) {
            // Store before awaiting: the second Stremio request commonly
            // arrives while Gemini is still translating the first request.
            translationPromise = translatePayload(chosenPayload, {
                backgroundGeneration: requestGeneration,
                backgroundConfigurationKey: configurationKey
            });
            pruneProvisionalTranslations();
            provisionalTranslations.set(incomingStreamKey, {
                payload: chosenPayload,
                chosen,
                sizeIdConfirmed,
                promise: translationPromise,
                createdAt: Date.now()
            });
        } else {
            translationPromise = translatePayload(chosenPayload, {
                backgroundGeneration: requestGeneration,
                backgroundConfigurationKey: configurationKey
            });
        }

        // Important: wait for translation and cache completion BEFORE returning
        // any subtitle entry to Stremio. This prevents Stremio from selecting a
        // URL that is still processing and then caching a timeout/500 result.
        await translationPromise;

        if (requestGeneration !== activeStreamState(configurationKey).generation) {
            throw backgroundCancellationError();
        }

        if (result.explicitHashFound) {
            const exactHashCandidate = result.ranked.find(item => item.explicitHash);
            const verifiedSource = Boolean(
                chosenRanked.explicitHash ||
                safeText(chosenRanked.timingGroup).startsWith("fp:")
            )
                ? chosen
                : exactHashCandidate?.subtitle;

            if (verifiedSource) {
                rememberVerifiedReleaseMatch(
                    args.type,
                    args.id,
                    extra.filename,
                    verifiedSource,
                    videoHash
                );
            }
        }

        rememberReadyTranslation(
            contentKey,
            chosenPayload,
            chosen,
            hashConfirmed,
            sizeIdConfirmed,
            chosenRanked.fallbackScore,
            extra.filename,
            extra.videoSize
        );

        const readySeconds = ((Date.now() - readyStarted) / 1000).toFixed(1);
        console.log(
            `Subtitle is fully READY after ${readySeconds}s. Returning it to Stremio now.`
        );

        return subtitleResponse([
            translatedSubtitleEntry(
                chosenPayload,
                chosen,
                videoHash,
                hashConfirmed,
                sizeIdConfirmed
            )
        ]);
    } catch (error) {
        if (error?.code === "BACKGROUND_CANCELLED") {
            console.log(error.message);
            return subtitleResponse([]);
        }

        console.error("Subtitle selection/translation error:");
        console.error(error);

        // Never expose a half-ready/broken subtitle URL.
        return cachedTranslationResponse(contentKey, "new stream selection or translation failed") ||
            subtitleResponse([]);
    }
}

function sendVtt(response, statusCode, text) {
    response.writeHead(statusCode, {
        "Content-Type": "text/vtt; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=86400"
    });
    response.end(text);
}

function sendSrt(response, statusCode, text) {
    response.writeHead(statusCode, {
        "Content-Type": "application/x-subrip; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=86400"
    });
    response.end(text);
}

function sendText(response, statusCode, text) {
    response.writeHead(statusCode, {
        "Content-Type": "text/plain; charset=utf-8",
        "Access-Control-Allow-Origin": "*"
    });
    response.end(text);
}

async function serveTranslatedSubtitle(
    encodedPayload,
    signature,
    format,
    response,
    requestIp = ""
) {
    try {
        if (
            encodedPayload.length > 32768 ||
            !validTranslationUrlSignature(encodedPayload, signature)
        ) {
            sendText(response, 403, "Invalid or expired translation URL.");
            return;
        }

        let payload;
        let sourceUrl;
        try {
            payload = JSON.parse(base64UrlDecode(encodedPayload));
            sourceUrl = new URL(safeText(payload?.sourceUrl));
        } catch {
            sendText(response, 400, "Invalid translation payload.");
            return;
        }
        if (
            !["http:", "https:"].includes(sourceUrl.protocol) ||
            !safeText(payload?.sourceName) ||
            !safeText(payload?.sourceLang)
        ) {
            sendText(response, 400, "Invalid translation payload.");
            return;
        }

        const configurationToken = safeText(payload.configurationToken);
        const configuration =
            !configurationToken || configurationToken === "environment"
                ? DEFAULT_RUNTIME_CONFIGURATION
                : loadRuntimeConfiguration(configurationToken);
        if (!configuration) {
            sendText(response, 410, "This addon configuration no longer exists.");
            return;
        }
        if (
            payload.targetLanguage &&
            payload.targetLanguage !== configuration.targetLanguage
        ) {
            sendText(response, 409, "Translation URL target language does not match its configuration.");
            return;
        }

        const configuredFormat = configuration.useSrtFormat ? "srt" : "vtt";
        if (format !== configuredFormat) {
            sendText(response, 409, "Translation URL subtitle format does not match its configuration.");
            return;
        }

        const requestConfiguration = Object.freeze({
            ...configuration,
            requestIp: safeText(requestIp)
        });
        const vtt = await runtimeConfigurationStorage.run(
            requestConfiguration,
            () => translatePayload(payload)
        );
        if (format === "srt") {
            sendSrt(response, 200, renderVttAsSrt(vtt));
        } else {
            sendVtt(response, 200, vtt);
        }
    } catch (error) {
        console.error("\nTRANSLATION REQUEST ERROR:");
        console.error(error);
        if (error?.retryAfterSeconds) {
            response.setHeader("Retry-After", String(error.retryAfterSeconds));
        }
        sendText(
            response,
            error?.status || 500,
            `Translation failed: ${error.message}`
        );
    }
}

const PUBLIC_DIRECTORY = path.join(__dirname, "public");
const addonInterface = builder.getInterface();
const defaultAddonRouter = getRouter({
    manifest,
    get: addonInterface.get
});
const configuredRouterCache = new Map();
const CONFIGURED_ROUTER_CACHE_MAX_ENTRIES = 250;

function setNoStore(response) {
    response.setHeader(
        "Cache-Control",
        "no-store, no-cache, must-revalidate, private, max-age=0"
    );
    response.setHeader("Pragma", "no-cache");
    response.setHeader("Expires", "0");
}

function requestBaseUrl(request) {
    const configured = safeText(process.env.PUBLIC_ADDON_BASE_URL)
        .trim()
        .replace(/\/+$/, "");
    if (/^https?:\/\//i.test(configured)) return configured;

    const forwardedProtocol = safeText(request.get("x-forwarded-proto"))
        .split(",")[0]
        .trim()
        .toLowerCase();
    const protocol = ["http", "https"].includes(forwardedProtocol)
        ? forwardedProtocol
        : request.protocol;
    const host = safeText(request.get("host")).trim();
    if (!/^(?:\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i.test(host)) {
        return `http://127.0.0.1:${PORT}`;
    }
    return `${protocol}://${host}`;
}

function sameOriginRequest(request) {
    const origin = safeText(request.get("origin")).trim();
    if (!origin) return true;
    try {
        return new URL(origin).host === safeText(request.get("host"));
    } catch {
        return false;
    }
}

function configuredManifest(configuration, baseUrl) {
    return {
        ...manifest,
        id: `${manifest.id}.${sha256(configuration.token).slice(0, 12)}`,
        name: `SyncLingo · ${configuration.targetLanguageName}`,
        logo: `${baseUrl}/icon.png`,
        behaviorHints: { configurable: true }
    };
}

function routerForConfiguration(configuration, baseUrl) {
    const cacheKey = `${configuration.token}|${baseUrl}`;
    if (configuredRouterCache.has(cacheKey)) {
        return configuredRouterCache.get(cacheKey);
    }

    const router = getRouter({
        manifest: configuredManifest(configuration, baseUrl),
        get: addonInterface.get
    });
    configuredRouterCache.set(cacheKey, router);
    while (configuredRouterCache.size > CONFIGURED_ROUTER_CACHE_MAX_ENTRIES) {
        configuredRouterCache.delete(configuredRouterCache.keys().next().value);
    }
    return router;
}

function installDetails(configuration, request) {
    const baseUrl = requestBaseUrl(request);
    const manifestUrl =
        `${baseUrl}/addon/${encodeURIComponent(configuration.token)}/manifest.json`;
    return {
        token: configuration.token,
        targetLanguage: configuration.targetLanguage,
        targetLanguageName: configuration.targetLanguageName,
        manifestUrl,
        installUrl: manifestUrl.replace(/^https?:\/\//i, "stremio://"),
        configureUrl:
            `${baseUrl}/configure?config=${encodeURIComponent(configuration.token)}`
    };
}

const rateLimitBuckets = new Map();
const geminiDailyTokenUsage = new Map();

function sharedGeminiLimitError(message, retryAfterSeconds = 30) {
    const error = new Error(message);
    error.status = 429;
    error.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
    return error;
}

function consumeInternalRateLimit(name, identity, maximumRequests, windowMs) {
    if (!maximumRequests) return;
    const now = Date.now();
    const normalizedIdentity = safeText(identity || "unknown").slice(0, 256);
    const key = `${name}:${normalizedIdentity}`;
    let bucket = rateLimitBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
        bucket = { count: 0, resetAt: now + windowMs };
        rateLimitBuckets.set(key, bucket);
    }
    if (bucket.count >= maximumRequests) {
        throw sharedGeminiLimitError(
            "The shared Gemini translation limit was reached. Please try again later.",
            (bucket.resetAt - now) / 1000
        );
    }
    bucket.count++;
    if (rateLimitBuckets.size > 10000) pruneRateLimitBuckets();
}

function countServerGeminiJobs() {
    let count = 0;
    for (const job of activeTranslationJobs.values()) {
        if (job.serverProvidedGemini) count++;
    }
    return count;
}

function enforceServerGeminiConcurrency(job) {
    const active = countServerGeminiJobs();
    if (active <= GEMINI_TRANSLATION_CONCURRENCY) return;
    throw sharedGeminiLimitError(
        `The server is already translating ${GEMINI_TRANSLATION_CONCURRENCY} subtitle(s). Please try again shortly.`,
        30
    );
}

function estimateGeminiInputTokens(cues) {
    const characters = cues.reduce(
        (total, cue) => total + safeText(cue.text).length,
        0
    );
    // Four characters is a deliberately conservative estimate for mixed
    // natural-language subtitle input. A small per-cue allowance covers the
    // JSON/index formatting sent alongside the text.
    return Math.max(1, Math.ceil(characters / 4) + cues.length * 4);
}

function reserveServerGeminiJobLimits(configuration, job) {
    const requestIp = safeText(configuration.requestIp || "unknown");
    const configurationKey = safeText(
        configuration.token || job.configurationKey || "environment"
    );
    consumeInternalRateLimit(
        "gemini-translation-ip",
        requestIp,
        GEMINI_TRANSLATION_IP_RATE_LIMIT,
        10 * 60 * 1000
    );
    consumeInternalRateLimit(
        "gemini-translation-configuration",
        configurationKey,
        GEMINI_TRANSLATION_CONFIGURATION_RATE_LIMIT,
        10 * 60 * 1000
    );
    job.serverGeminiLimitsReserved = true;
}

function reserveServerGeminiDailyTokens(configuration, cues) {
    const estimatedTokens = estimateGeminiInputTokens(cues);
    const day = new Date().toISOString().slice(0, 10);
    const configurationKey = safeText(configuration.token || "environment");
    for (const key of geminiDailyTokenUsage.keys()) {
        if (!key.includes(`:${day}`)) geminiDailyTokenUsage.delete(key);
    }
    const requests = [
        {
            key: `server:${day}`,
            limit: GEMINI_TRANSLATION_DAILY_TOKEN_LIMIT,
            label: "The server's shared Gemini daily token budget"
        },
        {
            key: `configuration:${day}:${configurationKey}`,
            limit: GEMINI_TRANSLATION_CONFIGURATION_DAILY_TOKEN_LIMIT,
            label: "This configuration's shared Gemini daily token budget"
        }
    ].filter(item => item.limit > 0);

    const now = Date.now();
    const tomorrow = new Date(`${day}T00:00:00.000Z`).getTime() + 86400000;
    for (const item of requests) {
        const used = geminiDailyTokenUsage.get(item.key) || 0;
        if (used + estimatedTokens > item.limit) {
            throw sharedGeminiLimitError(
                `${item.label} was reached. Please try again after the daily reset.`,
                (tomorrow - now) / 1000
            );
        }
    }

    for (const item of requests) {
        geminiDailyTokenUsage.set(
            item.key,
            (geminiDailyTokenUsage.get(item.key) || 0) + estimatedTokens
        );
    }
    while (geminiDailyTokenUsage.size > 10000) {
        geminiDailyTokenUsage.delete(geminiDailyTokenUsage.keys().next().value);
    }
    console.log(
        `Shared Gemini budget reserved ~${estimatedTokens} input token(s) for ${cues.length} cue(s).`
    );
}

function pruneRateLimitBuckets() {
    const now = Date.now();
    for (const [key, bucket] of rateLimitBuckets) {
        if (bucket.resetAt <= now) rateLimitBuckets.delete(key);
    }
    while (rateLimitBuckets.size > 50000) {
        rateLimitBuckets.delete(rateLimitBuckets.keys().next().value);
    }
}

function fixedWindowRateLimiter(name, maximumRequests, windowMs, keyFunction) {
    return (request, response, next) => {
        const now = Date.now();
        const maximum = typeof maximumRequests === "function"
            ? maximumRequests()
            : maximumRequests;
        const identity = safeText(
            keyFunction ? keyFunction(request) : request.ip
        ).slice(0, 256);
        const key = `${name}:${identity}`;
        let bucket = rateLimitBuckets.get(key);
        if (!bucket || bucket.resetAt <= now) {
            bucket = { count: 0, resetAt: now + windowMs };
            rateLimitBuckets.set(key, bucket);
        }

        const remaining = Math.max(0, maximum - bucket.count - 1);
        response.setHeader("RateLimit-Limit", String(maximum));
        response.setHeader("RateLimit-Remaining", String(remaining));
        response.setHeader("RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));

        if (bucket.count >= maximum) {
            const retryAfterSeconds = Math.max(
                1,
                Math.ceil((bucket.resetAt - now) / 1000)
            );
            response.setHeader("Retry-After", String(retryAfterSeconds));
            response.status(429).json({
                error: "Too many requests. Please wait before trying again.",
                retryAfterSeconds
            });
            return;
        }

        bucket.count++;
        if (rateLimitBuckets.size > 10000) pruneRateLimitBuckets();
        next();
    };
}

const configurationMutationRateLimiter = fixedWindowRateLimiter(
    "configuration-mutation",
    () => CONFIGURATION_CREATE_RATE_LIMIT,
    60 * 60 * 1000
);
const geminiTestRateLimiter = fixedWindowRateLimiter(
    "gemini-test",
    () => GEMINI_TEST_RATE_LIMIT,
    60 * 60 * 1000
);
const subtitleSearchRateLimiter = fixedWindowRateLimiter(
    "subtitle-search",
    () => SUBTITLE_SEARCH_RATE_LIMIT,
    10 * 60 * 1000,
    request => `${request.ip}:${safeText(request.params?.token || "environment")}`
);
const translationRateLimiter = fixedWindowRateLimiter(
    "translation",
    () => TRANSLATION_RATE_LIMIT,
    10 * 60 * 1000
);

function trustProxySetting() {
    if (/^(0|false|no)$/i.test(TRUST_PROXY)) return false;
    if (/^(1|true|yes)$/i.test(TRUST_PROXY)) return true;
    if (/^\d+$/.test(TRUST_PROXY)) return Number.parseInt(TRUST_PROXY, 10);
    return TRUST_PROXY.includes(",") ? TRUST_PROXY.split(",").map(value => value.trim()) : TRUST_PROXY;
}

async function adminStorageStats() {
    let translationBytes = 0, translations = 0, incomplete = 0;
    for (const entry of await fsp.readdir(CACHE_DIR, { withFileTypes: true })) {
        if (!entry.isFile() || !/^[a-f0-9]{64}\.(?:vtt|progress\.json)$/i.test(entry.name)) continue;
        try {
            translationBytes += (await fsp.stat(path.join(CACHE_DIR, entry.name))).size;
            if (entry.name.endsWith(".vtt")) translations++; else incomplete++;
        } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    return { configurations: configurationStorageStatsSync(), translationBytes, translations, incomplete,
        activeTranslations: activeTranslationJobs.size, configurationDirectory: CONFIGURATION_DIRECTORY };
}

function exportAdminConfigurations() {
    const files = configurationFilesSync();
    if (files.reduce((sum, file) => sum + fs.statSync(file).size, 0) > 10 * 1024 * 1024) {
        throw new Error("Use a filesystem backup for a large installation.");
    }
    return { version: 1, configurations: files.map(file => ({
        token: path.basename(file, ".json.enc"), text: fs.readFileSync(file, "utf8"),
        lastUsedAt: fs.statSync(file).mtimeMs
    })) };
}

function importAdminConfigurations(backup) {
    if (backup?.version !== 1 || !Array.isArray(backup.configurations) || backup.configurations.length > CONFIGURATION_MAX_ENTRIES) {
        throw new Error("Invalid backup.");
    }
    const seen = new Set(), pending = [];
    let skipped = 0;
    for (const item of backup.configurations) {
        if (!/^[A-Za-z0-9_-]{32}$/.test(item?.token) || seen.has(item.token) || typeof item.text !== "string" ||
            Buffer.byteLength(item.text) > 96 * 1024 || !Number.isFinite(item.lastUsedAt) || item.lastUsedAt < 0 || item.lastUsedAt > Date.now()) {
            throw new Error("Invalid backup entry.");
        }
        seen.add(item.token);
        const stored = decryptedConfigurationText(item.text);
        if (stored.token !== item.token || !TARGET_LANGUAGES[stored.targetLanguage] || (!stored.geminiApiKey && !GEMINI_API_KEY)) throw new Error("Invalid encrypted configuration.");
        const file = configurationFilePath(item.token);
        if (fs.existsSync(file)) { skipped++; continue; }
        pending.push({ ...item, file });
    }
    const stats = configurationStorageStatsSync();
    if (stats.entries + pending.length > CONFIGURATION_MAX_ENTRIES || stats.bytes + pending.reduce((sum, item) => sum + Buffer.byteLength(item.text), 0) > CONFIGURATION_MAX_STORAGE_BYTES) {
        throw new Error("Configuration storage limit exceeded.");
    }
    const written = [];
    try {
        for (const item of pending) {
            fs.writeFileSync(item.file, item.text, { flag: "wx", mode: 0o600 });
            written.push(item.file);
            const time = new Date(item.lastUsedAt);
            fs.utimesSync(item.file, time, time);
        }
    } catch (error) {
        for (const file of written) fs.unlinkSync(file);
        throw error;
    }
    return { imported: written.length, skipped };
}

async function adminProviderTest() {
    const results = [];
    for (const [name, url, headers] of [
        ["Official OpenSubtitles V3", `${OFFICIAL_V3_ROOT.replace(/\/+$/, "")}/manifest.json`, {}],
        ...(OPENSUBTITLES_API_KEY ? [["OpenSubtitles metadata API", `${OPENSUBTITLES_API_ROOT}/infos/languages`, { "api-key": OPENSUBTITLES_API_KEY }]] : [])
    ]) {
        try {
            const result = await fetch(url, { headers: { ...headers, "user-agent": `SyncLingo/${APP_VERSION}` }, signal: AbortSignal.timeout(10000), redirect: "error" });
            await result.body?.cancel();
            results.push({ name, ok: result.ok, message: `HTTP ${result.status}` });
        } catch { results.push({ name, ok: false, message: "Connection failed or timed out." }); }
    }
    return { results };
}

const webApp = express();
webApp.disable("x-powered-by");
webApp.set("trust proxy", trustProxySetting());
webApp.use((request, response, next) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Frame-Options", "DENY");
    response.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; " +
        "img-src 'self' data:; connect-src 'self'; base-uri 'none'; " +
        "form-action 'self'; frame-ancestors 'none'"
    );
    if (request.secure) {
        response.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
});
webApp.use("/admin", createAdminRouter({
    store: serverSettings, publicDirectory: PUBLIC_DIRECTORY, version: APP_VERSION,
    languages: TARGET_LANGUAGES, storageStats: adminStorageStats, maintenance: runStorageMaintenance,
    clearIncomplete: clearIncompleteTranslations,
    exportConfigurations: exportAdminConfigurations, importConfigurations: importAdminConfigurations,
    providerTest: adminProviderTest,
    // Print a one-time setup link only for the real server process, not tests.
    announceSetup: require.main === module
}));
webApp.use((request, response, next) => {
    if (!REQUIRE_HTTPS || request.secure || request.path === "/health") {
        next();
        return;
    }

    const host = safeText(request.get("host")).trim();
    if (
        ["GET", "HEAD"].includes(request.method) &&
        /^(?:\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i.test(host)
    ) {
        response.redirect(308, `https://${host}${request.originalUrl}`);
        return;
    }
    response.status(426).json({ error: "HTTPS is required." });
});
webApp.use(express.json({ limit: "96kb", type: "application/json" }));

webApp.get("/health", (request, response) => {
    response.json({
        status: "ok",
        version: APP_VERSION,
        configuredInstallationsInMemory: runtimeConfigurationCache.size
    });
});

webApp.get("/api/options", (request, response) => {
    setNoStore(response);
    response.json({
        version: APP_VERSION,
        targetLanguages: Object.entries(TARGET_LANGUAGES).map(([code, name]) => ({
            code,
            name
        })),
        geminiModels: GEMINI_MODELS,
        translationInstructions: DEFAULT_TRANSLATION_INSTRUCTIONS,
        sharedProviders: {
            geminiApiKey: Boolean(GEMINI_API_KEY),
            openSubtitlesApiKey: Boolean(OPENSUBTITLES_API_KEY),
            scsManifestToken: Boolean(SCS_MANIFEST_TOKEN),
            wyzieApiKey: Boolean(WYZIE_API_KEY),
            subDlApiKey: Boolean(SUBDL_API_KEY),
            subSourceApiKey: Boolean(SUBSOURCE_API_KEY)
        },
        defaults: {
            targetLanguage: DEFAULT_TARGET_LANGUAGE_CODE,
            geminiModels: GEMINI_MODELS,
            translationInstructions: DEFAULT_TRANSLATION_INSTRUCTIONS,
            hashGracePeriodSeconds: HASH_GRACE_PERIOD_SECONDS,
            enableV3Plus: ENABLE_V3_PLUS,
            allowUnconfirmedFallback: ALLOW_UNCONFIRMED_FALLBACK,
            allowNoHashFallback: ALLOW_NO_HASH_FALLBACK,
            preferEnglishSource: PREFER_ENGLISH_SOURCE,
            useSrtFormat: USE_SRT_SUBTITLE_FORMAT,
            translationTargetInputTokens: TRANSLATION_TARGET_INPUT_TOKENS,
            translationMaxCuesPerBatch: TRANSLATION_MAX_CUES_PER_BATCH,
            timingFingerprintCandidateLimit: 8,
            timingFingerprintDownloadConcurrency: TIMING_FINGERPRINT_DOWNLOAD_CONCURRENCY,
            optionalProviderTimeoutSeconds: 12,
            subtitleDownloadTimeoutSeconds: 20,
            geminiBatchTimeoutSeconds: 30,
            geminiAllTimeoutSeconds: 180
        }
    });
});

webApp.get("/api/configurations/:token", (request, response) => {
    setNoStore(response);
    const configuration = loadRuntimeConfiguration(request.params.token);
    if (!configuration) {
        response.status(404).json({ error: "Configuration not found." });
        return;
    }
    response.json({
        configuration: editableRuntimeConfiguration(configuration),
        install: installDetails(configuration, request)
    });
});

webApp.post("/api/configurations", configurationMutationRateLimiter, (request, response) => {
    setNoStore(response);
    if (!sameOriginRequest(request)) {
        response.status(403).json({ error: "Cross-origin configuration requests are blocked." });
        return;
    }

    try {
        const configuration = saveRuntimeConfiguration(request.body || {});
        response.status(201).json({ install: installDetails(configuration, request) });
    } catch (error) {
        response.status(error.status || 400).json({ error: error.message });
    }
});

webApp.delete(
    "/api/configurations/:token",
    configurationMutationRateLimiter,
    (request, response) => {
        setNoStore(response);
        if (!sameOriginRequest(request)) {
            response.status(403).json({
                error: "Cross-origin configuration requests are blocked."
            });
            return;
        }

        try {
            if (!deleteRuntimeConfiguration(request.params.token)) {
                response.status(404).json({ error: "Configuration not found." });
                return;
            }
            response.json({ deleted: true });
        } catch (error) {
            response.status(500).json({ error: "Could not delete configuration." });
        }
    }
);

webApp.post("/api/test-gemini", geminiTestRateLimiter, async (request, response) => {
    setNoStore(response);
    if (!sameOriginRequest(request)) {
        response.status(403).json({ error: "Cross-origin validation requests are blocked." });
        return;
    }

    const requestedApiKey = safeText(request.body?.apiKey).trim();
    const apiKey = requestedApiKey || GEMINI_API_KEY;
    const model = safeText(request.body?.model || GEMINI_MODELS[0]).trim();
    if (!apiKey || apiKey.length > 512 || !/^gemini-[a-z0-9.-]+$/i.test(model)) {
        response.status(400).json({
            error: "Enter a valid Gemini API key and model, or configure a server Gemini key."
        });
        return;
    }

    try {
        const validationResponse = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "x-goog-api-key": apiKey
                },
                body: JSON.stringify({
                    contents: [{ role: "user", parts: [{ text: "Reply with only OK" }] }],
                    generationConfig: { maxOutputTokens: 8 }
                }),
                signal: AbortSignal.timeout(15000)
            }
        );
        const payload = await validationResponse.json().catch(() => ({}));
        if (!validationResponse.ok) {
            response.status(400).json({
                error: payload?.error?.message ||
                    `Gemini returned HTTP ${validationResponse.status}.`
            });
            return;
        }
        response.json({ ok: true, message: `${model} accepted the key.` });
    } catch (error) {
        response.status(400).json({ error: error.message });
    }
});

webApp.get("/manifest.json", (request, response) => {
    setNoStore(response);
    response.setHeader("Access-Control-Allow-Origin", "*");
    const baseUrl = requestBaseUrl(request);
    response.json({
        ...manifest,
        logo: `${baseUrl}/icon.png`
    });
});

webApp.get(["/addon/:token", "/addon/:token/", "/addon/:token/configure"],
    (request, response) => {
        setNoStore(response);
        response.redirect(
            302,
            `/configure?config=${encodeURIComponent(request.params.token)}`
        );
    }
);

webApp.use("/addon/:token", (request, response, next) => {
    if (request.path.startsWith("/subtitles/")) {
        subtitleSearchRateLimiter(request, response, next);
        return;
    }
    next();
}, (request, response, next) => {
    const configuration = loadRuntimeConfiguration(request.params.token);
    if (!configuration) {
        setNoStore(response);
        response.status(404).json({ error: "Configuration not found. Open /configure to create one." });
        return;
    }

    const baseUrl = requestBaseUrl(request);
    const router = routerForConfiguration(configuration, baseUrl);
    const requestConfiguration = Object.freeze({
        ...configuration,
        publicBaseUrl: baseUrl,
        requestIp: request.ip
    });
    runtimeConfigurationStorage.run(
        requestConfiguration,
        () => router(request, response, next)
    );
});

webApp.get(
    [
        "/translated/:payload.:signature.vtt",
        "/translated/:payload.:signature.srt"
    ],
    translationRateLimiter,
    async (request, response) => {
    const format = request.path.toLowerCase().endsWith(".srt") ? "srt" : "vtt";
    await serveTranslatedSubtitle(
        safeText(request.params.payload),
        safeText(request.params.signature),
        format,
        response,
        request.ip
    );
});

// Keep the original environment-variable installation functional at
// /subtitles/... while the bare manifest guides new users through /configure.
webApp.use((request, response, next) => {
    if (request.path.startsWith("/subtitles/")) {
        subtitleSearchRateLimiter(request, response, () => {
            const defaultRequestConfiguration = Object.freeze({
                ...DEFAULT_RUNTIME_CONFIGURATION,
                publicBaseUrl: requestBaseUrl(request),
                requestIp: request.ip
            });
            runtimeConfigurationStorage.run(
                defaultRequestConfiguration,
                () => defaultAddonRouter(request, response, next)
            );
        });
        return;
    }
    const defaultRequestConfiguration = Object.freeze({
        ...DEFAULT_RUNTIME_CONFIGURATION,
        publicBaseUrl: requestBaseUrl(request),
        requestIp: request.ip
    });
    runtimeConfigurationStorage.run(
        defaultRequestConfiguration,
        () => defaultAddonRouter(request, response, next)
    );
});

webApp.use(express.static(PUBLIC_DIRECTORY, {
    index: false,
    maxAge: "1h",
    setHeaders(response, servedPath) {
        if (/\.(html|js|css)$/i.test(servedPath)) setNoStore(response);
    }
}));

webApp.get(["/", "/configure", "/configure/"], (request, response) => {
    setNoStore(response);
    response.sendFile(path.join(PUBLIC_DIRECTORY, "index.html"));
});

webApp.get(["/privacy", "/privacy/"], (request, response) => {
    setNoStore(response);
    response.sendFile(path.join(PUBLIC_DIRECTORY, "privacy.html"));
});

webApp.use((request, response) => {
    response.status(404).json({ error: "Not found." });
});

function runtimeSanityCheck() {
    const requiredFunctions = {
        fetchJson,
        fetchOfficialV3Candidates,
        mergeProviderCandidates,
        queryV3PlusLanguageGroup,
        fetchAllV3PlusCandidates,
        translatePayload,
        buildUpstreamUrl,
        v3PlusConfiguredBase
    };

    for (const [name, value] of Object.entries(requiredFunctions)) {
        if (typeof value !== "function") {
            throw new Error(`Startup sanity check failed: ${name} is not defined as a function.`);
        }
    }

    const configuredPublicBase = safeText(process.env.PUBLIC_ADDON_BASE_URL).trim();
    if (
        REQUIRE_HTTPS &&
        configuredPublicBase &&
        !/^https:\/\//i.test(configuredPublicBase)
    ) {
        throw new Error("PUBLIC_ADDON_BASE_URL must use https:// when REQUIRE_HTTPS=true.");
    }
    console.log("Startup sanity check: OK");
}

runtimeSanityCheck();

let storageMaintenanceTimer = null;
function rescheduleStorageMaintenance() {
    if (!storageMaintenanceTimer) return;
    clearInterval(storageMaintenanceTimer);
    storageMaintenanceTimer = setInterval(() => {
        pruneRateLimitBuckets();
        runStorageMaintenance().catch(error => {
            console.warn(`Storage maintenance failed: ${error.message}`);
        });
    }, STORAGE_MAINTENANCE_INTERVAL_MS);
    storageMaintenanceTimer.unref();
}

function startServers() {
    runStorageMaintenance().catch(error => {
        console.warn(`Initial storage maintenance failed: ${error.message}`);
    });
    rescheduleStorageMaintenance();

    const webServer = http.createServer(webApp);
    webServer.listen(PORT, HOST, () => {
        console.log("");
        console.log(`SyncLingo v${manifest.version}`);
        console.log(`Configuration UI: http://127.0.0.1:${PORT}/configure`);
        console.log(`Admin UI: http://127.0.0.1:${PORT}/admin`);
        console.log(`Bare manifest: http://127.0.0.1:${PORT}/manifest.json`);
        console.log(`Web listener: ${HOST}:${PORT}`);
        console.log(`HTTPS enforcement: ${REQUIRE_HTTPS ? "enabled" : "disabled"}`);
        console.log(`Official OpenSubtitles V3 root: ${OFFICIAL_V3_ROOT}`);
        console.log(`Shared Gemini key: ${GEMINI_API_KEY ? "configured" : "not configured"}`);
        console.log(
            `Shared Gemini limits: ${GEMINI_TRANSLATION_IP_RATE_LIMIT}/IP and ` +
            `${GEMINI_TRANSLATION_CONFIGURATION_RATE_LIMIT}/configuration per 10m, ` +
            `${GEMINI_TRANSLATION_CONCURRENCY} concurrent, ` +
            `${GEMINI_TRANSLATION_DAILY_TOKEN_LIMIT || "unlimited"} server tokens/day`
        );
        console.log(
            `Environment-default target: ${DEFAULT_TARGET_LANGUAGE_NAME}; ` +
            "UI-created installations use their selected target language."
        );
        console.log("Ready-before-display and two-stage hash mode: enabled");
        console.log(
            `Retention: configurations=${CONFIGURATION_MAX_AGE_MS / 86400000}d, ` +
            `translations=${TRANSLATION_CACHE_MAX_AGE_MS / 86400000}d`
        );
        console.log("");
    });

    return {
        webServer,
        maintenanceTimer: storageMaintenanceTimer
    };
}

if (require.main === module) {
    startServers();
}

module.exports = {
    webApp,
    manifest,
    startServers,
    normalizedRuntimeConfiguration,
    configuredManifest,
    loadRuntimeConfiguration,
    renderVttAsSrt,
    downloadSubtitleText,
    subtitleBytesToText,
    translateCueBatch,
    enrichWithTimingFingerprints,
    translatePayload,
    withRuntimeConfiguration: (configuration, work) =>
        runtimeConfigurationStorage.run(configuration, work)
};
