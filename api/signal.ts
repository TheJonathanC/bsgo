import {
  PendingOffer,
  StoredRoom,
  StoredTicket,
  checkRateLimit,
  jsonResponse,
  kvDel,
  kvGet,
  kvListDrain,
  kvListPush,
  kvSetEx,
  normalizeRoomCode,
} from './_store.js';

const MAX_SDP_BYTES = 16384;
const SIGNAL_TTL_SEC = 75;

/**
 * POST /api/signal
 * - Joiner posts WebRTC offer using `joinTicket`
 * - Host posts WebRTC answer targeting `peerId` using `hostSecret`
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const rl = await checkRateLimit(request, 'signal_post', 40, 60);
    if (!rl.allowed) return jsonResponse({ error: 'Rate limit exceeded.' }, 429);

    const rawText = await request.text();
    if (rawText.length > MAX_SDP_BYTES) {
      return jsonResponse({ error: 'Signaling payload too large.' }, 413);
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'Invalid JSON.' }, 400);
    }

    const kind = body.kind === 'answer' ? 'answer' : 'offer';
    const sdp = typeof body.sdp === 'string' ? body.sdp : '';
    if (!sdp || sdp.length < 20) {
      return jsonResponse({ error: 'Missing or invalid SDP.' }, 400);
    }

    if (kind === 'offer') {
      const joinTicket = String(body.joinTicket ?? '');
      if (!joinTicket) return jsonResponse({ error: 'Missing joinTicket.' }, 400);

      const rawTicket = await kvGet(`ticket:${joinTicket}`);
      if (!rawTicket) return jsonResponse({ error: 'Join ticket expired or invalid.' }, 403);
      const ticket = JSON.parse(rawTicket) as StoredTicket;

      const offer: PendingOffer = {
        peerId: ticket.peerId,
        playerName: ticket.playerName,
        sdp,
        createdAt: Date.now(),
      };

      await kvListPush(`offers:${ticket.roomCode}`, JSON.stringify(offer), SIGNAL_TTL_SEC);
      return jsonResponse({ ok: true, peerId: ticket.peerId });
    }

    // Host posting answer for a specific joining peer
    const code = normalizeRoomCode(String(body.code ?? ''));
    const hostSecret = String(body.hostSecret ?? '');
    const peerId = String(body.peerId ?? '');
    if (code.length !== 6 || !hostSecret || !peerId) {
      return jsonResponse({ error: 'Missing code, hostSecret, or peerId.' }, 400);
    }

    const rawRoom = await kvGet(`room:${code}`);
    if (!rawRoom) return jsonResponse({ error: 'Room not found.' }, 404);
    const room = JSON.parse(rawRoom) as StoredRoom;
    if (room.hostSecret !== hostSecret) {
      return jsonResponse({ error: 'Invalid hostSecret.' }, 403);
    }

    await kvSetEx(`answer:${code}:${peerId}`, SIGNAL_TTL_SEC, sdp);
    return jsonResponse({ ok: true });
  } catch (err) {
    console.error('[api/signal POST]', err);
    return jsonResponse(
      { error: `Signal post failed: ${err instanceof Error ? err.message : String(err)}` },
      500,
    );
  }
}

/**
 * GET /api/signal
 * - Host polls offers: `?room=CODE&secret=HOST_SECRET`
 * - Joiner polls answer: `?room=CODE&ticket=JOIN_TICKET`
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const rl = await checkRateLimit(request, 'signal_get', 120, 60);
    if (!rl.allowed) return jsonResponse({ error: 'Rate limit exceeded.' }, 429);

    const url = new URL(request.url);
    const code = normalizeRoomCode(url.searchParams.get('room') ?? '');
    const secret = url.searchParams.get('secret');
    const ticketParam = url.searchParams.get('ticket');

    if (code.length !== 6) {
      return jsonResponse({ error: 'Invalid room code.' }, 400);
    }

    if (secret) {
      const rawRoom = await kvGet(`room:${code}`);
      if (!rawRoom) return jsonResponse({ error: 'Room not found.' }, 404);
      const room = JSON.parse(rawRoom) as StoredRoom;
      if (room.hostSecret !== secret) {
        return jsonResponse({ error: 'Invalid host secret.' }, 403);
      }
      const rawOffers = await kvListDrain(`offers:${code}`);
      const offers: PendingOffer[] = [];
      for (const item of rawOffers) {
        try {
          offers.push(JSON.parse(item) as PendingOffer);
        } catch {
          // ignore malformed item
        }
      }
      return jsonResponse({ offers });
    }

    if (ticketParam) {
      const rawTicket = await kvGet(`ticket:${ticketParam}`);
      if (!rawTicket) return jsonResponse({ error: 'Join ticket expired.' }, 403);
      const ticket = JSON.parse(rawTicket) as StoredTicket;
      if (ticket.roomCode !== code) {
        return jsonResponse({ error: 'Ticket room mismatch.' }, 403);
      }

      const answerKey = `answer:${code}:${ticket.peerId}`;
      const sdp = await kvGet(answerKey);
      if (sdp) {
        // Consume answer & ticket once delivered
        await kvDel(answerKey);
        await kvDel(`ticket:${ticketParam}`);
        return jsonResponse({ answer: sdp });
      }
      return jsonResponse({ answer: null });
    }

    return jsonResponse({ error: 'Missing secret or ticket.' }, 400);
  } catch (err) {
    console.error('[api/signal GET]', err);
    return jsonResponse(
      { error: `Signal poll failed: ${err instanceof Error ? err.message : String(err)}` },
      500,
    );
  }
}
