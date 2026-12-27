import fs from "fs";
import path from "path";
import crypto from "crypto";
import { execFile } from "child_process";
import util from "util";
import { pipeline } from "stream/promises";
import axios from "axios";
import yts from "yt-search";
import { Ytdl, Quality } from "@distube/ytdl-core";
import { snapsave } from "snapsave-media-downloader";

const execFilePromise = util.promisify(execFile);
const pythonCmd = process.platform === "win32" ? "py" : "python3";

export const DOWNLOAD_DIR = path.resolve("./videos");
export const AUDIO_TMP_DIR = path.resolve("./tmp/audios");
export const MAX_MEDIA_MB = 60;

const BROWSER_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MOBILE_UA =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
fs.mkdirSync(AUDIO_TMP_DIR, { recursive: true });

/* ===================== HELPERS ===================== */

export function safeUnlink(filePath) {
    try {
        if (filePath && fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }
    } catch { }
}

function uniquePath(dir, ext) {
    const id = crypto.randomBytes(6).toString("hex");
    return path.join(dir, `dl_${Date.now()}_${id}${ext}`);
}

export function sanitizeFileName(name) {
    return String(name || "media")
        .replace(/[\p{Extended_Pictographic}\p{Emoji}\u200d]+/gu, "")
        .replace(/[^a-zA-Z0-9\s._-]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80) || "media";
}

function getQuotedText(msg) {
    const m = msg?.message;
    if (!m) return "";
    const outerKey = Object.keys(m)[0];
    const ctx = m[outerKey]?.contextInfo;
    const quoted = ctx?.quotedMessage;
    if (!quoted) return "";
    const q = quoted.ephemeralMessage?.message || quoted;
    return (
        q.conversation ||
        q.extendedTextMessage?.text ||
        q.imageMessage?.caption ||
        q.videoMessage?.caption ||
        ""
    );
}

export function extractUrl(text, msg) {
    const regex = /(https?:\/\/[^\s<>"{}|\\^`[\]]+)/i;
    const fromText = String(text || "").match(regex);
    if (fromText) return fromText[1].replace(/[),.;]+$/, "");
    const fromQuoted = getQuotedText(msg).match(regex);
    if (fromQuoted) return fromQuoted[1].replace(/[),.;]+$/, "");
    return null;
}

export function detectPlatform(url) {
    const lower = String(url || "").toLowerCase();
    if (/(tiktok\.com|vt\.tiktok\.com|vm\.tiktok\.com)/.test(lower)) return "tiktok";
    if (/(instagram\.com|instagr\.am)/.test(lower)) return "instagram";
    if (/(facebook\.com|fb\.watch|fb\.com|fb\.gg)/.test(lower)) return "facebook";
    if (/(youtube\.com|youtu\.be|music\.youtube\.com)/.test(lower)) return "youtube";
    if (/(twitter\.com|x\.com|t\.co)/.test(lower)) return "twitter";
    return "other";
}

export function platformLabel(platform) {
    switch (platform) {
        case "tiktok": return "TikTok";
        case "instagram": return "Instagram";
        case "facebook": return "Facebook";
        case "youtube": return "YouTube";
        case "twitter": return "Twitter/X";
        default: return "Media";
    }
}

