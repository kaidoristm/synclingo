"use strict";

const express = require("express");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const { atomicWrite, seal, unseal } = require("./server-settings");
const scrypt = promisify(crypto.scrypt);
const SESSION_MS = 2 * 60 * 60 * 1000;
const IDLE_MS = 30 * 60 * 1000;
const PASSWORD_OPTIONS = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const ONE_TIME_CODE_MS = 60 * 60 * 1000;

function equal(a, b) {
    const left = Buffer.from(String(a || ""));
    const right = Buffer.from(String(b || ""));
    return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function directLocal(request) {
    const address = request.socket.remoteAddress;
    const host = String(request.get("host") || "");
    return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address) &&
        /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host) &&
        !["forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "cf-connecting-ip"].some(name => request.get(name));
}
function validPassword(password) {
    if (typeof password !== "string" || password.length < 12 || password.length > 128) {
        throw new Error("Use an admin password with 12 to 128 characters.");
    }
}
async function passwordRecord(password) {
    validPassword(password);
    const salt = crypto.randomBytes(16);
    const hash = await scrypt(password, salt, 64, PASSWORD_OPTIONS);
    return { version: 1, salt: salt.toString("base64url"), hash: hash.toString("base64url") };
}
function sha256(value) { return crypto.createHash("sha256").update(value).digest("base64url"); }
function accountFilePath(cacheDirectory) { return path.join(cacheDirectory, ".admin-account.json"); }
function oneTimeCodeFilePath(cacheDirectory) { return path.join(cacheDirectory, ".admin-one-time-code.json"); }
// A one-time admin link lets the server owner create the first password, or
// replace a forgotten one, from any HTTPS browser. Only a hash is stored, and
// the code travels in the URL fragment, so it never reaches server or proxy logs.
function issueOneTimeCode(cacheDirectory, purpose) {
    if (!["setup", "reset"].includes(purpose)) throw new Error("Unknown one-time code purpose.");
    const code = crypto.randomBytes(24).toString("base64url");
    atomicWrite(oneTimeCodeFilePath(cacheDirectory), JSON.stringify({ version: 1, purpose, hash: sha256(code), expires: Date.now() + ONE_TIME_CODE_MS }));
    return code;
}
function oneTimeLink(baseUrl, code) { return `${String(baseUrl).replace(/\/+$/, "")}/admin#code=${code}`; }
function readAccount(cacheDirectory) {
    try {
        const record = JSON.parse(fs.readFileSync(accountFilePath(cacheDirectory), "utf8"));
        if (record.version !== 1 || !/^[A-Za-z0-9_-]{22}$/.test(record.salt) || !/^[A-Za-z0-9_-]{86}$/.test(record.hash)) throw new Error("Invalid admin credential file.");
        return record;
    } catch (error) { if (error.code !== "ENOENT") throw error; return null; }
}
async function checkPassword(password, record) {
    if (typeof password !== "string" || password.length > 128 || !record) return false;
    const hash = await scrypt(password, Buffer.from(record.salt, "base64url"), 64, PASSWORD_OPTIONS);
    return equal(hash.toString("base64url"), record.hash);
}

