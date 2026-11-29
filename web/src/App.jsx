import { useEffect, useRef, useState } from 'react'
import { Link, Route, Switch, useParams } from 'wouter'
import { SignIn, SignUp, useClerk, useUser } from './auth.jsx'
import { SPORTS, getSport, goalPrompts } from './lib/sports.js'
import { parseMessageContent } from './lib/messageContent.js'

const basePath = import.meta.env.BASE_URL.replace(/\/$/, '')
const isStaticBuild = import.meta.env.VITE_STATIC === 'true'

// Prefer the server's share URL; otherwise build an absolute watch URL from
// BASE_URL so the /python/ prefix survives on the static Pages build.
function watchLink(share) {
  if (share?.url) return share.url
  return `${window.location.origin}${basePath}/watch/${encodeURIComponent(share?.code || '')}`
}

function savedSportId() {
  try { return getSport(localStorage.getItem('swimplan-sport')).id } catch { return 'swimming' }
}

// Equipment defaults come from the sport; a saved value always wins because
// it may have been customised by the user.
function equipmentForSport(sportId) {
  return getSport(sportId).equipment.join(', ')
}
function savedEquipment(sportId) {
  try {
    const value = localStorage.getItem('swimplan-equipment')
    if (value != null) return value
  } catch { /* private mode */ }
  return equipmentForSport(sportId)
}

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
          name: `${getSport(session.sport).label} — ${session.title}`,
        }),
      })
      if (!response.ok) {
        const body = await readJson(response)
        throw new Error(apiErrorMessage(body, response))
      }

      const contentDisposition = response.headers.get('content-disposition') || ''
      const filenameMatch = contentDisposition.match(/filename="([^"]+)"/i)
      const filename = filenameMatch?.[1] || `${getSport(session.sport).id}-${Math.random().toString(36).slice(2, 10)}.workout`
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

// Public share pages offer the same file downloads as the chat. A plain
// <a href="/api/..."> navigates away from the SPA — on GitHub Pages there is
// no server at that path, and only fetch is shimmed by staticBackend.js. Fetch
// the bytes instead and save them through an object URL, like other downloads.
function SharedDownloadButton({ code, day, format }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [objectUrl, setObjectUrl] = useState(null)

  useEffect(() => () => {
    if (objectUrl) URL.revokeObjectURL(objectUrl)
  }, [objectUrl])

  async function download() {
    setBusy(true); setError('')
    try {
      const path = `/api/share/${encodeURIComponent(code)}/download.${format}?day=${day}`
      // Express mounts the API at the origin root and the static backend only
      // intercepts root-relative /api/* URLs, so the shimmed build cannot carry
      // basePath here. Non-static hosts behind a prefix still need it.
      const url = isStaticBuild ? path : `${basePath}${path}`
      const response = await fetch(url)
      if (!response.ok) {
        const body = await readJson(response).catch(() => ({}))
        throw new Error(apiErrorMessage(body, response))
      }
      const disposition = response.headers.get('content-disposition') || ''
      const filename = disposition.match(/filename="([^"]+)"/i)?.[1] || `${code}-day${day}.${format}`
      const urlObject = URL.createObjectURL(await response.blob())
      setObjectUrl(urlObject)
      const anchor = document.createElement('a')
      anchor.href = urlObject
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      setTimeout(() => anchor.remove(), 1000)
    } catch (e) {
      setError(String(e.message || e))
    } finally { setBusy(false) }
  }

  return (
    <span className="shared-download-action">
      <button type="button" onClick={download} disabled={busy}>
        {busy ? `Preparing .${format}…` : `Download .${format}`}
      </button>
      {error && <span className="err" role="alert">{error}</span>}
    </span>
  )
}

// Show the full goal once: older blocks store sets + bare reps, newer ones
// already include the repeat count in the reps string (e.g. "6 × 400m").
function goalText(block) {
  const reps = String(block?.reps ?? '')
  if (/^\s*\d+(-\d+)?\s*[x×]/i.test(reps)) return reps
  return `${block?.sets ?? 1} × ${reps}`
}

function SportChoices({ validation, onChoice, busy = false, sport }) {
  // A suggestion made for a different sport must never be clickable: applying
  // it would regenerate with the old sport and silently switch the user back.
  if (validation.sport && sport && validation.sport !== sport) return null
  return (
    <div className="validation-choices" role="group" aria-label="Suggestions">
      {(validation.choices || []).map((choice, i) => (
        <button
          key={`${choice.type}-${i}`}
          type="button"
          className={`choice-button${choice.type === 'switch' ? ' primary' : ''}`}
          onClick={() => onChoice(choice)}
          disabled={busy}
        >
          {choice.type === 'switch' ? `🔁 ${choice.label}` : `✦ ${choice.label}`}
        </button>
      ))}
    </div>
  )
}

