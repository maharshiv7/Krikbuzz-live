import dns from "node:dns";
import mongoose from "mongoose";

const LOOPBACK_DNS = new Set(["127.0.0.1", "::1"]);

function isLoopbackOnlyDnsError(error, uri) {
  if (!uri.startsWith("mongodb+srv://")) {
    return false;
  }
  if (error?.code !== "ECONNREFUSED" || error?.syscall !== "querySrv") {
    return false;
  }
  const servers = dns.getServers();
  return servers.length > 0 && servers.every((server) => LOOPBACK_DNS.has(server));
}

export function extractDbName(uri) {
  try {
    const parsed = new URL(uri);
    const name = parsed.pathname.replace(/^\/+/, "").split("/")[0];
    return name || "test";
  } catch {
    return "test";
  }
}

export async function connectDb(uri, options = {}) {
  const connectOptions = {
    serverSelectionTimeoutMS: 10000,
    ...options,
  };

  try {
    await mongoose.connect(uri, connectOptions);
  } catch (error) {
    // Work around Windows/Node c-ares defaulting DNS to 127.0.0.1 on SRV lookups.
    if (!isLoopbackOnlyDnsError(error, uri)) {
      throw error;
    }
    dns.setServers(["1.1.1.1", "8.8.8.8"]);
    await mongoose.connect(uri, connectOptions);
  }

  return mongoose.connection;
}

export async function disconnectDb() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}
