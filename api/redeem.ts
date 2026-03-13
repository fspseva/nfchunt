import type { VercelRequest, VercelResponse } from "@vercel/node";
import { prisma } from "../lib/db";
import { haversine } from "../lib/geo";
import bcrypt from "bcryptjs";
import { z } from "zod";

const Body = z.object({
  tag_id: z.string().uuid(),
  nickname: z.string().min(2).max(50),
  pin: z.string().min(4).max(6),
  latitude: z.number().optional(),
  longitude: z.number().optional(),
});

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const parsed = Body.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Dados invalidos", details: parsed.error.flatten() });
  const { tag_id, nickname, pin, latitude, longitude } = parsed.data;

  // Achar jogador
  const player = await prisma.player.findUnique({ where: { nickname } });
  if (!player) return res.status(400).json({ status: "player_not_found", message: "Jogador nao encontrado. Cria uma conta primeiro." });

  // Verificar PIN
  if (!(await bcrypt.compare(pin, player.pinHash))) {
    return res.status(400).json({ status: "invalid_pin", message: "PIN incorreto." });
  }

  // Achar tag
  const tag = await prisma.tag.findUnique({ where: { id: tag_id } });
  if (!tag) return res.status(400).json({ status: "tag_not_found", message: "Tag nao encontrada." });

  // Geofencing
  const maxDist = parseInt(process.env.GEO_MAX_DISTANCE || "100", 10);
  if (tag.latitude != null && tag.longitude != null && latitude != null && longitude != null) {
    const dist = haversine(tag.latitude, tag.longitude, latitude, longitude);
    if (dist > maxDist) {
      return res.status(400).json({ status: "too_far", message: `Voce parece estar a ${Math.round(dist)}m. Maximo: ${maxDist}m.` });
    }
  }

  // Ja resgatou?
  const existing = await prisma.redemption.findUnique({
    where: { tagId_playerId: { tagId: tag.id, playerId: player.id } },
  });
  if (existing) return res.status(400).json({ status: "already_redeemed", message: "Voce ja encontrou esse tesouro!" });

  // Transacao atomica: checar supply + criar resgate
  try {
    const result = await prisma.$transaction(async (tx) => {
      const count = await tx.redemption.count({ where: { tagId: tag.id } });
      if (count >= tag.supply) {
        throw new Error("SUPPLY_EXHAUSTED");
      }

      await tx.redemption.create({
        data: {
          tagId: tag.id,
          playerId: player.id,
          counter: tag.lastCounter,
          latitude,
          longitude,
        },
      });

      return await tx.player.update({
        where: { id: player.id },
        data: { score: { increment: 1 } },
      });
    });

    return res.json({
      status: "success",
      message: `Tesouro "${tag.name}" resgatado! Voce tem ${result.score} pontos.`,
      score: result.score,
    });
  } catch (err: any) {
    if (err.message === "SUPPLY_EXHAUSTED") {
      return res.status(400).json({ status: "supply_exhausted", message: "Esse tesouro ja foi todo resgatado!" });
    }
    throw err;
  }
}
