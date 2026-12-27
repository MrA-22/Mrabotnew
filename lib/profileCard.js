import axios from "axios";
import sharp from "sharp";
import { setAllUserData } from "./userDB.js";

function escapeXml(str = "") {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

function truncate(str = "", max = 22) {
    const s = String(str || "").trim();
    return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function cleanJid(jid = "") {
    if (!jid || typeof jid !== "string") return "";
    // Strip device suffix like 628123456:12@s.whatsapp.net -> 628123456@s.whatsapp.net
    const match = jid.match(/^([^:@\s]+)(?::\d+)?(@(?:s\.whatsapp\.net|lid|g\.us))$/i);
    if (match) return `${match[1]}${match[2].toLowerCase()}`;
    return jid.trim();
}

function stripDomain(jid = "") {
    return String(jid || "")
        .replace(/:\d+(?=@)/, "")
        .replace(/@(s\.whatsapp\.net|lid|g\.us)$/i, "")
        .trim();
}

function addCandidate(list, seen, raw) {
    const jid = cleanJid(raw);
    if (!jid || !jid.includes("@")) return;
    if (jid.endsWith("@g.us")) return;
    if (seen.has(jid)) return;
    seen.add(jid);
    list.push(jid);
}

/**
 * Resolves all realistic JID candidates for a WhatsApp user (prioritizing real
 * @s.whatsapp.net phone JIDs while preserving @lid JIDs without corrupting them),
 * then tries Baileys profilePictureUrl("image" -> "preview").
 */
export async function fetchUserProfilePicture({
    sock,
    msg,
    from,
    targetRawId,
    targetKey,
    userDB,
    isSelf = false
}) {
    const candidates = [];
    const seen = new Set();

    const phoneCandidates = [];
    const phoneSeen = new Set();
    const lidCandidates = [];
    const lidSeen = new Set();

    const pushSmart = (raw) => {
        const jid = cleanJid(raw);
        if (!jid || jid.endsWith("@g.us") || !jid.includes("@")) return;
        if (jid.endsWith("@s.whatsapp.net")) {
            addCandidate(phoneCandidates, phoneSeen, jid);
        } else if (jid.endsWith("@lid")) {
            addCandidate(lidCandidates, lidSeen, jid);
        }
    };

    // 1. If checking own profile, inspect msg.key alternative phone JIDs first
    if (isSelf) {
        if (msg?.key?.participantAlt) pushSmart(msg.key.participantAlt);
        if (msg?.key?.remoteJidAlt) pushSmart(msg.key.remoteJidAlt);
        if (msg?.key?.fromMe && sock?.user?.id) pushSmart(sock.user.id);
        if (msg?.key?.participant) pushSmart(msg.key.participant);
        if (msg?.key?.remoteJid && !msg.key.remoteJid.endsWith("@g.us")) {
            pushSmart(msg.key.remoteJid);
        }
    }

    // 2. Check targetRawId directly (keep original @lid or @s.whatsapp.net!)
    if (targetRawId && String(targetRawId).includes("@")) {
        pushSmart(targetRawId);
    }

    // 3. Match against bot's own account IDs (in case user is querying the bot itself)
    const botPn = cleanJid(sock?.user?.id || "");
    const botLid = cleanJid(sock?.user?.lid || "");
    if (targetKey && (targetKey === stripDomain(botPn) || targetKey === stripDomain(botLid))) {
        if (botPn) pushSmart(botPn);
        if (botLid) pushSmart(botLid);
    }

    // 4. Inspect saved IDs in userDB (and reverse-link across records sharing the same LID)
    const userRecord = userDB?.[targetKey];
    if (Array.isArray(userRecord?.ids)) {
        userRecord.ids.forEach(pushSmart);
    }
    if (targetKey && userDB) {
        const lidForm = `${targetKey}@lid`;
        for (const [k, v] of Object.entries(userDB)) {
            if (Array.isArray(v?.ids) && (v.ids.includes(lidForm) || v.ids.includes(targetRawId))) {
                v.ids.forEach(pushSmart);
                if (k !== targetKey && /^62\d{8,14}$/.test(k)) {
                    pushSmart(`${k}@s.whatsapp.net`);
                }
            }
        }
    }

    // 5. Group metadata lookup maps @lid <-> real @s.whatsapp.net phone JID
    if (from && from.endsWith("@g.us") && sock?.groupMetadata) {
        try {
            const meta = await sock.groupMetadata(from);
            const matchKeys = new Set([
                targetKey,
                stripDomain(targetRawId),
                ...lidCandidates.map(stripDomain),
                ...phoneCandidates.map(stripDomain)
            ].filter(Boolean));

            for (const p of meta?.participants || []) {
                const pIds = [p.id, p.jid, p.lid, p.phoneNumber].filter(Boolean);
                const matches = pIds.some(id => matchKeys.has(stripDomain(id)));
                if (matches) {
                    pIds.forEach(pushSmart);
                }
            }
        } catch {
            // ignore metadata failure
        }
    }

    // 6. Ask Baileys lidMapping repository (when available) to translate @lid -> @s.whatsapp.net
    const lidMapper = sock?.signalRepository?.lidMapping;
    if (lidMapper?.getPNForLID && lidCandidates.length > 0) {
        for (const lid of [...lidCandidates]) {
            try {
                const pn = await lidMapper.getPNForLID(lid);
                if (pn) pushSmart(pn);
            } catch {
                // ignore
            }
        }
    }

    // 7. Combine: prefer real @s.whatsapp.net first, then @lid as-is
    for (const jid of phoneCandidates) addCandidate(candidates, seen, jid);
    for (const jid of lidCandidates) addCandidate(candidates, seen, jid);

    // Cache any newly discovered real @s.whatsapp.net phone JID in userDB
    if (userRecord && phoneCandidates.length > 0) {
        const currentIds = new Set(Array.isArray(userRecord.ids) ? userRecord.ids : []);
        let changed = false;
        for (const pn of phoneCandidates) {
            if (!currentIds.has(pn)) {
                currentIds.add(pn);
                changed = true;
            }
        }
        if (changed) {
            userRecord.ids = [...currentIds];
            userDB[targetKey] = userRecord;
            try {
                setAllUserData(userDB);
            } catch {
                // ignore write error
            }
        }
    }

    // 8. Query WhatsApp profile picture across candidates ("image" then "preview")
    for (const candidate of candidates) {
        for (const type of ["image", "preview"]) {
            try {
                const url = await sock.profilePictureUrl(candidate, type);
                if (!url || typeof url !== "string") continue;

                const res = await axios.get(url, {
                    responseType: "arraybuffer",
                    timeout: 10000,
                    validateStatus: (s) => s >= 200 && s < 300,
                    headers: {
                        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
                    }
                });

                const contentType = String(res.headers?.["content-type"] || "");
                const buf = Buffer.from(res.data || []);
                if (buf.length > 500 && (!contentType || contentType.startsWith("image/"))) {
                    console.log(`🖼️ PP berhasil diambil dari ${candidate} (${type}, ${Math.round(buf.length / 1024)} KB)`);
                    return { buffer: buf, isRealAvatar: true, sourceJid: candidate };
                }
            } catch {
                // try next type / candidate
            }
        }
    }

    console.log(`⚠️ PP tidak tersedia untuk kandidat: ${candidates.join(", ") || "-"}`);
    return { buffer: null, isRealAvatar: false, sourceJid: null };
}

/**
 * Generates a sleek dark-glass Profile Card PNG (860x440) with sharp + SVG.
 * Uses the user's real WhatsApp avatar cropped cleanly in a circle with a subtle glow ring.
 */
export async function buildProfileCardBuffer({
    avatarBuffer = null,
    name = "Pengguna",
    age = "-",
    rank = "Pemula",
    level = 1,
    progress = 0,
    nextXp = 50,
    percent = 0,
    saldoText = "Rp 0",
    limitText = "0",
    statusText = "Lajang"
}) {
    const W = 860;
    const H = 440;
    const AVATAR_SIZE = 168;
    const AVATAR_X = 56;
    const AVATAR_Y = 92;

    const safeName = escapeXml(truncate(name, 20));
    const safeRank = escapeXml(`${rank} · Lv. ${level}`);
    const safeAge = escapeXml(`${age} tahun`);
    const safeStatus = escapeXml(truncate(statusText, 24));
    const safeSaldo = escapeXml(truncate(saldoText, 22));
    const safeLimit = escapeXml(truncate(limitText, 18));
    const safeXpLabel = escapeXml(`${progress} / ${nextXp} XP (${percent}%)`);
    const initial = escapeXml((String(name || "U").trim()[0] || "U").toUpperCase());

    const barMaxW = 528;
    const barW = Math.max(percent > 0 ? 14 : 0, Math.round((Math.min(100, Math.max(0, percent)) / 100) * barMaxW));

    const svgOverlay = `
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0B1120"/>
      <stop offset="55%" stop-color="#111A2E"/>
      <stop offset="100%" stop-color="#0A1224"/>
    </linearGradient>
    <radialGradient id="glow1" cx="16%" cy="38%" r="42%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#38BDF8" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glow2" cx="88%" cy="18%" r="36%">
      <stop offset="0%" stop-color="#818CF8" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#818CF8" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="100%" stop-color="#6366F1"/>
    </linearGradient>
    <linearGradient id="avatarRing" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38BDF8"/>
      <stop offset="50%" stop-color="#22D3EE"/>
      <stop offset="100%" stop-color="#818CF8"/>
    </linearGradient>
  </defs>

  <!-- Card Background -->
  <rect width="${W}" height="${H}" rx="28" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" rx="28" fill="url(#glow1)"/>
  <rect width="${W}" height="${H}" rx="28" fill="url(#glow2)"/>
  <rect x="1.5" y="1.5" width="${W - 3}" height="${H - 3}" rx="27" fill="none" stroke="rgba(148,163,184,0.18)" stroke-width="1.5"/>

  <!-- Subtle Header Bar -->
  <text x="56" y="54" font-family="Noto Sans, Liberation Sans, sans-serif" font-size="13" font-weight="700" letter-spacing="2.2" fill="#94A3B8">PROFIL PENGGUNA</text>
  <text x="${W - 56}" y="54" text-anchor="end" font-family="JetBrains Mono, DejaVu Sans Mono, monospace" font-size="13" font-weight="600" fill="#38BDF8">MR.A BOT</text>

  <!-- Avatar Ring -->
  <circle cx="${AVATAR_X + AVATAR_SIZE / 2}" cy="${AVATAR_Y + AVATAR_SIZE / 2}" r="${AVATAR_SIZE / 2 + 5}" fill="none" stroke="url(#avatarRing)" stroke-width="4"/>
  ${avatarBuffer ? "" : `
  <circle cx="${AVATAR_X + AVATAR_SIZE / 2}" cy="${AVATAR_Y + AVATAR_SIZE / 2}" r="${AVATAR_SIZE / 2}" fill="#1E293B"/>
  <text x="${AVATAR_X + AVATAR_SIZE / 2}" y="${AVATAR_Y + AVATAR_SIZE / 2 + 24}" text-anchor="middle" font-family="Noto Sans, Liberation Sans, sans-serif" font-size="72" font-weight="700" fill="#E2E8F0">${initial}</text>
  `}

  <!-- User Name & Rank Badge -->
  <text x="276" y="138" font-family="Noto Sans, Liberation Sans, sans-serif" font-size="40" font-weight="700" fill="#F8FAFC">${safeName}</text>

  <rect x="276" y="156" width="184" height="32" rx="16" fill="rgba(56,189,248,0.14)" stroke="rgba(56,189,248,0.38)" stroke-width="1"/>
  <text x="368" y="177" text-anchor="middle" font-family="Noto Sans, Liberation Sans, sans-serif" font-size="14" font-weight="700" fill="#7DD3FC">${safeRank}</text>

  <text x="478" y="177" font-family="Noto Sans, Liberation Sans, sans-serif" font-size="15" font-weight="500" fill="#94A3B8">${safeAge}  ·  ${safeStatus}</text>

  <!-- Stat Tiles -->
  <rect x="276" y="216" width="254" height="82" rx="16" fill="rgba(255,255,255,0.045)" stroke="rgba(255,255,255,0.09)" stroke-width="1"/>
  <text x="298" y="246" font-family="Noto Sans, Liberation Sans, sans-serif" font-size="12" font-weight="700" letter-spacing="1.4" fill="#94A3B8">SALDO</text>
  <text x="298" y="278" font-family="Noto Sans, Liberation Sans, sans-serif" font-size="22" font-weight="700" fill="#F8FAFC">${safeSaldo}</text>

  <rect x="550" y="216" width="254" height="82" rx="16" fill="rgba(255,255,255,0.045)" stroke="rgba(255,255,255,0.09)" stroke-width="1"/>
  <text x="572" y="246" font-family="Noto Sans, Liberation Sans, sans-serif" font-size="12" font-weight="700" letter-spacing="1.4" fill="#94A3B8">LIMIT MEDIA</text>
  <text x="572" y="278" font-family="Noto Sans, Liberation Sans, sans-serif" font-size="22" font-weight="700" fill="#34D399">${safeLimit}</text>

  <!-- XP Progress Bar -->
  <text x="276" y="344" font-family="Noto Sans, Liberation Sans, sans-serif" font-size="13" font-weight="700" letter-spacing="1.2" fill="#94A3B8">PROGRESS XP</text>
  <text x="804" y="344" text-anchor="end" font-family="JetBrains Mono, DejaVu Sans Mono, monospace" font-size="13" font-weight="600" fill="#CBD5E1">${safeXpLabel}</text>
  <rect x="276" y="358" width="${barMaxW}" height="12" rx="6" fill="rgba(255,255,255,0.09)"/>
  ${barW > 0 ? `<rect x="276" y="358" width="${barW}" height="12" rx="6" fill="url(#accent)"/>` : ""}

  <!-- Bottom Caption Hint -->
  <text x="56" y="394" font-family="Noto Sans, Liberation Sans, sans-serif" font-size="13" fill="#64748B">Ketik .lmclaim untuk bonus +10 limit harian</text>
</svg>`;

    const baseSvgBuf = Buffer.from(svgOverlay);

    if (!avatarBuffer) {
        return await sharp(baseSvgBuf).png().toBuffer();
    }

    // Prepare crisp circular masked avatar
    const circleMask = Buffer.from(
        `<svg width="${AVATAR_SIZE}" height="${AVATAR_SIZE}" xmlns="http://www.w3.org/2000/svg">` +
        `<circle cx="${AVATAR_SIZE / 2}" cy="${AVATAR_SIZE / 2}" r="${AVATAR_SIZE / 2}" fill="#fff"/></svg>`
    );

    const circularAvatar = await sharp(avatarBuffer)
        .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover", position: "center" })
        .composite([{ input: circleMask, blend: "dest-in" }])
        .png()
        .toBuffer();

    return await sharp(baseSvgBuf)
        .composite([
            {
                input: circularAvatar,
                left: AVATAR_X,
                top: AVATAR_Y
            }
        ])
        .png()
        .toBuffer();
}
