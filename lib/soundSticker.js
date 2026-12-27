import crypto from "crypto";
import path from "path";
import fs from "fs-extra";
import { execFile } from "child_process";
import util from "util";
import baileys from "@whiskeysockets/baileys";

const execFilePromise = util.promisify(execFile);
const TMP_DIR = path.resolve("./tmp/sound_stickers");
await fs.ensureDir(TMP_DIR);

const INSTALLED_SYMBOL = Symbol.for("mra_sound_sticker.wire_installed");
const ATTACHMENT_SYMBOL = Symbol.for("mra_sound_sticker.attachment");
const MAX_MEDIA_BYTES = 940 * 1024;
const PENDING_TTL_MS = 10 * 60 * 1000;
const pendingWeak = new WeakMap();
const pendingByEncHash = new Map();

function uniqueFile(ext) {
    return path.join(TMP_DIR, `ss_${Date.now()}_${crypto.randomBytes(5).toString("hex")}${ext}`);
}

async function safeUnlink(...files) {
    for (const f of files) {
        if (!f) continue;
        try {
            if (await fs.pathExists(f)) await fs.unlink(f);
        } catch {
            // ignore
        }
    }
}

/* ===================== PROTOBUF WIRE HELPERS (FIELD 134) ===================== */

function decodeVarint(buf, offset) {
    let value = 0;
    for (let i = 0; i < 5; i++) {
        const pos = offset + i;
        if (pos >= buf.length) return { value: 0, bytes: 0, ok: false };
        const b = buf[pos];
        if (i === 4 && (b & 0xf0) !== 0) return { value: 0, bytes: 0, ok: false };
        value += (b & 0x7f) * (2 ** (7 * i));
        if ((b & 0x80) === 0) return { value, bytes: i + 1, ok: true };
    }
    return { value: 0, bytes: 0, ok: false };
}

function skipVarint(buf, offset) {
    for (let i = 0; i < 10; i++) {
        const pos = offset + i;
        if (pos >= buf.length) return { bytes: 0, ok: false };
        if ((buf[pos] & 0x80) === 0) return { bytes: i + 1, ok: true };
    }
    return { bytes: 0, ok: false };
}

function scanWireFields(buf) {
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    const fields = [];
    let i = 0;
    while (i < data.length) {
        const start = i;
        const tag = decodeVarint(data, i);
        if (!tag.ok) break;
        i += tag.bytes;
        const fieldNum = tag.value >>> 3;
        const wireType = tag.value & 0x07;
        if (wireType === 0) {
            const v = skipVarint(data, i);
            if (!v.ok) break;
            const small = decodeVarint(data, i);
            i += v.bytes;
            fields.push({
                fieldNum,
                wireType,
                start,
                end: i,
                varintVal: small.ok && small.bytes === v.bytes ? small.value : undefined,
                val: data.subarray(start + tag.bytes, i)
            });
        } else if (wireType === 1) {
            if (i + 8 > data.length) break;
            fields.push({ fieldNum, wireType, start, end: i + 8, val: data.subarray(i, i + 8) });
            i += 8;
        } else if (wireType === 2) {
            const len = decodeVarint(data, i);
            if (!len.ok) break;
            const valStart = i + len.bytes;
            const valEnd = valStart + len.value;
            if (valEnd > data.length) break;
            fields.push({ fieldNum, wireType, start, end: valEnd, val: data.subarray(valStart, valEnd) });
            i = valEnd;
        } else if (wireType === 5) {
            if (i + 4 > data.length) break;
            fields.push({ fieldNum, wireType, start, end: i + 4, val: data.subarray(i, i + 4) });
            i += 4;
        } else {
            break;
        }
    }
    return fields;
}

function prunePendingCache() {
    const now = Date.now();
    for (const [k, entry] of pendingByEncHash) {
        if (now - entry.createdAt > PENDING_TTL_MS) pendingByEncHash.delete(k);
    }
    while (pendingByEncHash.size > 128) {
        pendingByEncHash.delete(pendingByEncHash.keys().next().value);
    }
}

