import { createClient } from '@/src/lib/supabase/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { PAY_CYCLE_TIME_ZONE } from '@/src/lib/payCycleDates';

const ProjectId = z.string().uuid();
const Offset = z.coerce.number().int().min(0).max(1_000_000);
const PAGE_SIZE = 20;
const fundingTimeFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: PAY_CYCLE_TIME_ZONE,
  year: 'numeric', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', second: '2-digit',
});

export async function GET(request: Request, context: { params: Promise<{ projectId: string }> }) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) return NextResponse.json({ error: 'Unauthorized Access' }, { status: 401 });

    const projectId = ProjectId.parse((await context.params).projectId);
    const offset = Offset.parse(new URL(request.url).searchParams.get('offset') ?? 0);

    const { data: project, error: projectError } = await supabase.from('exempt_projects')
      .select('project_id').eq('project_id', projectId).eq('user_id', user.id).maybeSingle();
    if (projectError) throw new Error('Unable to load project.');
    if (!project) return NextResponse.json({ error: 'Project not found.' }, { status: 404 });

    const { data, error } = await supabase.from('project_funding_history')
      .select('id, amount, entry_type, recorded_at')
      .eq('project_id', projectId).eq('user_id', user.id)
      .order('recorded_at', { ascending: false, nullsFirst: false })
      .order('id', { ascending: false })
      .range(offset, offset + PAGE_SIZE);
    if (error) throw new Error('Unable to load funding history.');

    const rows = data ?? [];
    return NextResponse.json({
      entries: rows.slice(0, PAGE_SIZE).map(entry => ({
        ...entry,
        recorded_at_display: entry.recorded_at ? fundingTimeFormat.format(new Date(entry.recorded_at)) : null,
      })),
      nextOffset: rows.length > PAGE_SIZE ? offset + PAGE_SIZE : null,
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: 'Invalid project or history page.' }, { status: 400 });
    return NextResponse.json({ error: 'Unable to load funding history. Please try again.' }, { status: 500 });
  }
}
