import { createRoot } from 'react-dom/client'
import Stage from './Stage'
import { connect } from './broadcast'
import '../font.css'
import './source.css'

const root = createRoot(document.getElementById('root')!)
const disconnect = connect((frame) =>
  root.render(frame ? <Stage view={frame.view} display={frame.display} /> : null),
)
window.addEventListener('pagehide', disconnect, { once: true })
