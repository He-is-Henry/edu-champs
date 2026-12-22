import mongoose from "mongoose";

export async function connectDb(uri: string, dbName?: string) {
  mongoose.set("strictQuery", true);
  await mongoose.connect(uri, dbName ? { dbName } : undefined);
  return mongoose.connection;
}

export async function disconnectDb() {
  await mongoose.disconnect();
}
