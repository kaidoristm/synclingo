"use strict";

// Shared setup for the admin command-line tools. They must use the same
// settings as the running service, including a systemd EnvironmentFile that
// the service reads but a terminal session does not.
const fs = require("node:fs");
const path = require("node:path");
const { initializeSettings } = require("./server-settings");

const DEFAULT_ENV_FILES = ["/etc/synclingo/synclingo.env"];

function environmentFileFromArguments(argv) {
    const index = argv.indexOf("--env-file");
    if (index !== -1) {
        if (!argv[index + 1]) throw new Error("--env-file needs a file path.");
        return argv[index + 1];
    }
    const inline = argv.find(value => value.startsWith("--env-file="));
    return inline ? inline.slice("--env-file=".length) : "";
}

function loadEnvironmentFile(file, required) {
    try {
        fs.accessSync(file, fs.constants.R_OK);
    } catch (error) {
        if (error.code === "ENOENT" && !required) return false;
        if (error.code === "EACCES") {
            throw new Error(`${file} is not readable by this user. Run the command with sudo.`);
        }
        throw new Error(`Cannot read ${file}: ${error.message}`);
    }
    // Values already present in the environment keep priority, as with systemd.
    process.loadEnvFile(file);
    return true;
}

function loadCliSettings(root, argv = process.argv.slice(2), environment = process.env) {
    const explicit = environmentFileFromArguments(argv) || environment.SYNCLINGO_ENV_FILE || "";
    const loaded = [];
    if (explicit) {
        if (loadEnvironmentFile(path.resolve(explicit), true)) loaded.push(path.resolve(explicit));
    } else {
        for (const file of DEFAULT_ENV_FILES) {
            if (loadEnvironmentFile(file, false)) loaded.push(file);
        }
    }
    const store = initializeSettings(root, environment);
    return { store, loadedEnvironmentFiles: loaded };
}

// When run as root (for example with sudo), give written files to the owner of
// the cache directory so the service account can still read them.
function handOverToServiceUser(file, cacheDirectory) {
    if (typeof process.getuid !== "function" || process.getuid() !== 0) return;
    const owner = fs.statSync(cacheDirectory);
    if (owner.uid !== 0) fs.chownSync(file, owner.uid, owner.gid);
}

function describeSettings({ store, loadedEnvironmentFiles }) {
    if (loadedEnvironmentFiles.length) {
        console.log(`Settings file: ${loadedEnvironmentFiles.join(", ")}`);
    }
    console.log(`Cache directory: ${store.cacheDirectory}`);
}

module.exports = { loadCliSettings, handOverToServiceUser, describeSettings };
