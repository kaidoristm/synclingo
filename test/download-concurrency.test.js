const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const storageDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "synclingo-concurrency-test-")
);
process.env.CONFIGURATION_DIRECTORY = path.join(storageDirectory, "configurations");
process.env.CACHE_DIRECTORY = path.join(storageDirectory, "cache");
// The server allows one download at a time for every installation.
process.env.TIMING_FINGERPRINT_DOWNLOAD_CONCURRENCY = "1";

const {
    webApp,
    normalizedRuntimeConfiguration,
    enrichWithTimingFingerprints,
    withRuntimeConfiguration
} = require("../addon");

let server, baseUrl;
let active = 0, peak = 0, served = 0;

test.before(async () => {
    server = http.createServer((request, response) => {
        if (request.url.startsWith("/sub/")) {
            active++; served++;
            peak = Math.max(peak, active);
            setTimeout(() => {
                active--;
                response.writeHead(200, { "content-type": "text/plain" });
                response.end(`1\n00:00:01,000 --> 00:00:02,000\nLine ${request.url}\n`);
            }, 120);
            return;
        }
        webApp(request, response);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(storageDirectory, { recursive: true, force: true });
});

test("the server download limit caps an installation that asks for more", async () => {
    const installation = normalizedRuntimeConfiguration({
        geminiApiKey: "test-key-not-real",
        timingFingerprintDownloadConcurrency: 4
    }, "A".repeat(32));
    assert.equal(installation.timingFingerprintDownloadConcurrency, 4);

    const subtitles = Array.from({ length: 4 }, (_, index) => ({
        id: String(index + 1),
        url: `${baseUrl}/sub/${index + 1}.srt`,
        lang: "eng",
        SubFileName: `Example.Show.S01E01.1080p.WEB.h264-GROUP.${index + 1}.srt`
    }));
    await withRuntimeConfiguration(installation, () =>
        enrichWithTimingFingerprints(subtitles, { filename: "Example.Show.S01E01.1080p.WEB.h264-GROUP.mkv" })
    );

    assert.equal(served, 4, "every candidate is still downloaded");
    assert.equal(peak, 1, "but never more than one at a time");
});

test("new installations default to the server download limit", async () => {
    const options = await (await fetch(`${baseUrl}/api/options`)).json();
    assert.equal(options.defaults.timingFingerprintDownloadConcurrency, 1);
});
