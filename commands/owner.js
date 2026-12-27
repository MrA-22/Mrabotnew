import fs from "fs";
import sharp from "sharp";

import { card, rows } from "../lib/ui.js";

export async function ownerCommand({ sock, msg, from }) {

    const caption = card("👑 DEVELOPER • MR.A DEV", [
        ...rows([
            ["Nama", "Mr.A Dev"],
            ["WhatsApp", "wa.me/6281344195326"],
            ["GitHub", "https://github.com/MrA-22"]
        ]),
        "",
        "*Tentang Bot*",
        "Asisten WhatsApp multi-fungsi untuk otomasi grup, stiker & stiker suara, downloader sosmed, musik, AI, dan game interaktif.",
        "",
        "_Klik tautan di atas untuk menghubungi developer._"
    ], "MR.A Dev • Dedikasi • Konsisten • Visioner");



    const imgPath = "./bot/owner.png";

    if (!fs.existsSync(imgPath)) {
        return sock.sendMessage(from, { text: caption }, { quoted: msg });
    }

    try {
        // === BLUR GAMBAR ===
        const blurredImage = await sharp(imgPath)
            .blur(2)
            .jpeg()
            .toBuffer();

        await sock.sendMessage(
            from,
            {
                image: blurredImage,
                caption
            },
            { quoted: msg }
        );
    } catch (err) {
        console.warn("⚠️ Gagal memproses gambar owner:", err.message);
        await sock.sendMessage(from, { text: caption }, { quoted: msg });
    }
}
