import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { createAdminClient } from './supabase/admin';
import { RequestError } from './requestSecurity';

type Rule = { scope: string; identity: string; limit: number; seconds: number };

export async function enforceRateLimit(rules: Rule[]) {
  try {
    const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!secret) throw new Error('Missing rate limit configuration');
    const { data, error } = await createAdminClient().rpc('consume_request_limits', {
      p_rules: rules.map(rule => ({
        key: createHmac('sha256', secret).update(JSON.stringify([rule.scope, rule.identity])).digest('hex'),
        max_requests: rule.limit,
        window_seconds: rule.seconds,
      })),
    });
    if (error || typeof data?.allowed !== 'boolean') throw new Error('Rate limit service unavailable');
    if (!data.allowed) {
      const retry = Number(data.retry_after);
      throw new RequestError('Too many requests. Please try again later.', 429, Number.isFinite(retry) ? Math.max(1, Math.ceil(retry)) : 60);
    }
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError('This service is temporarily unavailable. Please try again later.', 503, 60);
  }
}

function clientIp(request: Request) {
  if (process.env.VERCEL !== '1') return 'local';
  const forwarded = request.headers.get('x-vercel-forwarded-for') || request.headers.get('x-forwarded-for');
  const ip = forwarded?.split(',')[0].trim();
  if (!ip || !isIP(ip)) return 'unknown';
  if (isIP(ip) === 4) return ip;
  const normalized = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const [left, right] = normalized.split('::');
  const first = left ? left.split(':') : [];
  const last = right ? right.split(':') : [];
  const parts = normalized.includes('::') ? [...first, ...Array(8 - first.length - last.length).fill('0'), ...last] : first;
  return parts.slice(0, 4).map(part => part.padStart(4, '0')).join(':');
}

export async function limitAuth(request: Request, email: string, action: 'send' | 'verify') {
  const ip = clientIp(request);
  const identity = email.trim().toLowerCase();
  await enforceRateLimit(action === 'send' ? [
    { scope: 'otp:send:ip', identity: ip, limit: 10, seconds: 600 },
    { scope: 'otp:send:ip:hour', identity: ip, limit: 50, seconds: 3600 },
    { scope: 'otp:send:email:cooldown', identity, limit: 1, seconds: 60 },
    { scope: 'otp:send:email:hour', identity, limit: 5, seconds: 3600 },
  ] : [
    { scope: 'otp:verify:ip', identity: ip, limit: 30, seconds: 60 },
    { scope: 'otp:verify:email', identity, limit: 10, seconds: 60 },
  ]);
}

export async function limitWrites(userId: string) {
  await enforceRateLimit([
    { scope: 'writes:minute', identity: userId, limit: 60, seconds: 60 },
    { scope: 'writes:day', identity: userId, limit: 1000, seconds: 86400 },
  ]);
}
