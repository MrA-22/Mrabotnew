export const botSentIds = new Set();

export function trackSentMessage(res) {
    const id = res?.key?.id;
    if (!id) return res;
    botSentIds.add(id);
    if (botSentIds.size > 1000) {
        const first = botSentIds.values().next().value;
        botSentIds.delete(first);
    }
    return res;
}

const SKIP_KEYS = new Set([
    "senderKeyDistributionMessage",
    "messageContextInfo"
]);

export function unwrapMessageContent(raw) {
    let current = raw;
    for (let i = 0; i < 6 && current && typeof current === "object"; i++) {
        if (current.ephemeralMessage?.message) {
            current = current.ephemeralMessage.message;
        } else if (current.viewOnceMessage?.message) {
            current = current.viewOnceMessage.message;
        } else if (current.viewOnceMessageV2?.message) {
            current = current.viewOnceMessageV2.message;
        } else if (current.viewOnceMessageV2Extension?.message) {
            current = current.viewOnceMessageV2Extension.message;
        } else if (current.documentWithCaptionMessage?.message) {
            current = current.documentWithCaptionMessage.message;
        } else if (current.groupStatusMessageV2?.message) {
            current = current.groupStatusMessageV2.message;
        } else if (current.editedMessage?.message) {
            current = current.editedMessage.message;
        } else if (current.protocolMessage?.editedMessage) {
            current = current.protocolMessage.editedMessage;
        } else {
            break;
        }
    }
    return current || null;
}

export function extractMessageText(raw) {
    const inner = unwrapMessageContent(raw);
    if (!inner || typeof inner !== "object") return "";

    if (typeof inner.conversation === "string") {
        return inner.conversation;
    }
    if (typeof inner.extendedTextMessage?.text === "string") {
        return inner.extendedTextMessage.text;
    }
    if (typeof inner.imageMessage?.caption === "string") {
        return inner.imageMessage.caption;
    }
    if (typeof inner.videoMessage?.caption === "string") {
        return inner.videoMessage.caption;
    }
    if (typeof inner.documentMessage?.caption === "string") {
        return inner.documentMessage.caption;
    }
    if (inner.interactiveResponseMessage) {
        try {
            const params = JSON.parse(
                inner.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson || "{}"
            );
            if (params.id) return String(params.id);
        } catch {
            // fallback below
        }
        if (typeof inner.interactiveResponseMessage?.body?.text === "string") {
            return inner.interactiveResponseMessage.body.text;
        }
    }
    if (typeof inner.buttonsResponseMessage?.selectedButtonId === "string") {
        return inner.buttonsResponseMessage.selectedButtonId;
    }
    if (typeof inner.listResponseMessage?.singleSelectReply?.selectedRowId === "string") {
        return inner.listResponseMessage.singleSelectReply.selectedRowId;
    }
    if (typeof inner.templateButtonReplyMessage?.selectedId === "string") {
        return inner.templateButtonReplyMessage.selectedId;
    }

    for (const key of Object.keys(inner)) {
        if (SKIP_KEYS.has(key)) continue;
        const val = inner[key];
        if (val && typeof val === "object") {
            if (typeof val.text === "string") return val.text;
            if (typeof val.caption === "string") return val.caption;
        }
    }

    return "";
}

export function extractContextInfo(raw) {
    const inner = unwrapMessageContent(raw);
    if (!inner || typeof inner !== "object") return null;

    const priorityKeys = [
        "extendedTextMessage",
        "imageMessage",
        "videoMessage",
        "audioMessage",
        "stickerMessage",
        "documentMessage",
        "buttonsResponseMessage",
        "listResponseMessage",
        "templateButtonReplyMessage",
        "interactiveResponseMessage"
    ];

    for (const key of priorityKeys) {
        if (inner[key]?.contextInfo) {
            return inner[key].contextInfo;
        }
    }

    for (const key of Object.keys(inner)) {
        if (SKIP_KEYS.has(key)) continue;
        if (inner[key]?.contextInfo) {
            return inner[key].contextInfo;
        }
    }

    return null;
}
