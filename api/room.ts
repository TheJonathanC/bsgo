import {
  StoredRoom,
  checkRateLimit,
  generateRoomCode,
  generateSecret,
  getStorageMode,
  jsonResponse,
  kvDel,
  kvGet,
  kvSetEx,
  normalizeRoomCode,
  sanitizeName,
} from './_store.js';

const ROOM_TTL_SEC = 7200; // 2 hours, refreshed by host every 60s

export async function POST(request: Request): Promise<Response> {
  try {
    const rl = await checkRateLimit(request, 'room_create', 10, 600);
    if (!rl.allowed) {
      return jsonResponse({ error: 'Rate limit exceeded. Try again shortly.' }, 429);
    }

    let body: Record<string, unknown> = {};
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      // Allow empty JSON body
    }

    const hostName = sanitizeName(body.hostName);
    const mapId = body.mapId === 'gym' ? 'gym' : body.mapId === 'seeded' ? 'seeded' : 'tactical';
    const maxPlayers = Math.min(10, Math.max(2, Number(body.maxPlayers) || 10));

    // Generate unique 6-char room code
    let code = generateRoomCode();
    for (let i = 0; i < 6; i++) {
      const existing = await kvGet(`room:${code}`);
      if (!existing) break;
      code = generateRoomCode();
    }

    const hostSecret = generateSecret(16);
    const now = Date.now();
    const room: StoredRoom = {
      code,
      hostSecret,
      hostName,
      mapId,
      maxPlayers,
      locked: false,
      createdAt: now,
      updatedAt: now,
    };

    await kvSetEx(`room:${code}`, ROOM_TTL_SEC, JSON.stringify(room));

    return jsonResponse({
      code,
      hostSecret,
      mapId,
      maxPlayers,
      storage: getStorageMode(),
    });
  } catch (err) {
    console.error('[api/room POST]', err);
    return jsonResponse(
      { error: `Room create failed: ${err instanceof Error ? err.message : String(err)}` },
      500,
    );
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const rl = await checkRateLimit(request, 'room_hb', 30, 60);
    if (!rl.allowed) return jsonResponse({ error: 'Rate limit exceeded.' }, 429);

    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'Invalid JSON body.' }, 400);
    }

    const code = normalizeRoomCode(String(body.code ?? ''));
    const hostSecret = String(body.hostSecret ?? '');
    if (code.length !== 6 || !hostSecret) {
      return jsonResponse({ error: 'Missing room code or host secret.' }, 400);
    }

    const raw = await kvGet(`room:${code}`);
    if (!raw) return jsonResponse({ error: 'Room not found or expired.' }, 404);

    const room = JSON.parse(raw) as StoredRoom;
    if (room.hostSecret !== hostSecret) {
      return jsonResponse({ error: 'Invalid host secret.' }, 403);
    }

    if (typeof body.locked === 'boolean') room.locked = body.locked;
    if (body.mapId === 'tactical' || body.mapId === 'seeded' || body.mapId === 'gym') room.mapId = body.mapId;
    room.updatedAt = Date.now();

    await kvSetEx(`room:${code}`, ROOM_TTL_SEC, JSON.stringify(room));
    return jsonResponse({ ok: true, code: room.code, locked: room.locked });
  } catch (err) {
    console.error('[api/room PUT]', err);
    return jsonResponse(
      { error: `Room update failed: ${err instanceof Error ? err.message : String(err)}` },
      500,
    );
  }
}

export async function DELETE(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const code = normalizeRoomCode(url.searchParams.get('code') ?? '');
    const hostSecret = url.searchParams.get('secret') ?? '';

    if (code.length !== 6 || !hostSecret) {
      return jsonResponse({ error: 'Missing code or secret.' }, 400);
    }

    const raw = await kvGet(`room:${code}`);
    if (!raw) return jsonResponse({ ok: true });

    const room = JSON.parse(raw) as StoredRoom;
    if (room.hostSecret !== hostSecret) {
      return jsonResponse({ error: 'Invalid host secret.' }, 403);
    }

    await kvDel(`room:${code}`);
    await kvDel(`offers:${code}`);
    return jsonResponse({ ok: true });
  } catch (err) {
    console.error('[api/room DELETE]', err);
    return jsonResponse(
      { error: `Room close failed: ${err instanceof Error ? err.message : String(err)}` },
      500,
    );
  }
}
