import { execFile } from "child_process";
import fs from "fs";
import path from "path";
import util from "util";
import { getSenderRawId, resolveToMainId } from "../moduls/user.js";
import {
    downloadSocialMedia,
    downloadMusic,
    extractUrl,
    detectPlatform,
    platformLabel,
    safeUnlink,
    sanitizeFileName
} from "../lib/socialDownloader.js";
import { card, rows, formatLimit } from "../lib/ui.js";

const execFilePromise = util.promisify(execFile);
const pythonCmd = process.platform === "win32" ? "py" : "python3";
const downloadingUsers = new Set();

/* ===================== HELPERS ===================== */

function formatDuration(sec = 0) {
    const total = Math.max(0, Math.floor(Number(sec) || 0));
    if (!total) return "-";
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    return `${m}:${String(s).padStart(2, "0")}`;
}

function readUsersDB() {
    try {
        if (fs.existsSync("./database/user.json")) {
            return JSON.parse(fs.readFileSync("./database/user.json", "utf-8") || "{}");
        }
    } catch { }
    return {};
}

function writeUsersDB(users) {
    fs.writeFileSync("./database/user.json", JSON.stringify(users, null, 2));
}

function formatNumber(n) {
    const num = Number(n || 0);
    if (!num) return "0";
    return num.toLocaleString("id-ID");
}

function buildMediaCaption(meta = {}) {
    const label = platformLabel(meta.platform);
    const title = String(meta.title || "-").replace(/\s+/g, " ").trim().slice(0, 140) || "-";
    const uploader = String(meta.uploader || label).trim().slice(0, 60) || label;

    const infoRows = [
        ["Judul", title],
        ["Kreator", uploader]
    ];
    if (meta.duration > 0) infoRows.push(["Durasi", formatDuration(meta.duration)]);
    if (meta.views > 0) infoRows.push(["Views", formatNumber(meta.views)]);

    return card(`📥 ${label.toUpperCase()} DOWNLOADER`, rows(infoRows));
}

/* ===================== DOWNLOADER (VIDEO / FOTO / AUDIO) ===================== */

