'use client'

import { useEffect, useState, useMemo, useRef } from 'react'
import { useRouter } from 'next/navigation'
import FingerprintJS from '@fingerprintjs/fingerprintjs'
import { supabase } from '@/lib/supabase'
import { assignPalette } from '@/lib/theme'
import { useDayNight, setDayNightOverride } from '@/components/cosmos/useDayNight'
import { useViewport, useMouseParallax } from '@/components/cosmos/useOrbit'
import { getChannel, CHANNELS, CHANNELS_ENABLED } from '@/lib/channels'
import { t } from '@/lib/i18n'
import { DemographicRings } from '@/components/cosmos/DemographicRings'

interface PollData {
  id: string
  question: string
  option_1: string
  option_2: string
  voteCount: number
  totals: { a: number; b: number; total: number }
  created_at: string
}

interface Breakdown {
  gender: { male: { 1: number; 2: number }; female: { 1: number; 2: number }; prefer_not_to_say: { 1: number; 2: number } }
  age: Record<string, { 1: number; 2: number }>
}

const AGE_GROUPS = [
  { label: 'Under 18', min: 0, max: 17 },
  { label: '18–24', min: 18, max: 24 },
  { label: '25–34', min: 25, max: 34 },
  { label: '35–44', min: 35, max: 44 },
  { label: '45+', min: 45, max: 999 },
]

async function fetchBreakdown(pollId: string): Promise<Breakdown> {
  const { data } = await supabase
    .from('votes').select('choice, voter_gender, voter_age').eq('poll_id', pollId)
  const gender: Breakdown['gender'] = {
    male: { 1: 0, 2: 0 },
    female: { 1: 0, 2: 0 },
    prefer_not_to_say: { 1: 0, 2: 0 },
  }
  const age: Breakdown['age'] = {}
  AGE_GROUPS.forEach(g => { age[g.label] = { 1: 0, 2: 0 } })
  data?.forEach(v => {
    const c = v.choice as 1 | 2
    const g = v.voter_gender as keyof Breakdown['gender'] | null
    if (g && gender[g]) gender[g][c]++
    if (v.voter_age != null) {
      const group = AGE_GROUPS.find(x => v.voter_age >= x.min && v.voter_age <= x.max)
      if (group) age[group.label][c]++
    }
  })
  return { gender, age }
}

type ModalPhase = 'expanding' | 'choosing' | 'demographic' | 'result'
interface ModalState {
  poll: PollData
  colorA: string
  colorB: string
  phase: ModalPhase
  voted?: 1 | 2
  totals?: { a: number; b: number; total: number }
  voteId?: string
  breakdown?: Breakdown
  viaLink?: boolean   // opened from a shared link: age/gender can be skipped, result stays open
}

function formatVotes(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

const MIN_GAP = 24
const ASK_R = 54
const ASK_AMP = 14          // ASK orb's vertical bob, px
const MIN_READABLE_R = 62   // below this a planet's question is too small to read
const MAX_FLICK = 22        // fastest a flicked planet can leave your finger, px per frame
const HOME_PULL = 0.004     // spring strength pulling a planet back to its spot
const PUSH = 0.03           // how firmly overlapping planets nudge each other apart
const GLIDE = 0.92          // share of speed kept each frame (lower = stops sooner)

function mixHex(a: string, b: string): string {
  const p = (s: string) => parseInt(s.replace('#', ''), 16)
  const n1 = p(a), n2 = p(b)
  const r = Math.round(((n1 >> 16) & 255) * 0.5 + ((n2 >> 16) & 255) * 0.5)
  const g = Math.round(((n1 >> 8) & 255) * 0.5 + ((n2 >> 8) & 255) * 0.5)
  const bl = Math.round((n1 & 255) * 0.5 + (n2 & 255) * 0.5)
  return `rgb(${r},${g},${bl})`
}

// "trending" = poll with highest vote velocity (votes per hour since creation)
function trendingPollId(polls: PollData[]): string | null {
  if (polls.length === 0) return null
  let best: { id: string; v: number } | null = null
  for (const p of polls) {
    if (!p.created_at) continue
    const hoursSince = Math.max(0.5, (Date.now() - new Date(p.created_at).getTime()) / 3600000)
    const velocity = p.voteCount / hoursSince
    if (velocity < 3) continue // need some momentum
    if (!best || velocity > best.v) best = { id: p.id, v: velocity }
  }
  return best?.id ?? null
}

type PlanetKind = 'plain' | 'ringed' | 'moon' | 'banded'
const RING_OVERHANG = 0.22    // how far a ring sticks out past the disc, as a share of the radius
const MOON_ORBIT_GAP = 8      // px between a planet's edge and its moon's orbit
function planetKind(id: string): PlanetKind {
  const k = det(id, 131)
  return k < 0.28 ? 'plain' : k < 0.54 ? 'ringed' : k < 0.78 ? 'moon' : 'banded'
}
function moonSizeFor(r: number): number {
  return Math.max(10, Math.round(r * 0.13))
}

// Gap two planets keep between them (covers their independent vertical bob)
function pairGap(ampA: number, ampB: number): number {
  return (ampA + ampB) * 0.7 + 6
}

function det(id: string, salt: number): number {
  let h = 2166136261 ^ salt
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619) }
  return ((h >>> 0) % 10000) / 10000
}

