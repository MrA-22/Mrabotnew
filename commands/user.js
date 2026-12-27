import { getAllUserData, setAllUserData } from '../lib/userDB.js';
import { card, rows, formatRupiah, formatLimit, getLevelInfo } from '../lib/ui.js';
import { fetchUserProfilePicture, buildProfileCardBuffer } from '../lib/profileCard.js';

function extractSenderId(msg) {
    try {
        const fromGroup = msg?.key?.remoteJid?.endsWith('@g.us');
        const rawId = fromGroup ? (msg?.key?.participant || msg?.participant) : msg?.key?.remoteJid;
        return rawId || null;
    } catch {
        return null;
    }
}

function resolveToMainId(rawId) {
    const userDB = getAllUserData();
    const cleanId = rawId.replace(/@s\.whatsapp\.net$/, '').replace(/@lid$/, '');
    return userDB[cleanId] ? cleanId : null;
}

function registerOrUpdateUser(msg) {
    const userDB = getAllUserData();
    const rawId = msg.key.participant || msg.key.remoteJid;
    const altId = msg.key.participantAlt || (!msg.key.remoteJid?.endsWith('@g.us') ? msg.key.remoteJidAlt : null);
    const pushName = msg.pushName || 'Unknown';

    // Gunakan rawId bersih sebagai key
    const cleanId = rawId.replace(/:\d+(?=@)/, '').replace(/@s\.whatsapp\.net$/, '').replace(/@lid$/, '');

    // Jika sudah terdaftar, lengkapi daftar ids jika ada alt phone JID baru
    if (userDB[cleanId]) {
        const ids = Array.isArray(userDB[cleanId].ids) ? [...userDB[cleanId].ids] : [];
        let changed = false;
        for (const candidate of [rawId, altId]) {
            if (candidate && !ids.includes(candidate)) {
                ids.push(candidate);
                changed = true;
            }
        }
        if (changed) {
            userDB[cleanId].ids = ids;
            setAllUserData(userDB);
        }
        return cleanId;
    }

    // Jika belum, buat entry baru
    const initialIds = [rawId];
    if (altId && !initialIds.includes(altId)) initialIds.push(altId);

    userDB[cleanId] = {
        pushName,
        ids: initialIds,
    };

    setAllUserData(userDB);
    return cleanId;
}

const OWNER = [
    "6281344195326",   // nomor asli
    "98321163149341"   // id dari bot
];

function cleanNumber(id) {
    return id
        ?.replace(/@s\.whatsapp\.net$/, '')
        ?.replace(/@lid$/, '')
        ?.replace(/[^0-9]/g, '');
}

function isOwner(rawId) {
    const clean = cleanNumber(rawId);
    console.log("OWNER CHECK:", clean);
    return OWNER.includes(clean);
}

function normalizeJid(id) {
    if (!id) return null;

    // kalau sudah jid valid, balikin
    if (id.endsWith("@s.whatsapp.net")) return id;
    if (id.endsWith("@lid")) return id;

    // kalau nomor biasa
    return id.replace(/[^0-9]/g, '') + "@s.whatsapp.net";
}
function toKey(id) {
    return id
        .replace(/@s\.whatsapp\.net$/, '')
        .replace(/@lid$/, '')
        .replace(/@lid@s\.whatsapp\.net$/, '')
        .trim();
}

