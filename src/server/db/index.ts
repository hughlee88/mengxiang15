import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/client";

export * from "./generated/client";

function createClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  const adapter = new PrismaPg({ connectionString });
  return new PrismaClient({ adapter });
}

// Single instance per process (dev hot-reload safe).
const g = globalThis as unknown as { __m15prisma?: PrismaClient };

export function getDb(): PrismaClient {
  if (!g.__m15prisma) g.__m15prisma = createClient();
  return g.__m15prisma;
}

export type Db = PrismaClient;
/** Transaction client type (interactive transaction callback argument). */
export type Tx = Omit<PrismaClient, "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends">;
