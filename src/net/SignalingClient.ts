import { NetMapId } from './protocol';

export interface CreateRoomResponse {
  code: string;
  hostSecret: string;
  mapId: NetMapId;
  maxPlayers: number;
  storage: 'redis' | 'memory';
}

export interface JoinRoomResponse {
  code: string;
  mapId: NetMapId;
  hostName: string;
  joinTicket: string;
  peerId: string;
}

export interface PendingOfferEntry {
  peerId: string;
  playerName: string;
  sdp: string;
  createdAt: number;
}

export interface TurnResponse {
  iceServers: RTCIceServer[];
  turnEnabled: boolean;
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Signaling HTTP ${res.status}: ${text.slice(0, 120)}`);
  }
  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data && 'error' in data
        ? String((data as { error: unknown }).error)
        : `Signaling HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return data as T;
}

export class SignalingClient {
  async createRoom(hostName: string, mapId: NetMapId, maxPlayers = 10): Promise<CreateRoomResponse> {
    const res = await fetch('/api/room', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostName, mapId, maxPlayers }),
    });
    return parseJsonOrThrow<CreateRoomResponse>(res);
  }

  async refreshRoom(code: string, hostSecret: string, mapId?: NetMapId, locked?: boolean): Promise<void> {
    const res = await fetch('/api/room', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, hostSecret, mapId, locked }),
    });
    await parseJsonOrThrow<{ ok: boolean }>(res);
  }

  async closeRoom(code: string, hostSecret: string): Promise<void> {
    try {
      await fetch(
        `/api/room?code=${encodeURIComponent(code)}&secret=${encodeURIComponent(hostSecret)}`,
        { method: 'DELETE', keepalive: true },
      );
    } catch {
      // Ignore cleanup network errors on page unload
    }
  }

  async joinRoom(code: string, playerName: string): Promise<JoinRoomResponse> {
    const res = await fetch('/api/join', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, playerName }),
    });
    return parseJsonOrThrow<JoinRoomResponse>(res);
  }

  async postOffer(joinTicket: string, sdp: string): Promise<void> {
    const res = await fetch('/api/signal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'offer', joinTicket, sdp }),
    });
    await parseJsonOrThrow<{ ok: boolean }>(res);
  }

  async postAnswer(code: string, hostSecret: string, peerId: string, sdp: string): Promise<void> {
    const res = await fetch('/api/signal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'answer', code, hostSecret, peerId, sdp }),
    });
    await parseJsonOrThrow<{ ok: boolean }>(res);
  }

  async pollOffers(code: string, hostSecret: string): Promise<PendingOfferEntry[]> {
    const res = await fetch(
      `/api/signal?room=${encodeURIComponent(code)}&secret=${encodeURIComponent(hostSecret)}`,
    );
    const data = await parseJsonOrThrow<{ offers: PendingOfferEntry[] }>(res);
    return data.offers ?? [];
  }

  async pollAnswer(code: string, joinTicket: string): Promise<string | null> {
    const res = await fetch(
      `/api/signal?room=${encodeURIComponent(code)}&ticket=${encodeURIComponent(joinTicket)}`,
    );
    const data = await parseJsonOrThrow<{ answer: string | null }>(res);
    return data.answer ?? null;
  }

  async getIceServers(): Promise<RTCIceServer[]> {
    try {
      const res = await fetch('/api/turn');
      const data = await parseJsonOrThrow<TurnResponse>(res);
      if (data.iceServers && data.iceServers.length > 0) return data.iceServers;
    } catch {
      // Fallback to public Cloudflare STUN
    }
    return [
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun.l.google.com:19302' },
    ];
  }
}
