"use strict";

const readline = require("node:readline");
const { Writable } = require("node:stream");
const { atomicWrite } = require("./server-settings");
const { passwordRecord, accountFilePath } = require("./admin");
const { loadCliSettings, handOverToServiceUser, describeSettings } = require("./admin-cli");

async function main() {
    if (!process.stdin.isTTY) throw new Error("Run this command in an interactive terminal on the server.");
    const settings = loadCliSettings(__dirname);
    const { store } = settings;
    describeSettings(settings);
    let muted = false;
    const output = new Writable({ write(chunk, encoding, callback) {
        if (!muted) process.stdout.write(chunk, encoding);
        callback();
    } });
    const terminal = readline.createInterface({ input: process.stdin, output, terminal: true });
    function ask(prompt) {
        process.stdout.write(prompt);
        muted = true;
        return new Promise(resolve => terminal.question("", answer => { muted = false; process.stdout.write("\n"); resolve(answer); }));
    }
    terminal.on("SIGINT", () => { terminal.close(); process.stdout.write("\nCancelled.\n"); process.exit(1); });
    console.log("Input will be hidden. SyncLingo can keep running; it picks up the new password and signs out existing admin sessions.");
    try {
        const password = await ask("New admin password (12–128 characters): ");
        const confirmation = await ask("Confirm new password: ");
        if (password !== confirmation) throw new Error("Passwords do not match. No changes were made.");
        const accountFile = accountFilePath(store.cacheDirectory);
        atomicWrite(accountFile, JSON.stringify(await passwordRecord(password)));
        handOverToServiceUser(accountFile, store.cacheDirectory);
        console.log("Admin password saved. Open /admin to sign in.");
    } finally { terminal.close(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
