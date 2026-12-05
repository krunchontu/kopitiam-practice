import 'dotenv/config';
import { GoogleGenAI } from '@google/genai';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import type { ClientMessage, ServerMessage } from '../shared/protocol.js';
import { LiveSessionBridge } from './liveSession.js';

const PORT = Number(process.env.PORT || 8080);
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';

const app = express();
app.use(express.json());

// Health endpoint for Cloud Run & quick diagnostics
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    apiKeyConfigured: Boolean(GEMINI_API_KEY),
    configuredModel: process.env.GEMINI_LIVE_MODEL || 'auto',
  });
});

// Mint a Genie 4 live interaction + short-lived ephemeral auth token server-side
// so GEMINI_API_KEY is never exposed to browser clients.
app.post('/api/genie-session', async (_req, res) => {
  if (!GEMINI_API_KEY) {
    res.status(500).json({ error: 'Server is missing GEMINI_API_KEY.' });
    return;
  }

  const serverAi = new GoogleGenAI({
    apiKey: GEMINI_API_KEY,
    apiVersion: 'v1beta',
  });

  try {
    const interaction = await serverAi.interactions.create(
      {
        model: 'models/genie-4',
        api_version: 'v1beta',
      },
      { timeout_ms: 15_000 }
    );

    try {
      const tokenResp = await serverAi.interactions.authTokens.create(
        interaction.id,
        { api_version: 'v1beta' },
        { timeout_ms: 15_000 }
      );

      res.json({
        interactionId: interaction.id,
        authToken: tokenResp.auth_token,
      });
    } catch (tokenErr) {
      await serverAi.interactions
        .cancel(interaction.id, { api_version: 'v1beta' }, { timeout_ms: 10_000 })
        .catch(() => {});
      throw tokenErr;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to create Genie 4 session.';
    console.warn('[POST /api/genie-session] failed:', message);
    res.status(502).json({ error: message });
  }
});

// Best-effort server-side cancel when client aborts before completing WebRTC setup
app.post('/api/genie-cancel', async (req, res) => {
  const interactionId =
    typeof req.body?.interactionId === 'string' ? req.body.interactionId.trim() : '';
  if (!GEMINI_API_KEY || !interactionId) {
    res.status(204).end();
    return;
  }
  const serverAi = new GoogleGenAI({
    apiKey: GEMINI_API_KEY,
    apiVersion: 'v1beta',
  });
  await serverAi.interactions
    .cancel(interactionId, { api_version: 'v1beta' }, { timeout_ms: 10_000 })
    .catch(() => {});
  res.status(204).end();
});

// Serve static frontend build in production
const rootDir = process.cwd();
const clientDistDir = path.join(rootDir, 'dist/client');
const publicDir = path.join(rootDir, 'public');

if (fs.existsSync(clientDistDir)) {
  app.use(express.static(clientDistDir));
}
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
}

// Single-page app fallback
app.get('*', (_req, res) => {
  const indexHtml = path.join(clientDistDir, 'index.html');
  if (fs.existsSync(indexHtml)) {
    res.sendFile(indexHtml);
  } else {
    res.status(404).send('Client build not found. Run npm run build first.');
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/live' });

wss.on('connection', (ws: WebSocket) => {
  let activeBridge: LiveSessionBridge | null = null;

  const sendToClient = (msg: ServerMessage) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  ws.on('message', async (raw) => {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw.toString()) as ClientMessage;
    } catch {
      sendToClient({ type: 'error', message: 'Invalid JSON message.' });
      return;
    }

    if (msg.type === 'start_session') {
      // Invalidate and close any previous session immediately
      if (activeBridge) {
        activeBridge.close('replaced_by_new_session');
        activeBridge = null;
      }

      if (!GEMINI_API_KEY) {
        sendToClient({
          type: 'error',
          sessionId: msg.sessionId,
          message:
            'Server is missing GEMINI_API_KEY. Set GEMINI_API_KEY in the server environment or Cloud Run configuration.',
        });
        return;
      }

      const bridge = new LiveSessionBridge({
        apiKey: GEMINI_API_KEY,
        sessionId: msg.sessionId,
        mode: msg.mode,
        sendToClient,
      });
      activeBridge = bridge;

      await bridge.connect();
      return;
    }

    if (msg.type === 'stop_session') {
      if (activeBridge && activeBridge.sessionId === msg.sessionId) {
        activeBridge.close('user_stopped');
        activeBridge = null;
      }
      return;
    }

    // Ignore any message targeting an invalidated/old session ID
    if (!activeBridge || activeBridge.sessionId !== msg.sessionId) {
      return;
    }

    if (msg.type === 'audio_chunk') {
      activeBridge.sendAudioChunk(msg.data, msg.mimeType);
      return;
    }

    if (msg.type === 'text_input') {
      activeBridge.sendTypedLearnerMessage(msg.text);
      return;
    }
  });

  ws.on('close', () => {
    if (activeBridge) {
      activeBridge.close('ws_disconnected');
      activeBridge = null;
    }
  });

  ws.on('error', (err) => {
    console.error('[ws] client error:', err.message);
    if (activeBridge) {
      activeBridge.close('ws_error');
      activeBridge = null;
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Kopitiam Practice server listening on http://0.0.0.0:${PORT}`);
  if (!GEMINI_API_KEY) {
    console.warn('WARNING: GEMINI_API_KEY is not set. Live sessions will fail until configured.');
  }
});
