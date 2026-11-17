import { useEffect, useState } from 'react'
import { Link, Route, Switch, useLocation } from 'wouter'
import { SignIn, SignUp, useClerk, useUser } from '@clerk/react'

const basePath = import.meta.env.BASE_URL.replace(/\/$/, '')

function headers() {
  const h = { 'Content-Type': 'application/json' }
  const demo = localStorage.getItem('forge-demo-email')
  if (demo) h['x-demo-email'] = demo
  return h
}

// Read a fetch Response as JSON, but never blow up with "<!doctype" errors:
// if the server (or a stale deploy) returns HTML instead of JSON, surface a
// friendly message naming the URL + status instead of a parse stack trace.
async function readJson(res) {
  const text = await res.text()
  try {
    return JSON.parse(text)
  } catch {
    const kind = text.trimStart().startsWith('<') ? 'HTML page' : 'non-JSON response'
    throw new Error(`Server returned a ${kind} (HTTP ${res.status}) at ${res.url}. Reload, then try again — if it persists, rebuild/restart the server.`)
  }
}

// Translate API errors into plain language. The most common one: the browser
// has the new UI but the server process is still old code without the route.
function apiErrorMessage(body, res) {
  const err = body && body.error ? String(body.error) : `Request failed (HTTP ${res.status})`
  if (res.status === 404 && err.includes('Unknown API route')) {
    return 'This server is running older code without this feature. Restart/redeploy the server, reload the page, and try again.'
  }
  return err
}

function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;')
}

