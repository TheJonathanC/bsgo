import crypto from 'node:crypto';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 chars, no 0/O/1/I/L

export interface StoredRoom {
  code: string;
  hostSecret: string;
  hostName: string;
  mapId: 'tactical' | 'seeded' | 'gym';
  maxPlayers: number;
  locked: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface StoredTicket {
  ticket: string;
  roomCode: string;
  peerId: string;
  playerName: string;
  createdAt: number;
}

export interface PendingOffer {
  peerId: string;
  playerName: string;
  sdp: string;
  createdAt: number;
}

// ============================================================================
// In-memory TTL fallback (used automatically in local dev or before Upstash is wired)
// ============================================================================
interface MemEntry {
  value: string;
  expiresAt: number;
}

const g = globalThis as unknown as {
  __bsgoMemStore?: Map<string, MemEntry>;
  __bsgoMemLists?: Map<string, { items: string[]; expiresAt: number }>;
};

const memStore = (g.__bsgoMemStore ??= new Map<string, MemEntry>());
const memLists = (g.__bsgoMemLists ??= new Map<string, { items: string[]; expiresAt: number }>());

function getUpstashConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (url && token) return { url: url.replace(/\/$/, ''), token };
  return null;
}

export function getStorageMode(): 'redis' | 'memory' {
  return getUpstashConfig() ? 'redis' : 'memory';
}

async function redisCmd<T = unknown>(command: Array<string | number>): Promise<T> {
  const cfg = getUpstashConfig();
  if (!cfg) throw new Error('Upstash Redis not configured');
  const res = await fetch(cfg.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Upstash Redis error ${res.status}: ${detail.slice(0, 140)}`);
  }
  const data = (await res.json()) as { result?: T; error?: string };
  if (data.error) throw new Error(`Upstash Redis command error: ${data.error}`);
  return data.result as T;
}

export async function kvGet(key: string): Promise<string | null> {
  if (getUpstashConfig()) {
    const val = await redisCmd<string | null>(['GET', key]);
    return val ?? null;
  }
  const entry = memStore.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memStore.delete(key);
    return null;
  }
  return entry.value;
}

export async function kvSetEx(key: string, ttlSec: number, value: string): Promise<void> {
  if (getUpstashConfig()) {
    await redisCmd(['SET', key, value, 'EX', Math.max(1, Math.floor(ttlSec))]);
    return;
  }
  memStore.set(key, { value, expiresAt: Date.now() + ttlSec * 1000 });
}

export async function kvDel(key: string): Promise<void> {
  if (getUpstashConfig()) {
    await redisCmd(['DEL', key]);
    return;
  }
  memStore.delete(key);
  memLists.delete(key);
}

export async function kvIncrWithTtl(key: string, ttlSec: number): Promise<number> {
  if (getUpstashConfig()) {
    const count = await redisCmd<number>(['INCR', key]);
    if (count === 1) {
      await redisCmd(['EXPIRE', key, Math.max(1, Math.floor(ttlSec))]);
    }
    return count;
  }
  const now = Date.now();
  const entry = memStore.get(key);
  if (!entry || now > entry.expiresAt) {
    memStore.set(key, { value: '1', expiresAt: now + ttlSec * 1000 });
    return 1;
  }
  const next = (Number(entry.value) || 0) + 1;
  entry.value = String(next);
  return next;
}

export async function kvListPush(key: string, value: string, ttlSec: number): Promise<void> {
  if (getUpstashConfig()) {
    await redisCmd(['RPUSH', key, value]);
    await redisCmd(['EXPIRE', key, Math.max(1, Math.floor(ttlSec))]);
    return;
  }
  const now = Date.now();
  const existing = memLists.get(key);
  if (!existing || now > existing.expiresAt) {
    memLists.set(key, { items: [value], expiresAt: now + ttlSec * 1000 });
  } else {
    existing.items.push(value);
    existing.expiresAt = now + ttlSec * 1000;
  }
}

export async function kvListDrain(key: string): Promise<string[]> {
  if (getUpstashConfig()) {
    const items = await redisCmd<string[]>(['LRANGE', key, 0, -1]);
    if (items && items.length > 0) {
      await redisCmd(['DEL', key]);
    }
    return items ?? [];
  }
  const existing = memLists.get(key);
  if (!existing) return [];
  memLists.delete(key);
  if (Date.now() > existing.expiresAt) return [];
  return existing.items;
}

export function generateRoomCode(): string {
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return out;
}

export function generateSecret(bytesLen = 16): string {
  return crypto.randomBytes(bytesLen).toString('hex');
}

export function normalizeRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}

export function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Player';
  const cleaned = raw.replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, 16);
  return cleaned.length >= 2 ? cleaned : 'Player';
}

export function getClientIpHash(request: Request): string {
  const fwd = request.headers.get('x-forwarded-for') ?? request.headers.get('x-real-ip') ?? 'local';
  const ip = fwd.split(',')[0]?.trim() || 'local';
  const salt = process.env.BSGO_RATE_SALT ?? 'bsgo-v1-salt';
  return crypto.createHash('sha256').update(`${salt}:${ip}`).digest('hex').slice(0, 16);
}

/**
 * Per-IP rate limiter + global daily budget protection (protects Vercel/Upstash free tiers).
 */
export async function checkRateLimit(
  request: Request,
  bucket: string,
  limit: number,
  windowSec: number,
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  const ipHash = getClientIpHash(request);
  const windowBucket = Math.floor(Date.now() / 1000 / windowSec);
  const key = `rl:${bucket}:${ipHash}:${windowBucket}`;
  const count = await kvIncrWithTtl(key, windowSec + 2);
  if (count > limit) {
    return { allowed: false, retryAfterSec: windowSec };
  }

  // Global daily budget guard (30,000 invocations/day protects Vercel Hobby 1M/mo ceiling)
  const dayKey = `budget:${new Date().toISOString().slice(0, 10)}`;
  const daily = await kvIncrWithTtl(dayKey, 86400);
  if (daily > 30000) {
    return { allowed: false, retryAfterSec: 300 };
  }

  return { allowed: true, retryAfterSec: 0 };
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
