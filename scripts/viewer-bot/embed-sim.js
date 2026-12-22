/**
 * YouTube e Vimeo de mentira para o party-join-check: mesma API, tocando o vídeo local.
 * Imita o que dá problema na entrada: o salto demora 900 ms e o tempo antigo continua sendo
 * informado por 300 ms; saltar um vídeo parado faz tocar; e o primeiro play solta uma pausa sozinho.
 */
(() => {
  const SEEK_MS = 900;
  const STALE_MS = 300;
  function engine(iframe, emit) {
    const video = document.createElement('video');
    video.src = 'http://video.teste.example/video.webm';
    video.preload = 'auto';
    video.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    iframe.after(video);
    if (window.__join) window.__join.embed = video;
    let stale = null;
    let wantsPlay = false;
    let glitched = false;
    let seekId = 0;
    const play = () => {
      wantsPlay = true;
      video.play().then(() => {
        emit('playing');
        if (glitched) return;
        glitched = true;
        setTimeout(() => { if (wantsPlay) { wantsPlay = false; video.pause(); emit('paused'); } }, 150);
      }, () => emit('blocked'));
    };
    const pause = () => { wantsPlay = false; if (!video.paused) { video.pause(); emit('paused'); } };
    const seek = (to) => {
      const id = ++seekId;
      stale = video.currentTime;
      setTimeout(() => { if (id === seekId) stale = null; }, STALE_MS);
      video.pause();
      video.currentTime = to;
      emit('buffering');
      return new Promise((resolve) => setTimeout(() => {
        if (id === seekId) { play(); emit('seeked'); }
        resolve();
      }, SEEK_MS));
    };
    return { video, play, pause, seek, time: () => stale ?? video.currentTime };
  }

  const YT = { PlayerState: { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 } };
  YT.Player = class {
    constructor(iframe, { events }) {
      this.iframe = iframe;
      this.state = 5;
      const codes = { playing: 1, paused: 2, buffering: 3 };
      this.core = engine(iframe, (name) => {
        if (name === 'blocked') return events.onAutoplayBlocked?.();
        if (!(name in codes)) return;
        this.state = codes[name];
        events.onStateChange({ data: this.state, target: this });
      });
      this.core.video.addEventListener('loadedmetadata', () => setTimeout(() => events.onReady({ target: this }), 200), { once: true });
    }
    getIframe() { return this.iframe; }
    getDuration() { return this.core.video.duration || 0; }
    getCurrentTime() { return this.core.time(); }
    getPlayerState() { return this.state; }
    getPlaybackRate() { return this.core.video.playbackRate; }
    setPlaybackRate(rate) { this.core.video.playbackRate = rate; }
    getAvailablePlaybackRates() { return [0.5, 1, 1.5, 2]; }
    getAvailableQualityLevels() { return ['hd720', 'large']; }
    getPlaybackQuality() { return 'hd720'; }
    getVideoData() { return { isLive: false }; }
    getVideoLoadedFraction() { return 0.1; }
    playVideo() { this.core.play(); }
    pauseVideo() { this.core.pause(); }
    seekTo(to) { void this.core.seek(to); }
    setVolume(value) { this.core.video.volume = value / 100; }
    mute() { this.core.video.muted = true; }
    unMute() { this.core.video.muted = false; }
    loadModule() {}
    getOption() {}
    setOption() {}
    getOptions() { return []; }
    destroy() { this.core.video.remove(); }
  };

  class VimeoPlayer {
    constructor(iframe) {
      this.handlers = {};
      this.core = engine(iframe, (name) => {
        const data = { seconds: this.core.time(), duration: this.core.video.duration };
        const event = { playing: 'play', paused: 'pause', buffering: 'bufferstart', seeked: 'seeked' }[name];
        for (const handler of this.handlers[event] ?? []) handler(data);
        if (name === 'playing') for (const handler of this.handlers.bufferend ?? []) handler({});
      });
      this.loaded = new Promise((resolve) => this.core.video.addEventListener('loadedmetadata', () => setTimeout(resolve, 200), { once: true }));
    }
    on(name, handler) { (this.handlers[name] ??= []).push(handler); }
    ready() { return this.loaded; }
    async getDuration() { return this.core.video.duration || 0; }
    async getCurrentTime() { return this.core.time(); }
    async getPaused() { return this.core.video.paused; }
    async play() { this.core.play(); }
    async pause() { this.core.pause(); }
    setCurrentTime(to) { return this.core.seek(to); }
    async getPlaybackRate() { return this.core.video.playbackRate; }
    async setPlaybackRate(rate) { this.core.video.playbackRate = rate; }
    async setVolume(value) { this.core.video.volume = value; }
    async setMuted(value) { this.core.video.muted = value; }
    async destroy() { this.core.video.remove(); }
  }

  if (document.currentScript?.src.includes('vimeo')) window.Vimeo = { Player: VimeoPlayer };
  else {
    window.YT = YT;
    window.onYouTubeIframeAPIReady?.();
  }
})();
