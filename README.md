# NoticeDiff AI

Personalized academic notice intelligence system that detects changes, identifies student-specific applicability, flags conflicts, and helps reconcile academic tasks.

## Project Structure

```text
noticediff-ai/
├── client/          # React + Vite + Tailwind CSS frontend
├── server/          # Node.js + Express (ESM) backend
│   ├── src/
│   │   ├── config/
│   │   ├── routes/
│   │   ├── controllers/
│   │   ├── services/
│   │   ├── engine/
│   │   ├── schemas/
│   │   ├── middleware/
│   │   ├── app.js
│   │   └── server.js
│   ├── scripts/
│   └── tests/
├── supabase/
│   └── migrations/
├── samples/
└── docs/
```

## Prerequisites

- Node.js 20+ (LTS recommended)
- npm

## Local Setup

### 1. Backend (`server/`)

```bash
cd server
npm install
cp .env.example .env
npm run dev
```

On Windows PowerShell:

```powershell
cd server
npm install
Copy-Item .env.example .env
npm run dev
```

The backend runs on `http://localhost:5000` by default.

Verify the health endpoint:

```bash
curl http://localhost:5000/api/health
```

### 2. Frontend (`client/`)

In a separate terminal:

```bash
cd client
npm install
npm run dev
```

The Vite dev server runs on `http://localhost:5173` by default.

## Environment Variables

Copy `server/.env.example` to `server/.env` and update values as needed:

| Variable | Description | Default |
| --- | --- | --- |
| `PORT` | Port for the Express API server | `5000` |
| `SARVAM_API_KEY` | Placeholder for future Sarvam AI integration | — |

Never commit `.env` files or real API keys to Git.
