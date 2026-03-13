import type { VercelRequest, VercelResponse } from "@vercel/node";
import { prisma } from "../lib/db";
import { verifySun, parseSunUrl } from "../lib/crypto";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") return res.status(405).json({ error: "GET only" });

  try {
    const { picc_data, cmac } = req.query;
    if (!picc_data || !cmac) {
      return res.status(400).json({ error: "Missing picc_data or cmac" });
    }

    // Reconstruir a URL completa como o chip gerou
    const proto = req.headers["x-forwarded-proto"] || "https";
    const host = req.headers["x-forwarded-host"] || req.headers.host;
    const fullUrl = `${proto}://${host}${req.url}`;

    const parsed = parseSunUrl(fullUrl);

    // Tentar verificar contra todas as tags ativas
    const tags = await prisma.tag.findMany({ where: { active: true } });

    for (const tag of tags) {
      try {
        const sdmKey = Buffer.from(tag.aesKey, "hex");
        const result = verifySun(sdmKey, parsed.encPiccData, parsed.cmac, parsed.macInput);

        if (result.valid && result.uid.toUpperCase() === tag.uid.toUpperCase()) {
          // Anti-replay
          if (result.readCounter <= tag.lastCounter) {
            return res.redirect(302, `/claim.html?status=replay`);
          }

          // Atualizar counter
          await prisma.tag.update({
            where: { id: tag.id },
            data: { lastCounter: result.readCounter },
          });

          const redeemed = await prisma.redemption.count({ where: { tagId: tag.id } });
          const remaining = tag.supply - redeemed;

          const params = new URLSearchParams({
            status: "valid",
            tag_id: tag.id,
            tag_name: tag.name,
            remaining: remaining.toString(),
          });
          if (tag.hint) params.set("hint", tag.hint);

          return res.redirect(302, `/claim.html?${params.toString()}`);
        }
      } catch {
        continue;
      }
    }

    return res.redirect(302, `/claim.html?status=invalid`);
  } catch (err) {
    console.error("Tap error:", err);
    return res.redirect(302, `/claim.html?status=error`);
  }
}
