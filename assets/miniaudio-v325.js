/* miniaudio-v314.js — 「かんたんバトル」の音（v314）
 *
 * v300の状態機械（画面状態から鳴らすべき曲を決める／消音同期／
 * 閉じたら止まる／再入場で鳴る／二重再生なし）はそのまま。
 * BGMはチップチューン工房2産のまま:
 *   試合中 = 「かんたんバトル」 / 結果(勝ち) = 「勝利の凱旋」 /
 *   作戦・結果(負け) = 無音（v299の仕様どおり）
 * 効果音は v314 で差し替え前へ復帰: 旧mp3を本編 AudioSys.se 経由で
 * 鳴らす（デコード済みバッファ共有で、Audio要素の都度再生より軽い）。
 * 旧経路（minigame側の Audio 要素）の play() はミニ表示中だけ
 * 横取りして自前へ振り替える（二重再生防止）。
 */
(function () {
  "use strict";
  if (window.__miniAudioV313) return;
  window.__miniAudioV313 = true;

  /* 旧SEファイル名 → 本編 AudioSys.se の名前（旧mp3そのもの） */
  var SE_MAP = {
    "se-09-select": "select",
    "se-30-go": "go",
    "se-03-swing": "swing",
    "se-12-bighit": "bigHit",
    "se-05-block": "block",
    "se-06-ko": "ko",
    "se-20-win": "win",
    "se-18-lose": "lose",
    "se-25-cheer": "cheer",
    "se-special-charge": "special",
    "se-21-justguard": "justGuard",
    "se-14-shoot": "shoot"
  };
  var TRACK_ID = { battle: "minigame", win: "victory-bgm" };

  function $(id) { return document.getElementById(id); }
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
    var btn = $("mg-btn-pause");
    return !!(btn && btn.hidden);
  }
  function resultIsWin() {
    var v = $("mg-verdict");
    return !!(v && v.textContent && v.textContent.indexOf("勝ち") >= 0);
  }
  /* 画面状態から「鳴らすべき曲」を決める。null = 無音が正解 */
  function desiredTrack() {
    if (!miniVisible()) return null;
    var s = screenName();
    if (s === "battle") {
      if (battlePaused() || battleOver()) return null;
      return "battle";
    }
    if (s === "result") return resultIsWin() ? "win" : null;
    return null; /* strategy */
  }

  var lastSent = "__init__";
  function reconcile() {
    var want = desiredTrack();
    var id = want ? TRACK_ID[want] : null;
    var muted = isMuted();
    var key = (id || "") + "|" + (muted ? "1" : "0");
    if (key === lastSent) return;
    if (!window.ChipAudio) return; /* chipaudio読込後に送る */
    lastSent = key;
    window.ChipAudio.setMini(id, muted);
  }
  function playSeFile(file) {
    if (!miniVisible() || isMuted()) return;
    var name = SE_MAP[file] || "click";
    var A = window.AudioSys;
    if (!A) return;
    A.init();
    if (A.loadFileSe) A.loadFileSe();
    A.se(name);
  }

  /* 旧経路 play() の横取り（ミニ表示中のみ・二重再生防止） */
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
      if (!miniVisible()) return origPlay.apply(el, arguments);
      var c = classifySrc(el.currentSrc || el.src || "");
      if (!c) return origPlay.apply(el, arguments);
      try { if (origPause) origPause.call(el); } catch (e) {}
      if (c.kind === "bgm") reconcile();
      else playSeFile(c.file);
      return Promise.resolve();
    };
  }

  /* ユーザー操作で解錠 + 再試行 */
  function onGesture() {
    if (!miniVisible()) return;
    if (window.AudioSys) {
      window.AudioSys.init();
      if (window.AudioSys.ctx && window.AudioSys.ctx.resume) {
        window.AudioSys.ctx.resume();
      }
    }
    lastSent = "__init__";
    reconcile();
  }
  document.addEventListener("pointerdown", onGesture, true);
  document.addEventListener("keydown", onGesture, true);
  document.addEventListener("click", function (ev) {
    if (!miniVisible()) return;
    var t = ev.target;
    var btn = (t && t.closest) ? t.closest("button") : null;
    var id = btn ? btn.id : "";
    if (id === "mg-btn-start" || id === "mg-btn-rematch" ||
        id === "mg-btn-sound" || id === "mg-btn-pause" ||
        id === "mg-btn-back" || id === "mg-btn-menu") {
      setTimeout(reconcile, 0);
    }
  }, true);

  if (typeof MutationObserver !== "undefined") {
    var mo = new MutationObserver(function () { reconcile(); });
    var watch = function (el, opts) { if (el) mo.observe(el, opts); };
    var watchAll = function () {
      watch($("scr-minigame"), { attributes: true, attributeFilter: ["class"] });
      watch($("mg-app"), { attributes: true, attributeFilter: ["data-screen"] });
      watch($("mg-pause-veil"), { attributes: true, attributeFilter: ["class"] });
      watch($("mg-btn-pause"), { attributes: true, attributeFilter: ["hidden"] });
      watch($("mg-btn-sound"), { attributes: true, attributeFilter: ["aria-pressed"] });
      watch($("mg-verdict"), { childList: true, characterData: true, subtree: true });
    };
    watchAll();
    /* かんたんバトルDOMは遅延読込で後から現れる */
    setInterval(watchAll, 1500);
  }
  if (!window.__MINIAUDIO_NO_POLL) {
    setInterval(reconcile, 400);
  }
  document.addEventListener("visibilitychange", function () { reconcile(); });

  window.MiniAudioV313 = {
    version: "v316",
    reconcile: reconcile,
    state: function () {
      return {
        miniVisible: miniVisible(),
        screen: screenName(),
        muted: isMuted(),
        desiredTrack: desiredTrack(),
        chip: window.ChipAudio ? window.ChipAudio.state() : null
      };
    }
  };
})();
