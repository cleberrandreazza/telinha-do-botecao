import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canRunDesktopApp } from './devicePlatform.ts';

const WINDOWS_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const WINDOWS_TOUCH = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; Touch) AppleWebKit/537.36 Chrome/124.0 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const IPAD_DESKTOP_MODE = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const WINDOWS_PHONE = 'Mozilla/5.0 (Windows Phone 10.0; Android 6.0.1; Microsoft; Lumia 950) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/52.0.2743.116 Mobile Safari/537.36 Edge/15.15063';

test('canRunDesktopApp: Windows de PC pode baixar o app', () => {
  assert.equal(canRunDesktopApp({ userAgent: WINDOWS_PC, maxTouchPoints: 0 }), true);
});

test('canRunDesktopApp: notebook Windows com tela de toque continua podendo', () => {
  assert.equal(canRunDesktopApp({ userAgent: WINDOWS_TOUCH, maxTouchPoints: 10 }), true);
});

test('canRunDesktopApp: Android fica de fora', () => {
  assert.equal(canRunDesktopApp({ userAgent: ANDROID, maxTouchPoints: 5 }), false);
});

test('canRunDesktopApp: iPhone e iPad ficam de fora', () => {
  assert.equal(canRunDesktopApp({ userAgent: IPHONE, maxTouchPoints: 5 }), false);
  assert.equal(canRunDesktopApp({ userAgent: IPAD, maxTouchPoints: 5 }), false);
});

test('canRunDesktopApp: iPad em modo desktop (Macintosh com toque) fica de fora', () => {
  assert.equal(canRunDesktopApp({ userAgent: IPAD_DESKTOP_MODE, maxTouchPoints: 5 }), false);
});

test('canRunDesktopApp: Mac e Linux ficam de fora', () => {
  assert.equal(canRunDesktopApp({ userAgent: MAC, maxTouchPoints: 0 }), false);
  assert.equal(canRunDesktopApp({ userAgent: LINUX, maxTouchPoints: 0 }), false);
});

test('canRunDesktopApp: Windows Phone fica de fora mesmo anunciando Android', () => {
  assert.equal(canRunDesktopApp({ userAgent: WINDOWS_PHONE, maxTouchPoints: 5 }), false);
});

test('canRunDesktopApp: user agent vazio fica de fora', () => {
  assert.equal(canRunDesktopApp({ userAgent: '', maxTouchPoints: 0 }), false);
});
