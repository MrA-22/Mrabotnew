import { makeWASocket, DisconnectReason, fetchLatestBaileysVersion } from "@whiskeysockets/baileys";
import pino from "pino";
import chalk from "chalk";
import figlet from "figlet";
import moment from "moment";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
    startDashboardBridge,
    runBroadcast,
    requestStopBroadcast,
    getBroadcastState
} from "./dashboard_bridge.js";
import messageHandler, { invalidateGroupCache } from "./handlers/messageHandler.js";
import { getGroupConfig, saveGroupConfig } from './moduls/config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const logStream = fs.createWriteStream("bot.log", { flags: "a" })
import antiStatusMention from './lib/AntiStatus.js'
const origLog = console.log
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import qrcode from "qrcode"; 
import axios from "axios"; 
import { useLocalAuthState, clearSessionData } from "./auth.js";
import { botSentIds, extractMessageText } from "./lib/msgUtils.js";
import {
    installBaileysLidFix,
    registerLidJid,
    createUserDevicesCache,
    filterSafeGroupParticipants
} from "./lib/baileysPatch.js";

installBaileysLidFix();
dotenv.config();

console.log = function (...args) {
    const text = args.map(a => (typeof a === "string" ? a : String(a))).join(" ");
    try {
        origLog(text);
    } catch {}
    try {
        logStream.write(text + "\n");
    } catch {}
};
// 🔧 Logger custom (silent agar stream:error normal saat pairing 515 tidak mencemari log error)
const customLogger = pino({ level: 'silent' });
// ======================
// Flag Bot aktif / tidak
// ======================
let sock = null
let manualStop = false
let reconnectTimer = null
let isStarting = false
let qcInterval = null
let groupRefreshTimer = null
// ======================
// Flag Bot aktif / tidak
// ======================
global.BOT_ACTIVE = false; // bot awalnya mati
const STATUS_FILE = "bot_status.txt";
fs.writeFileSync(STATUS_FILE, global.BOT_ACTIVE ? "RUNNING" : "OFFLINE");
// ======================
// Cache group metadata & message store
// ======================
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
export const groupMetadataCache = new Map();
export const messageStore = new Map();

const rawGroupMetadataMap = new WeakMap();
const GROUP_META_TTL_MS = 5 * 60 * 1000;

function sanitizeMetadataForBaileys(meta) {
    if (!meta) return null;
    const participants = (meta.participants || []).map(p => {
        if (!p) return p;
        registerLidJid(p.id);
        registerLidJid(p.lid);
        let id = p.id || "";
        if (id.includes(':') && id.includes('@')) {
            id = id.split(':')[0] + '@' + id.split('@')[1];
        }
        return { ...p, id };
    });
    return {
        ...meta,
        participants
    };
}

export const getGroupMetadataSafe = async (activeSock, jid) => {
    if (!jid || !jid.endsWith('@g.us')) return null;
    const cached = groupMetadataCache.get(jid);
    if (cached && cached.meta && (Date.now() - cached.fetchedAt) < GROUP_META_TTL_MS) {
        return sanitizeMetadataForBaileys(cached.meta);
    }
    const currentSocket = activeSock || sock;
    if (!currentSocket) return null;

    const rawGroupMetadata = rawGroupMetadataMap.get(currentSocket);
    try {
        if (typeof rawGroupMetadata === "function") {
            const metadata = await rawGroupMetadata(jid);
            if (metadata && Array.isArray(metadata.participants) && metadata.participants.length > 0) {
                groupMetadataCache.set(jid, { meta: metadata, fetchedAt: Date.now() });
                return sanitizeMetadataForBaileys(metadata);
            }
        }
    } catch (err) {
        // Abaikan dan coba fallback participating
    }

    try {
        if (typeof currentSocket.groupFetchAllParticipating === "function") {
            const allGroups = await currentSocket.groupFetchAllParticipating();
            const now = Date.now();
            for (const [gid, meta] of Object.entries(allGroups || {})) {
                if (meta && Array.isArray(meta.participants)) {
                    groupMetadataCache.set(gid, { meta, fetchedAt: now });
                }
            }
            const found = groupMetadataCache.get(jid);
            if (found?.meta) {
                return sanitizeMetadataForBaileys(found.meta);
            }
        }
    } catch {}

    return cached?.meta ? sanitizeMetadataForBaileys(cached.meta) : null;
};


