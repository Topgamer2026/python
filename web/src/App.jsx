import { useEffect, useRef, useState } from 'react'
import { Link, Route, Switch, useLocation } from 'wouter'
import { SignIn, SignUp, useClerk, useUser } from './auth.jsx'

const basePath = import.meta.env.BASE_URL.replace(/\/$/, '')

function headers() {
  return { 'Content-Type': 'application/json' }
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

// Read one SSE frame (`event:` + `data:` lines) from the generation stream.
function parseSseFrame(frame) {
  let event = 'message'
  let data = ''
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).trimStart()
  }
  if (!data.trim()) return null
  try { return { event, payload: JSON.parse(data) } } catch { return null }
}

// Stream the AI plan from the server. Resolves on the `result` event; callers
// can retry the classic endpoint when the server doesn't support streaming.
async function streamAgentGenerate(payload, { onProgress, signal } = {}) {
  const res = await fetch('/api/agent/generate/stream', {
    method: 'POST', headers: headers(), body: JSON.stringify(payload), signal,
  })
  if (!res.ok) {
    const body = await readJson(res).catch(() => ({}))
    const err = new Error(apiErrorMessage(body, res))
    if (res.status === 404) err.supportsFallback = true
    throw err
  }
  if (!res.body || !String(res.headers.get('content-type') || '').includes('text/event-stream')) {
    const err = new Error('This server does not support streaming.')
    err.supportsFallback = true
    throw err
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let result = null
  function consume(frame) {
    const parsed = parseSseFrame(frame)
    if (!parsed) return
    if (parsed.event === 'result') { result = parsed.payload; return }
    if (parsed.event === 'error') throw new Error(parsed.payload.error || 'The AI stream failed.')
    onProgress?.(parsed.event, parsed.payload)
  }
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const frames = buffer.split(/\r?\n\r?\n/)
    buffer = frames.pop() ?? ''
    for (const frame of frames) consume(frame)
  }
  if (buffer.trim()) consume(buffer)
  if (!result) throw new Error('The stream ended before the plan was ready.')
  return result
}

