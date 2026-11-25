import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { DesktopOnly } from './components/DesktopOnly'
import { initTheme } from './lib/theme'
import './index.css'

initTheme()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {typeof window.rig === 'undefined' ? <DesktopOnly /> : <App />}
  </StrictMode>,
)
