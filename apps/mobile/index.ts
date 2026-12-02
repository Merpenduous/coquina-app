import './src/polyfills'; // first: the core needs TextDecoder at load time
import { registerRootComponent } from 'expo';

import { createElement, Fragment } from 'react';
import App from './App';
import { UpdateGate } from './src/ui/UpdateGate';

// A release build tears React Native down on an uncaught JS error and leaves a blank white screen (seen on the first
// emulator run). An error thrown from a tap or a timer is logged and the app carries on; development keeps the red box.
const errorUtils = (globalThis as { ErrorUtils?: { setGlobalHandler(h: (e: unknown, isFatal?: boolean) => void): void } }).ErrorUtils;
if (!__DEV__ && errorUtils !== undefined) {
  errorUtils.setGlobalHandler((e) => {
    console.warn('Uncaught error', e instanceof Error ? `${e.message}
${e.stack ?? ''}` : String(e));
  });
}

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
// The minimum-version gate (src/ui/UpdateGate.tsx) sits over the whole app, whatever it is showing (the Welcome
// flow, the data-error screen, the tabs).
function Root() {
  return createElement(Fragment, null, createElement(App), createElement(UpdateGate));
}
registerRootComponent(Root);