function ShareWorkout({ workout }) {
  const [share, setShare] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(`swimplan-share-${workout.id}`) || 'null')
      return saved?.url && saved?.code ? saved : null
    } catch { return null }
  })
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')

  async function createShare() {
    setBusy(true); setNote('')
    try {
      const r = await fetch('/api/shares', {
        method: 'POST', headers: headers(),
        body: JSON.stringify({ workoutId: workout.id }),
      })
      const j = await readJson(r)
      if (!r.ok || j.error || !j.url) throw new Error(apiErrorMessage(j, r))
      setShare(j)
      try { localStorage.setItem(`swimplan-share-${workout.id}`, JSON.stringify(j)) } catch { /* ignore */ }
      setNote('Anyone with this link can view the plan. Signing in lets them comment and star it.')
    } catch (e) { setNote(String(e.message || e)) }
    setBusy(false)
  }

  async function copyLink() {
    try { await navigator.clipboard.writeText(share.url); setNote('Share link copied.') }
    catch { setNote('Copy blocked — select the link and copy it manually.') }
  }

  return (
    <div className="share-workout">
      {!share ? (
        <button type="button" className="share-button" onClick={createShare} disabled={busy}>
          {busy ? 'Making link…' : '🔗 Share workout'}
        </button>
      ) : (
        <div className="share-link-row">
          <input readOnly value={share.url} aria-label="Share link" onFocus={e => e.target.select()} />
          <button type="button" onClick={copyLink}>Copy link</button>
          <Link href={`/s/${share.code}`} className="ghost-link">Open</Link>
          <button type="button" className="ghost" onClick={createShare} disabled={busy}>{busy ? '…' : 'Refresh'}</button>
        </div>
      )}
      {note && <p className="mut tiny share-note">{note}</p>}
    </div>
  )
}

function WorkoutSessionBody({ session }) {
  return (
    <>
      <p className="chat-warmup"><b>Warm-up</b><span>{session.warmup}</span></p>
      <div className="chat-intervals">
        {session.blocks.map((block, index) => (
          <div className="chat-interval" key={block.id || index}>
            <span className="chat-interval-index">{String(index + 1).padStart(2, '0')}</span>
            <b>{block.name}</b>
            <span>{goalText(block)}</span>
            {Number(block.restSec) > 0 && <small>{block.restSec}s rest</small>}
          </div>
        ))}
      </div>
      <p className="chat-cooldown"><b>Cool-down</b><span>{session.cooldown}</span></p>
    </>
  )
}

function WorkoutChatReply({ workout }) {
  return (
    <div className="chat-workout-plan">
      <ShareWorkout workout={workout} />
      {Array.isArray(workout.agentReasoning) && workout.agentReasoning.length > 0 && (
        <details className="workout-notes">
          <summary>Why this plan</summary>
          <ul>{workout.agentReasoning.map((line, i) => <li key={i}>{line}</li>)}</ul>
        </details>
      )}
      {workout.sessions.map(session => (
        <section className="chat-workout-session" key={`${workout.id}-${session.day}`}>
          <div className="chat-session-heading">
            <div>
              <span className="chat-day-label">SESSION {session.day}</span>
              <h3>{session.title}</h3>
            </div>
            <span className="chat-session-time">{session.estimatedMin} min</span>
          </div>
          <WorkoutSessionBody session={session} />
          <WorkoutFileDownload session={session} />
        </section>
      ))}
      <details className="workout-tools">
        <summary>Build files · Send to Watch</summary>
        <SendToWatch workout={workout} />
        <FileBuilder workout={workout} />
      </details>
    </div>
  )
}

function GeneratedImage({ prompt, url }) {
  const [state, setState] = useState('loading')
  return (
    <figure className="chat-generated-image">
      <img
        src={url}
        alt={prompt || 'Generated image'}
        loading="lazy"
        referrerPolicy="no-referrer"
        className={state}
        onLoad={() => setState('ready')}
        onError={() => setState('error')}
      />
      {state === 'loading' && <figcaption className="art-status">Generating image with Pollinations…</figcaption>}
      {state === 'error' && <figcaption className="art-status">Image unavailable. <a href={url} target="_blank" rel="noreferrer">Open link</a></figcaption>}
      {state === 'ready' && prompt && <figcaption>{prompt}</figcaption>}
    </figure>
  )
}

// Assistant replies can carry <image-generate prompt="..."> or <svg>...</svg>
// directives. Text-only replies keep the original single-paragraph layout.
function AssistantText({ text, visuals = [], className = '', status = false }) {
  const segments = parseMessageContent(text, visuals)
  const statusProps = status ? { role: 'status' } : {}
  if (segments.length === 1 && segments[0].type === 'text') {
    return <p className={`chat-message-text ${className}`.trim()} {...statusProps}>{text}</p>
  }
  return (
    <div className={`chat-message-rich ${className}`.trim()} {...statusProps}>
      {segments.map((segment, index) => {
        if (segment.type === 'text') return <p className="chat-message-text" key={index}>{segment.text}</p>
        if (segment.type === 'image') return <GeneratedImage key={index} prompt={segment.prompt} url={segment.url} />
        return (
          <div
            key={index}
            className="chat-generated-svg"
            role="img"
            aria-label="Assistant-generated drawing"
            dangerouslySetInnerHTML={{ __html: segment.html }}
          />
        )
      })}
    </div>
  )
}

function ThemeToggle({ theme, onToggle, className = '' }) {
  const dark = theme === 'dark'
  const label = dark ? 'Switch to light mode' : 'Switch to dark mode'
  return (
    <button
      type="button"
      className={`theme-toggle ${className}`.trim()}
      onClick={onToggle}
      aria-label={label}
      aria-pressed={dark}
      title={label}
    >
      <span aria-hidden="true">{dark ? '☀️' : '🌙'}</span>
    </button>
  )
}