export async function downloaderCommand({ sock, msg, from, text, forceMode = null }) {
    const url = extractUrl(text, msg);

    if (!url || !/^https?:\/\/\S+/i.test(url)) {
        return sock.sendMessage(from, {
            text: card("📥 DOWNLOADER SOSMED", [
                "Masukkan atau reply pesan yang berisi link!",
                "",
                "• *.media <link>* — otomatis (TikTok/IG/FB/YT/X)",
                "• *.tt <link>* — TikTok (no watermark / slide)",
                "• *.ig <link>* — Instagram (Reels / Post / Carousel)",
                "• *.fb <link>* — Facebook (Video / Reels / fb.watch)",
                "• *.yt <link>* — YouTube Video / Shorts",
                "• *.mp3 <link / judul>* — audio MP3",
                "",
                "_Tambahkan kata *audio* di akhir untuk mengambil MP3 saja._"
            ])
        }, { quoted: msg });
    }

    const wantsAudio =
        forceMode === "audio" ||
        /\s+(audio|mp3|musik|lagu)\s*$/i.test(String(text || ""));
    const mode = wantsAudio ? "audio" : "auto";

    const rawId = getSenderRawId(msg);
    const userId = resolveToMainId(rawId);
    const users = readUsersDB();
    const user = users[userId];

    if (!user) {
        return sock.sendMessage(from, {
            text: card("🚫 BELUM TERDAFTAR", [
                "Daftar dulu untuk menggunakan downloader.",
                "Ketik: *.daftar Nama | Umur*"
            ])
        }, { quoted: msg });
    }

    if (typeof user.Vidlimit !== "number") user.Vidlimit = 0;

    if (user.Vidlimit <= 0) {
        return sock.sendMessage(from, {
            text: card("🚫 LIMIT HABIS", [
                `Limit download kamu: *${formatLimit(user.Vidlimit)}*`,
                "Klaim bonus harian dengan *.lmclaim*."
            ])
        }, { quoted: msg });
    }

    if (downloadingUsers.has(userId)) {
        return sock.sendMessage(from, {
            text: card("⏳ SEDANG MENGUNDUH", [
                "Tunggu sebentar, unduhan sebelumnya masih diproses."
            ])
        }, { quoted: msg });
    }

    downloadingUsers.add(userId);
    const platform = detectPlatform(url);
    const downloadedFiles = [];

    await sock.sendMessage(from, {
        react: { text: "⏳", key: msg.key }
    });

    try {
        const result = await downloadSocialMedia(url, { mode });
        const files = Array.isArray(result?.files) ? result.files : [];
        downloadedFiles.push(...files);

        if (files.length === 0) {
            throw new Error(`Tidak ada file media dari ${platformLabel(platform)}.`);
        }

        const caption = buildMediaCaption({ ...result.meta, platform: result.meta?.platform || platform });

        if (result.type === "audio") {
            const audioPath = files[0];
            await sock.sendMessage(from, {
                audio: fs.readFileSync(audioPath),
                mimetype: "audio/mpeg",
                fileName: `${sanitizeFileName(result.meta?.title || "audio")}.mp3`
            }, { quoted: msg });
        } else if (result.type === "images" && files.length > 1) {
            for (let i = 0; i < files.length; i++) {
                const filePath = files[i];
                if (!fs.existsSync(filePath)) continue;
                await sock.sendMessage(
                    from,
                    i === 0
                        ? { image: fs.readFileSync(filePath), caption }
                        : { image: fs.readFileSync(filePath) },
                    i === 0 ? { quoted: msg } : undefined
                );
                await new Promise(resolve => setTimeout(resolve, 250));
            }
        } else {
            const filePath = files[0];
            const ext = path.extname(filePath).toLowerCase();
            const isVideo = result.type === "video" || /\.(mp4|mov|mkv|webm)$/i.test(ext);

            if (isVideo) {
                await sock.sendMessage(from, {
                    video: fs.readFileSync(filePath),
                    caption,
                    mimetype: "video/mp4"
                }, { quoted: msg });
            } else {
                const imgMime =
                    ext === ".png" ? "image/png" :
                        ext === ".webp" ? "image/webp" : "image/jpeg";
                await sock.sendMessage(from, {
                    image: fs.readFileSync(filePath),
                    caption,
                    mimetype: imgMime
                }, { quoted: msg });
            }
        }

        user.Vidlimit -= 1;
        users[userId] = user;
        writeUsersDB(users);

        await sock.sendMessage(from, {
            react: { text: "✅", key: msg.key }
        });
    } catch (err) {
        console.error("❌ DOWNLOAD MEDIA GAGAL:", err.message);

        await sock.sendMessage(from, {
            react: { text: "❌", key: msg.key }
        });

        await sock.sendMessage(from, {
            text: card(`❌ Gagal Download ${platformLabel(platform)}`, [err.message])
        }, { quoted: msg });
    } finally {
        for (const f of downloadedFiles) safeUnlink(f);
        downloadingUsers.delete(userId);
    }
}

/* ===================== AUDIO DOWNLOADER (!mp3 / !ytmp3 / !ttmp3) ===================== */

export async function audioDownloaderCommand({ sock, msg, from, sender, cmd, args, text }) {
    const url = extractUrl(text || args.join(" "), msg);
    if (url) {
        return downloaderCommand({ sock, msg, from, text: `${text || url}`, forceMode: "audio" });
    }
    return play(sock, msg, from, sender, cmd, args);
}

/* ===================== PLAY MUSIC (!play / !lagu / !musik) ===================== */

