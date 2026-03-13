#!/usr/bin/env tsx
/**
 * NTAG 424 DNA chip provisioner
 * Connects to ACR122U, programs the chip automatically.
 *
 * Usage:
 *   npx tsx scripts/provision-chip.ts --tag-id=<UUID>
 *
 * Steps performed:
 *   1. Read UID from chip
 *   2. AuthenticateEV2First with Key 0 (factory default)
 *   3. Write NDEF URL to File 2
 *   4. Change Key 2 to the AES key from the database
 *   5. Configure SDM on File 2 (UID mirror + counter mirror + encrypted PICCData + CMAC)
 *   6. Update the tag UID in the database
 */

import crypto from "crypto";
import { NFC } from "nfc-pcsc";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// ─── Helpers ──────────────────────────────────────────────────

function hex(buf: Buffer): string {
  return buf.toString("hex").toUpperCase();
}

function fromHex(h: string): Buffer {
  return Buffer.from(h.replace(/\s/g, ""), "hex");
}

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

const ZERO16 = Buffer.alloc(16, 0);
const RB = fromHex("00000000000000000000000000000087");

function aesCmac(key: Buffer, msg: Buffer): Buffer {
  // Subkeys
  const c0 = crypto.createCipheriv("aes-128-ecb", key, null);
  c0.setAutoPadding(false);
  const l = Buffer.concat([c0.update(ZERO16), c0.final()]);
  let k1 = leftShift(l);
  if (l[0] & 0x80) k1 = xor(k1, RB);
  let k2 = leftShift(k1);
  if (k1[0] & 0x80) k2 = xor(k2, RB);

  const n = msg.length === 0 ? 1 : Math.ceil(msg.length / 16);
  const complete = msg.length > 0 && msg.length % 16 === 0;
  const padded = Buffer.alloc(n * 16, 0);
  msg.copy(padded);
  if (!complete) padded[msg.length] = 0x80;
  const last = (n - 1) * 16;
  xor(padded.subarray(last, last + 16), complete ? k1 : k2).copy(padded, last);

  const c = crypto.createCipheriv("aes-128-cbc", key, ZERO16);
  c.setAutoPadding(false);
  const enc = Buffer.concat([c.update(padded), c.final()]);
  return enc.subarray(enc.length - 16);
}

function aesEncrypt(key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const c = crypto.createCipheriv("aes-128-cbc", key, iv);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(data), c.final()]);
}

function aesDecrypt(key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const d = crypto.createDecipheriv("aes-128-cbc", key, iv);
  d.setAutoPadding(false);
  return Buffer.concat([d.update(data), d.final()]);
}

function rotateLeft(buf: Buffer): Buffer {
  const r = Buffer.alloc(buf.length);
  buf.copy(r, 0, 1);
  r[r.length - 1] = buf[0];
  return r;
}

// ─── NTAG 424 DNA Protocol ───────────────────────────────────

// Session state after authentication
interface Session {
  ti: Buffer;        // Transaction Identifier (4 bytes)
  cmdCtr: number;    // Command counter
  kSesAuthEnc: Buffer; // Session encryption key
  kSesAuthMac: Buffer; // Session MAC key
}

