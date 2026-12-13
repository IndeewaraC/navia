import { createClient } from '@/src/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { readJson, requestFailure } from '@/src/lib/requestSecurity';
import { limitAuth } from '@/src/lib/rateLimit';

const VerifySchema = z.object({
  email: z.string().trim().max(254).email({ message: 'Invalid email address format' }).transform(email => email.toLowerCase()),
  token: z.string().regex(/^\d{6}$/, { message: 'OTP must be exactly 6 digits' }),
});

export async function POST(request: Request) {
  try {
    const body = await readJson(request);
    
    const { email, token } = VerifySchema.parse(body);
    await limitAuth(request, email, 'verify');

    const supabase = await createClient();
    
    const { data, error } = await supabase.auth.verifyOtp({
      email,
      token,
      type: 'email',
    });

    if (error) {
      if (error.status === 429) {
        return NextResponse.json({ error: 'Too many attempts. Please try again later.' }, { status: 429, headers: { 'Retry-After': '60' } });
      }
      console.error('OTP Verification Error:', error.message);
      return NextResponse.json(
        { error: 'Invalid or expired OTP. Please try again.' }, 
        { status: 401 }
      );
    }

    return NextResponse.json(
      { message: 'Authentication successful', user: data.user }, 
      { status: 200 }
    );
    
  } catch (error) {
    const failure = requestFailure(error);
    if (failure) return failure;
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues[0].message }, { status: 400 });
    }
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
