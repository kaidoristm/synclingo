// One coordinator per active stream. The deadline starts when Stremio first
// requests the stream, so provider searches count toward the grace period.
function createHashGrace(startedAt = Date.now()) {
    let announceHash;
    let announceCancellation;
    const hashArrived = new Promise(resolve => { announceHash = resolve; });
    const cancelled = new Promise(resolve => { announceCancellation = resolve; });
    let hashResponse = null;
    let hashArrivedAt = null;
    let isCancelled = false;

    function cancellationError() {
        const error = new Error("Subtitle request cancelled because the active stream changed.");
        error.code = "BACKGROUND_CANCELLED";
        return error;
    }

    return {
        startHashRequest(work) {
            // Register before searching: waiting no-hash requests must not
            // start Gemini while the hash-aware selection is still running.
            let resolveResponse;
            let rejectResponse;
            hashResponse = new Promise((resolve, reject) => {
                resolveResponse = resolve;
                rejectResponse = reject;
            });
            hashResponse.catch(() => {});
            hashArrivedAt = Date.now();
            announceHash("hash");
            // Enter the handler synchronously so its stream generation is
            // captured before another incoming stream can change it.
            try {
                Promise.resolve(work()).then(resolveResponse, rejectResponse);
            } catch (error) {
                rejectResponse(error);
            }
            return hashResponse;
        },
        hashArrivalElapsedMs() {
            return hashArrivedAt === null ? null : Math.max(0, hashArrivedAt - startedAt);
        },
        cancel() {
            isCancelled = true;
            announceCancellation("cancelled");
        },
        async wait(graceMs) {
            if (isCancelled) throw cancellationError();
            const remainingMs = Math.max(0, startedAt + graceMs - Date.now());
            let timer;
            try {
                const outcome = hashResponse ? "hash" : await Promise.race([
                    hashArrived,
                    cancelled,
                    new Promise(resolve => {
                        timer = setTimeout(() => resolve("expired"), remainingMs);
                    })
                ]);
                if (outcome === "cancelled" || isCancelled) throw cancellationError();
                if (outcome !== "hash") return null;

                // Share the hash request's finished subtitle response, not just
                // its translation, avoiding stale first-stage selection output.
                const response = await Promise.race([hashResponse, cancelled]);
                if (response === "cancelled" || isCancelled) throw cancellationError();
                return response;
            } finally {
                clearTimeout(timer);
            }
        }
    };
}

module.exports = { createHashGrace };