// ------Hadith Sample------
const hadithList = [
    "Sebaik-baik manusia adalah yang paling bermanfaat bagi manusia lainnya. (HR. Ahmad)",
    "Sesungguhnya amal itu tergantung niatnya. (HR. Bukhari & Muslim)",
    "Senyummu kepada saudaramu adalah sedekah. (HR. Tirmidzi)",
    "Tidak sempurna iman seseorang hingga ia mencintai saudaranya seperti mencintai dirinya sendiri. (HR. Bukhari & Muslim)",
    "Sebaik-baik kalian adalah yang paling baik akhlaknya. (HR. Bukhari)",
    "Sedekah tidak akan mengurangi harta. (HR. Muslim)",
    "Barangsiapa menempuh jalan untuk mencari ilmu, Allah akan mudahkan baginya jalan menuju surga. (HR. Muslim)",
    "Orang yang penyayang akan disayangi oleh Yang Maha Penyayang. (HR. Tirmidzi)",
    "Permudahlah dan jangan mempersulit. (HR. Bukhari & Muslim)",
    "Barangsiapa beriman kepada Allah dan hari akhir hendaklah berkata baik atau diam. (HR. Bukhari & Muslim)",
    "Allah tidak melihat rupa kalian tetapi melihat hati kalian. (HR. Muslim)",
    "Tangan di atas lebih baik daripada tangan di bawah. (HR. Bukhari & Muslim)",
    "Doa adalah ibadah. (HR. Tirmidzi)",
    "Sebaik-baik kalian adalah yang belajar Al-Qur'an dan mengajarkannya. (HR. Bukhari)",
    "Orang kuat adalah yang mampu menahan amarahnya. (HR. Bukhari & Muslim)",
    "Barangsiapa memudahkan urusan orang lain, Allah akan memudahkan urusannya. (HR. Muslim)",
    "Jagalah Allah, niscaya Allah menjagamu. (HR. Tirmidzi)",
    "Dunia adalah penjara bagi orang mukmin dan surga bagi orang kafir. (HR. Muslim)",
    "Barangsiapa yang tidak bersyukur kepada manusia maka ia tidak bersyukur kepada Allah. (HR. Tirmidzi)",
    "Sesungguhnya Allah itu baik dan menyukai kebaikan. (HR. Muslim)",

    "Sesungguhnya orang mukmin itu bersaudara. (HR. Bukhari & Muslim)",
    "Sebaik-baik sedekah adalah memberi makan. (HR. Ahmad)",
    "Berikanlah kabar gembira dan jangan membuat orang lari. (HR. Bukhari & Muslim)",
    "Allah mencintai kelembutan dalam segala perkara. (HR. Bukhari & Muslim)",
    "Barangsiapa menutup aib seorang muslim, Allah akan menutup aibnya. (HR. Muslim)",
    "Sesungguhnya kejujuran membawa kepada kebaikan. (HR. Bukhari & Muslim)",
    "Kebohongan membawa kepada keburukan. (HR. Bukhari & Muslim)",
    "Seorang muslim adalah saudara bagi muslim lainnya. (HR. Bukhari & Muslim)",
    "Shalatlah kalian sebagaimana kalian melihat aku shalat. (HR. Bukhari)",
    "Sesungguhnya Allah Maha Lembut dan mencintai kelembutan. (HR. Muslim)",

    "Orang mukmin yang kuat lebih dicintai Allah daripada mukmin yang lemah. (HR. Muslim)",
    "Sebaik-baik manusia adalah yang paling baik kepada keluarganya. (HR. Tirmidzi)",
    "Saling memberi hadiah akan menumbuhkan cinta. (HR. Bukhari)",
    "Barangsiapa beriman kepada Allah dan hari akhir maka hendaklah memuliakan tamunya. (HR. Bukhari & Muslim)",
    "Barangsiapa beriman kepada Allah dan hari akhir maka hendaklah memuliakan tetangganya. (HR. Bukhari & Muslim)",
    "Sesungguhnya Allah mencintai orang yang sabar. (HR. Muslim)",
    "Barangsiapa bersabar maka Allah akan memberinya kesabaran. (HR. Bukhari)",
    "Janganlah marah. (HR. Bukhari)",
    "Senyuman kepada saudaramu adalah sedekah. (HR. Tirmidzi)",
    "Sesungguhnya Allah mencintai orang yang berbuat baik. (HR. Bukhari)",

    "Orang yang paling dekat denganku di hari kiamat adalah yang paling baik akhlaknya. (HR. Tirmidzi)",
    "Sesungguhnya agama itu mudah. (HR. Bukhari)",
    "Barangsiapa membantu saudaranya maka Allah akan membantunya. (HR. Muslim)",
    "Sesungguhnya Allah menyukai jika seseorang melakukan pekerjaan dengan baik. (HR. Baihaqi)",
    "Barangsiapa menempuh jalan mencari ilmu maka Allah mudahkan jalannya menuju surga. (HR. Muslim)",
    "Sesungguhnya doa adalah senjata orang mukmin. (HR. Hakim)",
    "Barangsiapa membaca satu huruf dari Al-Qur'an maka baginya satu kebaikan. (HR. Tirmidzi)",
    "Shalat berjamaah lebih utama daripada shalat sendirian. (HR. Bukhari & Muslim)",
    "Sesungguhnya orang yang paling aku cintai adalah yang paling baik akhlaknya. (HR. Tirmidzi)",
    "Sesungguhnya dunia itu manis dan hijau. (HR. Muslim)",

    "Berbaktilah kepada kedua orang tuamu. (HR. Bukhari)",
    "Ridha Allah tergantung pada ridha orang tua. (HR. Tirmidzi)",
    "Barangsiapa tidak menyayangi maka ia tidak akan disayangi. (HR. Bukhari & Muslim)",
    "Allah mencintai orang yang dermawan. (HR. Tirmidzi)",
    "Sesungguhnya Allah itu indah dan menyukai keindahan. (HR. Muslim)",
    "Orang mukmin tidak suka mencela. (HR. Tirmidzi)",
    "Orang mukmin bukanlah orang yang suka melaknat. (HR. Tirmidzi)",
    "Barangsiapa menjaga lisannya maka ia selamat. (HR. Tirmidzi)",
    "Sesungguhnya malu adalah bagian dari iman. (HR. Bukhari & Muslim)",
    "Kejujuran membawa kepada surga. (HR. Bukhari & Muslim)",

    "Jangan saling membenci. (HR. Muslim)",
    "Jangan saling memutuskan hubungan. (HR. Muslim)",
    "Bertakwalah kepada Allah di mana pun kamu berada. (HR. Tirmidzi)",
    "Ikutilah keburukan dengan kebaikan. (HR. Tirmidzi)",
    "Pergaulilah manusia dengan akhlak yang baik. (HR. Tirmidzi)",

    "Barangsiapa memberi makan orang yang lapar maka Allah akan memberinya makan di hari kiamat. (HR. Tirmidzi)",
    "Barangsiapa memberi minum orang yang haus maka Allah akan memberinya minum di hari kiamat. (HR. Tirmidzi)",
    "Barangsiapa menolong saudaranya maka Allah akan menolongnya. (HR. Muslim)",
    "Sesungguhnya Allah bersama orang yang sabar. (HR. Muslim)",
    "Sesungguhnya amal yang paling dicintai Allah adalah yang kontinu walau sedikit. (HR. Bukhari & Muslim)",

    "Allah merahmati orang yang bersikap lembut. (HR. Bukhari)",
    "Jangan meremehkan kebaikan sekecil apa pun. (HR. Muslim)",
    "Barangsiapa berbuat baik maka ia akan mendapatkan kebaikan. (HR. Muslim)",
    "Allah mencintai orang yang bertakwa. (HR. Muslim)",
    "Sesungguhnya Allah mencintai orang yang sabar. (HR. Muslim)",

    "Sesungguhnya Allah mencintai orang yang bertawakal. (HR. Tirmidzi)",
    "Sesungguhnya Allah mencintai orang yang bersyukur. (HR. Muslim)",
    "Sesungguhnya Allah mencintai orang yang bertaubat. (HR. Muslim)",
    "Sesungguhnya Allah mencintai orang yang bersuci. (HR. Bukhari)",
    "Sesungguhnya Allah mencintai orang yang berbuat adil. (HR. Muslim)",

    "Shalat adalah tiang agama. (HR. Baihaqi)",
    "Puasa adalah perisai. (HR. Bukhari & Muslim)",
    "Zakat membersihkan harta. (HR. Muslim)",
    "Haji yang mabrur tidak ada balasan selain surga. (HR. Bukhari & Muslim)",
    "Orang mukmin yang paling sempurna imannya adalah yang paling baik akhlaknya. (HR. Tirmidzi)",

    "Barangsiapa mengingat Allah maka Allah akan mengingatnya. (HR. Bukhari)",
    "Sesungguhnya dzikir menenangkan hati. (HR. Muslim)",
    "Perbanyaklah mengingat Allah. (HR. Tirmidzi)",
    "Orang yang berdzikir dan yang tidak seperti orang hidup dan mati. (HR. Bukhari)",
    "Allah dekat dengan hamba yang berdoa kepada-Nya. (HR. Muslim)"

]
// ======================
// Template welcome & goodbye
// ======================
const defaultIntroCard = '╭──🎉 SELAMAT DATANG ──╮\n│ Halo @user\n│ Di grup @group\n│ Pada @tanggal\n╰────────────────────╯';
const defaultOutCard = '╭──👋 GOOD BYE ─╮\n│ @user telah keluar\n│ Dari grup @group\n│ Pada @tanggal\n╰────────────────╯';

function renderIntroCard(template, { userTag, groupName }) {
    const now = new Date();
    const tanggal = now.toLocaleDateString('id-ID', {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });
    return template.replace(/@user/g, userTag)
        .replace(/@group/g, groupName)
        .replace(/@tanggal/g, tanggal);
}

// ================= GLOBAL =================
let groupCache = []

global.sentToday = {
    subuh: { wib: false, wita: false, wit: false },
    dzuhur: { wib: false, wita: false, wit: false },
    ashar: { wib: false, wita: false, wit: false },
    maghrib: { wib: false, wita: false, wit: false },
    isya: { wib: false, wita: false, wit: false },
    morning: false,
    night: false
}
let prayerTimes = {
    wib: {},
    wita: {},
    wit: {}
}
let qrGlobal = ""; // simpan QR terbaru
let qrDataUrlCache = null;
let qrUpdatedAt = null;
let broadcastQueue = []
let isBroadcasting = false
function zoneExample(zone) {

    if (zone === "wib") {
        return "Jakarta, Bandung, Surabaya, Medan, Palembang, Lampung, Semarang, Yogyakarta, Pontianak, dan sekitarnya"
    }

    if (zone === "wita") {
        return "Makassar, Bali, Mataram (NTB), Kupang (NTT), Balikpapan, Samarinda, Manado, Palu, Kendari, dan sekitarnya"
    }

    if (zone === "wit") {
        return "Jayapura, Ambon, Ternate, Sorong, Manokwari, Nabire, Merauke, dan sekitarnya"
    }

}

let shuffledHadith = []
let hadithIndex = 0