export function normalizeYouTubeUrl(url) {
    try {
        const parsed = new URL(url);
        const host = parsed.hostname.toLowerCase();
        let videoId = null;

        if (host.includes("youtu.be")) {
            videoId = parsed.pathname.replace(/^\/+/, "").split("/")[0];
        } else if (host.includes("youtube.com") || host.includes("youtube-nocookie.com")) {
            if (parsed.pathname === "/watch") {
                videoId = parsed.searchParams.get("v");
            } else {
                const match = parsed.pathname.match(/^\/(shorts|embed|live|v)\/([^/?#]+)/);
                if (match) videoId = match[2];
            }
        }

        if (videoId && /^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
            return `https://www.youtube.com/watch?v=${videoId}`;
        }
    } catch { }
    return url;
}

export async function expandShortUrl(url) {
    const normalizedYt = normalizeYouTubeUrl(url);
    if (normalizedYt !== url) return normalizedYt;

    const platform = detectPlatform(url);
    if (platform === "youtube") return normalizedYt;

    const shouldExpand =
        /vt\.tiktok\.com|vm\.tiktok\.com|tiktok\.com\/t\/|fb\.watch|facebook\.com\/share\/|instagr\.am|t\.co/i.test(url);
    if (!shouldExpand) return url;

    try {
        const res = await axios.get(url, {
            maxRedirects: 10,
            timeout: 12000,
            responseType: "stream",
            validateStatus: (s) => s >= 200 && s < 400,
            headers: { "User-Agent": BROWSER_UA }
        });
        const finalUrl = res.request?.res?.responseUrl || url;
        try { res.data?.destroy?.(); } catch { }
        return finalUrl;
    } catch (err) {
        const redirectUrl = err?.response?.headers?.location;
        if (redirectUrl) {
            try { return new URL(redirectUrl, url).href; } catch { }
        }
        return url;
    }
}

function loadNetscapeCookieHeader(filePath, domainFilter) {
    try {
        if (!fs.existsSync(filePath)) return "";
        const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
        const pairs = [];
        for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("#")) continue;
            const parts = trimmed.split("\t");
            if (parts.length < 7) continue;
            const [domain, , , , , name, value] = parts;
            if (!domainFilter || domain.toLowerCase().includes(domainFilter.toLowerCase())) {
                if (name) pairs.push(`${name}=${value}`);
            }
        }
        return pairs.join("; ");
    } catch {
        return "";
    }
}

function assertFileSize(filePath, maxMb = MAX_MEDIA_MB) {
    if (!filePath || !fs.existsSync(filePath)) {
        throw new Error("File hasil unduhan tidak ditemukan.");
    }
    const stat = fs.statSync(filePath);
    if (stat.size === 0) {
        safeUnlink(filePath);
        throw new Error("File hasil unduhan kosong.");
    }
    const sizeMb = stat.size / (1024 * 1024);
    if (sizeMb > maxMb) {
        safeUnlink(filePath);
        throw new Error(`Ukuran file terlalu besar (${sizeMb.toFixed(1)} MB). Maksimal ${maxMb} MB untuk WhatsApp.`);
    }
    return sizeMb;
}

async function downloadUrlToFile(url, outputPath, headers = {}, timeoutMs = 45000) {
    const res = await axios.get(url, {
        responseType: "stream",
        timeout: timeoutMs,
        maxRedirects: 10,
        headers: {
            "User-Agent": BROWSER_UA,
            ...headers
        }
    });

    const contentLength = Number(res.headers["content-length"] || 0);
    if (contentLength > MAX_MEDIA_MB * 1024 * 1024 * 1.35) {
        try { res.data?.destroy?.(); } catch { }
        throw new Error(`Ukuran media terlalu besar (${(contentLength / (1024 * 1024)).toFixed(1)} MB).`);
    }

    await pipeline(res.data, fs.createWriteStream(outputPath));
    return {
        path: outputPath,
        contentType: String(res.headers["content-type"] || "").toLowerCase()
    };
}

function detectExtensionFromBuffer(filePath, contentType = "", fallback = ".mp4") {
    if (contentType.includes("image/png")) return ".png";
    if (contentType.includes("image/webp")) return ".webp";
    if (contentType.includes("image/jpeg") || contentType.includes("image/jpg")) return ".jpg";
    if (contentType.includes("audio/mpeg") || contentType.includes("audio/mp3")) return ".mp3";
    if (contentType.includes("audio/mp4") || contentType.includes("audio/m4a")) return ".m4a";
    if (contentType.includes("video/webm")) return ".webm";

    try {
        const fd = fs.openSync(filePath, "r");
        const buf = Buffer.alloc(16);
        fs.readSync(fd, buf, 0, 16, 0);
        fs.closeSync(fd);

        if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return ".jpg";
        if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return ".png";
        if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return ".webp";
        if (buf.subarray(4, 8).toString("ascii") === "ftyp") return ".mp4";
        if (buf.subarray(0, 3).toString("ascii") === "ID3" || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return ".mp3";
    } catch { }

    return fallback;
}

/* ===================== FFMPEG HELPERS ===================== */

async function probeVideo(filePath) {
    try {
        const { stdout } = await execFilePromise("ffprobe", [
            "-v", "error",
            "-show_entries", "stream=codec_type,codec_name,width,height",
            "-of", "json",
            filePath
        ], { timeout: 15000 });
        const data = JSON.parse(stdout || "{}");
        const streams = Array.isArray(data.streams) ? data.streams : [];
        const video = streams.find(s => s.codec_type === "video");
        const audio = streams.find(s => s.codec_type === "audio");
        return {
            videoCodec: video?.codec_name || "",
            width: Number(video?.width || 0),
            height: Number(video?.height || 0),
            audioCodec: audio?.codec_name || ""
        };
    } catch {
        return null;
    }
}

export async function ensureWhatsAppMp4(inputPath) {
    const info = await probeVideo(inputPath);
    const ext = path.extname(inputPath).toLowerCase();
    const outPath = uniquePath(DOWNLOAD_DIR, ".mp4");

    const canFastCopy =
        info &&
        ext === ".mp4" &&
        info.videoCodec === "h264" &&
        (!info.audioCodec || info.audioCodec === "aac") &&
        info.width > 0 &&
        info.width <= 1280;

    if (canFastCopy) {
        try {
            await execFilePromise("ffmpeg", [
                "-y", "-i", inputPath,
                "-c", "copy",
                "-movflags", "+faststart",
                outPath
            ], { timeout: 60000 });
            if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
                safeUnlink(inputPath);
                return outPath;
            }
        } catch {
            safeUnlink(outPath);
        }
    }

    try {
        await execFilePromise("ffmpeg", [
            "-y", "-i", inputPath,
            "-c:v", "libx264",
            "-preset", "veryfast",
            "-crf", "26",
            "-pix_fmt", "yuv420p",
            "-vf", "scale='min(720,iw)':-2",
            "-c:a", "aac",
            "-b:a", "128k",
            "-movflags", "+faststart",
            outPath
        ], { timeout: 180000 });
        if (fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
            safeUnlink(inputPath);
            return outPath;
        }
    } catch {
        safeUnlink(outPath);
    }

    return inputPath;
}

export async function convertToMp3(inputPath) {
    const outPath = uniquePath(AUDIO_TMP_DIR, ".mp3");
    await execFilePromise("ffmpeg", [
        "-y", "-i", inputPath,
        "-vn",
        "-codec:a", "libmp3lame",
        "-b:a", "128k",
        outPath
    ], { timeout: 180000 });

    if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
        safeUnlink(outPath);
        throw new Error("Gagal mengonversi audio ke MP3.");
    }
    safeUnlink(inputPath);
    return outPath;
}

async function mergeVideoAndAudio(videoPath, audioPath) {
    const outPath = uniquePath(DOWNLOAD_DIR, ".mp4");
    await execFilePromise("ffmpeg", [
        "-y",
        "-i", videoPath,
        "-i", audioPath,
        "-c:v", "copy",
        "-c:a", "aac",
        "-b:a", "128k",
        "-shortest",
        "-movflags", "+faststart",
        outPath
    ], { timeout: 180000 });
    safeUnlink(videoPath);
    safeUnlink(audioPath);
    return outPath;
}

/* ===================== PLATFORM: TIKTOK ===================== */

async function downloadTikTokViaTikwm(url, mode = "auto") {
    const body = new URLSearchParams({ url, hd: "1" });
    const res = await axios.post("https://www.tikwm.com/api/", body.toString(), {
        headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": BROWSER_UA,
            "Accept": "application/json"
        },
        timeout: 20000
    });

    const data = res.data?.data;
    if (res.data?.code !== 0 || !data) {
        throw new Error(res.data?.msg || "TikWM gagal mengambil data TikTok");
    }

    const meta = {
        platform: "tiktok",
        title: data.title || "Video TikTok",
        uploader: data.author?.nickname || data.author?.unique_id || "TikTok",
        duration: Number(data.duration || 0),
        views: Number(data.play_count || 0),
        thumbnail: data.cover || data.origin_cover || null
    };

    // Audio mode
    if (mode === "audio") {
        const musicUrl = data.music_info?.play || data.music;
        if (musicUrl) {
            const rawAudio = uniquePath(AUDIO_TMP_DIR, ".mp3");
            await downloadUrlToFile(musicUrl, rawAudio, { Referer: "https://www.tiktok.com/" });
            assertFileSize(rawAudio);
            const ext = detectExtensionFromBuffer(rawAudio, "", ".mp3");
            const finalAudio = ext === ".mp3" ? rawAudio : await convertToMp3(rawAudio);
            return { type: "audio", files: [finalAudio], meta };
        }
    }

    // Slideshow images
    if (Array.isArray(data.images) && data.images.length > 0 && mode !== "audio") {
        const files = [];
        for (const imgUrl of data.images.slice(0, 10)) {
            const imgPath = uniquePath(DOWNLOAD_DIR, ".jpg");
            try {
                await downloadUrlToFile(imgUrl, imgPath, { Referer: "https://www.tiktok.com/" });
                assertFileSize(imgPath, 20);
                files.push(imgPath);
            } catch {
                safeUnlink(imgPath);
            }
        }
        if (files.length > 0) {
            return { type: "images", files, meta };
        }
    }

    // Video (no watermark)
    const videoUrl = data.hdplay || data.play || data.wmplay;
    if (!videoUrl) {
        throw new Error("URL video TikTok tidak tersedia");
    }

    const rawPath = uniquePath(DOWNLOAD_DIR, ".mp4");
    try {
        await downloadUrlToFile(videoUrl, rawPath, { Referer: "https://www.tiktok.com/" });
        if (mode === "audio") {
            const mp3 = await convertToMp3(rawPath);
            assertFileSize(mp3);
            return { type: "audio", files: [mp3], meta };
        }
        const finalVideo = await ensureWhatsAppMp4(rawPath);
        assertFileSize(finalVideo);
        return { type: "video", files: [finalVideo], meta };
    } catch (err) {
        // Retry with non-HD play URL if hdplay failed or was too large
        safeUnlink(rawPath);
        if (data.play && videoUrl !== data.play) {
            const fallbackPath = uniquePath(DOWNLOAD_DIR, ".mp4");
            await downloadUrlToFile(data.play, fallbackPath, { Referer: "https://www.tiktok.com/" });
            if (mode === "audio") {
                const mp3 = await convertToMp3(fallbackPath);
                assertFileSize(mp3);
                return { type: "audio", files: [mp3], meta };
            }
            const finalVideo = await ensureWhatsAppMp4(fallbackPath);
            assertFileSize(finalVideo);
            return { type: "video", files: [finalVideo], meta };
        }
        throw err;
    }
}

