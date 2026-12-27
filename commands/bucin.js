import { getAllUserData, setAllUserData } from "../lib/userDB.js";

const pendingAjakan = {}; // pacaran
const pendingPutus = {};  // putus

const ACCEPT_WORDS = ["aku mau", "yaudah ayo", "iya mau", "mau"];
const REJECT_WORDS = ["tolak", "gak mau", "ga mau", "tidak mau", "enggak"];

export const bucinCommands = async (sock, msg, from, sender, cmd, args) => {
    const text = (msg.message?.conversation || msg.message?.extendedTextMessage?.text || (Array.isArray(args) ? args.join(" ") : "")).trim();
    const lowerText = text.toLowerCase();

    const mentionJidList = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
    const senderJid = msg.key.participant || msg.key.remoteJid;

    // === AJAK PACARAN (cukup !pacaran @user atau !pacaran yuk @user) ===
    if (cmd === "pacaran") {
        if (mentionJidList.length === 0) {
            return sock.sendMessage(from, {
                text: `╭──💖 AJAK PACARAN ──⬣
│❗ Tag orang yang mau diajak.
│👉 Contoh: *!pacaran @user*
╰⬣`
            }, { quoted: msg });
        }

        const pengajak = sender;
        const yangDiajakJid = mentionJidList[0];
        const yangDiajak = yangDiajakJid.split('@')[0];

        if (yangDiajak === pengajak) {
            return sock.sendMessage(from, {
                text: `😅 Tidak bisa mengajak diri sendiri pacaran.`
            }, { quoted: msg });
        }

        const userDB = getAllUserData();
        const pengajakData = userDB[pengajak];
        const diajakData = userDB[yangDiajak];

        if (!pengajakData || !diajakData) {
            return sock.sendMessage(from, {
                text: `╭──🚫 GAGAL AJAK PACARAN ──⬣
│❌ Pastikan kamu dan @${yangDiajak} sudah *!daftar*.
╰⬣`,
                mentions: [yangDiajakJid]
            }, { quoted: msg });
        }

        if (pengajakData.pasangan || diajakData.pasangan) {
            return sock.sendMessage(from, {
                text: `╭──💢 SUDAH PUNYA PASANGAN ──⬣
│❌ Salah satu dari kalian sudah punya pasangan.
╰⬣`,
                mentions: [yangDiajakJid]
            }, { quoted: msg });
        }

        pendingAjakan[yangDiajak] = {
            pengajak,
            pengajakJid: senderJid,
            targetJid: yangDiajakJid,
            from,
            createdAt: Date.now()
        };

        await sock.sendMessage(from, {
            text: `╭──💘 AJAKAN PACARAN ──⬣
│📢 Hai @${yangDiajak}, kamu diajak pacaran oleh @${pengajak}!
│✅ Balas *aku mau* atau *yaudah ayo* untuk menerima.
│❌ Balas *tolak* jika belum siap.
╰⬣`,
            mentions: [yangDiajakJid, senderJid]
        }, { quoted: msg });
        return;
    }

    // === AJAK PUTUS (cukup !putus @user atau !putus yuk @user) ===
    if (cmd === "putus") {
        const pengajak = sender;
        const userDB = getAllUserData();
        const pengajakData = userDB[pengajak];

        if (!pengajakData) {
            return sock.sendMessage(from, {
                text: `❌ Kamu belum terdaftar. Ketik *!daftar Nama | Umur*`
            }, { quoted: msg });
        }

        // Jika tidak tag siapa-siapa, otomatis gunakan pasangan saat ini
        const yangDiajak = mentionJidList.length > 0
            ? mentionJidList[0].split('@')[0]
            : pengajakData.pasangan;

        if (!yangDiajak) {
            return sock.sendMessage(from, {
                text: `╭──💔 PUTUS ──⬣
│❗ Kamu belum punya pasangan atau belum tag user.
│👉 Contoh: *!putus @user*
╰⬣`
            }, { quoted: msg });
        }

        const yangDiajakJid = mentionJidList[0] || `${yangDiajak}@s.whatsapp.net`;
        const diajakData = userDB[yangDiajak];

        if (!diajakData || pengajakData.pasangan !== yangDiajak || diajakData.pasangan !== pengajak) {
            return sock.sendMessage(from, {
                text: `╭──🚫 BUKAN PASANGAN ──⬣
│❌ Kamu tidak sedang berpacaran dengan @${yangDiajak}.
╰⬣`,
                mentions: [yangDiajakJid]
            }, { quoted: msg });
        }

        pendingPutus[yangDiajak] = {
            pengajak,
            pengajakJid: senderJid,
            targetJid: yangDiajakJid,
            from,
            createdAt: Date.now()
        };

        await sock.sendMessage(from, {
            text: `╭──💔 KONFIRMASI PUTUS ──⬣
│📢 @${yangDiajak}, @${pengajak} mengajak putus.
│Balas *aku mau* untuk menyetujui atau *tolak* untuk membatalkan.
╰⬣`,
            mentions: [yangDiajakJid, senderJid]
        }, { quoted: msg });
        return;
    }

    const penjawab = sender.split("@")[0];

    // === RESPON TOLAK ===
    if (REJECT_WORDS.includes(lowerText)) {
        if (pendingAjakan[penjawab] && pendingAjakan[penjawab].from === from) {
            const { pengajak, pengajakJid, targetJid } = pendingAjakan[penjawab];
            delete pendingAjakan[penjawab];
            return sock.sendMessage(from, {
                text: `💔 @${penjawab} menolak ajakan pacaran dari @${pengajak}. Tetap semangat ya!`,
                mentions: [targetJid, pengajakJid]
            }, { quoted: msg });
        }
        if (pendingPutus[penjawab] && pendingPutus[penjawab].from === from) {
            const { pengajak, pengajakJid, targetJid } = pendingPutus[penjawab];
            delete pendingPutus[penjawab];
            return sock.sendMessage(from, {
                text: `💖 @${penjawab} menolak putus dari @${pengajak}. Kalian masih bersama!`,
                mentions: [targetJid, pengajakJid]
            }, { quoted: msg });
        }
        return;
    }

    // === RESPON TERIMA ===
    if (ACCEPT_WORDS.includes(lowerText)) {
        if (pendingAjakan[penjawab] && pendingAjakan[penjawab].from === from) {
            const { pengajak, pengajakJid, targetJid } = pendingAjakan[penjawab];
            const userDB = getAllUserData();
            const pengajakData = userDB[pengajak];
            const diajakData = userDB[penjawab];

            if (!pengajakData || !diajakData) {
                delete pendingAjakan[penjawab];
                return;
            }

            const now = new Date().toLocaleDateString("id-ID");
            pengajakData.pasangan = penjawab;
            pengajakData.tanggalJadian = now;
            diajakData.pasangan = pengajak;
            diajakData.tanggalJadian = now;

            userDB[pengajak] = pengajakData;
            userDB[penjawab] = diajakData;
            setAllUserData(userDB);
            delete pendingAjakan[penjawab];

            return sock.sendMessage(from, {
                text: `╭──💝 SELAMAT PACARAN ──⬣
│@${penjawab} dan @${pengajak} sekarang resmi pacaran!
│💑 Jadian: ${now}
╰⬣`,
                mentions: [targetJid, pengajakJid]
            }, { quoted: msg });
        }

        if (pendingPutus[penjawab] && pendingPutus[penjawab].from === from) {
            const { pengajak, pengajakJid, targetJid } = pendingPutus[penjawab];
            const userDB = getAllUserData();
            const pengajakData = userDB[pengajak];
            const diajakData = userDB[penjawab];

            if (!pengajakData || !diajakData) {
                delete pendingPutus[penjawab];
                return;
            }

            pengajakData.pasangan = "";
            pengajakData.tanggalJadian = "";
            diajakData.pasangan = "";
            diajakData.tanggalJadian = "";

            userDB[pengajak] = pengajakData;
            userDB[penjawab] = diajakData;
            setAllUserData(userDB);
            delete pendingPutus[penjawab];

            return sock.sendMessage(from, {
                text: `╭──💔 PUTUS RESMI ──⬣
│@${penjawab} dan @${pengajak} sudah putus.
│Semangat move on! 🌱
╰⬣`,
                mentions: [targetJid, pengajakJid]
            }, { quoted: msg });
        }
    }
};
