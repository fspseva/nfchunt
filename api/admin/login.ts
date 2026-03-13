import type { VercelRequest, VercelResponse } from "@vercel/node";
import { prisma } from "../../lib/db";
import { signToken } from "../../lib/auth";
import bcrypt from "bcryptjs";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: "Faltando username ou password" });

  const admin = await prisma.adminUser.findUnique({ where: { username } });
  if (!admin || !(await bcrypt.compare(password, admin.passHash))) {
    return res.status(401).json({ error: "Credenciais invalidas" });
  }

  const token = signToken({ id: admin.id, username: admin.username });
  return res.json({ token });
}