function registerPending(stickerMessage, attachment) {
    const encHash = stickerMessage.fileEncSha256
        ? Buffer.from(stickerMessage.fileEncSha256).toString("hex")
        : null;
    const entry = {
        audioBytes: Buffer.isBuffer(attachment.audioBytes)
            ? attachment.audioBytes
            : Buffer.from(attachment.audioBytes),
        premium: attachment.premium ?? 0,
        emojis: attachment.emojis ? String(attachment.emojis) : "🔊",
        createdAt: Date.now(),
        encHash
    };
    pendingWeak.set(stickerMessage, entry);
    try {
        Object.defineProperty(stickerMessage, ATTACHMENT_SYMBOL, {
            value: entry,
            enumerable: false,
            configurable: true
        });
    } catch {
        // ignore
    }
    if (encHash) {
        pendingByEncHash.set(encHash, entry);
        prunePendingCache();
    }
    return entry;
}

function unregisterPending(stickerMessage, entry) {
    if (!stickerMessage || !entry) return;
    if (pendingWeak.get(stickerMessage) === entry) pendingWeak.delete(stickerMessage);
    try {
        if (stickerMessage[ATTACHMENT_SYMBOL] === entry) delete stickerMessage[ATTACHMENT_SYMBOL];
    } catch {
        // ignore
    }
    if (entry.encHash && pendingByEncHash.get(entry.encHash) === entry) {
        pendingByEncHash.delete(entry.encHash);
    }
}

function lookupPending(stickerMessage) {
    if (!stickerMessage || typeof stickerMessage !== "object") return null;
    const direct = stickerMessage[ATTACHMENT_SYMBOL] || pendingWeak.get(stickerMessage);
    if (direct) {
        if (Date.now() - direct.createdAt <= PENDING_TTL_MS) return direct;
        unregisterPending(stickerMessage, direct);
    }
    if (stickerMessage.fileEncSha256) {
        const hex = Buffer.from(stickerMessage.fileEncSha256).toString("hex");
        const entry = pendingByEncHash.get(hex);
        if (entry) {
            if (Date.now() - entry.createdAt <= PENDING_TTL_MS) return entry;
            pendingByEncHash.delete(hex);
        }
    }
    return null;
}

function cloneOmitting(obj, omittedKeys) {
    const out = Object.create(Object.getPrototypeOf(obj) || Object.prototype);
    for (const k of Object.keys(obj)) {
        if (!omittedKeys.has(k)) out[k] = obj[k];
    }
    return out;
}

/**
 * Installs an in-memory runtime codec hook on Baileys proto.Message so
 * native WhatsApp Sound Stickers (field 134 -> 1 -> 26 -> {24, 25, 26})
 * work on Baileys v6.8.3 without modifying node_modules.
 */
