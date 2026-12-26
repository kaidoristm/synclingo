const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");

const storageDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "synclingo-shared-cache-test-")
);
const cacheDirectory = path.join(storageDirectory, "cache");
process.env.CONFIGURATION_DIRECTORY = path.join(storageDirectory, "configurations");
process.env.CACHE_DIRECTORY = cacheDirectory;

const {
    normalizedRuntimeConfiguration,
    translatePayload,
    withRuntimeConfiguration
} = require("../addon");

const SOURCE = [
    "1", "00:00:01,000 --> 00:00:02,000", "Good morning.", "",
    "2", "00:00:03,000 --> 00:00:04,000", "Where are you going?", ""
].join("\n");

let server, baseUrl;
let geminiCalls = 0;
const realFetch = globalThis.fetch;

test.before(async () => {
    server = http.createServer((request, response) => {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end(SOURCE);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    globalThis.fetch = async (url, options) => {
        if (!String(url).includes("generativelanguage.googleapis.com")) return realFetch(url, options);
        geminiCalls++;
        const prompt = JSON.parse(options.body).contents[0].parts[0].text;
        const input = JSON.parse(prompt.slice(prompt.lastIndexOf("Input JSON:") + 11).trim());
        const output = input.map(value => value.replace(/^(\[\[CUE_ID=\d+\]\]) (.*)$/, "$1 ES:$2"));
        return new Response(JSON.stringify({
            candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }]
        }), { status: 200, headers: { "content-type": "application/json" } });
    };
});

test.after(async () => {
    globalThis.fetch = realFetch;
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(storageDirectory, { recursive: true, force: true });
});

function installation(token, extra = {}) {
    return normalizedRuntimeConfiguration({
        targetLanguage: "spa",
        geminiApiKey: `personal-key-${token}`,
        ...extra
    }, token.repeat(32).slice(0, 32));
}

function payloadFor(configuration, subtitleNumber) {
    return {
        sourceUrl: `${baseUrl}/subtitle-${subtitleNumber}.srt`,
        sourceLang: "eng",
        sourceName: `Example.Show.S01E0${subtitleNumber}.1080p.WEB.h264-GROUP.srt`,
        sourceId: `shared-cache-test-${subtitleNumber}`,
        configurationToken: configuration.token,
        targetLanguage: configuration.targetLanguage,
        streamKey: `stream-${configuration.token.slice(0, 4)}`
    };
}

const translate = (configuration, payload) =>
    withRuntimeConfiguration(configuration, () => translatePayload(payload));

test("a finished translation is reused by another installation without calling Gemini", async () => {
    const first = installation("A");
    // Different batch size and model order must not prevent sharing.
    const second = installation("B", {
        translationMaxCuesPerBatch: 100,
        geminiModels: ["gemini-3.5-flash", "gemini-3.5-flash-lite"]
    });

    const firstResult = await translate(first, payloadFor(first, 1));
    assert.equal(geminiCalls, 1);
    assert.match(firstResult, /ES:Good morning\./);

    const secondResult = await translate(second, payloadFor(second, 1));
    assert.equal(geminiCalls, 1, "the second installation used the shared cache");
    assert.equal(secondResult, firstResult);
});

test("custom translation instructions never share translations", async () => {
    const custom = installation("C", { translationInstructions: "Use very formal language for {targetLanguage}." });
    const before = geminiCalls;
    await translate(custom, payloadFor(custom, 1));
    assert.equal(geminiCalls, before + 1, "custom instructions get their own translation");
});

test("a translation finished before the shared cache moves into it", async () => {
    const owner = installation("D");
    const other = installation("E");
    const payload = payloadFor(owner, 2);
    const earlier = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nES:earlier translation\n";

    // Reproduce the per-installation file name used before the shared cache.
    const key = crypto.createHash("sha256").update(JSON.stringify({
        configuration: owner.token,
        sourceIdentity: `id:${payload.sourceId}`,
        sourceName: payload.sourceName,
        sourceLang: payload.sourceLang,
        target: owner.targetLanguage,
        promptVersion: "v10",
        translationInstructions: crypto.createHash("sha256").update(owner.translationInstructions).digest("hex"),
        batchLimits: {
            targetInputTokens: owner.translationTargetInputTokens,
            maxCues: owner.translationMaxCuesPerBatch
        },
        models: owner.geminiModels
    })).digest("hex");
    fs.writeFileSync(path.join(cacheDirectory, `${key}.vtt`), earlier);

    const before = geminiCalls;
    assert.equal(await translate(owner, payload), earlier);
    assert.equal(await translate(other, payloadFor(other, 2)), earlier, "now shared with others");
    assert.equal(geminiCalls, before, "no new Gemini calls");
});
