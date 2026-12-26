"use strict";

// Prints a one-time admin link: it creates the first admin password when none
// exists yet, or replaces a forgotten one. SyncLingo can keep running.
const { readAccount, issueOneTimeCode, oneTimeLink, ONE_TIME_CODE_MS } = require("./admin");
const { loadCliSettings, handOverToServiceUser, describeSettings } = require("./admin-cli");
const path = require("node:path");

function main() {
    const settings = loadCliSettings(__dirname);
    const { store } = settings;
    describeSettings(settings);
    const purpose = readAccount(store.cacheDirectory) ? "reset" : "setup";
    const code = issueOneTimeCode(store.cacheDirectory, purpose);
    handOverToServiceUser(path.join(store.cacheDirectory, ".admin-one-time-code.json"), store.cacheDirectory);

    const minutes = ONE_TIME_CODE_MS / 60000;
    console.log("");
    console.log(purpose === "reset"
        ? `Open this link within ${minutes} minutes to choose a new admin password:`
        : `No admin account exists yet. Open this link within ${minutes} minutes to create it:`);
    if (store.active.PUBLIC_ADDON_BASE_URL) console.log(`  ${oneTimeLink(store.active.PUBLIC_ADDON_BASE_URL, code)}`);
    console.log(`  ${oneTimeLink(`http://127.0.0.1:${store.active.PORT}`, code)}  (on the server itself)`);
    if (store.active.ADMIN_LOCAL_ONLY) {
        console.log("ADMIN_LOCAL_ONLY is enabled, so only the link for the server itself works.");
    }
    console.log("The link works once. Running this command again replaces it.");
}

try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