export function installSoundStickerCodec(proto = baileys.proto) {
    if (!proto?.Message) throw new Error("proto.Message tidak tersedia");
    if (proto.Message[INSTALLED_SYMBOL]) return proto;

    const origEncode = proto.Message.encode;
    const origDecode = proto.Message.decode;
    const hasNativeField134 = Object.prototype.hasOwnProperty.call(
        proto.Message.prototype || {},
        "audioStickerMessage"
    );
    const hasNativeStickerAudio = Object.prototype.hasOwnProperty.call(
        proto.Message.StickerMessage?.prototype || {},
        "audioMessage"
    );

    function writeStickerWithAudio(writer, stk, attachment) {
        writer.uint32((26 << 3) | 2).fork();
        if (hasNativeStickerAudio) {
            const cleanStk = cloneOmitting(stk, new Set(["premium", "emojis", "audioMessage"]));
            proto.Message.StickerMessage.encode(cleanStk, writer);
        } else {
            proto.Message.StickerMessage.encode(stk, writer);
        }
        const premium = attachment?.premium ?? stk.premium ?? 0;
        const emojis = attachment?.emojis ?? stk.emojis ?? "🔊";
        const audioBytes = attachment?.audioBytes
            || (stk.audioMessage ? proto.Message.AudioMessage.encode(stk.audioMessage).finish() : null);

        writer.uint32((24 << 3) | 0).uint32(premium >>> 0);
        if (emojis) writer.uint32((25 << 3) | 2).string(String(emojis));
        if (audioBytes && audioBytes.length > 0) writer.uint32((26 << 3) | 2).bytes(audioBytes);
        writer.ldelim();
    }

    proto.Message.encode = function encodeWithSoundStickers(m, w) {
        if (m && typeof m === "object") {
            const attachment = m.stickerMessage ? lookupPending(m.stickerMessage) : null;
            if (attachment) {
                const rest = cloneOmitting(m, new Set(["stickerMessage", "audioStickerMessage"]));
                const writer = origEncode.call(this, rest, w);
                writer.uint32((134 << 3) | 2).fork();
                writer.uint32((1 << 3) | 2).fork();
                writeStickerWithAudio(writer, m.stickerMessage, attachment);
                writer.ldelim();
                writer.ldelim();
                return writer;
            }
            if (!hasNativeField134 && m.audioStickerMessage?.message?.stickerMessage) {
                const innerMsg = m.audioStickerMessage.message;
                const rest = cloneOmitting(m, new Set(["audioStickerMessage"]));
                const writer = origEncode.call(this, rest, w);
                writer.uint32((134 << 3) | 2).fork();
                writer.uint32((1 << 3) | 2).fork();
                const innerRest = cloneOmitting(innerMsg, new Set(["stickerMessage"]));
                origEncode.call(this, innerRest, writer);
                writeStickerWithAudio(writer, innerMsg.stickerMessage, null);
                writer.ldelim();
                writer.ldelim();
                return writer;
            }
        }
        return origEncode.call(this, m, w);
    };

    proto.Message.decode = function decodeWithSoundStickers(r, l, e) {
        let rawBuf = null;
        let startPos = 0;
        let endPos = 0;
        if (r instanceof Uint8Array) {
            rawBuf = r;
            startPos = 0;
            endPos = l === undefined ? r.length : l;
        } else if (r && r.buf instanceof Uint8Array) {
            rawBuf = r.buf;
            startPos = r.pos;
            endPos = l === undefined ? r.len : r.pos + l;
        }
        const msg = origDecode.call(this, r, l, e);
        if (rawBuf && endPos <= rawBuf.length && endPos > startPos) {
            const topFields = scanWireFields(rawBuf.subarray(startPos, endPos));
            const f134 = topFields.find(f => f.fieldNum === 134 && f.wireType === 2);
            if (f134) {
                const fpFields = scanWireFields(f134.val);
                const f1 = fpFields.find(f => f.fieldNum === 1 && f.wireType === 2);
                if (f1) {
                    const innerMsg = proto.Message.decode(f1.val);
                    const innerFields = scanWireFields(f1.val);
                    const f26 = innerFields.find(f => f.fieldNum === 26 && f.wireType === 2);
                    if (f26 && innerMsg.stickerMessage) {
                        for (const sf of scanWireFields(f26.val)) {
                            if (sf.fieldNum === 24 && sf.wireType === 0) {
                                innerMsg.stickerMessage.premium = sf.varintVal;
                            } else if (sf.fieldNum === 25 && sf.wireType === 2) {
                                innerMsg.stickerMessage.emojis = Buffer.from(sf.val).toString("utf8");
                            } else if (sf.fieldNum === 26 && sf.wireType === 2 && proto.Message.AudioMessage) {
                                innerMsg.stickerMessage.audioMessage = proto.Message.AudioMessage.decode(sf.val);
                            }
                        }
                    }
                    msg.audioStickerMessage = proto.Message.FutureProofMessage
                        ? proto.Message.FutureProofMessage.create({ message: innerMsg })
                        : { message: innerMsg };
                }
            }
        }
        return msg;
    };

    Object.defineProperty(proto.Message, INSTALLED_SYMBOL, {
        value: true,
        enumerable: false
    });
    return proto;
}

/* ===================== WEBP EXIF 0x5741 ("WA") BUILDER ===================== */

function makeWebpChunk(fourcc, data) {
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const pad = payload.length & 1;
    const out = Buffer.alloc(8 + payload.length + pad);
    out.write(fourcc, 0, 4, "ascii");
    out.writeUInt32LE(payload.length, 4);
    payload.copy(out, 8);
    return out;
}

function readWebpChunks(webpBuffer) {
    const buf = Buffer.isBuffer(webpBuffer) ? webpBuffer : Buffer.from(webpBuffer);
    if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") {
        throw new Error("File WebP tidak valid");
    }
    const chunks = [];
    let offset = 12;
    while (offset + 8 <= buf.length) {
        const fourcc = buf.toString("ascii", offset, offset + 4);
        const size = buf.readUInt32LE(offset + 4);
        const dataEnd = offset + 8 + size;
        if (dataEnd > buf.length) break;
        chunks.push({ fourcc, data: buf.subarray(offset + 8, dataEnd) });
        offset = dataEnd + (size & 1);
    }
    return chunks;
}

