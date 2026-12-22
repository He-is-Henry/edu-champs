import mongoose from "mongoose";
import type { TestProject } from "vitest/node";

const LOCAL_MONGO = "mongodb://127.0.0.1:27017";

async function reachable(uri: string) {
  try {
    const conn = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 1500 }).asPromise();
    await conn.close();
    return true;
  } catch {
    return false;
  }
}

/**
 * API tests need a real MongoDB. In order of preference:
 *  1. TEST_MONGODB_URI, if set
 *  2. a MongoDB already running on this machine (127.0.0.1:27017, the one Compass uses)
 *  3. a temporary one from mongodb-memory-server (on Windows this needs the VC++ redistributable)
 * Every test file uses its own throwaway database and drops it afterwards, so your data is never touched.
 */
export default async function setup(project: TestProject) {
  const explicit = process.env.TEST_MONGODB_URI;
  if (explicit) {
    project.provide("mongoUri", explicit);
    return;
  }
  if (await reachable(LOCAL_MONGO)) {
    console.log(`[tests] using local MongoDB at ${LOCAL_MONGO}`);
    project.provide("mongoUri", LOCAL_MONGO);
    return;
  }
  console.log("[tests] no local MongoDB found, starting an in-memory one");
  const { MongoMemoryServer } = await import("mongodb-memory-server");
  const mongod = await MongoMemoryServer.create();
  project.provide("mongoUri", mongod.getUri());
  return async () => {
    await mongod.stop();
  };
}

declare module "vitest" {
  export interface ProvidedContext {
    mongoUri: string;
  }
}