function deriveSessionKeys(rndA: Buffer, rndB: Buffer, key: Buffer): { kEnc: Buffer; kMac: Buffer } {
  // NXP byte numbering: byte 15 = first byte (index 0), byte 0 = last byte (index 15)
  // SV1 (encryption): A5 5A 00 01 00 80 || RndA[15..14] || (RndA[13..8] XOR RndB[15..10]) || RndB[9..0] || RndA[7..0]
  // In 0-based array indexing:
  //   RndA[15..14] = rndA[0:2]
  //   RndA[13..8]  = rndA[2:8]
  //   RndB[15..10] = rndB[0:6]
  //   RndB[9..0]   = rndB[6:16]
  //   RndA[7..0]   = rndA[8:16]
  const xorPart = Buffer.alloc(6);
  for (let i = 0; i < 6; i++) xorPart[i] = rndA[2 + i] ^ rndB[i];

  const svSuffix = Buffer.concat([
    rndA.subarray(0, 2),   // RndA[15..14] = first 2 bytes
    xorPart,               // RndA[13..8] XOR RndB[15..10]
    rndB.subarray(6, 16),  // RndB[9..0] = last 10 bytes
    rndA.subarray(8, 16),  // RndA[7..0] = last 8 bytes
  ]);

  const sv1 = Buffer.concat([fromHex("A55A00010080"), svSuffix]);
  const sv2 = Buffer.concat([fromHex("5AA500010080"), svSuffix]);

  return {
    kEnc: aesCmac(key, sv1),
    kMac: aesCmac(key, sv2),
  };
}

function calcMac(session: Session, cmd: number, data: Buffer): Buffer {
  const ctrLE = Buffer.alloc(2);
  ctrLE.writeUInt16LE(session.cmdCtr);
  const macInput = Buffer.concat([
    Buffer.from([cmd]),
    ctrLE,
    session.ti,
    data,
  ]);
  const full = aesCmac(session.kSesAuthMac, macInput);
  // Truncate: take odd bytes
  const t = Buffer.alloc(8);
  for (let i = 0; i < 8; i++) t[i] = full[i * 2 + 1];
  return t;
}

function encryptData(session: Session, cmd: number, data: Buffer): Buffer {
  const ctrLE = Buffer.alloc(2);
  ctrLE.writeUInt16LE(session.cmdCtr);
  // IV = AES-ECB(KSesAuthEnc, A5 5A || TI || CmdCtr || 0000000000000000)
  const ivInput = Buffer.alloc(16, 0);
  ivInput[0] = 0xa5;
  ivInput[1] = 0x5a;
  session.ti.copy(ivInput, 2);
  ctrLE.copy(ivInput, 6);

  const ivC = crypto.createCipheriv("aes-128-ecb", session.kSesAuthEnc, null);
  ivC.setAutoPadding(false);
  const iv = Buffer.concat([ivC.update(ivInput), ivC.final()]);

  // Pad to 16-byte boundary
  const padLen = (16 - (data.length % 16)) % 16;
  const padded = Buffer.alloc(data.length + padLen, 0);
  data.copy(padded);
  if (padLen > 0) padded[data.length] = 0x80;

  return aesEncrypt(session.kSesAuthEnc, iv, padded);
}

// Send ISO-wrapped NTAG424 command (DESFire native wrapping: CLA=90)
async function ntag424Cmd(reader: any, ins: number, p1: number, p2: number, data?: Buffer): Promise<Buffer> {
  const lc = data ? data.length : 0;
  let apdu: Buffer;
  if (lc > 0) {
    apdu = Buffer.alloc(5 + lc + 1);
    apdu[0] = 0x90; // CLA
    apdu[1] = ins;
    apdu[2] = p1;
    apdu[3] = p2;
    apdu[4] = lc;
    data!.copy(apdu, 5);
    apdu[5 + lc] = 0x00; // Le
  } else {
    apdu = Buffer.alloc(5);
    apdu[0] = 0x90; // CLA
    apdu[1] = ins;
    apdu[2] = p1;
    apdu[3] = p2;
    apdu[4] = 0x00; // Le
  }
  const resp = await reader.transmit(apdu, 512);
  return resp;
}

function checkSW(resp: Buffer, label: string): Buffer {
  const sw1 = resp[resp.length - 2];
  const sw2 = resp[resp.length - 1];
  if (sw1 === 0x91 && sw2 === 0x00) {
    return resp.subarray(0, resp.length - 2);
  }
  if (sw1 === 0x91 && sw2 === 0xAF) {
    return resp.subarray(0, resp.length - 2); // More data available
  }
  throw new Error(`${label} failed: SW=${hex(resp.subarray(resp.length - 2))}`);
}

