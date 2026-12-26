(() => {
    "use strict";

    const parameters = new URLSearchParams(window.location.hash.slice(1));
    const token = parameters.get("config");
    if (!/^[A-Za-z0-9_-]{32}$/.test(token || "")) return;

    const returnUrl = `/configure?config=${encodeURIComponent(token)}`;
    document.querySelectorAll("[data-configuration-back]")
        .forEach(link => { link.href = returnUrl; });
})();
