/**
 * Entry of the Zalo call window (call.html, opened by electron/app/calls/callWindow.ts). Kept small: no app store, no IPC
 * layer of the main window, only window.deplaoCall from the call window's own preload.
 */
import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import { installInputModality } from './lib/app/inputModality';
import { CallScreen } from './components/calls/CallScreen';

// The call window is always dark, whatever the app theme
document.documentElement.dataset.theme = 'dark';
installInputModality();

ReactDOM.createRoot(document.getElementById('root')!).render(<CallScreen />);
