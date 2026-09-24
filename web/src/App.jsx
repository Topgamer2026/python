import { useEffect, useState } from 'react'
import { createClient } from '@supabase/supabase-js'

const API = '' // same origin (backend serves web/dist). In `npm run dev` web uses vite proxy.
const SUPA_URL = import.meta.env.VITE_SUPABASE_URL || ''
const SUPA_ANON = import.meta.env.VITE_SUPABASE_ANON_KEY || ''
const supabase = SUPA_URL && SUPA_ANON ? createClient(SUPA_URL, SUPA_ANON) : null

function headers(session) {
  const h = { 'Content-Type': 'application/json' }
  if (session?.access_token) h['Authorization'] = `Bearer ${session.access_token}`
  const demo = localStorage.getItem('forge-demo-email')
  if (!session?.access_token && demo) h['x-demo-email'] = demo
  return h
}

export default function App() {
  const [meta, setMeta] = useState(null)
  const [session, setSession] = useState(null)
  const [demoEmail, setDemoEmail] = useState(localStorage.getItem('forge-demo-email') || '')
  const [prompt, setPrompt] = useState('')
  const [chatMessages, setChatMessages] = useState([
    { role: 'assistant', text: 'Tell me what you want to train, how often, and how much time you have. I’ll turn it into a Watch-ready workout.' }
  ])
  const [level, setLevel] = useState('beginner')
  const [days, setDays] = useState(3)
  const [minutes, setMinutes] = useState(30)
  const [equipment, setEquipment] = useState('dumbbell,bodyweight,band')
  const [workout, setWorkout] = useState(null)
  const [workouts, setWorkouts] = useState([])
  const [completions, setCompletions] = useState([])
  const [pairCode, setPairCode] = useState(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')

  useEffect(() => {
    fetch('/api/meta').then(r => r.json()).then(setMeta).catch(() => {})
    if (supabase) supabase.auth.getSession().then(({ data }) => setSession(data.session || null))
  }, [])

  async function refreshList(sess = session) {
    const r = await fetch('/api/workouts', { headers: headers(sess) })
    const j = await r.json()
    if (j.workouts) setWorkouts(j.workouts)
    const c = await fetch('/api/completions', { headers: headers(sess) }).then(x => x.json()).catch(() => ({}))
    if (c.completions) setCompletions(c.completions)
  }
  useEffect(() => { refreshList() }, [session, demoEmail])

  async function oauth(provider) {
    if (!supabase) { setMsg('Add VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY and enable Google + Azure in Supabase to use real OAuth. Demo login below works now.'); return }
    const { error } = await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: window.location.origin } })
    if (error) setMsg(error.message)
  }

  async function generate() {
    const request = prompt.trim()
    if (!request) {
      setMsg('Type a workout request first.')
      return
    }
    setBusy(true); setMsg('')
    setChatMessages(messages => [...messages, { role: 'user', text: request }])
    try {
      const r = await fetch('/api/agent/generate', {
        method: 'POST', headers: headers(session),
        body: JSON.stringify({ prompt: request, profile: { level, daysPerWeek: Number(days), minutesPerSession: Number(minutes), equipment: equipment.split(',').map(s => s.trim()).filter(Boolean) } })
      })
      const j = await r.json()
      if (j.error) {
        setMsg(j.error)
        setChatMessages(messages => [...messages, { role: 'assistant', text: j.error }])
      } else {
        setWorkout(j.workout)
        setChatMessages(messages => [...messages, {
          role: 'assistant',
          text: `I built ${j.workout.sessions.length} sessions for you. Review the plan below, then push it to your Apple Watch.`
        }])
        setPrompt('')
        refreshList()
      }
    } catch (e) {
      const error = String(e)
      setMsg(error)
      setChatMessages(messages => [...messages, { role: 'assistant', text: `I couldn’t build that plan: ${error}` }])
    }
    setBusy(false)
  }

  async function push(id) {
    setBusy(true)
    const r = await fetch(`/api/workouts/${id}/push`, { method: 'POST', headers: headers(session) })
    const j = await r.json()
    setMsg(j.ok ? `Pushed ✅ ${j.mode}` : (j.error || 'Push failed'))
    setBusy(false); refreshList()
  }

  async function makeCode() {
    const r = await fetch('/api/pairing/create', { method: 'POST', headers: headers(session) })
    const j = await r.json()
    setPairCode(j)
  }

  const loggedIn = session?.user?.email || demoEmail

  return (
    <div className="wrap">
      <div className="top">
        <div className="brand">Forge<span>⚡</span> <span className="mut" style={{ fontWeight: 400, fontSize: 14 }}>AI agent → standalone Apple Watch (no iPhone)</span></div>
        <div>{loggedIn ? <span className="mut">{loggedIn} <button className="ghost" onClick={() => { localStorage.removeItem('forge-demo-email'); setDemoEmail(''); supabase?.auth.signOut(); setSession(null) }}>Sign out</button></span> : <span className="pill">not signed in</span>}</div>
      </div>

      {!loggedIn && (
        <div className="card">
          <h2>Sign in — Google or Microsoft</h2>
          <p className="mut">Best practice: Supabase Auth with Google + Microsoft (Azure). {meta && !meta.auth.configured ? 'Demo mode is ON (no keys yet) — use demo login, then add keys in .env for real OAuth.' : ''}</p>
          <div className="row">
            <button onClick={() => oauth('google')}>Continue with Google</button>
            <button onClick={() => oauth('azure')}>Continue with Microsoft</button>
          </div>
          <div style={{ marginTop: 12 }}>
            <div className="k">Demo login (works immediately)</div>
            <div className="row">
              <input placeholder="you@email.com" value={demoEmail} onChange={e => setDemoEmail(e.target.value)} style={{ maxWidth: 280 }} />
              <button className="ghost" onClick={() => { localStorage.setItem('forge-demo-email', demoEmail || 'demo@forge.app'); setMsg('Demo session saved.'); refreshList() }}>Use demo email</button>
            </div>
            {supabase === null && <p className="mut">To enable real buttons: Supabase dashboard → Authentication → Providers → enable <b>Google</b> + <b>Azure</b>, then set SUPABASE_URL / SUPABASE_ANON_KEY (backend .env) and VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY (web/.env).</p>}
          </div>
        </div>
      )}

      {loggedIn && (
        <>
          <div className="card">
            <h2>1 · Chat with the text agent</h2>
            <p className="mut">Type naturally. Include your goal, schedule, time limit, equipment, or anything to avoid.</p>
            <div className="chat" aria-live="polite">
              {chatMessages.map((message, index) => (
                <div key={`${message.role}-${index}`} className={`message ${message.role}`}>
                  <span className="message-label">{message.role === 'assistant' ? 'Forge' : 'You'}</span>
                  <span>{message.text}</span>
                </div>
              ))}
            </div>
            <div className="composer">
              <textarea
                value={prompt}
                onChange={e => setPrompt(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    generate()
                  }
                }}
                placeholder="e.g. Fat loss, hotel gym, 4x week, 25 min, bad knee…"
                aria-label="Message the text agent"
              />
              <button onClick={generate} disabled={busy}>{busy ? 'Thinking…' : 'Send'}</button>
            </div>
            <div className="hint">Press Enter to send · Shift + Enter for a new line</div>
            <details className="settings">
              <summary>Optional plan settings</summary>
              <div className="grid2">
                <div><div className="k">Level</div><select value={level} onChange={e => setLevel(e.target.value)}><option>beginner</option><option>intermediate</option><option>advanced</option></select></div>
                <div><div className="k">Equipment (comma separated)</div><input value={equipment} onChange={e => setEquipment(e.target.value)} /></div>
                <div><div className="k">Days / week</div><input type="number" min="1" max="6" value={days} onChange={e => setDays(e.target.value)} /></div>
                <div><div className="k">Minutes / session</div><input type="number" min="10" max="90" value={minutes} onChange={e => setMinutes(e.target.value)} /></div>
              </div>
            </details>
            {msg && <p className="mut">{msg}</p>}
          </div>

          {workout && (
            <div className="card">
              <h2>2 · Agent plan — {workout.id}</h2>
              {workout.agentReasoning.map((r, i) => <div key={i} className="pill">{r}</div>)}
              {workout.sessions.map(s => (
                <div key={s.day} className="sess">
                  <b>Day {s.day} — {s.title}</b> <span className="mut">· {s.estimatedMin} min · ~{s.estimatedKcal} kcal · ⌚ {s.hkActivityType}</span>
                  {s.blocks.map(b => <div key={b.id} className="ex"><span><b>{b.name}</b> <span className="mut">{b.muscles.join('/')}</span></span><span>{b.sets}×{b.reps} · rest {b.restSec}s</span></div>)}
                </div>
              ))}
              <button onClick={() => push(workout.id)} disabled={busy}>Push to Apple Watch (iCloud / direct, no iPhone)</button>
            </div>
          )}

          <div className="card">
            <h2>3 · Push to your Watch — no iPhone needed</h2>
            <p className="mut">Your Watch syncs two ways (both phone-independent): <b>iCloud CloudKit</b> (same Apple ID) or <b>direct HTTPS polling</b> over Watch WiFi/cellular after pairing. Generate a code here, type it on the Watch once.</p>
            <div className="row"><button className="ghost" onClick={makeCode}>Generate Watch pairing code</button>
              <button className="ghost" onClick={() => refreshList()}>Refresh my workouts</button></div>
            {pairCode?.code && <div style={{ marginTop: 12 }}><div className="k">Type this on your Watch (10 min)</div><div className="big-code">{pairCode.code}</div></div>}
            <div style={{ marginTop: 12 }}>
              {(workouts || []).map(w => (
                <div key={w.id} className="sess"><b>{w.id}</b> <span className="mut">{w.status} · {w.sessions.length} sessions</span>
                  <div><button className="ghost" onClick={() => { setWorkout(w) }}>View</button> <button onClick={() => push(w.id)}>Push to Watch</button></div>
                </div>
              ))}
              {workouts.length === 0 && <p className="mut">No workouts yet — generate one above.</p>}
            </div>
          </div>

          <div className="card">
            <h2>4 · Done ☁️ — saved to iCloud</h2>
            <p className="mut">When you tap Finish on the Watch, it writes a <code>ForgeCompletion</code> record to your private iCloud database (on the Watch itself, no iPhone) and mirrors it here.</p>
            {(completions || []).map((c, i) => (
              <div key={i} className="sess"><b>{c.workoutId}</b> <span className="mut">day {(c.dayIndex ?? 0) + 1} · {c.durationMin} min · {new Date(c.at).toLocaleString()} · ☁️ {c.icloud?.status || 'synced'}</span></div>
            ))}
            {completions.length === 0 && <p className="mut">Nothing logged yet.</p>}
          </div>

          <div className="card">
            <h3>How the standalone Watch sync works</h3>
            <ol className="mut">
              <li>Sign in here with Google/Microsoft (Supabase).</li>
              <li>Generate agent workout → Push.</li>
              <li>On Watch (Forge Watch app, WiFi/cellular on): enter the 6-digit code once. No iPhone, no Bluetooth relay.</li>
              <li>Watch polls <code>/api/watch/pending</code> + subscribes to CloudKit <code>ForgeWorkout</code> records (iCloud) — whichever arrives first wins.</li>
              <li>Tap Finish on Watch → logs HKWorkout to HealthKit → <b>saves to iCloud</b> (<code>ForgeCompletion</code>) → mirrors to web history.</li>
            </ol>
            <p className="mut">Backend status: {meta ? JSON.stringify(meta.cloudKit) : '…'} · <a href="/api/meta">/api/meta</a></p>
          </div>
        </>
      )}
    </div>
  )
}
