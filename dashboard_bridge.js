import fs from "fs";

const COMMAND_QUEUE = "./command_queue.txt";
const STATUS_FILE = "./bot_status.txt";
const PROGRESS_FILE = "./broadcast_progress.json";

let broadcasting = false;
let stopBroadcastFlag = false;
let bridgeInterval = null;
let broadcastState = {
    active: false,
    sent: 0,
    total: 0,
    failed: 0,
    status: "idle",
    message: "",
    target: "all",
    updatedAt: null
};

function delay(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function saveProgress() {
    try {
        fs.writeFileSync(PROGRESS_FILE, JSON.stringify({
            sent: broadcastState.sent,
            total: broadcastState.total,
            failed: broadcastState.failed,
            active: broadcastState.active,
            status: broadcastState.status,
            target: broadcastState.target,
            updatedAt: broadcastState.updatedAt
        }, null, 2));
    } catch {
        // ignore write errors
    }
}

export function getBroadcastState() {
    if (!broadcasting && broadcastState.status === "idle" && fs.existsSync(PROGRESS_FILE)) {
        try {
            const saved = JSON.parse(fs.readFileSync(PROGRESS_FILE, "utf8") || "{}");
            return {
                active: false,
                sent: Number(saved.sent) || 0,
                total: Number(saved.total) || 0,
                failed: Number(saved.failed) || 0,
                status: saved.status || "idle",
                message: saved.message || "",
                target: saved.target || "all",
                updatedAt: saved.updatedAt || null
            };
        } catch {
            // ignore corrupt file
        }
    }
    return { ...broadcastState };
}

export function requestStopBroadcast() {
    if (!broadcasting) {
        return { ok: false, message: "Tidak ada broadcast yang sedang berjalan." };
    }
    stopBroadcastFlag = true;
    console.log("⛔ Permintaan hentikan broadcast diterima");
    return { ok: true, message: "Permintaan penghentian broadcast dikirim." };
}

export async function runBroadcast({ getSock, message, groupId = null }) {
    if (broadcasting) {
        return { ok: false, error: "Broadcast lain masih berjalan. Tunggu atau hentikan terlebih dahulu." };
    }

    const cleanMessage = String(message || "").trim();
    if (!cleanMessage) {
        return { ok: false, error: "Pesan broadcast tidak boleh kosong." };
    }

    const sock = getSock();
    if (!sock || !sock.user) {
        return { ok: false, error: "WhatsApp belum terhubung. Scan QR terlebih dahulu." };
    }

    let targets = [];
    if (groupId) {
        const cleanGid = String(groupId).trim();
        targets = [cleanGid.endsWith("@g.us") ? cleanGid : `${cleanGid}@g.us`];
    } else {
        try {
            const groups = await sock.groupFetchAllParticipating();
            targets = Object.keys(groups || {}).filter((id) => id.endsWith("@g.us"));
        } catch (err) {
            return { ok: false, error: "Gagal mengambil daftar grup: " + (err.message || err) };
        }
    }

    if (targets.length === 0) {
        return { ok: false, error: "Tidak ada grup tujuan ditemukan." };
    }

    broadcasting = true;
    stopBroadcastFlag = false;
    broadcastState = {
        active: true,
        sent: 0,
        total: targets.length,
        failed: 0,
        status: "running",
        message: cleanMessage.slice(0, 120),
        target: groupId ? groupId : "all",
        updatedAt: new Date().toISOString()
    };
    saveProgress();

    // Run asynchronously so HTTP request returns immediately
    (async () => {
        for (const gid of targets) {
            if (stopBroadcastFlag) {
                broadcastState.status = "stopped";
                console.log("⛔ Broadcast dihentikan admin");
                break;
            }
            const currentSock = getSock();
            if (!currentSock || !currentSock.user) {
                broadcastState.status = "error";
                break;
            }
            try {
                await currentSock.sendMessage(gid, { text: cleanMessage });
                broadcastState.sent += 1;
                console.log(`📢 Broadcast terkirim ${broadcastState.sent}/${broadcastState.total} -> ${gid}`);
            } catch (err) {
                broadcastState.failed += 1;
                console.log(`❌ Gagal broadcast ke ${gid}:`, err.message);
            }
            broadcastState.updatedAt = new Date().toISOString();
            saveProgress();
            if (targets.length > 1) await delay(2500);
        }

        if (broadcastState.status === "running") {
            broadcastState.status = "completed";
        }
        broadcastState.active = false;
        broadcastState.updatedAt = new Date().toISOString();
        saveProgress();
        broadcasting = false;
        stopBroadcastFlag = false;
        console.log("✅ Proses broadcast selesai:", broadcastState.status);
    })();

    return { ok: true, total: targets.length, target: broadcastState.target };
}

export function startDashboardBridge({
    getSock,
    onStartBot,
    onStopBot,
    ownerNumber = ""
} = {}) {
    if (bridgeInterval) {
        return;
    }

    console.log("✅ Dashboard Bridge aktif (interval 2 detik)");

    if (!fs.existsSync(COMMAND_QUEUE)) fs.writeFileSync(COMMAND_QUEUE, "");
    if (!fs.existsSync(STATUS_FILE)) fs.writeFileSync(STATUS_FILE, "OFFLINE");

    bridgeInterval = setInterval(async () => {
        try {
            if (!fs.existsSync(COMMAND_QUEUE)) return;
            const raw = fs.readFileSync(COMMAND_QUEUE, "utf8").trim();
            if (!raw) return;

            // Atomically clear queue before processing
            fs.writeFileSync(COMMAND_QUEUE, "");
            const commands = raw.split(/\r?\n/).map((c) => c.trim()).filter(Boolean);

            for (const cmd of commands) {
                console.log("[DASHBOARD CMD]", cmd);

                if (cmd === "!startbot") {
                    if (typeof onStartBot === "function") await onStartBot();
                    continue;
                }

                if (cmd === "!stopbot") {
                    requestStopBroadcast();
                    if (typeof onStopBot === "function") onStopBot();
                    continue;
                }

                if (cmd === "!stopbroadcast") {
                    requestStopBroadcast();
                    continue;
                }

                if (cmd.startsWith("!broadcast|")) {
                    const msgText = cmd.slice("!broadcast|".length).trim();
                    const result = await runBroadcast({ getSock, message: msgText });
                    if (!result.ok) console.warn("⚠️ Broadcast gagal:", result.error);
                    continue;
                }

                if (cmd.startsWith("!broadcastgroup|")) {
                    const firstPipe = cmd.indexOf("|");
                    const secondPipe = cmd.indexOf("|", firstPipe + 1);
                    if (secondPipe > firstPipe) {
                        const gid = cmd.slice(firstPipe + 1, secondPipe).trim();
                        const msgText = cmd.slice(secondPipe + 1).trim();
                        const result = await runBroadcast({ getSock, message: msgText, groupId: gid });
                        if (!result.ok) console.warn("⚠️ Broadcast grup gagal:", result.error);
                    }
                    continue;
                }

                const sock = typeof getSock === "function" ? getSock() : null;
                if (sock?.user && ownerNumber) {
                    await sock.sendMessage(ownerNumber + "@s.whatsapp.net", { text: cmd }).catch(() => {});
                }
            }
        } catch (err) {
            console.error("Bridge error:", err.message);
        }
    }, 2000);
}
