"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawnSync } = require("node:child_process");

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "synclingo-admin-links-test-"));
process.env.CACHE_DIRECTORY = directory;
process.env.CONFIGURATION_DIRECTORY = path.join(directory, "configurations");
const { webApp } = require("../addon");
const { issueOneTimeCode, passwordRecord } = require("../admin");
const { atomicWrite } = require("../server-settings");

const accountFile = path.join(directory, ".admin-account.json");
const codeFile = path.join(directory, ".admin-one-time-code.json");
const firstPassword = "first admin password for links";
const resetPassword = "replacement admin password";
let server, baseUrl;

test.before(async () => {
    server = http.createServer(webApp);
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
    await new Promise(resolve => server.close(resolve));
    assert.ok(directory.startsWith(path.join(os.tmpdir(), "synclingo-admin-links-test-")));
    fs.rmSync(directory, { recursive: true, force: true });
});

// A browser reaching the server through an HTTPS proxy or tunnel: never local.
function remoteClient() {
    let cookie = "", csrf = "";
    const origin = baseUrl.replace("http:", "https:");
    async function api(route, { method = "GET", body } = {}) {
        const response = await fetch(`${baseUrl}/admin/api/${route}`, {
            method,
            headers: {
                "x-forwarded-proto": "https",
                ...(cookie ? { cookie, "x-csrf-token": csrf } : {}),
                ...(method === "GET" ? {} : { "content-type": "application/json", origin })
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const data = await response.json();
        const setCookie = response.headers.get("set-cookie");
        if (setCookie) cookie = setCookie.split(";")[0];
        if (data.csrfToken) csrf = data.csrfToken;
        return { status: response.status, data };
    }
    return { api };
}

test("a one-time setup link creates the first password remotely, once", async () => {
    const remote = remoteClient();
    const session = await remote.api("session");
    assert.equal(session.data.setupRequired, true);
    assert.equal(session.data.setupAllowed, false, "remote setup still needs a code");

    assert.equal((await remote.api("setup", { method: "POST", body: { password: firstPassword } })).status, 403);

    const code = issueOneTimeCode(directory, "setup");
    assert.doesNotMatch(fs.readFileSync(codeFile, "utf8"), new RegExp(code), "only a hash is stored");
    const wrong = await remote.api("setup", { method: "POST", body: { password: firstPassword, code: "x".repeat(32) } });
    assert.equal(wrong.status, 403);
    const tooShort = await remote.api("setup", { method: "POST", body: { password: "short", code } });
    assert.equal(tooShort.status, 400);
    assert.ok(fs.existsSync(codeFile), "an invalid password does not use up the code");

    const created = await remote.api("setup", { method: "POST", body: { password: firstPassword, code } });
    assert.equal(created.status, 201);
    assert.equal(created.data.authenticated, true);
    assert.equal(fs.existsSync(codeFile), false);
    assert.equal((await remote.api("settings")).status, 200, "signed in after setup");
});

test("a setup code cannot reset a password, and expired or reused codes fail", async () => {
    const remote = remoteClient();
    await remote.api("session");

    const setupCode = issueOneTimeCode(directory, "setup");
    assert.equal((await remote.api("reset", { method: "POST", body: { password: resetPassword, code: setupCode } })).status, 403);

    const expiredCode = issueOneTimeCode(directory, "reset");
    const record = JSON.parse(fs.readFileSync(codeFile, "utf8"));
    fs.writeFileSync(codeFile, JSON.stringify({ ...record, expires: Date.now() - 1000 }));
    assert.equal((await remote.api("reset", { method: "POST", body: { password: resetPassword, code: expiredCode } })).status, 403);

    const login = await remote.api("login", { method: "POST", body: { password: firstPassword } });
    assert.equal(login.status, 200, "refused resets leave the password unchanged");
});

test("a one-time reset link replaces a forgotten password and signs out other sessions", async () => {
    const existing = remoteClient();
    await existing.api("session");
    assert.equal((await existing.api("login", { method: "POST", body: { password: firstPassword } })).status, 200);

    const visitor = remoteClient();
    await visitor.api("session");
    const code = issueOneTimeCode(directory, "reset");
    const reset = await visitor.api("reset", { method: "POST", body: { password: resetPassword, code } });
    assert.equal(reset.status, 200);
    assert.equal((await visitor.api("settings")).status, 200, "the person resetting is signed in");
    assert.equal((await existing.api("settings")).status, 401, "older sessions are revoked");

    const reused = await remoteClient().api("reset", { method: "POST", body: { password: firstPassword, code } });
    assert.equal(reused.status, 403, "the code works only once");

    const fresh = remoteClient();
    await fresh.api("session");
    assert.equal((await fresh.api("login", { method: "POST", body: { password: firstPassword } })).status, 401);
    assert.equal((await fresh.api("login", { method: "POST", body: { password: resetPassword } })).status, 200);
});

test("a password written by the CLI applies without restarting the server", async () => {
    const signedIn = remoteClient();
    await signedIn.api("session");
    assert.equal((await signedIn.api("login", { method: "POST", body: { password: resetPassword } })).status, 200);

    const cliPassword = "password set from the terminal";
    atomicWrite(accountFile, JSON.stringify(await passwordRecord(cliPassword)));

    assert.equal((await signedIn.api("settings")).status, 401, "sessions from the old password end");
    const fresh = remoteClient();
    await fresh.api("session");
    assert.equal((await fresh.api("login", { method: "POST", body: { password: cliPassword } })).status, 200);
});

// Raw request, so browser-only Sec-Fetch-* headers can be sent exactly.
function rawRequest(route, { method = "GET", headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const request = http.request(`${baseUrl}${route}`, { method, headers }, response => {
            let text = "";
            response.setEncoding("utf8");
            response.on("data", chunk => { text += chunk; });
            response.on("end", () => resolve({ status: response.statusCode, type: response.headers["content-type"] || "", text }));
        });
        request.on("error", reject);
        request.end(body);
    });
}

test("the admin page opens from another site, but nothing else does", async () => {
    const navigate = { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
    // A link in webmail or chat, or the return from Cloudflare Access.
    for (const route of ["/admin", "/admin/"]) {
        const page = await rawRequest(route, { headers: navigate });
        assert.equal(page.status, 200, route);
        assert.match(page.type, /text\/html/);
    }
    // Anything that is not the page itself stays blocked from other sites.
    assert.equal((await rawRequest("/admin/api/session", { headers: navigate })).status, 403);
    assert.equal((await rawRequest("/admin/assets/admin-app.js", { headers: navigate })).status, 403);
    assert.equal((await rawRequest("/admin/api/settings", { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" } })).status, 403);
    assert.equal((await rawRequest("/admin", { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" } })).status, 403);
    const write = await rawRequest("/admin/api/login", {
        method: "POST",
        headers: { ...navigate, "content-type": "application/json", origin: "https://evil.example" },
        body: JSON.stringify({ password: "anything at all here" })
    });
    assert.equal(write.status, 403);
});

test("admin:reset reads the service settings file and prints a working link", () => {
    const envFile = path.join(directory, "service.env");
    const cliCache = path.join(directory, "cli-cache");
    fs.writeFileSync(envFile, [
        `CACHE_DIRECTORY=${cliCache}`,
        "PUBLIC_ADDON_BASE_URL=https://synclingo.example.com",
        "PORT=7123"
    ].join("\n"));
    const environment = { ...process.env };
    delete environment.CACHE_DIRECTORY;
    const result = spawnSync(process.execPath, [path.join(__dirname, "..", "admin-reset.js"), "--env-file", envFile], {
        env: environment, encoding: "utf8"
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`Cache directory: ${cliCache.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}`));
    assert.match(result.stdout, /create it/, "no account yet, so the link is for setup");
    assert.match(result.stdout, /https:\/\/synclingo\.example\.com\/admin#code=[A-Za-z0-9_-]{32}/);
    assert.match(result.stdout, /http:\/\/127\.0\.0\.1:7123\/admin#code=/);
    const stored = JSON.parse(fs.readFileSync(path.join(cliCache, ".admin-one-time-code.json"), "utf8"));
    assert.equal(stored.purpose, "setup");
});
