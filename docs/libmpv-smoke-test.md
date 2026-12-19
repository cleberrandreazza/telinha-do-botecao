# libmpv local smoke test (Windows)

The native backend is selected by PartyPlayer for local torrent-gateway streams on Windows desktop. The torrent engine and room clock remain the existing sources of truth.

## Runtime DLL

The tested package is the official libmpv 0.42.0 x86_64 Windows LGPL archive.

1. Extract `libmpv-2.dll` from the archive.
2. For `cargo tauri dev`, copy it to `src-tauri/target/debug/libmpv-2.dll`.
3. Alternatively, set `TELINHA_LIBMPV_PATH` to the absolute path of the DLL before starting the app.

The DLL is deliberately not committed to Git. The archive inspected for this integration imports Windows system DLLs; no additional non-system DLL imports were listed in its PE import table.

## Tauri commands

Start playback:

```ts
await invoke('native_mpv_start', { source: 'D:\\Media\\sample.mkv' });
```

Stop playback:

```ts
await invoke('native_mpv_stop');
```

The start command creates a child HWND under the WebView2 host, makes the WebView2 background transparent, loads `libmpv-2.dll` dynamically, sets mpv's `wid` option to the child HWND, initializes libmpv, and issues `loadfile`.

## Scope and limitations of this smoke test

- Windows x64 only.
- The command accepts a local file path or the client's `http://127.0.0.1:<port>/m/<token>` playback URL returned by `party_local_start`.
- Torrent data still comes from the per-client `librqbit` session. libmpv reads the local Range-enabled gateway; it does not join the BitTorrent swarm itself.
- The Watch Party adapter uses the room clock for play/pause/seek correction and exposes volume and speed controls.
- HLS, YouTube, Vimeo, direct browser URLs, and non-Windows clients remain on the existing browser player.
- Audio/subtitle track menus and deeper buffering telemetry are not yet bridged to libmpv.
- The native POC rectangle commands remain separate and are not required for libmpv.

The native Watch Party route is implemented but not yet validated on Windows with a real torrent source and two participants. Build and exercise it locally before treating the integration as complete.