function shuffleHadith() {

    shuffledHadith = [...hadithList]

    for (let i = shuffledHadith.length - 1; i > 0; i--) {

        const j = Math.floor(Math.random() * (i + 1))

            ;[shuffledHadith[i], shuffledHadith[j]] = [shuffledHadith[j], shuffledHadith[i]]

    }

    hadithIndex = 0
}

function getNextHadith() {

    if (shuffledHadith.length === 0 || hadithIndex >= shuffledHadith.length) {
        shuffleHadith()
    }

    const hadith = shuffledHadith[hadithIndex]

    hadithIndex++

    return hadith
}
function addBroadcast(text) {

    for (const gid of groupCache) {
        if (!gid.endsWith("@g.us")) continue
        broadcastQueue.push({ gid, text })
    }

    processBroadcastQueue()
}

async function processBroadcastQueue() {

    if (isBroadcasting) return
    isBroadcasting = true

    while (broadcastQueue.length > 0) {

        const job = broadcastQueue.shift()

        try {

            if (!sock || !sock.user) return

            await sock.sendMessage(job.gid, { text: job.text })

            console.log("📤 Broadcast:", job.gid)

        } catch (err) {

            console.log("❌ Gagal kirim:", job.gid)

        }

        await delay(2500) // delay aman WA
    }

    isBroadcasting = false
}

async function updatePrayerTimes() {

    try {

        const today = new Date().toISOString().split("T")[0]

        const [jakarta, makassar, jayapura] = await Promise.all([
            fetch(`https://api.myquran.com/v2/sholat/jadwal/1301/${today}`),
            fetch(`https://api.myquran.com/v2/sholat/jadwal/1108/${today}`),
            fetch(`https://api.myquran.com/v2/sholat/jadwal/1505/${today}`)
        ])

        const jkt = await jakarta.json()
        const mks = await makassar.json()
        const jyp = await jayapura.json()

        prayerTimes = {
            wib: jkt.data.jadwal,
            wita: mks.data.jadwal,
            wit: jyp.data.jadwal
        }

        console.log("🕌 Jadwal sholat:", JSON.stringify(prayerTimes, null, 2))

    } catch (err) {

        console.log("❌ Gagal ambil jadwal:", err.message)

    }

}
function matchTime(hour, minute, timeStr) {

    if (!timeStr) return false

    const [h, m] = timeStr.split(":").map(Number)

    return hour === h && minute === m
}
async function broadcastAdzan(text) {

    const audio = fs.readFileSync("./media/azan1.mp3")

    await Promise.all(
        groupCache.map(async (gid) => {

            if (!gid.endsWith("@g.us")) return

            try {

                console.log("📢 kirim adzan ke:", gid)

                await sock.sendMessage(gid, {
                    audio: audio,
                    mimetype: "audio/mpeg"
                })

                await sock.sendMessage(gid, {
                    text: text
                })

            } catch (err) {

                console.log("❌ gagal kirim:", gid, err.message)

            }

        })
    )
}
async function broadcastHadith() {

    const hadith = getNextHadith()

    const message = `📜 *Hadits Hari Ini*

${hadith}

✨ Semoga menjadi pengingat dan membawa keberkahan bagi kita semua.

🤲 Selamat menjalani aktivitas hari ini.
`

    await Promise.all(
        groupCache.map(async (gid) => {

            if (!gid.endsWith("@g.us")) return

            try {

                await sock.sendMessage(gid, {
                    text: message
                })

            } catch { }

        })
    )
}

// ================= FUNCTION =================
let lastGroupFetch = 0

// ======================
// GLOBAL BOT
// ======================

let schedulerStarted = false
let lastResetTime = 0; // simpan waktu terakhir reset

setInterval(async () => {
    if (!sock || !sock.user) return;

    const now = Date.now();

    const INTERVAL_14_HARI = 14 * 24 * 60 * 60 * 1000; // ✅ 14 hari

    const RESET_FILE = './database/lastreset.json';
    const CHAT_COUNT_PATH = './database/chatcount.json';

    // load waktu reset terakhir
    if (fs.existsSync(RESET_FILE)) {
        const data = JSON.parse(fs.readFileSync(RESET_FILE));
        lastResetTime = data.lastReset || 0;
    } else {
        // kalau belum ada file, buat
        fs.writeFileSync(RESET_FILE, JSON.stringify({
            lastReset: now
        }, null, 2));
        return;
    }

    // cek apakah sudah 14 hari
    if (now - lastResetTime >= INTERVAL_14_HARI) {

        console.log("🧹 Reset 14 hari dimulai...");

        let chatCount = {};
        if (fs.existsSync(CHAT_COUNT_PATH)) {
            chatCount = JSON.parse(fs.readFileSync(CHAT_COUNT_PATH));
        }

        // 🔥 kirim top user ke semua grup
        for (const groupId in chatCount) {
            const users = chatCount[groupId];

            const sorted = Object.entries(users)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 3);

            let text = `╭──📊 *RESET 14 HARIAN* ──⬣
│ Statistik pesan telah direset!
│
│ 🏆 Top Member 14 Hari:
`;

            if (sorted.length === 0) {
                text += `│ (Belum ada data)\n`;
            } else {
                sorted.forEach((u, i) => {
                    const medal = ['🥇', '🥈', '🥉'][i] || '🏅';
                    text += `│ ${medal} @${u[0].split('@')[0]} (${u[1]} pesan)\n`;
                });
            }

            text += `╰─────────────⬣`;

            try {
                await sock.sendMessage(groupId, {
                    text,
                    mentions: sorted.map(u => u[0])
                });
            } catch (err) {
                console.log("❌ Gagal kirim ke:", groupId);
            }
        }

        // 🧹 reset data
        fs.writeFileSync(CHAT_COUNT_PATH, JSON.stringify({}, null, 2));

        // simpan waktu reset baru
        fs.writeFileSync(RESET_FILE, JSON.stringify({
            lastReset: now
        }, null, 2));

        console.log("✅ Reset 14 hari selesai");
    }

}, 60000);
// ======================
// UPDATE GROUP CACHE SAFE
// ======================
async function updateGroupCache() {

    if (!sock || !sock.user) {
        console.log("⚠️ Skip update group cache (socket belum ready)")
        return
    }

    const now = Date.now()

    if (now - lastGroupFetch < 60 * 60 * 1000) {
        console.log("⚠️ Skip update group cache (cooldown)")
        return
    }

    try {

        const groupsData = await sock.groupFetchAllParticipating()

        groupCache = Object.keys(groupsData)

        lastGroupFetch = now

        console.log("✅ Group list updated:", groupCache.length)

    } catch (err) {

        console.log("❌ Gagal update group cache:", err.message)

        if (err.message.includes("rate-overlimit")) {

            console.log("⏳ Rate limit... coba lagi 60 detik")

            setTimeout(updateGroupCache, 60000)

        }

    }

}

function zoneText(zone) {
    if (zone === "wib") return "WIB"
    if (zone === "wita") return "WITA"
    if (zone === "wit") return "WIT"
}
async function checkPrayerTime(hour, minute, zone) {

    const prayers = [
        { key: "subuh", name: "SUBUH" },
        { key: "dzuhur", name: "DZUHUR" },
        { key: "ashar", name: "ASHAR" },
        { key: "maghrib", name: "MAGHRIB" },
        { key: "isya", name: "ISYA" }
    ]

    for (const p of prayers) {

        if (global.sentToday[p.key][zone]) continue

        let timeStr = null

        if (zone === "wib") timeStr = prayerTimes.wib?.[p.key]
        if (zone === "wita") timeStr = prayerTimes.wita?.[p.key]
        if (zone === "wit") timeStr = prayerTimes.wit?.[p.key]

        if (!matchTime(hour, minute, timeStr)) continue

        const zona = zoneText(zone)

        const finalMessage = `🕌 *Adzan ${p.name}*

Alhamdulillah, waktu sholat *${p.name}* sudah masuk.

Teman-teman yang berada di wilayah *${zona}*
(contoh: ${zoneExample(zone)}),
yuk sejenak tinggalkan aktivitas dan menunaikan sholat terlebih dahulu.

Semoga Allah menerima ibadah kita semua 🤲`

        console.log(`🕌 Adzan ${p.name} untuk ${zona}`)

        await broadcastAdzan(finalMessage)

        global.sentToday[p.key][zone] = true

        break
    }
}
let schedulerInterval = null

