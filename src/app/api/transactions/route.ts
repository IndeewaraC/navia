import { createClient } from '@/src/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getBudgetCycleStatus } from '@/src/lib/budgetCycle';
import { readJson, requestFailure } from '@/src/lib/requestSecurity';
import { limitWrites } from '@/src/lib/rateLimit';
import { isCalendarDate } from '@/src/lib/payCycleDates';

const TransactionSchema = z.object({
  source_account_id: z.string().uuid({ message: "Invalid account ID" }),
  destination_account_id: z.string().uuid().optional().nullable(),
  project_id: z.string().uuid().optional().nullable(),
  txn_type: z.enum(['EXPENSE', 'TRANSFER', 'INCOME']),
  amount: z.number().positive({ message: "Amount must be greater than zero" }).max(99_999_999.99),
  transaction_date: z.string().refine(isCalendarDate, { message: "Enter a valid YYYY-MM-DD date" }),
  category: z.string().trim().min(1, { message: "Category is required" }).max(200),
  is_budget_cap_exempt: z.boolean().default(false),
});

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized Access' }, { status: 401 });
    }

    const body = await readJson(request);
    const parsedData = TransactionSchema.parse(body);
    await limitWrites(user.id);

    const { data: account, error: accountError } = await supabase
      .from('payment_accounts')
      .select('routine_monthly_limit')
      .eq('account_id', parsedData.source_account_id)
      .eq('user_id', user.id)
      .maybeSingle();
    if (accountError) return NextResponse.json({ error: 'Unable to load payment account.' }, { status: 500 });
    if (!account) return NextResponse.json({ error: 'Payment account not found.' }, { status: 404 });
    if (parsedData.destination_account_id) {
      if (parsedData.destination_account_id === parsedData.source_account_id) {
        return NextResponse.json({ error: 'Choose different source and destination accounts.' }, { status: 400 });
      }
      const { data: destination, error: destinationError } = await supabase.from('payment_accounts')
        .select('account_id').eq('account_id', parsedData.destination_account_id).eq('user_id', user.id).maybeSingle();
      if (destinationError) return NextResponse.json({ error: 'Unable to load destination account.' }, { status: 500 });
      if (!destination) return NextResponse.json({ error: 'Destination account not found.' }, { status: 404 });
    }
    if (parsedData.project_id) {
      const { data: project, error: projectError } = await supabase.from('exempt_projects')
        .select('project_id').eq('project_id', parsedData.project_id).eq('user_id', user.id).maybeSingle();
      if (projectError) return NextResponse.json({ error: 'Unable to load project.' }, { status: 500 });
      if (!project) return NextResponse.json({ error: 'Project not found.' }, { status: 404 });
    }

    let thresholdAlert = null;
    
    if (parsedData.txn_type === 'EXPENSE' && !parsedData.is_budget_cap_exempt) {
      if (account && account.routine_monthly_limit > 0) {
        const { data: profile, error: profileError } = await supabase
          .from('profiles')
          .select('anchor_pay_date')
          .eq('id', user.id)
          .maybeSingle();
        if (profileError) {
          return NextResponse.json({ error: 'Unable to load the configured pay cycle.' }, { status: 500 });
        }
        const cycle = await getBudgetCycleStatus(supabase, user, profile?.anchor_pay_date);
        const { data: currentSpend, error: spendError } = await supabase
          .from('transactions')
          .select('amount')
          .eq('user_id', user.id)
          .eq('source_account_id', parsedData.source_account_id)
          .eq('txn_type', 'EXPENSE')
          .eq('is_budget_cap_exempt', false)
          .gte('transaction_date', cycle.cycle_start)
          .lte('transaction_date', cycle.spend_end);
        if (spendError) return NextResponse.json({ error: 'Unable to calculate current spending.' }, { status: 500 });

        const isInActiveCycle = parsedData.transaction_date >= cycle.cycle_start && parsedData.transaction_date <= cycle.spend_end;
        const totalOperationalSpend = (currentSpend?.reduce((sum, txn) => sum + Number(txn.amount), 0) || 0) + (isInActiveCycle ? parsedData.amount : 0);
        const spendPercentage = (totalOperationalSpend / account.routine_monthly_limit) * 100;

        if (isInActiveCycle && spendPercentage >= 100) {
          thresholdAlert = { level: 'BREACH', message: '100% Operational Limit Exceeded', current_spend: totalOperationalSpend };
        } else if (isInActiveCycle && spendPercentage >= 80) {
          thresholdAlert = { level: 'WARNING', message: '80% Operational Limit Reached', current_spend: totalOperationalSpend };
        }
      }
    }

    const { data: transaction, error: insertError } = await supabase
      .from('transactions')
      .insert({
        source_account_id: parsedData.source_account_id,
        destination_account_id: parsedData.destination_account_id || null,
        txn_type: parsedData.txn_type,
        amount: parsedData.amount,
        transaction_date: parsedData.transaction_date,
        category: parsedData.category,
        is_budget_cap_exempt: parsedData.is_budget_cap_exempt,
        exempt_project_id: parsedData.project_id || null,
        user_id: user.id, 
      })
      .select()
      .single();

    if (insertError) {
      console.error('Transaction Insertion Error:', insertError.message);
      return NextResponse.json({ error: 'Failed to record transaction' }, { status: 500 });
    }

    return NextResponse.json(
      { 
        message: 'Transaction securely logged.', 
        transaction,
        threshold_alert: thresholdAlert 
      }, 
      { status: 201 }
    );

  } catch (error) {
    const failure = requestFailure(error);
    if (failure) return failure;
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues.map(e => e.message).join(', ') }, { status: 400 });
    }
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
