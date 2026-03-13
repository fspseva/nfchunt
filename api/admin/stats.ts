import type { VercelRequest, VercelResponse } from "@vercel/node";
import { prisma } from "../../lib/db";
import { verifyToken, getTokenFromHeader } from "../../lib/auth";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") return res.status(405).json({ error: "GET only" });

  const token = getTokenFromHeader(req.headers.authorization);
  if (!token) return res.status(401).json({ error: "Unauthorized" });
  try { verifyToken(token); } catch { return res.status(401).json({ error: "Invalid token" }); }

  const [totalTags, activeTags, totalTaps, validTaps] = await Promise.all([
    prisma.tag.count(),
    prisma.tag.count({ where: { active: true } }),
    prisma.tapLog.count(),
    prisma.tapLog.count({ where: { valid: true } }),
  ]);

  const recent = await prisma.tapLog.findMany({
    take: 10,
    orderBy: { createdAt: "desc" },
    include: { tag: { select: { name: true } } },
  });

  return res.json({
    totalTags,
    activeTags,
    totalTaps,
    validTaps,
    recentTaps: recent.map((t) => ({
      tag: t.tag.name,
      counter: t.counter,
      valid: t.valid,
      failReason: t.failReason,
      createdAt: t.createdAt,
    })),
  });
}
