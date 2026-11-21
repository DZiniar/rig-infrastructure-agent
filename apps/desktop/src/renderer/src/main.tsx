import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { DesktopOnly } from './components/DesktopOnly'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {typeof window.rig === 'undefined' ? <DesktopOnly /> : <App />}
  </StrictMode>,
)