function startScheduler() {

    if (schedulerInterval) {
        console.log("⚠️ Scheduler sudah berjalan")
        return
    }

    console.log("🕒 Scheduler started")

    schedulerInterval = setInterval(async () => {

        const nowWIB = new Date().toLocaleString("en-US", { timeZone: "Asia/Jakarta" })
        const nowWITA = new Date().toLocaleString("en-US", { timeZone: "Asia/Makassar" })
        const nowWIT = new Date().toLocaleString("en-US", { timeZone: "Asia/Jayapura" })

        const wib = new Date(nowWIB)
        const wita = new Date(nowWITA)
        const wit = new Date(nowWIT)

        const hourWIB = wib.getHours()
        const minuteWIB = wib.getMinutes()

        const hourWITA = wita.getHours()
        const minuteWITA = wita.getMinutes()

        const hourWIT = wit.getHours()
        const minuteWIT = wit.getMinutes()

        console.log(`⏰ WIB ${hourWIB}:${minuteWIB} | WITA ${hourWITA}:${minuteWITA} | WIT ${hourWIT}:${minuteWIT} | Groups: ${groupCache.length}`)

        if (!groupCache.length) return

        try {

            // PAGI
            if (hourWIB === 8 && minuteWIB >= 5 && minuteWIB <= 10 && !global.sentToday.morning) {

                console.log("🌅 Mengirim pesan pagi...")

                addBroadcast(`☀️ *SELAMAT PAGI SEMUA!* ☀️

Bangun dengan senyum, tarik napas dalam, dan sambut hari dengan semangat baru! 🌿`)

                global.sentToday.morning = true
            }

            // MALAM
            if (hourWIB === 22 && minuteWIB === 2 && !global.sentToday.night) {

                console.log("🌙 Mengirim pesan malam...")

                addBroadcast(`🌙 *SELAMAT MALAM & ISTIRAHAT* 🌙

Hari ini sudah berakhir, saatnya recharge tubuh dan pikiran.`)

                global.sentToday.night = true
            }
            // HADITS HARIAN
            if (hourWITA === 5 && minuteWITA === 15 && !global.sentToday.hadith) {

                console.log("📜 Mengirim hadits harian...")

                await broadcastHadith()

                global.sentToday.hadith = true
            }
            await checkPrayerTime(hourWIB, minuteWIB, "wib")
            await checkPrayerTime(hourWITA, minuteWITA, "wita")
            await checkPrayerTime(hourWIT, minuteWIT, "wit")

        } catch (err) {

            console.log("Scheduler error:", err)

        }

        // reset harian
        if (hourWIB === 0 && minuteWIB === 1) {

            global.sentToday = {
                subuh: { wib: false, wita: false, wit: false },
                dzuhur: { wib: false, wita: false, wit: false },
                ashar: { wib: false, wita: false, wit: false },
                maghrib: { wib: false, wita: false, wit: false },
                isya: { wib: false, wita: false, wit: false },
                morning: false,
                night: false,
                hadith: false
            }

            await updatePrayerTimes()

            console.log("🔄 Reset scheduler flag")
        }

    }, 60000)
}
setInterval(() => {

    const used = process.memoryUsage().heapUsed / 1024 / 1024

    if (used > 500) {
        console.log(`⚠️ Memory tinggi: ${used.toFixed(2)} MB`)
        global.gc?.()
    }
    global.sentToday
}, 300000)
// ======================
// Status siap
// ======================
let isReady = false;
setTimeout(() => {
    isReady = true;
    console.log("✅ Bot siap terima event peserta grup");
}, 10000);

// ======================
// Function kirim pesan aman
// ======================
async function safeSendMessage(sock, jid, message) {

    if (!global.BOT_ACTIVE) return;

    try {

        const cfg = getGroupConfig()

        if (
            jid.endsWith("@g.us") &&
            cfg[jid]?.allowImage === false &&
            message.systemImage
        ) {

            const text = message.caption || message.text || ""

            message = {
                text,
                mentions: message.mentions || []
            }

        }

        delete message.systemImage

        await sock.sendMessage(jid, message)

    } catch (err) {

        console.error("❌ Error kirim pesan:", err)

    }

}
// ======================
// Admin command queue
// ======================
const STATS_FILE = "./bot_stats.json"
const GROUP_FILE = "./group_list.json"
process.on("uncaughtException", err => {
    if (err?.code === "EPIPE") return;
    try {
        logStream.write("🔥 BOT CRASH: " + (err?.stack || err) + "\n");
    } catch {}
});

process.on("unhandledRejection", err => {
    try {
        logStream.write("🔥 PROMISE ERROR: " + (err?.stack || err) + "\n");
    } catch {}
});
setInterval(async () => {

    if (!global.BOT_ACTIVE) return;

    if (!sock || !sock.user) {
        return
    }

    try {

        const groupsData = await sock.groupFetchAllParticipating()
        const groupIds = Object.keys(groupsData)

        const groupList = []
        let userCount = 0

        for (const gid of groupIds) {

            const meta = groupsData[gid]
            if (!meta) continue

            userCount += meta.participants.length

            groupList.push({
                id: gid,
                name: meta.subject,
                size: meta.participants.length
            })
        }

        fs.writeFileSync(STATS_FILE, JSON.stringify({
            groups: groupIds.length,
            users: userCount
        }, null, 2))

        fs.writeFileSync(GROUP_FILE, JSON.stringify(groupList, null, 2))

        console.log("✅ group_list.json updated")

    } catch (err) {

        console.error("❌ Error update group list:", err.message)

    }

}, 60000)


const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));

const LOG_FILE_PATH = "./bot.log";
const CMD_QUEUE_PATH = "./command_queue.txt";
const PROGRESS_FILE_PATH = "./broadcast_progress.json";

