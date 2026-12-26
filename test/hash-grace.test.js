const test = require("node:test");
const assert = require("node:assert/strict");
const { createHashGrace } = require("../hash-grace");

test("no hash allows fallback when the original stream deadline expires", async () => {
    const grace = createHashGrace(Date.now() - 15000);
    assert.equal(await grace.wait(15000), null);
});

test("a pending grace timer expires without needing another Stremio request", async () => {
    const grace = createHashGrace();
    assert.equal(await grace.wait(10), null);
});

test("zero grace allows immediate filename fallback", async () => {
    assert.equal(await createHashGrace().wait(0), null);
});

test("a hash arriving during grace shares one completed selection with waiting requests", async () => {
    const grace = createHashGrace(Date.now() - 1000);
    const first = grace.wait(1000);
    const duplicate = grace.wait(1000);
    let finishHash;
    let selections = 0;
    const expected = { subtitles: [{ id: "hash-selected-source" }] };
    const hash = grace.startHashRequest(() => {
        selections++;
        return new Promise(resolve => { finishHash = resolve; });
    });
    await Promise.resolve();
    finishHash(expected);
    assert.equal(await hash, expected);
    assert.equal(await first, expected);
    assert.equal(await duplicate, expected);
    assert.equal(selections, 1);
    assert.ok(grace.hashArrivalElapsedMs() >= 1000);
});

test("hash arrival timing is unavailable before a hash request and stable afterward", async () => {
    const grace = createHashGrace();
    assert.equal(grace.hashArrivalElapsedMs(), null);
    await grace.startHashRequest(async () => ({ subtitles: [] }));
    const elapsed = grace.hashArrivalElapsedMs();
    assert.equal(typeof elapsed, "number");
    assert.ok(elapsed >= 0);
});

test("hash received during search takes priority even when grace has expired", async () => {
    const grace = createHashGrace(Date.now() - 15000);
    const expected = { subtitles: [{ id: "hash" }] };
    grace.startHashRequest(async () => expected);
    assert.equal(await grace.wait(15000), expected);
});

test("switching streams cancels a pending grace timer", async () => {
    const grace = createHashGrace();
    const waiting = grace.wait(1000);
    grace.cancel();
    await assert.rejects(waiting, { code: "BACKGROUND_CANCELLED" });
});

test("switching streams also cancels waiting for a hash request to finish", async () => {
    const grace = createHashGrace();
    grace.startHashRequest(() => new Promise(() => {}));
    const waiting = grace.wait(1000);
    grace.cancel();
    await assert.rejects(waiting, { code: "BACKGROUND_CANCELLED" });
});

test("unsuccessful hash search returns an empty response for filename fallback", async () => {
    const grace = createHashGrace();
    grace.startHashRequest(async () => ({ subtitles: [] }));
    assert.deepEqual(await grace.wait(1000), { subtitles: [] });
});
