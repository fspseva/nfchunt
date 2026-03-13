import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

async function main() {
  const passHash = await bcrypt.hash("admin123", 10);

  const admin = await prisma.adminUser.upsert({
    where: { username: "admin" },
    update: {},
    create: { username: "admin", passHash },
  });

  console.log(`Admin criado: ${admin.username} / admin123`);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
