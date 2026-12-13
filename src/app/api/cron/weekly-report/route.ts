import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import nodemailer from 'nodemailer';
import { timingSafeEqual } from 'node:crypto';

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || Buffer.byteLength(secret) < 32) {
    return NextResponse.json({ error: 'Scheduled reports are unavailable.' }, { status: 503 });
  }
  const supplied = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from(`Bearer ${secret}`);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key || !process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) {
      return NextResponse.json({ error: 'Scheduled reports are unavailable.' }, { status: 503 });
    }
    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD,
      },
    });
    const supabaseAdmin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
    const today = new Date().getDay();
    
    const { data: profiles, error: profileError } = await supabaseAdmin
      .from('profiles')
      .select('id, email, display_name')
      .eq('report_delivery_day', today);
      
    if (profileError || !profiles) throw new Error('Failed to fetch profiles');

    for (const profile of profiles) {
      const startOfWeek = new Date();
      startOfWeek.setDate(startOfWeek.getDate() - 7);
      
      const { data: transactions } = await supabaseAdmin
        .from('transactions')
        .select('amount, category')
        .eq('user_id', profile.id)
        .eq('txn_type', 'EXPENSE')
        .gte('transaction_date', startOfWeek.toISOString());
        
      const weeklySpend = transactions?.reduce((sum, txn) => sum + Number(txn.amount), 0) || 0;
      
      await transporter.sendMail({
        from: `"Navia Engine" <${process.env.GMAIL_USER}>`,
        to: profile.email,
        subject: 'Your Navia Weekly Stability Report',
        html: `
          <h1>Navia Weekly Summary</h1>
          <p>Hi ${profile.display_name || 'there'},</p>
          <p>Here is your operational ledger for the past 7 days:</p>
          <h2>$${weeklySpend.toFixed(2)}</h2>
          <p>Total Operational Spend</p>
          <hr />
          <p><small>Keep an eye on upcoming bill deadlines to ensure your next paycheck covers the gap.</small></p>
        `
      });
    }

    return NextResponse.json({ message: `Successfully dispatched ${profiles.length} reports.` });
  } catch (error) {
    console.error('Cron Error:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
