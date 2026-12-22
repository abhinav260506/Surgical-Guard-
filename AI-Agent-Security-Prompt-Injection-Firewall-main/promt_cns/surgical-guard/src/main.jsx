import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx' // v1 rendered the older Popup.jsx, so the Intent Anchor and heatmap UI were never shown
import './index.css'

createRoot(document.getElementById('root')).render(
    <StrictMode>
        <App />
    </StrictMode>,
)
