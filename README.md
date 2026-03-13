# 🏴‍☠️ NFC Treasure Hunt

Caça ao tesouro urbana com chips NFC que geram códigos únicos por toque.

## Como funciona

1. Você esconde chips NFC pela cidade
2. Pessoa toca o chip com o iPhone
3. Safari abre uma URL com código criptográfico único
4. Servidor valida o código, mostra o tesouro
5. Pessoa resgata com nickname + PIN
6. Ranking atualiza em tempo real

Cada toque gera um código diferente. Não dá pra clonar, não dá pra replayar.

---

## O que você precisa

- Chips **NTAG 424 DNA** (os que você já tem)
- Leitor **ACR122U** (o que você já tem)
- iPhone (o que você já tem)
- **NXP TagXplorer** — app gratuito da NXP pra configurar os chips (Windows)
  - Download: https://www.nxp.com/design/design-center/software/rfid-discover:RFID-DISCOVER
  - Se não tiver Windows, pode usar uma VM ou pedir pra alguém com Windows
- Conta no **Neon** (já tem)
- Conta na **Vercel** (já tem)
- **GitHub** (já tem)

---

## Setup passo a passo

### 1. Sobe o código pro GitHub

```bash
git clone <esse-repo>
cd nfc-treasure-hunt
npm install
```

Ou cria um repo novo no GitHub e pusha esse código.

### 2. Conecta o Neon

Pega a connection string do teu banco no Neon. É algo tipo:
```
postgresql://user:pass@ep-xxx.us-east-2.aws.neon.tech/neondb?sslmode=require
```

Cria um arquivo `.env` na raiz:
```bash
cp .env.example .env
```

Edita o `.env` e cola a connection string no `DATABASE_URL`.

### 3. Cria as tabelas no Neon

```bash
npx prisma db push
```

Isso cria as tabelas `tags`, `players`, `redemptions` e `admin_users` no teu banco.

### 4. Cria o admin

```bash
npx tsx prisma/seed.ts
```

Vai criar um usuário admin com login `admin` e senha `admin123`.

### 5. Deploy na Vercel

Na Vercel, importa o repo do GitHub.

Nas **Environment Variables** do projeto na Vercel, adiciona:

| Variável | Valor |
|----------|-------|
| `DATABASE_URL` | A connection string do Neon |
| `JWT_SECRET` | Um texto aleatório longo (roda `openssl rand -hex 32` no terminal) |
| `GEO_MAX_DISTANCE` | `100` (metros, opcional) |

Faz o deploy.

### 6. Testa o painel admin

Abre `https://teu-projeto.vercel.app/admin.html`

Login: `admin` / `admin123`

Cria uma tag de teste:
- Nome: "Teste Praça"
- Supply: 10
- Coordenadas: (opcional)
- Dica: "Perto do banco" (opcional)

**Copia a AES Key que aparece.** Você vai precisar dela.

### 7. Configura o chip físico

Agora é a parte física. Roda no terminal:

```bash
npx tsx scripts/provision-guide.ts -- --tag-id=<ID_DA_TAG>
```

(O ID da tag apareceu quando você criou ela no painel.)

O script imprime um passo a passo exato do que fazer no TagXplorer:
- Qual URL gravar no chip
- Qual key trocar
- Quais offsets usar pro SDM
- Como atualizar o UID no banco

Segue os 5 passos que ele imprime.

### 8. Testa!

Encosta o iPhone no chip. O Safari deve abrir e mostrar o tesouro.

---

## Páginas

| URL | O que é |
|-----|---------|
| `/admin.html` | Painel admin — criar tags, ver stats |
| `/claim.html` | Página que aparece quando alguém toca o chip |
| `/register.html` | Registro de jogador |
| `/leaderboard.html` | Ranking |

---

## API

| Método | URL | Pra que |
|--------|-----|---------|
| GET | `/tap?picc_data=X&cmac=Y` | O chip abre isso no iPhone |
| POST | `/api/players` | Criar jogador |
| POST | `/api/redeem` | Resgatar tesouro |
| GET | `/api/leaderboard` | Ver ranking |
| POST | `/api/admin/login` | Login admin |
| GET/POST/PATCH | `/api/admin/tags` | CRUD de tags |
| GET | `/api/admin/stats` | Stats do dashboard |

---

## Estrutura do projeto

```
nfc-treasure-hunt/
├── api/                    ← Funções serverless (Vercel)
│   ├── tap.ts              ← Endpoint que o chip abre
│   ├── redeem.ts           ← Resgate de tesouro
│   ├── players.ts          ← Registro de jogador
│   ├── leaderboard.ts      ← Ranking
│   └── admin/
│       ├── login.ts        ← Login admin
│       ├── tags.ts         ← CRUD de tags
│       └── stats.ts        ← Dashboard stats
├── lib/                    ← Código compartilhado
│   ├── crypto.ts           ← Verificação criptográfica NTAG 424
│   ├── db.ts               ← Conexão Prisma/Neon
│   ├── auth.ts             ← JWT
│   └── geo.ts              ← Distância GPS
├── public/                 ← Páginas HTML
│   ├── admin.html
│   ├── claim.html
│   ├── leaderboard.html
│   └── register.html
├── prisma/
│   ├── schema.prisma       ← Modelo do banco
│   └── seed.ts             ← Cria admin padrão
├── scripts/
│   └── provision-guide.ts  ← Instruções pra configurar chips
├── vercel.json
├── package.json
└── tsconfig.json
```

---

## Segurança

- Cada toque no chip gera uma assinatura criptográfica nova (AES-128)
- O contador do chip só sobe, nunca volta — impede replay
- Transação atômica no banco — impede race condition no supply
- Um resgate por pessoa por tag
- PIN com bcrypt
- Geofencing opcional (rejeita resgate se longe demais)
