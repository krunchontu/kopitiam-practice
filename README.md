# Kopitiam Practice — Hackathon MVP

Single-page voice-first web application where a learner orders a Singapore kopitiam drink from a friendly Mei Ling Market "uncle" using the Gemini Live API, learns the checked local drink terminology, and receives a validated Order Card only when they say the correct order themselves.

## Features

- **Single Source of Truth Menu** ([src/shared/menu.ts](src/shared/menu.ts)): shared across Uncle's system prompt, deterministic parser, validation, and order-card descriptions.
- **Deterministic Order Parser** ([src/shared/parser.ts](src/shared/parser.ts)): pure `parseOrder()` and `describeOrder()` with whole-word/phrase speech-recognition aliases (including `copy -> kopi`), permitted filler removal, negation preservation, and canonical modifier ordering.
- **Server-Side Gemini Live Proxy** ([src/server/liveSession.ts](src/server/liveSession.ts)): keeps `GEMINI_API_KEY` strictly on the server, bridges microphone audio and Uncle's native audio output over `/ws/live`, enables both `inputAudioTranscription` and `outputAudioTranscription`, and enforces `set_teaching_target` & `confirm_order` validation in code (including up to 1.5s wait for late-arriving voice transcripts).
- **Half-Duplex Echo Prevention** ([src/client/audio/audioManager.ts](src/client/audio/audioManager.ts)): browser `echoCancellation` + `noiseSuppression`, mic muted while Uncle speaks, plus a 300ms post-playback mic tail.
- **Hidden Typed Test Mode (`?test=1`)** ([src/client/components/TestModePanel.tsx](src/client/components/TestModePanel.tsx)): sends typed learner turns into the exact same Gemini Live session and validation logic, preserves accumulated results across Restart, and supports one-click Markdown copy.

## Run Locally

```bash
cp .env.example .env
# Edit .env and set GEMINI_API_KEY=...

npm install
npm test
npm run build
npm start
```

Open `http://localhost:8080` (or `http://localhost:8080/?test=1` for typed test mode).

## Run Automated Typed Acceptance Tests (A–F)

With the server running and `GEMINI_API_KEY` configured:

```bash
APP_URL=http://localhost:8080 npm run test:live
```

## Deploy to Google Cloud Run

```bash
gcloud run deploy kopitiam-practice \
  --source . \
  --region asia-southeast1 \
  --allow-unauthenticated \
  --set-env-vars GEMINI_API_KEY=YOUR_GEMINI_API_KEY
```

*(Optionally add `,GEMINI_LIVE_MODEL=gemini-4-live` if you want to pin a specific Live model.)*
