import type { VercelRequest, VercelResponse } from "@vercel/node";
import crypto from "crypto";
import { prisma } from "../../lib/db";
import { verifyToken, getTokenFromHeader } from "../../lib/auth";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // Auth
  const token = getTokenFromHeader(req.headers.authorization);
  if (!token) return res.status(401).json({ error: "Sem autorizacao" });
  try { verifyToken(token); } catch { return res.status(401).json({ error: "Token invalido" }); }

  // GET - listar tags
  if (req.method === "GET") {
    const tags = await prisma.tag.findMany({
      orderBy: { createdAt: "desc" },
      include: { _count: { select: { redemptions: true } } },
    });

    return res.json(tags.map((t) => ({
      id: t.id,
      uid: t.uid,
      name: t.name,
      hint: t.hint,
      latitude: t.latitude,
      longitude: t.longitude,
      supply: t.supply,
      redeemed: t._count.redemptions,
      remaining: t.supply - t._count.redemptions,
      active: t.active,
      lastCounter: t.lastCounter,
      aesKey: t.aesKey,
      createdAt: t.createdAt,
    })));
  }

  // POST - criar tag
  if (req.method === "POST") {
    const { name, hint, latitude, longitude, supply } = req.body || {};
    if (!name) return res.status(400).json({ error: "Nome obrigatorio" });

    const aesKey = crypto.randomBytes(16).toString("hex").toUpperCase();
    const placeholderUid = crypto.randomBytes(7).toString("hex").toUpperCase();

    const tag = await prisma.tag.create({
      data: {
        uid: placeholderUid,
        name,
        hint: hint || null,
        latitude: latitude ? parseFloat(latitude) : null,
        longitude: longitude ? parseFloat(longitude) : null,
        supply: parseInt(supply) || 1,
        aesKey,
      },
    });

    return res.status(201).json({
      id: tag.id,
      name: tag.name,
      aesKey: tag.aesKey,
      message: "Tag criada. Rode: npm run provision -- --tag-id=" + tag.id,
    });
  }

  // PATCH - editar tag
  if (req.method === "PATCH") {
    const { id, ...data } = req.body || {};
    if (!id) return res.status(400).json({ error: "Faltando id" });
    try {
      const tag = await prisma.tag.update({ where: { id }, data });
      return res.json(tag);
    } catch {
      return res.status(404).json({ error: "Tag nao encontrada" });
    }
  }

  return res.status(405).json({ error: "Metodo nao suportado" });
}
