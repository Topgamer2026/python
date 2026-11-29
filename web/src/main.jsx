import React from 'react'
import ReactDOM from 'react-dom/client'
import { Router as WouterRouter } from 'wouter'
import App from './App.jsx'
import { AuthProvider } from './auth.jsx'
import { installStaticBackend } from './staticBackend.js'
import './styles.css'

// On GitHub Pages there is no Express server: an in-browser backend answers
// the exact same /api/* calls. Local development keeps using the real server.
if (import.meta.env.VITE_STATIC === 'true') installStaticBackend()

const basePath = import.meta.env.BASE_URL.replace(/\/$/, '')

ReactDOM.createRoot(document.getElementById('root')).render(
  <WouterRouter base={basePath}>
    <AuthProvider>
      <App />
    </AuthProvider>
  </WouterRouter>,
)
