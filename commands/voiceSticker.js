import fs from "fs-extra";
import path from "path";
import crypto from "crypto";
import axios from "axios";
import sharp from "sharp";
import { Sticker } from "wa-sticker-formatter";
import { execFile } from "child_process";
import util from "util";
import { downloadMediaMessage } from "@whiskeysockets/baileys";
import { card } from "../lib/ui.js";
import {
    convertToOpusSound,
    convertVideoToAnimatedWebp,
    sendNativeSoundSticker
} from "../lib/soundSticker.js";

const execFilePromise = util.promisify(execFile);
const TMP_DIR = path.resolve("./tmp/voice_stickers");
await fs.ensureDir(TMP_DIR);

const SUPPORTED_LANGS = new Set([
    "id", "en", "ja", "ko", "ar", "jv", "su", "fr", "de", "es", "zh-cn", "zh-tw", "ru", "tr", "hi", "ms"
]);

function uniqueFile(ext) {
    return path.join(TMP_DIR, `vs_${Date.now()}_${crypto.randomBytes(5).toString("hex")}${ext}`);
}

async function safeUnlink(...files) {
    for (const f of files) {
        if (!f) continue;
        try {
            if (await fs.pathExists(f)) await fs.unlink(f);
        } catch { }
    }
}

function escapeXml(str = "") {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function wrapLines(text, maxChars = 16, maxLines = 5) {
    const words = String(text || "").trim().split(/\s+/).filter(Boolean);
    const lines = [];
    let current = "";

    for (const word of words) {
        const candidate = current ? `${current} ${word}` : word;
        if (candidate.length <= maxChars) {
            current = candidate;
        } else {
            if (current) lines.push(current);
            if (lines.length >= maxLines - 1) {
                current = word.slice(0, maxChars - 1) + (word.length > maxChars ? "…" : "");
                break;
            }
            current = word.length > maxChars ? word.slice(0, maxChars) : word;
        }
    }
    if (current && lines.length < maxLines) lines.push(current);
    return lines.length ? lines : ["Stiker Suara"];
}

function splitTtsChunks(text, maxLen = 175) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (clean.length <= maxLen) return [clean];

    const chunks = [];
    let rest = clean;
    while (rest.length > 0) {
        if (rest.length <= maxLen) {
            chunks.push(rest);
            break;
        }
        let splitIdx = rest.lastIndexOf(". ", maxLen);
        if (splitIdx < 40) splitIdx = rest.lastIndexOf(", ", maxLen);
        if (splitIdx < 40) splitIdx = rest.lastIndexOf(" ", maxLen);
        if (splitIdx < 20) splitIdx = maxLen;
        chunks.push(rest.slice(0, splitIdx + 1).trim());
        rest = rest.slice(splitIdx + 1).trim();
    }
    return chunks.slice(0, 6);
}

function parseLangAndText(rawText) {
    const trimmed = String(rawText || "").trim();
    const parts = trimmed.split(/\s+/);
    if (parts.length >= 2 && SUPPORTED_LANGS.has(parts[0].toLowerCase())) {
        return {
            lang: parts[0].toLowerCase(),
            text: parts.slice(1).join(" ").trim()
        };
    }
    return { lang: "id", text: trimmed };
}

/**
 * Generates an OGG/Opus WhatsApp voice note buffer using Google TTS + ffmpeg.
 */
export async function generateTtsVoiceNote(text, lang = "id") {
    const chunks = splitTtsChunks(text);
    const mp3Files = [];
    const listFile = uniqueFile(".txt");
    const mergedMp3 = uniqueFile(".mp3");
    const outOgg = uniqueFile(".ogg");

    try {
        for (const chunk of chunks) {
            const url =
                `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=tw-ob` +
                `&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(chunk)}`;
            const res = await axios.get(url, {
                responseType: "arraybuffer",
                timeout: 15000,
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36"
                }
            });
            const chunkPath = uniqueFile(".mp3");
            await fs.writeFile(chunkPath, Buffer.from(res.data));
            mp3Files.push(chunkPath);
        }

        let sourceMp3 = mp3Files[0];
        if (mp3Files.length > 1) {
            const concatLines = mp3Files.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join("\n");
            await fs.writeFile(listFile, concatLines, "utf8");
            await execFilePromise("ffmpeg", [
                "-y", "-f", "concat", "-safe", "0",
                "-i", listFile,
                "-c", "copy",
                mergedMp3
            ], { timeout: 30000 });
            sourceMp3 = mergedMp3;
        }

        await execFilePromise("ffmpeg", [
            "-y", "-i", sourceMp3,
            "-vn",
            "-c:a", "libopus",
            "-b:a", "48k",
            "-vbr", "on",
            "-ar", "48000",
            "-ac", "1",
            outOgg
        ], { timeout: 30000 });

        return await fs.readFile(outOgg);
    } finally {
        await safeUnlink(...mp3Files, listFile, mergedMp3, outOgg);
    }
}