async function downloadTikTokViaTiklydown(url, mode = "auto") {
    const res = await axios.get(
        `https://api.tiklydown.eu.org/api/download?url=${encodeURIComponent(url)}`,
        { timeout: 15000, headers: { "User-Agent": BROWSER_UA } }
    );
    const d = res.data;
    const videoUrl =
        typeof d?.video === "string"
            ? d.video
            : d?.video?.noWatermark || d?.video?.watermark || d?.data?.play;
    const musicUrl = d?.music?.play_url || d?.music;
    const meta = {
        platform: "tiktok",
        title: d?.title || "Video TikTok",
        uploader: d?.author?.name || d?.author?.unique_id || "TikTok",
        duration: Number(d?.duration || 0),
        views: Number(d?.stats?.playCount || 0)
    };

    if (mode === "audio" && typeof musicUrl === "string") {
        const audioPath = uniquePath(AUDIO_TMP_DIR, ".mp3");
        await downloadUrlToFile(musicUrl, audioPath);
        assertFileSize(audioPath);
        return { type: "audio", files: [audioPath], meta };
    }

    if (!videoUrl) throw new Error("Tiklydown tidak mengembalikan video.");
    const rawPath = uniquePath(DOWNLOAD_DIR, ".mp4");
    await downloadUrlToFile(videoUrl, rawPath);
    if (mode === "audio") {
        const mp3 = await convertToMp3(rawPath);
        assertFileSize(mp3);
        return { type: "audio", files: [mp3], meta };
    }
    const finalVideo = await ensureWhatsAppMp4(rawPath);
    assertFileSize(finalVideo);
    return { type: "video", files: [finalVideo], meta };
}

/* ===================== PLATFORM: SNAPSAVE (IG / FB / TT / X) ===================== */

function normalizeMediaUrl(u) {
    if (typeof u !== "string") return "";
    let cleaned = u.trim().replace(/^httpss:\/\//i, "https://");
    if (!/^https?:\/\//i.test(cleaned)) return "";
    return cleaned;
}

function pickBestSnapsaveMedia(mediaList = []) {
    const valid = mediaList
        .map(item => item ? { ...item, url: normalizeMediaUrl(item.url) } : null)
        .filter(item => item && item.url && !item.shouldRender);
    if (valid.length === 0) return [];

    const videos = valid.filter(item => item.type === "video");
    if (videos.length > 0) {
        // Prefer 720p HD, then any HD, then first available video
        const preferred =
            videos.find(v => /720|hd/i.test(String(v.resolution || ""))) ||
            videos.find(v => /480|360|sd/i.test(String(v.resolution || ""))) ||
            videos[0];
        return [preferred];
    }

    return valid.slice(0, 10);
}

async function downloadViaSnapsave(url, platform, mode = "auto") {
    const result = await snapsave(url);
    if (!result?.success || !Array.isArray(result?.data?.media) || result.data.media.length === 0) {
        throw new Error(result?.message || `Snapsave gagal memproses link ${platformLabel(platform)}.`);
    }

    const media = pickBestSnapsaveMedia(result.data.media);
    if (media.length === 0) {
        throw new Error(`Tidak ada tautan media langsung untuk ${platformLabel(platform)}.`);
    }

    const meta = {
        platform,
        title: String(result.data.description || `Media ${platformLabel(platform)}`).slice(0, 160),
        uploader: platformLabel(platform),
        duration: 0,
        views: 0,
        thumbnail: result.data.preview || media[0]?.thumbnail || null
    };

    const isVideo = media[0].type === "video";
    if (isVideo) {
        const rawPath = uniquePath(DOWNLOAD_DIR, ".mp4");
        try {
            await downloadUrlToFile(media[0].url, rawPath, {
                Referer: platform === "facebook" ? "https://www.facebook.com/" :
                    platform === "instagram" ? "https://www.instagram.com/" :
                        "https://snapsave.app/"
            });

            if (mode === "audio") {
                const mp3 = await convertToMp3(rawPath);
                assertFileSize(mp3);
                return { type: "audio", files: [mp3], meta };
            }

            const finalVideo = await ensureWhatsAppMp4(rawPath);
            assertFileSize(finalVideo);
            return { type: "video", files: [finalVideo], meta };
        } catch (err) {
            safeUnlink(rawPath);
            // If HD failed or too large on Facebook, try SD variant
            const sdFallback = result.data.media.find(
                m => m && m.url && !m.shouldRender && m.type === "video" && m.url !== media[0].url
            );
            if (sdFallback) {
                const fallbackPath = uniquePath(DOWNLOAD_DIR, ".mp4");
                await downloadUrlToFile(sdFallback.url, fallbackPath);
                if (mode === "audio") {
                    const mp3 = await convertToMp3(fallbackPath);
                    assertFileSize(mp3);
                    return { type: "audio", files: [mp3], meta };
                }
                const finalVideo = await ensureWhatsAppMp4(fallbackPath);
                assertFileSize(finalVideo);
                return { type: "video", files: [finalVideo], meta };
            }
            throw err;
        }
    }

    // Images / Carousel
    const files = [];
    for (const item of media.slice(0, 10)) {
        const tmpPath = uniquePath(DOWNLOAD_DIR, ".jpg");
        try {
            const { contentType } = await downloadUrlToFile(item.url, tmpPath);
            const ext = detectExtensionFromBuffer(tmpPath, contentType, ".jpg");
            let finalPath = tmpPath;
            if (ext !== ".jpg") {
                const renamed = tmpPath.replace(/\.jpg$/, ext);
                fs.renameSync(tmpPath, renamed);
                finalPath = renamed;
            }
            assertFileSize(finalPath, 20);
            files.push(finalPath);
        } catch {
            safeUnlink(tmpPath);
        }
    }

    if (files.length === 0) {
        throw new Error(`Gagal mengunduh gambar dari ${platformLabel(platform)}.`);
    }

    return {
        type: files.length > 1 ? "images" : "image",
        files,
        meta
    };
}

/* ===================== PLATFORM: FACEBOOK HTML FALLBACK ===================== */

function unescapeJsonUrl(str) {
    return String(str || "")
        .replace(/\\u0025/g, "%")
        .replace(/\\u0026/g, "&")
        .replace(/\\u003C/g, "<")
        .replace(/\\u003E/g, ">")
        .replace(/\\\//g, "/")
        .replace(/&amp;/g, "&");
}

async function downloadFacebookDirect(url, mode = "auto") {
    const res = await axios.get(url, {
        timeout: 20000,
        maxRedirects: 10,
        headers: {
            "User-Agent": BROWSER_UA,
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7"
        }
    });

    const html = String(res.data || "");
    const patterns = [
        /"browser_native_hd_url":"([^"]+)"/,
        /"playable_url_quality_hd":"([^"]+)"/,
        /"browser_native_sd_url":"([^"]+)"/,
        /"playable_url":"([^"]+)"/,
        /"hd_src_no_ratelimit":"([^"]+)"/,
        /"hd_src":"([^"]+)"/,
        /"sd_src_no_ratelimit":"([^"]+)"/,
        /"sd_src":"([^"]+)"/,
        /<meta[^>]+property="og:video(?::url)?"[^>]+content="([^"]+)"/i
    ];

    let videoUrl = null;
    for (const pat of patterns) {
        const match = html.match(pat);
        if (match?.[1]) {
            videoUrl = unescapeJsonUrl(match[1]);
            break;
        }
    }

    if (!videoUrl) {
        throw new Error("Video Facebook tidak ditemukan di halaman (kemungkinan privat).");
    }

    const titleMatch = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i);
    const meta = {
        platform: "facebook",
        title: titleMatch ? unescapeJsonUrl(titleMatch[1]).slice(0, 160) : "Video Facebook",
        uploader: "Facebook",
        duration: 0,
        views: 0
    };

    const rawPath = uniquePath(DOWNLOAD_DIR, ".mp4");
    await downloadUrlToFile(videoUrl, rawPath, { Referer: "https://www.facebook.com/" });
    if (mode === "audio") {
        const mp3 = await convertToMp3(rawPath);
        assertFileSize(mp3);
        return { type: "audio", files: [mp3], meta };
    }
    const finalVideo = await ensureWhatsAppMp4(rawPath);
    assertFileSize(finalVideo);
    return { type: "video", files: [finalVideo], meta };
}