function writeUInt24LE(buf, offset, value) {
    buf[offset] = value & 0xff;
    buf[offset + 1] = (value >> 8) & 0xff;
    buf[offset + 2] = (value >> 16) & 0xff;
}

function readUInt24LE(buf, offset) {
    return buf[offset] | (buf[offset + 1] << 8) | (buf[offset + 2] << 16);
}

function inferDimensions(chunks) {
    const vp8x = chunks.find(c => c.fourcc === "VP8X");
    if (vp8x && vp8x.data.length >= 10) {
        return {
            width: readUInt24LE(vp8x.data, 4) + 1,
            height: readUInt24LE(vp8x.data, 7) + 1
        };
    }
    const vp8l = chunks.find(c => c.fourcc === "VP8L");
    if (vp8l && vp8l.data.length >= 5 && vp8l.data[0] === 0x2f) {
        const bits = vp8l.data.readUInt32LE(1);
        return {
            width: (bits & 0x3fff) + 1,
            height: ((bits >> 14) & 0x3fff) + 1
        };
    }
    const vp8 = chunks.find(c => c.fourcc === "VP8 ");
    if (vp8 && vp8.data.length >= 10 && vp8.data[3] === 0x9d && vp8.data[4] === 0x01 && vp8.data[5] === 0x2a) {
        return {
            width: vp8.data.readUInt16LE(6) & 0x3fff,
            height: vp8.data.readUInt16LE(8) & 0x3fff
        };
    }
    return { width: 512, height: 512 };
}

function buildWhatsAppExif({ packName = "MR.A Bot", publisher = "MR.A Dev", emojis = ["🔊"], soundSha256 }) {
    const hash = crypto.createHash("sha256").update(`mra-sound|${packName}|${publisher}`).digest("hex");
    const packId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
    const meta = {
        "sticker-pack-id": packId,
        "sticker-pack-name": String(packName || "MR.A Bot").slice(0, 128),
        "sticker-pack-publisher": String(publisher || "MR.A Dev").slice(0, 128),
        emojis: Array.isArray(emojis) && emojis.length ? emojis : ["🔊"],
        ...(soundSha256 ? { "sound-sha256": soundSha256 } : {})
    };
    const jsonBytes = Buffer.from(JSON.stringify(meta), "utf8");
    const header = Buffer.alloc(26);
    header[0] = 0x4d;
    header[1] = 0x4d;
    header[2] = 0x00;
    header[3] = 0x2a;
    header.writeUInt32BE(8, 4);
    header.writeUInt16BE(1, 8);
    header.writeUInt16BE(0x5741, 10); // "WA"
    header.writeUInt16BE(7, 12);      // UNDEFINED
    header.writeUInt32BE(jsonBytes.length, 14);
    header.writeUInt32BE(26, 18);
    header.writeUInt32BE(0, 22);
    return Buffer.concat([header, jsonBytes]);
}

/**
 * Injects WhatsApp 0x5741 EXIF metadata (with sound-sha256) into a WebP buffer.
 * Static WebPs are wrapped into a 1-frame animated WebP so WhatsApp displays the native sound sticker UI.
 */
