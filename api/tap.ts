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

    const proto = req.headers["x-forwarded-proto"] || "https";
    const host = req.headers["x-forwarded-host"] || req.headers.host;
    const fullUrl = `${proto}://${host}${req.url}`;

    const parsed = parseSunUrl(fullUrl);

    const tags = await prisma.tag.findMany({ where: { active: true } });

    for (const tag of tags) {
      try {
        const sdmKey = Buffer.from(tag.aesKey, "hex");
        const result = verifySun(sdmKey, parsed.encPiccData, parsed.cmac, parsed.macInput);

        if (result.valid && result.uid.toUpperCase() === tag.uid.toUpperCase()) {
          // Anti-replay
          if (result.readCounter <= tag.lastCounter) {
            await prisma.tapLog.create({
              data: { tagId: tag.id, counter: result.readCounter, valid: false, failReason: "replay" },
            });
            return res.redirect(302, `/verify.html?status=replay&tag_name=${encodeURIComponent(tag.name)}`);
          }

          // Update counter and log tap
          await prisma.tag.update({
            where: { id: tag.id },
            data: { lastCounter: result.readCounter },
          });
          await prisma.tapLog.create({
            data: { tagId: tag.id, counter: result.readCounter, valid: true },
          });

          // Get redemption info
          const redeemed = await prisma.redemption.count({ where: { tagId: tag.id } });

          const params = new URLSearchParams({
            status: "valid",
            tag_id: tag.id,
            tag_name: tag.name,
            uid: result.uid,
            counter: result.readCounter.toString(),
            ts: Date.now().toString(),
          });
          if (tag.supply > 0) {
            params.set("supply", tag.supply.toString());
            params.set("redeemed", redeemed.toString());
          }
          return res.redirect(302, `/verify.html?${params.toString()}`);
        }
      } catch (tagErr) {
        continue;
      }
    }

    return res.redirect(302, `/verify.html?status=invalid`);
  } catch (err) {
    console.error("Tap error:", err);
    return res.redirect(302, `/verify.html?status=error`);
  }
}