/* ===================== PLATFORM: INSTAGRAM DIRECT & COOKIE FALLBACK ===================== */

function extractInstagramMediaFromHtml(html) {
    const videos = [];
    const images = [];

    // Collect video_versions URLs (direct CDN mp4)
    for (const m of html.matchAll(/"video_versions":\[\{[^}]*?"url":"([^"]+)"/g)) {
        const u = unescapeJsonUrl(m[1]);
        if (/^https?:\/\//i.test(u)) videos.push(u);
    }
    for (const m of html.matchAll(/"video_url":"([^"]+)"/g)) {
        const u = unescapeJsonUrl(m[1]);
        if (/^https?:\/\//i.test(u)) videos.push(u);
    }
    const ogVid = html.match(/property="og:video(?::secure_url|:url)?"[^>]+content="([^"]+)"/i);
    if (ogVid?.[1]) {
        const u = unescapeJsonUrl(ogVid[1]);
        if (/^https?:\/\//i.test(u)) videos.push(u);
    }

    // Collect images if no video found
    if (videos.length === 0) {
        for (const m of html.matchAll(/"display_url":"([^"]+)"/g)) {
            const u = unescapeJsonUrl(m[1]);
            if (/^https?:\/\//i.test(u)) images.push(u);
        }
        const embImg = html.match(/class="EmbeddedMediaImage"[^>]+src="([^"]+)"/i);
        if (embImg?.[1]) images.push(unescapeJsonUrl(embImg[1]));
        const ogImg = html.match(/property="og:image"[^>]+content="([^"]+)"/i);
        if (ogImg?.[1]) images.push(unescapeJsonUrl(ogImg[1]));
    }

    const titleMatch =
        html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]+)"/i) ||
        html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/i);
    const title = titleMatch ? unescapeJsonUrl(titleMatch[1]).slice(0, 140) : "Media Instagram";

    return {
        videos: [...new Set(videos)],
        images: [...new Set(images)],
        title
    };
}

