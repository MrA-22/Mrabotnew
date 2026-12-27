import baileys from "@whiskeysockets/baileys"
const { initAuthCreds, BufferJSON, proto } = baileys
import mongoose from "mongoose"
import Session from "./session.js"

// MOCKED in-memory fallback when MongoDB is offline (lost on container sleep)
const memoryStore = new Map()

export async function useMongoAuthState() {
  const isMongoConnected = () => mongoose.connection.readyState === 1

  const writeData = async (data, key) => {
    const jsonStr = JSON.stringify(data, BufferJSON.replacer)
    if (!isMongoConnected()) {
      memoryStore.set(key, jsonStr)
      return
    }
    try {
      await Session.findOneAndUpdate(
        { key },
        { value: jsonStr },
        { upsert: true }
      )
    } catch {
      memoryStore.set(key, jsonStr)
    }
  }

  const readData = async (key) => {
    if (!isMongoConnected()) {
      const val = memoryStore.get(key)
      return val ? JSON.parse(val, BufferJSON.reviver) : null
    }
    try {
      const data = await Session.findOne({ key })
      if (!data?.value) return null
      return JSON.parse(data.value, BufferJSON.reviver)
    } catch {
      const val = memoryStore.get(key)
      return val ? JSON.parse(val, BufferJSON.reviver) : null
    }
  }

  const deleteData = async (key) => {
    if (!isMongoConnected()) {
      memoryStore.delete(key)
      return
    }
    try {
      await Session.deleteOne({ key })
    } catch {
      memoryStore.delete(key)
    }
  }

  // Jika database kosong, buat kredensial baru dengan initAuthCreds(), BUKAN {}
  const creds = (await readData("creds")) || initAuthCreds()

  const state = {
    creds,
    keys: {
      get: async (type, ids) => {
        let data = {}
        for (let id of ids) {
          let value = await readData(type + "-" + id)
          if (type === "app-state-sync-key" && value) {
            value = proto.Message.AppStateSyncKeyData.fromObject(value)
          }
          data[id] = value
        }
        return data
      },
      set: async (data) => {
        for (let type in data) {
          for (let id in data[type]) {
            const value = data[type][id]
            if (value) {
              await writeData(value, type + "-" + id)
            } else {
              await deleteData(type + "-" + id)
            }
          }
        }
      }
    }
  }

  const saveCreds = async () => {
    await writeData(state.creds, "creds")
  }

  return { state, saveCreds }
}
