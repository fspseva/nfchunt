import type { VercelRequest, VercelResponse } from "@vercel/node";
import crypto from "crypto";
import { prisma } from "../../lib/db";
import { verifyToken, getTokenFromHeader } from "../../lib/auth";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const token = getTokenFromHeader(req.headers.authorization);
  if (!token) return res.status(401).json({ error: "Unauthorized" });
  try { verifyToken(token); } catch { return res.status(401).json({ error: "Invalid token" }); }

  if (req.method === "GET") {
    const tags = await prisma.tag.findMany({
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { tapLogs: true, redemptions: true } } },
    });

    return res.json(tags.map((t) => ({
      id: t.id,
      uid: t.uid,
      name: t.name,
      supply: t.supply,
      redeemed: t._count.redemptions,
      taps: t._count.tapLogs,
      active: t.active,
      lastCounter: t.lastCounter,
      aesKey: t.aesKey,
      createdAt: t.createdAt,
    })));
  }

  if (req.method === "POST") {
    const { name, supply } = req.body || {};
    if (!name) return res.status(400).json({ error: "Name required" });

    const aesKey = crypto.randomBytes(16).toString("hex").toUpperCase();
    const placeholderUid = crypto.randomBytes(7).toString("hex").toUpperCase();

    const tag = await prisma.tag.create({
      data: { uid: placeholderUid, name, aesKey, supply: parseInt(supply) || 0 },
    });

    return res.status(201).json({
      id: tag.id,
      name: tag.name,
      aesKey: tag.aesKey,
      message: "Tag created. Run: npm run provision:chip -- --tag-id=" + tag.id,
    });
  }

  if (req.method === "PATCH") {
    const { id, ...data } = req.body || {};
    if (!id) return res.status(400).json({ error: "Missing id" });
    try {
      const tag = await prisma.tag.update({ where: { id }, data });
      return res.json(tag);
    } catch {
      return res.status(404).json({ error: "Tag not found" });
    }
  }

  return res.status(405).json({ error: "Method not allowed" });
}
