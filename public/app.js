(() => {
    "use strict";

    const form = document.getElementById("configurationForm");
    const createButton = document.getElementById("createAddon");
    const formError = document.getElementById("formError");
    const installResult = document.getElementById("installResult");
    const toast = document.getElementById("toast");
    let options = null;
    let activeConfigurationToken = null;

    const value = id => document.getElementById(id).value.trim();
    const checked = id => document.getElementById(id).checked;
    const numberValue = id => Number(document.getElementById(id).value);

    function showToast(message) {
        toast.textContent = message;
        toast.classList.add("show");
        window.setTimeout(() => toast.classList.remove("show"), 2200);
    }

    function showError(message) {
        formError.textContent = message;
        formError.classList.remove("hidden");
        installResult.classList.add("hidden");
    }

    function clearError() {
        formError.textContent = "";
        formError.classList.add("hidden");
    }

    async function jsonRequest(url, requestOptions = {}) {
        const response = await fetch(url, requestOptions);
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error || `Request failed with HTTP ${response.status}.`);
        return payload;
    }

    function populateTargetLanguages(languages) {
        const select = document.getElementById("targetLanguage");
        select.replaceChildren(...languages.map(language => {
            const option = document.createElement("option");
            option.value = language.code;
            option.textContent = language.name;
            return option;
        }));
    }

    function populateModels(models, selectedModels) {
        const selected = new Set(selectedModels);
        const list = document.getElementById("geminiModelList");
        list.replaceChildren(...models.map((model, index) => {
            const label = document.createElement("label");
            label.className = "model-choice";
            const order = document.createElement("span");
            order.className = "model-order";
            order.textContent = String(index + 1).padStart(2, "0");
            const input = document.createElement("input");
            input.type = "checkbox";
            input.name = "geminiModel";
            input.value = model;
            input.checked = selected.has(model);
            const text = document.createElement("span");
            text.textContent = model;
            label.append(order, input, text);
            return label;
        }));
    }

    function setInput(id, nextValue) {
        if (nextValue === undefined || nextValue === null) return;
        const element = document.getElementById(id);
        if (element) element.value = String(nextValue);
    }

    function setCheck(id, nextValue) {
        const element = document.getElementById(id);
        if (element && typeof nextValue === "boolean") element.checked = nextValue;
    }

    const providerKeys = [
        "openSubtitlesApiKey", "scsManifestToken", "wyzieApiKey",
        "subDlApiKey", "subSourceApiKey"
    ];
    const serverCredentialKeys = ["geminiApiKey", ...providerKeys];

    function useOwnKeyId(providerKey) {
        return `useOwn-${providerKey}`;
    }

    function providerValue(providerKey) {
        const useOwn = document.getElementById(useOwnKeyId(providerKey));
        if (options?.sharedProviders?.[providerKey] && useOwn && !useOwn.checked) return "";
        return value(providerKey);
    }

    function applyConfiguration(configuration) {
        if (!configuration) return;
        setInput("targetLanguage", configuration.targetLanguage);
        setInput("geminiApiKey", configuration.geminiApiKey);
        setInput("translationInstructions", configuration.translationInstructions);
        setInput("hashGracePeriodSeconds", configuration.hashGracePeriodSeconds);
        setInput("openSubtitlesApiKey", configuration.openSubtitlesApiKey);
        setInput("scsManifestToken", configuration.scsManifestToken);
        setInput("wyzieApiKey", configuration.wyzieApiKey);
        setInput("subDlApiKey", configuration.subDlApiKey);
        setInput("subSourceApiKey", configuration.subSourceApiKey);
        serverCredentialKeys.forEach(providerKey => setCheck(useOwnKeyId(providerKey), Boolean(value(providerKey))));
        setInput("translationTargetInputTokens", configuration.translationTargetInputTokens);
        setInput("translationMaxCuesPerBatch", configuration.translationMaxCuesPerBatch);
        setInput("timingFingerprintCandidateLimit", configuration.timingFingerprintCandidateLimit);
        setInput("timingFingerprintDownloadConcurrency", configuration.timingFingerprintDownloadConcurrency);
        setInput("optionalProviderTimeoutSeconds", configuration.optionalProviderTimeoutSeconds);
        setInput("subtitleDownloadTimeoutSeconds", configuration.subtitleDownloadTimeoutSeconds);
        setInput("geminiBatchTimeoutSeconds", configuration.geminiBatchTimeoutSeconds);
        setInput("geminiAllTimeoutSeconds", configuration.geminiAllTimeoutSeconds);
        setCheck("enableV3Plus", configuration.enableV3Plus);
        setCheck("allowUnconfirmedFallback", configuration.allowUnconfirmedFallback);
        setCheck("allowNoHashFallback", configuration.allowNoHashFallback);
        setCheck("preferEnglishSource", configuration.preferEnglishSource);
        setCheck("useSrtFormat", configuration.useSrtFormat);

        const modelSet = new Set(configuration.geminiModels || []);
        document.querySelectorAll("input[name=geminiModel]").forEach(input => {
            input.checked = modelSet.has(input.value);
        });
        updateSummary();
    }

    function selectedModels() {
        return [...document.querySelectorAll("input[name=geminiModel]:checked")]
            .map(input => input.value);
    }

    function collectConfiguration() {
        return {
            targetLanguage: value("targetLanguage"),
            geminiApiKey: providerValue("geminiApiKey"),
            geminiModels: selectedModels(),
            translationInstructions: value("translationInstructions"),
            hashGracePeriodSeconds: numberValue("hashGracePeriodSeconds"),
            openSubtitlesApiKey: providerValue("openSubtitlesApiKey"),
            scsManifestToken: providerValue("scsManifestToken"),
            wyzieApiKey: providerValue("wyzieApiKey"),
            subDlApiKey: providerValue("subDlApiKey"),
            subSourceApiKey: providerValue("subSourceApiKey"),
            enableV3Plus: checked("enableV3Plus"),
            allowUnconfirmedFallback: checked("allowUnconfirmedFallback"),
            allowNoHashFallback: checked("allowNoHashFallback"),
            preferEnglishSource: checked("preferEnglishSource"),
            useSrtFormat: checked("useSrtFormat"),
            translationTargetInputTokens: numberValue("translationTargetInputTokens"),
            translationMaxCuesPerBatch: numberValue("translationMaxCuesPerBatch"),
            timingFingerprintCandidateLimit: numberValue("timingFingerprintCandidateLimit"),
            timingFingerprintDownloadConcurrency: numberValue("timingFingerprintDownloadConcurrency"),
            optionalProviderTimeoutSeconds: numberValue("optionalProviderTimeoutSeconds"),
            subtitleDownloadTimeoutSeconds: numberValue("subtitleDownloadTimeoutSeconds"),
            geminiBatchTimeoutSeconds: numberValue("geminiBatchTimeoutSeconds"),
            geminiAllTimeoutSeconds: numberValue("geminiAllTimeoutSeconds")
        };
    }

    function updateProviderStates() {
        document.querySelectorAll("[data-key-state]").forEach(status => {
            const providerKey = status.dataset.keyState;
            const input = document.getElementById(providerKey);
            const useOwn = document.getElementById(useOwnKeyId(providerKey));
            const field = document.querySelector(`[data-key-field="${providerKey}"]`);
            const note = document.querySelector(`[data-server-note="${providerKey}"]`);
            const shared = Boolean(options?.sharedProviders?.[providerKey]);
            const usingOwn = shared && useOwn?.checked;
            if (note) note.classList.toggle("hidden", !shared);
            if (useOwn) {
                useOwn.closest(".provider-own-key-toggle")?.classList.toggle("hidden", !shared);
            }
            if (field) field.classList.toggle("hidden", shared && !usingOwn);
            if (input) input.placeholder = shared ? "Enter your key to override" : "Leave empty to skip";
            const configured = Boolean(input?.value.trim());
            if (input && providerKey === "geminiApiKey") {
                input.required = !shared || Boolean(usingOwn);
                input.placeholder = shared ? "Enter your key to override" : "Paste your API key";
            }
            status.textContent = shared && !usingOwn
                ? "Provided by server"
                : shared && usingOwn && !configured
                    ? "Enter your key"
                    : configured ? "Your key" : providerKey === "geminiApiKey" ? "Required" : "Optional";
            status.classList.toggle("configured", shared || configured);
        });
    }

    function updateSummary() {
        if (!options) return;
        const selectedTarget = options.targetLanguages.find(language => language.code === value("targetLanguage"));
        document.getElementById("summaryTarget").textContent = selectedTarget?.name || "Choose language";
        const optionalCount = providerKeys.filter(providerKey =>
            Boolean(options?.sharedProviders?.[providerKey]) || Boolean(value(providerKey))
        ).length + (checked("enableV3Plus") ? 1 : 0);
        document.getElementById("summaryProviders").textContent = `${1 + optionalCount} active`;
        const fallbackCount = [checked("allowNoHashFallback"), checked("allowUnconfirmedFallback")]
            .filter(Boolean).length;
        document.getElementById("summaryMatching").textContent =
            fallbackCount === 2 ? "Balanced" : (fallbackCount === 0 ? "Strict" : "Selective");
        updateProviderStates();
    }

    // The button passes its click event; loading the page passes nothing, so
    // first-time visitors do not see a "restored" message they never asked for.
    function applyDefaults(announce = false) {
        const defaults = options.defaults;
        setInput("targetLanguage", defaults.targetLanguage);
        setInput("translationInstructions", defaults.translationInstructions);
        [
            "hashGracePeriodSeconds", "translationTargetInputTokens", "translationMaxCuesPerBatch",
            "timingFingerprintCandidateLimit", "timingFingerprintDownloadConcurrency",
            "optionalProviderTimeoutSeconds", "subtitleDownloadTimeoutSeconds",
            "geminiBatchTimeoutSeconds", "geminiAllTimeoutSeconds"
        ].forEach(id => setInput(id, defaults[id]));
        [
            "enableV3Plus", "allowUnconfirmedFallback", "allowNoHashFallback",
            "preferEnglishSource"
        ]
            .forEach(id => setCheck(id, defaults[id]));
        setCheck("useSrtFormat", defaults.useSrtFormat);
        document.querySelectorAll("input[name=geminiModel]").forEach(input => {
            input.checked = defaults.geminiModels.includes(input.value);
        });
        updateSummary();
        if (announce) showToast("Recommended defaults restored");
    }

    function showInstallResult(install) {
        activeConfigurationToken = install.token;
        document.getElementById("manifestUrl").value = install.manifestUrl;
        document.getElementById("installButton").href = install.installUrl;
        document.getElementById("editConfigurationLink").href = install.configureUrl;
        installResult.classList.remove("hidden");
        installResult.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }

    function updatePrivacyLink() {
        const privacyLink = document.getElementById("privacyLink");
        if (!privacyLink) return;
        const token = new URL(window.location.href).searchParams.get("config");
        const validToken = /^[A-Za-z0-9_-]{32}$/.test(token || "");
        privacyLink.href = validToken
            ? `/privacy#config=${encodeURIComponent(token)}`
            : "/privacy";
    }

    async function initialize() {
        try {
            updatePrivacyLink();
            options = await jsonRequest("/api/options");
            document.getElementById("versionLabel").textContent = `v${options.version}`;
            populateTargetLanguages(options.targetLanguages);
            populateModels(options.geminiModels, options.defaults.geminiModels);
            applyDefaults();

            const parameters = new URL(window.location.href).searchParams;
            if (parameters.get("deleted") === "1") {
                showToast("Configuration deleted");
            }
            const token = parameters.get("config");
            if (token) {
                const saved = await jsonRequest(`/api/configurations/${encodeURIComponent(token)}`);
                applyConfiguration(saved.configuration);
                document.getElementById("editNotice").classList.remove("hidden");
                showInstallResult(saved.install);
            }
        } catch (error) {
            showError(`Could not load configuration: ${error.message}`);
        }
    }

    document.querySelectorAll(".reveal-button").forEach(button => {
        button.addEventListener("click", () => {
            const input = document.getElementById(button.dataset.reveal);
            const reveal = input.type === "password";
            input.type = reveal ? "text" : "password";
            button.textContent = reveal ? "Hide" : "Show";
        });
    });

    form.addEventListener("input", updateSummary);
    form.addEventListener("change", updateSummary);
    document.getElementById("resetDefaults").addEventListener("click", applyDefaults);
    document.getElementById("restoreTranslationInstructions").addEventListener("click", () => {
        setInput("translationInstructions", options.defaults.translationInstructions);
        showToast("Default translation instructions restored");
    });

    document.getElementById("testGemini").addEventListener("click", async () => {
        const feedback = document.getElementById("geminiTestResult");
        feedback.className = "inline-feedback";
        feedback.textContent = "Testing…";
        try {
            const model = selectedModels()[0] || options.geminiModels[0];
            const result = await jsonRequest("/api/test-gemini", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ apiKey: providerValue("geminiApiKey"), model })
            });
            feedback.classList.add("success");
            feedback.textContent = result.message;
        } catch (error) {
            feedback.classList.add("error");
            feedback.textContent = error.message;
        }
    });

    form.addEventListener("submit", async event => {
        event.preventDefault();
        clearError();
        if (createButton.disabled) return;
        try {
            const configuration = collectConfiguration();
            if (!configuration.geminiApiKey && !options?.sharedProviders?.geminiApiKey) {
                showError("A Gemini API key is required unless this server provides one.");
                document.getElementById("geminiApiKey").focus();
                return;
            }
            if (!configuration.geminiModels.length) {
                showError("Select at least one Gemini model.");
                return;
            }
            createButton.disabled = true;
            createButton.querySelector("span").textContent = "Saving…";
            const result = await jsonRequest("/api/configurations", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(configuration)
            });
            showInstallResult(result.install);
            window.history.replaceState({}, "", result.install.configureUrl);
            updatePrivacyLink();
            document.getElementById("editNotice").classList.remove("hidden");
            showToast("Configured addon created");
        } catch (error) {
            showError(error.message);
        } finally {
            createButton.disabled = false;
            createButton.querySelector("span").textContent = "Save";
        }
    });

    document.getElementById("copyManifest").addEventListener("click", async () => {
        const manifestUrl = document.getElementById("manifestUrl").value;
        try {
            await navigator.clipboard.writeText(manifestUrl);
            showToast("Manifest URL copied");
        } catch {
            document.getElementById("manifestUrl").select();
            document.execCommand("copy");
            showToast("Manifest URL copied");
        }
    });

    document.getElementById("deleteConfiguration").addEventListener("click", async event => {
        if (!activeConfigurationToken) return;
        const confirmed = window.confirm(
            "Delete this configuration? Its Stremio manifest will stop working immediately."
        );
        if (!confirmed) return;

        const button = event.currentTarget;
        button.disabled = true;
        button.textContent = "Deleting…";
        try {
            await jsonRequest(
                `/api/configurations/${encodeURIComponent(activeConfigurationToken)}`,
                { method: "DELETE" }
            );
            window.location.assign("/configure?deleted=1");
        } catch (error) {
            button.disabled = false;
            button.textContent = "Delete configuration";
            showError(error.message);
        }
    });

    const navLinks = [...document.querySelectorAll(".step-nav a")];
    const sections = navLinks.map(link => document.querySelector(link.getAttribute("href"))).filter(Boolean);
    if ("IntersectionObserver" in window) {
        const observer = new IntersectionObserver(entries => {
            const visible = entries.filter(entry => entry.isIntersecting)
                .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
            if (!visible) return;
            navLinks.forEach(link => link.classList.toggle("active", link.getAttribute("href") === `#${visible.target.id}`));
        }, { rootMargin: "-20% 0px -65%", threshold: [0, .25, .5] });
        sections.forEach(section => observer.observe(section));
    }

    initialize();
})();
