/* miniaudio-v305.js — ミニゲーム「月あかりミニバトル」音の後読み修正 (v300)
 *
 * 背景 (v298/v299 で BGM も SE も鳴らなくなった):
 *  旧経路は HTMLAudioElement を遅延読込時 (ユーザー操作の外) に
 *  preload=auto + load() で作り、play() の失敗を catch で握り潰して
 *  二度と再試行しなかった。さらに playSE/playBGM は
 *  「muted (本編 AudioSys.muted を open 時に継承) または mgActive=false」
 *  で無言で return する。どれか1つでも当たると、その試合ずっと無音になる。
 *
 * このファイルは minigame-v299.js の後に読むだけで、既存ファイルは触らない。
 *  1. 自前の WebAudio エンジンを持つ。AudioContext は最初のタップ
 *     (pointerdown / 開始クリック) の中で resume するので、以後の
 *     試合中 SE (タイマー発) も再生できる。失敗は握り潰さず、
 *     次のタップで再試行する (desired 状態を保持)。
 *  2. 鳴らすべき曲は DOM の状態から決める (data-screen / 一時停止ベール /
 *     結果の勝敗 / 画面表示 / 消音 aria-pressed)。mgActive ゲートで
 *     旧 playBGM が return しても、画面が試合中ならこちらが鳴らす。
 *  3. 旧経路の play() はミニ画面表示中だけ横取りして自前エンジンへ
 *     振り替える (二重再生防止)。SE の意図・音量はそのまま使う。
 *  4. 消音時は無音、解除後は状態機械が1回だけ鳴らす。閉じたら止め、
 *     開き直したら画面状態に応じて鳴らす。同じ曲の二重開始はしない。
 *
 * 意図した曲: 作戦=無音 / 試合中=bgm-battle-180 / 結果(勝ち)=bgm-victory-132
 *             結果(負け)=無音 (いずれも v299 の仕様どおり)
 */