function SwimPlanApp() {
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('swimplan-theme') === 'dark' ? 'dark' : 'light' } catch { return 'light' }
  })
  const [prompt, setPrompt] = useState('')
  const [sport, setSport] = useState(savedSportId)
  const [chatMessages, setChatMessages] = useState([
    { role: 'assistant', text: 'Pick a sport above, then tell me your goal, session length and experience level. I check that your request fits that sport before I build it.' }
  ])
  const [level, setLevel] = useState(() => {
    try {
      const value = localStorage.getItem('swimplan-level')
      return ['beginner', 'intermediate', 'advanced'].includes(value) ? value : 'beginner'
    } catch { return 'beginner' }
  })
  const [days, setDays] = useState(() => {
    try { return localStorage.getItem('swimplan-days') || 3 } catch { return 3 }
  })
  const [minutes, setMinutes] = useState(() => {
    try { return localStorage.getItem('swimplan-minutes') || 30 } catch { return 30 }
  })
  const [equipment, setEquipment] = useState(() => savedEquipment(savedSportId()))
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
  const prevSportRef = useRef(sport)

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
    try { localStorage.setItem('swimplan-sport', sport) } catch { /* private mode */ }
  }, [sport])
  // Seed equipment from the new sport, but leave a user's custom value alone.
  useEffect(() => {
    const previous = prevSportRef.current
    if (previous === sport) return
    prevSportRef.current = sport
    const oldDefault = equipmentForSport(previous)
    setEquipment(current => (!current || current === oldDefault ? equipmentForSport(sport) : current))
    // Suggestions were validated against the previous sport; drop them so a
    // stale choice cannot regenerate with (and silently switch back to) it.
    setChatMessages(messages => messages.filter(m => !m.validation))
  }, [sport])
  useEffect(() => {
    try {
      localStorage.setItem('swimplan-level', level)
      localStorage.setItem('swimplan-days', days)
      localStorage.setItem('swimplan-minutes', minutes)
      localStorage.setItem('swimplan-equipment', equipment)
    } catch { /* private mode */ }
  }, [level, days, minutes, equipment])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try { localStorage.setItem('swimplan-theme', theme) } catch { /* private mode */ }
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#0b0e14' : '#f8f9fc')
  }, [theme])
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [chatMessages, busy])
  async function generate(overridePrompt, overrideSport, overrideEquipment) {
    if (busy) return
    const request = String(overridePrompt ?? prompt).trim()
    const activeSport = getSport(overrideSport ?? sport).id
    const activeEquipment = overrideEquipment ?? equipment
    if (!request) {
      setMsg('Type a workout request first.')
      return
    }
    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true); setMsg(''); setStreamText('Checking your request…')
    setChatMessages(messages => [...messages, { role: 'user', text: request }])

    // Make sure the prompt fits the selected sport before building anything.
    let validation
    try {
      const r = await fetch('/api/sports/validate', {
        method: 'POST', headers: headers(),
        body: JSON.stringify({ prompt: request, sport: activeSport }),
        signal: controller.signal,
      })
      validation = await readJson(r)
      if (!r.ok) throw new Error(validation.error || 'Could not check that request.')
    } catch (e) {
      if (controller.signal.aborted) setMsg('Generation stopped.')
      else setMsg(String(e.message || e))
      abortRef.current = null
      setBusy(false); setStreamText('')
      return
    }
    if (!validation.ok) {
      setChatMessages(messages => [...messages, {
        role: 'assistant', text: validation.reason, validation,
      }])
      abortRef.current = null
      setBusy(false); setStreamText('')
      return
    }

    const payload = {
      prompt: request,
      profile: {
        sport: activeSport, level, daysPerWeek: Number(days),
        minutesPerSession: Number(minutes),
        equipment: activeEquipment.split(',').map(s => s.trim()).filter(Boolean),
      },
      useWebSearch,
    }
    setStreamText('Connecting to the AI planner…')

    function finish(j) {
      if (j.error) {
        setMsg(j.error)
        setChatMessages(messages => [...messages, { role: 'assistant', text: j.error }])
      } else {
        const label = getSport(activeSport).label
        setChatMessages(messages => [...messages, {
          role: 'assistant',
          text: `I made a ${j.workout.sessions.length}-day ${label} plan${j.source === 'local' ? ' (offline planner)' : ''}${j.webSearch ? ` with live web context from ${j.webSearch.provider}` : ''}. Choose a session below to download its .workout file.`,
          visuals: j.visuals || [],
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
          signal: controller.signal,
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

  function applyChoice(choice, choiceSport) {
    if (choice.type === 'switch') {
      const nextEquipment = equipmentForSport(choice.sportId)
      setSport(choice.sportId)
      setEquipment(nextEquipment)
      setPrompt(choice.prompt)
      generate(choice.prompt, choice.sportId, nextEquipment)
    } else {
      setPrompt(choice.prompt)
      // Non-switch suggestions must stay on the sport currently selected; a
      // stale validation.sport must not flip it behind the user's back.
      generate(choice.prompt, sport)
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
          text: `Here’s your copy of the saved ${getSport(j.workout?.sport).label} plan. Choose a session to download its .workout file.`,
          workout: j.workout,
        }])
        refreshList()
        window.scrollTo({ top: 0, behavior: 'smooth' })
      }
    } catch (e) { setMsg(String(e.message || e)) }
  }

  async function shareSavedWorkout(w) {
    try {
      const r = await fetch('/api/shares', {
        method: 'POST', headers: headers(),
        body: JSON.stringify({ workoutId: w.id }),
      })
      const j = await readJson(r)
      if (!r.ok || j.error || !j.url) throw new Error(apiErrorMessage(j, r))
      try { await navigator.clipboard.writeText(j.url); setMsg('Share link copied — anyone with it can view this plan.') }
      catch { setMsg(`Share link: ${j.url}`) }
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
            <div className="row" style={{ alignItems: 'center' }}>
              <span className="pill">not signed in</span>
              <ThemeToggle theme={theme} onToggle={() => setTheme(t => t === 'dark' ? 'light' : 'dark')} />
            </div>
          </div>
          <SignIn />
        </div>
      )}

      {isLoaded && signedIn && (
        <div className="chat-app">
          <header className="chat-topbar">
            <div className="chat-brand">
              <span className="chat-brand-mark" aria-hidden="true">~</span>
              <div><b>SwimPlan</b><small>Multi-sport training, made personal</small></div>
            </div>
            <div className="chat-account">
              <span>{loggedIn || 'Signed in'}</span>
              <ThemeToggle theme={theme} onToggle={() => setTheme(t => t === 'dark' ? 'light' : 'dark')} />
              <button className="account-button settings-button" onClick={() => setSettingsOpen(true)} aria-label="Open settings">⚙ Settings</button>
              <button className="account-button" onClick={() => signOut()}>Sign out</button>
            </div>
          </header>

          <main className="chat-main">
            <section className="sport-picker" aria-label="Workout sports">
              <div className="sport-picker-head">
                <span className="k">Choose a sport</span>
                <span className="mut tiny">Every sport builds full, sport-specific workouts — your prompt is checked against it.</span>
              </div>
              <div className="sport-cards">
                {SPORTS.map(s => (
                  <button
                    key={s.id}
                    type="button"
                    className={`sport-card${s.id === sport ? ' on' : ''}`}
                    onClick={() => setSport(s.id)}
                    aria-pressed={s.id === sport}
                  >
                    <span className="sport-card-icon" aria-hidden="true">{s.icon}</span>
                    <b>{s.label}</b>
                    <small>{s.tagline}</small>
                  </button>
                ))}
              </div>
              <div className="sport-samples">
                <span className="mut tiny">Try:</span>
                {goalPrompts(sport, { days, minutes, level }).map(choice => (
                  <button key={choice.goal} type="button" className="sample-chip" onClick={() => generate(choice.prompt, sport)}>{choice.label}</button>
                ))}
              </div>
            </section>
            <div className="chat-transcript" aria-live="polite">
              {chatMessages.map((message, index) => (
                <div key={`${message.role}-${index}`} className={`chat-message ${message.role}`}>
                  {message.role === 'assistant' && <span className="assistant-mark" aria-hidden="true">~</span>}
                  <div className="chat-message-content">
                    {message.role === 'assistant' && <span className="message-label">SwimPlan</span>}
                    <AssistantText text={message.text} visuals={message.visuals} />
                    {message.validation && <SportChoices validation={message.validation} onChoice={(choice) => applyChoice(choice, message.validation.sport)} busy={busy} sport={sport} />}
                    {message.workout && <WorkoutChatReply workout={message.workout} />}
                  </div>
                </div>
              ))}
              {busy && (
                <div className="chat-message assistant">
                  <span className="assistant-mark" aria-hidden="true">~</span>
                  <div className="chat-message-content">
                    <span className="message-label">SwimPlan</span>
                    <AssistantText text={streamText || 'Putting your plan together…'} className="typing" status />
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
                  placeholder={`Describe your ${getSport(sport).label.toLowerCase()} workout…`}
                  aria-label="Message SwimPlan"
                  disabled={busy}
                />
                <button className="send-button" onClick={() => generate()} disabled={busy || !prompt.trim()} aria-label="Send message">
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
              <summary>Saved plans ({workouts.length})</summary>
              <div className="saved-plans-list">
                {(workouts || []).map(w => (
                  <div key={w.id} className="saved-plan-row">
                    <div><b>{w.profile?.raw || w.id}</b><span>{getSport(w.sport).label} · {(w.sessions || []).length} sessions</span></div>
                    <button className="account-button" onClick={() => {
                      setChatMessages(messages => [...messages, {
                        role: 'assistant',
                        text: `Here is your saved ${getSport(w.sport).label} plan. Choose a session to download its .workout file.`,
                        workout: w,
                      }])
                    }}>Open in chat</button>
                    <button className="account-button" onClick={() => cloneWorkout(w.id)}>Clone</button>
                    <button className="account-button" onClick={() => shareSavedWorkout(w)}>Share</button>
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
                  <div><div className="k">Sport</div><select value={sport} onChange={e => setSport(e.target.value)}>{SPORTS.map(s => <option key={s.id} value={s.id}>{s.icon} {s.label}</option>)}</select></div>
                  <div><div className="k">Level</div><select value={level} onChange={e => setLevel(e.target.value)}><option>beginner</option><option>intermediate</option><option>advanced</option></select></div>
                  <div><div className="k">{sport === 'swimming' ? 'Pool access' : 'Equipment'}</div><input value={equipment} onChange={e => setEquipment(e.target.value)} /></div>
                  <div><div className="k">Days / week</div><input type="number" min="1" max="6" value={days} onChange={e => setDays(e.target.value)} /></div>
                  <div><div className="k">Workout length (min)</div><input type="number" min="10" max="90" value={minutes} onChange={e => setMinutes(e.target.value)} /></div>
                </div>
                <div className="theme-setting">
                  <div className="k">Appearance</div>
                  <div className="theme-options" role="group" aria-label="Appearance">
                    <button type="button" className={`theme-option${theme === 'light' ? ' on' : ''}`} onClick={() => setTheme('light')} aria-pressed={theme === 'light'}>☀️ Light</button>
                    <button type="button" className={`theme-option${theme === 'dark' ? ' on' : ''}`} onClick={() => setTheme('dark')} aria-pressed={theme === 'dark'}>🌙 Dark</button>
                  </div>
                </div>
                <div className="account-info">
                  <div className="k">Account</div>
                  <div>{loggedIn}</div>
                  <p className="mut">{isStaticBuild
                    ? 'Stored on this device in your browser (localStorage). Plans stay in this browser, not on a server.'
                    : 'Stored on this device / account in SQLite on this machine.'}</p>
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
  const sportLabel = getSport(workout?.sport).label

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
    const link = watchLink(share)
    const lines = [
      `Your SwimPlan ${sportLabel.toLowerCase()} plan is ready: ${link}`,
      `Watch code: ${share.code}`,
      '',
      ...workout.sessions.flatMap(s => [
        `Day ${s.day}: ${s.title} (${s.estimatedMin} min)`,
        `Warm-up: ${s.warmup}`,
        ...s.blocks.map(b => `- ${b.name}: ${goalText(b)}; rest ${b.restSec}s`),
        `Cool-down: ${s.cooldown}`,
        '',
      ]),
      `On your Watch (WiFi/cellular, no iPhone): open this email in Mail, tap the link or type the code at /watch, then enter the intervals in Workout → ${sportLabel} → Custom.`,
    ]
    window.location.href = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(`SwimPlan ${sportLabel} ${share.code}`)}&body=${encodeURIComponent(lines.join('\n'))}`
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
            <p className="mut">On your Watch (WiFi/cellular ON): open <b>{`${window.location.host}${basePath}/watch`}</b>, type this code — or open this link:</p>
            <p className="watch-link"><a href={watchLink(share)}>{share.url || `/watch/${share.code}`}</a></p>
            <div className="row">
              <button className="ghost" onClick={() => copyText(share.code, 'Code copied.')}>Copy code</button>
              <button className="ghost" onClick={() => copyText(watchLink(share), 'Link copied. Email or message it to yourself, then open it on the Watch.')}>Copy link</button>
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
              <li>Read the intervals on your Watch, then enter them in <b>Workout → {sportLabel} → Custom</b>.</li>
            </ol>
            <p className="mut tiny">Apple offers no web-only automatic import into the Workout app, so this readable web view — not an auto-sync — is the supported path. Want it startable inside the Workout app? That needs Apple's WorkoutKit = the optional native Watch app (one-time Xcode/TestFlight install, watchOS 11+; see watchos/ForgeWatch/README.md).</p>
          </>
        )}
      {note && <p className="mut">{note}</p>}
    </div>
  )
}

// Preview helpers mirror workoutFile.js (parseIntervalReps, parseIntervalTime,
// parseSeconds, parseMeters) so the builder shows what the file will contain.
function previewSeconds(text = '') {
  const t = String(text).toLowerCase()
  const compound = t.match(/(\d+(?:\.\d+)?)\s*h.*?(\d+(?:\.\d+)?)\s*min.*?(\d+(?:\.\d+)?)\s*s\b/)
  if (compound) return (+compound[1]) * 3600 + (+compound[2]) * 60 + (+compound[3])
  const minSec = t.match(/(\d+(?:\.\d+)?)\s*min.*?(\d+(?:\.\d+)?)\s*s\b/)
  if (minSec) return (+minSec[1]) * 60 + (+minSec[2])
  const m = t.match(/(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|min|mins|minute|minutes|s|sec|secs|second|seconds)\b/)
  if (!m) return null
  const value = parseFloat(m[1])
  if (m[2].startsWith('h')) return value * 3600
  if (m[2].startsWith('min')) return value * 60
  return value
}

function previewMeters(text = '') {
  const m = String(text).toLowerCase().match(/(\d+(?:\.\d+)?)\s*(km|mi|yd|m)\b/)
  if (!m) return null
  const value = parseFloat(m[1])
  if (m[2] === 'km') return value * 1000
  if (m[2] === 'mi') return value * 1609.344
  if (m[2] === 'yd') return value * 0.9144
  return value
}

function previewNumber(value) {
  return Math.round(value * 100) / 100
}

function parseRepsPreview(reps = '', sportLabel = 'workout') {
  const text = String(reps ?? '')
  const unresolved = [...new Set([...text.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map(m => `{{${m[1]}}}`))]
  if (unresolved.length) return `needs a value (${unresolved.join(', ')})`

  // "N × Mm" / "N × Myd" / "N × Ms" / "N × Mmin" become repeat steps.
  const parts = text.replaceAll('×', 'x').split('x')
  if (parts.length === 2) {
    const n = parseInt(parts[0].trim(), 10)
    const tail = parts[1].trim().toLowerCase()
    if (Number.isInteger(n) && n > 0) {
      const d = tail.match(/^(\d+(?:\.\d+)?)\s*(yd|yds|yard|yards|m)\b/)
      if (d) {
        const meters = d[2] === 'm' ? parseFloat(d[1]) : parseFloat(d[1]) * 0.9144
        return `${n}× ${previewNumber(meters)}m`
      }
      const t = tail.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|min|mins|minute|minutes)\b/)
      if (t) {
        const seconds = t[2].startsWith('min') ? parseFloat(t[1]) * 60 : parseFloat(t[1])
        return `${n}× ${previewNumber(seconds)}s`
      }
    }
  }

  // Single work steps: the encoders check time before distance.
  const seconds = previewSeconds(text)
  if (seconds != null) return `timed (${previewNumber(seconds)}s)`
  const meters = previewMeters(text)
  if (meters != null) return `distance (${previewNumber(meters)}m)`
  return `open ${sportLabel} (tap-through)`
}

// Sport-specific first interval for "+ Add interval". Swimming uses the
// calibrated swim exercise DB (no generic blocks in its catalog entry).
function defaultBlockFor(sportId) {
  const sport = getSport(sportId)
  const first = sport.blocks?.[0]
  if (!first) return { name: 'Freestyle', reps: '4 × 50m', restSec: 20 }
  const reps = first.reps && typeof first.reps === 'object'
    ? first.reps.intermediate || first.reps.beginner || first.reps.advanced
    : first.reps
  return { name: first.name, reps: String(reps || '4 × 20s'), restSec: Number(first.restSec) || 0 }
}

function FileBuilder({ workout }) {
  const { user, isLoaded } = useUser()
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
  useEffect(() => { loadTemplates() }, [user?.id, isLoaded])

  if (!workout || !draft || !draft.sessions?.length) return null
  const session = draft.sessions[Math.min(dayIdx, draft.sessions.length - 1)] || draft.sessions[0]
  const sportLabel = getSport(session?.sport).label
  const sportSlug = getSport(session?.sport).id
  const isSwim = sportSlug === 'swimming'
  const sessIdx = draft.sessions.indexOf(session)
  const blocks = session.blocks || []
  const sessionTexts = [session.warmup, session.cooldown, ...blocks.flatMap(b => [b.reps, String(b.restSec)])]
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
      c.sessions[sessIdx].blocks.push({
        id: `b_${Date.now().toString(36)}`, ...defaultBlockFor(sportSlug), muscles: [], equipment: [],
      })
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
        a.download = m ? m[1] : `${sportSlug}-day${session.day}.workout`
        document.body.appendChild(a)
        a.click()
        setTimeout(() => { URL.revokeObjectURL(url); a.remove() }, 2000)
        setFileMsg(`Downloaded ${a.download}. AirDrop it to your iPhone → tap → Fitness → Add → ${sportLabel} on your Watch.`)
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
        a.download = m ? m[1] : `${sportSlug}-day${session.day}.fit`
        document.body.appendChild(a)
        a.click()
        setTimeout(() => { URL.revokeObjectURL(url); a.remove() }, 2000)
        const poolNote = isSwim ? ` (Garmin FIT, pool ${poolLength})` : ' (Garmin FIT)'
        const poolTip = isSwim ? ' Tip: in a yards pool you can also type intervals as 8 × 50yd.' : ''
        setFileMsg(`Downloaded ${a.download}${poolNote}. Import it in Garmin Connect / Intervals.icu / TrainingPeaks / Final Surge, or in WorkOutDoors / HealthFit / Watchletic to get it on Apple Watch. It does NOT import directly into Apple's Workout app — use the .workout file above for that.${poolTip}`)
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
    a.download = `${sportSlug}-day${session.day}.json`
    document.body.appendChild(a)
    a.click()
    setTimeout(() => { URL.revokeObjectURL(url); a.remove() }, 2000)
    setFileMsg(`Downloaded ${a.download} — Day ${session.day} session JSON (with edits and vars${isSwim ? ' and pool length' : ''}; re-postable to /api/workout-fit and /api/workout-file).`)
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
    setVarValues(defaults)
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
      <p className="mut">Edit the intervals, then download: Apple <b>.workout</b> (AirDrop to iPhone → tap → Fitness → <b>Add</b> → {sportLabel} on your Watch; <b>experimental</b>, community reverse-engineered) or Garmin <b>.fit</b> (official SDK format for Garmin / Intervals.icu / TrainingPeaks / Final Surge, and Apple Watch only <b>indirectly</b> via WorkOutDoors / HealthFit / Watchletic — it does <b>not</b> import directly into Apple's Workout app). The web view above stays the guaranteed fallback.</p>
      <div className="row" style={{ marginBottom: 8 }}>
        {draft.sessions.map((s, i) => (
          <button key={s.day} className={`ghost daybtn${i === sessIdx ? ' on' : ''}`} onClick={() => setDayIdx(i)}>Day {s.day}</button>
        ))}
      </div>
      <div className="k">Warm-up</div>
      <input value={session.warmup} onChange={e => patchSession({ warmup: e.target.value })} aria-label="Warm-up" />
      {blocks.map((b, i) => (
        <div key={b.id || i} className="blk">
          <div className="blk-grid">
            <input value={b.name} onChange={e => patchBlock(i, { name: e.target.value })} aria-label="Interval name" />
            <input value={b.reps} onChange={e => patchBlock(i, { reps: e.target.value })} aria-label="Distance or time, e.g. 8 × 50m or {{main}} × {{dist}}m" />
            <input value={b.restSec} inputMode="numeric" onChange={e => patchBlock(i, { restSec: e.target.value })} aria-label="Rest seconds (number or {{var}})" />
            <button className="ghost" onClick={() => removeBlock(i)} aria-label="Remove interval">✕</button>
          </div>
          <div className="mut tiny" style={{ marginTop: 4 }}>→ file: {parseRepsPreview(resolveClient(b.reps), sportLabel)}{resolveClient(String(b.restSec)) !== '' && Number(resolveClient(String(b.restSec))) > 0 ? ` + ${resolveClient(String(b.restSec))}s rest` : ''}</div>
        </div>
      ))}
      <div className="row">
        <button className="ghost" onClick={addBlock}>+ Add interval</button>
      </div>
      <div className="k" style={{ marginTop: 8 }}>Cool-down</div>
      <input value={session.cooldown} onChange={e => patchSession({ cooldown: e.target.value })} aria-label="Cool-down" />
      <div className="row" style={{ marginTop: 12 }}>
        <button onClick={downloadFile} disabled={busyFile || busyFit || blocks.length === 0}>{busyFile ? 'Encoding…' : `Download Day ${session.day} .workout`}</button>
        <button className="ghost" onClick={downloadFit} disabled={busyFile || busyFit || blocks.length === 0}>{busyFit ? 'Encoding…' : `Download Day ${session.day} .fit`}</button>
        <button className="ghost" onClick={downloadSessionJson} disabled={busyFile || busyFit || blocks.length === 0}>{`Download Day ${session.day} .json`}</button>
        {isSwim && (
          <select value={poolLength} onChange={e => setPoolLength(e.target.value)} aria-label="Pool length for .fit file" title="Pool length embedded in the .fit file">
            <option value="25m">25m pool</option>
            <option value="50m">50m pool</option>
            <option value="33.33m">33⅓m pool</option>
            <option value="25yd">25yd pool (SCY)</option>
          </select>
        )}
      </div>
      <p className="mut tiny">Apple Watch + .fit: import the file in Garmin Connect, Intervals.icu, TrainingPeaks, Final Surge, WorkOutDoors, HealthFit or Watchletic — those sync to Apple Watch. Apple provides no direct .fit import into its Workout app.</p>
      {fileMsg && <p className="mut">{fileMsg}</p>}
      <div className="k" style={{ marginTop: 12 }}>Variables — use {`{{name}}`} in any goal or rest</div>
      {detectedVars.length === 0 && <p className="mut tiny">No variables. Type e.g. <b>{isSwim ? '{{main}} × {{dist}}m' : '{{sets}} × {{duration}}s'}</b> in a reps field, or declare one below.</p>}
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
      <p className="mut tiny">Goal grammar: distances like <b>{isSwim ? '8 × 50m' : '4 × 400m'}</b> or <b>1.5km</b>, times like <b>40s</b>/<b>5min</b>/<b>1min30s</b>, <b>{`{{vars}}`}</b> filled from the values above, anything else becomes tap-through. Edits live only in this builder (plus saved templates) until downloaded.</p>
      <p className="mut file-credit">File-format credit: reverse-engineered schema documented by <b>matjic/ios-workout-generator</b> (Apache-2.0), swim encoding calibrated against real captures. Flow inspired by <b>Workflow</b>, an app powered by <a href="https://code-canvas-complete-production.up.railway.app" target="_blank" rel="noreferrer">Code Canvas Complete</a>.</p>
    </div>
  )
}

function WatchView() {
  const { code: routeParam = '' } = useParams()
  const routeCode = String(routeParam || '').toUpperCase().trim()
  const [code, setCode] = useState(routeCode || localStorage.getItem('swimplan-watch-code') || '')
  const [workout, setWorkout] = useState(() => {
    try { return JSON.parse(localStorage.getItem('swimplan-watch-workout') || 'null') } catch { return null }
  })
  const [idx, setIdx] = useState(0)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  async function openCode(c) {
    const clean = String(c || '').toUpperCase().trim()
    setWorkout(null)
    if (clean.length !== 6) { setErr('Type the 6-character code from your computer.'); return }
    setBusy(true); setErr('')
    try {
      const r = await fetch(`/api/share/${encodeURIComponent(clean)}`)
      const j = await readJson(r)
      if (j.error || !j.workout) {
        setErr(apiErrorMessage(j, r))
        try {
          localStorage.removeItem('swimplan-watch-workout')
          localStorage.removeItem('swimplan-watch-code')
        } catch { /* watch storage may be limited */ }
      }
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
        <h2>{session ? `⌚ ${getSport(session.sport).label} workout` : '⌚ Your workout'}</h2>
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
            <p className="watch-meta">{session.estimatedMin} min · {getSport(session.sport).label}</p>
            <div className="watch-block"><span className="k">Warm-up</span><p>{session.warmup}</p></div>
            {session.blocks.map(b => (
              <div key={b.id} className="watch-block">
                <b>{b.name}</b>
                <p>{goalText(b)}</p>
                <p className="mut">Rest {b.restSec}s</p>
              </div>
            ))}
            <div className="watch-block"><span className="k">Cool-down</span><p>{session.cooldown}</p></div>
            <div className="card watch-how">
              <b>At your workout:</b>
              <p className="mut">Open Workout → {getSport(session.sport).label} → Custom on this Watch and enter the intervals above. Apple provides no web auto-import, so this manual step is required.</p>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function formatDate(value) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
}

// Public page for a shared plan. Anyone with the link can read it; comments
// and stars are written through the account-backed API.
function SharedWorkoutView() {
  const { code: routeParam = '' } = useParams()
  const code = String(routeParam || '').toUpperCase().trim()
  const { user, isLoaded } = useUser()
  const { signOut } = useClerk()
  const [detail, setDetail] = useState(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [actionErr, setActionErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [comment, setComment] = useState('')
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('swimplan-theme') === 'dark' ? 'dark' : 'light' } catch { return 'light' }
  })

  // Return here after signing in so the user can immediately comment/star.
  const fullPath = window.location.pathname + window.location.search
  const next = fullPath.startsWith(basePath) ? fullPath.slice(basePath.length) || '/' : fullPath
  const signInHref = `${basePath}/sign-in?next=${encodeURIComponent(next)}`
  const signUpHref = `${basePath}/sign-up?next=${encodeURIComponent(next)}`

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try { localStorage.setItem('swimplan-theme', theme) } catch { /* ignore */ }
  }, [theme])

  async function load() {
    setLoading(true); setErr('')
    try {
      const r = await fetch(`/api/shares/${encodeURIComponent(code)}`)
      const j = await readJson(r)
      if (!r.ok || j.error || !j.workout) { setErr(apiErrorMessage(j, r)); setDetail(null) }
      else setDetail(j)
    } catch (e) { setErr(String(e.message || e)) }
    setLoading(false)
  }

  useEffect(() => { if (code) load() }, [code])

  async function postAction(path, body = {}) {
    setBusy(true); setActionErr('')
    try {
      const r = await fetch(`/api/shares/${encodeURIComponent(code)}${path}`, {
        method: 'POST', headers: headers(), body: JSON.stringify(body),
      })
      const j = await readJson(r)
      if (!r.ok || j.error) throw new Error(apiErrorMessage(j, r))
      return j
    } catch (e) { setActionErr(String(e.message || e)); return null }
    finally { setBusy(false) }
  }

  async function toggleStar() {
    const j = await postAction('/star')
    if (j) setDetail(d => d ? { ...d, starredByMe: j.starred, stars: j.stars } : d)
  }

  async function submitComment(e) {
    e.preventDefault()
    const text = comment.trim()
    if (!text) return
    const j = await postAction('/comments', { text })
    if (j?.comment) {
      setDetail(d => d ? { ...d, comments: [...(d.comments || []), j.comment] } : d)
      setComment('')
    }
  }

  const sport = getSport(detail?.workout?.sport || detail?.workout?.sessions?.[0]?.sport)
  const sessions = detail?.workout?.sessions || []

  return (
    <div className="chat-app shared-app">
      <header className="chat-topbar">
        <div className="chat-brand">
          <span className="chat-brand-mark" aria-hidden="true">~</span>
          <div><b>SwimPlan</b><small>Shared workout</small></div>
        </div>
        <div className="chat-account">
          {isLoaded && user && <span>{user.primaryEmailAddress?.emailAddress || 'Signed in'}</span>}
          <ThemeToggle theme={theme} onToggle={() => setTheme(t => t === 'dark' ? 'light' : 'dark')} />
          {isLoaded && !user && <a className="account-button" href={signInHref}>Sign in</a>}
          {isLoaded && user && <button className="account-button" onClick={() => signOut()}>Sign out</button>}
          <Link href="/" className="ghost-link">Computer view</Link>
        </div>
      </header>

      <main className="shared-main">
        {loading && <p className="mut">Opening shared workout…</p>}
        {err && (
          <div className="card shared-error">
            <h2>Link unavailable</h2>
            <p className="err">{err}</p>
            <p className="mut">Ask the person who shared it for a fresh link.</p>
          </div>
        )}
        {detail && (
          <>
            <div className="card shared-header">
              <div className="shared-heading-row">
                <span className="pill">{sport.icon} {sport.label}</span>
                <span className="mut tiny">Shared by {detail.owner}{detail.createdAt ? ` · ${formatDate(detail.createdAt)}` : ''}</span>
              </div>
              <h1>{detail.workout.profile?.raw || `${sport.label} plan`}</h1>
              <p className="mut">{sessions.length} session{sessions.length === 1 ? '' : 's'} · link code {detail.code}</p>
              <div className="shared-social">
                {user?.id ? (
                  <button
                    type="button"
                    className={`star-button${detail.starredByMe ? ' on' : ''}`}
                    onClick={toggleStar}
                    disabled={busy}
                    aria-pressed={Boolean(detail.starredByMe)}
                  >{detail.starredByMe ? '★ Starred' : '☆ Star this workout'}</button>
                ) : (
                  <a className="account-button" href={signInHref}>☆ Sign in to star</a>
                )}
                <span className="star-count">{detail.stars} star{detail.stars === 1 ? '' : 's'}</span>
              </div>
              {actionErr && <p className="err">{actionErr}</p>}
            </div>

            <div className="chat-workout-plan shared-plan">
              {sessions.map(session => (
                <section className="chat-workout-session" key={`${detail.code}-${session.day}`}>
                  <div className="chat-session-heading">
                    <div>
                      <span className="chat-day-label">SESSION {session.day}</span>
                      <h3>{session.title}</h3>
                    </div>
                    <span className="chat-session-time">{session.estimatedMin} min</span>
                  </div>
                  <WorkoutSessionBody session={session} />
                  <div className="shared-downloads">
                    <SharedDownloadButton code={detail.code} day={session.day} format="workout" />
                    <SharedDownloadButton code={detail.code} day={session.day} format="fit" />
                  </div>
                </section>
              ))}
            </div>

            <section className="card shared-comments">
              <h2>Comments</h2>
              {detail.comments.length === 0 && <p className="mut">No comments yet — start the conversation.</p>}
              <ul className="comment-list">
                {detail.comments.map(c => (
                  <li className="comment" key={c.id}>
                    <div className="comment-meta"><b>{c.authorName}</b><span className="mut tiny">{formatDate(c.createdAt)}</span></div>
                    <p>{c.text}</p>
                  </li>
                ))}
              </ul>
              {user?.id ? (
                <form className="comment-form" onSubmit={submitComment}>
                  <textarea
                    value={comment}
                    onChange={e => setComment(e.target.value)}
                    maxLength={500}
                    placeholder="Add a comment…"
                    aria-label="Add a comment"
                  />
                  <button type="submit" disabled={busy || !comment.trim()}>{busy ? 'Posting…' : 'Post comment'}</button>
                </form>
              ) : (
                <p className="mut"><a href={signInHref}>Sign in</a> or <a href={signUpHref}>create an account</a> to comment and star this workout.</p>
              )}
            </section>
          </>
        )}
      </main>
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
      <Route path="/watch/:code" component={WatchView} />
      <Route path="/watch" component={WatchView} />
      <Route path="/s/:code" component={SharedWorkoutView} />
      <Route path="/" component={SwimPlanApp} />
    </Switch>
  )
}
