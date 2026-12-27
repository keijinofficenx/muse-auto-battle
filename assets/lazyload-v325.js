/* ============================================================
   lazyload-v307.js — E-5 読み込み改善（v300新規・後読み前提）
   ------------------------------------------------------------
   既存ファイルは編集しない。index.html body末尾（npc-v299.js の後）に
   <script src="assets/lazyload-v307.js"></script> を1行足すだけで
   以下が有効になる。

   1. 入口ボタンへの「意図先読み」
      ストーリー/かんたんバトル/P2P の入口ボタンに pointerover / focusin /
      touchstart が来たら、そのモードの CSS/JS を <link rel="prefetch">
      で先にキャッシュへ入れる。既存 __loadLazy() は読み込み中表示を
      出すため hover では呼ばない（クリック時にキャッシュ命中で速くなる）。
      Save-Data / 2g 回線では先読みしない（無駄な転送をしない）。
   2. 対戦準備中の先読みAPI
      window.LazyLoadV300.preloadBattle([charId,...]) で、本体の
      loadSheet(def,"high") / queueSheetPrefetch() を使って
      対戦キャラのシート取得を準備画面のうちに始める。
      （本体は既に A優先→B低優先・A完了までBGM保留の仕組みを持つ。
        ここはその入口を準備画面から叩けるようにするだけ）
   3. 実測レポート
      window.LazyLoadV300.report() が PerformanceResourceTiming から
      転送量（transferSize 合計・種別内訳）を返す。実機での
      「初回5MB以内」確認に使う。

   【このファイルだけではできないこと（統合差分として報告済み）】
   - 初期JS/CSS（game-core/game-ui 等）の分割・遅延化は index.html と
     本体の編集が必要。本ファイルは後読みなので初期転送量そのものは
     減らさない（増やすのは本ファイル約5KBのみ）。
   - mini画像の loading="lazy" 化、Bシート取得範囲の限定、
     warmBgmCache の3g除外などは本体側の差分案を参照。
   画質は一切落とさない（素材の再圧縮・縮小はしない）。
   ============================================================ */
(function () {
  "use strict";

  var MODE_FILES = {
    story: ["assets/story-v325.css", "assets/story-v325.js"],
    minigame: ["assets/minigame-v325.css", "assets/minigame-v325.js"],
    p2p: ["assets/p2p-v325.css", "assets/p2p-v325.js"],
    star: ["assets/star-festival-v325.css", "assets/star-festival-v325.js"]
  };
  /* 入口ボタンID → モード。index.html / game-ui-v307.js の実ID。 */
  var ENTRY_BUTTONS = {
    "btn-story-meet": "story",
    "btn-story-challenge": "story",
    "btn-story-restart": "story",
    "btn-menu-meet": "story",
    "btn-menu-challenge": "story",
    "btn-menu-restart": "story",
    "home277-story": "story",
    "btn-menu-minigame": "minigame",
    "btn-p2p-flag": "p2p",
    "btn-star-festival": "star",
    "btn-menu-star": "star",
    "home277-star": "star"
  };

  function connectionAllowsPrefetch() {
    try {
      var c = navigator.connection;
      if (!c) return true;
      if (c.saveData) return false;
      if (/^(slow-)?2g$/.test(c.effectiveType || "")) return false;
      return true;
    } catch (e) {
      return true;
    }
  }

  var prefetched = {};
  function prefetchUrl(url) {
    if (prefetched[url] || typeof document === "undefined") return false;
    prefetched[url] = true;
    var l = document.createElement("link");
    l.rel = "prefetch";
    l.href = url;
    l.as = /\.css$/.test(url) ? "style" : "script";
    document.head.appendChild(l);
    return true;
  }

  function prefetchMode(name) {
    var files = MODE_FILES[name];
    if (!files) return false;
    if (typeof window !== "undefined" && window.__lazyLoaded && window.__lazyLoaded[name]) {
      return false; /* 既に読み込み済み */
    }
    if (!connectionAllowsPrefetch()) return false;
    files.forEach(prefetchUrl);
    return true;
  }

  /* 対戦準備中の先読み: 本体のシート取得機構をそのまま使う。
     ids の先頭2体（主人公・相手）は高優先、残り（サポート等）は
     queueSheetPrefetch の低優先キューへ。 */
  function preloadBattle(ids) {
    if (typeof window === "undefined") return { started: [], queued: [] };
    var charDef = window.charDef, loadSheet = window.loadSheet;
    var queue = window.queueSheetPrefetch;
    var started = [], queued = [], queueDefs = [];
    (ids || []).forEach(function (id, i) {
      var def = charDef ? charDef(id) : null;
      if (!def) return;
      if (i < 2 && loadSheet) {
        loadSheet(def, "high");
        started.push(id);
      } else if (queue) {
        queueDefs.push(def);
        queued.push(id);
      }
    });
    if (queue && queueDefs.length) queue(queueDefs);
    return { started: started, queued: queued };
  }

  /* 実機実測: このページで転送された量の内訳。
     transferSize が 0 のもの（キャッシュ命中等）は件数だけ数える。 */
  function report() {
    var out = { totalTransfer: 0, totalDecoded: 0, cachedCount: 0, byKind: {}, entries: [] };
    if (typeof performance === "undefined" || !performance.getEntriesByType) return out;
    performance.getEntriesByType("resource").forEach(function (e) {
      var kind = e.initiatorType || "other";
      if (!out.byKind[kind]) out.byKind[kind] = { count: 0, transfer: 0 };
      out.byKind[kind].count++;
      out.byKind[kind].transfer += e.transferSize || 0;
      out.totalTransfer += e.transferSize || 0;
      out.totalDecoded += e.decodedBodySize || 0;
      if (!e.transferSize && e.decodedBodySize) out.cachedCount++;
      out.entries.push({
        name: String(e.name || "").split("/").pop(),
        kind: kind,
        transfer: e.transferSize || 0,
        decoded: e.decodedBodySize || 0,
        startMs: Math.round(e.startTime || 0),
        durationMs: Math.round(e.duration || 0)
      });
    });
    out.entries.sort(function (a, b) { return b.transfer - a.transfer; });
    out.totalTransferMiB = Math.round(out.totalTransfer / 1048576 * 1000) / 1000;
    return out;
  }

  function boot() {
    if (typeof document === "undefined") return;
    function onIntent(e) {
      var t = e.target;
      var b = t && t.closest ? t.closest("button") : null;
      if (!b || !b.id) return;
      var mode = ENTRY_BUTTONS[b.id];
      if (mode) prefetchMode(mode);
    }
    document.addEventListener("pointerover", onIntent, { passive: true });
    document.addEventListener("focusin", onIntent);
    document.addEventListener("touchstart", onIntent, { passive: true });
  }

  var api = {
    MODE_FILES: MODE_FILES,
    ENTRY_BUTTONS: ENTRY_BUTTONS,
    prefetchMode: prefetchMode,
    preloadBattle: preloadBattle,
    report: report,
    connectionAllowsPrefetch: connectionAllowsPrefetch
  };
  if (typeof window !== "undefined") {
    window.LazyLoadV300 = api;
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot);
    } else {
      boot();
    }
  }
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