function workoutDocumentHtml(workout) {
  const sessions = workout.sessions.map(session => `
    <section class="session">
      <h2>Day ${escapeHtml(session.day)} — ${escapeHtml(session.title)}</h2>
      <p class="meta">${escapeHtml(session.estimatedMin)} minutes · ${escapeHtml(session.hkActivityType)}</p>
      <p><strong>Warm-up:</strong> ${escapeHtml(session.warmup)}</p>
      <table>
        <thead><tr><th>Drill</th><th>Set</th><th>Rest</th></tr></thead>
        <tbody>
          ${session.blocks.map(block => `
            <tr>
              <td><strong>${escapeHtml(block.name)}</strong><br><span class="muted">${escapeHtml(block.muscles.join(' / '))}</span></td>
              <td>${escapeHtml(block.sets)} × ${escapeHtml(block.reps)}</td>
              <td>${escapeHtml(block.restSec)} sec</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      <p><strong>Cool-down:</strong> ${escapeHtml(session.cooldown)}</p>
    </section>
  `).join('')

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>SwimPlan — ${escapeHtml(workout.id)}</title>
  <style>
    body{margin:0;background:#f4f7fb;color:#172033;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    main{max-width:760px;margin:0 auto;padding:36px 24px}
    .brand{display:flex;align-items:center;gap:12px;color:#18233b;font-size:28px;font-weight:800}
    .logo{width:44px;height:44px;border-radius:12px;background:#18233b;padding:8px}
    .subtitle,.meta,.muted{color:#65738c}
    .session{background:#fff;border:1px solid #dbe3ef;border-radius:16px;padding:20px;margin:18px 0;box-shadow:0 4px 14px #18233b12}
    h1{margin:28px 0 4px;font-size:26px} h2{margin:0 0 2px;font-size:20px}
    table{width:100%;border-collapse:collapse;margin:16px 0}
    th,td{text-align:left;padding:10px 8px;border-top:1px solid #e5eaf2;vertical-align:top}
    th{color:#65738c;font-size:12px;text-transform:uppercase;letter-spacing:.06em}
    .footer{margin-top:28px;color:#65738c;font-size:13px}
  </style>
</head>
<body>
  <main>
    <div class="brand">
      <svg class="logo" viewBox="0 0 48 48" role="img" aria-label="SwimPlan logo">
        <path d="M5 18c5-7 10 7 15 0s10 7 15 0 7 2 8 3" fill="none" stroke="#5eead4" stroke-width="4" stroke-linecap="round"/>
        <path d="M5 29c5-7 10 7 15 0s10 7 15 0 7 2 8 3" fill="none" stroke="#818cf8" stroke-width="4" stroke-linecap="round"/>
      </svg>
      <span>SwimPlan</span>
    </div>
    <p class="subtitle">Swimming workout plan · ${escapeHtml(workout.id)}</p>
    <h1>Your pool swim workout</h1>
    ${sessions}
    <p class="footer">Created by SwimPlan. Enter these intervals in Apple Workout → Pool Swim → Custom.</p>
  </main>
</body>
</html>`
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
  const [documentDownload, setDocumentDownload] = useState(null)
  const { user, isLoaded } = useUser()
  const { signOut } = useClerk()

  async function refreshList() {
    try {
      const r = await fetch('/api/workouts', { headers: headers() })
      const j = await readJson(r)
      if (j.workouts) setWorkouts(j.workouts)
      else if (j.error) setMsg(j.error)
    } catch (e) { setMsg(String(e.message || e)) }
  }
  useEffect(() => {
    if (user?.id || demoEmail) refreshList()
  }, [user?.id, demoEmail])
  useEffect(() => () => {
    if (documentDownload?.url) URL.revokeObjectURL(documentDownload.url)
  }, [documentDownload?.url])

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
      const j = await readJson(r)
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

  async function cloneWorkout(id) {
    try {
      const r = await fetch(`/api/workouts/${id}/clone`, { method: 'POST', headers: headers() })
      const j = await readJson(r)
      if (j.error) setMsg(apiErrorMessage(j, r))
      else {
        setWorkout(j.workout)
        setMsg(`Cloned as ${j.workout.id} — edit freely, the original is untouched.`)
        refreshList()
        window.scrollTo({ top: 0, behavior: 'smooth' })
      }
    } catch (e) { setMsg(String(e.message || e)) }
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

  function downloadWorkoutDocument() {
    if (!workout) return
    const file = new Blob([workoutDocumentHtml(workout)], { type: 'text/html;charset=utf-8' })
    const downloadUrl = URL.createObjectURL(file)
    const fileName = `swimplan-${workout.id}.html`
    setDocumentDownload({ url: downloadUrl, name: fileName })
    const downloadLink = document.createElement('a')
    downloadLink.href = downloadUrl
    downloadLink.download = fileName
    document.body.appendChild(downloadLink)
    downloadLink.click()
    setTimeout(() => downloadLink.remove(), 1000)
    setMsg('The branded workout document is ready. If it did not download automatically, use the visible download link.')
  }

  function downloadWorkoutJson() {
    if (!workout) return
    const file = new Blob([JSON.stringify(workout, null, 2)], { type: 'application/json;charset=utf-8' })
    const downloadUrl = URL.createObjectURL(file)
    const fileName = `swimplan-${workout.id}.json`
    const downloadLink = document.createElement('a')
    downloadLink.href = downloadUrl
    downloadLink.download = fileName
    document.body.appendChild(downloadLink)
    downloadLink.click()
    setTimeout(() => { URL.revokeObjectURL(downloadUrl); downloadLink.remove() }, 1000)
    setMsg(`Downloaded ${fileName} — full plan JSON (all days, re-postable to /api/workout-fit and /api/workout-file per session).`)
  }

  function emailWorkout() {
    const recipient = emailAddress.trim()
    if (!workout) return
    if (!recipient) {
      setMsg('Enter your iCloud email first.')
      return
    }
    const subject = `SwimPlan workout — ${workout.id}`
    downloadWorkoutDocument()
    const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(recipient)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(workoutText())}`
    window.open(gmailUrl, '_blank', 'noopener,noreferrer')
    setMsg(`The branded workout document downloaded and Gmail opened. Attach the .html file, then send it to ${recipient}.`)
  }

  const loggedIn = user?.primaryEmailAddress?.emailAddress || demoEmail
  const signedIn = Boolean(user?.id || demoEmail)

  return (
    <div className="wrap">
      <div className="top">
        <div className="brand">SwimPlan<span>〰</span> <span className="mut" style={{ fontWeight: 400, fontSize: 14 }}>swimming workouts for Apple Workout</span></div>
          <div>{!isLoaded ? <span className="pill">checking account…</span> : signedIn ? <span className="mut">{loggedIn || 'signed in'} <Link href="/watch" className="ghost-link">⌚ Watch view</Link> <button className="ghost" onClick={() => { localStorage.removeItem('forge-demo-email'); setDemoEmail(''); signOut({ redirectUrl: basePath || '/' }) }}>Sign out</button></span> : <span className="pill">not signed in</span>}</div>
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
               <div className="row">
                  <button onClick={copyWorkout} disabled={busy}>Copy this swim workout</button>
                  <button className="ghost" onClick={downloadWorkoutDocument} disabled={busy}>Download branded document</button>
                  <button className="ghost" onClick={downloadWorkoutJson} disabled={busy}>Download JSON</button>
                </div>
                {documentDownload && (
                  <p className="mut">
                    Download not visible? <a href={documentDownload.url} download={documentDownload.name}>Click here to download the branded workout document</a>.
                  </p>
                )}
                <SendToWatch workout={workout} />
                <FileBuilder workout={workout} />
             </div>
           )}

           <div className="card">
             <h2>3 · Get it on your Apple Watch (no phone needed)</h2>
              <p className="mut">Make the plan here on your computer, read it on your Watch. Tap <b>Get Watch link + code</b> above — no companion app, laptop pairing, or iCloud password is needed. Then on your Watch (WiFi/cellular ON, iPhone can stay home) open the link or type the code at <Link href="/watch">/watch</Link>, and enter the intervals in <b>Workout → Pool Swim → Custom</b>.</p>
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
             <p className="mut">The branded workout document downloads with the SwimPlan logo, and Gmail opens addressed to your iCloud email. Attach the .html file and send it. Apple does not convert an email into a structured Workout automatically.</p>
          </div>

          <div className="card">
            <h2>4 · Saved swim plans</h2>
            <div className="row"><button className="ghost" onClick={() => refreshList()}>Refresh plans</button><Link href="/watch" className="ghost-link">Open ⌚ Watch view</Link></div>
            {(workouts || []).map(w => (
              <div key={w.id} className="sess"><b>{w.id}</b> <span className="mut">{w.sessions.length} swim sessions</span>{w.clonedFrom && <span className="pill">clone of {w.clonedFrom}</span>}
                <div className="row" style={{ marginTop: 6 }}>
                  <button className="ghost" onClick={() => { setWorkout(w); setMsg('Pick a plan above, then use “Get Watch link + code” to read it on your Watch.'); window.scrollTo({ top: 0, behavior: 'smooth' }) }}>View + send to Watch</button>
                  <button className="ghost" onClick={() => cloneWorkout(w.id)}>Clone</button>
                </div>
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

function SendToWatch({ workout }) {
  const [share, setShare] = useState(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [icloudEmail, setIcloudEmail] = useState('')

  async function createShare() {
    if (!workout) return
    setBusy(true); setNote('')
    try {
      const r = await fetch(`/api/workouts/${workout.id}/share`, { method: 'POST', headers: headers() })
      const j = await readJson(r)
      if (j.error || !r.ok) setNote(apiErrorMessage(j, r))
      else {
        setShare(j)
        try { localStorage.setItem('swimplan-last-share', JSON.stringify(j)) } catch { /* ignore */ }
      }
    } catch (e) { setNote(String(e.message || e)) }
    setBusy(false)
  }

  async function copyText(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text)
      setNote(okMsg)
    } catch { setNote('Copy blocked — long-press and copy manually.') }
  }

  function sendToIcloud() {
    if (!share || !workout) return
    const to = icloudEmail.trim()
    if (!to) { setNote('Enter your iCloud email first.'); return }
    const link = share.url || `${window.location.origin}/watch/${share.code}`
    const lines = [
      `Your SwimPlan swim is ready: ${link}`,
      `Watch code: ${share.code}`,
      '',
      ...workout.sessions.flatMap(s => [
        `Day ${s.day}: ${s.title} (${s.estimatedMin} min)`,
        `Warm-up: ${s.warmup}`,
        ...s.blocks.map(b => `- ${b.name}: ${b.sets} x ${b.reps}; rest ${b.restSec}s`),
        `Cool-down: ${s.cooldown}`,
        '',
      ]),
      'On your Watch (WiFi/cellular, no iPhone): open this email in Mail, tap the link or type the code at /watch, then enter the intervals in Workout > Pool Swim > Custom.',
    ]
    window.location.href = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(`SwimPlan swim ${share.code}`)}&body=${encodeURIComponent(lines.join('\n'))}`
    setNote(`Opening your mail app to send to ${to}.`)
  }

  if (!workout) return null
  return (
    <div className="watch-send">
      <h3>⌚ Send to Watch — no phone needed</h3>
      <p className="mut">Make it on this computer, read it on your Apple Watch. No companion app, no Bluetooth pairing, no iCloud password.</p>
      {!share
        ? <button onClick={createShare} disabled={busy}>{busy ? 'Making link…' : 'Get Watch link + code'}</button>
        : (
          <>
            <div className="big-code" aria-label="Watch code">{share.code}</div>
            <p className="mut">On your Watch (WiFi/cellular ON): open <b>{`${window.location.host}/watch`}</b>, type this code — or open this link:</p>
            <p className="watch-link"><Link href={`/watch/${share.code}`}>{share.url || `/watch/${share.code}`}</Link></p>
            <div className="row">
              <button className="ghost" onClick={() => copyText(share.code, 'Code copied.')}>Copy code</button>
              <button className="ghost" onClick={() => copyText(share.url || `${window.location.origin}/watch/${share.code}`, 'Link copied. Email or message it to yourself, then open it on the Watch.')}>Copy link</button>
              <button className="ghost" onClick={createShare} disabled={busy}>Refresh</button>
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <input
                type="email"
                value={icloudEmail}
                onChange={e => setIcloudEmail(e.target.value)}
                placeholder="you@icloud.com"
                aria-label="iCloud email address"
                style={{ maxWidth: 220 }}
              />
              <button className="ghost" onClick={sendToIcloud}>Send to iCloud Mail</button>
            </div>
            <p className="mut tiny">Sends through your own mail app — SwimPlan never asks for or sees your iCloud password. Then open it in Mail on your Watch.</p>
            <ol className="mut watch-steps">
              <li>Watch on <b>WiFi/cellular</b> — iPhone can stay home.</li>
              <li>Open the link (Watch browser or Mail) or go to <b>/watch</b> and type the code.</li>
              <li>Read the intervals poolside, then enter them in <b>Workout → Pool Swim → Custom</b>.</li>
            </ol>
            <p className="mut tiny">Apple offers no web-only automatic import into the Workout app, so this readable web view — not an auto-sync — is the supported path. Want it startable inside the Workout app? That needs Apple's WorkoutKit = the optional native Watch app (one-time Xcode/TestFlight install, watchOS 11+; see watchos/ForgeWatch/README.md).</p>
          </>
        )}
      {note && <p className="mut">{note}</p>}
    </div>
  )
}

function parseRepsPreview(reps = '') {
  const m = String(reps).replaceAll('×', 'x').split('x')
  if (m.length === 2) {
    const n = parseInt(m[0].trim(), 10)
    const d = m[1].trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(yd|yds|yard|yards|m)$/)
    if (Number.isInteger(n) && n > 0 && d) {
      const unit = d[2] === 'm' ? 'm' : 'yd'
      return `${n}× ${d[1]}${unit} swim`
    }
  }
  const t = String(reps).toLowerCase().match(/(\d+(?:\.\d+)?)\s*(h|min|s)\b/)
  if (t) return `timed (${t[0].trim()})`
  return 'open (tap-through)'
}