export default function Home() {
  const router = useRouter()
  const day = useDayNight()
  const { w: vw, h: vh } = useViewport()
  const mouse = useMouseParallax()
  const [polls, setPolls] = useState<PollData[]>([])
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  const [modal, setModal] = useState<ModalState | null>(null)
  const [countdown, setCountdown] = useState(0)
  const [demoAge, setDemoAge] = useState('')
  const [demoGender, setDemoGender] = useState('')
  const [demoError, setDemoError] = useState('')
  // The side just tapped, while the vote is on its way to the server
  const [pendingChoice, setPendingChoice] = useState<1 | 2 | null>(null)
  const pendingRef = useRef(false)   // blocks a second tap before React re-renders
  const [voteError, setVoteError] = useState('')
  const [demoSubmitting, setDemoSubmitting] = useState(false)
  const [channel, setChannel] = useState<string | null>(null)
  const [showChannelDropdown, setShowChannelDropdown] = useState(false)
  const [fingerprint, setFingerprint] = useState('')
  const [shareCopied, setShareCopied] = useState(false)
  const [sortMode, setSortMode] = useState<'trending' | 'new' | 'top'>('trending')
  const [browseOpen, setBrowseOpen] = useState(false)
  const [browseSearch, setBrowseSearch] = useState('')
  const [sky, setSky] = useState<{ key: string; ids: string[] }>({ key: '', ids: [] })   // planets on screen now
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set())                 // planets flying away
  const [aiTally, setAiTally] = useState<{ pollId: string; a: number; b: number; total: number } | null>(null)
  const [ripples, setRipples] = useState<Record<string, number>>({})   // poll id → live votes seen (drives the ripple)
  const countdownRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Lazy-load fingerprint — only when user is about to vote (saves ~50KB on initial load)
  const fingerprintLoading = useRef<Promise<string> | null>(null)
  async function ensureFingerprint(): Promise<string> {
    if (fingerprint) return fingerprint
    // Share one in-flight load so concurrent callers all get the real id
    if (!fingerprintLoading.current) {
      fingerprintLoading.current = FingerprintJS.load()
        .then(fp => fp.get())
        .then(r => { setFingerprint(r.visitorId); return r.visitorId })
        .catch(() => { fingerprintLoading.current = null; return '' })
    }
    return fingerprintLoading.current
  }

  // Pull-to-refresh (mobile gesture)
  const [pullDist, setPullDist] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const pullDistRef = useRef(0)
  useEffect(() => {
    let startY = 0
    let active = false
    function onTouchStart(e: TouchEvent) {
      if (window.scrollY > 0 || modal) return
      if ((e.target as Element | null)?.closest?.('[data-planet]')) return   // flicking a planet
      startY = e.touches[0].clientY
      active = true
    }
    function onTouchMove(e: TouchEvent) {
      if (!active) return
      const dy = e.touches[0].clientY - startY
      if (dy > 0) {
        const d = Math.min(120, dy * 0.6)
        pullDistRef.current = d
        setPullDist(d)
      }
    }
    function onTouchEnd() {
      if (!active) return
      active = false
      if (pullDistRef.current > 70) {
        setRefreshing(true)
        setChannel(c => c) // re-trigger fetch
        setTimeout(() => { setRefreshing(false); setPullDist(0); pullDistRef.current = 0 }, 700)
      } else {
        setPullDist(0); pullDistRef.current = 0
      }
    }
    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: true })
    window.addEventListener('touchend', onTouchEnd, { passive: true })
    return () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
    }
  }, [modal])

  // First-visit hint
  const [showHint, setShowHint] = useState(false)
  useEffect(() => {
    const seen = typeof window !== 'undefined' ? localStorage.getItem('majority_seen_hint') : '1'
    if (!seen) setShowHint(true)
  }, [])
  function dismissHint() {
    setShowHint(false)
    localStorage.setItem('majority_seen_hint', '1')
  }

  useEffect(() => {
    const saved = localStorage.getItem('majority_channel')
    setChannel(CHANNELS_ENABLED ? (saved || 'global') : 'global')
  }, [])

  function handleChannelSelect(id: string) {
    localStorage.setItem('majority_channel', id)
    setChannel(id)
  }

  useEffect(() => {
    if (!channel) return
    async function fetchPolls() {
      setFetchError(false)
      setLoading(true)
      try {
        await loadPolls()
      } catch {
        setPolls([])
        setFetchError(true)
        setLoading(false)
      }
    }
    async function loadPolls() {
      let query = supabase
        .from('polls')
        .select('id, question, option_1, option_2, created_at')
        .eq('is_active', true)
        .eq('is_archived', false)
        .eq('is_listed', true)   // link-only questions join the sky after enough votes
        .order('created_at', { ascending: false })

      if (channel !== 'global') {
        query = query.eq('channel', channel)
      }

      const { data: pollData, error: pollError } = await query
      if (pollError) throw pollError

      if (!pollData || pollData.length === 0) { setPolls([]); setLoading(false); return }

      const { data: voteData } = await supabase
        .from('votes').select('poll_id, choice')
        .in('poll_id', pollData.map(p => p.id))

      const totMap: Record<string, { a: number; b: number; total: number }> = {}
      voteData?.forEach(v => {
        const tot = totMap[v.poll_id] ?? { a: 0, b: 0, total: 0 }
        if (v.choice === 1) tot.a++; else if (v.choice === 2) tot.b++
        tot.total = tot.a + tot.b; totMap[v.poll_id] = tot
      })

      setPolls(pollData.map(p => ({
        ...p,
        voteCount: totMap[p.id]?.total ?? 0,
        totals: totMap[p.id] ?? { a: 0, b: 0, total: 0 },
      })).sort((a, b) => b.voteCount - a.voteCount))
      setLoading(false)
    }
    fetchPolls()
  }, [channel, retryKey])

  // Real-time: increment vote counts as new votes come in
  useEffect(() => {
    if (polls.length === 0) return
    const pollIds = new Set(polls.map(p => p.id))
    const sub = supabase
      .channel('votes-feed')
      .on('broadcast', { event: 'vote' }, ({ payload }) => {
        const v = payload as { poll_id: string; choice: number }
        if (!pollIds.has(v.poll_id)) return
        setRipples(r => ({ ...r, [v.poll_id]: (r[v.poll_id] ?? 0) + 1 }))
        setPolls(prev => prev.map(p => {
          if (p.id !== v.poll_id) return p
          const a = p.totals.a + (v.choice === 1 ? 1 : 0)
          const b = p.totals.b + (v.choice === 2 ? 1 : 0)
          return { ...p, voteCount: p.voteCount + 1, totals: { a, b, total: a + b } }
        }))
      })
      .subscribe()
    return () => { supabase.removeChannel(sub) }
  }, [polls.length])

  // Auto-open the poll when arriving via a shared link (/p/ID or ?poll=ID).
  // A link-only question isn't in `polls`, so it is fetched by itself.
  const linkHandledRef = useRef(false)
  useEffect(() => {
    if (loading || modal || linkHandledRef.current) return
    const params = new URLSearchParams(window.location.search)
    const pollIdFromUrl = params.get('poll')
      ?? window.location.pathname.match(/^\/p\/([^/]+)/)?.[1]
    if (!pollIdFromUrl) return
    linkHandledRef.current = true
    // Strip the address so a refresh doesn't re-open it
    window.history.replaceState({}, '', '/')
    const open = (poll: PollData) => {
      const { colorA, colorB } = assignPalette(poll.id)
      openModal(poll, colorA, colorB, false, true)
    }
    const listed = polls.find(p => p.id === pollIdFromUrl)
    if (listed) { open(listed); return }
    if (!/^[0-9a-f-]{36}$/i.test(pollIdFromUrl)) return
    ;(async () => {
      const { data: p } = await supabase
        .from('polls')
        .select('id, question, option_1, option_2, created_at')
        .eq('id', pollIdFromUrl).eq('is_active', true).eq('is_archived', false)
        .maybeSingle()
      if (!p) return
      const { data: votes } = await supabase.from('votes').select('choice').eq('poll_id', p.id)
      const a = votes?.filter(v => v.choice === 1).length ?? 0
      const b = votes?.filter(v => v.choice === 2).length ?? 0
      open({ ...p, voteCount: a + b, totals: { a, b, total: a + b } })
    })()
    // openModal is stable enough — disable lint warning
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [polls, loading])

  // Sort mode + visible cap (12 max planets to keep view breathable)
  const MAX_PLANETS = 12

  // Measure where the hero block really ends, so planets get all the space below it
  const heroRef = useRef<HTMLDivElement | null>(null)
  const [heroMeasured, setHeroMeasured] = useState<number | null>(null)
  useEffect(() => {
    const el = heroRef.current
    if (!el) return
    const measure = () => setHeroMeasured(Math.round(el.offsetTop + el.offsetHeight))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [loading, vw, vh])
  const heroBottom = heroMeasured != null
    ? heroMeasured + 14
    : Math.max(72, vh * 0.10) + (vw < 480 ? 360 : 300)

  // The box planets live in, the fixed ASK orb inside it, and how many planets fit
  const arena = useMemo(() => {
    const small = vw < 480
    const padX = small ? 14 : 28
    const left = padX
    const right = vw - padX
    const top = heroBottom
    const bottom = vh - (small ? 36 : 28)
    const W = Math.max(1, right - left)
    const H = Math.max(1, bottom - top)
    // ASK orb: tucked into the top-left corner so no planet can get wedged behind it.
    // Phones use a floating "+" button instead, leaving the whole arena to planets.
    const hasAsk = !small
    const askX = left + ASK_R + 4
    const askY = top + ASK_R + ASK_AMP
    const density = small ? 0.42 : 0.5
    const area = Math.max(1, W * H - (hasAsk ? Math.PI * (ASK_R + 20) ** 2 : 0))
    const fit = Math.floor((density * area) / (Math.PI * MIN_READABLE_R ** 2))
    const maxPlanets = Math.max(1, Math.min(MAX_PLANETS, fit))
    return { left, right, top, bottom, W, H, hasAsk, askX, askY, density, area, maxPlanets }
  }, [vw, vh, heroBottom])

  const sortedPolls = useMemo(() => {
    if (polls.length === 0) return polls
    const scored = polls.map(p => {
      const ageHours = Math.max(0.5, (Date.now() - new Date(p.created_at).getTime()) / 3600000)
      return {
        poll: p,
        trending: p.voteCount / ageHours,           // velocity
        newest: new Date(p.created_at).getTime(),   // higher = newer
        top: p.voteCount,
      }
    })
    let sorted: typeof scored
    if (sortMode === 'new') sorted = [...scored].sort((a, b) => b.newest - a.newest)
    else if (sortMode === 'top') sorted = [...scored].sort((a, b) => b.top - a.top)
    else sorted = [...scored].sort((a, b) => b.trending - a.trending)
    return sorted.map(s => s.poll)
  }, [polls, sortMode])

  // Which polls this browser has already voted on (id → chosen side), for the result ring
  const pollIdsKey = polls.map(p => p.id).join(',')
  const votedMap = useMemo(() => {
    const next: Record<string, 1 | 2> = {}
    if (typeof window === 'undefined') return next
    for (const id of pollIdsKey ? pollIdsKey.split(',') : []) {
      try {
        const raw = localStorage.getItem(`voted_${id}`)
        const choice = raw ? JSON.parse(raw).choice : null
        if (choice === 1 || choice === 2) next[id] = choice
      } catch { /* unreadable entry — treat as not voted */ }
    }
    return next
    // `modal` is a dependency on purpose: re-read after a vote is cast or changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pollIdsKey, modal])

  // ── The sky ──────────────────────────────────────────────────────────────
  // Only as many planets as fit are on screen. The sky favours polls you haven't
  // answered: once you vote, that planet flies off and an unanswered one floats in.
  // "Shuffle" (or a sideways swipe on empty sky) swaps the whole set.
  const pollById = useMemo(() => new Map(polls.map(p => [p.id, p])), [polls])
  const skyKey = `${sortMode}|${arena.maxPlanets}|${pollIdsKey}`
  // Built once per key on purpose: live votes re-rank polls, and planets shouldn't
  // hop around because of that.
  const defaultSkyIds = useMemo(
    () => [
      ...sortedPolls.filter(p => !votedMap[p.id]),
      ...sortedPolls.filter(p => votedMap[p.id]),
    ].slice(0, arena.maxPlanets).map(p => p.id),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [skyKey],
  )
  const skyIds = sky.key === skyKey ? sky.ids : defaultSkyIds
  const visiblePolls = useMemo(
    () => skyIds.map(id => pollById.get(id)).filter((p): p is PollData => !!p),
    [skyIds, pollById],
  )
  const canShuffle = polls.length > arena.maxPlanets

  // Fly the given planets out, then put `nextIds` on screen
  function changeSky(outIds: string[], nextIds: string[]) {
    setLeaving(new Set(outIds))
    setTimeout(() => {
      setSky({ key: skyKey, ids: nextIds })
      setLeaving(new Set())
    }, 460)
  }

  function shuffleSky() {
    if (!canShuffle || leaving.size > 0) return
    const onSky = new Set(skyIds)
    const mix = <T,>(list: T[]) => list.map(v => [Math.random(), v] as const).sort((x, y) => x[0] - y[0]).map(x => x[1])
    const next = [
      ...mix(sortedPolls.filter(p => !votedMap[p.id] && !onSky.has(p.id))),   // fresh and unanswered first
      ...mix(sortedPolls.filter(p => !votedMap[p.id] && onSky.has(p.id))),    // then unanswered ones already here
      ...mix(sortedPolls.filter(p => votedMap[p.id] && !onSky.has(p.id))),    // then answered ones
      ...mix(sortedPolls.filter(p => votedMap[p.id] && onSky.has(p.id))),
    ].slice(0, arena.maxPlanets).map(p => p.id)
    changeSky(skyIds, next)
  }

  // When a poll closes: every planet you've now answered leaves, if there is an
  // unanswered poll waiting to take its place. (Runs after a short pause so you
  // see the planet before it goes.)
  useEffect(() => {
    if (modal) return
    const timer = setTimeout(() => {
      const onSky = new Set(skyIds)
      const waiting = sortedPolls.filter(p => !votedMap[p.id] && !onSky.has(p.id)).map(p => p.id)
      const answered = skyIds.filter(id => votedMap[id])
      const swaps = Math.min(waiting.length, answered.length)
      if (swaps === 0) return
      const out = answered.slice(0, swaps)
      const next = skyIds.map(id => { const k = out.indexOf(id); return k === -1 ? id : waiting[k] })
      changeSky(out, next)
    }, 350)
    return () => clearTimeout(timer)
    // Only a poll closing should trigger this
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modal])

  // Swipe sideways on empty sky to shuffle (a drag that starts on a planet flicks it instead)
  const swipeRef = useRef({ shuffle: () => {}, blocked: false })
  useEffect(() => { swipeRef.current = { shuffle: shuffleSky, blocked: !!modal || browseOpen || !canShuffle } })
  useEffect(() => {
    let sx = 0, sy = 0, active = false
    const start = (e: TouchEvent) => {
      active = !swipeRef.current.blocked
        && !(e.target as Element | null)?.closest?.('[data-planet], button, a, input')
      sx = e.touches[0].clientX; sy = e.touches[0].clientY
    }
    const end = (e: TouchEvent) => {
      if (!active) return
      active = false
      const dx = e.changedTouches[0].clientX - sx
      const dy = e.changedTouches[0].clientY - sy
      if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) return
      swipeRef.current.shuffle()
    }
    window.addEventListener('touchstart', start, { passive: true })
    window.addEventListener('touchend', end, { passive: true })
    return () => { window.removeEventListener('touchstart', start); window.removeEventListener('touchend', end) }
  }, [])

  const planets = useMemo(() => {
    const n = visiblePolls.length
    if (n === 0) return []
    const { left, right, top, bottom, W, H, hasAsk, askX, askY, density, area } = arena

    // Size by votes, then shrink together so every planet fits without overlapping
    const minR = vw < 480 ? 90  : vw < 768 ? 115 : 140
    const maxR = vw < 480 ? 135 : vw < 768 ? 170 : 210
    const base = visiblePolls.map(p => Math.min(minR + Math.sqrt(p.voteCount) * 4, maxR))
    const meanBase = base.reduce((s, r) => s + r, 0) / n
    const rFit = Math.sqrt((density * area) / (n * Math.PI))
    const rCap = Math.max(40, Math.min(W / 2, H / 2.32) - 4)
    const scale = Math.min(1, rFit / meanBase)
    const radii = base.map(r => Math.min(r * scale, rCap))
    const amps = visiblePolls.map((p, i) => Math.round(radii[i] * (0.05 + det(p.id, 99) * 0.04)))
    // Each poll gets its own kind of world, fixed by its id. Rings and moons stick out
    // past the disc, so those planets keep that much extra clearance.
    const kinds = visiblePolls.map(p => planetKind(p.id))
    const extras = radii.map((r, i) =>
      kinds[i] === 'ringed' ? r * RING_OVERHANG : kinds[i] === 'moon' ? MOON_ORBIT_GAP + moonSizeFor(r) / 2 : 0)

    // Start on a loose grid across the arena…
    const meanR = radii.reduce((s, r) => s + r, 0) / n
    const cols = Math.max(1, Math.min(n, Math.floor(W / (meanR * 2 + MIN_GAP))))
    const rows = Math.ceil(n / cols)
    const positions = visiblePolls.map((poll, i) => {
      const col = i % cols, row = Math.floor(i / cols)
      const inRow = row === rows - 1 ? n - row * cols : cols
      // A single column zig-zags left/right so tall stacks have room to breathe
      if (cols === 1 && n > 1) {
        return {
          x: i % 2 === 0 ? left + radii[i] + extras[i] : right - radii[i] - extras[i],
          y: top + (H * (row + 0.5)) / rows,
        }
      }
      return {
        x: left + (W * (col + 0.5)) / inRow + (det(poll.id, 11) - 0.5) * radii[i] * 0.3,
        y: top + (H * (row + 0.5)) / rows + (det(poll.id, 22) - 0.5) * radii[i] * 0.3,
      }
    })

    // …then push planets off each other, off the ASK orb, and back inside the walls
    const clamp = (i: number) => {
      const r = radii[i] + extras[i], a = amps[i]
      positions[i].x = Math.min(Math.max(positions[i].x, left + r), Math.max(left + r, right - r))
      positions[i].y = Math.min(Math.max(positions[i].y, top + a + r), Math.max(top + a + r, bottom - a - r))
    }
    for (let i = 0; i < n; i++) clamp(i)
    for (let iter = 0; iter < 300; iter++) {
      let moved = false
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const dx = positions[j].x - positions[i].x
          const dy = positions[j].y - positions[i].y
          const dist = Math.hypot(dx, dy) || 0.001
          const need = radii[i] + radii[j] + pairGap(amps[i], amps[j]) + (extras[i] + extras[j]) * 0.5
          if (dist < need) {
            const over = (need - dist) / 2
            const nx = dx / dist, ny = dy / dist
            positions[i].x -= nx * over; positions[i].y -= ny * over
            positions[j].x += nx * over; positions[j].y += ny * over
            moved = true
          }
        }
        const dx = positions[i].x - askX
        const dy = positions[i].y - askY
        const dist = Math.hypot(dx, dy) || 0.001
        const need = radii[i] + ASK_R + pairGap(amps[i], ASK_AMP)
        if (hasAsk && dist < need) {
          positions[i].x += (dx / dist) * (need - dist)
          positions[i].y += (dy / dist) * (need - dist)
          moved = true
        }
      }
      for (let i = 0; i < n; i++) clamp(i)
      if (!moved) break
    }

    return visiblePolls.map((poll, i) => {
      const r = radii[i]
      const { colorA, colorB } = assignPalette(poll.id)
      const seed = det(poll.id, 99)
      const floatDur  = 4.5 + seed * 3     // 4.5s – 7.5s, a slow breath, each planet different
      const floatDelay = -(seed * floatDur)
      return { poll, r, x: positions[i].x, y: positions[i].y, colorA, colorB, floatDur, floatDelay, amp: amps[i], kind: kinds[i], extra: extras[i] }
    })
  }, [visiblePolls, vw, arena])

  // Calm float — each planet rests at its laid-out spot ("home") and only bobs.
  // A flick sends it gliding; a soft spring brings it home. Planets push each
  // other apart gently instead of bouncing, so a crowded sky never trembles.
  const containerRefs = useRef<(HTMLDivElement | null)[]>([])
  const physicsRef = useRef<{ id: string; x: number; y: number; vx: number; vy: number }[]>([])
  const rafRef = useRef<number | null>(null)
  const hoveredIdxRef = useRef<number | null>(null)
  // A planet being dragged by finger/mouse; released with the drag's velocity (a flick)
  const dragRef = useRef<{
    idx: number; startPX: number; startPY: number; startX: number; startY: number
    lastPX: number; lastPY: number; lastT: number; vx: number; vy: number; moved: boolean
  } | null>(null)
  const suppressClickRef = useRef(false)
  const lastArenaRef = useRef<object | null>(null)

  function planetPointerDown(e: React.PointerEvent<HTMLButtonElement>, idx: number) {
    suppressClickRef.current = false
    const pos = physicsRef.current[idx]
    if (!pos || (e.pointerType === 'mouse' && e.button !== 0)) return
    dragRef.current = {
      idx, startPX: e.clientX, startPY: e.clientY, startX: pos.x, startY: pos.y,
      lastPX: e.clientX, lastPY: e.clientY, lastT: e.timeStamp, vx: 0, vy: 0, moved: false,
    }
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* pointer already gone */ }
  }
  function planetPointerMove(e: React.PointerEvent<HTMLButtonElement>, idx: number) {
    const d = dragRef.current
    const pos = physicsRef.current[idx]
    if (!d || d.idx !== idx || !pos) return
    const dx = e.clientX - d.startPX, dy = e.clientY - d.startPY
    if (!d.moved && Math.hypot(dx, dy) < 8) return   // still a tap
    d.moved = true
    pos.x = d.startX + dx
    pos.y = d.startY + dy
    const dt = Math.max(1, e.timeStamp - d.lastT)
    d.vx = d.vx * 0.5 + ((e.clientX - d.lastPX) / dt) * 16.7 * 0.5   // px per frame, smoothed
    d.vy = d.vy * 0.5 + ((e.clientY - d.lastPY) / dt) * 16.7 * 0.5
    d.lastPX = e.clientX; d.lastPY = e.clientY; d.lastT = e.timeStamp
  }
  function planetPointerUp(e: React.PointerEvent<HTMLButtonElement>, idx: number) {
    const d = dragRef.current
    if (!d || d.idx !== idx) return
    dragRef.current = null
    const pos = physicsRef.current[idx]
    if (!d.moved || !pos) return
    suppressClickRef.current = true   // a drag is not a tap — don't open the poll
    const stale = e.timeStamp - d.lastT > 120   // held still before letting go → no throw
    const cap = (v: number) => Math.max(-MAX_FLICK, Math.min(MAX_FLICK, v))
    pos.vx = stale ? 0 : cap(d.vx)
    pos.vy = stale ? 0 : cap(d.vy)
  }

  useEffect(() => {
    if (planets.length === 0) return
    const { left, right, top, bottom, hasAsk, askX, askY } = arena

    // Keep a planet where it is when the list refreshes (e.g. a live vote arrives) —
    // but if the arena itself changed size, start everyone from the fresh layout
    const sameArena = lastArenaRef.current === arena
    lastArenaRef.current = arena
    const prevList = sameArena ? physicsRef.current : []
    const prev = new Map(prevList.map(s => [s.id, s]))
    const stillHere = new Set(planets.map(p => p.poll.id))
    physicsRef.current = planets.map((p, i) => {
      const old = prev.get(p.poll.id)
      if (old) return old
      // A newcomer floats in from where the planet it replaces just was
      const gone = prevList[i] && !stillHere.has(prevList[i].id) ? prevList[i] : null
      return { id: p.poll.id, x: gone ? gone.x : p.x, y: gone ? gone.y : p.y, vx: 0, vy: 0 }
    })

    const paint = () => physicsRef.current.forEach((pos, i) => {
      const el = containerRefs.current[i]
      if (el && planets[i]) el.style.transform = `translate(${pos.x - planets[i].r}px, ${pos.y - planets[i].r}px)`
    })
    // Paint once right away so nothing sits at the top-left corner waiting for the first frame
    paint()

    // Walls are soft too: a planet that reaches one loses most of its speed
    const walls = (pos: { x: number; y: number; vx: number; vy: number }, r: number, amp: number, extra: number) => {
      const rx = r + extra   // rings and moons need a little more room at the sides
      if (pos.x - rx < left)        { pos.x = left + rx;        pos.vx =  Math.abs(pos.vx) * 0.35 }
      if (pos.x + rx > right)       { pos.x = right - rx;       pos.vx = -Math.abs(pos.vx) * 0.35 }
      if (pos.y - r < top + amp)    { pos.y = top + amp + r;    pos.vy =  Math.abs(pos.vy) * 0.35 }
      if (pos.y + r > bottom - amp) { pos.y = bottom - amp - r; pos.vy = -Math.abs(pos.vy) * 0.35 }
    }

    let last = performance.now()
    const tick = (now: number) => {
      // Same motion on 60Hz and 120Hz screens; a long pause (hidden tab) counts as two frames at most
      const dt = Math.min(2, Math.max(0.25, (now - last) / 16.67))
      last = now
      const state = physicsRef.current
      const dragged = dragRef.current?.moved ? dragRef.current.idx : null
      // A hovered or dragged planet is "held": it stays put and others make room for it
      const held = (i: number) => i === hoveredIdxRef.current || i === dragged

      // 1. Gentle forces: home spring + soft push away from anything too close
      const ax = new Array<number>(state.length).fill(0)
      const ay = new Array<number>(state.length).fill(0)
      for (let i = 0; i < state.length; i++) {
        const pi = planets[i]
        if (!pi) continue
        ax[i] += (pi.x - state[i].x) * HOME_PULL
        ay[i] += (pi.y - state[i].y) * HOME_PULL
        for (let j = i + 1; j < state.length; j++) {
          const pj = planets[j]
          if (!pj) continue
          const dx = state[j].x - state[i].x, dy = state[j].y - state[i].y
          const dist = Math.hypot(dx, dy) || 0.001
          const over = pi.r + pj.r + pairGap(pi.amp, pj.amp) + (pi.extra + pj.extra) * 0.5 - dist
          if (over <= 0) continue
          // If one of the pair is held, the free one takes the whole push
          const f = over * PUSH * (held(i) || held(j) ? 2 : 1)
          const nx = dx / dist, ny = dy / dist
          ax[i] -= nx * f; ay[i] -= ny * f
          ax[j] += nx * f; ay[j] += ny * f
        }
        if (hasAsk) {
          const dx = state[i].x - askX, dy = state[i].y - askY
          const dist = Math.hypot(dx, dy) || 0.001
          const over = pi.r + ASK_R + pairGap(pi.amp, ASK_AMP) - dist
          if (over > 0) { ax[i] += (dx / dist) * over * PUSH * 2; ay[i] += (dy / dist) * over * PUSH * 2 }
        }
      }

      // 2. Move
      const keep = Math.pow(GLIDE, dt)
      state.forEach((pos, i) => {
        const planet = planets[i]
        if (!planet) return
        if (held(i)) {
          pos.vx = 0; pos.vy = 0   // a dragged planet's position is set by the pointer handlers
        } else {
          pos.vx = (pos.vx + ax[i] * dt) * keep
          pos.vy = (pos.vy + ay[i] * dt) * keep
          // Below a crawl, stop completely — this is what keeps a resting sky perfectly still
          if (Math.abs(pos.vx) < 0.01 && Math.abs(ax[i]) < 0.002) pos.vx = 0
          if (Math.abs(pos.vy) < 0.01 && Math.abs(ay[i]) < 0.002) pos.vy = 0
          pos.x += pos.vx * dt
          pos.y += pos.vy * dt
        }
        walls(pos, planet.r, planet.amp, planet.extra)
      })

      paint()
      rafRef.current = requestAnimationFrame(tick)
    }

    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(tick)
    return () => { if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = null } }
  }, [planets, arena])

  // AI-agent votes for the poll on screen — a separate tally, fetched only once
  // the person has voted and is looking at the result.
  const resultPollId = modal?.phase === 'result' ? modal.poll.id : null
  useEffect(() => {
    if (!resultPollId) return
    let cancelled = false
    fetch(`/api/agents/tally?poll_id=${resultPollId}`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled && d && typeof d.total === 'number') setAiTally({ pollId: resultPollId, a: d.a, b: d.b, total: d.total }) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [resultPollId])

  // After voting: the next poll this browser hasn't answered yet, in the current order
  const nextPoll = modal
    ? sortedPolls.find(p => p.id !== modal.poll.id && !votedMap[p.id]) ?? null
    : null

  const totalVotes = polls.reduce((s, p) => s + p.voteCount, 0)
  const trendingId = useMemo(() => trendingPollId(polls), [polls])
  const ch = channel || 'global'

  const stayOpenRef = useRef(false)   // true while the open poll came from a shared link
  function startCountdown() {
    if (stayOpenRef.current) return   // the verdict is the destination — don't close it
    if (countdownRef.current) clearInterval(countdownRef.current)
    setCountdown(25)
    let remaining = 25
    countdownRef.current = setInterval(() => {
      remaining--
      setCountdown(remaining)
      if (remaining <= 0) {
        clearInterval(countdownRef.current!)
        countdownRef.current = null
        setModal(null)
      }
    }, 1000)
  }

  function closeModal() {
    if (countdownRef.current) { clearInterval(countdownRef.current); countdownRef.current = null }
    setVoteError('')
    setModal(null)
  }

  async function openModal(poll: PollData, colorA: string, colorB: string, replace = false, viaLink = false) {
    if (modal && !replace) return
    stayOpenRef.current = viaLink
    if (countdownRef.current) { clearInterval(countdownRef.current); countdownRef.current = null }
    setVoteError('')
    setShareCopied(false)
    if (showHint) dismissHint()
    const stored = typeof window !== 'undefined' ? localStorage.getItem(`voted_${poll.id}`) : null
    if (stored) {
      // Verify the vote still exists in DB — admin may have deleted it
      const { choice } = JSON.parse(stored) as { choice: 1 | 2 }
      const { count } = await supabase
        .from('votes').select('id', { count: 'exact', head: true })
        .eq('poll_id', poll.id)
      if ((count ?? 0) === 0) {
        // DB was cleared — stale localStorage, let them vote again
        localStorage.removeItem(`voted_${poll.id}`)
      } else {
        setModal({ poll, colorA, colorB, phase: 'result', voted: choice, totals: poll.totals, viaLink })
        startCountdown()
        // Lazy-load breakdown
        fetchBreakdown(poll.id).then(breakdown => {
          setModal(prev => prev ? { ...prev, breakdown } : null)
        })
        return
      }
    }
    setModal({ poll, colorA, colorB, phase: 'expanding', viaLink })
    setTimeout(() => setModal(prev => prev ? { ...prev, phase: 'choosing' } : null), 750)
  }

  async function changeVote(newChoice: 1 | 2) {
    if (!modal || !modal.voted || modal.voted === newChoice) return
    const stored = localStorage.getItem(`voted_${modal.poll.id}`)
    if (!stored) return
    const parsed = JSON.parse(stored) as { ts: number; changed?: boolean }
    if (parsed.changed) { alert('You\'ve already changed your vote once.'); return }
    if (Date.now() - parsed.ts > 5 * 60 * 1000) { alert('Vote change window (5 min) has passed.'); return }
    const fp = await ensureFingerprint()
    const res = await fetch('/api/vote', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ poll_id: modal.poll.id, choice: newChoice, fingerprint: fp }),
    })
    const result = await res.json()
    if (!res.ok) {
      alert(result.error || 'Failed to change vote')
      return
    }
    // Adjust totals
    const t = modal.totals ?? modal.poll.totals
    const adjusted = {
      a: t.a + (newChoice === 1 ? 1 : -1),
      b: t.b + (newChoice === 2 ? 1 : -1),
      total: t.total,
    }
    localStorage.setItem(`voted_${modal.poll.id}`, JSON.stringify({ choice: newChoice, ts: parsed.ts, changed: true }))
    const breakdown = await fetchBreakdown(modal.poll.id)
    setModal(prev => prev ? { ...prev, voted: newChoice, totals: adjusted, breakdown } : null)
  }

  async function handleShare() {
    if (!modal) return
    const url = `${window.location.origin}/p/${modal.poll.id}`
    try {
      await navigator.clipboard.writeText(url)
      setShareCopied(true)
      setTimeout(() => setShareCopied(false), 2500)
    } catch {
      // Fallback: select text in a temp input
      const ta = document.createElement('textarea')
      ta.value = url; document.body.appendChild(ta)
      ta.select(); document.execCommand('copy')
      document.body.removeChild(ta)
      setShareCopied(true)
      setTimeout(() => setShareCopied(false), 2500)
    }
  }

  async function submitVote(choice: 1 | 2) {
    if (!modal || modal.phase !== 'choosing' || pendingRef.current) return
    // Show the tap landed straight away: the chosen side lights up while the vote is sent
    pendingRef.current = true
    setPendingChoice(choice)
    setVoteError('')
    // Haptic feedback — subtle tap (supported on mobile)
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(20)
    }
    try {
      const fp = await ensureFingerprint()
      if (!fp) throw new Error('no fingerprint')
      const optimistic = {
        a: modal.poll.totals.a + (choice === 1 ? 1 : 0),
        b: modal.poll.totals.b + (choice === 2 ? 1 : 0),
        total: modal.poll.totals.total + 1,
      }
      const res = await fetch('/api/vote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          poll_id: modal.poll.id,
          choice,
          fingerprint: fp,
        }),
      })
      const result = await res.json()
      if (!res.ok) {
        // Already voted from another browser/device — show result anyway
        if (result.error === 'Already voted') {
          localStorage.setItem(`voted_${modal.poll.id}`, JSON.stringify({ choice, ts: Date.now() }))
          const breakdown = await fetchBreakdown(modal.poll.id)
          setModal(prev => prev ? { ...prev, phase: 'result', voted: choice, totals: modal.poll.totals, breakdown } : null)
          startCountdown()
          return
        }
        setVoteError(result.error || 'Could not count your vote.')
        return
      }
      // Always show demographic confirm step — prefill if we have saved values
      const savedDemo = typeof window !== 'undefined' ? localStorage.getItem('majority_demo') : null
      const parsed = savedDemo ? JSON.parse(savedDemo) : null
      setDemoAge(parsed?.age != null ? String(parsed.age) : '')
      setDemoGender(parsed?.gender ?? '')
      setDemoError('')
      setModal(prev => prev ? { ...prev, phase: 'demographic', voted: choice, totals: optimistic } : null)
    } catch {
      // Offline, blocked script, or the server didn't answer
      setVoteError('Could not count your vote. Check your connection and tap again.')
    } finally {
      pendingRef.current = false
      setPendingChoice(null)
    }
  }

  async function submitDemographic() {
    const ageNum = parseInt(demoAge)
    if (!demoAge || ageNum < 1 || ageNum > 120) { setDemoError('Please enter a valid age.'); return }
    if (!demoGender) { setDemoError('Please select your gender.'); return }
    if (!modal) return
    setDemoError(''); setDemoSubmitting(true)
    const fp = await ensureFingerprint()
    localStorage.setItem('majority_demo', JSON.stringify({ age: ageNum, gender: demoGender }))
    localStorage.setItem(`voted_${modal.poll.id}`, JSON.stringify({ choice: modal.voted, ts: Date.now() }))
    await fetch('/api/update-demographic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ poll_id: modal.poll.id, fingerprint: fp, age: ageNum, gender: demoGender }),
    })
    const breakdown = await fetchBreakdown(modal.poll.id)
    setModal(prev => prev ? { ...prev, phase: 'result', breakdown } : null)
    setDemoSubmitting(false)
    startCountdown()
  }

  // Shared-link voters may skip age and gender: the vote is already counted
  async function skipDemographic() {
    if (!modal || demoSubmitting) return
    setDemoError(''); setDemoSubmitting(true)
    localStorage.setItem(`voted_${modal.poll.id}`, JSON.stringify({ choice: modal.voted, ts: Date.now() }))
    const breakdown = await fetchBreakdown(modal.poll.id)
    setModal(prev => prev ? { ...prev, phase: 'result', breakdown } : null)
    setDemoSubmitting(false)
    startCountdown()
  }

  // Copy the verdict as a sentence with the link, to paste back into the chat
  const [resultCopied, setResultCopied] = useState(false)
  async function handleShareResult(verdict: string) {
    if (!modal) return
    const text = `${modal.poll.question} ${verdict} ${window.location.origin}/p/${modal.poll.id}`
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text; document.body.appendChild(ta)
      ta.select(); document.execCommand('copy')
      document.body.removeChild(ta)
    }
    setResultCopied(true)
    setTimeout(() => setResultCopied(false), 2500)
  }

  const serif = '"Cormorant Garamond", Georgia, "Times New Roman", serif'
  const textColor = day ? '#2a1a5e' : '#f5f0e8'
  const subColor  = day ? '#7a6a9e' : '#b0a8cc'
  const bgGradient = day
    ? 'linear-gradient(160deg, #d6e9f5 0%, #f3e5d0 60%, #ffd9b8 100%)'
    : 'linear-gradient(160deg, #1a0e3a 0%, #2d1b5e 45%, #1e1040 100%)'

  function renderHeadline() {
    const template = t(ch, 'home.headline')
    const theWord = t(ch, 'home.headline.the')
    if (theWord && template.includes('{the}')) {
      const parts = template.split('{the}')
      return <>{parts[0]}<em style={{
        fontStyle: 'italic',
        background: day
          ? 'linear-gradient(135deg, #ff9100, #ff5252)'
          : 'linear-gradient(135deg, #b69aff, #66d4ff)',
        WebkitBackgroundClip: 'text', backgroundClip: 'text',
        WebkitTextFillColor: 'transparent', color: 'transparent',
      }}>{theWord}</em>{parts[1]}</>
    }
    return template
  }

  return (
    <div style={{ width: '100vw', height: '100dvh', overflow: 'hidden', position: 'relative', background: bgGradient }}>

      {/* Atmospheric depth: nebula clouds drift in the background */}
      <Nebula vw={vw} vh={vh} day={day} />

      {!day && <Stars vw={vw} vh={vh} />}

      {/* Pull-to-refresh indicator */}
      {(pullDist > 0 || refreshing) && (
        <div style={{
          position: 'fixed', top: pullDist - 30, left: '50%',
          transform: 'translateX(-50%)', zIndex: 150,
          width: 36, height: 36, borderRadius: '50%',
          background: day ? 'rgba(255,255,255,0.85)' : 'rgba(20,20,35,0.85)',
          border: `1px solid ${day ? 'rgba(42,26,94,0.15)' : 'rgba(245,240,232,0.15)'}`,
          backdropFilter: 'blur(12px)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          color: textColor, fontSize: 16,
          boxShadow: '0 4px 16px rgba(0,0,0,0.15)',
          transition: refreshing ? 'top 0.25s ease' : 'none',
        }}>
          <span style={{
            display: 'inline-block',
            animation: refreshing ? 'planetFloat 0.8s linear infinite' : 'none',
            transform: refreshing ? 'none' : `rotate(${pullDist * 3}deg)`,
            transition: refreshing ? 'none' : 'transform 0.05s linear',
          }}>↓</span>
        </div>
      )}

      <div style={{
        // Phones: sits in the header gap so it doesn't cover the headline or chips
        position: 'absolute', top: vw < 480 ? 6 : '10%', right: vw < 480 ? '32%' : '5%',
        width: vw < 480 ? 70 : day ? 140 : 120,
        height: vw < 480 ? 70 : day ? 140 : 120,
        borderRadius: '50%',
        background: day
          ? 'radial-gradient(circle, #ffe7b8 0%, #ffb05a 65%, transparent 100%)'
          : 'radial-gradient(circle, #f8eecf 0%, #e0c688 55%, transparent 100%)',
        filter: 'blur(2px)', opacity: 0.9, pointerEvents: 'none',
      }} />

      {/* Header */}
      <div style={{
        position: 'fixed', top: 0, left: 0, right: 0, zIndex: 100,
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: vw < 480 ? '14px 16px' : '20px 28px', pointerEvents: 'none',
      }}>
        <div style={{ pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
          <svg width="28" height="20" viewBox="0 0 32 22" fill="none" style={{ opacity: 0.9 }}>
            <ellipse cx="16" cy="11" rx="14" ry="5" stroke={textColor} strokeWidth="1.5" fill="none" opacity="0.5"
              style={{ clipPath: 'inset(50% 0 0 0)' }} />
            <circle cx="16" cy="11" r="8" fill={textColor} opacity="0.92" />
            <ellipse cx="16" cy="11" rx="14" ry="5" stroke={textColor} strokeWidth="1.5" fill="none" opacity="0.85"
              style={{ clipPath: 'inset(0 0 50% 0)' }} />
          </svg>
          <h1 style={{ fontSize: vw < 480 ? 20 : 26, fontWeight: 700, color: textColor, margin: 0, fontFamily: serif }}>Majority</h1>
        </div>
        <div style={{ display: 'flex', gap: vw < 480 ? 6 : 10, alignItems: 'center', pointerEvents: 'auto' }}>
          {channel && CHANNELS_ENABLED && (
            <div style={{ position: 'relative' }}>
              <button
                onClick={() => setShowChannelDropdown(v => !v)}
                style={{
                  background: 'none', cursor: 'pointer',
                  color: textColor, fontSize: 13, fontWeight: 500,
                  padding: vw < 480 ? '7px 10px' : '9px 14px', borderRadius: 100,
                  border: `1px solid ${day ? 'rgba(42,26,94,0.2)' : 'rgba(245,240,232,0.2)'}`,
                  display: 'flex', alignItems: 'center', gap: 4,
                  fontFamily: 'inherit',
                }}
              >
                <span style={{ fontSize: 16 }}>{getChannel(channel).flag}</span>
                {vw >= 480 && <span>{getChannel(channel).name}</span>}
              </button>
              {showChannelDropdown && (
                <div style={{
                  position: 'absolute', top: '110%', right: 0,
                  background: day ? 'rgba(255,255,255,0.95)' : 'rgba(15,12,35,0.95)',
                  border: `1px solid ${day ? 'rgba(42,26,94,0.12)' : 'rgba(245,240,232,0.12)'}`,
                  borderRadius: 16, padding: '8px', zIndex: 200,
                  backdropFilter: 'blur(20px)',
                  minWidth: 200, maxHeight: 360, overflowY: 'auto',
                  boxShadow: '0 8px 32px rgba(0,0,0,0.15)',
                }}>
                  {CHANNELS.map(c => (
                    <button key={c.id} onClick={() => { handleChannelSelect(c.id); setShowChannelDropdown(false) }}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10,
                        width: '100%', padding: '10px 12px', borderRadius: 10,
                        border: 'none', background: channel === c.id
                          ? (day ? 'rgba(42,26,94,0.08)' : 'rgba(245,240,232,0.08)')
                          : 'transparent',
                        cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
                      }}>
                      <span style={{ fontSize: 18 }}>{c.flag}</span>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600, color: textColor }}>{c.name}</div>
                        <div style={{ fontSize: 11, color: day ? '#7a6a9e' : '#b0a8cc' }}>{c.language}</div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {/* My polls — hidden on mobile to save space */}
          {vw >= 480 && (
            <a href="/dashboard" style={{
              color: textColor, fontSize: 13, fontWeight: 500, textDecoration: 'none',
              padding: '9px 18px', borderRadius: 100,
              border: `1px solid ${day ? 'rgba(42,26,94,0.2)' : 'rgba(245,240,232,0.2)'}`,
            }}>
              {t(ch, 'nav.mypolls')}
            </a>
          )}
          {/* Ask — hidden on mobile (ASK planet handles it) */}
          {vw >= 480 && (
            <a href="/create" style={{
              background: day ? 'rgba(42,26,94,0.85)' : 'rgba(245,240,232,0.12)',
              color: day ? '#fff' : textColor,
              border: `1px solid ${day ? 'transparent' : 'rgba(245,240,232,0.3)'}`,
              padding: '9px 22px', borderRadius: 100,
              fontSize: 13, fontWeight: 600, textDecoration: 'none',
            }}>
              {t(ch, 'nav.ask')}
            </a>
          )}
          {/* Day/night toggle */}
          <button
            onClick={() => setDayNightOverride(!day)}
            aria-label="Toggle day/night"
            style={{
              background: day ? 'rgba(42,26,94,0.1)' : 'rgba(245,240,232,0.1)',
              border: `1px solid ${day ? 'rgba(42,26,94,0.2)' : 'rgba(245,240,232,0.2)'}`,
              borderRadius: 100, padding: vw < 480 ? '6px 8px' : '7px 12px',
              cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6,
              backdropFilter: 'blur(8px)',
              transition: 'background 0.3s',
            }}
          >
            <span style={{ fontSize: 14 }}>{day ? '☀️' : '🌙'}</span>
            {vw >= 480 && (
              <div style={{
                width: 32, height: 18, borderRadius: 100,
                background: day ? 'rgba(42,26,94,0.3)' : 'rgba(245,240,232,0.3)',
                position: 'relative', transition: 'background 0.3s',
              }}>
                <div style={{
                  position: 'absolute', top: 2, left: day ? 14 : 2,
                  width: 14, height: 14, borderRadius: '50%',
                  background: day ? '#2a1a5e' : '#f5f0e8',
                  transition: 'left 0.25s cubic-bezier(0.4,0,0.2,1)',
                }} />
              </div>
            )}
          </button>
        </div>
      </div>

      {/* Hero text */}
      {!loading && (
        <div ref={heroRef} style={{
          position: 'absolute', top: vw < 480 ? 66 : 'max(72px, 10%)', left: 0, right: 0,
          display: 'flex', flexDirection: 'column', alignItems: 'center',
          gap: vw < 480 ? 6 : 8, padding: vw < 480 ? '0 16px' : '0 24px',
          pointerEvents: 'none', zIndex: 10,
        }}>
          <div style={{
            display: 'flex', alignItems: 'center', gap: 10,
            fontSize: 11, fontWeight: 600, letterSpacing: '0.12em',
            color: subColor, textTransform: 'uppercase',
          }}>
            <span style={{
              width: 7, height: 7, borderRadius: '50%', background: '#4ade80',
              boxShadow: '0 0 6px #4ade80', display: 'inline-block', flexShrink: 0,
            }} />
            {t(ch, day ? 'home.status.day' : 'home.status.night')} · {t(ch, 'home.status.live')} · {formatVotes(totalVotes)} {t(ch, 'home.status.voting')}
          </div>

          <div style={{
            fontFamily: serif,
            fontSize: vw < 480 ? 'clamp(28px, 8.4vw, 34px)' : 'clamp(34px, 6vw, 76px)',
            fontWeight: 400, color: textColor,
            textAlign: 'center', lineHeight: 1.08,
            maxWidth: 700,
          }}>
            {renderHeadline()}
          </div>

          {/* Subtext — dropped on phones so the planets get the room */}
          {vw >= 480 && (
            <p style={{
              fontSize: 'clamp(13px, 1.6vw, 15px)', color: subColor,
              textAlign: 'center', maxWidth: 400, lineHeight: 1.65, margin: 0,
            }}>
              {t(ch, 'home.subtext')}
            </p>
          )}

          {/* The reason this site exists: settle an argument */}
          <button
            onClick={() => router.push('/create')}
            style={{
              pointerEvents: 'auto', marginTop: vw < 480 ? 2 : 8,
              background: day ? 'rgba(42,26,94,0.92)' : 'rgba(245,240,232,0.94)',
              color: day ? '#fff' : '#1a0e3a', border: 'none',
              borderRadius: 100, padding: vw < 480 ? '9px 16px' : '11px 22px',
              fontSize: vw < 480 ? 13 : 14, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
              whiteSpace: 'nowrap', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis',
              boxShadow: day ? '0 8px 24px rgba(42,26,94,0.22)' : '0 8px 24px rgba(0,0,0,0.35)',
            }}
          >
            {t(ch, vw < 480 ? 'home.argue.short' : 'home.argue')} →
          </button>

          {/* Sort filter chips */}
          {polls.length > 0 && (
            <div style={{
              display: 'flex', gap: vw < 480 ? 5 : 8, marginTop: vw < 480 ? 6 : 14,
              pointerEvents: 'auto', flexWrap: 'wrap', justifyContent: 'center',
            }}>
              {([
                { id: 'trending', icon: '🔥', label: 'Trending' },
                { id: 'new', icon: '✨', label: 'New' },
                { id: 'top', icon: '📊', label: 'Top' },
              ] as const).map(opt => {
                const active = sortMode === opt.id
                return (
                  <button key={opt.id} onClick={() => setSortMode(opt.id)} style={{
                    background: active
                      ? (day ? 'rgba(42,26,94,0.9)' : 'rgba(245,240,232,0.15)')
                      : 'transparent',
                    color: active ? (day ? '#fff' : textColor) : subColor,
                    border: `1px solid ${
                      active
                        ? (day ? 'transparent' : 'rgba(245,240,232,0.3)')
                        : (day ? 'rgba(42,26,94,0.18)' : 'rgba(245,240,232,0.18)')
                    }`,
                    borderRadius: 100, padding: vw < 480 ? '7px 10px' : '7px 14px',
                    fontSize: 12, fontWeight: active ? 700 : 500,
                    cursor: 'pointer', fontFamily: 'inherit',
                    display: 'flex', alignItems: 'center', gap: vw < 480 ? 4 : 5,
                    transition: 'all 0.18s ease',
                  }}>
                    <span style={{ fontSize: 13 }}>{opt.icon}</span>
                    {opt.label}
                  </button>
                )
              })}
              {vw < 480 && (
                <button onClick={() => setBrowseOpen(true)} aria-label="Search & browse polls" style={{
                  background: 'transparent', color: subColor,
                  border: `1px solid ${day ? 'rgba(42,26,94,0.18)' : 'rgba(245,240,232,0.18)'}`,
                  borderRadius: 100, padding: '7px 10px',
                  fontSize: 12, fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit',
                  display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap',
                }}>
                  <span style={{ fontSize: 13 }}>🔍</span>
                  {polls.length > arena.maxPlanets ? `All ${polls.length}` : 'All'}
                </button>
              )}
            </div>
          )}

          {/* Browse all polls — always available when there's anything to browse */}
          {/* Shuffle — a fresh set of planets, unanswered polls first */}
          {canShuffle && (
            <button
              onClick={shuffleSky}
              style={{
                pointerEvents: 'auto', marginTop: vw < 480 ? 2 : 6,
                background: day ? 'rgba(255,255,255,0.55)' : 'rgba(245,240,232,0.1)',
                border: `1px solid ${day ? 'rgba(42,26,94,0.18)' : 'rgba(245,240,232,0.22)'}`,
                color: textColor, fontSize: 12, fontWeight: 600,
                borderRadius: 100, padding: '7px 16px', cursor: 'pointer', fontFamily: 'inherit',
                display: 'flex', alignItems: 'center', gap: 6,
                backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
              }}
            >
              <span style={{ fontSize: 13 }}>🔀</span>
              {t(ch, 'home.shuffle')}
            </button>
          )}

          {polls.length > 0 && vw >= 480 && (
            <button
              onClick={() => setBrowseOpen(true)}
              style={{
                marginTop: 10, pointerEvents: 'auto',
                background: 'none', border: 'none',
                color: subColor, fontSize: 12, fontWeight: 600,
                cursor: 'pointer', fontFamily: 'inherit',
                padding: '4px 8px',
                display: 'flex', alignItems: 'center', gap: 6,
                textDecoration: 'underline', textDecorationStyle: 'dotted',
                textUnderlineOffset: 4, opacity: 0.85,
              }}
            >
              {polls.length > arena.maxPlanets
                ? `Browse all ${polls.length} polls`
                : `Search & browse polls`}
              <span style={{ fontSize: 13 }}>→</span>
            </button>
          )}
        </div>
      )}

      {loading && (
        <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          {/* Skeleton planets — pulsing ghost circles in the same area */}
          {[0, 1, 2, 3].map(i => {
            const size = 120 + (i % 2) * 50
            const x = 12 + i * 22 + (i % 2) * 4
            const y = 52 + (i % 2) * 12
            return (
              <div key={i} style={{
                position: 'absolute',
                left: `${x}%`, top: `${y}%`,
                width: size, height: size, borderRadius: '50%',
                transform: 'translate(-50%, -50%)',
                background: day ? 'rgba(42,26,94,0.07)' : 'rgba(245,240,232,0.05)',
                animation: `cosmosTwinkle 1.8s ease-in-out ${i * 0.15}s infinite`,
              }} />
            )
          })}
          <div style={{
            position: 'absolute', inset: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            gap: 10, color: subColor, fontSize: 13, opacity: 0.7,
          }}>
            Aligning the planets…
          </div>
        </div>
      )}

      {!loading && fetchError && (
        <div style={{
          position: 'absolute', inset: 0,
          display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center',
          gap: 14, padding: '0 24px', textAlign: 'center',
        }}>
          <p style={{ margin: 0, color: textColor, fontSize: 22, fontWeight: 600, fontFamily: serif }}>
            Lost contact with the cosmos
          </p>
          <p style={{ margin: 0, color: subColor, fontSize: 14, maxWidth: 320, lineHeight: 1.55 }}>
            We couldn&apos;t load the polls right now. Check your connection and try again.
          </p>
          <button onClick={() => setRetryKey(k => k + 1)} style={{
            background: day ? '#2a1a5e' : '#f5f0e8',
            color: day ? '#fff' : '#1a0e3a',
            border: 'none', borderRadius: 100,
            padding: '12px 28px', fontSize: 14, fontWeight: 700,
            cursor: 'pointer', fontFamily: 'inherit', marginTop: 4,
          }}>
            Try again
          </button>
        </div>
      )}

      {!loading && !fetchError && polls.length === 0 && (
        <div style={{
          position: 'absolute', inset: 0,
          display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center',
          gap: 14, padding: '0 24px', textAlign: 'center',
        }}>
          <div style={{ fontSize: 56, opacity: 0.6 }}>🌌</div>
          <p style={{ margin: 0, color: textColor, fontSize: 22, fontWeight: 600, fontFamily: serif }}>
            {channel && channel !== 'global' ? 'Quiet in here' : 'The cosmos is empty'}
          </p>
          <p style={{ margin: 0, color: subColor, fontSize: 14, maxWidth: 320, lineHeight: 1.55 }}>
            {channel && channel !== 'global'
              ? `No polls yet in ${getChannel(channel).name}. Switch to Global to see all polls, or be the first to ask.`
              : 'No polls yet. Be the first to ask the world something.'}
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
            {channel && channel !== 'global' && (
              <button onClick={() => handleChannelSelect('global')} style={{
                background: 'transparent',
                color: textColor,
                border: `1px solid ${day ? 'rgba(42,26,94,0.25)' : 'rgba(245,240,232,0.25)'}`,
                borderRadius: 100, padding: '12px 24px', fontSize: 14,
                fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
              }}>
                🌍 Switch to Global
              </button>
            )}
            <button onClick={() => router.push('/create')} style={{
              background: day ? '#2a1a5e' : '#f5f0e8',
              color: day ? '#fff' : '#1a0e3a',
              border: 'none', borderRadius: 100,
              padding: '12px 28px', fontSize: 14, fontWeight: 700,
              cursor: 'pointer', fontFamily: 'inherit',
              boxShadow: day ? '0 8px 24px rgba(42,26,94,0.25)' : '0 8px 24px rgba(0,0,0,0.4)',
            }}>
              + Ask the world
            </button>
          </div>
        </div>
      )}

      {/* Planet cluster */}
      {!loading && polls.length > 0 && (
        <div style={{
          position: 'absolute', inset: 0, zIndex: 5,
          transform: `translate3d(${mouse.x * 18}px, ${mouse.y * 10}px, 0)`,
          transition: 'transform 0.4s cubic-bezier(0.2,0.8,0.2,1)',
        }}>
          {planets.map(({ poll, r, colorA, colorB, floatDur, floatDelay, amp, kind }, idx) => {
            const mid = mixHex(colorA, colorB)
            const gradient = `radial-gradient(circle at 35% 32%, ${colorA} 0%, ${mid} 52%, ${colorB} 100%)`
            // Already voted here → neutral "voted" ring. No numbers on the planet:
            // results stay inside the poll so the sky never nudges anyone's opinion.
            const hasVoted = !!votedMap[poll.id]
            const ringW = r < 90 ? 3 : 4
            const lookSeed = det(poll.id, 78)
            const saturnRing: React.CSSProperties = {
              position: 'absolute', left: `${-RING_OVERHANG * 50}%`, right: `${-RING_OVERHANG * 50}%`, top: '38%', bottom: '38%',
              borderRadius: '50%', pointerEvents: 'none',
              border: `${r < 90 ? 3 : 4}px solid rgba(255,255,255,0.6)`,
              transform: `rotate(${-24 + lookSeed * 14}deg)`,
            }
            const moonSize = moonSizeFor(r)
            return (
              // Outer div: RAF moves this via transform (drift/bounce)
              <div
                key={poll.id}
                ref={el => { containerRefs.current[idx] = el }}
                style={{
                  position: 'absolute', left: 0, top: 0,
                  width: r * 2, height: r * 2,
                  zIndex: 5, pointerEvents: 'none',
                }}
              >
                {/* Arrives with a pop, leaves by flying off (see changeSky) */}
                <div style={{
                  position: 'absolute', inset: 0,
                  animation: leaving.has(poll.id)
                    ? 'planetOut 0.45s ease-in forwards'
                    : `planetIn 0.6s cubic-bezier(0.2, 0.9, 0.3, 1.15) ${idx * 45}ms both`,
                }}>
                {/* NEW badge — polls created within 24h */}
                {poll.created_at && (Date.now() - new Date(poll.created_at).getTime()) < 86400000 && trendingId !== poll.id && (
                  <div style={{
                    position: 'absolute', top: 8, right: 8, zIndex: 2,
                    background: 'linear-gradient(135deg, #ff5252, #ff9100)',
                    color: '#fff', fontSize: 10, fontWeight: 800,
                    letterSpacing: '0.1em', padding: '4px 10px',
                    borderRadius: 100, boxShadow: '0 4px 12px rgba(255,82,82,0.35)',
                    pointerEvents: 'none',
                  }}>
                    NEW
                  </div>
                )}
                {/* TRENDING badge — highest vote velocity, takes priority over NEW */}
                {trendingId === poll.id && (
                  <div style={{
                    position: 'absolute', top: 8, right: 8, zIndex: 2,
                    background: 'linear-gradient(135deg, #f59e0b, #ef4444)',
                    color: '#fff', fontSize: 10, fontWeight: 800,
                    letterSpacing: '0.08em', padding: '4px 10px',
                    borderRadius: 100, boxShadow: '0 4px 14px rgba(245,158,11,0.5)',
                    pointerEvents: 'none',
                    display: 'flex', alignItems: 'center', gap: 4,
                  }}>
                    🔥 TRENDING
                  </div>
                )}
                {/* Inner button: CSS planetFloat handles the vertical bob */}
                <button
                  data-planet
                  onClick={() => {
                    if (suppressClickRef.current) { suppressClickRef.current = false; return }   // was a drag
                    openModal(poll, colorA, colorB)
                  }}
                  aria-label={poll.question}
                  style={{
                    position: 'absolute', inset: 0,
                    borderRadius: '50%', border: 'none', cursor: 'pointer',
                    background: 'transparent',
                    display: 'flex', flexDirection: 'column',
                    alignItems: 'center', justifyContent: 'center',
                    textAlign: 'center', padding: r < 80 ? 8 : 14,
                    ['--amp' as string]: String(amp),
                    animation: `planetFloat ${floatDur}s ease-in-out ${floatDelay}s infinite`,
                    pointerEvents: leaving.has(poll.id) ? 'none' : 'auto', touchAction: 'none',
                  }}
                  onPointerDown={e => planetPointerDown(e, idx)}
                  onPointerMove={e => planetPointerMove(e, idx)}
                  onPointerUp={e => planetPointerUp(e, idx)}
                  onPointerCancel={e => planetPointerUp(e, idx)}
                  onPointerEnter={e => {
                    if (e.pointerType !== 'mouse') return
                    hoveredIdxRef.current = idx; e.currentTarget.style.animationPlayState = 'paused'
                  }}
                  onPointerLeave={e => {
                    if (e.pointerType !== 'mouse') return
                    hoveredIdxRef.current = null; e.currentTarget.style.animationPlayState = 'running'
                  }}
                >
                  {/* Ring, far side — sits behind the planet */}
                  {kind === 'ringed' && <span aria-hidden style={{ ...saturnRing, zIndex: 0 }} />}
                  {/* The planet itself */}
                  <span aria-hidden style={{
                    position: 'absolute', inset: 0, borderRadius: '50%', zIndex: 1, pointerEvents: 'none',
                    background: gradient,
                    boxShadow: `0 0 70px ${colorA}33, 0 0 120px ${colorB}22, 0 8px 32px ${colorA}66, inset 0 -10px 24px rgba(0,0,0,0.18)`,
                  }} />
                  {kind === 'banded' && (
                    <span aria-hidden style={{
                      position: 'absolute', inset: 0, borderRadius: '50%', zIndex: 1, pointerEvents: 'none',
                      background: `repeating-linear-gradient(${Math.round(8 + lookSeed * 24)}deg, rgba(255,255,255,0.13) 0 ${Math.round(r * 0.1)}px, rgba(255,255,255,0) ${Math.round(r * 0.1)}px ${Math.round(r * 0.24)}px, rgba(0,0,0,0.06) ${Math.round(r * 0.24)}px ${Math.round(r * 0.3)}px, rgba(0,0,0,0) ${Math.round(r * 0.3)}px ${Math.round(r * 0.42)}px)`,
                    }} />
                  )}
                  {/* Ring, near side — a faint arc across the lower half */}
                  {kind === 'ringed' && (
                    <span aria-hidden style={{ ...saturnRing, zIndex: 2, opacity: 0.4, clipPath: 'inset(50% 0 0 0)' }} />
                  )}
                  {kind === 'moon' && (
                    <span aria-hidden style={{
                      position: 'absolute', inset: -MOON_ORBIT_GAP, borderRadius: '50%', zIndex: 3, pointerEvents: 'none',
                      animation: `moonOrbit ${Math.round(16 + lookSeed * 12)}s linear ${-Math.round(lookSeed * 16)}s infinite`,
                    }}>
                      <span style={{
                        position: 'absolute', top: -moonSize / 2, left: '50%', marginLeft: -moonSize / 2,
                        width: moonSize, height: moonSize, borderRadius: '50%',
                        background: `radial-gradient(circle at 35% 30%, #fff 0%, ${colorB} 100%)`,
                        boxShadow: '0 0 8px rgba(255,255,255,0.55)',
                      }} />
                    </span>
                  )}
                  {hasVoted && (
                    <span aria-hidden style={{
                      position: 'absolute', inset: 0, borderRadius: '50%', pointerEvents: 'none', zIndex: 2,
                      border: `${ringW}px solid rgba(255,255,255,0.8)`,
                      boxShadow: '0 0 10px rgba(255,255,255,0.35)',
                    }} />
                  )}
                  {/* A live vote just landed here */}
                  {ripples[poll.id] && (
                    <span key={ripples[poll.id]} aria-hidden style={{
                      position: 'absolute', inset: 0, borderRadius: '50%', pointerEvents: 'none', zIndex: 2,
                      border: '2px solid rgba(255,255,255,0.85)',
                      animation: 'voteRipple 1.1s ease-out forwards',
                    }} />
                  )}
                  <span style={{
                    position: 'relative', zIndex: 3,
                    color: '#fff', fontWeight: 700,
                    fontSize: r > 160 ? 16 : r > 130 ? 15 : r > 100 ? 14 : r > 72 ? 13 : 12,
                    lineHeight: 1.35, textShadow: '0 1px 10px rgba(0,0,0,0.4)',
                    display: '-webkit-box', WebkitLineClamp: 4,
                    WebkitBoxOrient: 'vertical', overflow: 'hidden',
                    maxWidth: '82%',
                  }}>
                    {poll.question}
                  </span>
                  {hasVoted ? (
                    <span style={{
                      position: 'relative', zIndex: 3,
                      color: '#fff', fontSize: r > 140 ? 12 : 11,
                      fontWeight: 700, marginTop: 6, letterSpacing: '0.03em',
                      background: 'rgba(0,0,0,0.22)', borderRadius: 100, padding: '3px 9px',
                      textShadow: '0 1px 6px rgba(0,0,0,0.3)', whiteSpace: 'nowrap',
                    }}>
                      ✓ {t(ch, 'home.voted')}
                    </span>
                  ) : poll.voteCount > 0 && (
                    <span style={{
                      position: 'relative', zIndex: 3,
                      color: 'rgba(255,255,255,0.65)',
                      fontSize: r > 140 ? 11 : 10,
                      fontWeight: 500, marginTop: 6,
                      letterSpacing: '0.04em',
                      textShadow: '0 1px 6px rgba(0,0,0,0.3)',
                    }}>
                      {formatVotes(poll.voteCount)} {poll.voteCount === 1 ? 'vote' : 'votes'}
                    </span>
                  )}
                </button>
                </div>
              </div>
            )
          })}

          {/* ASK planet — crystal clear glass orb (larger screens) */}
          {arena.hasAsk && (() => {
            const r = ASK_R
            const dashLen = (2 * Math.PI * (r - 2)) / 12
            return (
              <button
                onClick={() => router.push('/create')}
                aria-label="Ask the world a question"
                style={{
                  position: 'absolute',
                  left: arena.askX - ASK_R, top: arena.askY - ASK_R,
                  width: ASK_R * 2, height: ASK_R * 2,
                  borderRadius: '50%', border: 'none',
                  background: 'radial-gradient(circle at 32% 28%, rgba(255,255,255,0.55) 0%, rgba(220,240,255,0.22) 45%, rgba(180,220,255,0.08) 100%)',
                  backdropFilter: 'blur(12px)',
                  WebkitBackdropFilter: 'blur(12px)',
                  boxShadow: '0 4px 28px rgba(180,220,255,0.35), inset 0 1px 2px rgba(255,255,255,0.6)',
                  cursor: 'pointer', padding: 0,
                  ['--amp' as string]: String(ASK_AMP),
                  animation: 'planetFloat 4.8s ease-in-out -1.4s infinite',
                  zIndex: 6,
                }}
                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.animationPlayState = 'paused' }}
                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.animationPlayState = 'running' }}
              >
                {/* Dashed crystal border ring */}
                <svg width={r * 2} height={r * 2} viewBox={`0 0 ${r * 2} ${r * 2}`} style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
                  <circle
                    cx={r} cy={r} r={r - 2}
                    fill="none"
                    stroke="rgba(255,255,255,0.7)"
                    strokeWidth="1.5"
                    strokeDasharray={`${dashLen * 0.5} ${dashLen * 0.5}`}
                    strokeLinecap="round"
                  />
                </svg>
                {/* Content */}
                <div style={{
                  position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
                  alignItems: 'center', justifyContent: 'center', gap: 3,
                }}>
                  <span style={{ color: '#fff', fontSize: 26, fontWeight: 300, lineHeight: 1, opacity: 0.95, textShadow: '0 1px 8px rgba(100,180,255,0.6)' }}>+</span>
                  <span style={{ color: '#fff', fontSize: 12, fontWeight: 800, letterSpacing: '0.14em', textTransform: 'uppercase', textShadow: '0 1px 8px rgba(100,180,255,0.5)' }}>
                    ASK
                  </span>
                  <span style={{ color: 'rgba(255,255,255,0.7)', fontSize: 9, fontWeight: 400, letterSpacing: '0.05em' }}>
                    your own
                  </span>
                </div>
              </button>
            )
          })()}
        </div>
      )}

      {/* Poll Modal */}
      {modal && (() => {
        const size = Math.min(vw * 0.78, vh * 0.52, 460)
        const rawTotals = modal.totals ?? modal.poll.totals
        // If total is still 0 but we know who voted, show 1 vote
        const totals = (rawTotals.total === 0 && modal.voted)
          ? { a: modal.voted === 1 ? 1 : 0, b: modal.voted === 2 ? 1 : 0, total: 1 }
          : rawTotals
        const pctA = totals.total > 0 ? Math.round(totals.a / totals.total * 100) : 50
        const pctB = totals.total > 0 ? 100 - pctA : 50
        // The verdict, always with the vote count so a small sample can't pass for "the world"
        const voteWord = totals.total === 1 ? 'vote' : 'votes'
        const verdict = totals.a === totals.b
          ? `${t(ch, 'result.tie')} (${totals.total.toLocaleString()} ${voteWord}).`
          : `${t(ch, 'result.majority')} ${totals.a > totals.b ? modal.poll.option_1 : modal.poll.option_2} (${Math.max(pctA, pctB)}% · ${totals.total.toLocaleString()} ${voteWord}).`
        const mid = mixHex(modal.colorA, modal.colorB)
        return (
          <div
            style={{
              position: 'fixed', inset: 0, zIndex: 200,
              display: 'flex', flexDirection: 'column',
              alignItems: 'center', justifyContent: 'flex-start',
              background: 'rgba(0,0,0,0.68)',
              backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)',
              animation: 'cosmosFadeUp 0.3s ease forwards',
              overflowY: 'auto', padding: '32px 16px',
            }}
            onClick={closeModal}
          >
            {/* Close (X) button — top right */}
            <button
              onClick={closeModal}
              aria-label="Close"
              style={{
                position: 'fixed', top: 18, right: 18, zIndex: 210,
                width: 40, height: 40, borderRadius: '50%',
                background: 'rgba(255,255,255,0.12)',
                border: '1px solid rgba(255,255,255,0.18)',
                color: '#fff', fontSize: 20, lineHeight: 1, cursor: 'pointer',
                backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}
            >
              ×
            </button>
            <div
              onClick={e => e.stopPropagation()}
              style={{
                display: 'flex', flexDirection: 'column', alignItems: 'center',
                gap: 18, margin: 'auto', width: '100%', maxWidth: 480,
              }}
            >
              {/* Phase: expanding — big planet with question */}
              {modal.phase === 'expanding' && (
                <div style={{
                  width: size, height: size, borderRadius: '50%',
                  background: `radial-gradient(circle at 35% 32%, ${modal.colorA} 0%, ${mid} 52%, ${modal.colorB} 100%)`,
                  boxShadow: `0 0 120px ${modal.colorA}55, 0 24px 80px ${modal.colorA}88, inset 0 -16px 40px rgba(0,0,0,0.25)`,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  padding: 32, textAlign: 'center',
                  animation: 'cosmosFadeUp 0.4s cubic-bezier(0.2,0.8,0.2,1) forwards',
                }}>
                  <span style={{
                    color: '#fff', fontSize: size > 350 ? 22 : 18,
                    fontWeight: 700, lineHeight: 1.4,
                    textShadow: '0 2px 12px rgba(0,0,0,0.3)',
                  }}>
                    {modal.poll.question}
                  </span>
                </div>
              )}

              {/* Phase: demographic form */}
              {modal.phase === 'demographic' && (() => {
                const cardW = Math.min(vw * 0.88, 380)
                const isDark = !day
                return (
                  <div style={{
                    width: cardW,
                    background: isDark
                      ? 'linear-gradient(160deg, rgba(26,18,58,0.96) 0%, rgba(15,12,35,0.96) 100%)'
                      : 'linear-gradient(160deg, rgba(255,255,255,0.97) 0%, rgba(248,244,255,0.97) 100%)',
                    border: `1px solid ${isDark ? 'rgba(180,160,255,0.15)' : 'rgba(42,26,94,0.1)'}`,
                    borderRadius: 28, padding: '36px 28px 28px',
                    backdropFilter: 'blur(24px)', WebkitBackdropFilter: 'blur(24px)',
                    boxShadow: isDark
                      ? '0 32px 80px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.04)'
                      : '0 24px 60px rgba(42,26,94,0.12), 0 0 0 1px rgba(42,26,94,0.04)',
                    animation: 'cosmosFadeUp 0.38s cubic-bezier(0.2,0.8,0.2,1) forwards',
                  }}>
                    {/* Icon */}
                    <div style={{
                      width: 44, height: 44, borderRadius: '50%', marginBottom: 16,
                      background: isDark
                        ? 'linear-gradient(135deg, #7c4dff, #448aff)'
                        : 'linear-gradient(135deg, #a78bfa, #60a5fa)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 20,
                    }}>
                      🌍
                    </div>
                    <p style={{
                      fontSize: 20, fontWeight: 700, lineHeight: 1.2, margin: '0 0 8px',
                      color: isDark ? '#f0f0f8' : '#1a1a2e',
                      fontFamily: '"Cormorant Garamond", Georgia, serif',
                    }}>
                      {demoAge && demoGender ? 'Still you?' : 'One quick thing'}
                    </p>
                    <p style={{ fontSize: 13, margin: '0 0 28px', lineHeight: 1.5,
                      color: isDark ? 'rgba(200,190,240,0.7)' : 'rgba(42,26,94,0.5)' }}>
                      {demoAge && demoGender
                        ? 'Confirm or correct before we save your vote'
                        : 'Help us show how different groups voted'}
                    </p>

                    {demoError && (
                      <p style={{ color: '#f87171', fontSize: 13, margin: '0 0 16px',
                        background: 'rgba(248,113,113,0.1)', padding: '8px 12px', borderRadius: 10 }}>
                        {demoError}
                      </p>
                    )}

                    {/* Age input */}
                    <div style={{ marginBottom: 12 }}>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600,
                        letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 6,
                        color: isDark ? 'rgba(200,190,240,0.6)' : 'rgba(42,26,94,0.45)' }}>
                        Age
                      </label>
                      <input
                        type="number" value={demoAge}
                        onChange={e => setDemoAge(e.target.value)}
                        placeholder="e.g. 25" min={1} max={120}
                        style={{
                          width: '100%', padding: '13px 16px', fontSize: 15, borderRadius: 14,
                          border: `1.5px solid ${isDark ? 'rgba(180,160,255,0.2)' : 'rgba(42,26,94,0.15)'}`,
                          background: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(42,26,94,0.04)',
                          color: isDark ? '#f0f0f8' : '#1a1a2e', outline: 'none',
                          transition: 'border-color 0.2s',
                        }}
                      />
                    </div>

                    {/* Gender */}
                    <div style={{ marginBottom: 28 }}>
                      <label style={{ display: 'block', fontSize: 11, fontWeight: 600,
                        letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 6,
                        color: isDark ? 'rgba(200,190,240,0.6)' : 'rgba(42,26,94,0.45)' }}>
                        Gender
                      </label>
                      <div style={{ display: 'flex', gap: 8 }}>
                        {(['male', 'female', 'prefer_not_to_say'] as const).map((g) => {
                          const label = g === 'prefer_not_to_say' ? 'Other' : g.charAt(0).toUpperCase() + g.slice(1)
                          const active = demoGender === g
                          return (
                            <button key={g} onClick={() => setDemoGender(g)}
                              style={{
                                flex: 1, padding: '11px 8px', borderRadius: 12, border: 'none',
                                cursor: 'pointer', fontSize: 13, fontWeight: active ? 700 : 500,
                                transition: 'all 0.18s ease',
                                background: active
                                  ? (isDark ? 'linear-gradient(135deg,#7c4dff,#448aff)' : 'linear-gradient(135deg,#2a1a5e,#4a3a8e)')
                                  : (isDark ? 'rgba(255,255,255,0.07)' : 'rgba(42,26,94,0.06)'),
                                color: active ? '#fff' : (isDark ? 'rgba(200,190,240,0.8)' : 'rgba(42,26,94,0.6)'),
                                boxShadow: active ? (isDark ? '0 4px 16px rgba(124,77,255,0.4)' : '0 4px 16px rgba(42,26,94,0.2)') : 'none',
                              }}>
                              {label}
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    <button
                      onClick={submitDemographic} disabled={demoSubmitting}
                      style={{
                        width: '100%', padding: '15px', borderRadius: 100, border: 'none',
                        background: isDark
                          ? 'linear-gradient(135deg, #7c4dff, #448aff)'
                          : 'linear-gradient(135deg, #2a1a5e, #4a3a9e)',
                        color: '#fff', fontSize: 15, fontWeight: 700,
                        cursor: demoSubmitting ? 'default' : 'pointer',
                        opacity: demoSubmitting ? 0.7 : 1,
                        boxShadow: isDark ? '0 8px 32px rgba(124,77,255,0.35)' : '0 8px 24px rgba(42,26,94,0.25)',
                        transition: 'opacity 0.2s, transform 0.15s',
                        letterSpacing: '0.02em',
                      }}
                    >
                      {demoSubmitting ? 'Loading…' : 'Confirm & see results →'}
                    </button>
                    {modal.viaLink && (
                      <button
                        onClick={skipDemographic} disabled={demoSubmitting}
                        style={{
                          display: 'block', width: '100%', marginTop: 12, padding: '8px',
                          background: 'none', border: 'none', cursor: 'pointer', fontFamily: 'inherit',
                          fontSize: 13, fontWeight: 600,
                          color: isDark ? 'rgba(200,190,240,0.8)' : 'rgba(42,26,94,0.6)',
                        }}
                      >
                        {t(ch, 'demo.skip')}
                      </button>
                    )}
                  </div>
                )
              })()}

              {/* Phase: choosing / result — split circle */}
              {(modal.phase === 'choosing' || modal.phase === 'result') && (
                <>
                  <p style={{
                    color: '#fff', fontSize: size > 350 ? 18 : 15, fontWeight: 600,
                    textAlign: 'center', maxWidth: size, margin: 0,
                    textShadow: '0 2px 12px rgba(0,0,0,0.5)', lineHeight: 1.4,
                  }}>
                    {modal.poll.question}
                  </p>
                  {modal.phase === 'result' && (
                    <p style={{
                      color: 'rgba(255,255,255,0.82)', fontSize: 13, fontWeight: 600,
                      textAlign: 'center', maxWidth: size, margin: '-4px 0 0', lineHeight: 1.4,
                    }}>
                      {verdict}
                    </p>
                  )}

                  <div style={{
                    width: size, height: size, borderRadius: '50%',
                    overflow: 'hidden', display: 'flex', position: 'relative',
                    boxShadow: '0 24px 80px rgba(0,0,0,0.5)',
                    animation: modal.phase === 'choosing' ? 'cosmosFadeUp 0.4s cubic-bezier(0.2,0.8,0.2,1) forwards' : undefined,
                  }}>
                    {/* Option A */}
                    <button
                      disabled={modal.phase === 'result' || pendingChoice !== null}
                      onClick={() => submitVote(1)}
                      style={{
                        width: modal.phase === 'result' ? `${pctA}%` : '50%',
                        minWidth: '15%', height: '100%', border: 'none',
                        background: `linear-gradient(160deg, ${modal.colorA}, ${mid})`,
                        cursor: modal.phase === 'choosing' && !pendingChoice ? 'pointer' : 'default',
                        display: 'flex', flexDirection: 'column',
                        alignItems: 'center', justifyContent: 'center',
                        padding: '0 12px', textAlign: 'center',
                        transition: 'width 1s cubic-bezier(0.4,0,0.2,1), filter 0.2s ease, opacity 0.2s ease',
                        overflow: 'hidden',
                        // While the vote is being sent: the tapped side glows, the other steps back
                        filter: pendingChoice === 1 ? 'brightness(1.14) saturate(1.1)' : pendingChoice === 2 ? 'saturate(0.55)' : undefined,
                        opacity: pendingChoice === 2 ? 0.5 : 1,
                      }}
                    >
                      {modal.phase === 'result' && (
                        <span style={{ color: '#fff', fontSize: size > 350 ? 34 : 26, fontWeight: 900, lineHeight: 1 }}>
                          {pctA}%
                        </span>
                      )}
                      <span style={{
                        color: '#fff', fontSize: size > 350 ? 14 : 12, fontWeight: 600,
                        lineHeight: 1.3, marginTop: modal.phase === 'result' ? 6 : 0,
                        textShadow: '0 1px 8px rgba(0,0,0,0.4)',
                      }}>
                        {modal.poll.option_1}
                      </span>
                      {modal.phase === 'result' && modal.voted === 1 && (
                        <span style={{ color: 'rgba(255,255,255,0.8)', fontSize: 10, marginTop: 5 }}>✓ your vote</span>
                      )}
                      {pendingChoice === 1 && (
                        <span style={{ color: '#fff', fontSize: 18, marginTop: 6, lineHeight: 1 }}>✓</span>
                      )}
                    </button>

                    {/* Divider */}
                    <div style={{
                      position: 'absolute',
                      left: modal.phase === 'result' ? `${pctA}%` : '50%',
                      top: '8%', bottom: '8%', width: 2,
                      background: 'rgba(255,255,255,0.45)',
                      transform: 'translateX(-50%)', zIndex: 1,
                      transition: 'left 1s cubic-bezier(0.4,0,0.2,1)',
                    }} />

                    {/* Option B */}
                    <button
                      disabled={modal.phase === 'result' || pendingChoice !== null}
                      onClick={() => submitVote(2)}
                      style={{
                        width: modal.phase === 'result' ? `${pctB}%` : '50%',
                        minWidth: '15%', height: '100%', border: 'none',
                        background: `linear-gradient(160deg, ${mid}, ${modal.colorB})`,
                        cursor: modal.phase === 'choosing' && !pendingChoice ? 'pointer' : 'default',
                        display: 'flex', flexDirection: 'column',
                        alignItems: 'center', justifyContent: 'center',
                        padding: '0 12px', textAlign: 'center',
                        transition: 'width 1s cubic-bezier(0.4,0,0.2,1), filter 0.2s ease, opacity 0.2s ease',
                        overflow: 'hidden',
                        filter: pendingChoice === 2 ? 'brightness(1.14) saturate(1.1)' : pendingChoice === 1 ? 'saturate(0.55)' : undefined,
                        opacity: pendingChoice === 1 ? 0.5 : 1,
                      }}
                    >
                      {modal.phase === 'result' && (
                        <span style={{ color: '#fff', fontSize: size > 350 ? 34 : 26, fontWeight: 900, lineHeight: 1 }}>
                          {pctB}%
                        </span>
                      )}
                      <span style={{
                        color: '#fff', fontSize: size > 350 ? 14 : 12, fontWeight: 600,
                        lineHeight: 1.3, marginTop: modal.phase === 'result' ? 6 : 0,
                        textShadow: '0 1px 8px rgba(0,0,0,0.4)',
                      }}>
                        {modal.poll.option_2}
                      </span>
                      {modal.phase === 'result' && modal.voted === 2 && (
                        <span style={{ color: 'rgba(255,255,255,0.8)', fontSize: 10, marginTop: 5 }}>✓ your vote</span>
                      )}
                      {pendingChoice === 2 && (
                        <span style={{ color: '#fff', fontSize: 18, marginTop: 6, lineHeight: 1 }}>✓</span>
                      )}
                    </button>
                  </div>

                  {modal.phase === 'result' && (
                    <>
                      {/* Demographic breakdown */}
                      {modal.breakdown && totals.total > 0 && (
                        <div style={{
                          display: 'flex', flexDirection: 'column', gap: 12,
                          maxHeight: vh * 0.32, overflowY: 'auto',
                          width: '100%', maxWidth: 380,
                        }}>
                          <DemographicRings
                            title="By gender"
                            rows={[
                              { label: 'Male', a: modal.breakdown.gender.male[1], b: modal.breakdown.gender.male[2] },
                              { label: 'Female', a: modal.breakdown.gender.female[1], b: modal.breakdown.gender.female[2] },
                              { label: 'Other', a: modal.breakdown.gender.prefer_not_to_say[1], b: modal.breakdown.gender.prefer_not_to_say[2] },
                            ]}
                            colorA={modal.colorA} colorB={modal.colorB}
                            textColor="#fff" subColor="rgba(255,255,255,0.6)"
                            cardBg="rgba(255,255,255,0.06)" borderColor="rgba(255,255,255,0.1)"
                          />
                          <DemographicRings
                            title="By age"
                            rows={AGE_GROUPS.map(g => ({
                              label: g.label,
                              a: modal.breakdown!.age[g.label][1],
                              b: modal.breakdown!.age[g.label][2],
                            }))}
                            colorA={modal.colorA} colorB={modal.colorB}
                            textColor="#fff" subColor="rgba(255,255,255,0.6)"
                            cardBg="rgba(255,255,255,0.06)" borderColor="rgba(255,255,255,0.1)"
                          />
                          {/* AI agents — self-declared, never part of the human count above */}
                          {aiTally && aiTally.pollId === modal.poll.id && aiTally.total > 0 && (
                            <DemographicRings
                              title="AI agents · counted separately"
                              rows={[{ label: 'AI agents', a: aiTally.a, b: aiTally.b }]}
                              colorA={modal.colorA} colorB={modal.colorB}
                              textColor="#fff" subColor="rgba(255,255,255,0.6)"
                              cardBg="rgba(255,255,255,0.06)" borderColor="rgba(255,255,255,0.1)"
                            />
                          )}
                        </div>
                      )}

                      {/* Change vote — 5 min window, once only */}
                      {(() => {
                        const stored = typeof window !== 'undefined' ? localStorage.getItem(`voted_${modal.poll.id}`) : null
                        if (!stored) return null
                        const parsed = JSON.parse(stored) as { ts?: number; choice: 1 | 2; changed?: boolean }
                        if (!parsed.ts || parsed.changed) return null
                        const elapsed = Date.now() - parsed.ts
                        if (elapsed > 5 * 60 * 1000) return null
                        const otherChoice = (modal.voted === 1 ? 2 : 1) as 1 | 2
                        const otherLabel = otherChoice === 1 ? modal.poll.option_1 : modal.poll.option_2
                        const minsLeft = Math.ceil((5 * 60 * 1000 - elapsed) / 60000)
                        return (
                          <button
                            onClick={() => changeVote(otherChoice)}
                            style={{
                              background: 'none', border: '1px dashed rgba(255,255,255,0.3)',
                              color: 'rgba(255,255,255,0.75)', fontSize: 12,
                              padding: '8px 16px', borderRadius: 100,
                              cursor: 'pointer', fontFamily: 'inherit',
                            }}
                          >
                            ↻ Change to &ldquo;{otherLabel}&rdquo; · {minsLeft}m
                          </button>
                        )
                      })()}

                      {/* Next unanswered poll + share */}
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
                        {nextPoll && (
                          <button
                            onClick={() => {
                              const next = assignPalette(nextPoll.id)
                              openModal(nextPoll, next.colorA, next.colorB, true)
                            }}
                            style={{
                              background: '#fff', border: '1px solid #fff',
                              color: '#1a0e3a', fontSize: 13, fontWeight: 700,
                              padding: '10px 22px', borderRadius: 100, cursor: 'pointer',
                              boxShadow: '0 6px 20px rgba(0,0,0,0.25)',
                            }}
                          >
                            {t(ch, 'home.next')} →
                          </button>
                        )}
                        <button
                          onClick={handleShare}
                          style={{
                            background: 'rgba(255,255,255,0.12)',
                            border: '1px solid rgba(255,255,255,0.2)',
                            color: '#fff', fontSize: 13, fontWeight: 600,
                            padding: '10px 22px', borderRadius: 100,
                            cursor: 'pointer', backdropFilter: 'blur(10px)',
                            transition: 'background 0.2s',
                          }}
                        >
                          {shareCopied ? '✓ Link copied' : '↗ Share this poll'}
                        </button>
                        <button
                          onClick={() => handleShareResult(verdict)}
                          style={{
                            background: 'rgba(255,255,255,0.12)',
                            border: '1px solid rgba(255,255,255,0.2)',
                            color: '#fff', fontSize: 13, fontWeight: 600,
                            padding: '10px 22px', borderRadius: 100,
                            cursor: 'pointer', backdropFilter: 'blur(10px)',
                            transition: 'background 0.2s',
                          }}
                        >
                          {resultCopied ? `✓ ${t(ch, 'result.copied')}` : t(ch, 'result.share')}
                        </button>
                      </div>

                      <p style={{ color: 'rgba(255,255,255,0.5)', fontSize: 12, margin: 0, textAlign: 'center' }}>
                        {totals.total.toLocaleString()} {voteWord}{modal.viaLink ? '' : ` · closing in ${countdown}s`}
                      </p>
                      <button
                        onClick={async () => {
                          if (!confirm('Report this poll for review?')) return
                          await fetch('/api/report', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ poll_id: modal.poll.id, fingerprint }),
                          })
                          alert('Thanks — we\'ll review it.')
                        }}
                        style={{
                          background: 'none', border: 'none',
                          color: 'rgba(255,255,255,0.35)', fontSize: 11,
                          cursor: 'pointer', textDecoration: 'underline',
                          padding: 0, marginTop: -4,
                        }}
                      >
                        Report poll
                      </button>
                    </>
                  )}
                  {modal.phase === 'choosing' && (
                    pendingChoice ? (
                      <p role="status" style={{
                        color: 'rgba(255,255,255,0.85)', fontSize: 13, fontWeight: 600, margin: 0,
                        display: 'flex', alignItems: 'center', gap: 8,
                      }}>
                        <span aria-hidden style={{
                          width: 14, height: 14, borderRadius: '50%', display: 'inline-block',
                          border: '2px solid rgba(255,255,255,0.3)', borderTopColor: '#fff',
                          animation: 'spin 0.8s linear infinite',
                        }} />
                        {t(ch, 'vote.counting')}
                      </p>
                    ) : voteError ? (
                      <p role="alert" style={{ color: '#fecaca', fontSize: 13, fontWeight: 600, margin: 0, textAlign: 'center', maxWidth: 300 }}>
                        {voteError}
                      </p>
                    ) : (
                      <p style={{ color: 'rgba(255,255,255,0.4)', fontSize: 12, margin: 0 }}>
                        tap a side to vote
                      </p>
                    )
                  )}
                </>
              )}
            </div>
          </div>
        )
      })()}

      {/* Browse all overlay */}
      {browseOpen && (() => {
        const q = browseSearch.trim().toLowerCase()
        const filtered = polls.filter(p => {
          if (!q) return true
          return p.question.toLowerCase().includes(q)
            || p.option_1.toLowerCase().includes(q)
            || p.option_2.toLowerCase().includes(q)
        })
        const scored = filtered.map(p => {
          const ageHours = Math.max(0.5, (Date.now() - new Date(p.created_at).getTime()) / 3600000)
          return {
            poll: p,
            trending: p.voteCount / ageHours,
            newest: new Date(p.created_at).getTime(),
            top: p.voteCount,
          }
        })
        const sorted = (sortMode === 'new'
          ? [...scored].sort((a, b) => b.newest - a.newest)
          : sortMode === 'top'
          ? [...scored].sort((a, b) => b.top - a.top)
          : [...scored].sort((a, b) => b.trending - a.trending)
        ).map(s => s.poll)

        const panelBg = day
          ? 'linear-gradient(180deg, rgba(255,255,255,0.97) 0%, rgba(248,244,255,0.97) 100%)'
          : 'linear-gradient(180deg, rgba(15,12,35,0.97) 0%, rgba(20,15,50,0.97) 100%)'
        const borderC = day ? 'rgba(42,26,94,0.1)' : 'rgba(245,240,232,0.1)'
        const itemBg = day ? 'rgba(42,26,94,0.05)' : 'rgba(255,255,255,0.05)'

        return (
          <div
            onClick={() => setBrowseOpen(false)}
            style={{
              position: 'fixed', inset: 0, zIndex: 220,
              background: 'rgba(0,0,0,0.5)',
              backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)',
              display: 'flex', justifyContent: 'center', alignItems: 'flex-end',
              animation: 'cosmosFadeUp 0.25s ease forwards',
            }}
          >
            <div
              onClick={e => e.stopPropagation()}
              style={{
                width: '100%', maxWidth: 560, height: '92vh', maxHeight: 760,
                background: panelBg, borderRadius: '24px 24px 0 0',
                border: `1px solid ${borderC}`,
                backdropFilter: 'blur(24px)', WebkitBackdropFilter: 'blur(24px)',
                display: 'flex', flexDirection: 'column',
                boxShadow: '0 -16px 60px rgba(0,0,0,0.4)',
              }}
            >
              {/* Header */}
              <div style={{ padding: '20px 20px 12px', borderBottom: `1px solid ${borderC}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                  <h2 style={{
                    margin: 0, fontSize: 22, fontWeight: 700,
                    color: textColor, fontFamily: serif,
                  }}>
                    All polls
                  </h2>
                  <button
                    onClick={() => setBrowseOpen(false)}
                    aria-label="Close"
                    style={{
                      background: 'none', border: 'none', cursor: 'pointer',
                      color: subColor, fontSize: 24, padding: 0,
                      width: 32, height: 32, display: 'flex',
                      alignItems: 'center', justifyContent: 'center',
                    }}
                  >×</button>
                </div>
                {/* Search */}
                <div style={{ position: 'relative' }}>
                  <span style={{
                    position: 'absolute', left: 14, top: '50%',
                    transform: 'translateY(-50%)', fontSize: 14, opacity: 0.5,
                  }}>🔍</span>
                  <input
                    type="text" value={browseSearch}
                    onChange={e => setBrowseSearch(e.target.value)}
                    placeholder="Search questions…"
                    style={{
                      width: '100%', padding: '11px 14px 11px 38px',
                      borderRadius: 12, fontSize: 14,
                      border: `1px solid ${borderC}`,
                      background: itemBg, color: textColor,
                      outline: 'none', fontFamily: 'inherit',
                    }}
                  />
                </div>
                {/* Sort chips in overlay */}
                <div style={{ display: 'flex', gap: 6, marginTop: 12 }}>
                  {([
                    { id: 'trending', icon: '🔥', label: 'Trending' },
                    { id: 'new', icon: '✨', label: 'New' },
                    { id: 'top', icon: '📊', label: 'Top' },
                  ] as const).map(opt => {
                    const active = sortMode === opt.id
                    return (
                      <button key={opt.id} onClick={() => setSortMode(opt.id)} style={{
                        background: active
                          ? (day ? 'rgba(42,26,94,0.9)' : 'rgba(245,240,232,0.18)')
                          : 'transparent',
                        color: active ? (day ? '#fff' : textColor) : subColor,
                        border: `1px solid ${
                          active
                            ? (day ? 'transparent' : 'rgba(245,240,232,0.3)')
                            : borderC
                        }`,
                        borderRadius: 100, padding: '6px 12px',
                        fontSize: 11, fontWeight: active ? 700 : 500,
                        cursor: 'pointer', fontFamily: 'inherit',
                        display: 'flex', alignItems: 'center', gap: 4,
                      }}>
                        <span>{opt.icon}</span>{opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Scrollable list */}
              <div style={{ flex: 1, overflowY: 'auto', padding: '12px 12px 24px' }}>
                {sorted.length === 0 ? (
                  <p style={{ textAlign: 'center', padding: '40px 20px', color: subColor, fontSize: 14 }}>
                    {q ? `No polls match "${browseSearch}"` : 'No polls yet.'}
                  </p>
                ) : (
                  sorted.map(poll => {
                    const { colorA, colorB } = assignPalette(poll.id)
                    const isNew = poll.created_at && (Date.now() - new Date(poll.created_at).getTime()) < 86400000
                    const isTrending = trendingId === poll.id
                    return (
                      <button
                        key={poll.id}
                        onClick={() => {
                          setBrowseOpen(false)
                          openModal(poll, colorA, colorB)
                        }}
                        style={{
                          width: '100%', textAlign: 'left',
                          background: 'transparent', border: 'none',
                          padding: '14px 12px', borderRadius: 14,
                          cursor: 'pointer', fontFamily: 'inherit',
                          display: 'flex', alignItems: 'flex-start', gap: 12,
                          transition: 'background 0.15s',
                        }}
                        onMouseEnter={e => (e.currentTarget.style.background = itemBg)}
                        onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                      >
                        {/* Color swatch */}
                        <div style={{
                          flexShrink: 0, width: 36, height: 36, borderRadius: '50%',
                          background: `radial-gradient(circle at 35% 30%, ${colorA}, ${colorB})`,
                          boxShadow: `0 4px 12px ${colorA}55`,
                          marginTop: 2,
                        }} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 14, fontWeight: 600, color: textColor, lineHeight: 1.35 }}>
                              {poll.question}
                            </span>
                            {isTrending && (
                              <span style={{
                                fontSize: 9, fontWeight: 800, letterSpacing: '0.08em',
                                padding: '2px 7px', borderRadius: 100, color: '#fff',
                                background: 'linear-gradient(135deg, #f59e0b, #ef4444)',
                              }}>🔥 TRENDING</span>
                            )}
                            {!isTrending && isNew && (
                              <span style={{
                                fontSize: 9, fontWeight: 800, letterSpacing: '0.08em',
                                padding: '2px 7px', borderRadius: 100, color: '#fff',
                                background: 'linear-gradient(135deg, #ff5252, #ff9100)',
                              }}>NEW</span>
                            )}
                          </div>
                          <p style={{ margin: 0, fontSize: 12, color: subColor, lineHeight: 1.4 }}>
                            {poll.option_1} <span style={{ opacity: 0.5 }}>vs</span> {poll.option_2} · {formatVotes(poll.voteCount)} {poll.voteCount === 1 ? 'vote' : 'votes'}
                          </p>
                        </div>
                      </button>
                    )
                  })
                )}
              </div>
            </div>
          </div>
        )
      })()}

      {/* Phones: floating "+" to ask a question (replaces the ASK orb) */}
      {!loading && polls.length > 0 && !arena.hasAsk && !modal && !browseOpen && (
        <button
          onClick={() => router.push('/create')}
          aria-label="Ask the world a question"
          style={{
            position: 'fixed', right: 16, bottom: 46, zIndex: 95,
            width: 54, height: 54, borderRadius: '50%', border: 'none', cursor: 'pointer',
            background: day ? '#2a1a5e' : '#f5f0e8',
            color: day ? '#fff' : '#1a0e3a',
            fontSize: 30, fontWeight: 300, lineHeight: 1, fontFamily: 'inherit',
            display: 'flex', alignItems: 'center', justifyContent: 'center', paddingBottom: 3,
            boxShadow: day ? '0 10px 28px rgba(42,26,94,0.4)' : '0 10px 28px rgba(0,0,0,0.5)',
          }}
        >
          +
        </button>
      )}

      {/* First-visit hint */}
      {showHint && !loading && polls.length > 0 && !modal && (
        <div
          onClick={dismissHint}
          style={{
            position: 'fixed', bottom: arena.hasAsk ? 70 : 112, left: '50%',
            transform: 'translateX(-50%)', zIndex: 90,
            background: day ? 'rgba(42,26,94,0.92)' : 'rgba(245,240,232,0.92)',
            color: day ? '#fff' : '#1a0e3a',
            padding: '10px 18px', borderRadius: 100,
            fontSize: 13, fontWeight: 600,
            display: 'flex', alignItems: 'center', gap: 8,
            backdropFilter: 'blur(12px)', cursor: 'pointer',
            boxShadow: '0 12px 32px rgba(0,0,0,0.25)',
            animation: 'cosmosFadeUp 0.5s ease forwards',
            maxWidth: 'calc(100vw - 32px)',
          }}
        >
          <span style={{ fontSize: 16 }}>👆</span>
          Tap a planet to vote
          <span style={{ opacity: 0.6, marginLeft: 4 }}>×</span>
        </div>
      )}

      {/* Bottom stats bar */}
      {!loading && (
        <div style={{
          position: 'fixed', bottom: 20, left: 0, right: 0,
          display: 'flex', justifyContent: 'center',
          pointerEvents: 'none', zIndex: 100, padding: '0 12px',
        }}>
          <p style={{
            fontSize: vw < 480 ? 9.5 : 11, fontWeight: 600,
            letterSpacing: vw < 480 ? '0.05em' : '0.1em',
            color: subColor, textTransform: 'uppercase', margin: 0, textAlign: 'center',
          }}>
            {t(ch, 'home.stats')
              .replace('{n}', String(polls.length))
              .replace('{poll}', polls.length === 1 ? t(ch, 'home.poll') : t(ch, 'home.polls'))
              .replace('{votes}', formatVotes(totalVotes))
              .split(' · ').slice(0, vw < 480 ? 2 : undefined).join(' · ')}
            {' · '}
            <a href="/privacy" style={{ color: subColor, textDecoration: 'none', pointerEvents: 'auto' }}>Privacy</a>
            {' · '}
            <a href="/agents" style={{ color: subColor, textDecoration: 'none', pointerEvents: 'auto' }}>{vw < 480 ? 'AI' : 'For AI agents'}</a>
          </p>
        </div>
      )}
    </div>
  )
}

function Stars({ vw, vh }: { vw: number; vh: number }) {
  const { stars, shootingStars } = useMemo(() => {
    const rng = mulberry32(42)
    const stars = Array.from({ length: 90 }, (_, i) => ({
      x: rng() * vw, y: rng() * vh * 0.88,
      size: 0.8 + rng() * 2, delay: rng() * 6, key: i,
    }))
    const rng2 = mulberry32(77)
    const shootingStars = Array.from({ length: 4 }, (_, i) => ({
      x: rng2() * vw * 0.5,
      y: rng2() * vh * 0.3,
      duration: 6 + rng2() * 7,
      delay: rng2() * 16,
      key: i,
    }))
    return { stars, shootingStars }
  }, [vw, vh])

  return (
    <div aria-hidden style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      {stars.map(s => (
        <div key={s.key} style={{
          position: 'absolute', left: s.x, top: s.y,
          width: s.size, height: s.size, borderRadius: '50%',
          background: '#fff', opacity: 0.55,
          animation: `cosmosTwinkle 3.5s ease-in-out ${s.delay}s infinite`,
        }} />
      ))}
      {shootingStars.map(s => (
        <div key={s.key} className="shooting-star" style={{
          left: s.x, top: s.y,
          animationDuration: `${s.duration}s`,
          animationDelay: `${s.delay}s`,
        }} />
      ))}
    </div>
  )
}

function Nebula({ vw, vh, day }: { vw: number; vh: number; day: boolean }) {
  const clouds = useMemo(() => {
    const rng = mulberry32(day ? 731 : 142)
    return Array.from({ length: 6 }, (_, i) => {
      const hue = day
        ? 25 + rng() * 30   // warm pastels: amber→peach
        : 250 + rng() * 80  // violet→magenta→blue
      const sat = day ? 70 : 75
      const light = day ? 78 : 50
      const alpha = day ? 0.18 : 0.28
      return {
        id: i,
        x: rng() * vw,
        y: rng() * vh * 0.75,
        size: 280 + rng() * 460,
        color: `hsla(${hue}, ${sat}%, ${light}%, ${alpha})`,
        duration: 70 + rng() * 80,
        delay: -rng() * 80,
        scale: 0.85 + rng() * 0.3,
      }
    })
  }, [vw, vh, day])

  return (
    <div aria-hidden style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
      {clouds.map(c => (
        <div key={c.id} style={{
          position: 'absolute',
          left: c.x - c.size / 2, top: c.y - c.size / 2,
          width: c.size, height: c.size, borderRadius: '50%',
          background: `radial-gradient(circle at 50% 50%, ${c.color} 0%, transparent 65%)`,
          filter: 'blur(36px)',
          ['--s' as string]: String(c.scale),
          animation: `cosmosCloudDrift ${c.duration}s linear ${c.delay}s infinite`,
          willChange: 'transform',
        }} />
      ))}
    </div>
  )
}

function mulberry32(a: number) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let tt = a
    tt = Math.imul(tt ^ (tt >>> 15), tt | 1)
    tt ^= tt + Math.imul(tt ^ (tt >>> 7), tt | 61)
    return ((tt ^ (tt >>> 14)) >>> 0) / 4294967296
  }
}
