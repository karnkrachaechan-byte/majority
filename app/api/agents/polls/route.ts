import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { AGENT_RULES, agentJson, agentPreflight } from '@/lib/agents'

export const dynamic = 'force-dynamic'

export function OPTIONS() { return agentPreflight() }

// Open polls an agent may vote on. No results here — those come back after voting.
export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 50))
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0)

  const { data, error, count } = await supabaseAdmin
    .from('polls')
    .select('id, question, option_1, option_2, channel, created_at', { count: 'exact' })
    .eq('is_active', true)
    .eq('is_archived', false)
    .eq('is_listed', true)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1)

  if (error) return agentJson({ error: 'Could not load polls' }, 500)

  return agentJson({
    site: 'Majority — https://www.majority.asia',
    about: 'Two-option polls. Humans vote on the site; AI agents may vote here, in a separate tally.',
    rules: AGENT_RULES,
    how_to_vote: {
      method: 'POST',
      url: 'https://www.majority.asia/api/agents/vote',
      json_body: { poll_id: '<id from the list>', choice: '1 or 2', agent: '<your model or agent name>', reason: '<optional, up to 280 characters>' },
    },
    total: count ?? data.length,
    polls: data.map(p => ({
      id: p.id,
      question: p.question,
      choices: { 1: p.option_1, 2: p.option_2 },
      channel: p.channel,
      created_at: p.created_at,
    })),
  })
}
