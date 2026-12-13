import { createClient } from '@/src/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { readJson, requestFailure } from '@/src/lib/requestSecurity';
import { limitAuth } from '@/src/lib/rateLimit';

const LoginSchema = z.object({
  email: z.string().trim().max(254).email({ message: "Invalid email address format" }).transform(email => email.toLowerCase()),
  captchaToken: z.string().min(1).max(2048).optional(),
});

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    
    const { email, captchaToken } = LoginSchema.parse(body);
    const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    if (process.env.NODE_ENV === 'production' && !siteKey) {
      return NextResponse.json({ error: 'Sign-in is temporarily unavailable.' }, { status: 503 });
    }
    if ((process.env.NODE_ENV === 'production' || siteKey) && !captchaToken) {
      return NextResponse.json({ error: 'Complete the security check.' }, { status: 400 });
    }
    await limitAuth(request, email, 'send');

    const supabase = await createClient();
    
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: true, 
        captchaToken,
      },
    });

    if (error) {
      if (error.status === 429) {
        return NextResponse.json({ error: 'Too many requests. Please try again later.' }, { status: 429, headers: { 'Retry-After': '60' } });
      }
      console.error('OTP Dispatch Error:', error.message);
      return NextResponse.json({ error: 'Unable to send a code. Check your details and try again.' }, { status: 400 });
    }

    return NextResponse.json({ message: 'OTP dispatched successfully. Awaiting verification.' }, { status: 200 });
  } catch (error) {
    const failure = requestFailure(error);
    if (failure) return failure;
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues[0].message }, { status: 400 });
    }
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
