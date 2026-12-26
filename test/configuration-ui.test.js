const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const configurationDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "synclingo-ui-test-")
);
process.env.CONFIGURATION_DIRECTORY = configurationDirectory;
process.env.CACHE_DIRECTORY = path.join(configurationDirectory, "cache");
process.env.CONFIGURATION_CREATE_RATE_LIMIT = "2";

const { lintManifest } = require("stremio-addon-linter");
const {
    webApp,
    manifest,
    configuredManifest,
    normalizedRuntimeConfiguration,
    renderVttAsSrt
} = require("../addon");

let server;
let baseUrl;

test.before(async () => {
    server = http.createServer(webApp);
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    if (server) {
        await new Promise(resolve => server.close(resolve));
    }
    fs.rmSync(configurationDirectory, { recursive: true, force: true });
});

async function jsonResponse(url, options) {
    const response = await fetch(url, options);
    const body = await response.json();
    return { response, body };
}

test("serves the configuration UI and public assets", async () => {
    const configureResponse = await fetch(`${baseUrl}/configure`);
    assert.equal(configureResponse.status, 200);
    assert.match(configureResponse.headers.get("content-type"), /text\/html/);
    assert.match(configureResponse.headers.get("cache-control"), /no-store/);
    const html = await configureResponse.text();
    assert.match(html, />Save</);

    // A new URL bypasses the old hour-long browser cache; no-store prevents
    // subsequent updates from mixing new HTML with outdated scripts/styles.
    for (const asset of ["app.js", "styles.css"]) {
        const assetUrl = html.match(new RegExp(`(?:src|href)="(/${asset.replace(".", "\\.")}\\?v=[^"]+)"`));
        assert.ok(assetUrl, `${asset} must have a cache-busting URL`);
        for (const route of [assetUrl[1], `/${asset}`]) {
            const assetResponse = await fetch(`${baseUrl}${route}`);
            assert.equal(assetResponse.status, 200);
            assert.match(assetResponse.headers.get("cache-control"), /no-store/);
            assert.match(assetResponse.headers.get("content-type"),
                asset === "app.js" ? /javascript/ : /text\/css/);
        }
    }

    const iconResponse = await fetch(`${baseUrl}/icon.png`);
    assert.equal(iconResponse.status, 200);
    assert.match(iconResponse.headers.get("content-type"), /image\/png/);

    const privacyResponse = await fetch(`${baseUrl}/privacy`);
    assert.equal(privacyResponse.status, 200);
    const privacyHtml = await privacyResponse.text();
    assert.match(privacyHtml, /Privacy and retention/);
    assert.match(privacyHtml, /data-configuration-back/);
    assert.match(privacyHtml, /src="\/privacy\.js\?v=/);

    const privacyScriptResponse = await fetch(`${baseUrl}/privacy.js?v=0.8.10`);
    assert.equal(privacyScriptResponse.status, 200);
    assert.match(privacyScriptResponse.headers.get("cache-control"), /no-store/);
    const privacyScript = await privacyScriptResponse.text();
    assert.match(privacyScript, /encodeURIComponent\(token\)/);
});

test("UI script references existing document elements", () => {
    const html = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
    const script = fs.readFileSync(path.join(__dirname, "../public/app.js"), "utf8");
    const documentIds = new Set(
        [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1])
    );
    const referencedIds = [
        ...script.matchAll(/(?:getElementById|value|checked|numberValue|setInput|setCheck)\("([^"]+)"/g)
    ].map(match => match[1]);
    const missingIds = [...new Set(
        referencedIds.filter(id => !documentIds.has(id))
    )];
    assert.deepEqual(missingIds, []);
    assert.match(html, /id="privacyLink"/);
    assert.match(script, /privacyLink\.href = validToken/);
});

test("bare and configured manifests pass the Stremio linter", () => {
    assert.equal(manifest.name, "SyncLingo");
    assert.equal(manifest.id, "com.synclingo.stremio");
    assert.deepEqual(lintManifest(manifest), {
        valid: true,
        errors: [],
        warnings: []
    });
    const configuration = normalizedRuntimeConfiguration(
        { targetLanguage: "ger", geminiApiKey: "test" },
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
    );
    assert.deepEqual(
        lintManifest(configuredManifest(configuration, "http://127.0.0.1:7000")),
        { valid: true, errors: [], warnings: [] }
    );
});

test("publishes language and matching options", async () => {
    const { response, body } = await jsonResponse(`${baseUrl}/api/options`);
    assert.equal(response.status, 200);
    assert.equal(body.version, "0.8.10");
    assert.equal(body.defaults.targetLanguage, "eng");
    assert.ok(body.targetLanguages.some(language => language.code === "ger"));
    assert.equal(body.sourceLanguages, undefined);
    assert.equal(body.defaults.allowNoHashFallback, true);
    assert.equal(body.defaults.useSrtFormat, true);
    assert.ok(body.defaults.geminiModels.includes("gemini-3.1-flash-lite"));
    assert.ok(body.geminiModels.includes("gemini-3.1-flash-lite"));
    assert.equal(body.defaults.translationTargetInputTokens, 10000);
    assert.equal(body.defaults.translationMaxCuesPerBatch, 200);
    assert.equal(body.defaults.hashGracePeriodSeconds, 15);
    assert.match(body.defaults.translationInstructions, /\{targetLanguage\}/);
});

