import mongoose from "mongoose"

mongoose.set("bufferCommands", false)

export async function connectMongo() {
  const mongoUrl = process.env.MONGO_URL
  if (!mongoUrl) {
    console.warn("⚠️ MONGO_URL not set — running with in-memory session mock")
    return false
  }
  try {
    await mongoose.connect(mongoUrl, { serverSelectionTimeoutMS: 5000 })
    console.log("✅ MongoDB connected")
    return true
  } catch (err) {
    console.warn("⚠️ MongoDB not connected — running with in-memory session mock:", err.message)
    return false
  }
}
