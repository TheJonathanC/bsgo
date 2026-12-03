import { describe, expect, it } from 'vitest';
import { DELETE as deleteRoom, POST as createRoom, PUT as refreshRoom } from './room';
import { POST as joinRoom } from './join';
import { GET as pollSignal, POST as postSignal } from './signal';
import { GET as getTurn } from './turn';

function jsonReq(url: string, method: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '203.0.113.42',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe('api/ Vercel signaling endpoints (room, join, signal, turn)', () => {
  it('runs full Room Create -> Join -> Offer -> Poll Offers -> Answer -> Poll Answer -> Lock -> Delete lifecycle', async () => {
    // 1) Host creates room
    const createRes = await createRoom(
      jsonReq('https://bsgo.vercel.app/api/room', 'POST', {
        hostName: 'Jonathan',
        mapId: 'tactical',
      }),
    );
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as {
      code: string;
      hostSecret: string;
      mapId: string;
      maxPlayers: number;
    };
    expect(created.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(created.hostSecret.length).toBeGreaterThan(16);
    expect(created.mapId).toBe('tactical');

    // 2) Joiner requests single-use join ticket
    const joinRes = await joinRoom(
      jsonReq('https://bsgo.vercel.app/api/join', 'POST', {
        code: created.code.toLowerCase(),
        playerName: 'FriendBean',
      }),
    );
    expect(joinRes.status).toBe(200);
    const joined = (await joinRes.json()) as {
      code: string;
      joinTicket: string;
      peerId: string;
      hostName: string;
    };
    expect(joined.code).toBe(created.code);
    expect(joined.hostName).toBe('Jonathan');

    // 3) Joiner posts non-trickle WebRTC SDP offer
    const fakeOfferSdp = 'v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';
    const postOfferRes = await postSignal(
      jsonReq('https://bsgo.vercel.app/api/signal', 'POST', {
        kind: 'offer',
        joinTicket: joined.joinTicket,
        sdp: fakeOfferSdp,
      }),
    );
    expect(postOfferRes.status).toBe(200);

    // 4) Host polls pending offers (atomic drain)
    const pollOffersRes = await pollSignal(
      new Request(
        `https://bsgo.vercel.app/api/signal?room=${created.code}&secret=${created.hostSecret}`,
      ),
    );
    expect(pollOffersRes.status).toBe(200);
    const { offers } = (await pollOffersRes.json()) as {
      offers: Array<{ peerId: string; playerName: string; sdp: string }>;
    };
    expect(offers.length).toBe(1);
    expect(offers[0]!.peerId).toBe(joined.peerId);
    expect(offers[0]!.sdp).toBe(fakeOfferSdp);

    // Second poll immediately returns empty (atomic drain!)
    const pollOffersRes2 = await pollSignal(
      new Request(
        `https://bsgo.vercel.app/api/signal?room=${created.code}&secret=${created.hostSecret}`,
      ),
    );
    const drained = (await pollOffersRes2.json()) as { offers: unknown[] };
    expect(drained.offers.length).toBe(0);

    // 5) Host posts WebRTC SDP answer
    const fakeAnswerSdp = 'v=0\r\no=- 67890 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';
    const postAnsRes = await postSignal(
      jsonReq('https://bsgo.vercel.app/api/signal', 'POST', {
        kind: 'answer',
        code: created.code,
        hostSecret: created.hostSecret,
        peerId: joined.peerId,
        sdp: fakeAnswerSdp,
      }),
    );
    expect(postAnsRes.status).toBe(200);

    // 6) Joiner polls answer (consumed + ticket deleted)
    const pollAnsRes = await pollSignal(
      new Request(
        `https://bsgo.vercel.app/api/signal?room=${created.code}&ticket=${joined.joinTicket}`,
      ),
    );
    expect(pollAnsRes.status).toBe(200);
    const ansBody = (await pollAnsRes.json()) as { answer: string | null };
    expect(ansBody.answer).toBe(fakeAnswerSdp);

    // Reusing consumed ticket is rejected (403)
    const reuseRes = await pollSignal(
      new Request(
        `https://bsgo.vercel.app/api/signal?room=${created.code}&ticket=${joined.joinTicket}`,
      ),
    );
    expect(reuseRes.status).toBe(403);

    // 7) Host locks room -> new join rejected with 403
    const lockRes = await refreshRoom(
      jsonReq('https://bsgo.vercel.app/api/room', 'PUT', {
        code: created.code,
        hostSecret: created.hostSecret,
        locked: true,
      }),
    );
    expect(lockRes.status).toBe(200);

    const lockedJoinRes = await joinRoom(
      jsonReq('https://bsgo.vercel.app/api/join', 'POST', {
        code: created.code,
        playerName: 'LateBean',
      }),
    );
    expect(lockedJoinRes.status).toBe(403);

    // 8) Host deletes room -> join returns 404
    const delRes = await deleteRoom(
      new Request(
        `https://bsgo.vercel.app/api/room?code=${created.code}&secret=${created.hostSecret}`,
        { method: 'DELETE' },
      ),
    );
    expect(delRes.status).toBe(200);

    const afterDelJoin = await joinRoom(
      jsonReq('https://bsgo.vercel.app/api/join', 'POST', {
        code: created.code,
        playerName: 'GhostBean',
      }),
    );
    expect(afterDelJoin.status).toBe(404);
  });

  it('returns Cloudflare STUN ICE servers cleanly from GET /api/turn', async () => {
    const res = await getTurn(new Request('https://bsgo.vercel.app/api/turn'));
    expect(res.status).toBe(200);
    const data = (await res.json()) as { iceServers: Array<{ urls: string }> };
    expect(data.iceServers.some((s) => String(s.urls).includes('stun.cloudflare.com'))).toBe(true);
  });
});
