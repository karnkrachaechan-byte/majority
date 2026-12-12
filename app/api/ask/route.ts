import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { CHANNELS, CHANNELS_ENABLED } from '@/lib/channels'
import { getIP, isValidFingerprint } from '@/lib/server-utils'

// Instant "settle an argument" poll: a question, two sides, a link back.
// No email step. The poll is live at once but link-only (is_listed = false);
// /api/vote lists it on the public sky once it has enough votes and no reports.

const MAX_QUESTION = 200
const MAX_OPTION = 60
const MAX_PER_DEVICE_PER_DAY = 5
const MAX_PER_NETWORK_PER_DAY = 15   // shared wifi: several people, one address

function clean(s: unknown, max: number) {
  return typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').slice(0, max) : ''
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Missing fields' }, { status: 400 })
    }
    const question = clean(body.question, MAX_QUESTION)
    const option1 = clean(body.option1, MAX_OPTION)
    const option2 = clean(body.option2, MAX_OPTION)
    const fingerprint = isValidFingerprint(body.fingerprint) ? body.fingerprint : null
    const channel = CHANNELS_ENABLED && CHANNELS.some(c => c.id === body.channel) ? body.channel : 'global'
    const ip = getIP(req)

    if (question.length < 5 || !option1 || !option2) {
      return NextResponse.json({ error: 'Add a question and both sides.' }, { status: 400 })
    }
    if (option1.toLowerCase() === option2.toLowerCase()) {
      return NextResponse.json({ error: 'The two sides must be different.' }, { status: 400 })
    }

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const recent = (column: 'creator_fingerprint' | 'creator_ip', value: string) =>
      supabaseAdmin.from('polls').select('id', { count: 'exact', head: true }).eq(column, value).gte('created_at', since)
    const [byDevice, byNetwork] = await Promise.all([
      fingerprint ? recent('creator_fingerprint', fingerprint) : Promise.resolve({ count: 0 }),
      recent('creator_ip', ip),
    ])
    if ((byDevice.count ?? 0) >= MAX_PER_DEVICE_PER_DAY || (byNetwork.count ?? 0) >= MAX_PER_NETWORK_PER_DAY) {
      return NextResponse.json({ error: 'That is a lot of questions for one day. Try again tomorrow.' }, { status: 429 })
    }

    const { data: poll, error } = await supabaseAdmin
      .from('polls')
      .insert({
        question,
        option_1: option1,
        option_2: option2,
        channel,
        is_active: true,
        is_listed: false,
        creator_fingerprint: fingerprint,
        creator_ip: ip,
      })
      .select('id')
      .single()
    if (error) throw error

    return NextResponse.json({ success: true, id: poll.id })
  } catch (err: unknown) {
    console.error(err)
    return NextResponse.json({ error: 'Could not create your question. Try again.' }, { status: 500 })
  }
}