// ─── Main Commands ───────────────────────────────────────────

async function authenticateEV2First(reader: any, keyNo: number, key: Buffer): Promise<Session> {
  // Part 1: Send AuthenticateEV2First
  const cmdData = Buffer.from([keyNo, 0x00]); // KeyNo + LenCap (0 = no PCDCap)
  const resp1 = await ntag424Cmd(reader, 0x71, 0x00, 0x00, cmdData);
  const data1 = checkSW(resp1, "AuthEV2First-part1");
  // data1 = encrypted RndB (16 bytes)
  const encRndB = data1;

  // Decrypt RndB with IV=0
  const rndB = aesDecrypt(key, ZERO16, encRndB);

  // Generate RndA
  const rndA = crypto.randomBytes(16);

  // Build response: encrypt(RndA || RndB') with fresh IV=0
  const rndBrot = rotateLeft(rndB);
  const plain = Buffer.concat([rndA, rndBrot]);
  const encPart2 = aesEncrypt(key, ZERO16, plain);

  // Send Part 2 (AdditionalFrame)
  const resp2 = await ntag424Cmd(reader, 0xAF, 0x00, 0x00, encPart2);
  const data2 = checkSW(resp2, "AuthEV2First-part2");

  // Decrypt response: TI || RndA' || PDCap2 || PCDCap2 with fresh IV=0
  const decResp = aesDecrypt(key, ZERO16, data2);

  const ti = decResp.subarray(0, 4);
  const rndACheck = decResp.subarray(4, 20);
  const rndArotExpected = rotateLeft(rndA);

  if (!crypto.timingSafeEqual(rndACheck, rndArotExpected)) {
    console.log(`  DEBUG: decResp = ${hex(decResp)}`);
    console.log(`  DEBUG: rndACheck  = ${hex(rndACheck)}`);
    console.log(`  DEBUG: rndAExpect = ${hex(rndArotExpected)}`);
    throw new Error("Auth failed: RndA verification mismatch. Key 0 may not be factory default.");
  }

  // Derive session keys
  const { kEnc, kMac } = deriveSessionKeys(rndA, rndB, key);

  console.log("  ✓ Authenticated with Key", keyNo);

  return {
    ti,
    cmdCtr: 0,
    kSesAuthEnc: kEnc,
    kSesAuthMac: kMac,
  };
}

async function writeNDEF(reader: any, session: Session, url: string) {
  // Build NDEF record
  // Type: URI record (TNF=0x01, Type="U")
  // ID code 0x00 = no prefix
  const uriPayload = Buffer.concat([Buffer.from([0x00]), Buffer.from(url, "ascii")]);
  const ndefRecord = Buffer.concat([
    Buffer.from([0xD1]),         // MB=1, ME=1, SR=1, TNF=001
    Buffer.from([0x01]),         // Type length
    Buffer.from([uriPayload.length]), // Payload length
    Buffer.from("U", "ascii"),   // Type = "U" (URI)
    uriPayload,
  ]);

  // File 2 data: [2-byte length big-endian] [NDEF message]
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(ndefRecord.length);
  const fileData = Buffer.concat([lenBuf, ndefRecord]);

  // WriteData: FileNo=02, Offset=000000, Length=fileData.length
  const offset = Buffer.from([0x00, 0x00, 0x00]);
  const lenLE = Buffer.alloc(3);
  lenLE.writeUIntLE(fileData.length, 0, 3);

  // CommMode.Plain — no MAC on command, but cmdCtr still increments
  const cmdData = Buffer.concat([Buffer.from([0x02]), offset, lenLE, fileData]);
  const resp = await ntag424Cmd(reader, 0x8D, 0x00, 0x00, cmdData);
  checkSW(resp, "WriteData");
  session.cmdCtr++;

  console.log("  ✓ NDEF URL written to File 2");
}

