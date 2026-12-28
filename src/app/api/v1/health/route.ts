import { connection } from "next/server";
import { prisma } from "@/lib/prisma";
import { createHealthHandler } from "./handler";

const handleHealth = createHealthHandler({
  pingDb: async () => {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  },
});

export async function GET() {
  await connection();
  return handleHealth();
}