function FileBuilder({ workout }) {
  const [draft, setDraft] = useState(null)
  const [dayIdx, setDayIdx] = useState(0)
  const [busyFile, setBusyFile] = useState(false)
  const [busyFit, setBusyFit] = useState(false)
  const [poolLength, setPoolLength] = useState('25m')
  const [fileMsg, setFileMsg] = useState('')
  const [templates, setTemplates] = useState([])
  const [tplName, setTplName] = useState('')
  const [varValues, setVarValues] = useState({})
  const [newVar, setNewVar] = useState('')

  function tokensIn(text) {
    const out = []
    for (const m of String(text || '').matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) {
      if (!out.includes(m[1])) out.push(m[1])
    }
    return out
  }
  function resolveClient(text) {
    return String(text ?? '').replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (m, name) =>
      varValues[name] != null && varValues[name] !== '' ? varValues[name] : m)
  }

  useEffect(() => {
    if (workout) {
      setDraft(JSON.parse(JSON.stringify(workout)))
      setDayIdx(0)
      setFileMsg('')
    } else setDraft(null)
  }, [workout ? workout.id : null])

  async function loadTemplates() {
    try {
      const r = await fetch('/api/templates', { headers: headers() })
      const j = await readJson(r)
      if (j.templates) setTemplates(j.templates)
    } catch { /* not signed in yet — templates appear after sign-in */ }
  }
  useEffect(() => { loadTemplates() }, [])

  if (!workout || !draft) return null
  const session = draft.sessions[Math.min(dayIdx, draft.sessions.length - 1)] || draft.sessions[0]
  const sessIdx = draft.sessions.indexOf(session)
  const sessionTexts = [session.warmup, session.cooldown, ...session.blocks.flatMap(b => [b.reps, String(b.restSec)])]
  const detectedVars = [...new Set([...(session.varNames || []), ...tokensIn(sessionTexts.join(' '))])]

  function patchSession(patch) {
    setDraft(d => {
      const c = JSON.parse(JSON.stringify(d))
      Object.assign(c.sessions[sessIdx], patch)
      return c
    })
  }
  function patchBlock(i, patch) {
    setDraft(d => {
      const c = JSON.parse(JSON.stringify(d))
      Object.assign(c.sessions[sessIdx].blocks[i], patch)
      return c
    })
  }
  function addBlock() {
    setDraft(d => {
      const c = JSON.parse(JSON.stringify(d))
      c.sessions[sessIdx].blocks.push({ id: `b_${Date.now().toString(36)}`, name: 'Freestyle', reps: '4 × 50m', restSec: 20, muscles: [], equipment: [] })
      return c
    })
  }
  function removeBlock(i) {
    setDraft(d => {
      const c = JSON.parse(JSON.stringify(d))
      c.sessions[sessIdx].blocks.splice(i, 1)
      return c
    })
  }

  async function downloadFile() {
    setBusyFile(true); setFileMsg('')
    try {
      const r = await fetch('/api/workout-file', {
        method: 'POST', headers: headers(),
        body: JSON.stringify({ session, vars: varValues, name: `SwimPlan Day ${session.day}: ${session.title}` }),
      })
      if (!r.ok) {
        const j = await readJson(r)
        setFileMsg(apiErrorMessage(j, r))
      } else {
        const blob = await r.blob()
        const cd = r.headers.get('content-disposition') || ''
        const m = cd.match(/filename="([^"]+)"/)
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = m ? m[1] : `swimplan-day${session.day}.workout`
        document.body.appendChild(a)
        a.click()
        setTimeout(() => { URL.revokeObjectURL(url); a.remove() }, 2000)
        setFileMsg(`Downloaded ${a.download}. AirDrop it to your iPhone → tap → Fitness → Add → Pool Swim on your Watch.`)
      }
    } catch (e) { setFileMsg(String(e.message || e)) }
    setBusyFile(false)
  }

  async function downloadFit() {
    setBusyFit(true); setFileMsg('')
    try {
      const r = await fetch('/api/workout-fit', {
        method: 'POST', headers: headers(),
        body: JSON.stringify({ session, vars: varValues, name: `SwimPlan Day ${session.day}: ${session.title}`, poolLength }),
      })
      if (!r.ok) {
        const j = await readJson(r)
        setFileMsg(apiErrorMessage(j, r))
      } else {
        const blob = await r.blob()
        const cd = r.headers.get('content-disposition') || ''
        const m = cd.match(/filename="([^"]+)"/)
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = m ? m[1] : `swimplan-day${session.day}.fit`
        document.body.appendChild(a)
        a.click()
        setTimeout(() => { URL.revokeObjectURL(url); a.remove() }, 2000)
        setFileMsg(`Downloaded ${a.download} (Garmin FIT, pool ${poolLength}). Import it in Garmin Connect / Intervals.icu / TrainingPeaks / Final Surge, or in WorkOutDoors / HealthFit / Watchletic to get it on Apple Watch. It does NOT import directly into Apple's Workout app — use the .workout file above for that. Tip: in a yards pool you can also type intervals as 8 × 50yd.`)
      }
    } catch (e) { setFileMsg(String(e.message || e)) }
    setBusyFit(false)
  }

  function downloadSessionJson() {
    const payload = { session, vars: varValues, name: `SwimPlan Day ${session.day}: ${session.title}`, poolLength }
    const file = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(file)
    const a = document.createElement('a')
    a.href = url
    a.download = `swimplan-day${session.day}.json`
    document.body.appendChild(a)
    a.click()
    setTimeout(() => { URL.revokeObjectURL(url); a.remove() }, 2000)
    setFileMsg(`Downloaded ${a.download} — Day ${session.day} session JSON (with edits, vars and pool length; re-postable to /api/workout-fit and /api/workout-file).`)
  }

  async function saveTemplate() {
    const name = tplName.trim() || `Day ${session.day}: ${session.title}`
    const variables = detectedVars.map(v => ({ name: v, default: varValues[v] ?? '' }))
    try {
      const r = await fetch('/api/templates', {
        method: 'POST', headers: headers(),
        body: JSON.stringify({ name, spec: { warmup: session.warmup, cooldown: session.cooldown, estimatedMin: session.estimatedMin, variables, blocks: session.blocks.map(b => ({ name: b.name, reps: b.reps, restSec: b.restSec })) } }),
      })
      const j = await readJson(r)
      if (j.error) setFileMsg(apiErrorMessage(j, r))
      else { setTplName(''); loadTemplates(); setFileMsg(`Template “${name}” saved.`) }
    } catch (e) { setFileMsg(String(e.message || e)) }
  }

  function applyTemplate(t) {
    patchSession({
      warmup: t.spec.warmup, cooldown: t.spec.cooldown, estimatedMin: t.spec.estimatedMin,
      varNames: (t.spec.variables || []).map(v => v.name),
      blocks: t.spec.blocks.map((b, i) => ({ id: `b_tpl${i}_${Date.now().toString(36)}`, muscles: [], equipment: [], ...b })),
    })
    const defaults = {}
    for (const v of (t.spec.variables || [])) defaults[v.name] = v.default ?? ''
    setVarValues(prev => ({ ...defaults, ...prev }))
    setFileMsg(`Template “${t.name}” applied to Day ${session.day}.`)
  }

  async function deleteTemplate(id) {
    try {
      const r = await fetch(`/api/templates/${id}`, { method: 'DELETE', headers: headers() })
      const j = await readJson(r)
      if (j.error) setFileMsg(apiErrorMessage(j, r))
      else loadTemplates()
    } catch (e) { setFileMsg(String(e.message || e)) }
  }

  return (
    <div className="builder">
      <h3>📄 Build + download workout files</h3>
      <p className="mut">Edit the intervals, then download: Apple <b>.workout</b> (AirDrop to iPhone → tap → Fitness → <b>Add</b> → Pool Swim on your Watch; <b>experimental</b>, community reverse-engineered) or Garmin <b>.fit</b> (official SDK format for Garmin / Intervals.icu / TrainingPeaks / Final Surge, and Apple Watch only <b>indirectly</b> via WorkOutDoors / HealthFit / Watchletic — it does <b>not</b> import directly into Apple's Workout app). The web view above stays the guaranteed fallback.</p>
      <div className="row" style={{ marginBottom: 8 }}>
        {draft.sessions.map((s, i) => (
          <button key={s.day} className={`ghost daybtn${i === sessIdx ? ' on' : ''}`} onClick={() => setDayIdx(i)}>Day {s.day}</button>
        ))}
      </div>
      <div className="k">Warm-up</div>
      <input value={session.warmup} onChange={e => patchSession({ warmup: e.target.value })} aria-label="Warm-up" />
      {session.blocks.map((b, i) => (
        <div key={b.id || i} className="blk">
          <div className="blk-grid">
            <input value={b.name} onChange={e => patchBlock(i, { name: e.target.value })} aria-label="Interval name" />
            <input value={b.reps} onChange={e => patchBlock(i, { reps: e.target.value })} aria-label="Distance or time, e.g. 8 × 50m or {{main}} × {{dist}}m" />
            <input value={b.restSec} inputMode="numeric" onChange={e => patchBlock(i, { restSec: e.target.value })} aria-label="Rest seconds (number or {{var}})" />
            <button className="ghost" onClick={() => removeBlock(i)} aria-label="Remove interval">✕</button>
          </div>
          <div className="mut tiny" style={{ marginTop: 4 }}>→ file: {parseRepsPreview(resolveClient(b.reps))}{resolveClient(String(b.restSec)) !== '' && Number(resolveClient(String(b.restSec))) > 0 ? ` + ${resolveClient(String(b.restSec))}s rest` : ''}</div>
        </div>
      ))}
      <div className="row">
        <button className="ghost" onClick={addBlock}>+ Add interval</button>
      </div>
      <div className="k" style={{ marginTop: 8 }}>Cool-down</div>
      <input value={session.cooldown} onChange={e => patchSession({ cooldown: e.target.value })} aria-label="Cool-down" />
      <div className="row" style={{ marginTop: 12 }}>
        <button onClick={downloadFile} disabled={busyFile || busyFit || session.blocks.length === 0}>{busyFile ? 'Encoding…' : `Download Day ${session.day} .workout`}</button>
        <button className="ghost" onClick={downloadFit} disabled={busyFile || busyFit || session.blocks.length === 0}>{busyFit ? 'Encoding…' : `Download Day ${session.day} .fit`}</button>
        <button className="ghost" onClick={downloadSessionJson} disabled={busyFile || busyFit || session.blocks.length === 0}>{`Download Day ${session.day} .json`}</button>
        <select value={poolLength} onChange={e => setPoolLength(e.target.value)} aria-label="Pool length for .fit file" title="Pool length embedded in the .fit file">
          <option value="25m">25m pool</option>
          <option value="50m">50m pool</option>
          <option value="33.33m">33⅓m pool</option>
          <option value="25yd">25yd pool (SCY)</option>
        </select>
      </div>
      <p className="mut tiny">Apple Watch + .fit: import the file in Garmin Connect, Intervals.icu, TrainingPeaks, Final Surge, WorkOutDoors, HealthFit or Watchletic — those sync to Apple Watch. Apple provides no direct .fit import into its Workout app.</p>
      {fileMsg && <p className="mut">{fileMsg}</p>}
      <div className="k" style={{ marginTop: 12 }}>Variables — use {`{{name}}`} in any goal or rest</div>
      {detectedVars.length === 0 && <p className="mut tiny">No variables. Type e.g. <b>{`{{main}} × {{dist}}m`}</b> in a reps field, or declare one below.</p>}
      {detectedVars.map(v => (
        <div key={v} className="row" style={{ marginTop: 6, alignItems: 'center' }}>
          <span className="pill">{`{{${v}}}`}</span>
          <input value={varValues[v] ?? ''} onChange={e => setVarValues(prev => ({ ...prev, [v]: e.target.value }))} placeholder="value" aria-label={`Value for ${v}`} style={{ maxWidth: 140 }} />
        </div>
      ))}
      <div className="row" style={{ marginTop: 6 }}>
        <input value={newVar} onChange={e => setNewVar(e.target.value.replace(/[^a-zA-Z0-9_]/g, ''))} placeholder="new variable name" aria-label="New variable name" style={{ maxWidth: 220 }} />
        <button className="ghost" onClick={() => { if (newVar && !detectedVars.includes(newVar)) patchSession({ varNames: [...(session.varNames || []), newVar] }); setNewVar('') }}>+ Add variable</button>
      </div>
      <div className="k" style={{ marginTop: 12 }}>Templates</div>
      <div className="row">
        <input value={tplName} onChange={e => setTplName(e.target.value)} placeholder={`Template name (e.g. ${session.title} base)`} aria-label="Template name" style={{ maxWidth: 260 }} />
        <button className="ghost" onClick={saveTemplate}>Save Day {session.day} as template</button>
      </div>
      {(templates || []).map(t => (
        <div key={t.id} className="sess"><b>{t.name}</b> <span className="mut">{t.spec.blocks.length} intervals</span>
          <div className="row" style={{ marginTop: 6 }}>
            <button className="ghost" onClick={() => applyTemplate(t)}>Apply to Day {session.day}</button>
            <button className="ghost" onClick={() => deleteTemplate(t.id)}>Delete</button>
          </div>
        </div>
      ))}
      {templates.length === 0 && <p className="mut tiny">No templates yet — tune a day above, name it, save it.</p>}
      <p className="mut tiny">Goal grammar: distances like <b>8 × 50m</b>, times like <b>40s</b>/<b>5min</b>, <b>{`{{vars}}`}</b> filled from the values above, anything else becomes tap-through. Edits live only in this builder (plus saved templates) until downloaded.</p>
      <p className="mut file-credit">File-format credit: reverse-engineered schema documented by <b>matjic/ios-workout-generator</b> (Apache-2.0), swim encoding calibrated against real captures. Flow inspired by <b>Workflow</b>, an app powered by <a href="https://code-canvas-complete-production.up.railway.app" target="_blank" rel="noreferrer">Code Canvas Complete</a>.</p>
    </div>
  )
}