function getTargetAndAmount(msg, args) {
    const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
    const mentioned = contextInfo?.mentionedJid?.[0];

    if (!mentioned) return { error: "mention" };

    const targetKey = resolveToMainId(mentioned);
    if (!targetKey) return { error: "notfound" };

    const numberArg = args.find(a => /^\d+$/.test(a));
    const amount = parseInt(numberArg);

    if (!amount || amount <= 0) return { error: "amount" };

    return { targetKey, amount, mentioned };
}
export const userCommands = async (sock, msg, from, _, cmd, args) => {
    const userKey = registerOrUpdateUser(msg);
    if (!userKey) {
        return sock.sendMessage(from, {
            text: `⚠️ Gagal membaca ID pengguna. Coba lagi atau kirim dari akun WhatsApp biasa.`,
        }, { quoted: msg });
    }

    const userDB = getAllUserData();

    if (cmd === "daftar") {
        if (userDB[userKey]?.umur) {
            return sock.sendMessage(from, {
                text: card("ℹ️ SUDAH TERDAFTAR", [
                    "Akun kamu sudah aktif di *MR.A Bot*.",
                    "Ketik *.profil* untuk melihat data akunmu."
                ])
            }, { quoted: msg });
        }

        const rawInput = args.join(" ").trim();
        let name = "";
        let umur = "";
        if (rawInput.includes("|")) {
            [name, umur] = rawInput.split("|").map(v => v.trim());
        } else if (args.length >= 2 && !isNaN(args[args.length - 1])) {
            umur = args[args.length - 1];
            name = args.slice(0, -1).join(" ").trim();
        }
        if (!name || !umur || isNaN(umur) || Number(umur) <= 0 || Number(umur) > 120) {
            return sock.sendMessage(from, {
                text: card("⚠️ FORMAT PENDAFTARAN", [
                    "Gunakan format berikut:",
                    "• *.daftar Arif | 20*",
                    "• *.daftar Arif 20*"
                ])
            }, { quoted: msg });
        }

        userDB[userKey] = {
            ...userDB[userKey],
            name,
            umur: Number(umur),
            saldo: userDB[userKey]?.saldo || 500000,
            pasangan: userDB[userKey]?.pasangan || "",
            tanggalJadian: userDB[userKey]?.tanggalJadian || "",
            xp: userDB[userKey]?.xp || 0,
            Vidlimit: userDB[userKey]?.Vidlimit || 10,
            lastClaim: userDB[userKey]?.lastClaim || null
        };
        setAllUserData(userDB);

        return sock.sendMessage(from, {
            text: card("✅ PENDAFTARAN BERHASIL", [
                `Selamat datang, *${name}*! 🎉`,
                "",
                ...rows([
                    ["Umur", `${umur} tahun`],
                    ["Saldo Awal", formatRupiah(userDB[userKey].saldo)],
                    ["Limit Media", formatLimit(userDB[userKey].Vidlimit)]
                ]),
                "",
                "• Ketik *.profil* untuk melihat kartu profilmu",
                "• Ketik *.lmclaim* untuk klaim limit harian"
            ])
        }, { quoted: msg });
    }

    if (cmd === "profil") {
        const selfRawId = msg.key.participant || msg.key.remoteJid || "";
        let targetRawId = selfRawId;
        let isSelf = true;

        const contextInfo = msg.message?.extendedTextMessage?.contextInfo;

        if (contextInfo?.participant) {
            targetRawId = contextInfo.participant;
            isSelf = false;
        } else if (contextInfo?.mentionedJid?.length) {
            targetRawId = contextInfo.mentionedJid[0];
            isSelf = false;
        } else {
            const text = msg.message?.conversation || msg.message?.extendedTextMessage?.text || "";
            const mentionMatch = text.match(/@(\d{5,16})/);
            if (mentionMatch) {
                // Keep exact domain if user exists in DB as @lid or @s.whatsapp.net
                const matchedId = mentionMatch[1];
                const savedIds = userDB[matchedId]?.ids;
                targetRawId = (Array.isArray(savedIds) && savedIds.find(i => i.endsWith("@s.whatsapp.net")))
                    || (Array.isArray(savedIds) && savedIds[0])
                    || `${matchedId}@s.whatsapp.net`;
                isSelf = matchedId === userKey;
            }
        }

        const targetKey = toKey(targetRawId.replace(/:\d+(?=@)/, ""));
        const data = userDB[targetKey];
        if (!data || !data.umur) {
            return sock.sendMessage(from, {
                text: card("Belum Terdaftar", [
                    "Akun belum terdaftar di *MR.A Bot*.",
                    "Daftar cepat: *.daftar Nama | Umur*"
                ])
            }, { quoted: msg });
        }

        const { buffer: realAvatar } = await fetchUserProfilePicture({
            sock,
            msg,
            from,
            targetRawId,
            targetKey,
            userDB,
            isSelf
        });

        const lvl = getLevelInfo(data.xp || 0);
        const displayName = data.name || data.pushName || "Pengguna";
        const saldoText = formatRupiah(data.saldo || 0);
        const limitText = formatLimit(data.Vidlimit || 0);
        const statusAsmara = data.pasangan
            ? `Berpasangan (${userDB[data.pasangan]?.name || data.pasangan})`
            : "Lajang";

        const profileCaption = [
            `*${displayName}* · ${lvl.rank} (Lv. ${lvl.level})`,
            "",
            `*Saldo:* ${saldoText}`,
            `*Limit:* ${limitText}`,
            `*Status:* ${statusAsmara}${data.pasangan && data.tanggalJadian ? ` (${data.tanggalJadian})` : ""}`,
            "",
            `_Ketik .lmclaim untuk bonus +10 limit harian._`
        ].join("\n");

        let cardBuffer = null;
        try {
            cardBuffer = await buildProfileCardBuffer({
                avatarBuffer: realAvatar,
                name: displayName,
                age: data.umur,
                rank: lvl.rank,
                level: lvl.level,
                progress: lvl.progress,
                nextXp: lvl.nextXp,
                percent: lvl.percent,
                saldoText,
                limitText,
                statusText: statusAsmara
            });
        } catch (err) {
            console.warn("⚠️ Gagal render kartu profil:", err.message);
        }

        const finalImage = cardBuffer || realAvatar;
        if (finalImage) {
            return sock.sendMessage(from, {
                image: finalImage,
                caption: profileCaption
            }, { quoted: msg });
        }
        return sock.sendMessage(from, { text: profileCaption }, { quoted: msg });
    }
};

