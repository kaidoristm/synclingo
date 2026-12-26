const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const storageDirectory = fs.mkdtempSync(
    path.join(os.tmpdir(), "synclingo-robustness-test-")
);
process.env.CONFIGURATION_DIRECTORY = path.join(storageDirectory, "configurations");
process.env.CACHE_DIRECTORY = path.join(storageDirectory, "cache");
process.env.GEMINI_API_KEY = "test-key-not-real";

const { downloadSubtitleText, translateCueBatch } = require("../addon");

const SAMPLE_SRT = "1\n00:00:01,000 --> 00:00:02,000\nHello there\n";

let server;
let baseUrl;
const routes = new Map();

test.before(async () => {
    server = http.createServer((request, response) => {
        const handler = routes.get(request.url);
        if (!handler) {
            response.writeHead(404).end();
            return;
        }
        handler(request, response);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(storageDirectory, { recursive: true, force: true });
});

test("download without Content-Length is capped while reading", async () => {
    const chunk = Buffer.alloc(1024 * 1024, "a");
    let sentBytes = 0;
    routes.set("/huge.srt", (request, response) => {
        // Chunked transfer: no Content-Length header for the early check.
        response.writeHead(200, { "content-type": "text/plain" });
        const writeMore = () => {
            while (sentBytes < 40 * chunk.length) {
                sentBytes += chunk.length;
                if (!response.write(chunk)) {
                    response.once("drain", writeMore);
                    return;
                }
            }
            response.end();
        };
        response.on("error", () => {});
        writeMore();
    });

    await assert.rejects(
        downloadSubtitleText(`${baseUrl}/huge.srt`),
        /exceeds 20 MB limit/
    );
    assert.ok(
        sentBytes < 40 * chunk.length,
        `reading should stop early, but the whole ${sentBytes}-byte body was sent`
    );
});

test("a shared download survives when the first requester cancels", async () => {
    routes.set("/shared.srt", (request, response) => {
        setTimeout(() => {
            response.writeHead(200, { "content-type": "text/plain" });
            response.end(SAMPLE_SRT);
        }, 300);
    });

    const firstRequester = new AbortController();
    const first = downloadSubtitleText(`${baseUrl}/shared.srt`, firstRequester.signal);
    const second = downloadSubtitleText(`${baseUrl}/shared.srt`, new AbortController().signal);

    setTimeout(() => firstRequester.abort(), 50);

    await assert.rejects(first, error => error.code === "BACKGROUND_CANCELLED");
    assert.equal(await second, SAMPLE_SRT);
});

test("a shared download is aborted when every requester cancels", async () => {
    let requestClosed = false;
    routes.set("/abandoned.srt", (request, response) => {
        response.on("close", () => { requestClosed = true; });
        // Never answer: only cancellation can end this request.
    });

    const requester = new AbortController();
    const download = downloadSubtitleText(`${baseUrl}/abandoned.srt`, requester.signal);
    setTimeout(() => requester.abort(), 50);

    await assert.rejects(download, error => error.code === "BACKGROUND_CANCELLED");
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.ok(requestClosed, "the upstream request should be cancelled");
});

function geminiReply(strings) {
    return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(strings) }] } }]
    }), { status: 200, headers: { "content-type": "application/json" } });
}

test("a malformed large batch is split in half instead of resent whole", async t => {
    const realFetch = globalThis.fetch;
    const batchSizes = [];
    globalThis.fetch = async (url, options) => {
        if (!String(url).includes("generativelanguage.googleapis.com")) {
            return realFetch(url, options);
        }
        const prompt = JSON.parse(options.body).contents[0].parts[0].text;
        const input = JSON.parse(prompt.slice(prompt.lastIndexOf("Input JSON:") + 11).trim());
        batchSizes.push(input.length);
        const translated = input.map(value =>
            value.replace(/^(\[\[CUE_ID=\d+\]\]) (.*)$/, "$1 translated $2")
        );
        if (input.length === 80) {
            // Swap two markers: the length is right but the mapping is wrong.
            [translated[10], translated[11]] = [translated[11], translated[10]];
        }
        return geminiReply(translated);
    };
    t.after(() => { globalThis.fetch = realFetch; });

    const items = Array.from({ length: 80 }, (_, index) => ({
        i: index + 1,
        text: `line ${index + 1}`
    }));
    const saved = [];
    const result = await translateCueBatch(items, "en", {}, async translated => {
        saved.push(translated.length);
    });

    assert.deepEqual(batchSizes, [80, 40, 40]);
    assert.deepEqual(saved, [40, 40], "progress is saved after each half");
    assert.equal(result.length, 80);
    result.forEach((item, index) => {
        assert.equal(item.i, index + 1);
        assert.equal(item.text, `translated line ${index + 1}`);
    });
});
