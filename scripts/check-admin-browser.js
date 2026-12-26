"use strict";

// Optional real-browser smoke check. All server data and browser state live in
// a fresh temporary directory; this never starts or resets the user's server.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "synclingo-admin-browser-"));
process.env.CACHE_DIRECTORY = path.join(temporary, "cache");
process.env.CONFIGURATION_DIRECTORY = path.join(temporary, "configurations");
process.env.REQUIRE_HTTPS = "true";
process.env.ENABLE_V3_PLUS = "true";
process.env.ADMIN_LOCAL_ONLY = "true";
const { webApp } = require("../addon");
const { issueOneTimeCode } = require("../admin");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let browser, server, socket;
async function main() {
    const candidates = [process.argv[2], process.env.CHROME_BINARY,
        "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
        "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
    const executable = candidates.find(value => value && fs.existsSync(value));
    if (!executable) throw new Error("Pass the path to Chrome, Chromium or Edge as the first argument.");
    server = http.createServer(webApp);
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const profile = path.join(temporary, "browser");
    browser = spawn(executable, ["--headless=new", "--disable-gpu", "--disable-background-networking", "--disable-component-update",
        "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { windowsHide: true, stdio: "ignore" });
    let port;
    for (let i = 0; i < 100; i++) {
        try { port = Number(fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]); break; }
        catch { await delay(100); }
    }
    if (!port) throw new Error("Browser did not start its debugging endpoint.");
    const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    socket = new WebSocket(pages.find(page => page.type === "page").webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const pending = new Map(), exceptions = []; let nextId = 0;
    socket.onmessage = message => {
        const data = JSON.parse(message.data);
        if (data.method === "Runtime.exceptionThrown") exceptions.push(data.params.exceptionDetails.text);
        if (data.id && pending.has(data.id)) {
            const item = pending.get(data.id); pending.delete(data.id); clearTimeout(item.timer);
            if (data.error) item.reject(new Error(data.error.message)); else item.resolve(data.result);
        }
    };
    function command(method, params = {}) {
        const id = ++nextId;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timed out: ${method}`)); }, 15000);
            pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params }));
        });
    }
    async function evaluate(expression) {
        const result = await command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "Browser evaluation failed.");
        return result.result.value;
    }
    async function until(expression) {
        for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await delay(100); }
        throw new Error(`Page condition was not reached: ${expression}`);
    }
    await command("Runtime.enable");
    await command("Page.enable");
    await command("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
    await command("Page.navigate", { url: `${origin}/admin` });
    await until("document.getElementById('authPanel') && !document.getElementById('authPanel').classList.contains('hidden')");
    assert.equal(await evaluate("document.getElementById('authButton').disabled"), false);
    await evaluate("document.getElementById('adminPassword').value = 'temporary-browser-check-password'; document.getElementById('confirmPassword').value = 'temporary-browser-check-password'; document.getElementById('authForm').requestSubmit()");
    await until("!document.getElementById('dashboard').classList.contains('hidden')");
    assert.equal(await evaluate("document.querySelectorAll('#settingsSections section').length"), 5);
    assert.equal(await evaluate("document.getElementById('setting-ENABLE_V3_PLUS').checked"), true);
    assert.equal(await evaluate("document.getElementById('setting-REQUIRE_HTTPS').checked"), true);
    assert.equal(await evaluate("document.getElementById('setting-ADMIN_LOCAL_ONLY').checked"), true);
    assert.equal(await evaluate("document.getElementById('setting-ENABLE_V3_PLUS').closest('.switch-label').querySelector('.toggle-state').textContent"), "Enabled");
    assert.equal(await evaluate("document.getElementById('setting-REQUIRE_HTTPS').closest('.switch-label').querySelector('.toggle-state').textContent"), "Enabled");
    assert.equal(await evaluate("document.getElementById('setting-ADMIN_LOCAL_ONLY').closest('.switch-label').querySelector('.toggle-state').textContent"), "Enabled");
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.admin-statusbar')).position"), "sticky");
    await evaluate("document.getElementById('translation').scrollIntoView({ block: 'start' })");
    await delay(250);
    assert.equal(await evaluate("document.querySelector('.admin-workspace .step-nav a.active').getAttribute('href')"), "#translation");
    assert.equal(await evaluate("document.getElementById('adminMessage').getBoundingClientRect().top >= 76"), true);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await evaluate("document.getElementById('setting-TRANSLATION_MAX_CUES_PER_BATCH').value = '300'; document.getElementById('serverSettingsForm').requestSubmit()");
    await until("document.getElementById('adminMessage').textContent.includes('applied immediately')");
    assert.equal(await evaluate("document.getElementById('restartNotice').classList.contains('hidden')"), true);
    assert.equal(await evaluate("document.getElementById('setting-TRANSLATION_MAX_CUES_PER_BATCH').value"), "300");
    await evaluate("document.getElementById('setting-SUBDL_API_KEY').value = 'temporary-shared-key'; document.getElementById('serverSettingsForm').requestSubmit()");
    await until("document.getElementById('setting-SUBDL_API_KEY').placeholder.startsWith('Saved key')");
    assert.equal(await evaluate("document.getElementById('setting-SUBDL_API_KEY').value"), "temporary-shared-key");
    assert.equal(await evaluate("document.querySelectorAll('.admin-secret-clear').length"), 0);
    await evaluate("document.getElementById('setting-SUBDL_API_KEY').value = ''; document.getElementById('serverSettingsForm').requestSubmit()");
    await until("document.getElementById('setting-SUBDL_API_KEY').placeholder === 'Not configured'");
    const desktop = path.join(temporary, "admin-desktop.png");
    fs.writeFileSync(desktop, Buffer.from((await command("Page.captureScreenshot", { format: "png" })).data, "base64"));
    await command("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    const mobile = path.join(temporary, "admin-mobile.png");
    fs.writeFileSync(mobile, Buffer.from((await command("Page.captureScreenshot", { format: "png" })).data, "base64"));
    await evaluate("document.getElementById('logout').click()");
    await until("!document.getElementById('authPanel').classList.contains('hidden')");
    assert.equal(await evaluate("document.getElementById('authTitle').textContent"), "Admin sign-in");
    const resetCode = issueOneTimeCode(process.env.CACHE_DIRECTORY, "reset");
    await command("Page.navigate", { url: `${origin}/admin#code=${resetCode}` });
    await until("document.getElementById('authTitle').textContent === 'Choose a new admin password'");
    assert.equal(await evaluate("location.hash"), "", "the one-time code is removed from the address bar");
    assert.equal(await evaluate("document.getElementById('confirmPasswordField').classList.contains('hidden')"), false);
    await evaluate("document.getElementById('adminPassword').value = 'replacement-browser-check-password'; document.getElementById('confirmPassword').value = 'replacement-browser-check-password'; document.getElementById('authForm').requestSubmit()");
    await until("!document.getElementById('dashboard').classList.contains('hidden')");
    assert.match(await evaluate("document.getElementById('adminMessage').textContent"), /New password saved/);
    assert.deepEqual(exceptions, []);
    console.log(JSON.stringify({ result: "Browser checks passed: local setup, login, saving, masked credentials, desktop/mobile layout, logout and one-time reset link.", desktop, mobile }));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
    socket?.close(); browser?.kill();
    if (server) await new Promise(resolve => server.close(resolve));
    // Retain screenshots for visual inspection. Temporary test data contains
    // only artificial credentials and is never placed in the real cache.
});