export function injectSoundExif(webpBuffer, { packName = "MR.A Bot", publisher = "MR.A Dev", emojis = ["🔊"], soundSha256, durationMs = 2000 } = {}) {
    const chunks = readWebpChunks(webpBuffer);
    const exifBytes = buildWhatsAppExif({ packName, publisher, emojis, soundSha256 });
    const { width, height } = inferDimensions(chunks);
    const hasAnim = chunks.some(c => c.fourcc === "ANIM") && chunks.some(c => c.fourcc === "ANMF");
    const vp8xChunk = chunks.find(c => c.fourcc === "VP8X");
    const hasAlpha = Boolean(
        (vp8xChunk && (vp8xChunk.data[0] & 0x10))
        || chunks.some(c => c.fourcc === "ALPH" || c.fourcc === "VP8L")
    );

    let outChunks;
    if (hasAnim) {
        const xmpChunks = chunks.filter(c => c.fourcc === "XMP ");
        const filtered = chunks.filter(c => c.fourcc !== "EXIF" && c.fourcc !== "VP8X" && c.fourcc !== "XMP ");
        const vp8x = Buffer.alloc(10);
        const oldFlags = vp8xChunk ? vp8xChunk.data[0] : 0;
        vp8x[0] = oldFlags | 0x02 | 0x08 | (hasAlpha ? 0x10 : 0);
        writeUInt24LE(vp8x, 4, width - 1);
        writeUInt24LE(vp8x, 7, height - 1);
        outChunks = [
            makeWebpChunk("VP8X", vp8x),
            ...filtered.map(c => makeWebpChunk(c.fourcc, c.data)),
            makeWebpChunk("EXIF", exifBytes),
            ...xmpChunks.map(c => makeWebpChunk(c.fourcc, c.data))
        ];
    } else {
        const frameChunks = chunks.filter(c => c.fourcc === "ALPH" || c.fourcc === "VP8 " || c.fourcc === "VP8L");
        if (!frameChunks.some(c => c.fourcc === "VP8 " || c.fourcc === "VP8L")) {
            throw new Error("WebP tidak memiliki frame gambar");
        }
        const framePayload = Buffer.concat(frameChunks.map(c => makeWebpChunk(c.fourcc, c.data)));
        const vp8x = Buffer.alloc(10);
        vp8x[0] = 0x02 | 0x08 | (hasAlpha ? 0x10 : 0);
        writeUInt24LE(vp8x, 4, width - 1);
        writeUInt24LE(vp8x, 7, height - 1);
        const anim = Buffer.alloc(6);
        const anmfHdr = Buffer.alloc(16);
        writeUInt24LE(anmfHdr, 0, 0);
        writeUInt24LE(anmfHdr, 3, 0);
        writeUInt24LE(anmfHdr, 6, width - 1);
        writeUInt24LE(anmfHdr, 9, height - 1);
        writeUInt24LE(anmfHdr, 12, Math.max(100, Math.min(0xffffff, Math.round(durationMs))));
        anmfHdr[15] = 0x02;
        outChunks = [
            makeWebpChunk("VP8X", vp8x),
            makeWebpChunk("ANIM", anim),
            makeWebpChunk("ANMF", Buffer.concat([anmfHdr, framePayload])),
            makeWebpChunk("EXIF", exifBytes)
        ];
    }

    const body = Buffer.concat(outChunks);
    const riff = Buffer.alloc(12);
    riff.write("RIFF", 0, 4, "ascii");
    riff.writeUInt32LE(4 + body.length, 4);
    riff.write("WEBP", 8, 4, "ascii");
    return Buffer.concat([riff, body]);
}

/* ===================== MEDIA CONVERSION HELPERS ===================== */

async function probeDuration(filePath) {
    try {
        const { stdout } = await execFilePromise("ffprobe", [
            "-v", "error",
            "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1",
            filePath
        ], { timeout: 10000 });
        const d = parseFloat(String(stdout).trim());
        return Number.isFinite(d) && d > 0 ? d : 0;
    } catch {
        return 0;
    }
}

/**
 * Converts any audio/video buffer to mono 48 kHz Ogg/Opus (<= 940 KB, max 10s).
 */
export async function convertToOpusSound(inputBuffer, inputExt = ".mp3", maxSeconds = 10) {
    const inFile = uniqueFile(inputExt);
    const outFile = uniqueFile(".ogg");
    try {
        await fs.writeFile(inFile, inputBuffer);
        for (const bitrate of ["32k", "24k", "16k"]) {
            await execFilePromise("ffmpeg", [
                "-y",
                "-i", inFile,
                "-vn",
                "-map", "0:a:0",
                "-t", String(maxSeconds),
                "-c:a", "libopus",
                "-b:a", bitrate,
                "-ac", "1",
                "-ar", "48000",
                outFile
            ], { timeout: 30000 });
            const buf = await fs.readFile(outFile);
            if (buf.length <= MAX_MEDIA_BYTES || bitrate === "16k") {
                const dur = await probeDuration(outFile);
                return {
                    buffer: buf,
                    seconds: Math.max(1, Math.round(dur || 1))
                };
            }
        }
    } finally {
        await safeUnlink(inFile, outFile);
    }
}

/**
 * Converts a video or animated GIF buffer into a 512x512 animated WebP (<= 940 KB).
 */
