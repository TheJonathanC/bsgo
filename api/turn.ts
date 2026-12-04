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
 * Returns Cloudflare STUN plus short-lived Cloudflare Realtime TURN credentials
 * when CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_API_TOKEN are configured.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const rl = await checkRateLimit(request, 'turn', 15, 600);
    if (!rl.allowed) return jsonResponse({ error: 'Rate limit exceeded.' }, 429);
  } catch {
    return jsonResponse({ iceServers: DEFAULT_STUN_SERVERS, turnEnabled: false });
  }

  const keyId = process.env.CLOUDFLARE_TURN_KEY_ID || process.env.TURN_KEY_ID;
  const apiToken = process.env.CLOUDFLARE_TURN_API_TOKEN || process.env.TURN_KEY_API_TOKEN;

  if (!keyId || !apiToken) {
    return jsonResponse({ iceServers: DEFAULT_STUN_SERVERS, turnEnabled: false });
  }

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

    if (!cfRes.ok) {
      return jsonResponse({ iceServers: DEFAULT_STUN_SERVERS, turnEnabled: false });
    }

    const data = (await cfRes.json()) as { iceServers?: IceServerEntry | IceServerEntry[] };
    const extra = Array.isArray(data.iceServers)
      ? data.iceServers
      : data.iceServers
        ? [data.iceServers]
        : [];

    return jsonResponse({
      iceServers: [...DEFAULT_STUN_SERVERS, ...extra],
      turnEnabled: extra.length > 0,
    });
  } catch {
    return jsonResponse({ iceServers: DEFAULT_STUN_SERVERS, turnEnabled: false });
  }
}
