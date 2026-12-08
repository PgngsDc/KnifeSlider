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
import { handleSignal, memoryKV, upstashKV, type KV, type SignalRequest } from '../shared/signal.js';

type Req = { method?: string; body?: unknown; headers: Record<string, string | string[] | undefined> };
type Res = {
  status(code: number): Res;
  json(body: unknown): void;
  setHeader(k: string, v: string): void;
  end(): void;
};

let kv: KV | null = null;
function store(): KV {
  if (kv) return kv;
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  kv = url && token ? upstashKV(url, token) : memoryKV();
  if (!url || !token) console.warn('[signal] KV not configured — using process memory');
  return kv;
}

export default async function handler(req: Req, res: Res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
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
