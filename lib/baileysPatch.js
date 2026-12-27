import { createRequire } from "module";

const require = createRequire(import.meta.url);
const PATCH_INSTALLED_SYMBOL = Symbol.for("mra_baileys_lid_fix.installed");

const lidUsers = new Set();
const badEncryptJids = new Map(); // jid -> expiresAt
const BAD_JID_TTL_MS = 10 * 60 * 1000;

let jidTools = null;
function getJidTools() {
    if (!jidTools) {
        jidTools = require("@whiskeysockets/baileys/lib/WABinary");
    }
    return jidTools;
}

export function registerLidJid(jid) {
    if (typeof jid !== "string" || !jid.endsWith("@lid")) return;
    try {
        const { jidDecode } = getJidTools();
        const dec = jidDecode(jid);
        if (dec?.user) {
            lidUsers.add(dec.user);
        }
    } catch {
        const userPart = jid.split("@")[0].split(":")[0];
        if (userPart) lidUsers.add(userPart);
    }
}

export function isKnownLidUser(user) {
    return typeof user === "string" && lidUsers.has(user);
}

export function isBadEncryptJid(jid) {
    if (typeof jid !== "string" || !jid) return false;
    const { jidDecode, jidEncode } = getJidTools();
    const dec = jidDecode(jid);
    const keysToCheck = [jid];
    if (dec?.user && dec?.server) {
        keysToCheck.push(jidEncode(dec.user, dec.server, dec.device));
        keysToCheck.push(jidEncode(dec.user, dec.server));
    }
    const now = Date.now();
    for (const k of keysToCheck) {
        const exp = badEncryptJids.get(k);
        if (exp) {
            if (exp > now) return true;
            badEncryptJids.delete(k);
        }
    }
    return false;
}

export function markBadEncryptJid(jid, devicesCache = null) {
    if (typeof jid !== "string" || !jid) return;
    const exp = Date.now() + BAD_JID_TTL_MS;
    badEncryptJids.set(jid, exp);
    try {
        const { jidDecode, jidEncode } = getJidTools();
        const dec = jidDecode(jid);
        if (dec?.user && dec?.server) {
            badEncryptJids.set(jidEncode(dec.user, dec.server, dec.device), exp);
            if (!dec.device) {
                badEncryptJids.set(jidEncode(dec.user, dec.server), exp);
            }
            if (devicesCache && typeof devicesCache.del === "function") {
                devicesCache.del(dec.user);
            }
        }
    } catch {
        // ignore
    }
}

export function filterSafeGroupParticipants(participants = []) {
    const seen = new Set();
    const result = [];
    for (const p of participants) {
        if (!p) continue;
        registerLidJid(p.id);
        registerLidJid(p.lid);
        const rawCandidate = [p.id, p.jid, p.phoneNumber, p.lid]
            .filter((v) => typeof v === "string")
            .map((v) => (v.includes(":") && v.includes("@") ? v.split(":")[0] + "@" + v.split("@")[1] : v))
            .find((v) => /^\d+@(s\.whatsapp\.net|lid)$/.test(v));

        if (!rawCandidate) continue;
        if (isBadEncryptJid(rawCandidate)) continue;
        if (seen.has(rawCandidate)) continue;
        seen.add(rawCandidate);
        result.push({ ...p, id: rawCandidate });
    }
    return result;
}

export function createUserDevicesCache(ttlSeconds = 300) {
    const store = new Map();
    const ttlMs = Math.max(10, Number(ttlSeconds) || 300) * 1000;
    return {
        get(key) {
            const entry = store.get(key);
            if (!entry) return undefined;
            if (Date.now() > entry.expiresAt) {
                store.delete(key);
                return undefined;
            }
            return entry.value;
        },
        set(key, value) {
            store.set(key, { value, expiresAt: Date.now() + ttlMs });
            return true;
        },
        del(key) {
            return store.delete(key);
        },
        flushAll() {
            store.clear();
        }
    };
}

