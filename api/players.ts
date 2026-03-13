import type { VercelRequest, VercelResponse } from "@vercel/node";
import { prisma } from "../lib/db";
import bcrypt from "bcryptjs";
import { z } from "zod";

const Body = z.object({
  nickname: z.string().min(2).max(50).regex(/^[a-zA-Z0-9_-]+$/),
  pin: z.string().min(4).max(6).regex(/^\d+$/),
  email: z.string().email().optional(),
});

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const parsed = Body.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Dados invalidos" });
  const { nickname, pin, email } = parsed.data;

  const exists = await prisma.player.findUnique({ where: { nickname } });
  if (exists) return res.status(409).json({ error: "Nickname ja existe" });

  const pinHash = await bcrypt.hash(pin, 10);
  const player = await prisma.player.create({
    data: { nickname, email, pinHash },
  });

  return res.status(201).json({ id: player.id, nickname: player.nickname, score: 0 });
}
