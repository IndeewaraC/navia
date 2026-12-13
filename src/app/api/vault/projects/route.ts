import { createClient } from '@/src/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { readJson, requestFailure } from '@/src/lib/requestSecurity';
import { limitWrites } from '@/src/lib/rateLimit';

const ProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  target_amount: z.number().positive().max(9_999_999_999.99),
  icon: z.string().max(32).optional(),
});

const EditProjectSchema = ProjectSchema.extend({
  project_id: z.string().uuid()
});

export async function POST(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized Access' }, { status: 401 });
    }

    const body = await readJson(request);
    const parsedData = ProjectSchema.parse(body);
    await limitWrites(user.id);

    const { data, error } = await supabase
      .from('exempt_projects')
      .insert({
        user_id: user.id,
        name: parsedData.name,
        target_amount: parsedData.target_amount,
        icon: parsedData.icon || '🎯',
        saved_amount: 0
      })
      .select()
      .single();

    if (error) throw new Error(error.message);

    return NextResponse.json({ message: 'Project created', data }, { status: 201 });
  } catch (error) {
    const failure = requestFailure(error);
    if (failure) return failure;
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues.map(e => e.message).join(', ') }, { status: 400 });
    }
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized Access' }, { status: 401 });
    }

    const body = await readJson(request);
    const parsedData = EditProjectSchema.parse(body);
    await limitWrites(user.id);

    const { data, error } = await supabase
      .from('exempt_projects')
      .update({
        name: parsedData.name,
        target_amount: parsedData.target_amount,
        icon: parsedData.icon || '🎯'
      })
      .eq('project_id', parsedData.project_id)
      .eq('user_id', user.id)
      .select()
      .single();

    if (error) throw new Error(error.message);

    return NextResponse.json({ message: 'Project updated', data }, { status: 200 });
  } catch (error) {
    const failure = requestFailure(error);
    if (failure) return failure;
    if (error instanceof z.ZodError) {
      return NextResponse.json({ error: error.issues.map(e => e.message).join(', ') }, { status: 400 });
    }
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }
}