function WatchView({ params }) {
  const routeCode = (params?.code || '').toUpperCase().trim()
  const [, setLocation] = useLocation()
  const [code, setCode] = useState(routeCode || localStorage.getItem('swimplan-watch-code') || '')
  const [workout, setWorkout] = useState(() => {
    try { return JSON.parse(localStorage.getItem('swimplan-watch-workout') || 'null') } catch { return null }
  })
  const [idx, setIdx] = useState(0)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  async function openCode(c) {
    const clean = String(c || '').toUpperCase().trim()
    if (clean.length < 6) { setErr('Type the 6-character code from your computer.'); return }
    setBusy(true); setErr('')
    try {
      const r = await fetch(`/api/share/${encodeURIComponent(clean)}`)
      const j = await readJson(r)
      if (j.error || !j.workout) setErr(apiErrorMessage(j, r))
      else {
        setWorkout(j.workout); setIdx(0); setCode(clean)
        try {
          localStorage.setItem('swimplan-watch-code', clean)
          localStorage.setItem('swimplan-watch-workout', JSON.stringify(j.workout))
        } catch { /* watch storage may be limited */ }
      }
    } catch (e) { setErr(String(e.message || e)) }
    setBusy(false)
  }

  useEffect(() => { if (routeCode) openCode(routeCode) }, [routeCode])

  const session = workout?.sessions?.[idx]
  return (
    <div className="wrap watch-mode">
      <div className="top">
        <div className="brand">SwimPlan<span>〰</span></div>
        <Link href="/" className="ghost-link">Computer view</Link>
      </div>
      <div className="card watch-card">
        <h2>⌚ Pool workout</h2>
        <p className="mut">Works on this Watch alone — WiFi/cellular on, no iPhone needed. No app to install.</p>
        <div className="row watch-form">
          <input
            value={code}
            onChange={e => setCode(e.target.value.toUpperCase())}
            placeholder="6-CHAR CODE"
            maxLength={6}
            aria-label="Watch code"
            className="watch-input"
          />
          <button onClick={() => openCode(code)} disabled={busy}>{busy ? '…' : 'Open'}</button>
        </div>
        {err && <p className="err">{err}</p>}
        {!workout && !err && (
          <p className="mut">On your <b>computer</b>: generate a plan → <b>Get Watch link + code</b> → type the code here.</p>
        )}
        {session && (
          <>
            <div className="watch-nav">
              <button className="ghost" disabled={idx === 0} onClick={() => setIdx(i => Math.max(0, i - 1))}>‹ Prev</button>
              <span className="pill">Day {session.day} / {workout.sessions.length}</span>
              <button className="ghost" disabled={idx >= workout.sessions.length - 1} onClick={() => setIdx(i => Math.min(workout.sessions.length - 1, i + 1))}>Next ›</button>
            </div>
            <h3 className="watch-title">{session.title}</h3>
            <p className="watch-meta">{session.estimatedMin} min · Pool Swim</p>
            <div className="watch-block"><span className="k">Warm-up</span><p>{session.warmup}</p></div>
            {session.blocks.map(b => (
              <div key={b.id} className="watch-block">
                <b>{b.name}</b>
                <p>{b.sets} × {b.reps}</p>
                <p className="mut">Rest {b.restSec}s</p>
              </div>
            ))}
            <div className="watch-block"><span className="k">Cool-down</span><p>{session.cooldown}</p></div>
            <div className="card watch-how">
              <b>At the pool:</b>
              <p className="mut">Open Workout → Pool Swim → Custom on this Watch and enter the distances above. Apple provides no web auto-import, so this manual step is required.</p>
            </div>
          </>
        )}
      </div>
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
      <Route path="/watch/:code?" component={WatchView} />
      <Route path="/" component={SwimPlanApp} />
    </Switch>
  )
}