async function downloadInstagramDirect(url, mode = "auto") {
    const cleanUrl = url.split("?")[0];
    const shortcodeMatch = cleanUrl.match(/instagram\.com\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
    const embedUrl = shortcodeMatch
        ? `https://www.instagram.com/p/${shortcodeMatch[1]}/embed/captioned/`
        : cleanUrl;

    const attempts = [
        {
            url: cleanUrl,
            headers: {
                "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
            }
        },
        {
            url: embedUrl,
            headers: {
                "User-Agent": MOBILE_UA,
                "Accept": "text/html,application/xhtml+xml"
            }
        }
    ];

    const cookieHeader = loadNetscapeCookieHeader(path.resolve("./ig_cookies"), "instagram");
    if (cookieHeader) {
        attempts.push({
            url: cleanUrl,
            headers: {
                "User-Agent": BROWSER_UA,
                "Accept": "text/html,application/xhtml+xml",
                "Cookie": cookieHeader
            }
        });
    }

    for (const attempt of attempts) {
        try {
            const res = await axios.get(attempt.url, {
                timeout: 18000,
                headers: attempt.headers,
                maxRedirects: 3
            });
            const html = String(res.data || "");
            const extracted = extractInstagramMediaFromHtml(html);

            if (extracted.videos.length > 0) {
                const videoUrl = extracted.videos[0];
                const rawPath = uniquePath(DOWNLOAD_DIR, ".mp4");
                await downloadUrlToFile(videoUrl, rawPath, {
                    Referer: "https://www.instagram.com/",
                    "User-Agent": BROWSER_UA
                });
                const meta = {
                    platform: "instagram",
                    title: extracted.title,
                    uploader: "Instagram",
                    duration: 0,
                    views: 0
                };
                if (mode === "audio") {
                    const mp3 = await convertToMp3(rawPath);
                    assertFileSize(mp3);
                    return { type: "audio", files: [mp3], meta };
                }
                const finalVideo = await ensureWhatsAppMp4(rawPath);
                assertFileSize(finalVideo);
                return { type: "video", files: [finalVideo], meta };
            }

            if (extracted.images.length > 0 && mode !== "audio") {
                const files = [];
                for (const imgUrl of extracted.images.slice(0, 10)) {
                    const imgPath = uniquePath(DOWNLOAD_DIR, ".jpg");
                    try {
                        const { contentType } = await downloadUrlToFile(imgUrl, imgPath, {
                            Referer: "https://www.instagram.com/",
                            "User-Agent": BROWSER_UA
                        });
                        const ext = detectExtensionFromBuffer(imgPath, contentType, ".jpg");
                        let finalPath = imgPath;
                        if (ext !== ".jpg") {
                            const renamed = imgPath.replace(/\.jpg$/, ext);
                            fs.renameSync(imgPath, renamed);
                            finalPath = renamed;
                        }
                        assertFileSize(finalPath, 20);
                        files.push(finalPath);
                    } catch {
                        safeUnlink(imgPath);
                    }
                }
                if (files.length > 0) {
                    return {
                        type: files.length > 1 ? "images" : "image",
                        files,
                        meta: {
                            platform: "instagram",
                            title: extracted.title,
                            uploader: "Instagram",
                            duration: 0,
                            views: 0
                        }
                    };
                }
            }
        } catch {
            continue;
        }
    }

    throw new Error("Media Instagram tidak ditemukan (akun mungkin privat).");
}

/* ===================== PLATFORM: YOUTUBE (@distube/ytdl-core) ===================== */

function createYouTubeClients() {
    const cookiePath = path.resolve("./cookiesyt.txt");
    const list = [];
    if (fs.existsSync(cookiePath)) {
        try {
            const cookie = fs.readFileSync(cookiePath, "utf8");
            if (cookie.trim()) list.push(new Ytdl({ cookie, timeoutMs: 25000 }));
        } catch { }
    }
    list.push(new Ytdl({ timeoutMs: 25000 }));
    return list;
}

async function resolveYouTubeInfo(url) {
    const normalized = normalizeYouTubeUrl(url);
    const clients = createYouTubeClients();
    let lastErr = null;

    for (const yt of clients) {
        try {
            const info = await yt.getInfo(normalized);
            return { yt, info, url: normalized };
        } catch (err) {
            lastErr = err;
            const msg = String(err?.message || "");
            if (msg.includes("signed out") || err?.code === "INVALID_ARGUMENT") {
                continue;
            }
            // Retry next client without cookie if any auth/bot issue
            continue;
        }
    }
    throw lastErr || new Error("Gagal membaca info video YouTube.");
}

async function downloadYouTube(url, mode = "video") {
    const { yt, info, url: normalized } = await resolveYouTubeInfo(url);
    const vd = info.videoDetails || {};
    const meta = {
        platform: "youtube",
        title: vd.title || "Video YouTube",
        uploader: vd.author?.name || vd.ownerChannelName || "YouTube",
        duration: Number(vd.lengthSeconds || 0),
        views: Number(vd.viewCount || 0),
        thumbnail: vd.thumbnails?.[vd.thumbnails.length - 1]?.url || null,
        url: normalized
    };

    if (mode === "audio") {
        const rawAudio = uniquePath(AUDIO_TMP_DIR, ".webm");
        try {
            const stream = yt.download(info, {
                quality: Quality.HighestAudio,
                filter: { hasAudio: true, hasVideo: false }
            });
            await pipeline(stream, fs.createWriteStream(rawAudio));
            const mp3 = await convertToMp3(rawAudio);
            assertFileSize(mp3);
            return { type: "audio", files: [mp3], meta };
        } catch (err) {
            safeUnlink(rawAudio);
            throw err;
        }
    }

    // Try progressive MP4 (video + audio together) first for speed
    const progressive = (info.formats || [])
        .filter(f => f.hasVideo && f.hasAudio && f.container === "mp4")
        .sort((a, b) => (Number(b.height || 0) - Number(a.height || 0)));

    const chosenProg =
        progressive.find(f => Number(f.height || 0) <= 720) ||
        progressive[0];

    if (chosenProg) {
        const rawPath = uniquePath(DOWNLOAD_DIR, ".mp4");
        try {
            const stream = yt.download(info, { format: chosenProg });
            await pipeline(stream, fs.createWriteStream(rawPath));
            const finalVideo = await ensureWhatsAppMp4(rawPath);
            assertFileSize(finalVideo);
            return { type: "video", files: [finalVideo], meta };
        } catch {
            safeUnlink(rawPath);
        }
    }

    // Fallback: download separate video + audio and merge with ffmpeg
    const videoPath = uniquePath(DOWNLOAD_DIR, ".mp4");
    const audioPath = uniquePath(AUDIO_TMP_DIR, ".m4a");
    try {
        const vStream = yt.download(info, {
            quality: Quality.HighestVideo,
            filter: { hasVideo: true, hasAudio: false }
        });
        const aStream = yt.download(info, {
            quality: Quality.HighestAudio,
            filter: { hasAudio: true, hasVideo: false }
        });
        await Promise.all([
            pipeline(vStream, fs.createWriteStream(videoPath)),
            pipeline(aStream, fs.createWriteStream(audioPath))
        ]);
        const merged = await mergeVideoAndAudio(videoPath, audioPath);
        const finalVideo = await ensureWhatsAppMp4(merged);
        assertFileSize(finalVideo);
        return { type: "video", files: [finalVideo], meta };
    } catch (err) {
        safeUnlink(videoPath);
        safeUnlink(audioPath);
        throw err;
    }
}

/* ===================== PYTHON YT-DLP FALLBACK ===================== */

async function hasPythonYtDlp() {
    try {
        await execFilePromise(pythonCmd, ["-c", "import yt_dlp"], { timeout: 5000 });
        return true;
    } catch {
        return false;
    }
}

async function downloadViaPython(url, platform, mode = "auto") {
    if (!(await hasPythonYtDlp())) {
        throw new Error("yt-dlp tidak tersedia di server.");
    }

    if (mode === "audio") {
        const { stdout } = await execFilePromise(
            pythonCmd,
            [path.resolve("./moduls/downloader_lagu.py"), url],
            { maxBuffer: 50 * 1024 * 1024, timeout: 180000 }
        );
        const mp3Match = stdout.match(/::SUCCESS::(.+)/);
        const titleMatch = stdout.match(/::TITLE::(.+)/);
        const uploaderMatch = stdout.match(/::UPLOADER::(.+)/);
        const thumbMatch = stdout.match(/::THUMB::(.+)/);
        const durMatch = stdout.match(/::DURATION::(.+)/);
        const filePath = mp3Match?.[1]?.trim();
        if (!filePath || !fs.existsSync(filePath)) {
            throw new Error("Python gagal mengunduh audio.");
        }
        assertFileSize(filePath);
        return {
            type: "audio",
            files: [filePath],
            meta: {
                platform,
                title: titleMatch?.[1]?.trim() || "Audio",
                uploader: uploaderMatch?.[1]?.trim() || platformLabel(platform),
                duration: parseInt(durMatch?.[1] || "0", 10) || 0,
                thumbnail: thumbMatch?.[1]?.trim() || null
            }
        };
    }

    const { stdout } = await execFilePromise(
        pythonCmd,
        [path.resolve("./moduls/downloader.py"), url],
        { maxBuffer: 50 * 1024 * 1024, timeout: 180000 }
    );

    let files = [];
    let singleFile = null;
    let info = {};
    for (const line of stdout.split(/\r?\n/)) {
        if (line.startsWith("::FILES::")) {
            try { files = JSON.parse(line.replace("::FILES::", "")); } catch { }
        } else if (line.startsWith("::FILE::")) {
            singleFile = line.replace("::FILE::", "").trim();
        } else if (line.startsWith("::INFO::")) {
            try { info = JSON.parse(line.replace("::INFO::", "")); } catch { }
        }
    }

    const meta = {
        platform,
        title: info.title || `Media ${platformLabel(platform)}`,
        uploader: info.uploader || platformLabel(platform),
        duration: Number(info.duration || 0),
        views: Number(info.view_count || 0),
        thumbnail: info.thumbnail || null
    };

    if (files.length > 0) {
        const valid = files.filter(f => f && fs.existsSync(f));
        if (valid.length > 0) {
            return { type: "images", files: valid, meta };
        }
    }

    if (singleFile && fs.existsSync(singleFile)) {
        const ext = path.extname(singleFile).toLowerCase();
        const isVideo = /\.(mp4|mkv|webm|mov)$/i.test(ext);
        assertFileSize(singleFile);
        return {
            type: isVideo ? "video" : "image",
            files: [singleFile],
            meta
        };
    }

    throw new Error("Python tidak mengembalikan file media.");
}

/* ===================== UNIFIED PUBLIC API ===================== */

export async function downloadSocialMedia(rawUrl, { mode = "auto" } = {}) {
    const url = await expandShortUrl(rawUrl);
    const platform = detectPlatform(url);
    const errors = [];

    const tryStep = async (name, fn) => {
        try {
            return await fn();
        } catch (err) {
            const msg = err?.message || String(err);
            errors.push(`${name}: ${msg}`);
            console.error(`[DL ${platform}/${name}]`, msg);
            return null;
        }
    };

    if (platform === "tiktok") {
        return (
            await tryStep("tikwm", () => downloadTikTokViaTikwm(url, mode)) ||
            await tryStep("snapsave", () => downloadViaSnapsave(url, platform, mode)) ||
            await tryStep("tiklydown", () => downloadTikTokViaTiklydown(url, mode)) ||
            await tryStep("yt-dlp", () => downloadViaPython(url, platform, mode)) ||
            throwFriendlyError(platform, errors)
        );
    }

    if (platform === "instagram") {
        return (
            await tryStep("ig-direct", () => downloadInstagramDirect(url, mode)) ||
            await tryStep("snapsave", () => downloadViaSnapsave(url, platform, mode)) ||
            await tryStep("yt-dlp", () => downloadViaPython(url, platform, mode)) ||
            throwFriendlyError(platform, errors)
        );
    }

    if (platform === "facebook") {
        return (
            await tryStep("snapsave", () => downloadViaSnapsave(url, platform, mode)) ||
            await tryStep("fb-direct", () => downloadFacebookDirect(url, mode)) ||
            await tryStep("yt-dlp", () => downloadViaPython(url, platform, mode)) ||
            throwFriendlyError(platform, errors)
        );
    }

    if (platform === "youtube") {
        const ytMode = mode === "audio" ? "audio" : "video";
        const directRes =
            await tryStep("ytdl-core", () => downloadYouTube(url, ytMode)) ||
            await tryStep("yt-dlp", () => downloadViaPython(url, platform, ytMode));
        if (directRes) return directRes;

        if (ytMode === "audio") {
            const fallbackAudio = await tryStep("audio-fallback", async () => {
                const videoIdMatch = normalizeYouTubeUrl(url).match(/[?&]v=([a-zA-Z0-9_-]{6,20})/);
                let title = "";
                let uploader = "";
                let duration = 0;
                let thumbnail = null;
                if (videoIdMatch) {
                    const info = await yts({ videoId: videoIdMatch[1] }).catch(() => null);
                    if (info?.title) {
                        title = info.title;
                        uploader = info.author?.name || "";
                        duration = Number(info.seconds || 0);
                        thumbnail = info.thumbnail || info.image || null;
                    }
                }
                if (!title) throw new Error("Judul video YouTube tidak dapat dibaca.");
                const res = await resolveFallbackAudio({
                    title,
                    uploader,
                    duration,
                    thumbnail,
                    url
                });
                return {
                    type: "audio",
                    files: [res.audioPath],
                    meta: {
                        platform: "youtube",
                        ...res.meta
                    }
                };
            });
            if (fallbackAudio) return fallbackAudio;
        }

        return throwFriendlyError(platform, errors);
    }

    // Twitter/X or other supported sites
    if (platform === "twitter") {
        return (
            await tryStep("snapsave", () => downloadViaSnapsave(url, platform, mode)) ||
            await tryStep("yt-dlp", () => downloadViaPython(url, platform, mode)) ||
            throwFriendlyError(platform, errors)
        );
    }

    return (
        await tryStep("yt-dlp", () => downloadViaPython(url, platform, mode)) ||
        await tryStep("snapsave", () => downloadViaSnapsave(url, platform, mode)) ||
        throwFriendlyError(platform, errors)
    );
}

function throwFriendlyError(platform, errors = []) {
    const joined = errors.join(" | ").toLowerCase();
    if (platform === "youtube" && (joined.includes("bot") || joined.includes("sign in") || joined.includes("signed out"))) {
        throw new Error(
            "YouTube meminta verifikasi login/anti-bot dari server ini. Perbarui file cookiesyt.txt atau coba unduh dari link TikTok/IG/FB."
        );
    }
    if (joined.includes("terlalu besar")) {
        const sizeErr = errors.find(e => e.toLowerCase().includes("terlalu besar"));
        throw new Error(sizeErr.split(": ").slice(1).join(": ") || "Ukuran media melebihi batas WhatsApp.");
    }
    if (platform === "instagram" || platform === "facebook") {
        throw new Error(
            `Gagal mengunduh dari ${platformLabel(platform)}. Pastikan postingan bersifat publik dan link lengkap/valid.`
        );
    }
    if (platform === "tiktok") {
        throw new Error(
            "Gagal mengunduh dari TikTok. Pastikan video tidak privat atau dihapus, lalu coba lagi."
        );
    }
    throw new Error(`Gagal mengunduh media dari ${platformLabel(platform)}. Periksa kembali link atau coba beberapa saat lagi.`);
}

export async function searchYouTubeVideo(query, { maxDurationSec = 0 } = {}) {
    const result = await yts(query);
    const videos = Array.isArray(result?.videos) ? result.videos : [];
    if (videos.length === 0) return null;

    if (maxDurationSec > 0) {
        const short = videos.find(v => Number(v.seconds || 0) > 0 && Number(v.seconds) <= maxDurationSec);
        if (short) return short;
    }
    return videos[0];
}

/* ===================== COOKIELESS AUDIO FALLBACKS (LOCAL + SOUNDCLOUD) ===================== */

const STOP_WORDS = new Set([
    "official", "video", "music", "audio", "lyric", "lyrics", "lirik", "lagu",
    "mv", "hd", "4k", "ft", "feat", "featuring", "by", "full", "version", "mp3", "the"
]);
const UNWANTED_MODIFIERS = [
    "cover", "metal", "punk", "remix", "dj", "slowed", "reverb", "nightcore",
    "karaoke", "instrumental", "sped up", "speed up", "jedag", "koplo", "acoustic", "live"
];

let cachedScClientId = null;
let cachedScClientIdAt = 0;

function tokenizeTitle(str = "") {
    return String(str || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter(w => w.length >= 2 && !STOP_WORDS.has(w));
}

async function getSoundCloudClientId(forceRefresh = false) {
    if (!forceRefresh && cachedScClientId && Date.now() - cachedScClientIdAt < 6 * 3600 * 1000) {
        return cachedScClientId;
    }
    const page = await axios.get("https://soundcloud.com/", {
        timeout: 12000,
        headers: { "User-Agent": BROWSER_UA }
    });
    const scripts = [...String(page.data || "").matchAll(/src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)]
        .map(m => m[1])
        .reverse();

    for (const scriptUrl of scripts.slice(0, 10)) {
        try {
            const jsRes = await axios.get(scriptUrl, { timeout: 10000, headers: { "User-Agent": BROWSER_UA } });
            const match = String(jsRes.data || "").match(/client_id:"([a-zA-Z0-9]{32})"/);
            if (match?.[1]) {
                cachedScClientId = match[1];
                cachedScClientIdAt = Date.now();
                return cachedScClientId;
            }
        } catch {
            continue;
        }
    }
    throw new Error("Gagal mengambil akses SoundCloud.");
}

async function downloadAudioFromSoundCloud(query, targetDurationSec = 0) {
    const cleanQuery = String(query || "")
        .replace(/\([^)]*(?:official|video|lyric|mv|audio|hd|4k)[^)]*\)/gi, "")
        .replace(/\[[^\]]*(?:official|video|lyric|mv|audio|hd|4k)[^\]]*\]/gi, "")
        .replace(/\s+/g, " ")
        .trim() || String(query || "").trim();

    const queryLower = cleanQuery.toLowerCase();
    const queryTokens = tokenizeTitle(cleanQuery);

    let clientId = await getSoundCloudClientId(false);
    let sr;
    try {
        sr = await axios.get("https://api-v2.soundcloud.com/search/tracks", {
            params: { q: cleanQuery, client_id: clientId, limit: 15 },
            timeout: 12000,
            headers: { "User-Agent": BROWSER_UA }
        });
    } catch (err) {
        if (err?.response?.status === 401 || err?.response?.status === 403) {
            clientId = await getSoundCloudClientId(true);
            sr = await axios.get("https://api-v2.soundcloud.com/search/tracks", {
                params: { q: cleanQuery, client_id: clientId, limit: 15 },
                timeout: 12000,
                headers: { "User-Agent": BROWSER_UA }
            });
        } else {
            throw err;
        }
    }

    const candidates = (sr.data?.collection || []).filter(t => {
        if (!t || !Array.isArray(t.media?.transcodings) || t.media.transcodings.length === 0) return false;
        if (t.policy === "SNIP") return false;
        const durSec = Number(t.duration || 0) / 1000;
        if (durSec < 40 || durSec > 660) return false;
        return true;
    });

    if (candidates.length === 0) {
        throw new Error("Lagu tidak ditemukan di SoundCloud.");
    }

    const scored = candidates.map(t => {
        const titleLower = String(t.title || "").toLowerCase();
        const combinedTokens = new Set(tokenizeTitle(`${t.title || ""} ${t.user?.username || ""}`));
        const durSec = Number(t.duration || 0) / 1000;

        let score = 0;
        if (queryTokens.length > 0) {
            let matched = 0;
            for (const tok of queryTokens) {
                if (combinedTokens.has(tok)) matched++;
            }
            score += (matched / queryTokens.length) * 100;
        }

        if (targetDurationSec > 0) {
            const diff = Math.abs(durSec - targetDurationSec);
            if (diff <= 5) score += 25;
            else if (diff <= 20) score += 12;
            else if (diff > 60) score -= 25;
        }

        // Penalize covers / remixes / DJ versions unless user actually asked for them
        for (const mod of UNWANTED_MODIFIERS) {
            if (titleLower.includes(mod) && !queryLower.includes(mod)) {
                score -= mod === "cover" || mod === "metal" || mod === "punk" || mod === "dj" ? 35 : 18;
            }
        }

        // Slight bonus for progressive MP3 stream (faster download)
        if (t.media.transcodings.some(tr => tr.format?.protocol === "progressive")) {
            score += 4;
        }

        return { track: t, score, durSec };
    }).sort((a, b) => b.score - a.score);

    const best = scored[0].track;
    const transcoding =
        best.media.transcodings.find(tr => tr.format?.protocol === "progressive") ||
        best.media.transcodings.find(tr => tr.format?.protocol === "hls" && String(tr.format?.mime_type || "").includes("mp4")) ||
        best.media.transcodings.find(tr => tr.format?.protocol === "hls");

    if (!transcoding?.url) {
        throw new Error("Stream audio SoundCloud tidak tersedia.");
    }

    const streamInfo = await axios.get(transcoding.url, {
        params: { client_id: clientId },
        timeout: 12000,
        headers: { "User-Agent": BROWSER_UA }
    });
    const streamUrl = streamInfo.data?.url;
    if (!streamUrl) {
        throw new Error("URL stream SoundCloud kosong.");
    }

    const outMp3 = uniquePath(AUDIO_TMP_DIR, ".mp3");
    if (transcoding.format?.protocol === "progressive") {
        await downloadUrlToFile(streamUrl, outMp3, { "User-Agent": BROWSER_UA }, 45000);
        assertFileSize(outMp3);
    } else {
        await execFilePromise("ffmpeg", [
            "-y",
            "-i", streamUrl,
            "-vn",
            "-c:a", "libmp3lame",
            "-b:a", "128k",
            "-t", "600",
            outMp3
        ], { timeout: 90000 });
        assertFileSize(outMp3);
    }

    return {
        audioPath: outMp3,
        meta: {
            title: best.title || cleanQuery,
            uploader: best.user?.username || "SoundCloud",
            duration: Math.round(Number(best.duration || 0) / 1000),
            thumbnail: best.artwork_url ? best.artwork_url.replace("-large", "-t500x500") : null,
            url: best.permalink_url || null,
            source: "SoundCloud"
        }
    };
}