function WorkoutFileDownload({ session }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [downloadedFile, setDownloadedFile] = useState(null)

  useEffect(() => () => {
    if (downloadedFile?.url) URL.revokeObjectURL(downloadedFile.url)
  }, [downloadedFile?.url])

  async function download() {
    setBusy(true)
    setMessage('')
    try {
      const response = await fetch('/api/workout-file', {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({
          session,
          name: `Pool Swim — ${session.title}`,
        }),
      })
      if (!response.ok) {
        const body = await readJson(response)
        throw new Error(apiErrorMessage(body, response))
      }

      const contentDisposition = response.headers.get('content-disposition') || ''
      const filenameMatch = contentDisposition.match(/filename="([^"]+)"/i)
      const filename = filenameMatch?.[1] || `swim-${Math.random().toString(36).slice(2, 10)}.workout`
      const url = URL.createObjectURL(await response.blob())
      setDownloadedFile({ url, filename })

      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      setTimeout(() => anchor.remove(), 1000)
      setMessage(`File ready: ${filename}`)
    } catch (error) {
      setMessage(error.message || 'Could not create the workout file. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="workout-file-action">
      <button type="button" className="download-workout-button" onClick={download} disabled={busy}>
        <span aria-hidden="true">{busy ? '◌' : '↓'}</span>
        {busy ? 'Preparing file…' : `Download Day ${session.day} .workout`}
      </button>
      {downloadedFile && (
        <div className="workout-file-links">
          <a href={downloadedFile.url} target="_blank" rel="noreferrer">
            Open {downloadedFile.filename}
          </a>
          <a href={downloadedFile.url} download={downloadedFile.filename}>
            Download again
          </a>
        </div>
      )}
      {message && <p className="download-status" role="status">{message}</p>}
    </div>
  )
}

function WorkoutChatReply({ workout }) {
  return (
    <div className="chat-workout-plan">
      {workout.sessions.map(session => (
        <section className="chat-workout-session" key={`${workout.id}-${session.day}`}>
          <div className="chat-session-heading">
            <div>
              <span className="chat-day-label">SESSION {session.day}</span>
              <h3>{session.title}</h3>
            </div>
            <span className="chat-session-time">{session.estimatedMin} min</span>
          </div>
          <p className="chat-warmup"><b>Warm-up</b><span>{session.warmup}</span></p>
          <div className="chat-intervals">
            {session.blocks.map((block, index) => (
              <div className="chat-interval" key={block.id || index}>
                <span className="chat-interval-index">{String(index + 1).padStart(2, '0')}</span>
                <b>{block.name}</b>
                <span>{block.sets} × {block.reps}</span>
                {Number(block.restSec) > 0 && <small>{block.restSec}s rest</small>}
              </div>
            ))}
          </div>
          <p className="chat-cooldown"><b>Cool-down</b><span>{session.cooldown}</span></p>
          <WorkoutFileDownload session={session} />
        </section>
      ))}
    </div>
  )
}

function SwimPlanApp() {
  const [prompt, setPrompt] = useState('')
  const [chatMessages, setChatMessages] = useState([
    { role: 'assistant', text: 'What kind of swim are we planning? Tell me your goal, available time, and experience level.' }
  ])
  const [level, setLevel] = useState('beginner')
  const [days, setDays] = useState(3)
  const [minutes, setMinutes] = useState(30)
  const [equipment, setEquipment] = useState('pool')
  const [workouts, setWorkouts] = useState([])
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [streamText, setStreamText] = useState('')
  const [useWebSearch, setUseWebSearch] = useState(true)
  const { user, isLoaded } = useUser()
  const { signOut } = useClerk()
  const chatEndRef = useRef(null)
  const abortRef = useRef(null)

  async function refreshList() {
    try {
      const r = await fetch('/api/workouts', { headers: headers() })
      const j = await readJson(r)
      if (j.workouts) setWorkouts(j.workouts)
      else if (j.error) setMsg(j.error)
    } catch (e) { setMsg(String(e.message || e)) }
  }
  useEffect(() => {
    if (user?.id) refreshList()
  }, [user?.id])
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [chatMessages, busy])
  async function generate() {
    const request = prompt.trim()
    if (!request) {
      setMsg('Type a workout request first.')
      return
    }
    const controller = new AbortController()
    abortRef.current = controller
    const payload = {
      prompt: request,
      profile: { level, daysPerWeek: Number(days), minutesPerSession: Number(minutes), equipment: equipment.split(',').map(s => s.trim()).filter(Boolean) },
      useWebSearch,
    }
    setBusy(true); setMsg(''); setStreamText('Connecting to the AI planner…')
    setChatMessages(messages => [...messages, { role: 'user', text: request }])

    function finish(j) {
      if (j.error) {
        setMsg(j.error)
        setChatMessages(messages => [...messages, { role: 'assistant', text: j.error }])
      } else {
        setChatMessages(messages => [...messages, {
          role: 'assistant',
          text: `I made a ${j.workout.sessions.length}-day swim plan${j.source === 'local' ? ' (offline planner)' : ''}${j.webSearch ? ` with live web context from ${j.webSearch.provider}` : ''}. Choose a session below to download its Apple .workout file.`,
          workout: j.workout,
        }])
        setPrompt('')
        refreshList()
      }
    }

    try {
      let result
      try {
        result = await streamAgentGenerate(payload, {
          signal: controller.signal,
          onProgress: (event, data) => {
            if (event === 'status') setStreamText(data.message)
            else if (event === 'delta') {
              const titles = data.titles || []
              setStreamText(`${titles.length ? `Writing ${titles.join(' · ')}` : 'Writing your plan'}… (${data.chars} characters)`)
            } else if (event === 'search') setStreamText(`Web: ${data.provider} — ${data.count} source${data.count === 1 ? '' : 's'} found…`)
            else if (event === 'fallback') setStreamText(`AI unavailable (${data.reason}); planning locally…`)
          },
        })
      } catch (e) {
        if (controller.signal.aborted) { setMsg('Generation stopped.'); return }
        if (!e.supportsFallback) throw e
        // Old server without the streaming route: use the original endpoint.
        const r = await fetch('/api/agent/generate', {
          method: 'POST', headers: headers(), body: JSON.stringify(payload),
        })
        finish(await readJson(r))
        return
      }
      finish(result)
    } catch (e) {
      if (controller.signal.aborted) { setMsg('Generation stopped.'); return }
      const error = String(e.message || e)
      setMsg(error)
      setChatMessages(messages => [...messages, { role: 'assistant', text: `I couldn’t build that plan: ${error}` }])
    } finally {
      abortRef.current = null
      setBusy(false)
      setStreamText('')
    }
  }

  async function cloneWorkout(id) {
    try {
      const r = await fetch(`/api/workouts/${id}/clone`, { method: 'POST', headers: headers() })
      const j = await readJson(r)
      if (j.error) setMsg(apiErrorMessage(j, r))
      else {
        setChatMessages(messages => [...messages, {
          role: 'assistant',
          text: `Here’s your copy of the saved swim plan. Choose a session to download its .workout file.`,
          workout: j.workout,
        }])
        refreshList()
        window.scrollTo({ top: 0, behavior: 'smooth' })
      }
    } catch (e) { setMsg(String(e.message || e)) }
  }

  const loggedIn = user?.primaryEmailAddress?.emailAddress
  const signedIn = Boolean(user?.id)

  return (
    <>
      {isLoaded && !signedIn && (
        <div className="wrap">
          <div className="top">
            <div className="brand">SwimPlan<span>〰</span></div>
            <span className="pill">not signed in</span>
          </div>
          <SignIn />
        </div>
      )}

      {isLoaded && signedIn && (
        <div className="chat-app">
          <header className="chat-topbar">
            <div className="chat-brand">
              <span className="chat-brand-mark" aria-hidden="true">~</span>
              <div><b>SwimPlan</b><small>Swim training, made personal</small></div>
            </div>
            <div className="chat-account">
              <span>{loggedIn || 'Signed in'}</span>
              <button className="account-button settings-button" onClick={() => setSettingsOpen(true)} aria-label="Open settings">⚙ Settings</button>
              <button className="account-button" onClick={() => signOut()}>Sign out</button>
            </div>
          </header>

          <main className="chat-main">
            <div className="chat-transcript" aria-live="polite">
              {chatMessages.map((message, index) => (
                <div key={`${message.role}-${index}`} className={`chat-message ${message.role}`}>
                  {message.role === 'assistant' && <span className="assistant-mark" aria-hidden="true">~</span>}
                  <div className="chat-message-content">
                    {message.role === 'assistant' && <span className="message-label">SwimPlan</span>}
                    <p className="chat-message-text">{message.text}</p>
                    {message.workout && <WorkoutChatReply workout={message.workout} />}
                  </div>
                </div>
              ))}
              {busy && (
                <div className="chat-message assistant">
                  <span className="assistant-mark" aria-hidden="true">~</span>
                  <div className="chat-message-content">
                    <span className="message-label">SwimPlan</span>
                    <p className="chat-message-text typing" role="status">{streamText || 'Putting your swim plan together…'}</p>
                    <button className="stream-stop" type="button" onClick={() => abortRef.current?.abort()}>■ Stop</button>
                  </div>
                </div>
              )}
              <div ref={chatEndRef} />
            </div>

            <div className="chat-input-area">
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
                  placeholder="Describe the swim you want…"
                  aria-label="Message SwimPlan"
                  disabled={busy}
                />
                <button className="send-button" onClick={generate} disabled={busy || !prompt.trim()} aria-label="Send message">
                  {busy ? '…' : '↑'}
                </button>
              </div>
              <div className="chat-input-footer">
                <div className="chat-input-actions">
                  <button className="settings-button" onClick={() => setSettingsOpen(true)}>⚙ Plan settings</button>
                  <button
                    className={`settings-button${useWebSearch ? ' web-on' : ''}`}
                    onClick={() => setUseWebSearch(v => !v)}
                    aria-pressed={useWebSearch}
                    title="Search the web with keyless providers before planning"
                  >🌐 Web {useWebSearch ? 'on' : 'off'}</button>
                </div>
                <span className="hint">Enter to send · Shift + Enter for a new line</span>
              </div>
              {msg && <p className="chat-status" role="status">{msg}</p>}
            </div>

            <details className="saved-plans">
              <summary>Saved swim plans ({workouts.length})</summary>
              <div className="saved-plans-list">
                {(workouts || []).map(w => (
                  <div key={w.id} className="saved-plan-row">
                    <div><b>{w.profile?.raw || w.id}</b><span>{w.sessions.length} sessions</span></div>
                    <button className="account-button" onClick={() => {
                      setChatMessages(messages => [...messages, {
                        role: 'assistant',
                        text: 'Here is your saved swim plan. Choose a session to download its .workout file.',
                        workout: w,
                      }])
                    }}>Open in chat</button>
                  </div>
                ))}
                {workouts.length === 0 && <p className="mut">Your plans will appear here.</p>}
              </div>
            </details>
          </main>

          {settingsOpen && (
            <div className="modal-backdrop" onClick={() => setSettingsOpen(false)}>
              <div className="modal card" role="dialog" aria-modal="true" aria-label="Settings" onClick={e => e.stopPropagation()}>
                <h2>Settings</h2>
                <div className="k">Workout defaults</div>
                <div className="grid2">
                  <div><div className="k">Level</div><select value={level} onChange={e => setLevel(e.target.value)}><option>beginner</option><option>intermediate</option><option>advanced</option></select></div>
                  <div><div className="k">Pool access</div><input value={equipment} onChange={e => setEquipment(e.target.value)} /></div>
                  <div><div className="k">Days / week</div><input type="number" min="1" max="6" value={days} onChange={e => setDays(e.target.value)} /></div>
                  <div><div className="k">Minutes / session</div><input type="number" min="10" max="90" value={minutes} onChange={e => setMinutes(e.target.value)} /></div>
                </div>
                <div className="account-info">
                  <div className="k">Account</div>
                  <div>{loggedIn}</div>
                  <p className="mut">Stored locally in SQLite on this machine.</p>
                </div>
                <button onClick={() => setSettingsOpen(false)}>Done</button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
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
            <p className="watch-link"><Link href={share.url || `/watch/${share.code}`}>{share.url || `/watch/${share.code}`}</Link></p>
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
      <Route path="/" component={SwimPlanApp} />
    </Switch>
  )
}
