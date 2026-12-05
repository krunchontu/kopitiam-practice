export type SessionStatus = 'disconnected' | 'connecting' | 'active';

export interface ConfirmedOrderPayload {
  canonical: string;
  description: string;
}

export interface ToolResultEvent {
  tool: 'set_teaching_target' | 'confirm_order';
  requestedOrder: string;
  accepted: boolean;
  order?: string;
  reason?: string;
}

/** Client -> Server WebSocket messages */
export type ClientMessage =
  | { type: 'start_session'; sessionId: string; mode: 'voice' | 'text' }
  | { type: 'audio_chunk'; sessionId: string; data: string; mimeType?: string }
  | { type: 'text_input'; sessionId: string; text: string }
  | { type: 'stop_session'; sessionId: string };

/** Server -> Client WebSocket messages */
export type ServerMessage =
  | { type: 'session_ready'; sessionId: string; model: string }
  | { type: 'session_closed'; sessionId: string; reason?: string }
  | { type: 'audio_out'; sessionId: string; data: string; mimeType: string }
  | {
      type: 'transcript';
      sessionId: string;
      speaker: 'you' | 'uncle';
      text: string;
      turnId: number;
      final: boolean;
    }
  | { type: 'turn_complete'; sessionId: string; turnId: number }
  | { type: 'interrupted'; sessionId: string }
  | { type: 'teaching_target'; sessionId: string; order: string | null }
  | { type: 'order_confirmed'; sessionId: string; order: ConfirmedOrderPayload }
  | { type: 'tool_event'; sessionId: string; event: ToolResultEvent }
  | { type: 'error'; sessionId?: string; message: string };
