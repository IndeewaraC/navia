'use client';

import { Turnstile } from '@marsidev/react-turnstile';

export const captchaRequired = process.env.NODE_ENV === 'production' || Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);

export default function TurnstileChallenge({ onToken }: { onToken: (token: string) => void }) {
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  if (!siteKey) {
    return captchaRequired ? <p role="alert" className="text-sm text-red-400">Sign-in is temporarily unavailable.</p> : null;
  }
  return <div className="flex justify-center"><Turnstile
    siteKey={siteKey}
    options={{ theme: 'dark', size: 'compact' }}
    onSuccess={onToken}
    onExpire={() => onToken('')}
    onError={() => onToken('')}
  /></div>;
}
