import { card, rows } from "../lib/ui.js";

export async function adminMenuCommand({ sock, msg, from, mentionJid }) {
    const senderId = msg.key.participant || msg.key.remoteJid || "";
    const mentionText = `@${senderId.split("@")[0]}`;
    const today = new Date().toLocaleDateString("id-ID", {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "Asia/Jakarta"
    });

    const adminMenuText = card("🛡️ MENU ADMIN GRUP", [
        ...rows([
            ["Admin", mentionText],
            ["Tanggal", today]
        ]),
        "",
        "*Manajemen Admin*",
        "• *.admin @user* — jadikan admin",
        "• *.unadmin @user* — lepas admin",
        "• *.kick @user* — keluarkan member",
        "• *.del* — hapus pesan yang dibalas",
        "",
        "*Anggota & Info Grup*",
        "• *.tagall* — sebut semua member",
        "• *.hidetag <pesan>* — tag tersembunyi",
        "• *.infogrup* — informasi grup",
        "• *.linkgrup* — ambil tautan undangan",
        "• *.setqc* — atur pesan cepat",
        "",
        "*Kontrol Otomatis*",
        "• *.clg* / *.opg* — tutup / buka grup",
        "• *.antilink on/off* — filter tautan",
        "• *.antistatus on/off* — blokir tag status",
        "• *.badword on/off* — filter kata kasar",
        "• *.antibot on/off* — cegah bot lain",
        "• *.notif on/off* — sambutan masuk/keluar"
    ], "MR.A Bot • Hanya untuk Admin Grup");

    await sock.sendMessage(from, {
        react: { text: "🛡️", key: msg.key }
    });

    await sock.sendMessage(from, {
        text: adminMenuText,
        mentions: mentionJid ? [mentionJid] : []
    }, { quoted: msg });
}
