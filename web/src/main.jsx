import React from 'react'
import ReactDOM from 'react-dom/client'
import { ClerkProvider } from '@clerk/react'
import { publishableKeyFromHost } from '@clerk/react/internal'
import { shadcn } from '@clerk/themes'
import { Router as WouterRouter, useLocation } from 'wouter'
import App from './App.jsx'
import './styles.css'

const clerkPublishableKey = publishableKeyFromHost(
  window.location.hostname,
  import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
)
const clerkProxyUrl = import.meta.env.VITE_CLERK_PROXY_URL
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '')
const clerkAppearance = {
  theme: shadcn,
  variables: {
    colorPrimary: '#818cf8',
    colorForeground: '#e8ecf3',
    colorMutedForeground: '#93a1b8',
    colorBackground: '#151b26',
    colorInput: '#0e1420',
    colorInputForeground: '#e8ecf3',
    colorNeutral: '#243046',
    fontFamily: 'system-ui, sans-serif',
    borderRadius: '0.75rem',
  },
  elements: {
    card: 'bg-[#151b26] border border-[#243046] shadow-none',
    headerTitle: 'text-[#e8ecf3]',
    headerSubtitle: 'text-[#93a1b8]',
    socialButtonsBlockButton: 'bg-[#0e1420] border-[#243046] text-[#e8ecf3]',
    socialButtonsBlockButtonText: 'text-[#e8ecf3]',
    formFieldLabel: 'text-[#93a1b8]',
    formFieldInput: 'bg-[#0e1420] border-[#243046] text-[#e8ecf3]',
    formButtonPrimary: 'bg-[#818cf8] hover:bg-[#5eead4] text-[#06121a]',
    footerActionLink: 'text-[#5eead4]',
    footerActionText: 'text-[#93a1b8]',
  },
}

function stripBase(path) {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || '/'
    : path
}

if (!clerkPublishableKey) {
  throw new Error('Missing managed Clerk publishable key')
}

function ClerkApp() {
  const [, setLocation] = useLocation()

  return (
    <ClerkProvider
      publishableKey={clerkPublishableKey}
      proxyUrl={clerkProxyUrl}
      appearance={clerkAppearance}
      signInUrl={`${basePath}/sign-in`}
      signUpUrl={`${basePath}/sign-up`}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <App />
    </ClerkProvider>
  )
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <WouterRouter base={basePath}>
    <ClerkApp />
  </WouterRouter>,
)