export async function play(sock, msg, from, sender, cmd, args) {
    const list = Array.isArray(args) ? args : [];
    const queryFromArgs = list.join(" ").trim();
    const query = queryFromArgs || extractUrl("", msg) || "";

    if (!query) {
        return sock.sendMessage(from, {
            text: card("🎵 Play Musik", [
                "Masukkan judul lagu atau link.",
                "",
                "• *.play Komang Raim Laode*",
                "• *.play https://vt.tiktok.com/...*",
                "• *.play https://youtu.be/...*"
            ])
        }, { quoted: msg });
    }

    await sock.sendMessage(from, {
        react: { text: "⏳", key: msg.key }
    });

    let audioPath = null;

    try {
        const result = await downloadMusic(query);
        audioPath = result.audioPath;
        const meta = result.meta || {};

        const infoRows = [
            ["Judul", meta.title || query],
            ["Kreator", meta.uploader || "-"],
            ["Durasi", formatDuration(meta.duration)]
        ];
        if (meta.source) infoRows.push(["Sumber", meta.source]);
        const caption = card("🎵 Play Musik", rows(infoRows));

        try {
            if (meta.thumbnail) {
                await sock.sendMessage(from, {
                    image: { url: meta.thumbnail },
                    caption
                }, { quoted: msg });
            } else {
                await sock.sendMessage(from, { text: caption }, { quoted: msg });
            }
        } catch {
            await sock.sendMessage(from, { text: caption }, { quoted: msg }).catch(() => { });
        }

        if (!audioPath || !fs.existsSync(audioPath)) {
            throw new Error("File audio tidak ditemukan.");
        }

        await sock.sendMessage(from, {
            audio: fs.readFileSync(audioPath),
            mimetype: "audio/mpeg",
            fileName: `${sanitizeFileName(meta.title || query)}.mp3`
        }, { quoted: msg });

        await sock.sendMessage(from, {
            react: { text: "✅", key: msg.key }
        });
    } catch (err) {
        console.error("❌ PLAY MUSIC GAGAL:", err.message);

        await sock.sendMessage(from, {
            react: { text: "❌", key: msg.key }
        });

        await sock.sendMessage(from, {
            text: card("❌ Gagal Memutar Lagu", [err.message])
        }, { quoted: msg });
    } finally {
        safeUnlink(audioPath);
    }
}

/* ===================== DOWNLOAD APK (!apk) ===================== */

export async function Apk(sock, msg, from, sender, cmd, args) {
    if (msg.key.fromMe) return;

    const appName = (Array.isArray(args) ? args.join(" ") : "").trim();

    if (!appName) {
        return sock.sendMessage(from, {
            text: "❌ Contoh: *!apk WhatsApp*"
        }, { quoted: msg });
    }

    await sock.sendMessage(from, {
        react: { text: "⏳", key: msg.key }
    });

    let apkPath = null;

    try {
        const { stdout, stderr } = await execFilePromise(
            pythonCmd,
            ["./moduls/downloader_apk.py", appName],
            { maxBuffer: 50 * 1024 * 1024, timeout: 120000 }
        );

        if (stderr) {
            console.error("APK STDERR:", stderr);
        }

        apkPath = stdout.trim();

        if (!apkPath || !fs.existsSync(apkPath)) {
            await sock.sendMessage(from, { react: { text: "❌", key: msg.key } });
            return sock.sendMessage(from, {
                text: "❌ APK gagal diunduh."
            }, { quoted: msg });
        }

        const fileSizeMB = fs.statSync(apkPath).size / (1024 * 1024);

        if (fileSizeMB > 100) {
            return sock.sendMessage(from, {
                text: `⚠️ APK terlalu besar (${fileSizeMB.toFixed(1)} MB). WA tidak mendukung.`
            }, { quoted: msg });
        }

        await sock.sendMessage(from, {
            document: fs.readFileSync(apkPath),
            mimetype: "application/vnd.android.package-archive",
            fileName: `${sanitizeFileName(appName)}.apk`,
            caption: `📦 *${appName}* (${fileSizeMB.toFixed(1)} MB)`
        }, { quoted: msg });

        await sock.sendMessage(from, {
            react: { text: "✅", key: msg.key }
        });
    } catch (err) {
        console.error("❌ DOWNLOAD APK GAGAL:", err.message);

        await sock.sendMessage(from, {
            react: { text: "❌", key: msg.key }
        });

        await sock.sendMessage(from, {
            text: "⚠️ Terjadi kesalahan saat download APK (pastikan modul Python APK tersedia di server)."
        }, { quoted: msg });
    } finally {
        safeUnlink(apkPath);
    }
}
