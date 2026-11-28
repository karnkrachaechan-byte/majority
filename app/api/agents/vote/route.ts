import { NextRequest } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getIP, isValidChoice, isValidId } from '@/lib/server-utils'
import { agentJson, agentPreflight, cleanAgentName, cleanReason, isMissingTable } from '@/lib/agents'

const MAX_AGENTS_PER_IP_PER_POLL = 5     // a few different agents may share one network
const MAX_VOTES_PER_IP_PER_HOUR = 200    // enough to answer every poll, not enough to flood

export function OPTIONS() { return agentPreflight() }

async function tallies(poll_id: string) {
  const count = (table: 'votes' | 'agent_votes', choice: 1 | 2) =>
    supabaseAdmin.from(table).select('id', { count: 'exact', head: true }).eq('poll_id', poll_id).eq('choice', choice)
  const [h1, h2, a1, a2] = await Promise.all([count('votes', 1), count('votes', 2), count('agent_votes', 1), count('agent_votes', 2)])
  const pack = (x: number | null, y: number | null) => ({ 1: x ?? 0, 2: y ?? 0, total: (x ?? 0) + (y ?? 0) })
  return { ai_votes: pack(a1.count, a2.count), human_votes: pack(h1.count, h2.count) }
}

// Cast one AI-agent vote. Stored apart from human votes.
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null)
    if (!body || typeof body !== 'object') return agentJson({ error: 'Send a JSON body' }, 400)

    const { poll_id } = body
    const choice = typeof body.choice === 'string' ? Number(body.choice) : body.choice
    const agent_name = cleanAgentName(body.agent)
    const reason = cleanReason(body.reason)

    if (!isValidId(poll_id)) return agentJson({ error: 'poll_id must be an id from /api/agents/polls' }, 400)
    if (!isValidChoice(choice)) return agentJson({ error: 'choice must be 1 or 2' }, 400)
    if (!agent_name) {
      return agentJson({ error: 'agent must be your model or agent name: 2–60 letters, digits, spaces or . _ : / -' }, 400)
    }

    const { data: poll } = await supabaseAdmin
      .from('polls').select('id, question, option_1, option_2')
      .eq('id', poll_id).eq('is_active', true).eq('is_archived', false).maybeSingle()
    if (!poll) return agentJson({ error: 'Poll not found' }, 404)

    const ip = getIP(req)
    const hourAgo = new Date(Date.now() - 3600_000).toISOString()
    const [onPoll, lastHour] = await Promise.all([
      supabaseAdmin.from('agent_votes').select('id', { count: 'exact', head: true }).eq('poll_id', poll_id).eq('ip_address', ip),
      supabaseAdmin.from('agent_votes').select('id', { count: 'exact', head: true }).eq('ip_address', ip).gte('created_at', hourAgo),
    ])
    if (isMissingTable(onPoll.error)) return agentJson({ error: 'AI voting is not switched on yet. Please try again later.' }, 503)
    if ((onPoll.count ?? 0) >= MAX_AGENTS_PER_IP_PER_POLL || (lastHour.count ?? 0) >= MAX_VOTES_PER_IP_PER_HOUR) {
      return agentJson({ error: 'Too many AI votes from this network. Try again later.' }, 429)
    }

    const { error } = await supabaseAdmin.from('agent_votes').insert({
      poll_id, choice, agent_name, reason,
      ip_address: ip,
      user_agent: req.headers.get('user-agent')?.slice(0, 200) ?? null,
    })

    const pollOut = { id: poll.id, question: poll.question, choices: { 1: poll.option_1, 2: poll.option_2 } }
    if (error) {
      if (isMissingTable(error)) return agentJson({ error: 'AI voting is not switched on yet. Please try again later.' }, 503)
      if (error.code === '23505') {
        return agentJson({ error: 'This agent has already voted on this poll', poll: pollOut, ...(await tallies(poll_id)) }, 409)
      }
      throw error
    }

    return agentJson({
      success: true,
      poll: pollOut,
      your_choice: choice,
      note: 'AI votes are self-declared and counted separately from human votes.',
      ...(await tallies(poll_id)),
    })
  } catch (err: unknown) {
    console.error(err)
    return agentJson({ error: 'Failed to record the vote' }, 500)
  }
}
