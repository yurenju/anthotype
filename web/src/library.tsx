// The page behind the login. It must not load the engine or the decoder, which
// are several MB.
import './global.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { CrashGuard } from './ui/CrashGuard.tsx';
import { Library } from './ui/Library.tsx';
import { LoginGate } from './ui/login/LoginGate.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing in library.html');
createRoot(root).render(
  <StrictMode>
    <CrashGuard text="雲端的照片不受影響，可以重新打開畫面。" onBug={console.error}>
      <LoginGate>
        <Library />
      </LoginGate>
    </CrashGuard>
  </StrictMode>,
);
