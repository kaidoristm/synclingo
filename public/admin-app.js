(() => {
    "use strict";
    const byId = id => document.getElementById(id);
    let csrfToken = "", mode = "login", settingsData = null, messageTimer = 0;
    // A one-time setup/reset link carries its code in the URL fragment, which
    // browsers never send to the server. Take it and clear it from the address bar.
    let oneTimeCode = "";
    function takeCodeFromAddress() {
        const codeMatch = /(?:^#|&)code=([A-Za-z0-9_-]{32})(?:&|$)/.exec(window.location.hash);
        if (!codeMatch) return false;
        oneTimeCode = codeMatch[1];
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
        return true;
    }
    takeCodeFromAddress();
    // Pasting a link into an already open admin tab only changes the fragment.
    window.addEventListener("hashchange", () => {
        if (takeCodeFromAddress()) loadSession().catch(error => message(error.message, "error"));
    });
    const controls = new Map();
    function message(text, kind = "") {
        const target = byId("adminMessage");
        window.clearTimeout(messageTimer);
        target.textContent = text;
        target.className = `admin-message ${kind}`;
        if (text) {
            messageTimer = window.setTimeout(() => {
                target.textContent = "";
                target.className = "admin-message";
            }, 15000);
        }
    }
    async function request(route, method = "GET", body) {
        const response = await fetch(`/admin/api/${route}`, {
            method, credentials: "same-origin", headers: method === "GET" ? {} : { "content-type": "application/json", "x-csrf-token": csrfToken },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `Request failed: HTTP ${response.status}.`);
        if (data.csrfToken) csrfToken = data.csrfToken;
        return data;
    }
    function element(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }
    function booleanValue(value) {
        if (value === true || /^(true|1|yes|on)$/i.test(String(value).trim())) return true;
        return false;
    }
    const groupHelp = {
        hosting: "Set the public address after HTTPS is configured with a reverse proxy or tunnel. Certificates, router forwarding and service restarts are managed on the server. Local admin setup remains available even when public routes require HTTPS.",
        translation: "These defaults apply to new private installations and the environment installation. Existing private installations keep their saved choices. A shared Gemini key can provide translation for users who do not enter a personal key.",
        providers: "Official OpenSubtitles V3 works without credentials. Shared Gemini and subtitle-provider keys are used internally when a user has not supplied a personal key. Keys are masked in the browser; leave a key unchanged to keep it, type a replacement to update it, or clear the field to remove it.",
        storage: "Retention and cleanup limits apply immediately. The storage directories and encryption key are managed on the server and shown under Diagnostics.",
        limits: "Limits apply per server process and protect shared Gemini usage by IP, configuration, concurrency and estimated input tokens. A hosting operator running multiple instances should also configure shared limits at the proxy."
    };
    function renderSettings(data) {
        settingsData = data;
        controls.clear();
        const sections = byId("settingsSections");
        sections.replaceChildren();
        Object.entries(data.groups).forEach(([group, title], index) => {
            const section = element("section", "panel form-section");
            section.id = group;
            const heading = element("div", "section-heading"), text = element("div");
            text.append(element("h2", "", title));
            heading.append(element("span", "section-number", String(index + 1).padStart(2, "0")), text);
            section.append(heading, element("p", "admin-help", groupHelp[group]));
            const fields = element("div", "admin-fields");
            for (const item of data.schema.filter(field => field.group === group)) {
                const field = element("div", "field"), titleRow = element("div", "admin-field-title"), label = element("label", "field-label", item.label);
                const id = `setting-${item.key}`, locked = data.locked.includes(item.key);
                label.htmlFor = id;
                titleRow.append(label);
                if (locked) titleRow.append(element("span", "admin-environment", "Environment"));
                else if (item.restartRequired) titleRow.append(element("span", "admin-environment", "Restart"));
                let input;
                if (item.type === "language") {
                    input = element("select");
                    for (const [code, name] of Object.entries(data.languages)) {
                        const option = element("option", "", name); option.value = code; input.append(option);
                    }
                } else {
                    input = element("input");
                    input.type = item.type === "secret" ? "password" : item.type === "number" ? "number" : item.type === "boolean" ? "checkbox" : "text";
                }
                input.id = id;
                input.disabled = locked;
                if (item.type === "boolean") {
                    input.checked = booleanValue(data.settings[item.key]);
                    const toggle = element("label", "switch-label");
                    const state = element("span", "toggle-state", input.checked ? "Enabled" : "Disabled");
                    input.addEventListener("change", () => {
                        state.textContent = input.checked ? "Enabled" : "Disabled";
                    });
                    toggle.append(input, element("span", "switch"), state);
                    field.append(titleRow, toggle);
                } else {
                    input.value = item.type === "models" ? data.settings[item.key].join(", ") : data.settings[item.key];
                    if (item.type === "number") { input.min = item.min; input.max = item.max; input.step = "1"; input.required = true; }
                    field.append(titleRow, input);
                }
                if (item.type === "secret") {
                    input.autocomplete = "new-password";
                    input.maxLength = item.max;
                    input.placeholder = data.configuredSecrets[item.key] ? "Saved key — replace or clear" : "Not configured";
                }
                if (item.help) field.append(element("small", "", item.help));
                controls.set(item.key, { item, input, locked });
                fields.append(field);
            }
            section.append(fields); sections.append(section);
        });
        byId("restartNotice").classList.toggle("hidden", !data.restartRequired);
    }
    function activateAdminNavigation() {
        const links = [...document.querySelectorAll(".admin-workspace .step-nav a")];
        const sections = links.map(link => document.querySelector(link.getAttribute("href"))).filter(Boolean);
        if (!links.length || !sections.length) return;
        const setActive = section => links.forEach(link => {
            link.classList.toggle("active", link.getAttribute("href") === `#${section.id}`);
        });
        if ("IntersectionObserver" in window) {
            const observer = new IntersectionObserver(entries => {
                const visible = entries.filter(entry => entry.isIntersecting)
                    .sort((left, right) => right.intersectionRatio - left.intersectionRatio)[0];
                if (visible) setActive(visible.target);
            }, { rootMargin: "-150px 0px -55%", threshold: [0, .2, .5, .8] });
            sections.forEach(section => observer.observe(section));
        }
        setActive(sections[0]);
    }
    function bytes(value) { return value >= 1048576 ? `${(value / 1048576).toFixed(1)} MB` : `${(value / 1024).toFixed(1)} KB`; }
    async function refreshStatus() {
        const data = await request("status");
        byId("serverVersion").textContent = `v${data.version}`;
        byId("serverUptime").textContent = `Running ${Math.floor(data.uptimeSeconds / 60)} minutes`;
        byId("configurationCount").textContent = data.storage.configurations.entries;
        byId("configurationStorage").textContent = bytes(data.storage.configurations.bytes);
        byId("translationCount").textContent = data.storage.translations;
        byId("translationStorage").textContent = `${bytes(data.storage.translationBytes)} · ${data.storage.incomplete} incomplete`;
        byId("activeCount").textContent = data.storage.activeTranslations;
        byId("memoryUsage").textContent = `${bytes(data.memoryBytes)} server memory`;
        const details = byId("serverDetails"); details.replaceChildren();
        for (const [label, value] of [
            ["Node.js", data.nodeVersion], ["Current listener", `${data.hosting.host}:${data.hosting.port}`],
            ["Public URL", data.hosting.publicUrl || "Automatically detected from request"],
            ["Public HTTPS required", data.hosting.requireHttps ? "Yes" : "No"], ["Cache directory", data.cacheDirectory],
            ["Configurations", data.storage.configurationDirectory], ["Encryption key", data.encryptionKeySource],
            ["Updates", "Download and review a new release, back up storage, then restart the server."]
        ]) {
            const row = element("div"); row.append(element("dt", "", label), element("dd", "", value)); details.append(row);
        }
        byId("adminEvents").replaceChildren(...data.events.map(event => element("li", "", `${new Date(event.time).toLocaleString()} — ${event.message}`)));
        if (!data.events.length) byId("adminEvents").append(element("li", "", "No admin activity yet."));
    }
    async function loadDashboard() {
        const data = await request("settings");
        renderSettings(data);
        activateAdminNavigation();
        await refreshStatus();
        byId("authPanel").classList.add("hidden");
        byId("dashboard").classList.remove("hidden");
        byId("logout").classList.remove("hidden");
    }
    async function loadSession() {
        const data = await request("session");
        byId("dashboard").classList.add("hidden");
        byId("logout").classList.add("hidden");
        if (data.authenticated) { await loadDashboard(); message("Server administration is ready."); return; }
        mode = data.setupRequired ? "setup" : oneTimeCode ? "reset" : "login";
        const choosing = mode !== "login";
        byId("authPanel").classList.remove("hidden");
        byId("authTitle").textContent = mode === "setup" ? "Create your admin password" : mode === "reset" ? "Choose a new admin password" : "Admin sign-in";
        byId("authHelp").textContent = choosing ? "Use at least 12 characters. This password protects server administration." : "Enter the server owner's admin password.";
        byId("adminPassword").autocomplete = choosing ? "new-password" : "current-password";
        byId("confirmPasswordField").classList.toggle("hidden", !choosing);
        byId("confirmPassword").required = choosing;
        byId("authButton").textContent = mode === "setup" ? "Create admin account" : mode === "reset" ? "Save new password" : "Sign in";
        const setupBlocked = mode === "setup" && !data.setupAllowed && !oneTimeCode;
        byId("authButton").disabled = setupBlocked;
        message(setupBlocked
            ? "Open the one-time setup link from the server log, or run npm run admin:reset on the server for a new link."
            : mode === "setup" ? "Choose the admin password for this server."
            : mode === "reset" ? "This one-time link lets you replace the admin password."
            : "Sign in to manage this server.");
    }
    async function busy(button, action) {
        button.disabled = true;
        try { await action(); } catch (error) { message(error.message, "error"); }
        finally { button.disabled = false; }
    }
    byId("authForm").addEventListener("submit", event => {
        event.preventDefault();
        busy(byId("authButton"), async () => {
            if (mode !== "login" && byId("adminPassword").value !== byId("confirmPassword").value) throw new Error("The passwords do not match.");
            const body = { password: byId("adminPassword").value };
            if (mode !== "login" && oneTimeCode) body.code = oneTimeCode;
            await request(mode, "POST", body);
            oneTimeCode = "";
            byId("authForm").reset(); await loadDashboard(); message(mode === "reset" ? "New password saved. You are signed in." : "Signed in. Your server is ready to configure.", "success");
        });
    });
    byId("logout").addEventListener("click", () => busy(byId("logout"), async () => { await request("logout", "POST", {}); controls.clear(); byId("settingsSections").replaceChildren(); byId("passwordForm").reset(); await loadSession(); }));
    byId("serverSettingsForm").addEventListener("submit", event => {
        event.preventDefault();
        busy(byId("saveSettings"), async () => {
            const settings = {};
            for (const [key, { item, input, locked }] of controls) {
                if (locked) continue;
                if (item.type === "secret") {
                    const value = input.value.trim();
                    const savedValue = String(settingsData.settings[key] ?? "");
                    if (value !== savedValue) settings[key] = value;
                    continue;
                }
                const value = item.type === "boolean" ? input.checked : item.type === "number" ? Number(input.value) : item.type === "models" ? input.value.split(",").map(s => s.trim()).filter(Boolean) : input.value.trim();
                if (JSON.stringify(value) !== JSON.stringify(settingsData.settings[key])) settings[key] = value;
            }
            const saved = await request("settings", "PUT", { settings });
            renderSettings({ ...saved, languages: settingsData.languages });
            await refreshStatus();
         message(saved.restartRequired ? "Settings saved. Restart SyncLingo to apply the marked hosting changes." : "Settings saved and applied immediately.", "success");
        });
    });
    byId("refreshStatus").addEventListener("click", () => busy(byId("refreshStatus"), async () => { await refreshStatus(); message("Server health refreshed.", "success"); }));
    byId("testProviders").addEventListener("click", () => busy(byId("testProviders"), async () => {
        const data = await request("provider-test", "POST", {});
        byId("providerResults").textContent = data.results.map(item => `${item.name}: ${item.ok ? "reachable" : "failed"} (${item.message})`).join(" · ");
         message("OpenSubtitles connection check finished using the active server settings."); await refreshStatus();
    }));
    byId("cleanup").addEventListener("click", () => busy(byId("cleanup"), async () => {
        if (!byId("confirmCleanup").checked) throw new Error("Confirm retention cleanup before continuing.");
        const data = await request("maintenance", "POST", { confirm: "cleanup" });
        byId("confirmCleanup").checked = false;
        message(`Removed ${data.expiredConfigurations} expired configurations and ${data.removedFiles} cached translation files. These removals cannot be undone without a backup.`, "success"); await refreshStatus();
    }));
    byId("clearIncomplete").addEventListener("click", () => busy(byId("clearIncomplete"), async () => {
        if (!byId("confirmIncompleteCleanup").checked) throw new Error("Confirm incomplete translation cleanup first.");
        const data = await request("clear-incomplete", "POST", { confirm: "clear-incomplete" });
        byId("confirmIncompleteCleanup").checked = false;
        message(`Removed ${data.removedFiles} incomplete translation progress file(s).`, "success"); await refreshStatus();
    }));
    byId("downloadBackup").addEventListener("click", () => busy(byId("downloadBackup"), async () => {
        const response = await fetch("/admin/api/backup", { credentials: "same-origin" });
        if (!response.ok) throw new Error((await response.json()).error);
        const url = URL.createObjectURL(await response.blob()), link = element("a");
        link.href = url; link.download = "synclingo-configurations.enc.json"; document.body.append(link); link.click(); link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        message("Encrypted backup downloaded. Keep the server encryption key backed up separately.", "success"); await refreshStatus();
    }));
    byId("restoreBackup").addEventListener("click", () => busy(byId("restoreBackup"), async () => {
        const file = byId("backupFile").files[0];
        if (!file || !byId("confirmRestore").checked) throw new Error("Choose a backup and confirm restoring configurations.");
        if (file.size > 15 * 1024 * 1024) throw new Error("Use a filesystem restore for backups larger than 15 MB.");
        const data = await request("restore", "POST", { backup: JSON.parse(await file.text()), confirm: "restore" });
        byId("confirmRestore").checked = false; byId("backupFile").value = "";
        message(`Restored ${data.imported} configurations. Kept ${data.skipped} existing configurations.`, "success"); await refreshStatus();
    }));
    byId("passwordForm").addEventListener("submit", event => {
        event.preventDefault();
        busy(byId("changePassword"), async () => {
            if (byId("newPassword").value !== byId("newPasswordConfirm").value) throw new Error("The new passwords do not match.");
            await request("password", "POST", { currentPassword: byId("currentPassword").value, newPassword: byId("newPassword").value });
            byId("passwordForm").reset(); message("Admin password changed. Other sessions have been signed out.", "success"); await refreshStatus();
        });
    });
    loadSession().catch(error => message(error.message, "error"));
})();