const BOT_COMMANDS_CATALOG = [
    { category: "Umum", cmd: "!menu", desc: "Menampilkan menu utama ringkas" },
    { category: "Umum", cmd: "!allmenu", desc: "Menampilkan daftar seluruh fitur bot" },
    { category: "Umum", cmd: "!tutorial", desc: "Panduan lengkap penggunaan bot" },
    { category: "Umum", cmd: ".owner", desc: "Kontak dan informasi developer bot" },
    { category: "AI & Info", cmd: ".om <pertanyaan>", desc: "Chat pintar dengan AI (OpenRouter)" },
    { category: "AI & Info", cmd: "!gam <kata kunci>", desc: "Cari gambar otomatis (menggunakan limit)" },
    { category: "AI & Info", cmd: "!vid <kata kunci>", desc: "Cari dan kirim video (menggunakan limit)" },
    { category: "AI & Info", cmd: "!vids <kata kunci>", desc: "Pencarian video pendek alternatif" },
    { category: "AI & Info", cmd: "!cuaca <kota>", desc: "Cek kondisi cuaca real-time suatu kota" },
    { category: "AI & Info", cmd: ".q", desc: "Ambil ulang / quote media dari pesan yang dibalas" },
    { category: "Stiker", cmd: ".stkr", desc: "Ubah gambar yang dikirim/dibalas menjadi stiker" },
    { category: "Stiker", cmd: ".strss <teks>", desc: "Ubah teks menjadi stiker besar" },
    { category: "Stiker", cmd: ".stmm <atas>|<bawah>", desc: "Buat stiker meme dari gambar dengan teks dan emoji" },
    { category: "Stiker", cmd: ".stnim", desc: "Buat stiker animasi dari video/GIF" },
    { category: "Stiker", cmd: ".rstkr <pack>|<author>", desc: "Ganti watermark pack & author stiker" },
    { category: "Stiker", cmd: "!toimg", desc: "Ubah stiker kembali menjadi gambar" },
    { category: "Media & Musik", cmd: ".media <link>", desc: "Download media dari TikTok, Instagram, YouTube, dll." },
    { category: "Media & Musik", cmd: "!play <judul lagu>", desc: "Cari dan putar audio lagu" },
    { category: "Media & Musik", cmd: "!lirik <judul lagu>", desc: "Cari lirik lagu lengkap" },
    { category: "Media & Musik", cmd: "!apk <nama aplikasi>", desc: "Cari dan unduh file APK aplikasi" },
    { category: "Game", cmd: "!tebaklagu", desc: "Game tebak judul lagu dari potongan audio" },
    { category: "Game", cmd: "!tebakgambar", desc: "Game tebak gambar seru (!cluegm / !skipgm / !stopgm)" },
    { category: "Game", cmd: "!whoami", desc: "Game tebak siapa karakter/orangnya" },
    { category: "Game", cmd: "!sambungkata", desc: "Permainan menyusun dan menyambung kata" },
    { category: "Game", cmd: "!mancing", desc: "Mini game memancing ikan untuk hadiah" },
    { category: "Game", cmd: "!slot", desc: "Mini game mesin slot keberuntungan" },
    { category: "Game", cmd: "!bom", desc: "Mini game bom keberuntungan" },
    { category: "Game", cmd: "!fam100", desc: "Game survei Family 100 bersama grup" },
    { category: "Game", cmd: "!truth / !dare", desc: "Pertanyaan jujur atau tantangan seru" },
    { category: "Game", cmd: "!waifu / !anime", desc: "Kirim gambar waifu atau rekomendasi anime acak" },
    { category: "Bucin", cmd: "!comblang", desc: "Pasangkan jodoh acak di dalam grup" },
    { category: "Bucin", cmd: "!pacaran yuk @user", desc: "Ajak member lain berpacaran" },
    { category: "Bucin", cmd: "!putus yuk @user", desc: "Putuskan hubungan dengan pasangan" },
    { category: "Saldo & Profil", cmd: "!daftar Nama | Umur", desc: "Daftar akun untuk membuka fitur limit dan game" },
    { category: "Saldo & Profil", cmd: "!profil", desc: "Lihat profil, saldo, dan sisa limit" },
    { category: "Saldo & Profil", cmd: "!lmclaim", desc: "Klaim bonus limit harian" },
    { category: "Saldo & Profil", cmd: "!tflimit @user <jml>", desc: "Transfer limit ke pengguna lain" },
    { category: "Admin Grup", cmd: "!adminmenu", desc: "Lihat semua perintah khusus admin grup" },
    { category: "Admin Grup", cmd: "!tagall / !hidetag", desc: "Mention semua anggota grup dengan/tanpa teks tag" },
    { category: "Admin Grup", cmd: "!clg / !opg", desc: "Tutup atau buka izin kirim pesan grup" },
    { category: "Admin Grup", cmd: "!kick @user", desc: "Keluarkan member dari grup" },
    { category: "Admin Grup", cmd: "!admin / !unadmin @user", desc: "Angkat atau turunkan status admin member" },
    { category: "Admin Grup", cmd: "!antilink on/off", desc: "Aktifkan/matikan filter link otomatis" },
    { category: "Admin Grup", cmd: "!badword on/off", desc: "Aktifkan/matikan filter kata kasar" },
    { category: "Admin Grup", cmd: "!antistatus on/off", desc: "Cegah mention grup lewat status WhatsApp" },
    { category: "Admin Grup", cmd: "!notif on/off", desc: "Aktifkan/matikan pesan sambutan & keluar member" },
    { category: "Admin Grup", cmd: "!gruppic on/off", desc: "Izinkan/nonaktifkan bot kirim gambar di grup" },
    { category: "Admin Grup", cmd: "!setqc", desc: "Atur jadwal pengingat otomatis grup" }
];

