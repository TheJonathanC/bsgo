import {
  StoredRoom,
  StoredTicket,
  checkRateLimit,
  generateSecret,
  jsonResponse,
  kvGet,
  kvSetEx,
  normalizeRoomCode,
  sanitizeName,
} from './_store.js';

const TICKET_TTL_SEC = 90;

export async function POST(request: Request): Promise<Response> {
  try {
    const rl = await checkRateLimit(request, 'room_join', 20, 60);
    if (!rl.allowed) {
      return jsonResponse({ error: 'Too many join attempts. Wait a moment.' }, 429);
    }

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'Invalid JSON body.' }, 400);
    }

    const code = normalizeRoomCode(String(body.code ?? ''));
    const playerName = sanitizeName(body.playerName);
    if (code.length !== 6) {
      return jsonResponse({ error: 'Room code must be 6 characters.' }, 400);
    }

    const raw = await kvGet(`room:${code}`);
    if (!raw) {
      return jsonResponse({ error: `Room "${code}" not found or expired.` }, 404);
    }

    const room = JSON.parse(raw) as StoredRoom;
    if (room.locked) {
      return jsonResponse({ error: 'Room is locked by host.' }, 403);
    }

    const ticket = generateSecret(16);
    const peerId = `p_${generateSecret(6)}`;
    const stored: StoredTicket = {
      ticket,
      roomCode: code,
      peerId,
      playerName,
      createdAt: Date.now(),
    };

    await kvSetEx(`ticket:${ticket}`, TICKET_TTL_SEC, JSON.stringify(stored));

    return jsonResponse({
      code: room.code,
      mapId: room.mapId,
      hostName: room.hostName,
      joinTicket: ticket,
      peerId,
    });
  } catch (err) {
    console.error('[api/join POST]', err);
    return jsonResponse(
      { error: `Room join failed: ${err instanceof Error ? err.message : String(err)}` },
      500,
    );
  }
}
