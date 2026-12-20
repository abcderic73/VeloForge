// ============================================================================
// VeloForge Desktop Preload Bridge (Context-Isolated & Sandboxed)
// Exposes minimal, safe desktop APIs on window.veloforgeDesktop
// ============================================================================

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('veloforgeDesktop', {
  isDesktop: true,
  platform: process.platform,

  // Web Bluetooth device picker bridge
  notifyBluetoothScanStart: () => ipcRenderer.send('vf-bt-start'),
  selectBluetoothDevice: (deviceId) => ipcRenderer.send('vf-bt-select', deviceId),
  cancelBluetoothScan: () => ipcRenderer.send('vf-bt-cancel'),
  onBluetoothDevices: (callback) => {
    const handler = (_event, devices) => callback(devices);
    ipcRenderer.on('vf-bt-devices', handler);
    return () => ipcRenderer.removeListener('vf-bt-devices', handler);
  },

  // System-browser Google Sign-In (returns { idToken, accessToken })
  signInWithGoogle: () => ipcRenderer.invoke('vf-google-signin'),
  cancelGoogleSignIn: () => ipcRenderer.send('vf-google-signin-cancel'),

  // Utilities
  openExternal: (url) => ipcRenderer.send('vf-open-external', url),
  retryLoad: () => ipcRenderer.send('vf-retry-load'),
  setWakeLock: (enabled) => ipcRenderer.send('vf-set-wakelock', Boolean(enabled)),
});
