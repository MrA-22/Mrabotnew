import fs from 'fs';
import path from 'path';
import {
    menuCommand,
    allMenu,
    menuStiker,
    menuAI,
    menuDownloader,
    menuGame,
    menuProfil,
    tutorialMenu
} from '../commands/menu.js';
import { ownerCommand } from '../commands/owner.js';
import { adminMenuCommand } from '../commands/admin.js';
import { omCommand, gambarCommand, cuacaCommand, vidCommand } from '../commands/ai.js';
import { sendMediaBack } from '../commands/q.js';
import { downloaderCommand, audioDownloaderCommand, play, Apk } from '../commands/downloader.js';
import { lirik } from '../commands/lirik_ai.js';
import { userCommands, claimVidCommand, tflimitCommand, addLimitCommand, setLimitCommand, remLimitCommand } from "../commands/user.js";
import { bucinCommands } from "../commands/bucin.js";
import { voiceStickerCommand, ttsCommand, toVnCommand } from "../commands/voiceSticker.js";
import { createStyledSock } from "../lib/ui.js";
import { botSentIds, extractMessageText, unwrapMessageContent } from "../lib/msgUtils.js";
import {
    funCommands,
    whoamiCommand,
    jawabWhoamiCommand,
    tebakLagu,
    skipLagu,
    clueLagu,
    stoplg,
    tebakGambar,
    skipGambar,
    clueGambar,
    stopgm,
    getRandomWaifu,
    getRandomAnime
} from '../commands/game.js';
import { stickerFromImage, stickerFromText, memeSticker, stickerAnimasi, stickerReply, toImg } from '../commands/tools.js'
import { vidsCommand } from "../commands/vids.js";
import { handleGroupFeatures, groupTagHandler } from '../commands/fiturgrup.js';
const groupCache = new Map();

const ADMIN_CMDS = new Set([
    'clg', 'cld', 'opg', 'kick', 'admin', 'unadmin',
    'antistatus', 'antilink', 'badword', 'antibot',
    'del', 'delete', 'notif', 'tagall', 'hidetag',
    'setqc', 'delqc', 'setintrocard', 'setoutcard', 'gruppic',
    'invt', 'linkgroup', 'linkgrup'
]);

export function invalidateGroupCache(jid) {
    if (jid) groupCache.delete(jid);
}

async function getGroupMetadataCached(jid, sock, forceRefresh = false) {
    if (!forceRefresh && groupCache.has(jid)) {
        return groupCache.get(jid);
    }
    try {
        const metadata = forceRefresh && typeof sock.refreshGroupMetadata === "function"
            ? await sock.refreshGroupMetadata(jid)
            : await sock.groupMetadata(jid);
        if (metadata && metadata.participants) {
            groupCache.set(jid, metadata);
            setTimeout(() => groupCache.delete(jid), 60_000);
            return metadata;
        }
    } catch (err) {
        try {
            if (typeof sock.groupFetchAllParticipating === "function") {
                const all = await sock.groupFetchAllParticipating();
                if (all && all[jid]) {
                    groupCache.set(jid, all[jid]);
                    setTimeout(() => groupCache.delete(jid), 60_000);
                    return all[jid];
                }
            }
        } catch {}
        console.warn('⚠️ Gagal ambil metadata grup:', err.message);
    }
    return null;
}

function resolveGroupRoles(metadata, msg, rawSock, extraBotIds = []) {
    if (!metadata) return { isAdmin: false, isBotAdmin: false };
    const participants = metadata.participants || [];

    const senderJid = msg.key.participant || msg.participant || msg.key.remoteJid || "";
    const senderAltJid = msg.key.participantAlt || "";
    const cleanSender = senderJid.split('@')[0].split(':')[0];
    const cleanSenderAlt = senderAltJid ? senderAltJid.split('@')[0].split(':')[0] : '';

    const botCandidates = [
        rawSock?.user?.id,
        rawSock?.user?.lid,
        rawSock?.authState?.creds?.me?.id,
        rawSock?.authState?.creds?.me?.lid,
        ...extraBotIds
    ]
        .filter(Boolean)
        .map(v => String(v).split('@')[0].split(':')[0])
        .filter(Boolean);

    const matchParticipant = (p, targetClean) => {
        if (!targetClean) return false;
        return [p.id, p.jid, p.lid, p.phoneNumber]
            .filter(Boolean)
            .some(val => String(val).split('@')[0].split(':')[0] === targetClean);
    };

    const senderData = participants.find(p => matchParticipant(p, cleanSender) || matchParticipant(p, cleanSenderAlt));
    const botData = participants.find(p => botCandidates.some(b => matchParticipant(p, b)));

    return {
        isAdmin: Boolean(senderData?.admin),
        isBotAdmin: Boolean(botData?.admin)
    };
}

