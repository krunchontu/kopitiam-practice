import 'dotenv/config';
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
