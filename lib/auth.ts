import jwt from "jsonwebtoken";

const SECRET = process.env.JWT_SECRET || "dev";

export function signToken(payload: { id: string; username: string }): string {
  return jwt.sign(payload, SECRET, { expiresIn: "24h" });
}

export function verifyToken(token: string): { id: string; username: string } {
  return jwt.verify(token, SECRET) as any;
}

export function getTokenFromHeader(auth?: string): string | null {
  if (!auth?.startsWith("Bearer ")) return null;
  return auth.slice(7);
}
