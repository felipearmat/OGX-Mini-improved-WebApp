import { UserSettings } from "./modules/userSettings.js";
import { USB } from './modules/com/usbSerial.js';
import { BT } from './modules/com/bluetooth.js';
import { ConnectError } from './modules/connectError.js';
import { tryForceDebug, describeResult } from './modules/com/forceDebug.js';

document.addEventListener("DOMContentLoaded", () => {
    ConnectError.showPending();  // why the last connection failed, if it did

    document.getElementById('connectUsb').addEventListener('click', async () => {
        await USB.connect();
    });

    document.getElementById('connectBt').addEventListener('click', async () => {
        await BT.connect();
    });

    const forceButton = document.getElementById('forceDebug');
    const forceStatus = document.getElementById('forceDebugStatus');
    forceButton.addEventListener('click', async () => {
        forceButton.disabled = true;
        forceStatus.className = "forceDebugStatus";
        forceStatus.textContent = "Asking the adapter... (up to 10 seconds)";
        try {
            const shown = describeResult(await tryForceDebug());
            if (!shown) {
                forceStatus.className = "forceDebugStatus hidden";
                forceStatus.textContent = "";
            } else {
                forceStatus.className = `forceDebugStatus ${shown.ok ? "ok" : "error"}`;
                forceStatus.textContent = `${shown.ok ? "✔" : "⚠️"} ${shown.text}`;
            }
        } finally {
            forceButton.disabled = false;
        }
    });
});
