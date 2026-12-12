'use client'

// "Arguing with someone?" — ask a question in a few seconds and get a link.
// No email, no sign-up. The poll is live at once; it is reachable by its link
// only until it has enough votes to join the public sky (see /api/ask).

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import FingerprintJS from '@fingerprintjs/fingerprintjs'
import { useDayNight } from '@/components/cosmos/useDayNight'
import { useViewport } from '@/components/cosmos/useOrbit'
import { DaySky } from '@/components/cosmos/DaySky'
import { NightSky } from '@/components/cosmos/NightSky'
import { t } from '@/lib/i18n'
import { CHANNELS_ENABLED } from '@/lib/channels'

export default function AskPage() {
  const router = useRouter()
  const day = useDayNight()
  const { w: vw, h: vh } = useViewport()

  const [fingerprint, setFingerprint] = useState('')
  const [lang, setLang] = useState('global')
  const [question, setQuestion] = useState('')
  const [option1, setOption1] = useState('')
  const [option2, setOption2] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [pollId, setPollId] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    // A blocked fingerprint script must not stop someone asking; the server also limits by network
    FingerprintJS.load().then(fp => fp.get()).then(r => setFingerprint(r.visitorId)).catch(() => {})
    if (!CHANNELS_ENABLED) return   // everyone is in Global for now
    const saved = localStorage.getItem('majority_channel')
    if (saved) { Promise.resolve().then(() => setLang(saved)); return }
    fetch('/api/detect-channel')
      .then(r => r.json())
      .then(d => {
        const detected = d.channel || 'global'
        localStorage.setItem('majority_channel', detected)
        setLang(detected)
      })
      .catch(() => {})
  }, [])

  const link = pollId ? `${typeof window !== 'undefined' ? window.location.origin : 'https://www.majority.asia'}/p/${pollId}` : ''

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (loading) return
    setError('')
    if (question.trim().length < 5 || !option1.trim() || !option2.trim()) {
      setError('Add a question and both sides.'); return
    }
    setLoading(true)
    try {
      const res = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, option1, option2, fingerprint, channel: lang }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Something went wrong')
      setPollId(data.id)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Something went wrong')
    } finally {
      setLoading(false)
    }
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = link; document.body.appendChild(ta)
      ta.select(); document.execCommand('copy')
      document.body.removeChild(ta)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 2500)
  }

  function askAnother() {
    setPollId(null); setQuestion(''); setOption1(''); setOption2(''); setError(''); setCopied(false)
  }

  const serif = '"Cormorant Garamond", Georgia, "Times New Roman", serif'
  const textColor = day ? '#2a1a5e' : '#f5f0e8'
  const subColor  = day ? '#7a6a9e' : '#b0a8cc'
  const cardBg    = day ? 'rgba(255,255,255,0.75)' : 'rgba(15,12,35,0.72)'
  const borderColor = day ? 'rgba(42,26,94,0.12)' : 'rgba(245,240,232,0.12)'
  const inputBg   = day ? 'rgba(255,255,255,0.6)' : 'rgba(255,255,255,0.06)'

  const inputStyle: React.CSSProperties = {
    width: '100%', border: `1px solid ${borderColor}`, borderRadius: 14,
    padding: '13px 16px', fontSize: 16, background: inputBg, color: textColor,
    outline: 'none', fontFamily: 'inherit',
  }
  const labelStyle: React.CSSProperties = {
    display: 'block', fontSize: 12, fontWeight: 600, color: subColor,
    marginBottom: 8, letterSpacing: '0.05em', textTransform: 'uppercase',
  }
  const primaryBtn: React.CSSProperties = {
    width: '100%', border: 'none', borderRadius: 100, padding: '15px',
    fontSize: 15, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
    background: day ? '#2a1a5e' : '#f5f0e8', color: day ? '#fff' : '#1a0e3a',
    textAlign: 'center', textDecoration: 'none', display: 'block',
  }
  const secondaryBtn: React.CSSProperties = {
    ...primaryBtn, background: 'transparent', color: textColor, border: `1px solid ${borderColor}`,
  }

  return (
    <div style={{ width: '100vw', height: '100dvh', position: 'relative', overflow: 'hidden' }}>
      {day ? <DaySky w={vw} h={vh} /> : <NightSky w={vw} h={vh} />}

      <div style={{
        position: 'absolute', inset: 0, overflowY: 'auto',
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
        padding: '32px 20px 60px',
      }}>
        <div style={{ width: '100%', maxWidth: 440 }}>
          <button
            onClick={() => router.push('/')}
            style={{
              background: 'none', border: 'none', color: subColor, fontSize: 14,
              cursor: 'pointer', marginBottom: 20, display: 'block', fontFamily: 'inherit', padding: 0,
            }}
          >
            ← Majority
          </button>

          <div style={{
            background: cardBg, backdropFilter: 'blur(20px)',
            border: `1px solid ${borderColor}`, borderRadius: 28, padding: '30px 24px',
          }}>
            {!pollId ? (
              <>
                <h1 style={{
                  fontSize: 'clamp(28px, 7vw, 38px)', fontWeight: 700, color: textColor,
                  margin: '0 0 6px', fontFamily: serif, lineHeight: 1.1,
                }}>
                  {t(lang, 'ask.title')}
                </h1>
                <p style={{ fontSize: 14, color: subColor, margin: '0 0 26px', lineHeight: 1.5 }}>
                  {t(lang, 'ask.sub')}
                </p>

                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                  <div>
                    <label htmlFor="ask-q" style={labelStyle}>{t(lang, 'ask.question')}</label>
                    <input
                      id="ask-q" type="text" value={question} autoFocus
                      onChange={e => setQuestion(e.target.value)}
                      placeholder={t(lang, 'ask.question.ph')}
                      style={inputStyle} maxLength={200}
                    />
                  </div>
                  <div>
                    <label htmlFor="ask-a" style={labelStyle}>{t(lang, 'ask.sides')}</label>
                    <div style={{ display: 'flex', gap: 10 }}>
                      <input
                        id="ask-a" type="text" value={option1}
                        onChange={e => setOption1(e.target.value)}
                        placeholder={t(lang, 'ask.a.ph')} aria-label="Side one"
                        style={inputStyle} maxLength={60}
                      />
                      <input
                        type="text" value={option2}
                        onChange={e => setOption2(e.target.value)}
                        placeholder={t(lang, 'ask.b.ph')} aria-label="Side two"
                        style={inputStyle} maxLength={60}
                      />
                    </div>
                  </div>

                  {error && <p role="alert" style={{ color: '#ef4444', fontSize: 13, margin: '-6px 0 0' }}>{error}</p>}

                  <button type="submit" disabled={loading} style={{ ...primaryBtn, opacity: loading ? 0.6 : 1, cursor: loading ? 'default' : 'pointer' }}>
                    {loading ? t(lang, 'ask.submitting') : t(lang, 'ask.submit')}
                  </button>
                  <p style={{ fontSize: 12, color: subColor, textAlign: 'center', margin: '-6px 0 0' }}>
                    {t(lang, 'ask.note')}
                  </p>
                </form>
              </>
            ) : (
              <>
                <h1 style={{
                  fontSize: 'clamp(26px, 6.5vw, 34px)', fontWeight: 700, color: textColor,
                  margin: '0 0 6px', fontFamily: serif, lineHeight: 1.1,
                }}>
                  {t(lang, 'ask.live')}
                </h1>
                <p style={{ fontSize: 14, color: subColor, margin: '0 0 20px', lineHeight: 1.5 }}>
                  {t(lang, 'ask.live.sub')}
                </p>

                <p style={{ fontSize: 16, fontWeight: 600, color: textColor, margin: '0 0 4px', lineHeight: 1.35 }}>{question.trim()}</p>
                <p style={{ fontSize: 13, color: subColor, margin: '0 0 18px' }}>{option1.trim()} · {option2.trim()}</p>

                <div style={{
                  ...inputStyle, fontSize: 13, wordBreak: 'break-all', marginBottom: 12,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', userSelect: 'all',
                }}>
                  {link}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <button onClick={copyLink} style={primaryBtn}>
                    {copied ? `✓ ${t(lang, 'ask.copied')}` : t(lang, 'ask.copy')}
                  </button>
                  <a
                    href={`https://line.me/R/msg/text/?${encodeURIComponent(`${t(lang, 'ask.share.text')} ${question.trim()} ${link}`)}`}
                    target="_blank" rel="noopener noreferrer" style={secondaryBtn}
                  >
                    {t(lang, 'ask.line')}
                  </a>
                  <a href={`/p/${pollId}`} style={secondaryBtn}>{t(lang, 'ask.open')}</a>
                </div>

                <p style={{ fontSize: 12, color: subColor, margin: '16px 0 0', lineHeight: 1.5 }}>
                  {t(lang, 'ask.listed.note')}
                </p>
                <button
                  onClick={askAnother}
                  style={{
                    background: 'none', border: 'none', color: subColor, fontSize: 13, fontWeight: 600,
                    cursor: 'pointer', fontFamily: 'inherit', padding: '14px 0 0', display: 'block',
                  }}
                >
                  {t(lang, 'ask.another')} →
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
