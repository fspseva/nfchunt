import type { VercelRequest, VercelResponse } from "@vercel/node";
import { prisma } from "../lib/db";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") return res.status(405).json({ error: "GET only" });

  const players = await prisma.player.findMany({
    orderBy: { score: "desc" },
    take: 50,
    select: {
      nickname: true,
      score: true,
      _count: { select: { redemptions: true } },
    },
  });

  return res.json(
    players.map((p) => ({
      nickname: p.nickname,
      score: p.score,
      treasuresFound: p._count.redemptions,
    }))
  );
}
