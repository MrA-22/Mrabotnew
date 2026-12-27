import fs from "fs";
import { getGroupConfig } from "../moduls/config.js";
import { card, sendInteractiveButtons } from "../lib/ui.js";

function getMenuTimestamp() {
    const now = new Date();
    const tanggal = now.toLocaleDateString("id-ID", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "Asia/Jakarta"
    });
    const waktu = now.toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Asia/Jakarta"
    });
    return { tanggal, waktu };
}

function getMenuImageBuffer(from) {
    const groupConfig = getGroupConfig();
    const allowImage = groupConfig[from]?.allowImage !== false;
    const thumbPath = "./bot/menu.jpg";
    if (!allowImage || !fs.existsSync(thumbPath)) return null;
    try {
        return fs.readFileSync(thumbPath);
    } catch {
        return null;
    }
}

/* ===================== MAIN INTERACTIVE MENU (.menu) ===================== */

export async function menuCommand({ sock, msg, from, senderName, mentionJid, forceText = false }) {
    try {
        await sock.sendMessage(from, {
            react: { text: "📋", key: msg.key }
        });
    } catch {}

    const { tanggal, waktu } = getMenuTimestamp();
    const safeName = senderName || "Pengguna";
    const imageBuffer = getMenuImageBuffer(from);

    const bodyText = [
        `Halo, *${safeName}* 👋`,
        `_${tanggal} · ${waktu} WIB_`,
        "",
        `Prefix: *!*  *.*  */*  *#*`,
        "",
        `• *.allmenu* — Semua fitur`,
        `• *.menustiker* — Stiker & suara`,
        `• *.menudl* — TikTok, IG, FB, YT, MP3`,
        `• *.menuai* — AI, cuaca & tools`,
        `• *.menugame* — Game & bucin`,
        `• *.profil* — Profil & saldo`,
        `• *.tutorial* — Panduan`
    ].join("\n");

    if (forceText) {
        const textCard = card("MR.A BOT", [bodyText], "Ketik .allmenu untuk daftar lengkap");
        if (imageBuffer) {
            return sock.sendMessage(from, {
                image: imageBuffer,
                caption: textCard,
                mentions: mentionJid ? [mentionJid] : []
            }, { quoted: msg });
        }
        return sock.sendMessage(from, {
            text: textCard,
            mentions: mentionJid ? [mentionJid] : []
        }, { quoted: msg });
    }

    const buttons = [
        {
            name: "single_select",
            buttonParamsJson: {
                title: "📂 Pilih Kategori Menu",
                sections: [
                    {
                        title: "Menu Utama",
                        rows: [
                            { header: "Semua Fitur", title: "📜 Semua Menu", description: "Tampilkan seluruh perintah bot", id: ".allmenu" },
                            { header: "Panduan", title: "📚 Tutorial", description: "Cara memakai fitur MR.A Bot", id: ".tutorial" },
                            { header: "Developer", title: "👑 Owner Bot", description: "Kontak & informasi MR.A Dev", id: ".owner" }
                        ]
                    },
                    {
                        title: "Kategori Fitur",
                        rows: [
                            { header: "Kreatif", title: "🎨 Stiker & Stiker Suara", description: ".stkr, .stsuara, .tts, .tovn, .stmm", id: ".menustiker" },
                            { header: "Sosmed & Musik", title: "📥 Downloader & Musik", description: "TikTok, IG, FB, YouTube, MP3, Lirik", id: ".menudl" },
                            { header: "Cerdas", title: "🧠 AI & Tools", description: "Chat AI, Gambar, Cuaca, Video, .q", id: ".menuai" },
                            { header: "Seru-seruan", title: "🎮 Game & Bucin", description: "Slot, Bom, Tebak Lagu, Susun Kata", id: ".menugame" },
                            { header: "Akun", title: "👤 Profil & Limit", description: "Daftar, profil, klaim & transfer limit", id: ".menuprofil" },
                            { header: "Khusus Admin", title: "🛡️ Admin Menu", description: "Kelola grup, tagall, antilink, dll.", id: ".adminmenu" }
                        ]
                    }
                ]
            }
        },
        {
            name: "quick_reply",
            buttonParamsJson: {
                display_text: "📜 Semua Menu",
                id: ".allmenu"
            }
        },
        {
            name: "quick_reply",
            buttonParamsJson: {
                display_text: "👤 Profil",
                id: ".profil"
            }
        }
    ];

    await sendInteractiveButtons({
        sock,
        from,
        msg,
        title: "MR.A BOT",
        body: bodyText,
        footer: "MR.A Dev • Pilih menu di bawah",
        imageBuffer,
        buttons,
        mentionJid
    });
}

/* ===================== MENU LENGKAP (.allmenu) ===================== */

export function allMenu({ senderName }) {
    const { tanggal, waktu } = getMenuTimestamp();
    return card("MR.A BOT · ALL MENU", [
        `Halo, *${senderName || "Kamu"}* · _${tanggal}, ${waktu} WIB_`,
        "",
        "*Utama*",
        ".menu · .allmenu · .tutorial · .owner · .adminmenu",
        "",
        "*Stiker & Suara*",
        ".stkr · .strss · .stmm · .stnim · .rstkr · .toimg",
        ".stsuara · .tts · .tovn",
        "",
        "*Downloader & Musik*",
        ".media · .tt · .ig · .fb · .yt · .mp3 · .play · .lirik · .apk",
        "",
        "*AI & Tools*",
        ".om · .gam · .vid · .vids · .cuaca · .q",
        "",
        "*Game & Hiburan*",
        ".tebaklagu · .tebakgambar · .whoami · .sk · .fam100",
        ".mancing · .slot · .bom · .kocok",
        ".truth · .dare · .mister · .roast · .ramal",
        ".tampar · .pukul · .cium · .peluk · .waifu · .anime",
        "",
        "*Bucin & Profil*",
        ".comblang · .pacaran · .putus",
        ".daftar · .profil · .lmclaim · .tflimit"
    ], "Ketik .menustiker / .menudl / .menuai / .menugame untuk panduan.");
}