(function () {
  "use strict";
  if (window.__miniAudioV300) return;
  window.__miniAudioV300 = true;

  var BGM = {
    battle: { url: "assets/bgm-battle-180.mp3", vol: 0.42 },
    win: { url: "assets/bgm-victory-132.mp3", vol: 0.34 }
  };
  var SE_FILES = [
    "se-09-select", "se-30-go", "se-03-swing", "se-12-bighit",
    "se-05-block", "se-06-ko", "se-20-win", "se-18-lose",
    "se-25-cheer", "se-special-charge", "se-21-justguard", "se-14-shoot"
  ];

  function $(id) { return document.getElementById(id); }
  function log() {
    try { console.debug.apply(console, ["[miniaudio-v300]"].concat([].slice.call(arguments))); } catch (e) {}
  }

  /* ---------- DOM 状態 ---------- */
  function miniVisible() {
    var scr = $("scr-minigame");
    return !!(scr && !scr.classList.contains("hidden"));
  }
  function screenName() {
    var app = $("mg-app");
    return app ? (app.getAttribute("data-screen") || "strategy") : "strategy";
  }
  function isMuted() {
    var btn = $("mg-btn-sound");
    if (btn) {
      var pressed = btn.getAttribute("aria-pressed");
      if (pressed === "false") return true;   /* aria-pressed=false = 消音中 */
      if (pressed === "true") return false;
    }
    return !!(window.AudioSys && window.AudioSys.muted);
  }
  function battlePaused() {
    var veil = $("mg-pause-veil");
    return !!(veil && veil.classList.contains("on"));
  }
  function battleOver() {
    /* endBattle は mg-btn-pause を隠す。試合画面のまま決着〜結果表示の間は無音 */
    var btn = $("mg-btn-pause");
    return !!(btn && btn.hidden);
  }
  function resultIsWin() {
    var v = $("mg-verdict");
    return !!(v && v.textContent && v.textContent.indexOf("勝ち") >= 0);
  }
  /* 画面状態から「鳴らすべき曲」を決める。null = 無音が正解 */
  function desiredTrack() {
    if (!miniVisible() || isMuted()) return null;
    var s = screenName();
    if (s === "battle") {
      if (battlePaused() || battleOver()) return null;
      return "battle";
    }
    if (s === "result") return resultIsWin() ? "win" : null;
    return null; /* strategy */
  }

  /* ---------- WebAudio エンジン (主) / HTMLAudio (予備) ---------- */
  var ctx = null, master = null, ctxFailed = false;
  var buffers = {};        /* url -> AudioBuffer */
  var bufferJobs = {};     /* url -> Promise */
  var rawCache = {};       /* url -> Promise<ArrayBuffer> (操作前に取得だけ済ませる) */
  var bgmSource = null, bgmGain = null, playingTrack = null;
  var bgmStartedAt = 0, bgmOffset = {}; /* 一時停止/消音からの位置再開用 */
  var activeSe = [];       /* {src, gain} */
  var fallbackEls = {};    /* url -> HTMLAudioElement (予備経路) */
  var ownEls = (typeof WeakSet !== "undefined") ? new WeakSet() : null;
  var lastError = null;

  function fetchRaw(url) {
    if (!rawCache[url]) {
      rawCache[url] = fetch(url).then(function (r) {
        if (!r.ok) throw new Error(url + " HTTP " + r.status);
        return r.arrayBuffer();
      });
      rawCache[url].catch(function () { delete rawCache[url]; });
    }
    return rawCache[url];
  }
  /* 音声データの取得だけ先に済ませる (再生はしないので操作前でも安全) */
  try {
    fetchRaw(BGM.battle.url); fetchRaw(BGM.win.url);
    SE_FILES.forEach(function (n) { fetchRaw("assets/" + n + ".mp3"); });
  } catch (e) {}

  function ensureCtx() {
    if (ctx || ctxFailed) return ctx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { ctxFailed = true; return null; }
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 1;
      master.connect(ctx.destination);
    } catch (e) { ctxFailed = true; lastError = String(e); log("AudioContext 作成失敗", e); }
    return ctx;
  }
  function resumeCtx() {
    if (!ensureCtx()) return Promise.resolve(false);
    if (ctx.state === "running") return Promise.resolve(true);
    try {
      var p = ctx.resume();
      if (p && p.catch) p.catch(function (e) { lastError = String(e); log("ctx.resume 失敗", e); });
      return Promise.resolve(p).then(function () { return ctx.state === "running"; },
        function () { return false; });
    } catch (e) { lastError = String(e); return Promise.resolve(false); }
  }
  function loadBuffer(url) {
    if (buffers[url]) return Promise.resolve(buffers[url]);
    if (!bufferJobs[url]) {
      bufferJobs[url] = fetchRaw(url).then(function (ab) {
        if (!ensureCtx()) throw new Error("no AudioContext");
        return ctx.decodeAudioData(ab.slice(0));
      }).then(function (buf) {
        buffers[url] = buf;
        reconcile("buffer-ready:" + url);
        return buf;
      }).catch(function (e) {
        delete bufferJobs[url];
        lastError = String(e);
        log("音声読込失敗 (予備経路へ)", url, e);
        reconcile("buffer-failed:" + url);
        return null;
      });
    }
    return bufferJobs[url];
  }
  function preloadAll() {
    if (!ensureCtx()) return;
    loadBuffer(BGM.battle.url); loadBuffer(BGM.win.url);
    SE_FILES.forEach(function (n) { loadBuffer("assets/" + n + ".mp3"); });
  }

  /* 予備: HTMLAudioElement (WebAudio が使えない/読めない時だけ) */
  function fallbackEl(url, loop, vol) {
    var el = fallbackEls[url];
    if (!el) {
      el = new Audio(url);
      el.loop = !!loop;
      el.preload = "auto";
      if (ownEls) ownEls.add(el);
      fallbackEls[url] = el;
    }
    el.volume = vol;
    el.muted = false;
    return el;
  }
  function fallbackPlay(url, loop, vol) {
    try {
      var el = fallbackEl(url, loop, vol);
      if (!el.paused) return true;
      var p = el.play();
      if (p && p.catch) p.catch(function (e) {
        lastError = String(e); log("予備 play 失敗 (次タップで再試行)", url, e);
      });
      return true;
    } catch (e) { lastError = String(e); return false; }
  }
  function fallbackStop(url) {
    var el = fallbackEls[url];
    if (el) { try { el.pause(); } catch (e) {} }
  }

  /* ---------- BGM 状態機械 (二重開始なし・1回だけ) ---------- */
  var restartPending = false; /* 開始/再戦クリックで頭から鳴らす */

  function stopBgm() {
    if (bgmSource && playingTrack && ctx && buffers[BGM[playingTrack].url]) {
      var dur = buffers[BGM[playingTrack].url].duration || 0;
      var pos = (bgmOffset[playingTrack] || 0) + (ctx.currentTime - bgmStartedAt);
      bgmOffset[playingTrack] = dur > 0 ? pos % dur : 0;
    }
    if (bgmSource) {
      try { bgmSource.onended = null; bgmSource.stop(); } catch (e) {}
      try { bgmSource.disconnect(); } catch (e) {}
      bgmSource = null;
    }
    if (bgmGain) { try { bgmGain.disconnect(); } catch (e) {} bgmGain = null; }
    Object.keys(BGM).forEach(function (k) { fallbackStop(BGM[k].url); });
    if (playingTrack) log("BGM 停止", playingTrack);
    playingTrack = null;
  }
  function startBgm(track) {
    var def = BGM[track];
    if (!def) return;
    if (playingTrack === track && !restartPending) return; /* 既に鳴っている */
    var restart = restartPending;
    stopBgm();
    restartPending = false;
    if (restart) bgmOffset[track] = 0;
    playingTrack = track; /* 先に確定させて二重開始を防ぐ。失敗時は reconcile が再試行 */
    if (ensureCtx() && buffers[def.url]) {
      try {
        bgmGain = ctx.createGain();
        bgmGain.gain.value = def.vol;
        bgmGain.connect(master);
        bgmSource = ctx.createBufferSource();
        bgmSource.buffer = buffers[def.url];
        bgmSource.loop = true;
        bgmSource.connect(bgmGain);
        bgmStartedAt = ctx.currentTime;
        bgmSource.start(0, bgmOffset[track] || 0);
        log("BGM 開始", track, "vol=" + def.vol, "ctx=" + ctx.state);
        return;
      } catch (e) { lastError = String(e); log("BGM 開始失敗", track, e); bgmSource = null; }
    }
    if (ensureCtx() && !buffers[def.url] && !ctxFailed) {
      loadBuffer(def.url); /* 読めたら reconcile("buffer-ready") で開始 */
      log("BGM 読込待ち", track);
      return;
    }
    /* WebAudio 不可: 予備経路 */
    if (!fallbackPlay(def.url, true, def.vol)) playingTrack = null;
    else log("BGM 開始 (予備)", track);
  }
  function reconcile(reason) {
    var want = desiredTrack();
    if (!want) {
      if (playingTrack) stopBgm();
      if (!miniVisible() || isMuted()) stopAllSe();
      return;
    }
    if (playingTrack !== want || restartPending) { startBgm(want); return; }
    /* 鳴らすべきなのに実体が無い (読込待ち/ctx停止/失敗) なら再試行 */
    if (ctx && ctx.state !== "running") { resumeCtx(); return; }
    if (ensureCtx() && !buffers[BGM[want].url]) { loadBuffer(BGM[want].url); return; }
    if (ensureCtx() && buffers[BGM[want].url] && !bgmSource && !fallbackEls[BGM[want].url]) {
      playingTrack = null; startBgm(want);
    }
  }

  /* ---------- SE ---------- */
  function stopAllSe() {
    activeSe.slice().forEach(function (item) {
      try { item.src.stop(); } catch (e) {}
      try { item.src.disconnect(); } catch (e) {}
    });
    activeSe = [];
    SE_FILES.forEach(function (n) { fallbackStop("assets/" + n + ".mp3"); });
  }
  function playSeFile(file, vol) {
    if (!miniVisible() || isMuted()) return;
    var url = "assets/" + file + ".mp3";
    var v = (typeof vol === "number" && vol > 0) ? Math.min(vol, 1) : 0.8;
    if (ensureCtx() && buffers[url]) {
      try {
        var gain = ctx.createGain();
        gain.gain.value = v;
        gain.connect(master);
        var src = ctx.createBufferSource();
        src.buffer = buffers[url];
        src.connect(gain);
        var item = { src: src, gain: gain };
        src.onended = function () {
          activeSe = activeSe.filter(function (x) { return x !== item; });
          try { src.disconnect(); gain.disconnect(); } catch (e) {}
        };
        activeSe.push(item);
        src.start();
        return;
      } catch (e) { lastError = String(e); log("SE 開始失敗", file, e); }
    }
    if (ensureCtx() && !buffers[url] && !ctxFailed) {
      /* 読込待ちの1音は短時間だけ保留し、読めたら鳴らす (初回タップ対策) */
      var queuedAt = Date.now();
      loadBuffer(url).then(function (buf) {
        if (buf && Date.now() - queuedAt < 1200) playSeFile(file, vol);
      });
      log("SE 読込待ち (保留)", file);
      return;
    }
    fallbackPlay(url, false, v);
  }

  /* ---------- 旧経路 play() の横取り (ミニ表示中のみ) ---------- */
  function classifySrc(src) {
    if (!src) return null;
    if (/bgm-battle-180\.mp3/.test(src)) return { kind: "bgm", track: "battle" };
    if (/bgm-victory-132\.mp3/.test(src)) return { kind: "bgm", track: "win" };
    var m = /(se-[a-z0-9-]+)\.mp3/.exec(src);
    if (m) return { kind: "se", file: m[1] };
    return null;
  }
  if (typeof HTMLMediaElement !== "undefined" && HTMLMediaElement.prototype &&
      HTMLMediaElement.prototype.play) {
    var origPlay = HTMLMediaElement.prototype.play;
    var origPause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.play = function () {
      var el = this;
      if (ownEls && ownEls.has(el)) return origPlay.apply(el, arguments);
      if (!miniVisible()) return origPlay.apply(el, arguments);
      var c = classifySrc(el.currentSrc || el.src || "");
      if (!c) return origPlay.apply(el, arguments);
      /* 旧要素は鳴らさない (二重防止)。意図だけ自前エンジンへ */
      try { if (origPause) origPause.call(el); } catch (e) {}
      if (c.kind === "bgm") {
        /* 画面状態が正。決着直後の勝利曲などは結果画面遷移で reconcile が拾う */
        reconcile("intercept-bgm:" + c.track);
      } else {
        playSeFile(c.file, el.volume);
      }
      return Promise.resolve();
    };
  }

  /* ---------- ユーザー操作で解錠 + 再試行 ---------- */
  function onGesture() {
    if (!miniVisible()) return;
    resumeCtx().then(function () { preloadAll(); reconcile("gesture"); });
    preloadAll();
  }
  document.addEventListener("pointerdown", onGesture, true);
  document.addEventListener("keydown", onGesture, true);

  document.addEventListener("click", function (ev) {
    if (!miniVisible()) return;
    var t = ev.target;
    var btn = (t && t.closest) ? t.closest("button") : null;
    var id = btn ? btn.id : "";
    if (id === "mg-btn-start" || id === "mg-btn-rematch") {
      /* クリックの中で解錠し、試合曲を頭から。画面遷移は直後の
         旧ハンドラが行うので、ここでは desired を先取りせず
         restart だけ予約して、遷移後の reconcile/横取りで開始する。
         ただし ctx.resume はこの操作の中で済ませる (解錠の要)。 */
      restartPending = true;
      resumeCtx().then(function () { preloadAll(); reconcile("start-click"); });
      preloadAll();
      /* 旧ハンドラ実行後 (同 tick の後) にも一度合わせる */
      setTimeout(function () { reconcile("start-click-after"); }, 0);
    } else if (id === "mg-btn-sound" || id === "mg-btn-pause" ||
               id === "mg-btn-back" || id === "mg-btn-menu") {
      /* 旧ハンドラが状態を変えた後に合わせる (消音解除で1回だけ鳴る) */
      setTimeout(function () { reconcile("click:" + id); }, 0);
    }
  }, true);

  /* ---------- 状態変化の監視 + 安全網ポーリング ---------- */
  if (typeof MutationObserver !== "undefined") {
    var mo = new MutationObserver(function () { reconcile("mutation"); });
    var watch = function (el, opts) { if (el) mo.observe(el, opts); };
    watch($("scr-minigame"), { attributes: true, attributeFilter: ["class"] });
    watch($("mg-app"), { attributes: true, attributeFilter: ["data-screen"] });
    watch($("mg-pause-veil"), { attributes: true, attributeFilter: ["class"] });
    watch($("mg-btn-pause"), { attributes: true, attributeFilter: ["hidden"] });
    watch($("mg-btn-sound"), { attributes: true, attributeFilter: ["aria-pressed"] });
    watch($("mg-verdict"), { childList: true, characterData: true, subtree: true });
  }
  if (!window.__MINIAUDIO_NO_POLL) {
    setInterval(function () { reconcile("poll"); }, 400);
  }
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) reconcile("visible");
    else if (playingTrack) { /* 隠れたら止める。戻ったら reconcile で再開 */ stopBgm(); stopAllSe(); }
  });

  /* 診断用 (親/実機確認で状態を見える形にする) */
  window.MiniAudioV300 = {
    version: "v300",
    reconcile: reconcile,
    state: function () {
      return {
        miniVisible: miniVisible(),
        screen: screenName(),
        muted: isMuted(),
        desiredTrack: desiredTrack(),
        playingTrack: playingTrack,
        ctxState: ctx ? ctx.state : (ctxFailed ? "failed" : "not-created"),
        bgmSourceAlive: !!bgmSource,
        activeSe: activeSe.length,
        buffersLoaded: Object.keys(buffers),
        lastError: lastError
      };
    }
  };
  log("読込完了", window.MiniAudioV300.state());
})();