export async function claimVidCommand({ sock, msg, from }) {
    const rawId = extractSenderId(msg);
    const userKey = resolveToMainId(rawId);
    const userDB = getAllUserData();
    const user = userDB[userKey];

    if (!user) {
        return sock.sendMessage(from, {
            text: card("🚫 BELUM TERDAFTAR", [
                "Kamu belum memiliki akun.",
                "Daftar dulu dengan: *.daftar Nama | Umur*"
            ])
        }, { quoted: msg });
    }

    const today = new Date().toISOString().split('T')[0];
    if (user.lastVidClaim === today) {
        return sock.sendMessage(from, {
            text: card("🕒 SUDAH KLAIM HARI INI", [
                "Kamu sudah mengambil bonus limit harian hari ini.",
                "Silakan klaim lagi besok ya!"
            ])
        }, { quoted: msg });
    }

    user.Vidlimit = (user.Vidlimit || 0) + 10;
    user.lastVidClaim = today;
    userDB[userKey] = user;
    setAllUserData(userDB);

    return sock.sendMessage(from, {
        text: card("🎁 KLAIM LIMIT BERHASIL", [
            "Bonus harian telah ditambahkan ke akunmu!",
            "",
            ...rows([
                ["Bonus", "+10 limit"],
                ["Total Limit", formatLimit(user.Vidlimit)]
            ])
        ])
    }, { quoted: msg });
}

export async function tflimitCommand({ sock, msg, from, args }) {
    const rawId = extractSenderId(msg);
    const userKey = resolveToMainId(rawId);
    const userDB = getAllUserData();
    const sender = userDB[userKey];

    if (!sender) {
        return sock.sendMessage(from, {
            text: card("🚫 BELUM TERDAFTAR", [
                "Kamu belum terdaftar.",
                "Ketik: *.daftar Nama | Umur*"
            ])
        }, { quoted: msg });
    }

    // Ambil target dari mention
    const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
    const mentioned = contextInfo?.mentionedJid?.[0];

    if (!mentioned) {
        return sock.sendMessage(from, {
            text: card("⚠️ FORMAT TRANSFER LIMIT", [
                "Tag penerima lalu masukkan jumlah limit.",
                "Contoh: *.tflimit @user 5*"
            ])
        }, { quoted: msg });
    }

    const targetKey = resolveToMainId(mentioned);

    if (!targetKey) {
        return sock.sendMessage(from, {
            text: `⚠️ User target belum pernah terdeteksi oleh bot.\n📩 Suruh dia kirim pesan dulu ke bot.`
        }, { quoted: msg });
    }

    const target = userDB[targetKey];

    if (!target || !target.umur) {
        return sock.sendMessage(from, {
            text: `⚠️ User target belum terdaftar.`
        }, { quoted: msg });
    }

    // Tidak bisa kirim ke diri sendiri
    if (targetKey === userKey) {
        return sock.sendMessage(from, {
            text: `⚠️ Tidak bisa transfer ke diri sendiri.`
        }, { quoted: msg });
    }

    // Ambil jumlah limit
    const numberArg = args.find(a => /^\d+$/.test(a));
    const amount = parseInt(numberArg);

    if (!amount || amount <= 0) {
        return sock.sendMessage(from, {
            text: `⚠️ Masukkan jumlah limit yang valid.\nContoh: !tflimit @user 5`
        }, { quoted: msg });
    }

    // Cek limit cukup atau tidak
    if ((sender.Vidlimit || 0) < amount) {
        return sock.sendMessage(from, {
            text: card("❌ LIMIT TIDAK CUKUP", [
                `Limit kamu saat ini: *${formatLimit(sender.Vidlimit || 0)}*`,
                `Dibutuhkan: *${formatLimit(amount)}*`
            ])
        }, { quoted: msg });
    }

    // Proses transfer
    sender.Vidlimit -= amount;
    target.Vidlimit = (target.Vidlimit || 0) + amount;

    userDB[userKey] = sender;
    userDB[targetKey] = target;
    setAllUserData(userDB);

    return sock.sendMessage(from, {
        text: card("💸 TRANSFER LIMIT BERHASIL", [
            ...rows([
                ["Dari", sender.name || sender.pushName || "-"],
                ["Kepada", `@${targetKey}`],
                ["Jumlah", `${formatLimit(amount)} limit`],
                ["Sisa Limit", formatLimit(sender.Vidlimit)]
            ])
        ]),
        mentions: [mentioned]
    }, { quoted: msg });
}