export async function convertVideoToAnimatedWebp(inputBuffer, inputExt = ".mp4", maxSeconds = 6) {
    const inFile = uniqueFile(inputExt);
    const outFile = uniqueFile(".webp");
    try {
        await fs.writeFile(inFile, inputBuffer);
        const attempts = [
            { fps: 12, q: 55, dur: maxSeconds },
            { fps: 10, q: 42, dur: Math.min(maxSeconds, 5) },
            { fps: 8, q: 30, dur: Math.min(maxSeconds, 4) }
        ];
        for (const { fps, q, dur } of attempts) {
            await execFilePromise("ffmpeg", [
                "-y",
                "-i", inFile,
                "-t", String(dur),
                "-vf", `fps=${fps},scale=512:512:force_original_aspect_ratio=increase,crop=512:512`,
                "-vcodec", "libwebp",
                "-lossless", "0",
                "-compression_level", "4",
                "-q:v", String(q),
                "-loop", "0",
                "-an",
                "-preset", "default",
                outFile
            ], { timeout: 45000 });
            const buf = await fs.readFile(outFile);
            if (buf.length <= MAX_MEDIA_BYTES || q === 30) {
                return buf;
            }
        }
    } finally {
        await safeUnlink(inFile, outFile);
    }
}

/* ===================== NATIVE SOUND STICKER SENDER ===================== */

/**
 * Sends a true native WhatsApp Sound Sticker (with mute/unmute speaker badge
 * directly on the sticker bubble — protobuf field 134 + EXIF 0x5741).
 */
export async function sendNativeSoundSticker({
    sock,
    jid,
    quoted,
    webpBuffer,
    audioBuffer,
    audioSeconds = 2,
    emojis = ["🔊"],
    packName = "MR.A Bot",
    publisher = "MR.A Dev"
}) {
    const { proto, generateWAMessage, prepareWAMessageMedia } = baileys;
    installSoundStickerCodec(proto);

    const soundSha256 = crypto.createHash("sha256").update(audioBuffer).digest("base64");
    const durationMs = Math.max(1000, Math.min(10000, Math.round((audioSeconds || 2) * 1000)));
    const finalWebp = injectSoundExif(webpBuffer, {
        packName,
        publisher,
        emojis,
        soundSha256,
        durationMs
    });

    const userJid = sock.authState?.creds?.me?.id || sock.user?.id;
    if (!userJid) throw new Error("Socket WhatsApp belum terautentikasi");

    // 1. Upload audio attachment (Ogg/Opus, ptt: false)
    const audioPrepared = await prepareWAMessageMedia(
        {
            audio: audioBuffer,
            mimetype: "audio/ogg; codecs=opus",
            ptt: false,
            seconds: Math.max(1, Math.round(audioSeconds || 1))
        },
        {
            upload: sock.waUploadToServer,
            logger: sock.logger,
            jid
        }
    );
    const audioBytes = proto.Message.AudioMessage.encode(audioPrepared.audioMessage).finish();

    // 2. Generate standard stickerMessage (so Baileys emits <enc mediatype="sticker">)
    const fullMsg = await generateWAMessage(
        jid,
        {
            sticker: finalWebp,
            width: 512,
            height: 512,
            isAnimated: true,
            mimetype: "image/webp"
        },
        {
            userJid,
            upload: sock.waUploadToServer,
            logger: sock.logger,
            quoted
        }
    );

    // 3. Attach sound payload so our encode hook writes protobuf field 134 on the wire
    let pending = null;
    if (fullMsg.message?.stickerMessage) {
        fullMsg.message.stickerMessage.stickerSentTs = Date.now();
        pending = registerPending(fullMsg.message.stickerMessage, {
            audioBytes,
            premium: 0,
            emojis: emojis.join("")
        });
    }

    try {
        await sock.relayMessage(jid, fullMsg.message, {
            messageId: fullMsg.key.id
        });
    } catch (err) {
        if (pending && fullMsg.message?.stickerMessage) {
            unregisterPending(fullMsg.message.stickerMessage, pending);
        }
        throw err;
    }

    return {
        messageId: fullMsg.key.id,
        webpBytes: finalWebp.length,
        audioBytes: audioBuffer.length,
        audioSeconds,
        soundSha256
    };
}