async function resolveFallbackAudio(baseMeta) {
    // Fallback directly to cookieless SoundCloud v2 API + ffmpeg HLS->MP3
    // (Note: ./media/audiogm/* contains short quiz clips for .tebaklagu, not full songs.)
    const searchPhrase = [baseMeta.title, baseMeta.uploader && baseMeta.uploader !== "-" ? baseMeta.uploader : ""]
        .filter(Boolean)
        .join(" ");
    const scRes = await downloadAudioFromSoundCloud(searchPhrase, baseMeta.duration || 0);
    console.log(`[PLAY soundcloud] ${scRes.meta.title} (${scRes.meta.duration}s)`);

    // Prefer the cleaner YouTube title if SoundCloud filename looks messy (e.g. has underscores/.mp3/long digits)
    const scTitleLooksMessy = /(\.mp3|_\d{5,}|-{2,})/i.test(scRes.meta.title || "");
    const cleanTitle = (!scTitleLooksMessy && scRes.meta.title)
        ? scRes.meta.title
        : (baseMeta.title || scRes.meta.title);

    return {
        audioPath: scRes.audioPath,
        meta: {
            ...baseMeta,
            title: cleanTitle,
            uploader: baseMeta.uploader && baseMeta.uploader !== "-" ? baseMeta.uploader : (scRes.meta.uploader || "-"),
            duration: scRes.meta.duration || baseMeta.duration,
            thumbnail: baseMeta.thumbnail || scRes.meta.thumbnail,
            source: "SoundCloud"
        }
    };
}

