// commands/q.js (ESM version)
import { downloadMediaMessage } from '@whiskeysockets/baileys';

function unwrapQuotedMessage(raw) {
    let current = raw;
    for (let i = 0; i < 4 && current; i++) {
        if (current.viewOnceMessage?.message) {
            current = current.viewOnceMessage.message;
        } else if (current.viewOnceMessageV2?.message) {
            current = current.viewOnceMessageV2.message;
        } else if (current.viewOnceMessageV2Extension?.message) {
            current = current.viewOnceMessageV2Extension.message;
        } else if (current.ephemeralMessage?.message) {
            current = current.ephemeralMessage.message;
        } else {
            break;
        }
    }
    return current;
}

export async function sendMediaBack({ sock, msg }) {
    const from = msg.key.remoteJid;

    try {
        if (!msg || !msg.message) return;

        const contextInfo = msg.message?.extendedTextMessage?.contextInfo;
        const rawQuoted = contextInfo?.quotedMessage;

        if (!rawQuoted) {
            return sock.sendMessage(from, {
                text: `╭──📥 KIRIM ULANG MEDIA ──⬣
│❗ Silakan *reply* ke media View Once
│   (foto, video, atau VN) lalu ketik *.q*
╰⬣`
            }, { quoted: msg });
        }

        const quoted = unwrapQuotedMessage(rawQuoted);
        const mediaType = ['imageMessage', 'videoMessage', 'audioMessage'].find(
            (t) => Boolean(quoted?.[t])
        );

        if (!mediaType) {
            return sock.sendMessage(from, {
                text: `╭──⚠️ BUKAN MEDIA ──⬣
│❗ Pesan yang dibalas bukan foto, video, atau audio.
│💡 Reply media *View Once* lalu ketik *.q*
╰⬣`
            }, { quoted: msg });
        }

        await sock.sendMessage(from, {
            react: { text: '⏳', key: msg.key }
        });

        const quotedMsg = {
            key: {
                remoteJid: from,
                id: contextInfo.stanzaId || msg.key.id,
                participant: contextInfo.participant || msg.key.participant
            },
            message: { [mediaType]: quoted[mediaType] }
        };

        const buffer = await downloadMediaMessage(
            quotedMsg,
            'buffer',
            {},
            {
                logger: sock.logger,
                reuploadRequest: sock.updateMediaMessage
            }
        );

        const timestamp = new Date().toLocaleString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZone: 'Asia/Jakarta'
        });

        if (mediaType === 'audioMessage') {
            await sock.sendMessage(from, {
                audio: buffer,
                mimetype: quoted.audioMessage?.mimetype || 'audio/ogg; codecs=opus',
                ptt: Boolean(quoted.audioMessage?.ptt)
            }, { quoted: msg });
        } else {
            const isImage = mediaType === 'imageMessage';
            await sock.sendMessage(from, {
                [isImage ? 'image' : 'video']: buffer,
                caption: `╭──🔁 MEDIA REPLAY ──⬣
│📎 Jenis  : ${isImage ? 'Gambar 🖼️' : 'Video 🎞️'}
│🕒 Waktu  : ${timestamp} WIB
╰⬣`
            }, { quoted: msg });
        }

        await sock.sendMessage(from, {
            react: { text: '✅', key: msg.key }
        });
    } catch (err) {
        console.error('❌ Gagal kirim ulang media:', err.message);
        await sock.sendMessage(from, {
            react: { text: '❌', key: msg.key }
        });
        await sock.sendMessage(from, {
            text: `╭──🚫 GAGAL MENGIRIM ──⬣
│❌ Media tidak bisa diambil ulang atau sudah kedaluwarsa.
╰⬣`
        }, { quoted: msg });
    }
}