function createAdminRouter({ store, publicDirectory, version, languages, storageStats, maintenance, clearIncomplete, exportConfigurations, importConfigurations, providerTest, announceSetup = false }) {
    const router = express.Router();
    const accountFile = accountFilePath(store.cacheDirectory);
    const codeFile = oneTimeCodeFilePath(store.cacheDirectory);
    let account = readAccount(store.cacheDirectory);
    const sessions = new Map(), attempts = new Map(), events = [];
    if (!account && announceSetup) {
        const code = issueOneTimeCode(store.cacheDirectory, "setup");
        const publicUrl = store.active.PUBLIC_ADDON_BASE_URL;
        console.log("");
        console.log(`No admin account yet. Create it within ${ONE_TIME_CODE_MS / 60000} minutes by opening:`);
        if (publicUrl) console.log(`  ${oneTimeLink(publicUrl, code)}`);
        console.log(`  ${oneTimeLink(`http://127.0.0.1:${store.active.PORT}`, code)}  (on this machine)`);
        if (store.active.ADMIN_LOCAL_ONLY) console.log("  ADMIN_LOCAL_ONLY is enabled, so only the link for this machine works.");
        console.log("Run \"npm run admin:reset\" on the server for a new link.");
        console.log("");
    }
    // The password can be changed by the CLI while the server runs. Pick up the
    // new file and revoke sessions created with the old password.
    function refreshAccount() {
        const current = readAccount(store.cacheDirectory);
        if (current?.hash !== account?.hash) {
            account = current;
            sessions.clear();
        }
    }
    function consumeOneTimeCode(code, purpose) {
        if (typeof code !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(code)) return false;
        let record;
        try { record = JSON.parse(fs.readFileSync(codeFile, "utf8")); } catch { return false; }
        if (record?.version !== 1 || record.purpose !== purpose || !(record.expires > Date.now()) || !equal(sha256(code), record.hash)) return false;
        // Deleting the file is what makes the code single-use.
        try { fs.unlinkSync(codeFile); } catch { return false; }
        return true;
    }
    let authenticationBusy = false, maintenanceBusy = false;
    function event(message) {
        events.unshift({ time: new Date().toISOString(), message });
        if (events.length > 100) events.pop();
    }
    function prune() {
        const now = Date.now();
        for (const [key, item] of sessions) if (item.expires <= now || item.touched + IDLE_MS <= now) sessions.delete(key);
        for (const [key, item] of attempts) if (item.until <= now) attempts.delete(key);
    }
    function cookieName(request) { return request.secure ? "__Host-synclingo-admin" : "synclingo-admin-local"; }
    function session(request) {
        const name = cookieName(request);
        const token = String(request.get("cookie") || "").split(";").map(s => s.trim()).find(s => s.startsWith(`${name}=`))?.slice(name.length + 1);
        if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
        const key = crypto.createHash("sha256").update(token).digest("hex");
        const item = sessions.get(key);
        if (!item || item.secure !== Boolean(request.secure) || item.origin !== `${request.protocol}://${request.get("host")}`) return null;
        item.touched = Date.now();
        return { ...item, key };
    }
    function createSession(request, response, authenticated) {
        const previous = session(request);
        if (previous) sessions.delete(previous.key);
        prune();
        while (sessions.size >= 1000) sessions.delete(sessions.keys().next().value);
        const token = crypto.randomBytes(32).toString("base64url");
        const csrfToken = crypto.randomBytes(32).toString("base64url");
        sessions.set(crypto.createHash("sha256").update(token).digest("hex"), {
            authenticated, csrfToken, secure: Boolean(request.secure),
            origin: `${request.protocol}://${request.get("host")}`, touched: Date.now(), expires: Date.now() + SESSION_MS
        });
        response.cookie(cookieName(request), token, { httpOnly: true, secure: Boolean(request.secure), sameSite: "strict", path: "/", maxAge: SESSION_MS });
        return csrfToken;
    }
    function requireSession(request, response, next) {
        if (!request.adminSession?.authenticated) return response.status(401).json({ error: "Sign in to the admin page." });
        next();
    }
    function throttle(request, response, next) {
        prune();
        const now = Date.now();
        for (const [key, maximum] of [[`ip:${request.ip}`, 5], ["global", 30]]) {
            const item = attempts.get(key) || { count: 0, until: now + 15 * 60 * 1000 };
            if (item.count >= maximum) {
                response.set("Retry-After", String(Math.ceil((item.until - now) / 1000)));
                return response.status(429).json({ error: "Too many sign-in attempts. Wait 15 minutes before trying again." });
            }
        }
        for (const key of [`ip:${request.ip}`, "global"]) {
            const item = attempts.get(key) || { count: 0, until: now + 15 * 60 * 1000 };
            item.count++; attempts.set(key, item);
        }
        if (attempts.size > 1000) attempts.delete(attempts.keys().next().value);
        next();
    }
    router.use((request, response, next) => {
        response.set("Cache-Control", "no-store");
        if (store.active.ADMIN_LOCAL_ONLY && !directLocal(request)) return response.status(403).json({ error: "Admin access is restricted to direct localhost connections." });
        if (!request.secure && !directLocal(request)) return response.status(426).json({ error: "Use HTTPS or open the admin page directly on localhost." });
        // Opening the admin page from another site is harmless and common: a
        // link in webmail or chat, or the return from a login in front of the
        // page such as Cloudflare Access. The session cookie is SameSite=Strict,
        // so it is not sent on that visit. Every other cross-site request,
        // including API reads and all writes, stays blocked.
        const pageVisit = ["GET", "HEAD"].includes(request.method) && request.path === "/" &&
            request.get("sec-fetch-mode") === "navigate";
        if (request.get("sec-fetch-site") === "cross-site" && !pageVisit) return response.status(403).json({ error: "Cross-site admin requests are blocked." });
        prune();
        try { refreshAccount(); } catch { return response.status(500).json({ error: "The admin credential file could not be read." }); }
        request.adminSession = session(request);
        next();
    });
    router.use(express.json({ limit: "16mb", type: "application/json" }));
    router.use((request, response, next) => {
        if (["GET", "HEAD"].includes(request.method)) return next();
        if (!request.is("application/json") || request.get("origin") !== `${request.protocol}://${request.get("host")}` ||
            !request.adminSession || !equal(request.get("x-csrf-token"), request.adminSession.csrfToken)) {
            return response.status(403).json({ error: "Admin request could not be verified. Refresh the page and try again." });
        }
        next();
    });
    router.get(["/", ""], (request, response) => response.sendFile(path.join(publicDirectory, "admin.html")));
    router.get("/assets/:asset", (request, response) => {
        if (!["styles.css", "admin.css", "admin-app.js", "icon.png"].includes(request.params.asset)) {
            return response.status(404).json({ error: "Admin asset not found." });
        }
        response.sendFile(path.join(publicDirectory, request.params.asset));
    });
    router.get("/api/session", (request, response) => {
        const csrfToken = request.adminSession?.csrfToken || createSession(request, response, false);
        response.json({ authenticated: Boolean(request.adminSession?.authenticated), setupRequired: !account, setupAllowed: !account && directLocal(request), csrfToken });
    });
    router.post("/api/reset", throttle, async (request, response) => {
        if (!account) return response.status(409).json({ error: "No admin account exists yet. Create one instead." });
        if (authenticationBusy) return response.status(409).json({ error: "Another sign-in is in progress." });
        authenticationBusy = true;
        try {
            validPassword(request.body?.password);
            if (!consumeOneTimeCode(request.body?.code, "reset")) {
                event("Admin password reset with an invalid link was refused.");
                return response.status(403).json({ error: "This reset link is invalid, expired or already used. Run npm run admin:reset on the server for a new one." });
            }
            const record = await passwordRecord(request.body.password);
            atomicWrite(accountFile, JSON.stringify(record));
            account = record;
            sessions.clear();
            attempts.delete(`ip:${request.ip}`);
            event("Admin password reset with a one-time link; other sessions revoked.");
            response.json({ authenticated: true, csrfToken: createSession(request, response, true) });
        } catch (error) { response.status(400).json({ error: error.message }); }
        finally { authenticationBusy = false; }
    });
    router.post("/api/setup", throttle, async (request, response) => {
        if (account) return response.status(409).json({ error: "An admin account already exists. Sign in instead." });
        if (authenticationBusy) return response.status(409).json({ error: "Another sign-in is in progress." });
        authenticationBusy = true;
        try {
            validPassword(request.body?.password);
            if (!directLocal(request) && !consumeOneTimeCode(request.body?.code, "setup")) {
                return response.status(403).json({ error: "Open the one-time setup link printed in the server log, or open this page directly on the server. Run npm run admin:reset on the server for a new link." });
            }
            const record = await passwordRecord(request.body.password);
            // Exclusive creation also protects two separate processes racing setup.
            fs.writeFileSync(accountFile, JSON.stringify(record), { mode: 0o600, flag: "wx" });
            account = record;
            // A setup link printed at startup is no longer needed.
            try { fs.unlinkSync(codeFile); } catch {}
            attempts.delete(`ip:${request.ip}`);
            event("Admin account created.");
            response.status(201).json({ authenticated: true, csrfToken: createSession(request, response, true) });
        } catch (error) { response.status(400).json({ error: error.code === "EEXIST" ? "An admin account already exists." : error.message }); }
        finally { authenticationBusy = false; }
    });
    router.post("/api/login", throttle, async (request, response) => {
        if (authenticationBusy) return response.status(409).json({ error: "Another sign-in is in progress." });
        authenticationBusy = true;
        try {
            if (!await checkPassword(request.body?.password, account)) {
                event("Admin sign-in failed.");
                return response.status(401).json({ error: "Incorrect admin password." });
            }
            attempts.delete(`ip:${request.ip}`);
            event("Admin signed in.");
            response.json({ authenticated: true, csrfToken: createSession(request, response, true) });
        } catch { response.status(500).json({ error: "Could not verify admin password." }); }
        finally { authenticationBusy = false; }
    });
    router.use("/api", requireSession);
    router.post("/api/logout", (request, response) => {
        sessions.delete(request.adminSession.key);
        response.clearCookie(cookieName(request), { path: "/", secure: Boolean(request.secure), httpOnly: true, sameSite: "strict" });
        response.json({ ok: true });
    });
    router.post("/api/password", throttle, async (request, response) => {
        if (authenticationBusy) return response.status(409).json({ error: "Another sign-in is in progress." });
        authenticationBusy = true;
        try {
            if (!await checkPassword(request.body?.currentPassword, account)) return response.status(401).json({ error: "Incorrect current password." });
            const record = await passwordRecord(request.body?.newPassword);
            atomicWrite(accountFile, JSON.stringify(record));
            account = record;
            sessions.clear();
            event("Admin password changed; other sessions revoked.");
            response.json({ csrfToken: createSession(request, response, true) });
        } catch (error) { response.status(400).json({ error: error.message }); }
        finally { authenticationBusy = false; }
    });
    router.get("/api/settings", (request, response) => response.json({ ...store.snapshot(), languages }));
    router.put("/api/settings", (request, response) => {
        try {
            const settings = request.body?.settings;
            if (settings?.TARGET_LANGUAGE && !languages[settings.TARGET_LANGUAGE]) throw new Error("Select a supported target language.");
            const result = store.save(settings);
            event("Server settings saved.");
            response.json(result);
        } catch (error) { response.status(400).json({ error: error.message }); }
    });
    router.get("/api/status", async (request, response) => {
        try {
            response.json({ version, nodeVersion: process.version, uptimeSeconds: Math.floor(process.uptime()),
                memoryBytes: process.memoryUsage().rss, cacheDirectory: store.cacheDirectory,
                environmentOverrides: store.snapshot().locked, restartRequired: store.snapshot().restartRequired,
                storage: await storageStats(), events,
                hosting: { host: store.active.HOST, port: store.active.PORT, publicUrl: store.active.PUBLIC_ADDON_BASE_URL, requireHttps: store.active.REQUIRE_HTTPS },
                encryptionKeySource: process.env.TRANSLATION_URL_SECRET ? "environment" : "persistent cache file" });
        } catch { response.status(500).json({ error: "Could not inspect server storage." }); }
    });
    router.post("/api/maintenance", async (request, response) => {
        if (request.body?.confirm !== "cleanup") return response.status(400).json({ error: "Confirm retention cleanup first." });
        if (maintenanceBusy) return response.status(409).json({ error: "Cleanup is already running." });
        maintenanceBusy = true;
        try {
            const result = await maintenance();
            event(`Retention cleanup removed ${result.expiredConfigurations} configurations and ${result.removedFiles} translation files.`);
            response.json(result);
        } catch { response.status(500).json({ error: "Storage cleanup failed." }); }
        finally { maintenanceBusy = false; }
    });
    router.post("/api/clear-incomplete", async (request, response) => {
        if (request.body?.confirm !== "clear-incomplete") return response.status(400).json({ error: "Confirm incomplete translation cleanup first." });
        if (maintenanceBusy) return response.status(409).json({ error: "Cleanup is already running." });
        maintenanceBusy = true;
        try {
            const result = await clearIncomplete();
            event(`Incomplete translation cleanup removed ${result.removedFiles} progress file(s).`);
            response.json(result);
        } catch { response.status(500).json({ error: "Incomplete translation cleanup failed." }); }
        finally { maintenanceBusy = false; }
    });
    router.post("/api/provider-test", async (request, response) => {
        try { response.json(await providerTest()); event("Subtitle provider connection check completed."); }
        catch { response.status(502).json({ error: "Could not reach the subtitle provider." }); }
    });
    router.get("/api/backup", (request, response) => {
        try {
            const backup = seal(exportConfigurations(), store.secret, "configuration-backup-v1");
            if (Buffer.byteLength(backup) > 15 * 1024 * 1024) return response.status(413).json({ error: "This backup is too large for the browser. Back up the cache directory on the server instead." });
            response.set("Content-Disposition", 'attachment; filename="synclingo-configurations.enc.json"');
            response.type("application/json").send(backup);
            event("Encrypted configuration backup downloaded.");
        } catch { response.status(500).json({ error: "Could not export encrypted configurations." }); }
    });
    router.post("/api/restore", (request, response) => {
        if (request.body?.confirm !== "restore") return response.status(400).json({ error: "Confirm restoring configurations first." });
        try {
            const backup = unseal(JSON.stringify(request.body.backup), store.secret, "configuration-backup-v1");
            const result = importConfigurations(backup);
            event(`Configuration backup restored: ${result.imported} added, ${result.skipped} existing entries kept.`);
            response.json(result);
        } catch { response.status(400).json({ error: "Backup could not be restored. It must use this server's encryption key and fit its storage limits. Existing configurations were kept." }); }
    });
    router.use((error, request, response, next) => {
        if (response.headersSent) return next(error);
        response.status(error.status === 413 ? 413 : 400).json({ error: error.status === 413 ? "Admin request is too large." : "Invalid admin request." });
    });
    return router;
}

module.exports = { createAdminRouter, directLocal, passwordRecord, checkPassword, readAccount, accountFilePath, issueOneTimeCode, oneTimeLink, ONE_TIME_CODE_MS };