export async function downloadMusic(queryOrUrl) {
    const input = String(queryOrUrl || "").trim();
    if (!input) throw new Error("Masukkan judul lagu atau link.");

    // Direct URL mode (supports YouTube, TikTok, Instagram, Facebook!)
    if (/^https?:\/\/\S+/i.test(input)) {
        const res = await downloadSocialMedia(input, { mode: "audio" });
        return {
            audioPath: res.files[0],
            meta: {
                title: res.meta.title,
                uploader: res.meta.uploader,
                duration: res.meta.duration || 0,
                thumbnail: res.meta.thumbnail || null,
                url: res.meta.url || input,
                source: res.meta.source || platformLabel(detectPlatform(input))
            }
        };
    }

    // Search query mode via yt-search
    const video = await searchYouTubeVideo(input).catch(() => null);
    const baseMeta = {
        title: video?.title || input,
        uploader: video?.author?.name || "-",
        duration: Number(video?.seconds || 0),
        thumbnail: video?.thumbnail || video?.image || null,
        url: video?.url || null
    };

    if (video?.url) {
        try {
            const res = await downloadYouTube(video.url, "audio");
            return {
                audioPath: res.files[0],
                meta: {
                    ...baseMeta,
                    title: res.meta.title || baseMeta.title,
                    uploader: res.meta.uploader || baseMeta.uploader,
                    duration: res.meta.duration || baseMeta.duration,
                    thumbnail: res.meta.thumbnail || baseMeta.thumbnail,
                    source: "YouTube"
                }
            };
        } catch (ytdlErr) {
            console.error("[PLAY ytdl-core]", ytdlErr.message);
            try {
                const pyRes = await downloadViaPython(video.url, "youtube", "audio");
                return {
                    audioPath: pyRes.files[0],
                    meta: {
                        ...baseMeta,
                        title: pyRes.meta.title || baseMeta.title,
                        uploader: pyRes.meta.uploader || baseMeta.uploader,
                        source: "YouTube"
                    }
                };
            } catch (pyErr) {
                console.error("[PLAY yt-dlp]", pyErr.message);
            }
        }
    }

    // Cookieless fallback: local library -> SoundCloud v2
    try {
        return await resolveFallbackAudio(baseMeta);
    } catch (fbErr) {
        console.error("[PLAY fallback]", fbErr.message);
        const err = new Error(
            baseMeta.url
                ? `Gagal mengunduh audio lagu. Link lagu: ${baseMeta.url}`
                : `Lagu "${input}" tidak ditemukan atau sedang tidak tersedia.`
        );
        err.meta = baseMeta;
        throw err;
    }
}

