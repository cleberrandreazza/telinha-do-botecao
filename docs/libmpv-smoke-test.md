# libmpv local smoke test (Windows)

This is an isolated playback backend. It does not replace PartyPlayer, the party clock, the local HTTP gateway, or PET.

## Runtime DLL

The tested package is the official libmpv 0.42.0 x86_64 Windows LGPL archive.

1. Extract `libmpv-2.dll` from the archive.
2. For `cargo tauri dev`, copy it to `src-tauri/target/debug/libmpv-2.dll`.
3. Alternatively, set `TELINHA_LIBMPV_PATH` to the absolute path of the DLL before starting the app.

The DLL is deliberately not committed to Git. The archive inspected for this integration imports Windows system DLLs; no additional non-system DLL imports were listed in its PE import table.

## Tauri commands

Start playback:

```ts
await invoke('native_mpv_start', { path: 'D:\\Media\\sample.mkv' });
```

Stop playback:

```ts
await invoke('native_mpv_stop');
```

The start command creates a child HWND under the WebView2 host, makes the WebView2 background transparent, loads `libmpv-2.dll` dynamically, sets mpv's `wid` option to the child HWND, initializes libmpv, and issues `loadfile`.

## Scope and limitations of this smoke test

- Windows x64 only.
- One local file at a time.
- The player surface initially occupies the WebView2 host client area; resize tracking and video-region layout are not implemented yet.
- No Watch Party synchronization, track selection, subtitle bridge, playback telemetry, or PET integration.
- PartyPlayer remains the existing path for browser/HLS/YouTube/Vimeo playback.
- The native POC rectangle commands remain separate and are not required for libmpv.

Do not treat this backend as production-ready until it has been built and exercised on Windows with video, audio, stop/restart, window resize, and missing-DLL cases.