export async function addLimitCommand({ sock, msg, from, args }) {
    const rawId = extractSenderId(msg);
    const userKey = resolveToMainId(rawId);
    const userDB = getAllUserData();

    if (!isOwner(rawId)) {
        return sock.sendMessage(from, { text: "❌ Khusus owner." }, { quoted: msg });
    }

    const { targetKey, amount, mentioned, error } = getTargetAndAmount(msg, args);

    if (error === "mention") return sock.sendMessage(from, { text: "❌ Tag user." }, { quoted: msg });
    if (error === "notfound") return sock.sendMessage(from, { text: "❌ User belum chat bot." }, { quoted: msg });
    if (error === "amount") return sock.sendMessage(from, { text: "❌ Jumlah tidak valid." }, { quoted: msg });

    const target = userDB[targetKey];
    target.Vidlimit = (target.Vidlimit || 0) + amount;

    userDB[targetKey] = target;
    setAllUserData(userDB);

    return sock.sendMessage(from, {
        text: `✅ +${amount} limit ke @${targetKey}\n📦 Total: ${target.Vidlimit}`,
        mentions: [mentioned]
    }, { quoted: msg });
}

export async function setLimitCommand({ sock, msg, from, args }) {
    const rawId = extractSenderId(msg);
    const userDB = getAllUserData();

    const userKey = toKey(rawId);

    console.log("OWNER:", userKey);

    // 🔒 hanya owner
    if (!isOwner(rawId)) {
        return sock.sendMessage(from, {
            text: "❌ Khusus owner."
        }, { quoted: msg });
    }

    // 📌 ambil jumlah
    const amount = parseInt(args[0], 10);

    if (isNaN(amount) || amount < 0) {
        return sock.sendMessage(from, {
            text: "❌ Masukkan jumlah yang valid.\nContoh: !setlimit 10"
        }, { quoted: msg });
    }

    // ❗ pastikan user ada di DB
    if (!userDB[userKey]) {
        userDB[userKey] = {
            pushName: msg.pushName || "Owner",
            Vidlimit: 0
        };
    }

    // ✅ set limit ke diri sendiri
    userDB[userKey].Vidlimit = amount;

    setAllUserData(userDB);

    console.log("SET LIMIT OWNER:", userKey, amount);

    return sock.sendMessage(from, {
        text: card("✅ LIMIT OWNER DIPERBARUI", [
            ...rows([
                ["Akun", "Owner"],
                ["Limit Baru", formatLimit(amount)]
            ])
        ])
    }, { quoted: msg });
}

export async function remLimitCommand({ sock, msg, from, args }) {
    const rawId = extractSenderId(msg);
    const userKey = resolveToMainId(rawId);
    const userDB = getAllUserData();

    if (!isOwner(rawId)) {
        return sock.sendMessage(from, { text: "❌ Khusus owner." }, { quoted: msg });
    }

    const { targetKey, amount, mentioned, error } = getTargetAndAmount(msg, args);

    if (error) {
        return sock.sendMessage(from, { text: "❌ Format salah." }, { quoted: msg });
    }

    const target = userDB[targetKey];
    target.Vidlimit = Math.max(0, (target.Vidlimit || 0) - amount);

    userDB[targetKey] = target;
    setAllUserData(userDB);

    return sock.sendMessage(from, {
        text: `✅ -${amount} limit dari @${targetKey}\n📦 Sisa: ${target.Vidlimit}`,
        mentions: [mentioned]
    }, { quoted: msg });
}