function safeReadJson(filePath, defaultVal) {
    try {
        if (fs.existsSync(filePath)) {
            return JSON.parse(fs.readFileSync(filePath, "utf8"));
        }
    } catch {
        // ignore invalid json
    }
    return defaultVal;
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

async function refreshGroupsNow() {
    if (!sock || !sock.user) {
        return { ok: false, error: "WhatsApp belum terhubung." };
    }
    try {
        const groupsData = await sock.groupFetchAllParticipating();
        const groupIds = Object.keys(groupsData);
        const groupList = [];
        let userCount = 0;

        const now = Date.now();
        for (const gid of groupIds) {
            const meta = groupsData[gid];
            if (!meta) continue;
            groupMetadataCache.set(gid, { meta, fetchedAt: now });
            const size = meta.participants?.length || 0;
            userCount += size;
            groupList.push({ id: gid, name: meta.subject || "(Tanpa nama)", size });
        }

        groupCache = groupIds;
        lastGroupFetch = Date.now();
        fs.writeFileSync(STATS_FILE, JSON.stringify({ groups: groupIds.length, users: userCount }, null, 2));
        fs.writeFileSync(GROUP_FILE, JSON.stringify(groupList, null, 2));
        console.log("✅ Group list refreshed:", groupList.length);
        return { ok: true, groups: groupList, stats: { groups: groupIds.length, users: userCount } };
    } catch (err) {
        return { ok: false, error: err.message || "Gagal memuat grup." };
    }
}

// ======================
// HEALTH CHECK
// ======================
app.get("/health", (req, res) => {
    res.status(200).json({
        status: "OK",
        service: "MR.A BOT",
        api: "ONLINE",
        uptime: process.uptime(),
        whatsapp: sock?.user ? "CONNECTED" : "DISCONNECTED"
    });
});

// Dashboard JSON API
app.get("/api/overview", (req, res) => {
    const stats = safeReadJson(STATS_FILE, { groups: 0, users: 0 });
    const statusText = fs.existsSync(STATUS_FILE)
        ? fs.readFileSync(STATUS_FILE, "utf8").trim()
        : (global.BOT_ACTIVE ? "RUNNING" : "OFFLINE");

    res.json({
        botActive: Boolean(global.BOT_ACTIVE),
        botStatus: statusText,
        whatsappConnected: Boolean(sock?.user),
        whatsappUser: sock?.user?.name || sock?.user?.id?.split(":")[0] || null,
        uptimeSeconds: Math.floor(process.uptime()),
        stats,
        broadcast: getBroadcastState(),
        qrAvailable: Boolean(qrDataUrlCache || qrGlobal),
        qrUpdatedAt,
        commandCount: BOT_COMMANDS_CATALOG.length,
        integrations: {
            openrouter: Boolean(process.env.OPENROUTER_API_KEY),
            openweather: Boolean(process.env.OPENWEATHER_API_KEY),
            serper: Boolean(process.env.SERPER_API_KEY),
            removebg: Boolean(process.env.REMOVE_BG_API_KEY)
        }
    });
});

app.get("/api/qr", async (req, res) => {
    if (sock?.user) {
        return res.json({ available: false, connected: true, qr: null, updatedAt: null });
    }
    if (!qrDataUrlCache && qrGlobal) {
        try {
            qrDataUrlCache = await qrcode.toDataURL(qrGlobal);
            qrUpdatedAt = Date.now() / 1000;
        } catch {
            // ignore
        }
    }
    res.json({
        available: Boolean(qrDataUrlCache),
        connected: false,
        qr: qrDataUrlCache,
        updatedAt: qrUpdatedAt
    });
});

app.get("/api/groups", (req, res) => {
    const groups = safeReadJson(GROUP_FILE, []);
    const configs = getGroupConfig();
    const enriched = groups.map((g) => ({
        ...g,
        config: {
            notif: Boolean(configs[g.id]?.notif),
            antilink: Boolean(configs[g.id]?.antilink),
            badword: Boolean(configs[g.id]?.badword),
            antistatus: Boolean(configs[g.id]?.antistatus),
            allowImage: configs[g.id]?.allowImage !== false
        }
    }));
    res.json(enriched);
});

app.get("/api/groups/:id/config", (req, res) => {
    const gid = req.params.id;
    const configs = getGroupConfig();
    const c = configs[gid] || {};
    res.json({
        id: gid,
        notif: Boolean(c.notif),
        antilink: Boolean(c.antilink),
        badword: Boolean(c.badword),
        antistatus: Boolean(c.antistatus),
        allowImage: c.allowImage !== false
    });
});

app.patch("/api/groups/:id/config", (req, res) => {
    const gid = req.params.id;
    if (!gid || !gid.endsWith("@g.us")) {
        return res.status(400).json({ ok: false, error: "ID grup tidak valid." });
    }
    const allowedKeys = ["notif", "antilink", "badword", "antistatus", "allowImage"];
    const configs = getGroupConfig();
    if (!configs[gid]) configs[gid] = {};

    for (const key of allowedKeys) {
        if (typeof req.body?.[key] === "boolean") {
            configs[gid][key] = req.body[key];
        }
    }
    saveGroupConfig(configs);
    console.log("⚙️ Konfigurasi grup diperbarui:", gid);
    res.json({
        ok: true,
        id: gid,
        config: {
            notif: Boolean(configs[gid].notif),
            antilink: Boolean(configs[gid].antilink),
            badword: Boolean(configs[gid].badword),
            antistatus: Boolean(configs[gid].antistatus),
            allowImage: configs[gid].allowImage !== false
        }
    });
});

app.post("/api/bot/start", async (req, res) => {
    manualStop = false;
    try {
        await startBot();
        res.json({ ok: true, status: "STARTING" });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.post("/api/bot/stop", (req, res) => {
    manualStop = true;
    requestStopBroadcast();
    stopBot();
    res.json({ ok: true, status: "OFFLINE" });
});

app.post("/api/bot/refresh-groups", async (req, res) => {
    const result = await refreshGroupsNow();
    res.json(result);
});

app.post("/api/broadcast", async (req, res) => {
    const message = req.body?.message;
    const groupId = req.body?.groupId || null;
    const result = await runBroadcast({
        getSock: () => sock,
        message,
        groupId
    });
    res.json(result);
});

app.post("/api/broadcast/stop", (req, res) => {
    const result = requestStopBroadcast();
    res.json(result);
});

app.get("/api/logs", (req, res) => {
    try {
        if (!fs.existsSync(LOG_FILE_PATH)) {
            return res.json({ lines: [] });
        }
        const limit = Math.min(Math.max(Number(req.query.limit) || 120, 10), 500);
        const lines = fs.readFileSync(LOG_FILE_PATH, "utf8")
            .split(/\r?\n/)
            .filter(Boolean)
            .slice(-limit);
        res.json({ lines });
    } catch (err) {
        res.status(500).json({ lines: [], error: err.message });
    }
});

app.post("/api/logs/clear", (req, res) => {
    try {
        fs.writeFileSync(LOG_FILE_PATH, "", "utf8");
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.get("/api/commands", (req, res) => {
    res.json(BOT_COMMANDS_CATALOG);
});

// ROOT serves the Control Center dashboard
app.get("/", (req, res) => {
    const indexPath = path.join(__dirname, "public", "index.html");
    if (fs.existsSync(indexPath)) {
        return res.sendFile(indexPath);
    }
    res.send("MR.A BOT API RUNNING");
});

// API routes migrated from Flask api.py
app.get("/status", (req, res) => {
    try {
        const status = fs.existsSync(STATUS_FILE)
            ? fs.readFileSync(STATUS_FILE, "utf8").trim()
            : "STOPPED";
        res.json({ status });
    } catch (err) {
        res.status(500).json({ status: "UNKNOWN", error: err.message });
    }
});

app.get("/groups", (req, res) => {
    res.json(safeReadJson(GROUP_FILE, []));
});

app.get("/stats", (req, res) => {
    res.json(safeReadJson(STATS_FILE, { groups: 0, users: 0 }));
});

app.get("/progress", (req, res) => {
    res.json(safeReadJson(PROGRESS_FILE_PATH, { sent: 0, total: 0 }));
});

app.post("/send-command", (req, res) => {
    const cmd = req.body?.command;
    if (typeof cmd !== "string" || !cmd.trim()) {
        return res.status(400).json({ status: "error", error: "Command kosong" });
    }
    try {
        fs.appendFileSync(CMD_QUEUE_PATH, cmd.trim() + "\n", "utf8");
        console.log("Command queued:", cmd.trim());
        res.json({ status: "ok", command: cmd.trim() });
    } catch (err) {
        res.status(500).json({ status: "error", error: err.message });
    }
});

app.get("/logs", (req, res) => {
    try {
        if (!fs.existsSync(LOG_FILE_PATH)) {
            return res.type("text/plain").send("Log file belum ada");
        }
        const lines = fs.readFileSync(LOG_FILE_PATH, "utf8").split(/\r?\n/).slice(-100);
        res.type("text/html").send(lines.map(l => escapeHtml(l)).join("<br>"));
    } catch (err) {
        res.status(500).send("Error: " + escapeHtml(err.message));
    }
});

app.post("/set-qr", (req, res) => {
    const qrImage = req.body?.qr;
    if (typeof qrImage !== "string" || !qrImage) {
        return res.status(400).json({ status: "error", error: "Data QR kosong" });
    }
    const pattern = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;
    if (!pattern.test(qrImage)) {
        return res.status(400).json({ status: "error", error: "Format QR PNG Base64 tidak valid" });
    }
    qrDataUrlCache = qrImage;
    qrUpdatedAt = Date.now() / 1000;
    console.log("QR berhasil diperbarui");
    res.json({ status: "success", message: "QR berhasil diperbarui", updated_at: qrUpdatedAt });
});

app.post("/clear-qr", (req, res) => {
    qrGlobal = "";
    qrDataUrlCache = null;
    qrUpdatedAt = null;
    res.json({ status: "success", message: "QR berhasil dihapus" });
});

// QR ENDPOINT
app.get("/qr", async (req, res) => {
    console.log("🔥 /qr diakses");
    tampilkanQR(req, res);
});

// QR ENDPOINT untuk URL /get-qr
app.get("/get-qr", async (req, res) => {
    console.log("🔥 /get-qr diakses");
    tampilkanQR(req, res);
});

// Fungsi untuk menampilkan QR
async function tampilkanQR(req, res) {
    if (!qrGlobal && !qrDataUrlCache) {
        return res.status(200).send(`
            <!DOCTYPE html>
            <html>
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <meta http-equiv="refresh" content="5">
                <title>MR.A BOT QR</title>
            </head>
            <body style="background:#121212;color:white;font-family:Arial,sans-serif;text-align:center;padding:50px 20px;">
                <h2>QR Belum Tersedia</h2>
                <p>Menunggu WhatsApp menghasilkan QR atau bot sudah login.</p>
                <p>Halaman diperbarui otomatis setiap 5 detik.</p>
            </body>
            </html>
        `);
    }

    try {
        const qrDataUrl = qrDataUrlCache || await qrcode.toDataURL(qrGlobal);

        res.send(`
            <!DOCTYPE html>
            <html>
            <head>
                <title>MR.A BOT - Scan QR</title>
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <meta http-equiv="refresh" content="20">
                <style>
                    body {
                        background: #111;
                        color: white;
                        font-family: Arial;
                        text-align: center;
                        padding: 30px;
                    }
                    img {
                        width: 280px;
                        max-width: 90%;
                        background: white;
                        padding: 12px;
                        border-radius: 12px;
                    }
                </style>
            </head>
            <body>
                <h2>MR.A BOT - Scan QR WhatsApp</h2>
                <p>Scan QR menggunakan WhatsApp.</p>
                <img src="${qrDataUrl}" alt="QR WhatsApp">
                <p>Halaman diperbarui setiap 20 detik.</p>
            </body>
            </html>
        `);
    } catch (err) {
        console.error("❌ Error generate QR:", err);
        res.status(500).send("Gagal membuat QR: " + err.message);
    }
}


// JALANKAN SERVER SATU KALI SAJA
app.listen(PORT, "0.0.0.0", () => {
    console.log(`🌐 Server jalan di port ${PORT}`);
});


function clearBotTimers() {
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
    if (global.qrResetTimeout) {
        clearTimeout(global.qrResetTimeout);
        global.qrResetTimeout = null;
    }
    if (qcInterval) {
        clearInterval(qcInterval);
        qcInterval = null;
    }
    if (groupRefreshTimer) {
        clearTimeout(groupRefreshTimer);
        groupRefreshTimer = null;
    }
}

function cleanupSocket(targetSock) {
    if (!targetSock) return;
    try {
        targetSock.ev?.removeAllListeners?.();
    } catch {
        // ignore
    }
    try {
        targetSock.end(new Error("Socket cleanup"));
    } catch {
        // ignore
    }
}

function stopBot() {
    manualStop = true;
    global.BOT_ACTIVE = false;
    fs.writeFileSync("bot_status.txt", "OFFLINE");
    clearBotTimers();
    qrGlobal = "";
    qrDataUrlCache = null;
    qrUpdatedAt = null;
    if (sock) {
        const oldSock = sock;
        sock = null;
        cleanupSocket(oldSock);
    }
    console.log("⚠️ Bot dihentikan");
}

async function startBot() {
    if (isStarting) return;
    if (sock?.user && global.BOT_ACTIVE) {
        console.log("⚠️ Bot sudah aktif");
        return;
    }
    isStarting = true;
    manualStop = false;
    try {
        clearBotTimers();
        if (sock) {
            const oldSock = sock;
            sock = null;
            cleanupSocket(oldSock);
        }

        await new Promise(r => setTimeout(r, 1000))

        const { state, saveCreds } = await useLocalAuthState()
        let version
        try {
            ({ version } = await fetchLatestBaileysVersion());
        } catch (err) {
            console.warn("⚠️ Gagal ambil versi Baileys terbaru, lanjut dengan default:", err.message);
        }

        global.BOT_ACTIVE = true
        fs.writeFileSync("bot_status.txt", "RUNNING")
        const userDevicesCache = createUserDevicesCache(300);
        const currentSock = makeWASocket({
            ...(version ? { version } : {}),
            logger: customLogger,
            auth: state,
            userDevicesCache,

            browser: ['Windows', 'Chrome', '120.0'],

            // koneksi stabil
            connectTimeoutMs: 60000,
            defaultQueryTimeoutMs: 60000,
            keepAliveIntervalMs: 15000,

            // performa
            markOnlineOnConnect: true,
            syncFullHistory: false,
            emitOwnEvents: false,

            // anti crash
            generateHighQualityLinkPreview: false,

            cachedGroupMetadata: async (jid) => {
                const meta = await getGroupMetadataSafe(currentSock, jid);
                if (!meta) {
                    return { id: jid, participants: [] };
                }
                const safeParticipants = filterSafeGroupParticipants(meta.participants || []);
                return {
                    ...meta,
                    participants: safeParticipants
                };
            },

            getMessage: async (key) => {
                if (key?.id && messageStore.has(key.id)) {
                    return messageStore.get(key.id);
                }
                return { conversation: "" };
            },

            patchMessageBeforeSending: (message) => {
                return message;
            }
        });

        // Simpan groupMetadata asli agar getGroupMetadataSafe tidak menyebabkan rekursi tak terbatas
        const rawGroupMetadata = currentSock.groupMetadata;
        if (typeof rawGroupMetadata === "function") {
            rawGroupMetadataMap.set(currentSock, rawGroupMetadata.bind(currentSock));
            currentSock.groupMetadata = async (jid) => {
                return await getGroupMetadataSafe(currentSock, jid);
            };
            currentSock.refreshGroupMetadata = async (jid) => {
                if (jid) groupMetadataCache.delete(jid);
                return await getGroupMetadataSafe(currentSock, jid);
            };
        }

        // Sinkronkan metadata grup jika ada pembaruan event
        currentSock.ev.on("groups.update", async (updates) => {
            for (const update of (updates || [])) {
                if (update?.id) {
                    invalidateGroupCache(update.id);
                    const existing = groupMetadataCache.get(update.id);
                    if (existing?.meta) {
                        groupMetadataCache.set(update.id, {
                            meta: { ...existing.meta, ...update },
                            fetchedAt: Date.now()
                        });
                    }
                }
            }
        });

        sock = currentSock;

        // ======================
        // WHATSAPP CONNECTION
        // ======================

        currentSock.ev.on("creds.update", saveCreds);

        currentSock.ev.on("connection.update", async (update) => {
            if (sock && sock !== currentSock) return;
            const { connection, lastDisconnect, qr } = update;

        // ======================
        // GENERATE QR CODE
        // ======================

        if (qr) {
            qrGlobal = qr;

            console.log("📱 QR WhatsApp berhasil didapat!");

            try {
                qrDataUrlCache = await qrcode.toDataURL(qr);
                qrUpdatedAt = Date.now() / 1000;
                console.log("✅ QR siap diakses di /qr dan /get-qr");
            } catch (error) {
                console.error(
                    "❌ Gagal generate QR:",
                    error.message
                );
            }

            // QR EXPIRED TIMEOUT
            if (global.qrResetTimeout) {
                clearTimeout(global.qrResetTimeout);
            }

            global.qrResetTimeout = setTimeout(() => {
                if (sock === currentSock && !currentSock.user && !manualStop) {
                    console.log("🔄 QR kedaluwarsa, meminta QR baru...");
                    currentSock.end(new Error("QR Expired Timeout"));
                }
            }, 45000);
        }
        
        // ======================
        // CONNECTION CLOSED
        // ======================

        if (connection === "close") {
            const statusCode =
                lastDisconnect?.error?.output?.statusCode;
            const disconnectMsg =
                lastDisconnect?.error?.message || statusCode || "unknown";

            clearBotTimers();
            global.BOT_ACTIVE = false;
            isStarting = false;
            fs.writeFileSync("bot_status.txt", "OFFLINE");

            if (sock === currentSock) {
                sock = null;
            }
            cleanupSocket(currentSock);

            if (manualStop) {
                console.log("🛑 Bot dihentikan manual — tidak reconnect otomatis.");
                return;
            }

            if (statusCode === DisconnectReason.restartRequired) {
                console.log("🔄 Pairing selesai, menghubungkan ulang ke WhatsApp...");
                reconnectTimer = setTimeout(() => {
                    reconnectTimer = null;
                    startBot().catch((e) => console.warn("⚠️ Reconnect gagal:", e.message));
                }, 1000);
            } else if (statusCode === DisconnectReason.connectionReplaced) {
                console.log("⚠️ Koneksi WhatsApp digantikan sesi lain — auto-reconnect dihentikan.");
            } else if (statusCode === DisconnectReason.loggedOut || statusCode === DisconnectReason.badSession) {
                console.log("⚠️ WhatsApp logout/sesi tidak valid. Membersihkan sesi lama & menyiapkan QR baru...");
                groupMetadataCache.clear();
                await clearSessionData();
                reconnectTimer = setTimeout(() => {
                    reconnectTimer = null;
                    startBot().catch((e) => console.warn("⚠️ Gagal membuat QR baru:", e.message));
                }, 2000);
            } else {
                console.log(`❌ Koneksi terputus (${disconnectMsg})`);
                console.log("🔄 Mencoba menghubungkan ulang dalam 5 detik...");

                reconnectTimer = setTimeout(() => {
                    reconnectTimer = null;
                    startBot().catch((e) => console.warn("⚠️ Reconnect gagal:", e.message));
                }, 5000);
            }
        }

        // ======================
        // CONNECTION OPEN
        // ======================

        if (connection === "open") {
            console.log("✅ WhatsApp berhasil terhubung!");

            global.BOT_ACTIVE = true;
            isStarting = false;
            qrGlobal = "";
            qrDataUrlCache = null;
            qrUpdatedAt = null;
            fs.writeFileSync("bot_status.txt", "RUNNING");

            if (global.qrResetTimeout) {
                clearTimeout(global.qrResetTimeout);
                global.qrResetTimeout = null;
            }

            startScheduler();
            if (groupRefreshTimer) clearTimeout(groupRefreshTimer);
            groupRefreshTimer = setTimeout(() => {
                groupRefreshTimer = null;
                if (sock === currentSock && global.BOT_ACTIVE) {
                    refreshGroupsNow().catch(() => {});
                }
            }, 2000);
        }
    });
    isStarting = false;
    
    
    // ======================
    // QC scheduler
    // ======================
    if (qcInterval) {
        clearInterval(qcInterval);
        qcInterval = null;
    }
    qcInterval = setInterval(async () => {
        if (!global.BOT_ACTIVE || !sock) return;
        if (!fs.existsSync('./database/qc.json')) return;
        let qcData;
        try {
            qcData = JSON.parse(fs.readFileSync('./database/qc.json', 'utf8'));
        } catch {
            return;
        }
        const now = new Date();
        const jam = now.toTimeString().slice(0, 5);

        for (const groupId in qcData) {
            const qcs = qcData[groupId];
            if (!Array.isArray(qcs)) continue;
            const qcNow = qcs.filter(q => q.time === jam);
            if (qcNow.length === 0) continue;

            try {
                const metadata = await getGroupMetadataSafe(sock, groupId);
                if (!metadata) continue;
                const mentions = metadata.participants.map(p => p.id);

                for (const qc of qcNow) {
                    const text = `*📢 ${qc.title.toUpperCase()}*\n_${qc.time} WIB_\n\n${qc.content}`;
                    await safeSendMessage(sock, groupId, { text, mentions });
                }
            } catch (err) { console.error(`❌ Gagal kirim QC ke grup ${groupId}:`, err.message); }
        }
    }, 60 * 1000);

    // ======================
    // Group participant update
    // ======================
    currentSock.ev.on("group-participants.update", async (update) => {
        if (update?.id) {
            groupMetadataCache.delete(update.id);
            invalidateGroupCache(update.id);
        }
        if (!isReady || !BOT_ACTIVE) return;

        const { id, participants, action } = update;

        try {

            const groupMeta = await getGroupMetadataSafe(sock, id)
            if (!groupMeta) return

            const groupName = groupMeta.subject
            const groupConfig = getGroupConfig()

            if (!groupConfig[id]?.notif) return

            for (const p of participants) {

                const participant = typeof p === "string" ? p : p.id
                const userTag = `@${participant.split("@")[0].split(":")[0]}`

                if (action === "add") {

                    const template = groupConfig[id]?.introcard || defaultIntroCard
                    const caption = renderIntroCard(template, { userTag, groupName }).replace(/\\n/g, '\n')

                    let groupPic
                    try {
                        groupPic = await sock.profilePictureUrl(id, "image")
                    } catch {
                        groupPic = "./bot/menu.jpg"
                    }

                    // cek apakah gambar diizinkan
                    if (groupConfig[id]?.allowImage === false) {

                        await safeSendMessage(sock, id, {
                            text: caption,
                            mentions: [participant]
                        })

                    } else {

                        await safeSendMessage(sock, id, {
                            image: { url: groupPic },
                            caption,
                            mentions: [participant],
                            systemImage: true
                        })

                    }

                } else if (action === "remove") {

                    const template = groupConfig[id]?.outcard || defaultOutCard
                    const caption = renderIntroCard(template, { userTag, groupName }).replace(/\\n/g, '\n')

                    if (groupConfig[id]?.allowImage === false) {

                        await safeSendMessage(sock, id, {
                            text: caption,
                            mentions: [participant]
                        })

                    } else {

                        let groupPic
                        try {
                            groupPic = await sock.profilePictureUrl(id, "image")
                        } catch {
                            groupPic = "./bot/menu.jpg"
                        }

                        await safeSendMessage(sock, id, {
                            image: { url: groupPic },
                            caption,
                            mentions: [participant]
                        })

                    }

                }
            }

        } catch (e) {
            console.error("❌ Error handle group update:", e)
        }
    })

    // ======================
    // Messages
    // ======================
    let processing = false
    const queue = []

    currentSock.ev.on('messages.upsert', async ({ messages }) => {
        for (const msgItem of (messages || [])) {
            if (!msgItem || !msgItem.message) continue;

            if (msgItem?.key?.id && msgItem?.message) {
                messageStore.set(msgItem.key.id, msgItem.message);
                if (messageStore.size > 2000) {
                    const firstKey = messageStore.keys().next().value;
                    messageStore.delete(firstKey);
                }
            }

            if (msgItem.key?.remoteJid === 'status@broadcast') continue;
            if (msgItem.key?.id && botSentIds.has(msgItem.key.id)) continue;
            registerLidJid(msgItem.key?.remoteJid);
            registerLidJid(msgItem.key?.participant);

            const previewText = extractMessageText(msgItem.message).trim();
            const isCmdText = previewText.length > 0 && ['!', '.', '/', '#'].includes(previewText[0]);

            // Pesan dari akun bot sendiri: abaikan balasan biasa agar tidak loop, tapi izinkan jika itu command
            if (msgItem.key?.fromMe && !isCmdText) continue;

            queue.push(msgItem);
        }

        if (processing) return;
        processing = true;

        while (queue.length) {
            const m = queue.shift();
            try {
                await antiStatusMention({
                    sock: currentSock,
                    msg: m,
                    groupConfig: getGroupConfig()
                });

                const incomingText = extractMessageText(m.message).trim();
                const isCommand = incomingText.length > 0 && ['!', '.', '/', '#'].includes(incomingText[0]);
                if (!global.BOT_ACTIVE && isCommand) {
                    await currentSock.sendMessage(m.key.remoteJid, {
                        text: '⚠️ Bot sedang OFF. Tidak bisa menerima command.'
                    });
                    continue;
                }

                await messageHandler(m, currentSock);
            } catch (e) {
                console.log("Handler error:", e?.stack || e);
            }
        }

        processing = false;
    });
    } catch (err) {
        isStarting = false;
        global.BOT_ACTIVE = false;
        fs.writeFileSync("bot_status.txt", "OFFLINE");
        throw err;
    }
}

function updateStatusFile(status) {
    try {
        fs.writeFileSync('./bot_status.txt', status, 'utf8');
    } catch (err) {
        console.error("❌ Gagal memperbarui status:", err.message);
    }
}

// Aktifkan bridge perintah dashboard (polling setiap 2 detik)
startDashboardBridge({
    getSock: () => sock,
    onStartBot: () => startBot(),
    onStopBot: () => stopBot()
});

// ======================
// Tampilan awal di console
// ======================
console.log(chalk.cyan(figlet.textSync("MR.A BOT", { horizontalLayout: "default" })));
console.log(chalk.green(`⏰ ${moment().format("LLLL")}`));
console.log(chalk.yellow("🔄 Memulai bot..."));

// ======================
// Jalankan bot
// ======================
startBot().catch((err) => {
    global.BOT_ACTIVE = false;
    fs.writeFileSync("bot_status.txt", "OFFLINE");
    console.warn("⚠️ Bot WhatsApp gagal start (server API tetap berjalan):", err.message);
});