export async function searchAndDownloadShortVideo(queryOrUrl) {
    const input = String(queryOrUrl || "").trim();
    if (!input) throw new Error("Masukkan kata kunci atau link video.");

    if (/^https?:\/\/\S+/i.test(input)) {
        const res = await downloadSocialMedia(input, { mode: "video" });
        return {
            videoPath: res.files[0],
            meta: { ...res.meta, url: res.meta.url || input }
        };
    }

    const found = await searchYouTubeVideo(`${input} shorts`, { maxDurationSec: 120 })
        || await searchYouTubeVideo(input, { maxDurationSec: 240 });

    if (!found || !found.url) {
        throw new Error(`Video untuk "${input}" tidak ditemukan.`);
    }

    const meta = {
        platform: "youtube",
        title: found.title || input,
        uploader: found.author?.name || "YouTube",
        duration: Number(found.seconds || 0),
        views: Number(found.views || 0),
        url: found.url
    };

    try {
        const res = await downloadYouTube(found.url, "video");
        return { videoPath: res.files[0], meta: { ...meta, ...res.meta, url: found.url } };
    } catch (ytdlErr) {
        try {
            const pyRes = await downloadViaPython(found.url, "youtube", "video");
            return { videoPath: pyRes.files[0], meta: { ...meta, ...pyRes.meta, url: found.url } };
        } catch {
            const msg = String(ytdlErr.message || "").toLowerCase();
            if (msg.includes("bot") || msg.includes("sign in") || msg.includes("signed out")) {
                throw new Error(`YouTube meminta verifikasi anti-bot (perbarui cookiesyt.txt).\nLink ditemukan: ${found.url}`);
            }
            throw new Error(`Gagal mengunduh video.\nLink ditemukan: ${found.url}`);
        }
    }
}
