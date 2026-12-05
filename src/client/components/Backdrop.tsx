import { useEffect, useRef, useState } from 'react';
import { GoogleGenAI, type InteractionWebSocketConnection } from '@google/genai';

// Genie 4 cold start (interaction create + ephemeral token + WebSocket + first 720p frame)
// takes ~7–9s from Singapore, so allow 15s while displaying hawker-backdrop.png underneath.
const GENIE_LOAD_TIMEOUT_MS = 15000;
const HAWKER_SCENE_PROMPT =
  'First-person view standing at a lively Singapore hawker centre kopitiam drinks stall in warm morning sunlight. Stainless steel tea-pulling sock strainers, ceramic kopi cups on saucers, stacked condensed milk tins, tiled counters, ceiling fans spinning overhead, and gentle steam rising from a hot kettle. Audio: soft hawker centre ambience, ceramic cups clinking gently on saucers.';

interface GenieSessionResponse {
  interactionId?: string;
  authToken?: string;
  error?: string;
}

type BackdropMode = 'loading' | 'genie' | 'fallback';

function base64ToJpegBlob(base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: 'image/jpeg' });
}

/**
 * Independent <Backdrop> component.
 * Displays hawker-backdrop.png immediately and upgrades smoothly to a live Genie 4
 * hawker-centre stream over WebSocket (firewall/NAT/Firefox-safe, no WebRTC ICE issues).
 * Falls back cleanly to hawker-backdrop.png on timeout (15s), error, or session completion.
 * Contains ZERO ordering logic.
 */
