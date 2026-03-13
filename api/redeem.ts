import type { VercelRequest, VercelResponse } from "@vercel/node";
import { prisma } from "../lib/db";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const { tag_id } = req.body || {};
  if (!tag_id) return res.status(400).json({ error: "Missing tag_id" });

  const tag = await prisma.tag.findUnique({ where: { id: tag_id } });
  if (!tag) return res.status(404).json({ error: "Tag not found" });

  // Check supply (0 = unlimited)
  if (tag.supply > 0) {
    const count = await prisma.redemption.count({ where: { tagId: tag.id } });
    if (count >= tag.supply) {
      return res.status(400).json({ status: "depleted", remaining: 0 });
    }
  }

  const redemption = await prisma.redemption.create({
    data: { tagId: tag.id },
  });

  const total = await prisma.redemption.count({ where: { tagId: tag.id } });
  const remaining = tag.supply > 0 ? tag.supply - total : null;

  return res.json({
    status: "ok",
    redemptionId: redemption.id,
    remaining,
  });
}
