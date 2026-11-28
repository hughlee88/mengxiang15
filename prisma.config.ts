import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // `prisma generate` (postinstall, CI) does not need a database; migrate/seed fail loudly if it is unset.
    url: process.env.DATABASE_URL ?? "",
  },
});
