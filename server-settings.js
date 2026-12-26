"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { isIP } = require("node:net");

// Only these settings may be edited in the browser. Routing/storage paths and
// the encryption key cannot be changed through an authenticated HTTP request.
const groups = {
    hosting: "Hosting", translation: "Translation defaults", providers: "Shared service keys",
    storage: "Storage and retention", limits: "Request limits"
};
const schema = [];
function field(key, label, group, type, defaultValue, extra = {}) {
    schema.push({ key, label, group, type, defaultValue, ...extra });
}
field("HOST", "Listen address", "hosting", "host", "0.0.0.0", { restartRequired: true });
field("PORT", "Listen port", "hosting", "number", 7000, { min: 1, max: 65535, restartRequired: true });
field("PUBLIC_ADDON_BASE_URL", "Public HTTPS URL", "hosting", "url", "", { restartRequired: true, help: "Leave blank for local use or automatic tunnel URL detection. Changing the URL requires reinstalling existing addons." });
field("REQUIRE_HTTPS", "Require HTTPS for public requests", "hosting", "boolean", false, { restartRequired: true });
field("TRUST_PROXY", "Trusted proxy addresses", "hosting", "proxy", "loopback", { restartRequired: true, help: "Use loopback for a proxy on this machine. For another proxy, enter its IP or CIDR range." });
field("ADMIN_LOCAL_ONLY", "Allow admin access only on localhost", "hosting", "boolean", false, { restartRequired: true });
field("TARGET_LANGUAGE", "Default target language", "translation", "language", "eng");
field("GEMINI_MODELS", "Default Gemini models (in order)", "translation", "models", ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.5-flash", "gemini-3.6-flash"]);
field("GEMINI_MODEL_ROUND_COOLDOWN_MS", "Model retry cooldown · milliseconds", "translation", "number", 30000, { min: 1000, max: 120000 });
field("TRANSLATION_MAX_CUES_PER_BATCH", "Default cue ceiling", "translation", "number", 200, { min: 25, max: 500 });
field("TRANSLATION_TARGET_INPUT_TOKENS", "Default token target", "translation", "number", 10000, { min: 1000, max: 50000 });
field("HASH_GRACE_PERIOD_SECONDS", "Wait for video hash · seconds", "translation", "number", 15, { min: 0, max: 60 });
field("USE_SRT_SUBTITLE_FORMAT", "Use SRT by default", "translation", "boolean", true);
field("PREFER_ENGLISH_SOURCE", "Prefer English within matching timings", "translation", "boolean", true);
field("ALLOW_NO_HASH_FALLBACK", "Allow selection without a hash", "translation", "boolean", true);
field("ALLOW_UNCONFIRMED_FALLBACK", "Allow filename fallback when hash search finds no match", "translation", "boolean", true);
field("ENABLE_V3_PLUS", "Enable community V3 Plus", "providers", "boolean", false);
field("GEMINI_API_KEY", "Shared Gemini API key", "providers", "secret", "", { max: 512, help: "Fallback for private installations without a personal Gemini key. Never displayed to addon users." });
for (const [key, label, max] of [
    ["OPENSUBTITLES_API_KEY", "OpenSubtitles metadata API key", 512],
    ["SCS_MANIFEST_TOKEN", "Stremio Community Subtitles token", 4096],
    ["WYZIE_API_KEY", "Wyzie API key", 512], ["SUBDL_API_KEY", "SubDL API key", 512],
    ["SUBSOURCE_API_KEY", "SubSource API key", 512]
]) field(key, label, "providers", "secret", "", { max, help: "Used when a private installation has no key for this provider. Never displayed to addon users." });
for (const [key, label, value, min, max] of [
    ["CONFIGURATION_MAX_ENTRIES", "Maximum configurations", 5000, 1, 1000000],
    ["CONFIGURATION_MAX_STORAGE_MB", "Configuration storage limit · MB", 64, 1, 10240],
    ["CONFIGURATION_MAX_AGE_DAYS", "Configuration retention · days (0 disables expiry)", 365, 0, 3650],
    ["TRANSLATION_CACHE_MAX_AGE_DAYS", "Translation retention · days", 30, 1, 3650],
    ["TRANSLATION_CACHE_MAX_MB", "Translation storage limit · MB", 2048, 16, 102400],
    ["RELEASE_METADATA_MAX_AGE_DAYS", "Release metadata retention · days", 180, 1, 3650],
    ["RELEASE_METADATA_MAX_ENTRIES", "Maximum release mappings", 10000, 100, 1000000],
    ["STORAGE_MAINTENANCE_HOURS", "Automatic cleanup interval · hours", 6, 1, 168]
]) field(key, label, "storage", "number", value, { min, max });
for (const [key, label, value, max] of [
    ["CONFIGURATION_CREATE_RATE_LIMIT", "Configuration changes per IP / hour", 20, 10000],
    ["GEMINI_TEST_RATE_LIMIT", "Gemini key tests per IP / hour", 30, 10000],
    ["SUBTITLE_SEARCH_RATE_LIMIT", "Subtitle searches per IP and configuration / 10 minutes", 240, 100000],
    ["TRANSLATION_RATE_LIMIT", "Subtitle file requests per IP / 10 minutes", 120, 100000]
]) field(key, label, "limits", "number", value, { min: 1, max });
field("GEMINI_TRANSLATION_IP_RATE_LIMIT", "Gemini translation jobs per IP / 10 minutes", "limits", "number", 20, { min: 1, max: 10000 });
field("GEMINI_TRANSLATION_CONFIGURATION_RATE_LIMIT", "Gemini translation jobs per configuration / 10 minutes", "limits", "number", 30, { min: 1, max: 10000 });
field("GEMINI_TRANSLATION_CONCURRENCY", "Concurrent server Gemini translations", "limits", "number", 2, { min: 1, max: 32 });
field("GEMINI_TRANSLATION_DAILY_TOKEN_LIMIT", "Server Gemini estimated input tokens / day (0 disables)", "limits", "number", 500000, { min: 0, max: 100000000 });
field("GEMINI_TRANSLATION_CONFIGURATION_DAILY_TOKEN_LIMIT", "Configuration estimated input tokens / day (0 disables)", "limits", "number", 100000, { min: 0, max: 100000000 });

function validateValue(item, value) {
    if (item.type === "boolean") {
        if (typeof value === "boolean") return value;
        if (/^(true|1|yes)$/i.test(value)) return true;
        if (/^(false|0|no)$/i.test(value)) return false;
        throw new Error(`${item.label} must be enabled or disabled.`);
    }
    if (item.type === "number") {
        const number = typeof value === "number" ? value : Number(value);
        if (value === "" || !Number.isInteger(number) || number < item.min || number > item.max) {
            throw new Error(`${item.label} must be between ${item.min} and ${item.max}.`);
        }
        return number;
    }
    if (item.type === "models") {
        const models = (Array.isArray(value) ? value : String(value).split(/[\n,]/)).map(s => String(s).trim()).filter(Boolean);
        if (!models.length || models.length > 5 || models.some(s => !/^gemini-[a-z0-9.-]+$/.test(s))) {
            throw new Error("Enter one to five valid Gemini model IDs, separated by commas.");
        }
        return [...new Set(models)];
    }
    if (typeof value !== "string") throw new Error(`${item.label} must be text.`);
    const text = value.trim();
    if (text.length > (item.max || 1024) || /[\x00-\x1f]/.test(text)) throw new Error(`${item.label} contains invalid text.`);
    if (item.type === "url" && text) {
        let url;
        try { url = new URL(text); } catch { throw new Error(`${item.label} is not a valid URL.`); }
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
            throw new Error(`${item.label} must be an HTTP(S) origin without a path or credentials.`);
        }
        return url.origin;
    }
    if (item.type === "host" && !/^(?:localhost|[a-zA-Z0-9.-]+|[a-fA-F0-9:]+)$/.test(text)) throw new Error("Enter a valid listen address.");
    if (item.type === "language" && !/^[a-z]{3}$/.test(text)) throw new Error("Select a target language.");
    if (item.type === "proxy") {
        if (!text || /^true$/i.test(text) || (text !== "0" && /^\d+$/.test(text))) throw new Error("Trust explicit proxy addresses instead of all clients or a hop count.");
        if (!/^(false|no|0)$/i.test(text)) {
            const valid = text.split(",").every(value => {
                const entry = value.trim();
                if (["loopback", "linklocal", "uniquelocal"].includes(entry)) return true;
                const parts = entry.split("/"), family = isIP(parts[0]);
                return Boolean(family) && (parts.length === 1 || (parts.length === 2 && /^\d+$/.test(parts[1]) && Number(parts[1]) <= (family === 4 ? 32 : 128)));
            });
            if (!valid) throw new Error("Enter valid trusted proxy IP addresses, CIDR ranges or loopback.");
        }
    }
    return text;
}