test("serializes validated WebVTT as standards-compatible SRT", () => {
    const srt = renderVttAsSrt(
        "WEBVTT\n\n00:01.250 --> 00:03.500 line:90%\n<v Speaker><i>Hello</i></v>\n\n" +
        "00:00:05.000 --> 00:00:07.025\nSecond line\n"
    );
    assert.equal(
        srt,
        "1\n00:00:01,250 --> 00:00:03,500\n<i>Hello</i>\n\n" +
        "2\n00:00:05,000 --> 00:00:07,025\nSecond line\n"
    );
});

test("registers VTT and SRT translation routes", async () => {
    for (const extension of ["vtt", "srt"]) {
        const response = await fetch(
            `${baseUrl}/translated/invalid.invalid.${extension}`
        );
        assert.equal(response.status, 403);
        assert.match(await response.text(), /Invalid or expired translation URL/);
    }
});

test("always searches the complete source-language set", () => {
    const configuration = normalizedRuntimeConfiguration({
        geminiApiKey: "test",
        // Legacy/user input must no longer narrow subtitle discovery.
        sourceLanguages: ["en"]
    });
    const searchedLanguages = configuration.sourceLanguageGroups.flat();
    assert.ok(searchedLanguages.length > 40);
    assert.ok(searchedLanguages.includes("en"));
    assert.ok(searchedLanguages.includes("zh"));
    assert.ok(searchedLanguages.includes("lv"));
    assert.ok(searchedLanguages.includes("lt"));
});

test("requires Gemini and blocks cross-origin configuration writes", async () => {
    const missingKey = await jsonResponse(`${baseUrl}/api/configurations`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.10"
        },
        body: JSON.stringify({ targetLanguage: "ger" })
    });
    assert.equal(missingKey.response.status, 400);
    assert.match(missingKey.body.error, /Gemini API key is required/);

    const crossOrigin = await jsonResponse(`${baseUrl}/api/configurations`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            origin: "https://example.invalid",
            "x-forwarded-for": "198.51.100.10"
        },
        body: JSON.stringify({ targetLanguage: "ger", geminiApiKey: "secret-key" })
    });
    assert.equal(crossOrigin.response.status, 403);
});

test("creates an encrypted configured addon and reloads it", async () => {
    const apiKey = "test-gemini-key-that-must-not-be-stored-as-plain-text";
    const customInstructions = "Prefer concise dialogue and preserve fictional names.";
    const created = await jsonResponse(`${baseUrl}/api/configurations`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.11"
        },
        body: JSON.stringify({
            targetLanguage: "ger",
            geminiApiKey: apiKey,
            geminiModels: ["gemini-3.5-flash"],
            translationInstructions: customInstructions,
            openSubtitlesApiKey: "metadata-key",
            allowNoHashFallback: true,
            allowUnconfirmedFallback: false,
            preferEnglishSource: true,
            useSrtFormat: true,
            hashGracePeriodSeconds: 20
        })
    });

    assert.equal(created.response.status, 201);
    assert.ok(Number(created.response.headers.get("ratelimit-remaining")) >= 0);
    assert.match(created.body.install.token, /^[A-Za-z0-9_-]{32}$/);
    assert.match(created.body.install.manifestUrl, /\/addon\/.+\/manifest\.json$/);
    assert.match(created.body.install.installUrl, /^stremio:\/\//);

    const storedFiles = fs.readdirSync(configurationDirectory);
    const encryptedFiles = storedFiles.filter(name => name.endsWith(".json.enc"));
    assert.equal(encryptedFiles.length, 1);
    const encryptedText = fs.readFileSync(
        path.join(configurationDirectory, encryptedFiles[0]),
        "utf8"
    );
    assert.doesNotMatch(encryptedText, new RegExp(apiKey));
    assert.equal(encryptedText.includes(customInstructions), false);

    const loaded = await jsonResponse(
        `${baseUrl}/api/configurations/${created.body.install.token}`
    );
    assert.equal(loaded.response.status, 200);
    assert.equal(loaded.body.configuration.targetLanguage, "ger");
    assert.equal(loaded.body.configuration.geminiApiKey, apiKey);
    assert.equal(loaded.body.configuration.sourceLanguages, undefined);
    assert.equal(loaded.body.configuration.useSrtFormat, true);
    assert.equal(loaded.body.configuration.hashGracePeriodSeconds, 20);
    assert.equal(loaded.body.configuration.translationInstructions, customInstructions);

    const configuredManifest = await jsonResponse(created.body.install.manifestUrl);
    assert.equal(configuredManifest.response.status, 200);
    assert.equal(configuredManifest.body.name, "SyncLingo · German");
    assert.equal(configuredManifest.body.behaviorHints.configurationRequired, undefined);
    assert.equal(configuredManifest.body.behaviorHints.configurable, true);

    const deleted = await jsonResponse(
        `${baseUrl}/api/configurations/${created.body.install.token}`,
        {
            method: "DELETE",
            headers: { "x-forwarded-for": "198.51.100.11" }
        }
    );
    assert.equal(deleted.response.status, 200);
    assert.equal(deleted.body.deleted, true);
    assert.equal(fs.readdirSync(configurationDirectory).filter(name => name.endsWith(".json.enc")).length, 0);

    const revokedManifest = await fetch(created.body.install.manifestUrl);
    assert.equal(revokedManifest.status, 404);

    const rateLimited = await jsonResponse(`${baseUrl}/api/configurations`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.11"
        },
        body: JSON.stringify({ geminiApiKey: "another-key" })
    });
    assert.equal(rateLimited.response.status, 429);
    assert.ok(Number(rateLimited.response.headers.get("retry-after")) > 0);
});
