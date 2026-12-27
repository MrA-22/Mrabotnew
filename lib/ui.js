import fs from "fs";
import baileys from "@whiskeysockets/baileys";
import { trackSentMessage } from "./msgUtils.js";

const { generateWAMessageFromContent, prepareWAMessageMedia, proto } = baileys;

export const DIVIDER = "";
export const FOOTER = "MR.A Bot • Ketik .menu untuk menu";

/* ===================== NUMBER & RUPIAH FORMATTERS ===================== */

function trimDec(n) {
    const fixed = Number(n).toFixed(2).replace(/\.?0+$/, "");
    return fixed.replace(".", ",");
}

const BIG_UNITS = [
    [1e27, "Oktiliun"],
    [1e24, "Septiliun"],
    [1e21, "Sekstiliun"],
    [1e18, "Kuintiliun"],
    [1e15, "Kuadriliun"],
    [1e12, "Triliun"],
    [1e9, "Miliar"]
];

export function formatNumber(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return "∞";
    const abs = Math.abs(num);
    if (abs >= 1e30) return "∞";
    for (const [threshold, label] of BIG_UNITS) {
        if (abs >= threshold) {
            return `${trimDec(num / threshold)} ${label}`;
        }
    }
    return Math.round(num).toLocaleString("id-ID");
}

export function formatRupiah(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return "Rp ∞";
    const sign = num < 0 ? "-" : "";
    const abs = Math.abs(num);

    if (abs >= 1e30) return `${sign}Rp ∞`;
    for (const [threshold, label] of BIG_UNITS) {
        if (abs >= threshold) {
            return `${sign}Rp ${trimDec(abs / threshold)} ${label}`;
        }
    }
    return `${sign}Rp ${Math.round(abs).toLocaleString("id-ID")}`;
}

export function formatLimit(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return "∞ Unlimited";
    if (num >= 1e9) return "∞ Unlimited";
    if (num < 0) return "0";
    return Math.round(num).toLocaleString("id-ID");
}

export function getLevelInfo(xp = 0) {
    const safeXp = Math.max(0, Number(xp) || 0);
    const xpPerLevel = 50;
    const level = Math.floor(safeXp / xpPerLevel) + 1;
    const progress = Math.round(safeXp % xpPerLevel);
    const percent = Math.min(100, Math.round((progress / xpPerLevel) * 100));

    let rank = "Pemula";
    if (level >= 20) rank = "Legenda";
    else if (level >= 15) rank = "Grandmaster";
    else if (level >= 10) rank = "Master";
    else if (level >= 6) rank = "Pro";
    else if (level >= 3) rank = "Penjelajah";

    return {
        level,
        rank,
        xp: Math.round(safeXp),
        progress,
        nextXp: xpPerLevel,
        percent,
        bar: `${progress}/${xpPerLevel} XP (${percent}%)`
    };
}

/* ===================== CLEAN NATURAL WHATSAPP CARD BUILDERS ===================== */

/**
 * Clean, airy WhatsApp message layout using only *bold*, _italic_, and spacing.
 * No broken dashed lines, no vertical blockquote spam, no gray monospace pill clutter.
 */
export function card(title, bodyLines = [], footer = FOOTER) {
    const cleanTitle = String(title || "").trim();
    const lines = Array.isArray(bodyLines)
        ? bodyLines.filter(l => l !== null && l !== undefined)
        : String(bodyLines || "").split("\n");

    const parts = [];
    if (cleanTitle) parts.push(`*${cleanTitle}*`);

    const body = lines.join("\n").replace(/^\s*\n+|\n+\s*$/g, "");
    if (body) parts.push(body);

    if (footer) parts.push(`_${footer}_`);
    return parts.join("\n\n").trim();
}

export function rows(items = []) {
    return items
        .filter(([label, value]) => label !== undefined && value !== undefined)
        .map(([label, value]) => `*${label}:* ${value}`);
}

/**
 * Normalizes legacy broken Unicode box strings (╭── ... ──⬣ / │ / ╰⬣ / ──── / ▱▰)
 * and strips noisy blockquote/backtick clutter into clean natural WhatsApp replies.
 */