/* ===================== CATEGORY SUB-MENUS ===================== */

export async function menuStiker({ sock, msg, from }) {
    await sock.sendMessage(from, { react: { text: "🎨", key: msg.key } });
    return sock.sendMessage(from, {
        text: card("Stiker & Stiker Suara", [
            "• *.stkr* — Gambar jadi stiker",
            "• *.strss* _<teks>_ — Stiker teks",
            "• *.stmm* _<atas | bawah>_ — Stiker meme",
            "• *.stnim* — Video/GIF jadi stiker animasi",
            "• *.rstkr* _<pack | author>_ — Ganti watermark",
            "• *.toimg* — Stiker jadi gambar",
            "",
            "• *.stsuara* — Reply/kirim video jadi stiker bersuara",
            "• *.stsuara* _<teks>_ — Stiker + suara teks",
            "• *.tts* _<teks>_ — Teks jadi voice note",
            "• *.tovn* — Audio/video jadi voice note"
        ])
    }, { quoted: msg });
}

export async function menuAI({ sock, msg, from }) {
    await sock.sendMessage(from, { react: { text: "🧠", key: msg.key } });
    return sock.sendMessage(from, {
        text: card("AI & Tools", [
            "• *.om* _<pertanyaan>_ — Ngobrol dengan AI",
            "• *.gam* _<kata kunci>_ — Cari gambar",
            "• *.vid* _<kata kunci>_ — Cari video pendek",
            "• *.vids* _<kata kunci>_ — Video via chat pribadi",
            "• *.cuaca* _<kota>_ — Info cuaca terkini",
            "• *.q* — Buka media sekali lihat (View Once)"
        ])
    }, { quoted: msg });
}

export async function menuDownloader({ sock, msg, from }) {
    await sock.sendMessage(from, { react: { text: "📥", key: msg.key } });
    return sock.sendMessage(from, {
        text: card("Downloader & Musik", [
            "• *.media* _<link>_ — Deteksi otomatis",
            "• *.tt* _<link>_ — TikTok tanpa watermark / slide",
            "• *.ig* _<link>_ — Instagram reels & post",
            "• *.fb* _<link>_ — Facebook video & reels",
            "• *.yt* _<link>_ — YouTube video / shorts",
            "• *.mp3* _<link / judul>_ — Unduh audio MP3",
            "• *.play* _<judul / link>_ — Cari & kirim lagu",
            "• *.lirik* _<judul>_ — Cari lirik lagu",
            "• *.apk* _<nama app>_ — Unduh file APK"
        ], "Bisa reply pesan berisi link, atau tambah 'audio' untuk MP3 saja.")
    }, { quoted: msg });
}

export async function menuGame({ sock, msg, from }) {
    await sock.sendMessage(from, { react: { text: "🎮", key: msg.key } });
    return sock.sendMessage(from, {
        text: card("Game, Hiburan & Bucin", [
            "*Saldo & XP*",
            "• *.mancing* · *.slot* · *.bom* · *.kocok*",
            "",
            "*Tebak-tebakan*",
            "• *.tebaklagu* (.cluelg / .skiplg)",
            "• *.tebakgambar* (.cluegm / .skipgm)",
            "• *.sk* (.cluesk) · *.whoami* · *.fam100*",
            "",
            "*Santai & Bucin*",
            "• *.truth* · *.dare* · *.mister* · *.roast* · *.ramal*",
            "• *.tampar* · *.pukul* · *.cium* · *.peluk* _@user_",
            "• *.waifu* · *.anime*",
            "• *.comblang* · *.pacaran* · *.putus* _@user_"
        ])
    }, { quoted: msg });
}

export async function menuProfil({ sock, msg, from }) {
    await sock.sendMessage(from, { react: { text: "👤", key: msg.key } });
    return sock.sendMessage(from, {
        text: card("Profil & Limit", [
            "• *.daftar* _<Nama | Umur>_ — Daftar akun baru",
            "• *.profil* — Kartu profil, saldo & limit",
            "• *.lmclaim* — Klaim +10 limit harian",
            "• *.tflimit* _@user <jumlah>_ — Transfer limit"
        ])
    }, { quoted: msg });
}

/* ===================== TUTORIAL (.tutorial) ===================== */

export function tutorialMenu() {
    return card("Panduan MR.A Bot", [
        "*1. Akun & Profil*",
        "• *.daftar Arif | 20* — Buat akun",
        "• *.profil* — Lihat kartu profil & foto",
        "• *.lmclaim* — Klaim limit gratis harian",
        "",
        "*2. Stiker & Stiker Suara*",
        "• Reply gambar + *.stkr*",
        "• Reply/kirim video + *.stsuara* (stiker bersuara)",
        "• Reply audio/video + *.tovn* (voice note)",
        "",
        "*3. Download & Musik*",
        "• Kirim *.tt*, *.ig*, *.fb*, *.yt*, atau *.media* + link",
        "• Tambah kata *audio* untuk MP3 saja",
        "",
        "*4. Game & Grup*",
        "• *.menugame* — Semua game & hiburan",
        "• *.adminmenu* — Fitur admin grup"
    ], "Mendukung prefix ! . / #");
}
