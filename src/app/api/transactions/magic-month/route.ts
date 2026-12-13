import { createClient } from '@/src/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { localCalendarDate } from '@/src/lib/payCycleDates';
import { readJson, requestFailure } from '@/src/lib/requestSecurity';
import { limitWrites } from '@/src/lib/rateLimit';

const MagicMonthRoutingSchema = z.object({
  source_account_id: z.string().uuid({ message: "Invalid source account" }),
  destination_account_id: z.string().uuid({ message: "Invalid destination account" }),
  amount: z.number().positive({ message: "Amount must be greater than zero" }).max(99_999_999.99),
});

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized Access' }, { status: 401 });
    }

    const body = await readJson(request);
    const parsedData = MagicMonthRoutingSchema.parse(body);
    if (parsedData.source_account_id === parsedData.destination_account_id) {
      return NextResponse.json({ error: 'Choose different source and destination accounts.' }, { status: 400 });
    }
    await limitWrites(user.id);
    for (const accountId of [parsedData.source_account_id, parsedData.destination_account_id]) {
      const { data, error } = await supabase.from('payment_accounts').select('account_id')
        .eq('account_id', accountId).eq('user_id', user.id).maybeSingle();
      if (error) return NextResponse.json({ error: 'Unable to load payment account.' }, { status: 500 });
      if (!data) return NextResponse.json({ error: 'Payment account not found.' }, { status: 404 });
    }

    const { data: transaction, error: insertError } = await supabase
      .from('transactions')
      .insert({
        user_id: user.id,
        source_account_id: parsedData.source_account_id,
        destination_account_id: parsedData.destination_account_id,
        txn_type: 'TRANSFER',
        amount: parsedData.amount,
        transaction_date: localCalendarDate(),
        category: '✨ Magic Month Surplus Routing',
        is_budget_cap_exempt: true, 
      })
      .select('transaction_id, amount')
      .single();

    if (insertError) {
      console.error('Magic Month Routing Error:', insertError.message);
      return NextResponse.json({ error: 'Failed to route emergency funds' }, { status: 500 });
    }

    return NextResponse.json(
      { 
        message: 'Surplus successfully routed to your emergency safety net.', 
        transaction 
      }, 
      { status: 201 }
    );

  } catch (error) {
    const failure = requestFailure(error);
    if (failure) return failure;
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues.map(e => e.message).join(', ') }, { status: 400 });
    }
    if (error instanceof Error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