async function changeKey2(reader: any, session: Session, newKey: Buffer) {
  // ChangeKey command for key 2
  // Data: KeyNo || encrypted(NewKey || KeyVer || CRC32 || padding)
  // For changing a key != auth key, data = NewKey XOR OldKey || CRC32_NK || CRC32_OK || padding
  // Since old key is 00...00, XOR with old = newKey itself

  const oldKey = ZERO16;

  // NewKey XOR OldKey
  const xoredKey = xor(newKey, oldKey);

  // CRC32 over new key only (per AN12196)
  const crc32NK = crc32(newKey);

  // Key version
  const keyVer = Buffer.from([0x00]);

  // Build plaintext: xoredKey || keyVer || crc32NK || padding (to 32 bytes)
  const plain = Buffer.concat([xoredKey, keyVer, crc32NK]); // 21 bytes
  const padded = Buffer.alloc(32, 0);
  plain.copy(padded);
  padded[plain.length] = 0x80; // 0x80 at byte 21, rest zeros

  console.log(`  DEBUG ChangeKey:`);
  console.log(`    cmdCtr=${session.cmdCtr}`);
  console.log(`    TI=${hex(session.ti)}`);
  console.log(`    KSesAuthEnc=${hex(session.kSesAuthEnc)}`);
  console.log(`    KSesAuthMac=${hex(session.kSesAuthMac)}`);
  console.log(`    plaintext=${hex(padded)}`);
  const encData = encryptData(session, 0xC4, padded);
  const mac = calcMac(session, 0xC4, Buffer.concat([Buffer.from([0x02]), encData]));

  console.log(`    encData=${hex(encData)}`);
  console.log(`    mac=${hex(mac)}`);
  const cmdData = Buffer.concat([Buffer.from([0x02]), encData, mac]);
  const resp = await ntag424Cmd(reader, 0xC4, 0x00, 0x00, cmdData);
  console.log(`  DEBUG ChangeKey resp: ${hex(resp)}`);
  checkSW(resp, "ChangeKey");
  session.cmdCtr++;

  console.log("  ✓ Key 2 changed");
}

function crc32(data: Buffer): Buffer {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let j = 0; j < 8; j++) {
      if (crc & 1) crc = (crc >>> 1) ^ 0xEDB88320;
      else crc = crc >>> 1;
    }
  }
  crc = crc >>> 0; // JAMCRC: no final XOR (DESFire/NTAG 424 DNA convention)
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(crc);
  return buf;
}

async function changeFileSettings(reader: any, session: Session, piccDataOffset: number, macOffset: number, macInputOffset: number) {
  // ChangeFileSettings for File 2
  // Enable SDM with UID + counter mirror in encrypted PICCData + CMAC

  // File option: 0x40 = SDM enabled, CommMode=00 (plain)
  const fileOption = 0x40;

  // Access rights: RW=0x0, CAR=0x0, R=0xE (free), W=0x0
  const accessRights = Buffer.from([0x00, 0xE0]);

  // SDM options: 0xC1
  // Bit 0: SDM enabled
  // Bit 6: ASCII hex encoding
  // Bit 7: UID mirror in PICCData
  // Note: EncPICCData is triggered by SDMMetaReadPerm being a key (not 0xE/0xF)
  const sdmOptions = 0xC1;

  // SDM Access Rights (2 bytes):
  // Byte 0: SDMCtrRetKey (high) | SDMMetaReadKey (low)
  // Byte 1: SDMFileReadCtrKey (high) | SDMFileReadKey (low)
  const sdmAccessRights = Buffer.from([0xFF, 0x22]);
  // Byte 0: RFU=F, SDMCtrRet=F(disabled)
  // Byte 1: SDMMetaRead=2(Key2→EncPICCData), SDMFileRead=2(Key2→CMAC)

  // Offsets (3 bytes each, LE)
  const piccOff = Buffer.alloc(3);
  piccOff.writeUIntLE(piccDataOffset, 0, 3);
  const macInputOff = Buffer.alloc(3);
  macInputOff.writeUIntLE(macInputOffset, 0, 3);
  const macOff = Buffer.alloc(3);
  macOff.writeUIntLE(macOffset, 0, 3);

  const settingsData = Buffer.concat([
    Buffer.from([fileOption]),
    accessRights,
    Buffer.from([sdmOptions]),
    sdmAccessRights,
    piccOff,      // PICCDataOffset (= EncPICCDataOffset when encrypted)
    macInputOff,  // SDMMACInputOffset
    macOff,       // SDMMACOffset
  ]);

  console.log(`  DEBUG ChangeFileSettings: cmdCtr=${session.cmdCtr}, settingsLen=${settingsData.length}`);
  console.log(`    settings=${hex(settingsData)}`);
  // Encrypt only the settings data (FileNo is NOT encrypted)
  const encSettings = encryptData(session, 0x5F, settingsData);
  // MAC over: FileNo || EncData
  const mac = calcMac(session, 0x5F, Buffer.concat([Buffer.from([0x02]), encSettings]));

  console.log(`    encSettings=${hex(encSettings)}`);
  console.log(`    mac=${hex(mac)}`);
  const cmdData = Buffer.concat([Buffer.from([0x02]), encSettings, mac]);
  const resp = await ntag424Cmd(reader, 0x5F, 0x00, 0x00, cmdData);
  console.log(`    resp=${hex(resp)}`);
  checkSW(resp, "ChangeFileSettings");
  session.cmdCtr++;

  console.log("  ✓ SDM configured on File 2");
}

