// Bundled into mobile/www/capacitor-bridge.js by scripts/prepare-web.mjs
// Exposes official Capacitor 7 plugin wrappers to VeloForge's zero-build ES modules.

import { Capacitor, registerPlugin } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { Filesystem, Directory } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';
import { BleClient } from '@capacitor-community/bluetooth-le';
import { KeepAwake } from '@capacitor-community/keep-awake';

// Register native @capacitor-firebase/authentication plugin directly (avoids bundling its unused web.js firebase/auth peer dep)
const FirebaseAuthentication = registerPlugin('FirebaseAuthentication');

window.VeloForgeCap = {
  Capacitor,
  App,
  Browser,
  Filesystem,
  Directory,
  Share,
  SplashScreen,
  StatusBar,
  Style,
  BleClient,
  KeepAwake,
  FirebaseAuthentication,
  appVersion: typeof __VF_APP_VERSION__ !== 'undefined' ? __VF_APP_VERSION__ : '2.0.0',
};
