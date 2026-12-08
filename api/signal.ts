/**
 * Vercel serverless function: the only backend the peer-to-peer build needs.
 * Short request/response only — no persistent sockets, so none of the
 * WebSocket instance-pinning or duration limits apply.
 *
 * Backed by Vercel KV / Upstash when KV_REST_API_URL and KV_REST_API_TOKEN
 * are set. Without them it falls back to process memory, which only works
 * while every request happens to hit the same instance — fine for local dev,
 * not for production.
 */
import { handleSignal, kvFromEnv, memoryKV, type KV, type SignalRequest } from '../shared/signal.js';

type Req = { method?: string; body?: unknown; headers: Record<string, string | string[] | undefined> };
type Res = {
  status(code: number): Res;
  json(body: unknown): void;
  setHeader(k: string, v: string): void;
  end(): void;
};

let kv: KV | null = null;
let kvSource = 'process memory (not shared between instances)';
function store(): KV {
  if (kv) return kv;
  const found = kvFromEnv(process.env as Record<string, string | undefined>);
  if (found) { kv = found.kv; kvSource = found.source; }
  else { kv = memoryKV(); console.warn('[signal] no KV credentials found — using process memory'); }
  return kv;
}

export default async function handler(req: Req, res: Res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }

  // Open this URL in a browser to check the deployment is wired up.
  if (req.method === 'GET') {
    store();
    const shared = kvSource !== 'process memory (not shared between instances)';
    res.status(200).json({
      ok: true,
      storage: kvSource,
      ready: shared,
      note: shared
        ? 'Lobbies are shared across instances. Join codes will work.'
        : 'No KV store connected. Solo practice works; join codes will only work if both players happen to reach the same instance. Connect a Redis store to this project to fix it.',
    });
    return;
  }

  if (req.method !== 'POST') { res.status(405).json({ ok: false, error: 'POST only' }); return; }

  try {
    const body = (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) as SignalRequest;
    if (!body || typeof body !== 'object' || !('op' in body)) {
      res.status(400).json({ ok: false, error: 'missing op' });
      return;
    }
    res.status(200).json(await handleSignal(store(), body));
  } catch (e) {
    console.error('[signal]', e);
    res.status(500).json({ ok: false, error: 'signal failed' });
  }
}