function seal(value, secret, purpose) {
    const key = crypto.createHash("sha256").update(secret).update(purpose).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return JSON.stringify({ version: 1, iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), data: data.toString("base64url") });
}
function unseal(text, secret, purpose) {
    const envelope = JSON.parse(text);
    if (envelope.version !== 1) throw new Error("Unsupported encrypted settings version.");
    const key = crypto.createHash("sha256").update(secret).update(purpose).digest();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "base64url"));
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64url"));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64url")), decipher.final()]).toString("utf8"));
}
function atomicWrite(file, text) {
    const temporary = `${file}.${crypto.randomBytes(8).toString("hex")}.tmp`;
    try {
        fs.writeFileSync(temporary, text, { mode: 0o600, flag: "wx" });
        fs.renameSync(temporary, file);
    } finally {
        try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
}

function initializeSettings(root, environment = process.env, loadEnv = true) {
    const envFile = path.join(root, ".env");
    if (loadEnv && fs.existsSync(envFile)) {
        if (!process.loadEnvFile) throw new Error("Loading .env requires Node.js 20.12 or newer.");
        process.loadEnvFile(envFile);
    }
    const cacheDirectory = path.resolve(environment.CACHE_DIRECTORY || path.join(root, "cache"));
    fs.mkdirSync(cacheDirectory, { recursive: true, mode: 0o700 });
    const secretFile = path.join(cacheDirectory, ".translation-url-secret");
    let secret;
    if (environment.TRANSLATION_URL_SECRET) {
        secret = Buffer.from(environment.TRANSLATION_URL_SECRET.trim());
        if (secret.length < 32 || /replace-with|example-secret|change-me/i.test(environment.TRANSLATION_URL_SECRET)) {
            throw new Error("TRANSLATION_URL_SECRET must contain at least 32 random bytes; do not use an example placeholder.");
        }
    } else {
        try { secret = fs.readFileSync(secretFile); } catch (error) {
            if (error.code !== "ENOENT") throw error;
            const generated = crypto.randomBytes(32);
            try { fs.writeFileSync(secretFile, generated, { flag: "wx", mode: 0o600 }); secret = generated; }
            catch (error) { if (error.code !== "EEXIST") throw error; secret = fs.readFileSync(secretFile); }
        }
        if (secret.length < 32) throw new Error("The persisted encryption key is invalid; restore it from backup.");
    }
    const settingsFile = path.join(cacheDirectory, ".server-settings.enc");
    let saved = {};
    try { saved = unseal(fs.readFileSync(settingsFile, "utf8"), secret, "server-settings-v1"); }
    catch (error) { if (error.code !== "ENOENT") throw new Error("Cannot decrypt server settings. Restore the original encryption key."); }
    const locked = new Set();
    const active = {};
    for (const item of schema) {
        if (environment[item.key] !== undefined) locked.add(item.key);
        const raw = locked.has(item.key) ? environment[item.key] : saved[item.key] ?? item.defaultValue;
        active[item.key] = validateValue(item, raw);
        if (!locked.has(item.key) && saved[item.key] !== undefined) {
            environment[item.key] = Array.isArray(active[item.key]) ? active[item.key].join(",") : String(active[item.key]);
        }
    }
    if (active.REQUIRE_HTTPS && active.PUBLIC_ADDON_BASE_URL && !active.PUBLIC_ADDON_BASE_URL.startsWith("https://")) {
        throw new Error("Public URLs must use HTTPS when HTTPS is required.");
    }
    const listeners = new Set();
    function onChange(listener) {
        if (typeof listener !== "function") throw new TypeError("Settings listener must be a function.");
        listeners.add(listener);
        return () => listeners.delete(listener);
    }
    function snapshot() {
        const settings = {}, configuredSecrets = {}, pending = [];
        for (const item of schema) {
            const value = locked.has(item.key) ? active[item.key] : saved[item.key] ?? active[item.key];
            // Shared provider credentials are returned only to the authenticated
            // admin page, where password inputs keep them visually masked. They
            // are never part of public addon configuration or status responses.
            if (item.type === "secret") {
                configuredSecrets[item.key] = Boolean(value);
                settings[item.key] = value;
            } else settings[item.key] = value;
            if (item.restartRequired && !locked.has(item.key) && JSON.stringify(value) !== JSON.stringify(active[item.key])) pending.push(item.key);
        }
        return { settings, configuredSecrets, restartRequired: pending.length > 0, pending, locked: [...locked], schema, groups };
    }
    function save(input) {
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Enter valid server settings.");
        const next = { ...saved };
        for (const key of Object.keys(input)) {
            const item = schema.find(s => s.key === key);
            if (!item) throw new Error(`Unknown setting: ${key}`);
            if (locked.has(key)) throw new Error(`${item.label} is managed by the environment or .env.`);
            next[key] = validateValue(item, input[key]);
        }
        const effective = { ...active, ...Object.fromEntries(Object.entries(next).filter(([key]) => !locked.has(key))) };
        if (effective.REQUIRE_HTTPS) {
            if (effective.PUBLIC_ADDON_BASE_URL && !effective.PUBLIC_ADDON_BASE_URL.startsWith("https://")) throw new Error("Public URLs must use HTTPS when HTTPS is required.");
        }
        atomicWrite(settingsFile, seal(next, secret, "server-settings-v1"));
        saved = next;
        for (const item of schema) {
            if (!locked.has(item.key) && !item.restartRequired && Object.prototype.hasOwnProperty.call(next, item.key)) {
                active[item.key] = next[item.key];
            }
        }
        for (const listener of listeners) listener(active, next);
        return snapshot();
    }
    return { cacheDirectory, secret, secretFile, settingsFile, active, snapshot, save, onChange };
}

module.exports = { initializeSettings, atomicWrite, seal, unseal };
