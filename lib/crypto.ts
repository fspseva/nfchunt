import crypto from "crypto";

const ZERO = Buffer.alloc(16, 0);
const RB = Buffer.from("00000000000000000000000000000087", "hex");

function xor(a: Buffer, b: Buffer): Buffer {
  const r = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) r[i] = a[i] ^ b[i];
  return r;
}

function leftShift(buf: Buffer): Buffer {
  const r = Buffer.alloc(buf.length);
  let carry = 0;
  for (let i = buf.length - 1; i >= 0; i--) {
    r[i] = ((buf[i] << 1) | carry) & 0xff;
    carry = (buf[i] >> 7) & 1;
  }
  return r;
}

function subKeys(key: Buffer) {
  const c = crypto.createCipheriv("aes-128-ecb", key, null);
  c.setAutoPadding(false);
  const l = Buffer.concat([c.update(ZERO), c.final()]);
  let k1 = leftShift(l);
  if (l[0] & 0x80) k1 = xor(k1, RB);
  let k2 = leftShift(k1);
  if (k1[0] & 0x80) k2 = xor(k2, RB);
  return { k1, k2 };
}

export function aesCmac(key: Buffer, msg: Buffer): Buffer {
  const { k1, k2 } = subKeys(key);
  const n = msg.length === 0 ? 1 : Math.ceil(msg.length / 16);
  const complete = msg.length > 0 && msg.length % 16 === 0;
  const padded = Buffer.alloc(n * 16, 0);
  msg.copy(padded);
  if (!complete) padded[msg.length] = 0x80;
  const last = (n - 1) * 16;
  xor(padded.subarray(last, last + 16), complete ? k1 : k2).copy(padded, last);
  const c = crypto.createCipheriv("aes-128-cbc", key, ZERO);
  c.setAutoPadding(false);
  const enc = Buffer.concat([c.update(padded), c.final()]);
  return enc.subarray(enc.length - 16);
}

function truncate(cmac: Buffer): Buffer {
  const t = Buffer.alloc(8);
  for (let i = 0; i < 8; i++) t[i] = cmac[i * 2 + 1];
  return t;
}

function sessionKey(sdmKey: Buffer, uid: Buffer, ctr: number, isMac: boolean): Buffer {
  const ctrLE = Buffer.alloc(3);
  ctrLE.writeUIntLE(ctr, 0, 3);
  const label = isMac
    ? Buffer.from([0x3c, 0xc3, 0x00, 0x01, 0x00, 0x80])
    : Buffer.from([0xc3, 0x3c, 0x00, 0x01, 0x00, 0x80]);
  return aesCmac(sdmKey, Buffer.concat([label, uid, ctrLE]));
}

export interface PICCData {
  uid: string;
  readCounter: number;
}

export function decryptPiccData(key: Buffer, enc: Buffer): PICCData {
  const d = crypto.createDecipheriv("aes-128-cbc", key, ZERO);
  d.setAutoPadding(false);
  const dec = Buffer.concat([d.update(enc), d.final()]);
  // PICCData format: [0xC7 tag byte] [7-byte UID] [3-byte ReadCtr LE] [padding]
  return {
    uid: dec.subarray(1, 8).toString("hex").toUpperCase(),
    readCounter: dec.readUIntLE(8, 3),
  };
}

export interface SunResult {
  valid: boolean;
  uid: string;
  readCounter: number;
}

export function verifySun(
  sdmKey: Buffer,
  encPiccData: Buffer,
  cmac: Buffer,
  macInput: Buffer
): SunResult {
  const picc = decryptPiccData(sdmKey, encPiccData);
  const uid = Buffer.from(picc.uid, "hex");
  const sk = sessionKey(sdmKey, uid, picc.readCounter, true);
  const expected = truncate(aesCmac(sk, macInput));
  const valid = crypto.timingSafeEqual(expected, cmac);
  return { valid, uid: picc.uid, readCounter: picc.readCounter };
}

export function parseSunUrl(fullUrl: string) {
  const url = new URL(fullUrl);
  const piccHex = url.searchParams.get("picc_data");
  const cmacHex = url.searchParams.get("cmac");
  if (!piccHex || piccHex.length !== 32 || !cmacHex || cmacHex.length !== 16) {
    throw new Error("URL invalida: falta picc_data ou cmac");
  }
  const piccDataPos = fullUrl.indexOf(piccHex);
  const cmacPos = fullUrl.indexOf(cmacHex);
  return {
    encPiccData: Buffer.from(piccHex, "hex"),
    cmac: Buffer.from(cmacHex, "hex"),
    macInput: Buffer.from(fullUrl.substring(piccDataPos, cmacPos), "ascii"),
  };
}
