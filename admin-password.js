"use strict";

const path = require("node:path");
const readline = require("node:readline");
const { Writable } = require("node:stream");
const { initializeSettings, atomicWrite } = require("./server-settings");
const { passwordRecord } = require("./admin");

async function main() {
    if (!process.stdin.isTTY) throw new Error("Run this command in an interactive terminal on the server.");
    const store = initializeSettings(__dirname);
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
    console.log("Stop SyncLingo before changing its admin password. Input will be hidden.");
    try {
        const password = await ask("New admin password (12–128 characters): ");
        const confirmation = await ask("Confirm new password: ");
        if (password !== confirmation) throw new Error("Passwords do not match. No changes were made.");
        atomicWrite(path.join(store.cacheDirectory, ".admin-account.json"), JSON.stringify(await passwordRecord(password)));
        console.log("Admin password saved. Start SyncLingo and open /admin to sign in.");
    } finally { terminal.close(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
