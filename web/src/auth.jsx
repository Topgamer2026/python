// Real local auth client: credentials go to the SQLite-backed API, and the
// session is kept in an httpOnly cookie (no tokens in localStorage).
import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { useLocation } from 'wouter'

const AuthContext = createContext(null)
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '')
// The static build has no server: accounts live in this browser only. The
// local full-stack app (localhost:5000) uses a separate SQLite account store,
// so the same email/password there will not work here (and vice versa).
const isStaticSite = import.meta.env.VITE_STATIC === 'true'

async function request(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  })
  const text = await res.text()
  let body = {}
  try { body = text ? JSON.parse(text) : {} } catch { body = { error: text.slice(0, 200) } }
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`)
  return body
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    try {
      const data = await request('/api/auth/me')
      setUser(data.user || null)
    } catch {
      setUser(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  const signIn = useCallback(async (email, password) => {
    const data = await request('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) })
    setUser(data.user)
    return data.user
  }, [])

  const signUp = useCallback(async (email, password, name) => {
    const data = await request('/api/auth/register', { method: 'POST', body: JSON.stringify({ email, password, name }) })
    setUser(data.user)
    return data.user
  }, [])

  const signOut = useCallback(async () => {
    try { await request('/api/auth/logout', { method: 'POST' }) } catch { /* ignore */ }
    setUser(null)
  }, [])

  return (
    <AuthContext.Provider value={{ user, loading, refresh, signIn, signUp, signOut }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}

// Drop-in hooks used by the existing UI.
export function useUser() {
  const { user, loading } = useAuth()
  return {
    isLoaded: !loading,
    user: user ? { id: user.id, primaryEmailAddress: { emailAddress: user.email } } : null,
  }
}

export function useClerk() {
  const { signOut } = useAuth()
  return { signOut }
}

function AuthForm({ mode }) {
  const { signIn, signUp } = useAuth()
  const [, navigate] = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const isSignUp = mode === 'sign-up'
  // Shared-page CTA links add ?next=… so signing in returns to that plan.
  const requestedNext = new URLSearchParams(window.location.search).get('next')
  const next = requestedNext && requestedNext.startsWith('/') && !requestedNext.startsWith('//')
    ? requestedNext
    : '/'

  async function submit(e) {
    e.preventDefault()
    setBusy(true); setError('')
    try {
      if (isSignUp) await signUp(email, password, name)
      else await signIn(email, password)
      navigate(next)
    } catch (err) {
      const hint = isStaticSite && !isSignUp
        ? ' Accounts are per-site: one created on localhost:5000 or another device is separate. Create a new account here.'
        : ''
      setError((err.message || 'Could not sign in') + hint)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card auth-form" onSubmit={submit}>
      <h2>{isSignUp ? 'Create your account' : 'Sign in'}</h2>
      <p className="mut">{isStaticSite
        ? 'Account stored in this browser on this site only. Accounts made on localhost:5000 or other devices are separate — create one here.'
        : 'Local account — stored in SQLite on this machine. No external service.'}</p>
      {isSignUp && (
        <label className="field"><span>Name (optional)</span>
          <input value={name} onChange={e => setName(e.target.value)} placeholder="Your name" />
        </label>
      )}
      <label className="field"><span>Email</span>
        <input type="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="you@email.com" />
      </label>
      <label className="field"><span>Password</span>
        <input type="password" required minLength={isSignUp ? 8 : undefined} value={password} onChange={e => setPassword(e.target.value)} placeholder={isSignUp ? 'At least 8 characters' : '••••••••'} />
      </label>
      {error && <p className="auth-error" role="alert">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? 'Working…' : isSignUp ? 'Create account' : 'Sign in'}</button>
      <p className="mut">{isSignUp ? 'Already have an account? ' : 'New here? '}<a href={`${basePath}${isSignUp ? '/sign-in' : '/sign-up'}`}>{isSignUp ? 'Sign in' : 'Create one'}</a></p>
    </form>
  )
}

export function SignIn() { return <AuthForm mode="sign-in" /> }
export function SignUp() { return <AuthForm mode="sign-up" /> }
