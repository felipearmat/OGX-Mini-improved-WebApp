import { test } from "node:test";
import assert from "node:assert/strict";

import { signature, pickReport, reportData, tryForceDebug, describeResult, SIGNATURE_LENGTH, DEBUG_MODE }
    from "../modules/com/forceDebug.js";

const report = (reportId, bytes) => ({ reportId, items: [{ reportSize: 8, reportCount: bytes }] });

test("the request is the firmware's 8 bytes", () => {
    assert.deepEqual([...signature()], [0x4f, 0x47, 0x58, 0x4d, 0xd7, 6, 0xf9, 0x47]);
    assert.equal(signature().length, SIGNATURE_LENGTH);
});

test("an output report long enough is picked first, else a feature report", () => {
    // DualSense (STEAM mode): output 0x02, 47 bytes; feature reports too.
    const dualsense = [{ outputReports: [report(2, 47)], featureReports: [report(5, 40), report(32, 63)] }];
    assert.deepEqual(pickReport(dualsense), { kind: "output", reportId: 2, length: 47 });
    // Mouse + Keyboard: only the media interface's 8-byte feature report.
    const media = [{ outputReports: [], featureReports: [report(0, 8)] }];
    assert.deepEqual(pickReport(media), { kind: "feature", reportId: 0, length: 8 });
    // GameCube adapter for Wii U: its output reports are too short.
    assert.equal(pickReport([{ outputReports: [report(17, 5), report(19, 1)] }]), null);
    // Nested collections count.
    assert.deepEqual(pickReport([{ children: [{ outputReports: [report(1, 63)] }] }]),
        { kind: "output", reportId: 1, length: 63 });
});

test("the request goes at the end of the report", () => {
    const data = reportData(31);  // PS4 output 0x05
    assert.equal(data.length, 31);
    assert.ok(data.slice(0, 23).every((b) => b === 0), "the rumble bytes stay 0");
    assert.deepEqual([...data.slice(23)], [...signature(DEBUG_MODE)]);
});

class FakeHid extends EventTarget {
    constructor(device, { leaves = true, comesBack = false } = {}) {
        super();
        this.device = device;
        this.leaves = leaves;
        this.comesBack = comesBack;
        this.sent = [];
    }
    async requestDevice() { return this.device ? [...(this.others || []), this.device] : []; }
    async getDevices() { return this.comesBack ? [{ vendorId: this.device.vendorId, productId: this.device.productId }] : []; }
}

const fakeDevice = (hid, { vendorId = 0x054c, productId = 0x0ce6, collections, openFails = false } = {}) => ({
    vendorId, productId, opened: false,
    collections: collections || [{ outputReports: [report(2, 47)] }],
    async open() { if (openFails) throw new Error("Failed to open the device."); this.opened = true; },
    async close() { this.opened = false; },
    async sendReport(id, data) {
        hid.sent.push({ kind: "output", id, data });
        if (hid.leaves) setTimeout(() => {
            const e = new Event("disconnect");
            e.device = this;
            hid.dispatchEvent(e);
        }, 5);
    },
    async sendFeatureReport(id, data) { hid.sent.push({ kind: "feature", id, data }); },
});

const quick = { disconnectWaitMs: 100, settleMs: 10 };

test("the adapter leaves and does not come back in the same mode: changed", async () => {
    const hid = new FakeHid(null);
    hid.device = fakeDevice(hid);
    const out = await tryForceDebug({ hid, ...quick });
    assert.equal(out.result, "changed");
    assert.equal(hid.sent.length, 1);
    assert.equal(hid.sent[0].id, 2);
    assert.deepEqual([...hid.sent[0].data.slice(-8)], [...signature()]);
});

test("Mouse + Keyboard: the interface with the feature report is used, not the first one", async () => {
    const hid = new FakeHid(null);
    hid.others = [fakeDevice(hid, { vendorId: 0x1209, productId: 0x0001, collections: [{ inputReports: [report(0, 5)] }] })];
    hid.device = fakeDevice(hid, { vendorId: 0x1209, productId: 0x0001, collections: [{ featureReports: [report(0, 8)] }] });
    hid.device.sendFeatureReport = async function (id, data) {
        hid.sent.push({ kind: "feature", id, data });
        setTimeout(() => { const e = new Event("disconnect"); e.device = this; hid.dispatchEvent(e); }, 5);
    };
    const out = await tryForceDebug({ hid, ...quick });
    assert.equal(out.result, "changed");
    assert.equal(hid.sent.length, 1);
    assert.equal(hid.sent[0].kind, "feature");
    assert.deepEqual([...hid.sent[0].data], [...signature()]);
});

test("nothing happens, or it comes back in the same mode: no change", async () => {
    let hid = new FakeHid(null, { leaves: false });
    hid.device = fakeDevice(hid);
    assert.equal((await tryForceDebug({ hid, ...quick })).result, "no-change");
    hid = new FakeHid(null, { comesBack: true });
    hid.device = fakeDevice(hid);
    assert.equal((await tryForceDebug({ hid, ...quick })).result, "no-change");
});

test("the other cases", async () => {
    assert.equal((await tryForceDebug({ hid: undefined })).result, "unsupported");
    assert.equal((await tryForceDebug({ hid: new FakeHid(null) })).result, "cancelled");
    let hid = new FakeHid(null);
    hid.device = fakeDevice(hid, { vendorId: 0xcafe, productId: 0x4010 });
    assert.equal((await tryForceDebug({ hid, ...quick })).result, "already");
    hid = new FakeHid(null);
    hid.device = fakeDevice(hid, { collections: [{ outputReports: [report(17, 5)] }] });
    assert.equal((await tryForceDebug({ hid, ...quick })).result, "no-report");
    hid = new FakeHid(null);
    hid.device = fakeDevice(hid, { openFails: true });
    assert.equal((await tryForceDebug({ hid, ...quick })).result, "open-failed");
    assert.equal(hid.sent.length, 0);
});

test("every result has its text, and a closed chooser shows nothing", () => {
    assert.equal(describeResult({ result: "cancelled" }), null);
    for (const result of ["unsupported", "already", "no-report", "open-failed", "changed", "no-change"]) {
        const shown = describeResult({ result });
        assert.ok(shown && shown.text.length > 10, result);
    }
    assert.match(describeResult({ result: "no-change" }).text, /^Didn't work/);
    assert.equal(describeResult({ result: "changed" }).ok, true);
});
