"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawnSync } = require("node:child_process");
const { initializeSettings, seal } = require("../server-settings");
const { directLocal } = require("../admin");

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "synclingo-admin-test-"));
process.env.CACHE_DIRECTORY = directory;
process.env.CONFIGURATION_DIRECTORY = path.join(directory, "configurations");
process.env.OPENSUBTITLES_API_KEY = "shared-provider-key-must-stay-private";
const { webApp } = require("../addon");
let server, baseUrl, cookie = "", csrf = "";
const password = "a sufficiently long admin password";

test.before(async () => {
    server = http.createServer(webApp);
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
    await new Promise(resolve => server.close(resolve));
    // This is the validated temporary directory created exclusively by this test.
    assert.ok(directory.startsWith(path.join(os.tmpdir(), "synclingo-admin-test-")));
    fs.rmSync(directory, { recursive: true, force: true });
});
async function api(route, { method = "GET", body, headers = {}, authenticated = true } = {}) {
    const response = await fetch(`${baseUrl}/admin/api/${route}`, {
        method, headers: { ...(authenticated && cookie ? { cookie, "x-csrf-token": csrf } : {}),
            ...(method === "GET" ? {} : { "content-type": "application/json", origin: baseUrl }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const data = await response.json();
    return { response, data };
}
function remember(result) {
    cookie = result.response.headers.get("set-cookie").split(";")[0]; csrf = result.data.csrfToken;
}

test("server settings persist encrypted, load after restart and respect environment precedence", () => {
    const root = path.join(directory, "settings-test");
    fs.mkdirSync(root);
    const store = initializeSettings(root, {}, false);
    assert.equal(store.active.PORT, 7000);
    const saved = store.save({ PORT: 7010, GEMINI_API_KEY: "private-shared-gemini-key", SUBDL_API_KEY: "private-shared-subdl-key", TRANSLATION_MAX_CUES_PER_BATCH: 300 });
    assert.equal(saved.restartRequired, true);
    assert.equal(store.active.PORT, 7000);
    assert.equal(store.active.TRANSLATION_MAX_CUES_PER_BATCH, 300);
    assert.equal(saved.settings.GEMINI_API_KEY, "private-shared-gemini-key");
    assert.equal(saved.settings.SUBDL_API_KEY, "private-shared-subdl-key");
    assert.equal(saved.configuredSecrets.SUBDL_API_KEY, true);
    assert.equal(saved.configuredSecrets.GEMINI_API_KEY, true);
    assert.doesNotMatch(fs.readFileSync(store.settingsFile, "utf8"), /private-shared-subdl-key/);
    assert.doesNotMatch(fs.readFileSync(store.settingsFile, "utf8"), /private-shared-gemini-key/);
    const restarted = initializeSettings(root, {}, false);
    assert.equal(restarted.active.PORT, 7010);
    assert.equal(restarted.active.GEMINI_API_KEY, "private-shared-gemini-key");
    assert.equal(restarted.active.SUBDL_API_KEY, "private-shared-subdl-key");
    assert.equal(restarted.snapshot().restartRequired, false);
    const overridden = initializeSettings(root, { PORT: "7020" }, false);
    assert.equal(overridden.active.PORT, 7020);
    assert.throws(() => overridden.save({ PORT: 7030 }), /environment/);
    assert.throws(() => store.save({ REQUIRE_HTTPS: true, PUBLIC_ADDON_BASE_URL: "http://example.com" }), /HTTPS/);
    assert.throws(() => store.save({ TRUST_PROXY: "true" }), /explicit proxy/);
    assert.throws(() => store.save({ PUBLIC_ADDON_BASE_URL: "https://user:password@example.com" }), /credentials/);
    assert.throws(() => store.save({ TRANSLATION_URL_SECRET: "secret" }), /Unknown setting/);
    assert.throws(() => store.save({ REMOVED_SETTING: true }), /Unknown setting/);
    assert.throws(() => initializeSettings(root, { TRANSLATION_URL_SECRET: "x".repeat(32) }, false), /original encryption key/);
});

test("direct localhost setup excludes proxies, LAN clients and DNS-rebinding hosts", () => {
    const request = (host, address, headers = {}) => ({ socket: { remoteAddress: address }, get: name => name === "host" ? host : headers[name] });
    assert.equal(directLocal(request("127.0.0.1:7000", "::ffff:127.0.0.1")), true);
    assert.equal(directLocal(request("localhost:7000", "127.0.0.1")), true);
    assert.equal(directLocal(request("evil.example", "127.0.0.1")), false);
    assert.equal(directLocal(request("127.0.0.1:7000", "192.168.50.10")), false);
    assert.equal(directLocal(request("localhost:7000", "127.0.0.1", { "x-forwarded-proto": "https" })), false);
});

test("admin starts locked, blocks cross-origin setup and creates a hashed password only locally", async () => {
    assert.equal((await api("settings", { authenticated: false })).response.status, 401);
    const remoteSession = await api("session", { authenticated: false, headers: { "x-forwarded-proto": "https", host: "synclingo.example" } });
    assert.equal(remoteSession.data.setupAllowed, false);
    const remoteSetup = await api("setup", { method: "POST", body: { password }, authenticated: false, headers: {
        "x-forwarded-proto": "https", origin: baseUrl.replace("http:", "https:"),
        cookie: remoteSession.response.headers.get("set-cookie").split(";")[0], "x-csrf-token": remoteSession.data.csrfToken
    } });
    assert.equal(remoteSetup.response.status, 403);
    assert.match(remoteSetup.data.error, /one-time setup link/);
    assert.match(remoteSession.response.headers.get("set-cookie"), /__Host-synclingo-admin=.*Secure/);
    assert.equal((await api("session", { headers: { "x-forwarded-for": "192.168.50.104" }, authenticated: false })).response.status, 426);
    const initial = await api("session", { authenticated: false }); remember(initial);
    assert.equal(initial.data.setupRequired, true); assert.equal(initial.data.setupAllowed, true);
    const attack = await api("setup", { method: "POST", body: { password }, headers: { origin: "https://evil.example" } });
    assert.equal(attack.response.status, 403);
    assert.equal(fs.existsSync(path.join(directory, ".admin-account.json")), false);
    assert.equal((await api("setup", { method: "POST", body: { password: "short" } })).response.status, 400);
    const created = await api("setup", { method: "POST", body: { password } });
    assert.equal(created.response.status, 201);
    assert.match(created.response.headers.get("set-cookie"), /HttpOnly/);
    assert.match(created.response.headers.get("set-cookie"), /SameSite=Strict/);
    const oldCookie = cookie; remember(created); assert.notEqual(cookie, oldCookie);
    assert.doesNotMatch(fs.readFileSync(path.join(directory, ".admin-account.json"), "utf8"), /sufficiently/);
    assert.equal((await api("setup", { method: "POST", body: { password } })).response.status, 409);
});

test("admin writes require CSRF and public responses never expose shared keys", async () => {
    const settings = await api("settings");
    assert.equal(settings.response.status, 200);
    assert.equal(settings.data.settings.OPENSUBTITLES_API_KEY, "shared-provider-key-must-stay-private");
    assert.equal(settings.data.configuredSecrets.OPENSUBTITLES_API_KEY, true);
    assert.ok(settings.data.locked.includes("OPENSUBTITLES_API_KEY"));
    const wrongCsrf = await api("settings", { method: "PUT", body: { settings: { TRANSLATION_MAX_CUES_PER_BATCH: 300 } }, headers: { "x-csrf-token": "wrong" } });
    assert.equal(wrongCsrf.response.status, 403);
    const changed = await api("settings", { method: "PUT", body: { settings: { TRANSLATION_MAX_CUES_PER_BATCH: 300, GEMINI_API_KEY: "another-private-gemini-key", SUBDL_API_KEY: "another-private-provider-key" } } });
    assert.equal(changed.response.status, 200); assert.equal(changed.data.restartRequired, false);
    assert.equal(changed.data.settings.SUBDL_API_KEY, "another-private-provider-key");
    const options = await (await fetch(`${baseUrl}/api/options`)).json();
    assert.equal(options.defaults.translationMaxCuesPerBatch, 300); // Hot-reloaded immediately.
    assert.equal(options.sharedProviders.geminiApiKey, true);
    assert.equal(options.sharedProviders.openSubtitlesApiKey, true);
    assert.equal(options.sharedProviders.subDlApiKey, true);
    assert.doesNotMatch(JSON.stringify(options), /shared-provider-key/);
    assert.doesNotMatch(JSON.stringify(options), /another-private-gemini-key/);
    const removed = await api("settings", { method: "PUT", body: { settings: { SUBDL_API_KEY: "" } } });
    assert.equal(removed.response.status, 200);
    assert.equal(removed.data.settings.SUBDL_API_KEY, "");
    assert.equal(removed.data.configuredSecrets.SUBDL_API_KEY, false);
    const created = await fetch(`${baseUrl}/api/configurations`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ geminiApiKey: "user-gemini-key", translationMaxCuesPerBatch: 200 }) });
    const configuration = await created.json();
    const loaded = await (await fetch(`${baseUrl}/api/configurations/${configuration.install.token}`)).json();
    assert.equal(loaded.configuration.openSubtitlesApiKey, "");
    assert.equal(loaded.configuration.subDlApiKey, "");
});

test("encrypted backups round trip, reject tampering and preserve existing installations", async () => {
    const backup = await api("backup");
    assert.equal(backup.response.status, 200);
    assert.doesNotMatch(JSON.stringify(backup.data), /user-gemini-key/);
    const keep = await api("restore", { method: "POST", body: { backup: backup.data, confirm: "restore" } });
    assert.equal(keep.data.imported, 0); assert.equal(keep.data.skipped, 1);
    const file = fs.readdirSync(process.env.CONFIGURATION_DIRECTORY)[0];
    const original = fs.readFileSync(path.join(process.env.CONFIGURATION_DIRECTORY, file), "utf8");
    fs.unlinkSync(path.join(process.env.CONFIGURATION_DIRECTORY, file));
    const restored = await api("restore", { method: "POST", body: { backup: backup.data, confirm: "restore" } });
    assert.equal(restored.data.imported, 1);
    assert.equal(fs.readFileSync(path.join(process.env.CONFIGURATION_DIRECTORY, file), "utf8"), original);
    const tampered = { ...backup.data, tag: "A".repeat(22) };
    assert.equal((await api("restore", { method: "POST", body: { backup: tampered, confirm: "restore" } })).response.status, 400);
    const store = initializeSettings(path.join(directory, "settings-test"), {}, false);
    const foreign = JSON.parse(seal({ version: 1, configurations: [] }, store.secret, "configuration-backup-v1"));
    assert.equal((await api("restore", { method: "POST", body: { backup: foreign, confirm: "restore" } })).response.status, 400);
    assert.equal(fs.readdirSync(process.env.CONFIGURATION_DIRECTORY).length, 1);
});

test("retention cleanup requires confirmation and leaves recent data intact", async () => {
    const filename = path.join(directory, `${"b".repeat(64)}.vtt`);
    fs.writeFileSync(filename, "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n");
    assert.equal((await api("maintenance", { method: "POST", body: {} })).response.status, 400);
    const cleaned = await api("maintenance", { method: "POST", body: { confirm: "cleanup" } });
    assert.equal(cleaned.response.status, 200);
    assert.equal(cleaned.data.removedFiles, 0);
    assert.equal(fs.existsSync(filename), true);
});

test("incomplete translation cleanup requires confirmation and preserves completed files", async () => {
    const progress = path.join(directory, `${"c".repeat(64)}.progress.json`);
    const completed = path.join(directory, `${"d".repeat(64)}.vtt`);
    fs.writeFileSync(progress, "{}");
    fs.writeFileSync(completed, "WEBVTT\n\n00:00.000 --> 00:01.000\nDone\n");
    assert.equal((await api("clear-incomplete", { method: "POST", body: {} })).response.status, 400);
    const cleaned = await api("clear-incomplete", { method: "POST", body: { confirm: "clear-incomplete" } });
    assert.equal(cleaned.response.status, 200);
    assert.equal(cleaned.data.removedFiles, 1);
    assert.equal(fs.existsSync(progress), false);
    assert.equal(fs.existsSync(completed), true);
});

test("restart applies admin defaults while existing installations retain their choices", () => {
    const token = fs.readdirSync(process.env.CONFIGURATION_DIRECTORY).find(name => name.endsWith(".json.enc")).slice(0, 32);
    const script = `
        const { webApp, normalizedRuntimeConfiguration, loadRuntimeConfiguration } = require('./addon');
        const server = webApp.listen(0, '127.0.0.1', async () => {
            try {
                const base = 'http://127.0.0.1:' + server.address().port;
                const options = await (await fetch(base + '/api/options', { headers: { 'x-forwarded-proto': 'https' } })).json();
                const fresh = normalizedRuntimeConfiguration({ geminiApiKey: 'test' });
                const old = loadRuntimeConfiguration('${token}');
                const local = await fetch(base + '/admin/api/session');
                const remote = await fetch(base + '/admin/api/session', { headers: { 'x-forwarded-proto': 'https' } });
                const assets = await Promise.all(['styles.css', 'admin.css', 'admin-app.js', 'icon.png'].map(name => fetch(base + '/admin/assets/' + name)));
                console.log('CHECK:' + JSON.stringify({ publicDefault: options.defaults.translationMaxCuesPerBatch,
                    fresh: fresh.translationMaxCuesPerBatch, old: old.translationMaxCuesPerBatch,
                    local: local.status, remote: remote.status, assets: assets.map(response => response.status),
                    leaked: JSON.stringify(options).includes('private-provider-key'), toggles: [options.defaults.enableV3Plus, options.defaults.useSrtFormat] }));
            } finally { server.close(); }
        });`;
    const result = spawnSync(process.execPath, ["-e", script], {
        cwd: path.join(__dirname, ".."), encoding: "utf8", timeout: 15000,
        env: { ...process.env, REQUIRE_HTTPS: "true", ENABLE_V3_PLUS: "true", ADMIN_LOCAL_ONLY: "true" }
    });
    assert.equal(result.status, 0, result.stderr);
    const data = JSON.parse(result.stdout.split("CHECK:")[1].trim());
    assert.deepEqual(data, { publicDefault: 300, fresh: 300, old: 200, local: 200, remote: 403, assets: [200, 200, 200, 200], leaked: false, toggles: [true, true] });
});

test("password changes revoke sessions, reject the old password and throttle guesses", async () => {
    const oldCookie = cookie;
    const changed = await api("password", { method: "POST", body: { currentPassword: password, newPassword: "another long admin password" } });
    assert.equal(changed.response.status, 200); remember(changed);
    assert.equal((await api("status", { headers: { cookie: oldCookie } })).response.status, 401);
    assert.equal((await api("logout", { method: "POST", body: {} })).response.status, 200);
    assert.equal((await api("status")).response.status, 401);
    remember(await api("session", { authenticated: false }));
    assert.equal((await api("login", { method: "POST", body: { password } })).response.status, 401);
    const success = await api("login", { method: "POST", body: { password: "another long admin password" } });
    assert.equal(success.response.status, 200); remember(success);
    const status = await api("status");
    assert.doesNotMatch(JSON.stringify(status.data), /shared-provider-key|user-gemini-key|sufficiently long/);
    const csrfBefore = csrf;
    for (let i = 0; i < 5; i++) assert.equal((await api("login", { method: "POST", body: { password: "incorrect" } })).response.status, 401);
    const limited = await api("login", { method: "POST", body: { password: "incorrect" } });
    assert.equal(limited.response.status, 429);
    assert.ok(Number(limited.response.headers.get("retry-after")) > 0);
    assert.equal(csrf, csrfBefore);
});

test("an idle admin session expires and cannot keep access through an old cookie", async () => {
    const originalNow = Date.now;
    const expiredAt = Date.now() + 31 * 60 * 1000;
    Date.now = () => expiredAt;
    try { assert.equal((await api("status")).response.status, 401); }
    finally { Date.now = originalNow; }
});
