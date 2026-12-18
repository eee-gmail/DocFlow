import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import './studio.css'
import './finish.css'
import './desktop.css'
import './library.css'
import './deskFinish.css'
import './dialogFinish.css'
import './workspace.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
