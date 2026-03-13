import type { VercelRequest, VercelResponse } from "@vercel/node";
import { prisma } from "../../lib/db";
import { verifyToken, getTokenFromHeader } from "../../lib/auth";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") return res.status(405).json({ error: "GET only" });

  const token = getTokenFromHeader(req.headers.authorization);
  if (!token) return res.status(401).json({ error: "Sem autorizacao" });
  try { verifyToken(token); } catch { return res.status(401).json({ error: "Token invalido" }); }

  const [totalTags, activeTags, totalPlayers, totalRedemptions] = await Promise.all([
    prisma.tag.count(),
    prisma.tag.count({ where: { active: true } }),
    prisma.player.count(),
    prisma.redemption.count(),
  ]);

  const recent = await prisma.redemption.findMany({
    take: 10,
    orderBy: { createdAt: "desc" },
    include: {
      player: { select: { nickname: true } },
      tag: { select: { name: true } },
    },
  });

  return res.json({
    totalTags,
    activeTags,
    totalPlayers,
    totalRedemptions,
    recentRedemptions: recent.map((r) => ({
      player: r.player.nickname,
      tag: r.tag.name,
      createdAt: r.createdAt,
    })),
  });
}