function isBadRequestError(err) {
    const code = err?.output?.statusCode ?? err?.data;
    const msg = String(err?.message || "");
    return code === 400 || /bad-request|item-not-found|not-acceptable/i.test(msg);
}

function cloneUSyncWithSingleUser(usyncQuery, singleUser) {
    const cloned = Object.create(Object.getPrototypeOf(usyncQuery));
    Object.assign(cloned, usyncQuery);
    cloned.users = [singleUser];
    return cloned;
}

export function installBaileysLidFix() {
    if (globalThis[PATCH_INSTALLED_SYMBOL]) {
        return;
    }

    const groupsModule = require("@whiskeysockets/baileys/lib/Socket/groups");
    const messagesSendModule = require("@whiskeysockets/baileys/lib/Socket/messages-send");
    const { getBinaryNodeChild, getBinaryNodeChildren } = require("@whiskeysockets/baileys/lib/WABinary");
    const { jidDecode, jidEncode } = getJidTools();

    const origExtractGroupMetadata = groupsModule.extractGroupMetadata;
    if (typeof origExtractGroupMetadata === "function") {
        groupsModule.extractGroupMetadata = function patchedExtractGroupMetadata(result) {
            const meta = origExtractGroupMetadata.call(this, result);
            try {
                const groupNode = result?.tag === "group" ? result : getBinaryNodeChild(result, "group");
                const rawParticipants = groupNode ? getBinaryNodeChildren(groupNode, "participant") : [];
                if (meta && Array.isArray(meta.participants)) {
                    meta.participants = meta.participants.map((p, idx) => {
                        const rawAttrs = rawParticipants[idx]?.attrs || {};
                        const lid = rawAttrs.lid || (typeof p.id === "string" && p.id.endsWith("@lid") ? p.id : undefined);
                        const phoneNumber = rawAttrs.phone_number || rawAttrs.pn || undefined;
                        registerLidJid(p.id);
                        registerLidJid(lid);
                        return {
                            ...p,
                            ...(lid ? { lid } : {}),
                            ...(phoneNumber ? { phoneNumber } : {})
                        };
                    });
                }
            } catch {
                // ignore metadata enrichment errors
            }
            return meta;
        };
    }

    const origMakeGroupsSocket = groupsModule.makeGroupsSocket;
    if (typeof origMakeGroupsSocket === "function") {
        groupsModule.makeGroupsSocket = function patchedMakeGroupsSocket(config) {
            registerLidJid(config?.auth?.creds?.me?.lid);
            const devicesCache = config?.userDevicesCache || null;
            const sock = origMakeGroupsSocket.call(this, config);

            const origQuery = sock.query;
            const origSendNode = sock.sendNode;
            const origExecuteUSyncQuery = sock.executeUSyncQuery;
            const origGroupMetadata = sock.groupMetadata;

            const rewriteToLidIfKnown = (jid) => {
                if (typeof jid !== "string" || !jid) return jid;
                const dec = jidDecode(jid);
                if (dec && dec.server === "s.whatsapp.net" && lidUsers.has(dec.user)) {
                    return jidEncode(dec.user, "lid", dec.device);
                }
                return jid;
            };

            const patchedGroupMetadata = async (jid) => {
                const meta = await origGroupMetadata(jid);
                if (meta && Array.isArray(meta.participants)) {
                    for (const p of meta.participants) {
                        registerLidJid(p?.id);
                        registerLidJid(p?.lid);
                    }
                }
                return meta;
            };

            const sanitizeUSyncResultDevices = (res) => {
                if (!res || !Array.isArray(res.list)) return res;
                for (const item of res.list) {
                    if (!item?.id) continue;
                    registerLidJid(item.id);
                    const dec = jidDecode(item.id);
                    const deviceList = item?.devices?.deviceList;
                    if (dec?.user && dec?.server && Array.isArray(deviceList)) {
                        item.devices.deviceList = deviceList.filter((d) => {
                            const devJid = jidEncode(dec.user, dec.server, d?.id);
                            return !isBadEncryptJid(devJid);
                        });
                    }
                }
                return res;
            };

            const patchedExecuteUSyncQuery = async (usyncQuery) => {
                const users = Array.isArray(usyncQuery?.users) ? usyncQuery.users : [];
                const validUsers = [];
                for (const u of users) {
                    if (!u) continue;
                    if (u.id) registerLidJid(u.id);
                    if (u.id && isBadEncryptJid(u.id)) continue;
                    if (u.id || u.phone) validUsers.push(u);
                }

                if (users.length > 0 && validUsers.length === 0) {
                    return { list: [] };
                }

                if (usyncQuery && validUsers.length !== users.length) {
                    usyncQuery.users = validUsers;
                }

                try {
                    const res = await origExecuteUSyncQuery(usyncQuery);
                    return sanitizeUSyncResultDevices(res);
                } catch (err) {
                    if (!isBadRequestError(err)) throw err;

                    if (validUsers.length <= 1) {
                        if (validUsers[0]?.id) {
                            markBadEncryptJid(validUsers[0].id, devicesCache);
                        }
                        return { list: [] };
                    }

                    const mergedList = [];
                    for (const singleUser of validUsers) {
                        try {
                            const singleRes = await origExecuteUSyncQuery(cloneUSyncWithSingleUser(usyncQuery, singleUser));
                            sanitizeUSyncResultDevices(singleRes);
                            if (singleRes && Array.isArray(singleRes.list)) {
                                for (const item of singleRes.list) {
                                    mergedList.push(item);
                                }
                            }
                        } catch (singleErr) {
                            if (!isBadRequestError(singleErr)) throw singleErr;
                            if (singleUser?.id) {
                                markBadEncryptJid(singleUser.id, devicesCache);
                            }
                        }
                    }
                    return { list: mergedList };
                }
            };

            const patchedQuery = async (node, timeoutMs) => {
                const isEncryptGet =
                    node?.tag === "iq" &&
                    node?.attrs?.xmlns === "encrypt" &&
                    node?.attrs?.type === "get" &&
                    Array.isArray(node.content);

                if (!isEncryptGet) {
                    return origQuery(node, timeoutMs);
                }

                const keyNode = node.content.find((c) => c?.tag === "key" && Array.isArray(c.content));
                if (!keyNode) {
                    return origQuery(node, timeoutMs);
                }

                const userNodes = [];
                for (const uNode of keyNode.content) {
                    if (uNode?.tag !== "user" || !uNode?.attrs?.jid) continue;
                    const rewrittenJid = rewriteToLidIfKnown(uNode.attrs.jid);
                    if (isBadEncryptJid(rewrittenJid)) continue;
                    userNodes.push({
                        ...uNode,
                        attrs: { ...uNode.attrs, jid: rewrittenJid }
                    });
                }

                if (userNodes.length === 0) {
                    return {
                        tag: "iq",
                        attrs: { type: "result" },
                        content: [{ tag: "list", attrs: {}, content: [] }]
                    };
                }

                const nextNode = {
                    ...node,
                    content: node.content.map((c) => (c === keyNode ? { ...keyNode, content: userNodes } : c))
                };

                try {
                    return await origQuery(nextNode, timeoutMs);
                } catch (err) {
                    if (!isBadRequestError(err)) throw err;

                    const mergedUsers = [];
                    for (const uNode of userNodes) {
                        const targetJid = uNode.attrs.jid;
                        const singleAttrs = { ...node.attrs };
                        delete singleAttrs.id;
                        const singleNode = {
                            tag: "iq",
                            attrs: singleAttrs,
                            content: [{ tag: "key", attrs: {}, content: [uNode] }]
                        };

                        try {
                            const singleRes = await origQuery(singleNode, timeoutMs);
                            const listChild = getBinaryNodeChild(singleRes, "list");
                            if (listChild) {
                                mergedUsers.push(...getBinaryNodeChildren(listChild, "user"));
                            }
                        } catch (singleErr) {
                            if (!isBadRequestError(singleErr)) throw singleErr;

                            const dec = jidDecode(targetJid);
                            if (dec && dec.server === "s.whatsapp.net") {
                                const lidJid = jidEncode(dec.user, "lid", dec.device);
                                const retryAttrs = { ...node.attrs };
                                delete retryAttrs.id;
                                const retryNode = {
                                    tag: "iq",
                                    attrs: retryAttrs,
                                    content: [{ tag: "key", attrs: {}, content: [{ tag: "user", attrs: { jid: lidJid } }] }]
                                };
                                try {
                                    const retryRes = await origQuery(retryNode, timeoutMs);
                                    lidUsers.add(dec.user);
                                    const listChild = getBinaryNodeChild(retryRes, "list");
                                    if (listChild) {
                                        mergedUsers.push(...getBinaryNodeChildren(listChild, "user"));
                                    }
                                    continue;
                                } catch (retryErr) {
                                    if (!isBadRequestError(retryErr)) throw retryErr;
                                }
                            }
                            markBadEncryptJid(targetJid, devicesCache);
                        }
                    }

                    return {
                        tag: "iq",
                        attrs: { type: "result" },
                        content: [{ tag: "list", attrs: {}, content: mergedUsers }]
                    };
                }
            };

            const patchedSendNode = (frame) => {
                if (frame?.tag === "message" && Array.isArray(frame.content)) {
                    const participantsNode = frame.content.find(
                        (c) => c?.tag === "participants" && Array.isArray(c.content)
                    );
                    if (participantsNode) {
                        for (const toNode of participantsNode.content) {
                            if (toNode?.tag === "to" && toNode?.attrs?.jid) {
                                toNode.attrs.jid = rewriteToLidIfKnown(toNode.attrs.jid);
                            }
                        }
                    }
                }
                return origSendNode(frame);
            };

            return {
                ...sock,
                query: patchedQuery,
                sendNode: patchedSendNode,
                executeUSyncQuery: patchedExecuteUSyncQuery,
                groupMetadata: patchedGroupMetadata
            };
        };
    }

    const origMakeMessagesSocket = messagesSendModule.makeMessagesSocket;
    if (typeof origMakeMessagesSocket === "function") {
        messagesSendModule.makeMessagesSocket = function patchedMakeMessagesSocket(config) {
            const msgSock = origMakeMessagesSocket.call(this, config);
            const origRelayMessage = msgSock.relayMessage;
            const origSendMessage = msgSock.sendMessage;

            const ensureMeLidForDm = async (jid) => {
                if (typeof jid !== "string" || !jid.endsWith("@lid")) return;
                const me = config?.auth?.creds?.me;
                if (!me || typeof me.lid === "string") return;
                try {
                    const lid = msgSock.user?.lid || await msgSock.signalRepository?.lidMapping?.getLIDForPN?.(me.id);
                    me.lid = typeof lid === "string" && lid ? lid : "";
                } catch {
                    me.lid = "";
                }
            };

            const shouldRetrySend = (err) => {
                const msg = String(err?.message || "");
                return isBadRequestError(err) || /No session found/i.test(msg);
            };

            msgSock.relayMessage = async (jid, message, options = {}) => {
                await ensureMeLidForDm(jid);
                try {
                    return await origRelayMessage(jid, message, options);
                } catch (err) {
                    if (!options?.__lidRetry && shouldRetrySend(err)) {
                        return await origRelayMessage(jid, message, { ...options, __lidRetry: true });
                    }
                    throw err;
                }
            };

            msgSock.sendMessage = async (jid, content, options = {}) => {
                await ensureMeLidForDm(jid);
                try {
                    return await origSendMessage(jid, content, options);
                } catch (err) {
                    if (!options?.__lidRetry && shouldRetrySend(err)) {
                        return await origSendMessage(jid, content, { ...options, __lidRetry: true });
                    }
                    throw err;
                }
            };

            return msgSock;
        };
    }

    globalThis[PATCH_INSTALLED_SYMBOL] = true;
}