export default async function messageHandler(m, rawSock) {
    if (!m?.message || (m.key && m.key.remoteJid === "status@broadcast")) return;
    if (m.key?.id && botSentIds.has(m.key.id)) return;

    const unwrapped = unwrapMessageContent(m.message);
    const msg = unwrapped && unwrapped !== m.message ? { ...m, message: unwrapped } : m;

    const sock = createStyledSock(rawSock);
    const from = msg.key.remoteJid;
    const isGroup = typeof from === "string" && from.endsWith("@g.us");
    let metadata = isGroup ? await getGroupMetadataCached(from, sock) : null;
    // ======================
    // GROUP PERMISSION
    // ======================
    let { isAdmin, isBotAdmin } = isGroup
        ? resolveGroupRoles(metadata, msg, rawSock)
        : { isAdmin: false, isBotAdmin: false };

    // Extract text reliably (ignores senderKeyDistributionMessage / messageContextInfo wrapper keys)
    const text = extractMessageText(m.message).trim();

    // MULTI PREFIX: ! . / #
    const multiPrefix = ['!', '.', '/', '#'];
    const isCommand = text.length > 0 && multiPrefix.includes(text[0]);
    const fullArgs = isCommand ? text.slice(1).trim().split(/\s+/).filter(Boolean) : [];
    const cmd = isCommand && fullArgs[0] ? fullArgs[0].toLowerCase() : '';
    const args = fullArgs.slice(1);

    // Jika perintah admin dijalankan dan status admin/bot-admin masih false di cache,
    // paksa refresh metadata langsung dari WhatsApp agar promosi admin baru langsung terbaca.
    if (isGroup && isCommand && ADMIN_CMDS.has(cmd) && (!isAdmin || !isBotAdmin)) {
        const freshMeta = await getGroupMetadataCached(from, sock, true);
        const extraBotIds = [];
        const botIdForMap = rawSock?.user?.id || rawSock?.authState?.creds?.me?.id;
        if (botIdForMap && rawSock?.signalRepository?.lidMapping?.getLIDForPN) {
            try {
                const mappedLid = await rawSock.signalRepository.lidMapping.getLIDForPN(botIdForMap);
                if (mappedLid) extraBotIds.push(mappedLid);
            } catch {}
        }
        if (freshMeta) {
            metadata = freshMeta;
            ({ isAdmin, isBotAdmin } = resolveGroupRoles(metadata, msg, rawSock, extraBotIds));
        } else if (extraBotIds.length > 0 && metadata) {
            ({ isAdmin, isBotAdmin } = resolveGroupRoles(metadata, msg, rawSock, extraBotIds));
        }
    }

    // ANTI SPAM — Pesan non-command dari akun bot sendiri tidak perlu dibalas
    if (msg.key.fromMe && !isCommand) return;

    // ==== AUTO REPLY: ASSALAMUALAIKUM & SAPAAN (hanya jika bukan command) ====
    const pesanMasuk = text.toLowerCase();
    if (!isCommand && !msg.key.fromMe) {
        if (pesanMasuk.includes("wa'alaikumussalam warahmatullahi wabarakatuh")) return;
        if (pesanMasuk.includes("assalamualaikum") || pesanMasuk.includes("assalamu'alaikum")) {
            try {
                await sock.sendMessage(from, {
                    react: {
                        text: '🕌',
                        key: msg.key,
                    }
                });
            } catch {}

            return sock.sendMessage(from, {
                text: `Wa'alaikumussalam warahmatullahi wabarakatuh 🌟`,
            }, { quoted: msg });
        }

        const sapaan = pesanMasuk.trim();
        let balasan = '';
        let reaction = '';

        const regexSapaan = /^(p+|oi+|hai+|halo+|hallo+|hy+|uy+|hey+|hello+|permisi+|yo+|tes+|woy+|euy+)$/;

        // Deteksi mabar fleksibel
        const isMabar = sapaan.includes("mabar");
        const isMabarFlexible = /maba+r+/i.test(sapaan);

        if (regexSapaan.test(sapaan) || isMabar || isMabarFlexible) {
            if (isMabar || isMabarFlexible) {
                balasan = 'Ayo mabar! Ini ID ML ku: 95384250 😎';
                reaction = '🎮';

                const imagePath = path.join(process.cwd(), "media", "mabar.jpg");

                if (fs.existsSync(imagePath)) {
                    await sock.sendMessage(from, {
                        image: fs.readFileSync(imagePath),
                        caption: balasan
                    }, { quoted: msg });
                } else {
                    await sock.sendMessage(from, { text: balasan }, { quoted: msg });
                }

                try {
                    await sock.sendMessage(from, {
                        react: {
                            text: reaction,
                            key: msg.key
                        }
                    });
                } catch {}

                return;
            }

            if (/^p+$/.test(sapaan)) {
                balasan = 'apa lu p p p  si paing p dah';
                reaction = '🥰';
            } else if (/^oi+$/.test(sapaan)) {
                balasan = 'oi kenapa ko kah';
                reaction = '👀';
            } else if (/^hai+$/.test(sapaan)) {
                balasan = 'hai juga, ada apa?';
                reaction = '😊';
            } else if (/^(halo+|hallo+)$/.test(sapaan)) {
                balasan = 'halo juga kamu 😄';
                reaction = '👋';
            } else if (/^hy+$/.test(sapaan)) {
                balasan = 'iya hy juga';
                reaction = '🙃';
            } else if (/^uy+$/.test(sapaan)) {
                balasan = 'apa uy?';
                reaction = '🤨';
            } else if (/^hey+$/.test(sapaan)) {
                balasan = 'hey hey, santai aja';
                reaction = '😎';
            } else if (/^hello+$/.test(sapaan)) {
                balasan = 'hello juga 👋';
                reaction = '👋';
            } else if (/^permisi+$/.test(sapaan)) {
                balasan = 'iya, silakan masuk 🙏';
                reaction = '🙏';
            } else if (/^yo+$/.test(sapaan)) {
                balasan = 'yo juga, ada apa bro?';
                reaction = '✌';
            } else if (/^tes+$/.test(sapaan)) {
                balasan = 'tes... 1 2 3, masuk kok 🎤';
                reaction = '🎙';
            } else if (/^woy+$/.test(sapaan)) {
                balasan = 'woy apaan sih 😅';
                reaction = '😅';
            } else if (/^euy+$/.test(sapaan)) {
                balasan = 'euy apaan euy 🤔';
                reaction = '🤔';
            }

            await sock.sendMessage(from, { text: balasan }, { quoted: msg });

            try {
                await sock.sendMessage(from, {
                    react: {
                        text: reaction,
                        key: msg.key
                    }
                });
            } catch {}

            return;
        }
    }

    const senderName = msg.pushName || "Pengguna";
    const senderJid = msg.key.participant || msg.key.remoteJid || "";
    const sender = senderJid.split('@')[0].split(':')[0];
    const reply = (replyText) => sock.sendMessage(from, { text: replyText }, { quoted: msg });

    // MENU UTAMA (interaktif tombol + fallback gambar)
    if (cmd === "menu" || cmd === "listmenu") {
        const forceText = cmd === "listmenu" || (args[0] || "").toLowerCase() === "text";
        return await menuCommand({
            sock,
            msg,
            from,
            senderName,
            mentionJid: senderJid,
            forceText
        });
    }

    if (cmd === "allmenu") {
        const menuText = allMenu({ senderName: msg.pushName || "Kamu" });
        try {
            await sock.sendMessage(from, {
                react: { text: "📜", key: msg.key }
            });
        } catch {}
        return await sock.sendMessage(from, {
            text: menuText,
            mentions: senderJid ? [senderJid] : [],
        }, { quoted: msg });
    }
    if (cmd === "tutorial" || cmd === "help") {
        return sock.sendMessage(
            from,
            { text: tutorialMenu() },
            { quoted: msg }
        );
    }

    if (/^owner\??$/i.test(cmd)) {
        return await ownerCommand({ sock, msg, from });
    }

    if (cmd === "menustiker" || cmd === "menusticker") {
        return await menuStiker({ sock, msg, from });
    }
    if (cmd === "menuai" || cmd === "menutools") {
        return await menuAI({ sock, msg, from });
    }
    if (cmd === "menudl" || cmd === "menudownload" || cmd === "menudownloader") {
        return await menuDownloader({ sock, msg, from });
    }
    if (cmd === "menugame" || cmd === "menufun" || cmd === "menubucin") {
        return await menuGame({ sock, msg, from });
    }
    if (cmd === "menuprofil" || cmd === "menuuser") {
        return await menuProfil({ sock, msg, from });
    }

    // MENU ADMIN
    if (cmd === "adminmenu") {
        const mentionJid = msg.key.participant || msg.key.remoteJid;
        return await adminMenuCommand({
            sock,
            msg,
            from,
            mentionJid
        });
    }

    try {
        await handleGroupFeatures({
            sock,
            msg,
            cmd,
            args,
            metadata,
            isGroup,
            isAdmin,
            isBotAdmin,
            reply
        });
    } catch (err) {
        console.error("❌ Error in handleGroupFeatures:", err.message || err);
    }

    // TAG SEMUA
    if (['tagall', 'hidetag'].includes(cmd)) {
        const groupId = msg.key.remoteJid;
        return await groupTagHandler({ sock, msg, from, cmd, args, groupId });
    }

    if (cmd === "stkr") {
        return await stickerFromImage({ sock, msg, from })
    } else if (cmd === "strss") {
        const textSticker = args.join(" ")
        return await stickerFromText({ sock, msg, from, text: textSticker })
    } else if (cmd === "stmm") {
        const textMeme = args.join(" ")
        return await memeSticker({ sock, msg, from, text: textMeme })
    } else if (cmd === "stnim") {
        return await stickerAnimasi({ sock, msg, from })
    } else if (cmd === "rstkr") {
        return stickerReply({ sock, msg, from, text: args.join(" ") })
    }
    if (cmd === "toimg") {
        return await toImg({ sock, msg, from })
    }
    if (["stsuara", "stikersuara", "voicesticker", "svo"].includes(cmd)) {
        return await voiceStickerCommand({ sock, msg, from, args })
    }
    if (["tts", "suara"].includes(cmd)) {
        return await ttsCommand({ sock, msg, from, args })
    }
    if (["tovn", "vn"].includes(cmd)) {
        return await toVnCommand({ sock, msg, from })
    }

    // COMMAND AI
    if (cmd === "om") {
        return await omCommand({ sock, msg, from, text });
    }

    if (cmd === "gam") {
        return await gambarCommand({ sock, msg, from, text });
    }

    if (cmd === "cuaca") {
        return await cuacaCommand({ sock, msg, from, text });
    }

    if (cmd === "vid") {
        return await vidCommand({ sock, msg, from, text });
    }

    if (cmd === "vids") {
        return await vidsCommand({ sock, msg, from, text });
    }


    // Q REPLY MEDIA
    if (cmd === "q") {
        return await sendMediaBack({
            sock,
            msg,
            from
        });
    }

    if ([
        "media", "dl", "download",
        "tt", "tiktok",
        "ig", "instagram", "igdl",
        "fb", "facebook", "fbdl",
        "yt", "ytmp4", "mp4"
    ].includes(cmd)) {
        return await downloaderCommand({ sock, msg, from, text });
    }

    if (["mp3", "ytmp3", "audio", "ttmp3"].includes(cmd)) {
        return await audioDownloaderCommand({ sock, msg, from, sender, cmd, args, text });
    }

    if (["play", "lagu", "musik"].includes(cmd)) {
        return await play(sock, msg, from, sender, cmd, args);
    }

    if (cmd === "apk") {
        return await Apk(sock, msg, from, sender, cmd, args);
    }
    
    if (cmd === "lirik") {
        return lirik(sock, msg, from, sender, cmd, args);
    }

    // PROFIL & USER
    if (['daftar', 'profil'].includes(cmd)) {
        return await userCommands(sock, msg, from, sender, cmd, args);
    }

    if (cmd === "lmclaim") {
        return await claimVidCommand({ sock, msg, from });
    }
    if (cmd === "tflimit") {
        return tflimitCommand({ sock, msg, from, args });
    }
    if (cmd === "addlimit") {
        console.log("COMMAND ADDLIMIT KEPANGGIL");
        return addLimitCommand({ sock, msg, from, args });
    }
    if (cmd === "setlimit") return setLimitCommand({ sock, msg, from, args });
    if (cmd === "remlimit") return remLimitCommand({ sock, msg, from, args });

    // BUCIN
    if (['pacaran', 'putus'].includes(cmd)) {
        return await bucinCommands(sock, msg, from, sender, cmd, args);
    }

    const safeText = typeof text === 'string' ? text.toLowerCase().trim() : "";
    if (["aku mau", "yaudah ayo", "iya mau", "mau", "tolak", "gak mau", "ga mau", "tidak mau", "enggak"].includes(safeText)) {
        await bucinCommands(sock, msg, from, sender, "", text);
    }

    // FUN COMMANDS
    await funCommands(sock, msg, from, sender, cmd, args);
    if (cmd === "whoami") {
        return await whoamiCommand(sock, msg, from);
    }
    await jawabWhoamiCommand(sock, msg, from, sender);

    // TEBAK LAGU
    await tebakLagu(sock, msg, from, sender, cmd, args);
    if (cmd === "skiplg") return await skipLagu(sock, msg, from);
    if (cmd === "cluelg") return await clueLagu(sock, msg, from, sender);
    if (cmd === "stoplg") return await stoplg(sock, msg, from, sender, cmd, args);

    // === TEBAK GAMBAR ===
    await tebakGambar(sock, msg, from, sender, cmd, args);
    if (cmd === "skipgm") return await skipGambar(sock, msg, from, sender, cmd);
    if (cmd === "cluegm") return await clueGambar(sock, msg, from, sender, cmd);
    if (cmd === "stopgm") return await stopgm(sock, msg, from, sender, cmd, args);

    if (cmd === "waifu") {
        try {
            await sock.sendMessage(from, {
                react: { text: "⏳", key: msg.key }
            });

            const img = await getRandomWaifu();
            if (!img) {
                return reply("❌ Gagal mengambil gambar waifu saat ini. Coba lagi ya.");
            }

            await sock.sendMessage(from, {
                image: { url: img },
                caption: "Random Waifu 💖"
            }, { quoted: msg });

            await sock.sendMessage(from, {
                react: { text: "✅", key: msg.key }
            });
        } catch (err) {
            console.error("Waifu error:", err.message);
            await reply("❌ Terjadi kesalahan saat mengambil gambar waifu.");
        }
    }
    if (cmd === "anime") {
        try {
            await sock.sendMessage(from, {
                react: { text: "⏳", key: msg.key }
            });

            const anime = await getRandomAnime();
            if (!anime || !anime.image) {
                return reply("❌ Gagal mengambil rekomendasi anime saat ini. Coba lagi ya.");
            }

            await sock.sendMessage(from, {
                image: { url: anime.image },
                caption:
                    `🎬 *${anime.title}*\n\n${anime.synopsis || "Sinopsis tidak tersedia"}\n🔗 ${anime.url}`
            }, { quoted: msg });

            await sock.sendMessage(from, {
                react: { text: "✅", key: msg.key }
            });
        } catch (err) {
            console.error("Anime error:", err.message);
            await reply("❌ Terjadi kesalahan saat mengambil info anime.");
        }
    }

}