// ─── Main ────────────────────────────────────────────────────

async function main() {
  const tagIdArg = process.argv.find((a) => a.startsWith("--tag-id="));
  if (!tagIdArg) {
    const tags = await prisma.tag.findMany({ orderBy: { createdAt: "desc" } });
    if (!tags.length) {
      console.log("\nNo tags found. Create one in the admin panel first.\n");
      return;
    }
    console.log(`\nTags in database (${tags.length}):\n`);
    for (const t of tags) {
      console.log(`  ${t.name}`);
      console.log(`    ID:  ${t.id}`);
      console.log(`    UID: ${t.uid}`);
      console.log(`    Key: ${t.aesKey}`);
      console.log();
    }
    console.log(`Run with --tag-id=<UUID> to provision a chip.\n`);
    return;
  }

  const tagId = tagIdArg.split("=")[1];
  const tag = await prisma.tag.findUnique({ where: { id: tagId } });
  if (!tag) {
    console.error("Tag not found in database.");
    process.exit(1);
  }

  const aesKey = fromHex(tag.aesKey);
  const baseUrl = process.env.BASE_URL || process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : "https://nfchunt.vercel.app";

  const ndefUrl = `${baseUrl}/tap?picc_data=00000000000000000000000000000000&cmac=0000000000000000`;

  // Calculate offsets
  const HEADER = 7; // NDEF file header bytes
  const piccPos = ndefUrl.indexOf("picc_data=") + "picc_data=".length;
  const cmacPos = ndefUrl.indexOf("cmac=") + "cmac=".length;
  const piccOffset = HEADER + piccPos;
  const macOffset = HEADER + cmacPos;
  const macInputOffset = piccOffset; // MAC input starts at EncPICCData position

  console.log(`\n🏷️  Provisioning: ${tag.name}`);
  console.log(`   AES Key: ${tag.aesKey}`);
  console.log(`   URL: ${ndefUrl}`);
  console.log(`   Offsets: PICC=${piccOffset} MAC=${macOffset}\n`);
  console.log("Place the NTAG 424 DNA chip on the reader...\n");

  const nfc = new NFC();

  nfc.on("reader", (reader: any) => {
    console.log(`📡 Reader found: ${reader.name}`);

    // Set the NDEF Application AID for NTAG 424 DNA (ISO 14443-4)
    reader.aid = "D2760000850101";

    reader.on("card", async (card: any) => {
      try {
        let uid = card.uid?.toUpperCase() || "";
        console.log(`  Card event — uid from lib: "${uid}", atr: ${card.atr ? hex(card.atr) : "n/a"}`);

        // Read UID via ISOSelectFile + GetVersion if needed
        if (!uid || uid.length < 14) {
          console.log("Reading UID via GetVersion...");
          try {
            const v1 = await ntag424Cmd(reader, 0x60, 0x00, 0x00);
            console.log(`  GetVersion-1 resp: ${hex(v1)}`);
            const d1 = checkSW(v1, "GetVersion-1");
            const v2 = await ntag424Cmd(reader, 0xAF, 0x00, 0x00);
            console.log(`  GetVersion-2 resp: ${hex(v2)}`);
            const d2 = checkSW(v2, "GetVersion-2");
            const v3 = await ntag424Cmd(reader, 0xAF, 0x00, 0x00);
            console.log(`  GetVersion-3 resp: ${hex(v3)}`);
            const d3 = checkSW(v3, "GetVersion-3");
            // UID is in GetVersion part 3 (first 7 bytes)
            uid = hex(d3.subarray(0, 7));
          } catch (e: any) {
            console.log(`  GetVersion failed: ${e.message}`);
            // Try reading UID from ATR for NXP tags
            if (card.atr && card.atr.length >= 14) {
              // For ACR122U, try GET DATA for UID
              const getUid = Buffer.from([0xFF, 0xCA, 0x00, 0x00, 0x00]);
              const uidResp = await reader.transmit(getUid, 64);
              console.log(`  GET DATA (UID) resp: ${hex(uidResp)}`);
              if (uidResp.length >= 9 && uidResp[uidResp.length - 2] === 0x90) {
                uid = hex(uidResp.subarray(0, 7));
              }
            }
          }
        }

        console.log(`\n💳 Chip detected — UID: ${uid}\n`);

        // Step 1: Authenticate with Key 0 (factory default = all zeros)
        console.log("Step 1: Authenticating with Key 0 (factory)...");
        const session = await authenticateEV2First(reader, 0, ZERO16);

        // Step 2: Write NDEF URL (plain mode)
        console.log("Step 2: Writing NDEF URL...");
        await writeNDEF(reader, session, ndefUrl);

        // Step 3: Change Key 2 (skip if already changed — try/catch)
        console.log("Step 3: Changing Key 2...");
        try {
          await changeKey2(reader, session, aesKey);
        } catch (e: any) {
          if (e.message.includes("911E")) {
            console.log("  ⚠ Key 2 may already be set (got integrity error). Skipping.");
          } else {
            throw e;
          }
        }

        // Step 4: Re-authenticate for SDM config (clean session)
        console.log("Step 4: Re-authenticating...");
        const session2 = await authenticateEV2First(reader, 0, ZERO16);
        console.log("Step 5: Configuring SDM...");
        await changeFileSettings(reader, session2, piccOffset, macOffset, macInputOffset);

        // Step 5: Update UID in database
        console.log("Step 5: Updating UID in database...");
        await prisma.tag.update({ where: { id: tagId }, data: { uid } });
        console.log(`  ✓ UID updated to ${uid}`);

        console.log("\n✅ Chip provisioned successfully!");
        console.log(`   Test it by tapping with your phone → ${baseUrl}/tap\n`);

        reader.close();
        nfc.close();
        process.exit(0);
      } catch (err: any) {
        console.error(`\n❌ Error: ${err.message}`);
        console.error("   Make sure you're using an NTAG 424 DNA chip with factory default keys.\n");
        reader.close();
        nfc.close();
        process.exit(1);
      }
    });

    reader.on("error", (err: any) => {
      console.error(`Reader error: ${err.message}`);
    });
  });

  nfc.on("error", (err: any) => {
    console.error(`NFC error: ${err.message}`);
    console.error("Make sure your ACR122U reader is connected.");
    process.exit(1);
  });
}

main().catch((err) => {
  console.error(err);
  prisma.$disconnect();
  process.exit(1);
});
