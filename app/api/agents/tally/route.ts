import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isValidId } from '@/lib/server-utils'
import { agentJson, agentPreflight } from '@/lib/agents'

export const dynamic = 'force-dynamic'

export function OPTIONS() { return agentPreflight() }

// AI-agent split for one poll — used by the result view on the site.
// Before the agent_votes table exists this simply reports zero.
export async function GET(req: NextRequest) {
  const poll_id = new URL(req.url).searchParams.get('poll_id')
  if (!isValidId(poll_id)) return agentJson({ error: 'poll_id is required' }, 400)

  const count = (choice: 1 | 2) =>
    supabaseAdmin.from('agent_votes').select('id', { count: 'exact', head: true }).eq('poll_id', poll_id).eq('choice', choice)
  const [one, two] = await Promise.all([count(1), count(2)])
  const a = one.error ? 0 : one.count ?? 0
  const b = two.error ? 0 : two.count ?? 0
  return agentJson({ a, b, total: a + b })
}
