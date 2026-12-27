import path from "path";
import fs from "fs-extra";
import baileys from "@whiskeysockets/baileys";
const { initAuthCreds, BufferJSON, proto, useMultiFileAuthState } = baileys;
import mongoose from "mongoose";
import Session from "./session.js";

export const SESSION_DIR = path.resolve("./session");

export async function clearSessionData() {
  if (mongoose.connection.readyState === 1) {
    try {
      await Session.deleteMany({});
    } catch { }
  }
  try {
    if (await fs.pathExists(SESSION_DIR)) {
      await fs.remove(SESSION_DIR);
    }
  } catch { }
}

export async function useMongoAuthState() {
  const isMongoConnected = () => mongoose.connection.readyState === 1;

  // Jika MongoDB tidak aktif (misal di Oracle Cloud / VPS / local disk),
  // gunakan multi-file auth state bawaan Baileys ke folder ./session (permanen di disk!)
  if (!isMongoConnected()) {
    await fs.ensureDir(SESSION_DIR);
    console.log("💾 Menggunakan sesi lokal disk di ./session (tanpa MongoDB)");
    return await useMultiFileAuthState(SESSION_DIR);
  }

  console.log("🍃 Menggunakan sesi MongoDB");

  const writeData = async (data, key) => {
    const jsonStr = JSON.stringify(data, BufferJSON.replacer);
    try {
      await Session.findOneAndUpdate(
        { key },
        { value: jsonStr },
        { upsert: true }
      );
    } catch (err) {
      console.warn("⚠️ Gagal simpan sesi MongoDB:", err.message);
    }
  };

  const readData = async (key) => {
    try {
      const data = await Session.findOne({ key });
      if (!data?.value) return null;
      return JSON.parse(data.value, BufferJSON.reviver);
    } catch {
      return null;
    }
  };

  const deleteData = async (key) => {
    try {
      await Session.deleteOne({ key });
    } catch { }
  };

  const creds = (await readData("creds")) || initAuthCreds();

  const state = {
    creds,
    keys: {
      get: async (type, ids) => {
        let data = {};
        for (let id of ids) {
          let value = await readData(type + "-" + id);
          if (type === "app-state-sync-key" && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value);
          }
          data[id] = value;
        }
        return data;
      },
      set: async (data) => {
        for (let type in data) {
          for (let id in data[type]) {
            const value = data[type][id];
            if (value) {
              await writeData(value, type + "-" + id);
            } else {
              await deleteData(type + "-" + id);
            }
          }
        }
      }
    }
  };

  const saveCreds = async () => {
    await writeData(state.creds, "creds");
  };

  return { state, saveCreds };
}