async function convertMediaToVoiceNote(inputBuffer, inputExt = ".mp3") {
    const inPath = uniqueFile(inputExt);
    const outOgg = uniqueFile(".ogg");
    try {
        await fs.writeFile(inPath, inputBuffer);
        await execFilePromise("ffmpeg", [
            "-y", "-i", inPath,
            "-vn",
            "-t", "60",
            "-c:a", "libopus",
            "-b:a", "48k",
            "-vbr", "on",
            "-ar", "48000",
            "-ac", "1",
            outOgg
        ], { timeout: 45000 });
        return await fs.readFile(outOgg);
    } finally {
        await safeUnlink(inPath, outOgg);
    }
}

/**
 * Generates a stylish 512x512 dark-gradient sticker card for Voice Stickers.
 */
async function createVoiceStickerImage(labelText, isAudioMode = false) {
    const lines = wrapLines(labelText, isAudioMode ? 18 : 15, isAudioMode ? 2 : 4);
    const fontSize = isAudioMode ? 36 : (lines.length <= 2 ? 48 : lines.length === 3 ? 42 : 36);
    const lineHeight = fontSize + 12;
    const totalTextH = lines.length * lineHeight;
    const startY = isAudioMode ? 330 : Math.round((512 - totalTextH) / 2 + fontSize * 0.8 + 18);

    const textSvg = lines
        .map((line, idx) =>
            `<text x="256" y="${startY + idx * lineHeight}" text-anchor="middle" fill="#FFFFFF" font-family="DejaVu Sans, Arial, sans-serif" font-weight="700" font-size="${fontSize}">${escapeXml(line)}</text>`
        )
        .join("\n");

    const equalizerBars = [
        [152, 185, 18, 70],
        [184, 155, 18, 130],
        [216, 175, 18, 90],
        [248, 140, 18, 160],
        [280, 165, 18, 110],
        [312, 150, 18, 140],
        [344, 185, 18, 70]
    ]
        .map(([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="9" fill="url(#accent)" />`)
        .join("\n");

    const badgeSvg = isAudioMode
        ? `${equalizerBars}`
        : `<g transform="translate(216, 56)">
             <rect x="0" y="18" width="12" height="32" rx="6" fill="url(#accent)"/>
             <rect x="20" y="6" width="12" height="56" rx="6" fill="url(#accent)"/>
             <rect x="40" y="14" width="12" height="40" rx="6" fill="url(#accent)"/>
             <rect x="60" y="0" width="12" height="68" rx="6" fill="url(#accent)"/>
             <rect x="80" y="18" width="12" height="32" rx="6" fill="url(#accent)"/>
           </g>`;

    const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0F172A"/>
      <stop offset="55%" stop-color="#1E1B4B"/>
      <stop offset="100%" stop-color="#0F766E"/>
    </linearGradient>
    <linearGradient id="accent" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="100%" stop-color="#34D399"/>
    </linearGradient>
  </defs>
  <rect x="16" y="16" width="480" height="480" rx="64" fill="url(#bg)" stroke="#38BDF8" stroke-opacity="0.45" stroke-width="5"/>
  ${badgeSvg}
  ${textSvg}
  <rect x="146" y="424" width="220" height="38" rx="19" fill="#FFFFFF" fill-opacity="0.12"/>
  <text x="256" y="449" text-anchor="middle" fill="#A5F3FC" font-family="DejaVu Sans, Arial, sans-serif" font-weight="600" font-size="18">STIKER SUARA • MR.A</text>
</svg>`;

    const pngBuffer = await sharp(Buffer.from(svg)).png().toBuffer();
    const sticker = new Sticker(pngBuffer, {
        pack: "MR.A BOT",
        author: "Stiker Suara",
        type: "full",
        quality: 85
    });
    return await sticker.toBuffer();
}

function getQuotedInfo(msg) {
    const m = msg?.message;
    if (!m) return { contextInfo: null, quoted: null };
    const outerKey = Object.keys(m)[0];
    const contextInfo = m[outerKey]?.contextInfo || null;
    let quoted = contextInfo?.quotedMessage || null;
    if (quoted?.ephemeralMessage?.message) quoted = quoted.ephemeralMessage.message;
    return { contextInfo, quoted };
}

async function downloadQuotedMedia(sock, msg, from, mediaKey) {
    const { contextInfo, quoted } = getQuotedInfo(msg);
    if (!quoted?.[mediaKey]) return null;
    return await downloadMediaMessage(
        {
            key: {
                remoteJid: from,
                id: contextInfo.stanzaId || msg.key.id,
                participant: contextInfo.participant || msg.key.participant
            },
            message: { [mediaKey]: quoted[mediaKey] }
        },
        "buffer",
        {},
        { logger: sock.logger, reuploadRequest: sock.updateMediaMessage }
    );
}

/* ===================== .stsuara (STIKER SUARA) ===================== */

export async function voiceStickerCommand({ sock, msg, from, args }) {
    const rawText = (Array.isArray(args) ? args.join(" ") : "").trim();
    const { quoted } = getQuotedInfo(msg);
    const directVideo = msg?.message?.videoMessage || null;
    const hasVideo = Boolean(directVideo || quoted?.videoMessage);
    const hasAudio = Boolean(quoted?.audioMessage);
    const hasImageOrSticker = Boolean(quoted?.imageMessage || quoted?.stickerMessage || msg?.message?.imageMessage);

    if (!rawText && !hasVideo && !hasAudio) {
        return sock.sendMessage(from, {
            text: card("🎙️ Stiker Suara", [
                "Buat stiker WhatsApp asli yang bisa diputar suaranya (ada ikon speaker langsung di stiker).",
                "",
                "• Reply video + *.stsuara* — stiker video bersuara",
                "• Kirim video + caption *.stsuara* — langsung jadi",
                "• Reply gambar/stiker + *.stsuara <teks>* — pakai suara teks",
                "• Reply audio/VN + *.stsuara* — stiker dengan audio itu",
                "• *.stsuara <teks>* — stiker teks bersuara"
            ], "Maksimal durasi suara 10 detik • Pakai .tts / .tovn untuk VN biasa")
        }, { quoted: msg });
    }

    await sock.sendMessage(from, { react: { text: "⏳", key: msg.key } });

    try {
        // Mode 1: Video (reply atau caption langsung) -> animated WebP + audio asli video = NATIVE Sound Sticker!
        if (hasVideo && !rawText) {
            const rawVideo = directVideo
                ? await downloadMediaMessage(msg, "buffer", {}, { logger: sock.logger, reuploadRequest: sock.updateMediaMessage })
                : await downloadQuotedMedia(sock, msg, from, "videoMessage");

            const [webpBuffer, opusResult] = await Promise.all([
                convertVideoToAnimatedWebp(rawVideo, ".mp4", 6),
                convertToOpusSound(rawVideo, ".mp4", 10)
            ]);

            await sendNativeSoundSticker({
                sock,
                jid: from,
                quoted: msg,
                webpBuffer,
                audioBuffer: opusResult.buffer,
                audioSeconds: opusResult.seconds,
                packName: "MR.A Bot",
                publisher: "Stiker Suara"
            });
            return await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
        }

        // Mode 2: Reply audio / voice note -> stiker audio + audio asli = NATIVE Sound Sticker!
        if (hasAudio && !rawText) {
            const rawAudio = await downloadQuotedMedia(sock, msg, from, "audioMessage");
            const opusResult = await convertToOpusSound(rawAudio, ".ogg", 10);
            const webpBuffer = await createVoiceStickerImage("SUARA", true);

            await sendNativeSoundSticker({
                sock,
                jid: from,
                quoted: msg,
                webpBuffer,
                audioBuffer: opusResult.buffer,
                audioSeconds: opusResult.seconds,
                packName: "MR.A Bot",
                publisher: "Stiker Suara"
            });
            return await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
        }

        // Mode 3: Teks (opsional reply gambar/stiker/video atau kirim gambar/video dengan caption)
        const { lang, text } = parseLangAndText(rawText);
        if (!text) {
            throw new Error("Teks tidak boleh kosong.");
        }

        let webpBuffer;
        if (hasVideo) {
            const rawVideo = directVideo
                ? await downloadMediaMessage(msg, "buffer", {}, { logger: sock.logger, reuploadRequest: sock.updateMediaMessage })
                : await downloadQuotedMedia(sock, msg, from, "videoMessage");
            webpBuffer = await convertVideoToAnimatedWebp(rawVideo, ".mp4", 6);
        } else if (hasImageOrSticker) {
            let rawImg;
            if (msg?.message?.imageMessage) {
                rawImg = await downloadMediaMessage(msg, "buffer", {}, { logger: sock.logger, reuploadRequest: sock.updateMediaMessage });
            } else {
                const mediaKey = quoted.imageMessage ? "imageMessage" : "stickerMessage";
                rawImg = await downloadQuotedMedia(sock, msg, from, mediaKey);
            }
            webpBuffer = await sharp(rawImg)
                .resize(512, 512, { fit: "cover" })
                .webp({ quality: 82 })
                .toBuffer();
        } else {
            webpBuffer = await createVoiceStickerImage(text, false);
        }

        const rawTtsBuffer = await generateTtsVoiceNote(text, lang);
        const opusResult = await convertToOpusSound(rawTtsBuffer, ".ogg", 10);

        await sendNativeSoundSticker({
            sock,
            jid: from,
            quoted: msg,
            webpBuffer,
            audioBuffer: opusResult.buffer,
            audioSeconds: opusResult.seconds,
            packName: "MR.A Bot",
            publisher: "Stiker Suara"
        });

        await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
    } catch (err) {
        console.error("❌ Error stiker suara:", err.message);
        await sock.sendMessage(from, { react: { text: "❌", key: msg.key } });
        await sock.sendMessage(from, {
            text: card("❌ Stiker Suara Gagal", [
                err.message || "Gagal membuat stiker suara.",
                "Pastikan video/audio memiliki suara dan durasinya tidak terlalu panjang."
            ])
        }, { quoted: msg });
    }
}

/* ===================== .tts / .suara (VOICE NOTE TTS) ===================== */

export async function ttsCommand({ sock, msg, from, args }) {
    const rawText = (Array.isArray(args) ? args.join(" ") : "").trim();
    if (!rawText) {
        return sock.sendMessage(from, {
            text: card("🗣️ VOICE NOTE TTS", [
                "Ubah teks menjadi suara voice note!",
                "",
                "• *.tts Halo semuanya*",
                "• *.tts en Good morning!* (bahasa Inggris)",
                "• *.tts ja Konnichiwa* (bahasa Jepang)",
                "",
                "Bahasa tersedia: _id, en, ja, ko, ar, jv, su, ms, fr, es, de_"
            ])
        }, { quoted: msg });
    }

    await sock.sendMessage(from, { react: { text: "⏳", key: msg.key } });

    try {
        const { lang, text } = parseLangAndText(rawText);
        if (!text) throw new Error("Masukkan teks yang ingin diucapkan.");

        const vnBuffer = await generateTtsVoiceNote(text, lang);
        await sock.sendMessage(from, {
            audio: vnBuffer,
            mimetype: "audio/ogg; codecs=opus",
            ptt: true
        }, { quoted: msg });

        await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
    } catch (err) {
        console.error("❌ Error TTS:", err.message);
        await sock.sendMessage(from, { react: { text: "❌", key: msg.key } });
        await sock.sendMessage(from, {
            text: card("❌ TTS GAGAL", [
                "Tidak dapat menghasilkan suara saat ini.",
                "Pastikan teks valid lalu coba lagi."
            ])
        }, { quoted: msg });
    }
}

/* ===================== .tovn / .vn (AUDIO/VIDEO -> VOICE NOTE) ===================== */

export async function toVnCommand({ sock, msg, from }) {
    const { quoted } = getQuotedInfo(msg);
    const mediaKey = quoted?.audioMessage
        ? "audioMessage"
        : quoted?.videoMessage
            ? "videoMessage"
            : null;

    if (!mediaKey) {
        return sock.sendMessage(from, {
            text: card("🎤 UBAH KE VOICE NOTE", [
                "Reply audio, lagu, atau video lalu ketik *.tovn* (maksimal 60 detik)."
            ])
        }, { quoted: msg });
    }

    await sock.sendMessage(from, { react: { text: "⏳", key: msg.key } });

    try {
        const rawBuffer = await downloadQuotedMedia(sock, msg, from, mediaKey);
        const vnBuffer = await convertMediaToVoiceNote(
            rawBuffer,
            mediaKey === "videoMessage" ? ".mp4" : ".mp3"
        );
        await sock.sendMessage(from, {
            audio: vnBuffer,
            mimetype: "audio/ogg; codecs=opus",
            ptt: true
        }, { quoted: msg });

        await sock.sendMessage(from, { react: { text: "✅", key: msg.key } });
    } catch (err) {
        console.error("❌ Error toVN:", err.message);
        await sock.sendMessage(from, { react: { text: "❌", key: msg.key } });
        await sock.sendMessage(from, {
            text: card("❌ GAGAL KONVERSI VN", [
                "Gagal mengubah media menjadi Voice Note.",
                "Pastikan file memiliki audio yang valid."
            ])
        }, { quoted: msg });
    }
}
