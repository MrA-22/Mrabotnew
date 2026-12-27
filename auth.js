import path from "path";
import fs from "fs-extra";
import baileys from "@whiskeysockets/baileys";

const { useMultiFileAuthState } = baileys;

export const SESSION_DIR = path.resolve("./session");

export async function clearSessionData() {
  try {
    if (await fs.pathExists(SESSION_DIR)) {
      await fs.remove(SESSION_DIR);
    }
  } catch { }
}

export async function useLocalAuthState() {
  await fs.ensureDir(SESSION_DIR);
  console.log("💾 Menggunakan sesi lokal disk di ./session");
  return await useMultiFileAuthState(SESSION_DIR);
}
