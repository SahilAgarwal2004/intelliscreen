import mongoose from "mongoose";

let mongod = null;

const connectDB = async () => {
  const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI;

  // 1. Try connecting to configured primary URI (Atlas or custom)
  if (mongoUri && !mongoUri.includes("127.0.0.1") && !mongoUri.includes("localhost")) {
    try {
      console.log(`Attempting connection to primary MongoDB Atlas...`);
      const connectionInstance = await mongoose.connect(mongoUri, {
        dbName: process.env.DB_NAME || "intelliscreen",
        serverSelectionTimeoutMS: 3000,
      });
      console.log(`\n MongoDB Connected! DB HOST: ${connectionInstance.connection.host}`);
      return connectionInstance;
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        console.error("[Database Error] Primary MongoDB connection failed in production:", err.message);
        process.exit(1);
      }
      console.warn(`\n[Database Warning] Primary MongoDB Atlas connection failed (${err.message}).`);
      console.warn(`[Database Fallback] Falling back to automated in-memory MongoDB for seamless execution...`);
    }
  }

  if (process.env.NODE_ENV === "production") {
    console.error("[Database Error] MONGO_URI must be configured in production.");
    process.exit(1);
  }

  // 2. Fallback to local MongoDB or MongoMemoryServer
  try {
    try {
      const localInstance = await mongoose.connect("mongodb://127.0.0.1:27017/intelliscreen", {
        serverSelectionTimeoutMS: 1500,
      });
      console.log(`\n MongoDB Connected! Local Host: 127.0.0.1:27017`);
      return localInstance;
    } catch {
      const { MongoMemoryServer } = await import("mongodb-memory-server");
      mongod = await MongoMemoryServer.create();
      const memoryUri = mongod.getUri();
      const memoryInstance = await mongoose.connect(memoryUri, {
        dbName: process.env.DB_NAME || "intelliscreen",
      });
      console.log(`\n MongoDB Connected! In-Memory Development DB initialized.`);
      return memoryInstance;
    }
  } catch (fallbackError) {
    console.error("MongoDB fallback connection failed:", fallbackError.message);
    process.exit(1);
  }
};

export default connectDB;
