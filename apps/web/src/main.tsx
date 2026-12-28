import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/tokens.css';
import './styles/ui.css';
import './styles/shell.css';
import './styles/hub.css';
import './styles/models.css';
import './styles/studio.css';
import './styles/workspace-chat.css';
import './styles/pet.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