export function Backdrop() {
  const [mode, setMode] = useState<BackdropMode>('loading');
  const [imageFailed, setImageFailed] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    let settled = false;
    let activeSession: InteractionWebSocketConnection | null = null;
    let mintedInteractionId: string | null = null;
    let renderingFrame = false;
    let pendingFrameBase64: string | null = null;
    const abortController = new AbortController();
    const t0 = performance.now();

    const cleanupSession = () => {
      if (activeSession) {
        const s = activeSession;
        activeSession = null;
        mintedInteractionId = null;
        void s.complete().catch(() => {});
      } else if (mintedInteractionId) {
        const id = mintedInteractionId;
        mintedInteractionId = null;
        void fetch('/api/genie-cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ interactionId: id }),
          keepalive: true,
        }).catch(() => {});
      }
    };

    const triggerFallback = (reason: string) => {
      if (cancelled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      abortController.abort();
      console.warn(`[Backdrop] Falling back to hawker-backdrop.png: ${reason}`);
      setMode('fallback');
      cleanupSession();
    };

    const markGenieReady = () => {
      if (settled || cancelled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      const elapsed = Math.round(performance.now() - t0);
      console.log(`[Backdrop] Genie 4 hawker-centre scene active (${elapsed}ms)`);
      setMode('genie');
    };

    const drawFrame = async (base64: string) => {
      if (cancelled) return;
      if (renderingFrame) {
        // Keep only the latest frame if decoding is behind so playback stays real-time.
        pendingFrameBase64 = base64;
        return;
      }
      renderingFrame = true;
      let current: string | null = base64;
      try {
        while (current && !cancelled) {
          const blob = base64ToJpegBlob(current);
          current = null;
          const bitmap = await createImageBitmap(blob);
          const canvas = canvasRef.current;
          if (canvas && !cancelled) {
            if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
              canvas.width = bitmap.width;
              canvas.height = bitmap.height;
            }
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(bitmap, 0, 0);
              markGenieReady();
            }
          }
          bitmap.close();

          if (pendingFrameBase64) {
            current = pendingFrameBase64;
            pendingFrameBase64 = null;
          }
        }
      } catch {
        // Ignore individual corrupt frame decode errors
      } finally {
        renderingFrame = false;
      }
    };

    const timeoutId = window.setTimeout(() => {
      triggerFallback(`Genie hawker-centre scene did not load within ${GENIE_LOAD_TIMEOUT_MS}ms`);
    }, GENIE_LOAD_TIMEOUT_MS);

    const loadGenieScene = async () => {
      try {
        const res = await fetch('/api/genie-session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: abortController.signal,
        });

        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
          triggerFallback(`Genie session endpoint unavailable (HTTP ${res.status})`);
          return;
        }

        const data = (await res.json()) as GenieSessionResponse;
        if (!res.ok || !data.interactionId || !data.authToken) {
          triggerFallback(data.error || `Genie session creation failed (HTTP ${res.status})`);
          return;
        }

        mintedInteractionId = data.interactionId;
        console.log(`[Backdrop] Genie session minted (${Math.round(performance.now() - t0)}ms)`);

        if (cancelled || settled) {
          cleanupSession();
          return;
        }

        const clientAi = new GoogleGenAI({
          apiKey: data.authToken,
          apiVersion: 'v1beta',
        });

        // Use WebSocket transport (works across strict firewalls, NAT, and Firefox without WebRTC ICE failures).
        const session = await clientAi.interactions.connect(
          data.interactionId,
          { transport: 'websocket', api_version: 'v1beta' },
          { timeout_ms: GENIE_LOAD_TIMEOUT_MS }
        );

        if (cancelled || settled) {
          void session.complete().catch(() => {});
          mintedInteractionId = null;
          return;
        }

        activeSession = session;
        console.log(`[Backdrop] Genie WebSocket connected (${Math.round(performance.now() - t0)}ms)`);

        // Consume video frames and lifecycle events in background.
        void (async () => {
          try {
            for await (const event of session.receive()) {
              if (cancelled) break;
              if (event.event_type === 'step.delta') {
                const delta = (event as { delta?: { type?: string; data?: string } }).delta;
                if (delta?.type === 'video' && delta.data) {
                  void drawFrame(delta.data);
                }
              } else if (event.event_type === 'error') {
                triggerFallback(`Genie stream error: ${JSON.stringify(event.error ?? 'unknown')}`);
                break;
              } else if (event.event_type === 'interaction.completed') {
                if (!cancelled) {
                  activeSession = null;
                  mintedInteractionId = null;
                  setMode('fallback');
                }
                break;
              }
            }
          } catch (err) {
            if (!cancelled) {
              triggerFallback(err instanceof Error ? err.message : 'Genie stream closed');
            }
          }
        })();

        // Mandatory initial world_setup event for the generic hawker-centre scene.
        await session.send({
          event_type: 'world_setup',
          world_prompt: { text: HAWKER_SCENE_PROMPT },
        });
        console.log(`[Backdrop] Genie world_setup sent (${Math.round(performance.now() - t0)}ms)`);
      } catch (err) {
        if (!cancelled) {
          triggerFallback(err instanceof Error ? err.message : 'Failed to initialize Genie scene');
        }
      }
    };

    const handleBeforeUnload = () => {
      cleanupSession();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    void loadGenieScene();

    return () => {
      cancelled = true;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.clearTimeout(timeoutId);
      abortController.abort();
      cleanupSession();
    };
  }, []);

  return (
    <section className="backdrop" aria-label="Mei Ling Market Kopitiam Stall">
      {!imageFailed && (
        <img
          src="/hawker-backdrop.png"
          alt="Mei Ling Market Singapore kopitiam drinks stall"
          className="backdrop-image"
          onError={() => setImageFailed(true)}
        />
      )}
      <canvas
        ref={canvasRef}
        className="backdrop-image"
        style={{
          position: 'absolute',
          inset: 0,
          opacity: mode === 'genie' ? 1 : 0,
          transition: 'opacity 0.5s ease',
          pointerEvents: 'none',
        }}
      />
      <div className="backdrop-overlay">
        <div className="backdrop-title-group">
          <span className="backdrop-badge">Mei Ling Market · Singapore</span>
          <h1 className="backdrop-title">Kopitiam Practice</h1>
          <p className="backdrop-subtitle">
            Order your kopi or teh by voice — Uncle will teach you how to say it like a local.
          </p>
        </div>
      </div>
    </section>
  );
}
