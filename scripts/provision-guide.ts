#!/usr/bin/env tsx
/**
 * Gera as instrucoes pra configurar um chip NTAG 424 DNA.
 *
 * Uso:
 *   npx tsx scripts/provision-guide.ts                     → lista todas as tags
 *   npx tsx scripts/provision-guide.ts --tag-id=<UUID>     → instrucoes pra uma tag
 */

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  const tagIdArg = process.argv.find((a) => a.startsWith("--tag-id="));

  if (!tagIdArg) {
    const tags = await prisma.tag.findMany({ orderBy: { createdAt: "desc" } });
    if (!tags.length) {
      console.log("\nNenhuma tag no banco. Cria uma pelo painel admin primeiro.\n");
      return;
    }
    console.log(`\n📋 Tags no banco (${tags.length}):\n`);
    for (const t of tags) {
      console.log(`  ${t.name}`);
      console.log(`    ID:  ${t.id}`);
      console.log(`    UID: ${t.uid}`);
      console.log(`    Key: ${t.aesKey}`);
      console.log();
    }
    console.log(`Roda com --tag-id=<UUID> pra ver as instrucoes completas.\n`);
    return;
  }

  const tag = await prisma.tag.findUnique({ where: { id: tagIdArg.split("=")[1] } });
  if (!tag) {
    console.error("Tag nao encontrada.");
    process.exit(1);
  }

  // Monta a URL que vai ficar gravada no chip
  // Usa o dominio da Vercel — troca pelo teu
  const baseUrl = process.env.VERCEL_URL
    ? `https://${process.env.VERCEL_URL}`
    : process.env.BASE_URL || "https://SEU-PROJETO.vercel.app";

  const ndefUrl = `${baseUrl}/tap?picc_data=00000000000000000000000000000000&cmac=0000000000000000`;

  // Calcular offsets
  // NDEF file layout: [2 bytes tamanho][D1 01 XX 55 00][URL em ASCII]
  // Entao a URL comeca no byte 7 do arquivo NDEF
  const HEADER = 7;
  const piccPos = ndefUrl.indexOf("picc_data=") + "picc_data=".length;
  const cmacPos = ndefUrl.indexOf("cmac=") + "cmac=".length;
  const piccOffset = HEADER + piccPos;
  const cmacOffset = HEADER + cmacPos;

  console.log(`
╔════════════════════════════════════════════════════════════════╗
║        COMO CONFIGURAR O CHIP: ${tag.name.padEnd(28)}║
╚════════════════════════════════════════════════════════════════╝

Voce vai precisar de:
  - ACR122U conectado no computador
  - O app NXP TagXplorer (Windows) ou RFIDDiscover
  - O chip NTAG 424 DNA em cima do leitor

São 4 passos:

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

PASSO 1 — GRAVAR A URL NO CHIP

  No TagXplorer, vai em "NDEF" → "Write NDEF"
  Tipo: URI
  Prefixo: "No prefix" (ou 0x00)
  URL:
  ${ndefUrl}

  Clica "Write". Pronto, a URL ta no chip.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

PASSO 2 — TROCAR A KEY 2 DO CHIP

  No TagXplorer, vai em "Authenticate" → Key Number: 0
  Valor da key: 00000000000000000000000000000000
  (essa e a key de fabrica, tudo zero)

  Depois vai em "Change Key" → Key Number: 2
  Key antiga: 00000000000000000000000000000000
  Key nova:   ${tag.aesKey}

  Clica "Change". A key 2 agora e a mesma que ta no banco.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

PASSO 3 — LIGAR O SDM (Secure Dynamic Messaging)

  No TagXplorer, vai em "NTAG424 DNA" → "File Settings" → File 2

  Marca:
    ☑️  SDM and Mirroring (Enable)

  SDM Access Rights:
    SDMMetaRead:  Key 2
    SDMFileRead:  Key 2

  Mirroring:
    ☑️  UID mirror      → dentro do PICCData (encrypted)
    ☑️  Counter mirror  → dentro do PICCData (encrypted)
    ☑️  Encrypt PICCData

  Offsets (o TagXplorer usa DECIMAL):
    PICCDataOffset:    ${piccOffset}
    SDMMACOffset:      ${cmacOffset}
    SDMMACInputOffset: 0

  Clica "Write Settings".

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

PASSO 4 — ATUALIZAR O UID NO BANCO

  Olha no TagXplorer qual e o UID do chip (7 bytes, tipo 04A1B2C3D4E5F6).

  Depois roda no terminal:

  curl -X PATCH ${baseUrl}/api/admin/tags \\
    -H "Authorization: Bearer <TEU_TOKEN>" \\
    -H "Content-Type: application/json" \\
    -d '{"id": "${tag.id}", "uid": "COLA_O_UID_AQUI"}'

  Ou vai no painel do Neon e roda:
  UPDATE tags SET uid = 'COLA_O_UID_AQUI' WHERE id = '${tag.id}';

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

PASSO 5 — TESTAR

  Pega teu iPhone e encosta no chip.
  O Safari vai abrir algo tipo:

  ${baseUrl}/tap?picc_data=EF963FF7828658A5...&cmac=94EED9EE6533...

  Se apareceu "Tesouro encontrado!" → ta funcionando 🎉
  Se nao, olha o troubleshooting abaixo.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

PROBLEMAS COMUNS

  ❌ "Tag invalida"
     → A Key 2 do chip nao bate com a do banco.
       Confere se voce trocou a key certa no passo 2.

  ❌ "Leitura repetida"
     → Normal se voce tocou 2x seguidas rapido.
       Toca de novo e funciona.

  ❌ iPhone nao abre nada
     → A URL NDEF nao foi gravada direito.
       Baixa o app "NFC Tools" no iPhone e le o chip pra ver o que ta gravado.

  ❌ URL abre mas picc_data e tudo zero
     → O SDM nao ta ligado. Volta pro passo 3.

  ❌ UID no banco nao bate
     → Volta pro passo 4 e atualiza.
`);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
