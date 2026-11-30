/*  "Try to force debug mode": asks the adapter to restart in D-Input/Debug, the mode this page talks
 *  to, without the controller combo. The page writes the firmware's mode request (v1.6.1 and later,
 *  Firmware/RP2040/src/USBDevice/HostCommand.h) into a HID report the current mode already has, with
 *  WebHID: Chrome or Edge, on Windows, macOS, Linux and ChromeOS. It reaches the modes that show up
 *  as a HID gamepad (STEAM / DualSense, PS4, Switch Pro, PS3) and Mouse + Keyboard; not XInput or
 *  Original Xbox (not HID devices). On Linux the browser needs the udev rule from the firmware's
 *  Tools/hybrid folder to open the adapter.
 *
 *  The request is 8 bytes anywhere in the report: 'O' 'G' 'X' 'M', 0xD7, the mode, the mode's
 *  complement, 'G'. It goes at the end of the report: if a real controller is picked by mistake,
 *  the end of its report holds reserved bytes or a light colour, not the rumble. */

export const DEBUG_MODE = 6;
export const SIGNATURE_LENGTH = 8;
// The USB vendors the adapter's modes show (as Tools/hybrid/ogxm_hybrid.py MODE_VIDS).
export const ADAPTER_VENDORS = Object.freeze([0x045e, 0x054c, 0x057e, 0x0f0d, 0x1209, 0x28de, 0x3537, 0xcafe]);
const DEBUG_VENDOR = 0xcafe;
const DISCONNECT_WAIT_MS = 5000;  // the adapter restarts within a second or two of the request
const SETTLE_MS = 4000;           // ...and must not come back in the same mode

export function signature(mode = DEBUG_MODE) {
    return Uint8Array.of(0x4f, 0x47, 0x58, 0x4d, 0xd7, mode, mode ^ 0xff, 0x47);
}

function reportBytes(report) {
    const bits = (report.items || []).reduce((sum, item) => sum + (item.reportSize || 0) * (item.reportCount || 0), 0);
    return Math.ceil(bits / 8);
}

/*  The report to write: an output report long enough for the request, else a feature report.
 *  `collections` as WebHID's HIDDevice.collections. Returns {kind, reportId, length} or null. */
export function pickReport(collections) {
    const found = { output: [], feature: [] };
    const walk = (list) => {
        for (const c of list || []) {
            for (const kind of ["output", "feature"]) {
                for (const r of c[`${kind}Reports`] || []) {
                    const length = reportBytes(r);
                    if (length >= SIGNATURE_LENGTH) found[kind].push({ kind, reportId: r.reportId || 0, length });
                }
            }
            walk(c.children);
        }
    };
    walk(collections);
    const byLength = (a, b) => a.length - b.length;
    return found.output.sort(byLength)[0] || found.feature.sort(byLength)[0] || null;
}

/*  The report's data (without the report ID): zeros, the request at the end. */
export function reportData(length, mode = DEBUG_MODE) {
    const data = new Uint8Array(length);
    data.set(signature(mode), length - SIGNATURE_LENGTH);
    return data;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/*  Waits until `device` leaves (true) or `ms` pass (false). */
function waitForDisconnect(hid, device, ms) {
    return new Promise((resolve) => {
        const done = (value) => {
            hid.removeEventListener("disconnect", onDisconnect);
            clearTimeout(timer);
            resolve(value);
        };
        const onDisconnect = (event) => { if (event.device === device) done(true); };
        const timer = setTimeout(() => done(false), ms);
        hid.addEventListener("disconnect", onDisconnect);
    });
}

/*  Whether a device with this VID / PID is back (the adapter restarted in the same mode). */
async function sameModeBack(hid, vendorId, productId) {
    const devices = await hid.getDevices();
    return devices.some((d) => d.vendorId === vendorId && d.productId === productId);
}

/*  Runs the whole attempt. Result: {result, detail}:
 *    "unsupported"  no WebHID in this browser
 *    "cancelled"    the chooser was closed
 *    "already"      the picked device is the adapter in D-Input/Debug already
 *    "no-report"    the picked device has no report that can carry the request
 *    "open-failed"  the browser could not open it (on Linux: the udev rule)
 *    "changed"      the adapter left and did not come back in the same mode: it is restarting in Debug
 *    "no-change"    it stayed: an older firmware, a real controller, or a mode that ignores HID reports */
export async function tryForceDebug({ hid = globalThis.navigator && globalThis.navigator.hid,
                                      disconnectWaitMs = DISCONNECT_WAIT_MS, settleMs = SETTLE_MS } = {}) {
    if (!hid) return { result: "unsupported" };
    let devices;
    try {
        devices = await hid.requestDevice({ filters: ADAPTER_VENDORS.map((vendorId) => ({ vendorId })) });
    } catch (error) {
        return { result: "cancelled", detail: error && error.message };
    }
    // Chrome gives one HIDDevice per USB interface of the picked device (Mouse + Keyboard: the
    // mouse and the media keys; Chrome hides the keyboard): use the one with a report that fits.
    const picked = (devices || []).filter(Boolean);
    if (!picked.length) return { result: "cancelled" };
    if (picked.some((d) => d.vendorId === DEBUG_VENDOR)) return { result: "already" };

    let device = null;
    let report = null;
    for (const candidate of picked) {
        report = pickReport(candidate.collections);
        if (report) { device = candidate; break; }
    }
    if (!device) return { result: "no-report" };

    try {
        if (!device.opened) await device.open();
    } catch (error) {
        return { result: "open-failed", detail: error && error.message };
    }
    const { vendorId, productId } = device;
    const gone = waitForDisconnect(hid, device, disconnectWaitMs);
    try {
        const data = reportData(report.length);
        if (report.kind === "output") await device.sendReport(report.reportId, data);
        else await device.sendFeatureReport(report.reportId, data);
    } catch (error) {
        // The adapter may restart before the write is acknowledged: the disconnect tells.
        if (!(await gone)) return { result: "no-change", detail: error && error.message };
        await sleep(settleMs);
        return (await sameModeBack(hid, vendorId, productId)) ? { result: "no-change" } : { result: "changed" };
    }
    if (!(await gone)) {
        try { await device.close(); } catch (_) { /* already closed */ }
        return { result: "no-change" };
    }
    await sleep(settleMs);
    return (await sameModeBack(hid, vendorId, productId)) ? { result: "no-change" } : { result: "changed" };
}

/*  The text shown under the button for each result. */
export function describeResult({ result, detail }) {
    switch (result) {
        case "unsupported":
            return { ok: false, text: "This browser has no WebHID: use Chrome or Edge on a computer, or hold Start + D-pad Left on the controller for 3 seconds." };
        case "cancelled":
            return null;
        case "already":
            return { ok: true, text: "The adapter is already in D-Input/Debug mode: click Connect via USB." };
        case "no-report":
        case "no-change":
            return { ok: false, text: "Didn't work: the adapter did not change mode. It needs firmware v1.6.1 or later, and the XInput, Original Xbox and console-only modes can't take the request. Hold Start + D-pad Left on the controller for 3 seconds instead." };
        case "open-failed":
            return { ok: false, text: `Didn't work: the browser could not open the adapter${detail ? ` (${detail})` : ""}. On Linux, install the udev rule from the firmware's Tools/hybrid folder (60-ogxm-adapter.rules), then plug the adapter in again.` };
        case "changed":
            return { ok: true, text: "The adapter is restarting in D-Input/Debug mode. Wait a few seconds, then click Connect via USB." };
        default:
            return { ok: false, text: "Didn't work." };
    }
}
