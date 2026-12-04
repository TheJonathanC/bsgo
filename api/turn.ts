import { checkRateLimit, jsonResponse } from './_store.js';

interface IceServerEntry {
  urls: string | string[];
  username?: string;
  credential?: string;
}

const DEFAULT_STUN_SERVERS: IceServerEntry[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
];

/**
 * GET /api/turn
 * Supports multiple zero-cost TURN backends (checked in order):
 * 1. Metered.ca Open Relay (NO credit card required):
 *    - METERED_TURN_URL (full URL e.g. https://<app>.metered.live/api/v1/turn/credentials?apiKey=<KEY>)
 *    - OR METERED_DOMAIN + METERED_API_KEY
 * 2. Cloudflare Realtime TURN:
 *    - CLOUDFLARE_TURN_KEY_ID (or TURN_KEY_ID) + CLOUDFLARE_TURN_API_TOKEN (or TURN_KEY_API_TOKEN)
 * 3. Custom JSON array:
 *    - ICE_SERVERS_JSON (JSON array of RTCIceServer objects)
 * Falls back cleanly to public Cloudflare + Google STUN if no TURN provider is configured.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const rl = await checkRateLimit(request, 'turn', 20, 600);
    if (!rl.allowed) return jsonResponse({ error: 'Rate limit exceeded.' }, 429);
  } catch {
    return jsonResponse({ iceServers: DEFAULT_STUN_SERVERS, turnEnabled: false, provider: 'stun-only' });
  }

  // 1. Metered.ca Open Relay (no credit card required!)
  const meteredUrl = buildMeteredUrl();
  if (meteredUrl) {
    try {
      const res = await fetch(meteredUrl);
      if (res.ok) {
        const data = (await res.json()) as IceServerEntry[] | { iceServers?: IceServerEntry[] };
        const extra = Array.isArray(data)
          ? data
          : Array.isArray(data?.iceServers)
            ? data.iceServers
            : [];
        if (extra.length > 0) {
          return jsonResponse({
            iceServers: [...DEFAULT_STUN_SERVERS, ...extra],
            turnEnabled: true,
            provider: 'metered',
          });
        }
      }
    } catch {
      // Fall through to next provider or STUN fallback
    }
  }

  // 2. Cloudflare Realtime TURN
  const keyId = process.env.CLOUDFLARE_TURN_KEY_ID || process.env.TURN_KEY_ID;
  const apiToken = process.env.CLOUDFLARE_TURN_API_TOKEN || process.env.TURN_KEY_API_TOKEN;
  if (keyId && apiToken) {
    try {
      const cfRes = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ttl: 7200 }),
        },
      );

      if (cfRes.ok) {
        const data = (await cfRes.json()) as { iceServers?: IceServerEntry | IceServerEntry[] };
        const extra = Array.isArray(data.iceServers)
          ? data.iceServers
          : data.iceServers
            ? [data.iceServers]
            : [];
        if (extra.length > 0) {
          return jsonResponse({
            iceServers: [...DEFAULT_STUN_SERVERS, ...extra],
            turnEnabled: true,
            provider: 'cloudflare',
          });
        }
      }
    } catch {
      // Fall through
    }
  }

  // 3. Static / Custom ICE_SERVERS_JSON
  const customJson = process.env.ICE_SERVERS_JSON;
  if (customJson) {
    try {
      const parsed = JSON.parse(customJson) as IceServerEntry | IceServerEntry[];
      const extra = Array.isArray(parsed) ? parsed : [parsed];
      if (extra.length > 0) {
        return jsonResponse({
          iceServers: [...DEFAULT_STUN_SERVERS, ...extra],
          turnEnabled: true,
          provider: 'custom',
        });
      }
    } catch {
      // Invalid JSON; fall through to STUN
    }
  }

  return jsonResponse({
    iceServers: DEFAULT_STUN_SERVERS,
    turnEnabled: false,
    provider: 'stun-only',
  });
}

function buildMeteredUrl(): string | null {
  const direct = process.env.METERED_TURN_URL?.trim();
  if (direct && direct.startsWith('https://')) {
    return direct;
  }

  const rawDomain = process.env.METERED_DOMAIN?.trim();
  const apiKey = process.env.METERED_API_KEY?.trim();
  if (!rawDomain || !apiKey) return null;

  const host = rawDomain
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
  const fullHost = host.includes('.') ? host : `${host}.metered.live`;
  return `https://${fullHost}/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}`;
}
