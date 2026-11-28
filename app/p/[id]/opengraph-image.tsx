// Share card for /p/[id] — the question over a split planet in the poll's own colours.
import { ImageResponse } from 'next/og'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { assignPalette } from '@/lib/theme'

export const runtime = 'nodejs'
export const alt = 'A Majority poll — vote and see how the world answered'
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

const STARS = [
  [70, 80, 3], [180, 420, 2], [260, 150, 2], [340, 560, 3], [470, 60, 2], [560, 520, 2],
  [90, 300, 2], [1130, 90, 3], [1060, 330, 2], [1150, 540, 2], [640, 590, 2], [30, 560, 2],
  [420, 330, 2], [300, 40, 2], [600, 30, 3], [1100, 220, 2],
]

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { data: poll } = await supabaseAdmin
    .from('polls')
    .select('question, option_1, option_2')
    .eq('id', id)
    .single()

  const question = poll?.question ?? 'What does the world think?'
  const opt1 = poll?.option_1 ?? 'Yes'
  const opt2 = poll?.option_2 ?? 'No'
  const { colorA, colorB } = assignPalette(id)
  const qSize = question.length > 90 ? 44 : question.length > 55 ? 54 : 64
  const optSize = (o: string) => (o.length > 16 ? 26 : o.length > 9 ? 32 : 40)
  const D = 440

  return new ImageResponse(
    (
      <div style={{
        width: '100%', height: '100%', display: 'flex', position: 'relative',
        background: 'linear-gradient(135deg, #0a0e1f 0%, #1a0e3a 55%, #2a2050 100%)',
        fontFamily: 'sans-serif',
      }}>
        {STARS.map(([x, y, s], i) => (
          <div key={i} style={{
            position: 'absolute', left: x, top: y, width: s, height: s,
            borderRadius: 10, background: 'rgba(255,255,255,0.75)',
          }} />
        ))}
        {/* Glow behind the planet */}
        <div style={{
          position: 'absolute', right: 0, top: 15, width: 600, height: 600, borderRadius: 600,
          background: `radial-gradient(circle, ${colorA}55 0%, ${colorB}22 45%, transparent 70%)`,
        }} />

        {/* Left: brand + question */}
        <div style={{
          display: 'flex', flexDirection: 'column', justifyContent: 'space-between',
          width: 640, padding: '64px 0 60px 72px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div style={{
              width: 28, height: 28, borderRadius: 28,
              background: `linear-gradient(135deg, ${colorA}, ${colorB})`,
            }} />
            <div style={{ display: 'flex', fontSize: 26, color: '#f5f0e8', letterSpacing: '0.18em', fontWeight: 600 }}>
              MAJORITY
            </div>
          </div>
          <div style={{
            display: 'flex', fontSize: qSize, fontWeight: 700, color: '#f5f0e8', lineHeight: 1.18,
          }}>
            {question}
          </div>
          <div style={{ display: 'flex', fontSize: 22, color: '#b0a8cc', whiteSpace: 'nowrap' }}>
            Vote and see how the world answered · majority.asia
          </div>
        </div>

        {/* Right: split planet */}
        <div style={{ display: 'flex', flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <div style={{
            display: 'flex', width: D, height: D, borderRadius: D, overflow: 'hidden',
            boxShadow: `0 0 90px ${colorA}66`,
          }}>
            <div style={{
              display: 'flex', width: D / 2 - 3, height: D, alignItems: 'center', justifyContent: 'center',
              background: `linear-gradient(160deg, ${colorA} 0%, ${colorA}cc 100%)`,
              padding: '0 14px 0 30px',
            }}>
              <div style={{
                display: 'flex', textAlign: 'center', justifyContent: 'center',
                fontSize: optSize(opt1), fontWeight: 700, color: '#fff', lineHeight: 1.15,
              }}>
                {opt1}
              </div>
            </div>
            <div style={{ display: 'flex', width: 6, height: D, background: 'rgba(255,255,255,0.85)' }} />
            <div style={{
              display: 'flex', width: D / 2 - 3, height: D, alignItems: 'center', justifyContent: 'center',
              background: `linear-gradient(200deg, ${colorB} 0%, ${colorB}cc 100%)`,
              padding: '0 30px 0 14px',
            }}>
              <div style={{
                display: 'flex', textAlign: 'center', justifyContent: 'center',
                fontSize: optSize(opt2), fontWeight: 700, color: '#fff', lineHeight: 1.15,
              }}>
                {opt2}
              </div>
            </div>
          </div>
        </div>
      </div>
    ),
    { ...size }
  )
}
