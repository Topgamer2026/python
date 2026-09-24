import { useEffect, useState } from 'react'
import { Route, Switch } from 'wouter'
import { SignIn, SignUp, useClerk, useUser } from '@clerk/react'

const basePath = import.meta.env.BASE_URL.replace(/\/$/, '')

function headers() {
  const h = { 'Content-Type': 'application/json' }
  const demo = localStorage.getItem('forge-demo-email')
  if (demo) h['x-demo-email'] = demo
  return h
}

function SwimPlanApp() {
  const [demoEmail, setDemoEmail] = useState(localStorage.getItem('forge-demo-email') || '')
  const [prompt, setPrompt] = useState('')
  const [chatMessages, setChatMessages] = useState([
    { role: 'assistant', text: 'Describe your swimming goal, schedule, and available pool time. I’ll turn it into a clear pool swim workout.' }
  ])
  const [level, setLevel] = useState('beginner')
  const [days, setDays] = useState(3)
  const [minutes, setMinutes] = useState(30)
  const [equipment, setEquipment] = useState('pool')
  const [workout, setWorkout] = useState(null)
  const [workouts, setWorkouts] = useState([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [emailAddress, setEmailAddress] = useState('')
  const { user, isLoaded } = useUser()
  const { signOut } = useClerk()

  async function refreshList() {
    const r = await fetch('/api/workouts', { headers: headers() })
    const j = await r.json()
    if (j.workouts) setWorkouts(j.workouts)
  }
  useEffect(() => {
    if (user?.id || demoEmail) refreshList()
  }, [user?.id, demoEmail])

  function oauth() {
    window.location.assign(`${basePath}/sign-in`)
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
        method: 'POST', headers: headers(),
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
          text: `I built ${j.workout.sessions.length} swim sessions for you. Review the plan, then copy the intervals into Apple Workout.`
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

  function workoutText() {
    if (!workout) return ''
    return [
      `Swimming workout — ${workout.id}`,
      ...workout.sessions.flatMap(session => [
        `Day ${session.day}: ${session.title} (${session.estimatedMin} min)`,
        `Warm-up: ${session.warmup}`,
        ...session.blocks.map(block => `• ${block.name}: ${block.sets} × ${block.reps}; rest ${block.restSec}s`),
        `Cool-down: ${session.cooldown}`,
        '',
      ]),
    ].join('\n')
  }

  async function copyWorkout() {
    if (!workout) return
    try {
      await navigator.clipboard.writeText(workoutText())
      setMsg('Swim workout copied. Open Apple Workout → Pool Swim → Custom and enter the intervals.')
    } catch {
      setMsg('Copy was blocked by the browser. Select the workout text above and copy it manually.')
    }
  }

  function emailWorkout() {
    const recipient = emailAddress.trim()
    if (!workout) return
    if (!recipient) {
      setMsg('Enter your iCloud email first.')
      return
    }
    const subject = `SwimPlan workout — ${workout.id}`
    const file = new Blob([workoutText()], { type: 'text/plain;charset=utf-8' })
    const downloadUrl = URL.createObjectURL(file)
    const downloadLink = document.createElement('a')
    downloadLink.href = downloadUrl
    downloadLink.download = `swimplan-${workout.id}.txt`
    document.body.appendChild(downloadLink)
    downloadLink.click()
    downloadLink.remove()
    URL.revokeObjectURL(downloadUrl)
    const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(recipient)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(workoutText())}`
    window.open(gmailUrl, '_blank', 'noopener,noreferrer')
    setMsg(`The workout document downloaded and Gmail opened. Attach the downloaded .txt file, then send it to ${recipient}.`)
  }

  const loggedIn = user?.primaryEmailAddress?.emailAddress || demoEmail
  const signedIn = Boolean(user?.id || demoEmail)

  return (
    <div className="wrap">
      <div className="top">
        <div className="brand">SwimPlan<span>〰</span> <span className="mut" style={{ fontWeight: 400, fontSize: 14 }}>swimming workouts for Apple Workout</span></div>
          <div>{!isLoaded ? <span className="pill">checking account…</span> : signedIn ? <span className="mut">{loggedIn || 'signed in'} <button className="ghost" onClick={() => { localStorage.removeItem('forge-demo-email'); setDemoEmail(''); signOut({ redirectUrl: basePath || '/' }) }}>Sign out</button></span> : <span className="pill">not signed in</span>}</div>
      </div>

      {isLoaded && !signedIn && (
        <div className="card">
          <h2>Sign in — Google or Apple</h2>
          <p className="mut">Sign in with managed Google or Apple authentication, or use demo mode to try SwimPlan immediately.</p>
          <div className="row">
            <button onClick={oauth}>Continue with Google</button>
            <button onClick={oauth}>Continue with Apple</button>
          </div>
          <div style={{ marginTop: 12 }}>
            <div className="k">Demo login (works immediately)</div>
            <div className="row">
              <input placeholder="you@email.com" value={demoEmail} onChange={e => setDemoEmail(e.target.value)} style={{ maxWidth: 280 }} />
              <button className="ghost" onClick={() => { localStorage.setItem('forge-demo-email', demoEmail || 'demo@forge.app'); setMsg('Demo session saved.'); refreshList() }}>Use demo email</button>
            </div>
            <p className="mut">Apple sign-in uses your Apple/iCloud account. Enable Apple in the Replit Auth pane if it is not shown on the managed sign-in screen.</p>
          </div>
        </div>
      )}

      {isLoaded && signedIn && (
        <>
          <div className="card">
            <h2>1 · Describe your swim</h2>
            <p className="mut">Type naturally. Include your swim goal, schedule, pool time, stroke preferences, or anything to avoid.</p>
            <div className="chat" aria-live="polite">
              {chatMessages.map((message, index) => (
                <div key={`${message.role}-${index}`} className={`message ${message.role}`}>
                  <span className="message-label">{message.role === 'assistant' ? 'SwimPlan' : 'You'}</span>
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
                 placeholder="e.g. 3 swim days, 45 min, freestyle endurance, beginner…"
                aria-label="Message the text agent"
              />
              <button onClick={generate} disabled={busy}>{busy ? 'Thinking…' : 'Send'}</button>
            </div>
            <div className="hint">Press Enter to send · Shift + Enter for a new line</div>
            <details className="settings">
              <summary>Optional plan settings</summary>
              <div className="grid2">
                <div><div className="k">Level</div><select value={level} onChange={e => setLevel(e.target.value)}><option>beginner</option><option>intermediate</option><option>advanced</option></select></div>
                <div><div className="k">Pool access</div><input value={equipment} onChange={e => setEquipment(e.target.value)} /></div>
                <div><div className="k">Days / week</div><input type="number" min="1" max="6" value={days} onChange={e => setDays(e.target.value)} /></div>
                <div><div className="k">Minutes / session</div><input type="number" min="10" max="90" value={minutes} onChange={e => setMinutes(e.target.value)} /></div>
              </div>
            </details>
            {msg && <p className="mut">{msg}</p>}
          </div>

          {workout && (
            <div className="card">
            <h2>2 · Your swim plan — {workout.id}</h2>
              {workout.agentReasoning.map((r, i) => <div key={i} className="pill">{r}</div>)}
              {workout.sessions.map(s => (
                <div key={s.day} className="sess">
                  <b>Day {s.day} — {s.title}</b> <span className="mut">· {s.estimatedMin} min · ~{s.estimatedKcal} kcal · ⌚ {s.hkActivityType}</span>
                  {s.blocks.map(b => <div key={b.id} className="ex"><span><b>{b.name}</b> <span className="mut">{b.muscles.join('/')}</span></span><span>{b.sets}×{b.reps} · rest {b.restSec}s</span></div>)}
                </div>
              ))}
              <button onClick={copyWorkout} disabled={busy}>Copy this swim workout</button>
            </div>
          )}

          <div className="card">
            <h2>3 · Use it in Apple’s built-in Workout app</h2>
             <p className="mut">No companion app, laptop pairing, or iCloud password is needed. Copy the plan or email it to yourself, then enter the intervals in <b>Workout → Pool Swim → Custom</b> on your Watch.</p>
            <ol className="mut">
              <li>Tap <b>Copy this swim workout</b> above.</li>
              <li>Open Apple’s preinstalled <b>Workout</b> app.</li>
              <li>Choose <b>Pool Swim</b>, then <b>Custom</b>, and add the distances and rests from the plan.</li>
            </ol>
             <div className="row" style={{ marginTop: 12 }}>
               <input
                 type="email"
                 value={emailAddress}
                 onChange={e => setEmailAddress(e.target.value)}
                 placeholder="your iCloud email"
                 aria-label="iCloud email address"
                 style={{ maxWidth: 320 }}
               />
               <button className="ghost" onClick={emailWorkout} disabled={!workout}>Download document + open Gmail</button>
             </div>
             <p className="mut">The workout downloads as a document and Gmail opens addressed to your iCloud email. Attach the downloaded file and send it. Apple does not convert an email into a structured Workout automatically.</p>
          </div>

          <div className="card">
            <h2>4 · Saved swim plans</h2>
            <div className="row"><button className="ghost" onClick={() => refreshList()}>Refresh plans</button></div>
            {(workouts || []).map(w => (
              <div key={w.id} className="sess"><b>{w.id}</b> <span className="mut">{w.sessions.length} swim sessions</span>
                <div><button className="ghost" onClick={() => { setWorkout(w); setMsg('') }}>View</button></div>
              </div>
            ))}
            {workouts.length === 0 && <p className="mut">No saved plans yet — generate one above.</p>}
          </div>

          <div className="card">
            <h3>About SwimPlan</h3>
            <p className="mut">This is a web-only swimming workout generator. It creates pool swim intervals and never requires a separate Watch app or access to your iCloud credentials.</p>
          </div>
        </>
      )}
    </div>
  )
}

function SignInPage() {
  return (
    <div className="auth-page">
      <SignIn
        routing="path"
        path={`${basePath}/sign-in`}
        signUpUrl={`${basePath}/sign-up`}
      />
    </div>
  )
}

function SignUpPage() {
  return (
    <div className="auth-page">
      <SignUp
        routing="path"
        path={`${basePath}/sign-up`}
        signInUrl={`${basePath}/sign-in`}
      />
    </div>
  )
}

export default function App() {
  return (
    <Switch>
      <Route path="/sign-in/*?" component={SignInPage} />
      <Route path="/sign-up/*?" component={SignUpPage} />
      <Route path="/" component={SwimPlanApp} />
    </Switch>
  )
}