export function beautifyReplyText(raw) {
    if (typeof raw !== "string") return raw;

    const hasLegacyBox = /[╭╰⬣⭓▰▱]/.test(raw) || /^[│┃┣]/m.test(raw) || /[─═━]{4,}/.test(raw);
    const hasHugeRp = /Rp\s*[\d.,]{13,}/i.test(raw);
    if (!hasLegacyBox && !hasHugeRp) return raw;

    const lines = raw.split(/\r?\n/);
    const out = [];

    for (let i = 0; i < lines.length; i++) {
        let line = lines[i];

        // Drop pure divider / closing border lines (────, ════, ╰──⬣, ╰⬣)
        if (/^\s*[╰└][─═━\-]*[⬣⭓╯╮]?\s*$/.test(line) || /^\s*[─═━\-]{3,}[⬣⭓╯╮]?\s*$/.test(line)) {
            if (out.length > 0 && out[out.length - 1] !== "") out.push("");
            continue;
        }

        // Convert opening box headers like: ╭──💣 *BOM!* ──⬣ or ╭═══〔 🤖 *TITLE* 〕═══⬣
        const headerMatch = line.match(/^\s*[╭═][─═━\s]*[〔\[]?\s*(.*?)\s*[〕\]]?[─═━\s]*[⬣⭓╮]?\s*$/);
        if (headerMatch && /[╭⬣⭓]/.test(line)) {
            const titleText = headerMatch[1].replace(/\*/g, "").trim();
            if (titleText) {
                out.push(`*${titleText}*`);
                out.push("");
            }
            continue;
        }

        // Strip leading box side bars (│, ┃, ┣)
        line = line.replace(/^\s*[│┃┣]\s?/, "");

        // Strip ugly broken parallelogram bars (▰▱)
        line = line.replace(/\s*[▰▱]+/g, "");

        // Normalize ugly raw "Rp 100,000,000,000,000..." or English thousands "5,288"
        line = line.replace(/Rp\s*([\d.,]+)(?![\w])/gi, (match, numStr) => {
            const digitsOnly = numStr.replace(/[.,]/g, "");
            if (digitsOnly.length >= 13) {
                const n = Number(digitsOnly);
                if (Number.isFinite(n)) return formatRupiah(n);
            }
            if (/^\d{1,3}(,\d{3})+$/.test(numStr)) {
                return `Rp ${numStr.replace(/,/g, ".")}`;
            }
            return match;
        });

        out.push(line);
    }

    return out
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/**
 * Wraps sock.sendMessage so every text/caption reply across all bot modules
 * automatically uses the clean, consistent modern style.
 */
export function createStyledSock(sock) {
    return new Proxy(sock, {
        get(target, prop, receiver) {
            if (prop === "sendMessage") {
                return async (jid, content, options) => {
                    let next = content;
                    if (content && typeof content === "object") {
                        next = { ...content };
                        if (typeof next.text === "string") {
                            next.text = beautifyReplyText(next.text);
                        }
                        if (typeof next.caption === "string") {
                            next.caption = beautifyReplyText(next.caption);
                        }
                    }
                    try {
                        const res = await target.sendMessage(jid, next, options);
                        return trackSentMessage(res);
                    } catch (err) {
                        const errMsg = err?.message || String(err);
                        if (options && options.quoted) {
                            console.warn(`⚠️ [createStyledSock] Pengiriman dengan quoted ke ${jid} gagal (${errMsg}). Mengirim ulang tanpa quoted...`);
                            const { quoted, ...cleanOptions } = options;
                            const res = await target.sendMessage(jid, next, cleanOptions);
                            return trackSentMessage(res);
                        }
                        throw err;
                    }
                };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? value.bind(target) : value;
        }
    });
}

/* ===================== INTERACTIVE BUTTON MESSAGE HELPER ===================== */

/**
 * Sends a Baileys v6 interactive button/list menu compatible with Android & iOS.
 * Falls back cleanly to standard image+caption (guaranteed visible on every WA client)
 * if interactive relay fails.
 */
export async function sendInteractiveButtons({
    sock,
    from,
    msg,
    title,
    body,
    footer = FOOTER,
    imagePath = null,
    imageBuffer = null,
    buttons = [],
    mentionJid = null
}) {
    let mediaBuffer = imageBuffer;
    if (!mediaBuffer && imagePath && fs.existsSync(imagePath)) {
        try {
            mediaBuffer = fs.readFileSync(imagePath);
        } catch {
            mediaBuffer = null;
        }
    }

    const contextInfo = {};
    if (mentionJid && typeof mentionJid === "string") {
        contextInfo.mentionedJid = [mentionJid];
    }

    const isGroup = typeof from === "string" && from.endsWith("@g.us");
    if (isGroup) {
        const groupFooter = (footer || "").replace(/Pilih menu di bawah|Tekan tombol di bawah.*/gi, "Ketik .allmenu untuk daftar lengkap");
        const fullCaption = title ? card(title, [body], groupFooter) : body;
        const mentions = contextInfo.mentionedJid || [];
        if (mediaBuffer) {
            try {
                await sock.sendMessage(from, { image: mediaBuffer, caption: fullCaption, mentions }, { quoted: msg });
                return { sent: true, mode: "group_standard" };
            } catch (imgErr) {
                console.warn("⚠️ Gagal kirim gambar menu di grup, fallback ke teks:", imgErr?.message || imgErr);
            }
        }
        await sock.sendMessage(from, { text: fullCaption, mentions }, { quoted: msg });
        return { sent: true, mode: "group_text_fallback" };
    }

    try {
        let headerMedia = {};
        let hasMediaAttachment = false;
        if (mediaBuffer && sock.waUploadToServer) {
            try {
                const uploaded = await prepareWAMessageMedia(
                    { image: mediaBuffer },
                    { upload: sock.waUploadToServer }
                );
                if (uploaded?.imageMessage) {
                    headerMedia = { imageMessage: uploaded.imageMessage };
                    hasMediaAttachment = true;
                }
            } catch (err) {
                console.warn("⚠️ Gagal upload header menu interaktif:", err.message);
            }
        }

        const interactiveContent = {
            viewOnceMessage: {
                message: {
                    messageContextInfo: {
                        deviceListMetadata: {},
                        deviceListMetadataVersion: 2
                    },
                    interactiveMessage: proto.Message.InteractiveMessage.create({
                        body: proto.Message.InteractiveMessage.Body.create({
                            text: String(body || "")
                        }),
                        footer: proto.Message.InteractiveMessage.Footer.create({
                            text: String(footer || "")
                        }),
                        header: proto.Message.InteractiveMessage.Header.create({
                            title: String(title || ""),
                            subtitle: "",
                            hasMediaAttachment,
                            ...headerMedia
                        }),
                        nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                            buttons: buttons.map(b => ({
                                name: b.name,
                                buttonParamsJson: typeof b.buttonParamsJson === "string"
                                    ? b.buttonParamsJson
                                    : JSON.stringify(b.buttonParamsJson || {})
                            }))
                        }),
                        contextInfo
                    })
                }
            }
        };

        const waMsg = generateWAMessageFromContent(
            from,
            interactiveContent,
            {
                userJid: sock.user?.id,
                quoted: msg
            }
        );

        await sock.relayMessage(from, waMsg.message, {
            messageId: waMsg.key.id,
            additionalNodes: [
                {
                    tag: "biz",
                    attrs: {},
                    content: [
                        {
                            tag: "interactive",
                            attrs: {
                                type: "native_flow",
                                v: "1"
                            },
                            content: [
                                {
                                    tag: "native_flow",
                                    attrs: {
                                        v: "9",
                                        name: "mixed"
                                    }
                                }
                            ]
                        }
                    ]
                }
            ]
        });

        return { sent: true, mode: "interactive" };
    } catch (err) {
        console.warn("⚠️ Fallback ke menu gambar standar:", err.message);
        const fullCaption = title ? card(title, [body], footer) : body;
        const payload = mediaBuffer
            ? { image: mediaBuffer, caption: fullCaption, mentions: contextInfo.mentionedJid || [] }
            : { text: fullCaption, mentions: contextInfo.mentionedJid || [] };
        await sock.sendMessage(from, payload, { quoted: msg });
        return { sent: true, mode: "fallback" };
    }
}
