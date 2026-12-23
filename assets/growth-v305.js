/* ============================================================
   growth-v305.js — E-4 成長体感（v300新規・後読み前提）
   ------------------------------------------------------------
   育成画面（自由割り振りオーバーレイ .alloc-overlay）の各能力行に、
   「+1したら戦闘性能が実数値でどう変わるか」を注入表示する。
   既存ファイルは一切編集しない。index.html の body 末尾、
   npc-v299.js の後ろに <script src="assets/growth-v305.js"> を
   1行足すだけで有効化できる（growth-v305.css も head に1行）。

   【実計算式（v299 game-core-v299.js 実コード確認済み）】
   - 基礎割り振り: initialStatAlloc(def,lv)
       合計 = round(100+900*(lv-1)/99) を def.stats 比で配分
   - 戦闘換算値: combatStatsForAlloc(def, 基礎, 自由割り振り)
       各項目 round(260*a/(a+43)) + 特訓(training) + 武器補正
   - 性能倍率: statFxOfCombatStats(combatStats)
       power   = Σ 戦闘換算値[i] * [0.18,0.24,0.14,0.12,0.16,0.16][i]
       dmgMul  = clamp(1+(power-70)*0.0012, 0.82, 1.30)   …与ダメージ倍率
       takenMul= clamp(1-(((げんき+こころ)/2)-70)*0.0007, 0.88, 1.10)
       hpMul   = clamp(1+(げんき換算-70)*0.0012, 0.90, 1.22)
                 最大HP = round(def.hp * hpMul)
       speedMul= clamp(1+(すばやさ換算-64)*0.001, 0.92, 1.14)
                 移動速度換算 = def.speed * speedMul
   - かしこさ換算: gapFramesFor = clamp(round(13-換算/25)+強さ加算,8,16)
                 （自分の強攻撃がパリィされる隙フレーム。小さいほど有利）
                 aiParryNeedFrames = clamp(round(16-換算/18),8,15)
                 （AIパリィ側のとき必要な隙。プレイヤー操作には直接出ない）
   - 吹き飛ばし: power差で clamp(1+(自power-相手power)*0.015,0.7,1.6)

   【正直な注記（効いていないもの）】
   - ゆうき: 専用効果なし。power経由で与ダメージ倍率にだけ効く
     （劣勢時積極性・反撃性能への反映は現行コードに無い）。
   - ちから: 専用効果なし。ただし power 重みが6項目最大(0.24)。
   - こころ: ガード性能・スタン耐性への反映は無い。takenMul のみ。
   - すばやさ: 攻撃後の復帰（後隙）への反映は無い。移動速度のみ。
   - かしこさ: 自律行動の判断精度・技選択への反映は無い。
     パリィ隙フレームのみ。
   - ストーリー側 abilValue（打撃100基準・最大HP1000基準等）の
     表示数値は実戦の倍率と一致しないため、ここでは使わない。
     ストーリー実戦は storyPreview() の計算（下記）を使う。

   本体グローバル関数（combatStatsForAlloc 等）があればそれを直接
   呼ぶので、将来式が変わっても表示は実数値に追従する。無い場合
   （node検証等）は上の式の複製で計算する。
   ============================================================ */
(function () {
  "use strict";

  var STAT_NAMES = ["げんき", "ちから", "かしこさ", "こころ", "すばやさ", "ゆうき"];
  var WEIGHTS = [0.18, 0.24, 0.14, 0.12, 0.16, 0.16];

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function g(name) {
    var v = (typeof window !== "undefined") ? window[name] : undefined;
    return (typeof v === "function") ? v : null;
  }

  /* --- 本体関数優先・無ければ同一式の複製 --- */
  function combatStatsForAlloc(def, base, free) {
    var f = g("combatStatsForAlloc");
    if (f) return f(def, base, free);
    var tr = (def && def.growth && def.growth.training) || [0, 0, 0, 0, 0, 0];
    var wp = (def && def._weaponAlloc) || [0, 0, 0, 0, 0, 0];
    return [0, 1, 2, 3, 4, 5].map(function (i) {
      var a = Math.max(0, ((base || [])[i] || 0) + ((free || [])[i] || 0));
      return Math.max(1, Math.round(260 * a / (a + 43)) + (tr[i] || 0) + (wp[i] || 0));
    });
  }
  function statFx(cs) {
    var f = g("statFxOfCombatStats");
    if (f) return f(cs);
    var power = 0, i;
    for (i = 0; i < 6; i++) power += (cs[i] || 60) * WEIGHTS[i];
    var tough = ((cs[0] || 60) + (cs[3] || 60)) / 2;
    return {
      power: power,
      dmgMul: clamp(1 + (power - 70) * 0.0012, 0.82, 1.3),
      takenMul: clamp(1 - (tough - 70) * 0.0007, 0.88, 1.1),
      hpMul: clamp(1 + ((cs[0] || 60) - 70) * 0.0012, 0.9, 1.22),
      speedMul: clamp(1 + ((cs[4] || 60) - 64) * 0.001, 0.92, 1.14)
    };
  }
  function initialAlloc(def, lv) {
    var f = g("initialStatAlloc");
    if (f) return f(def, lv);
    var cap = Math.round(100 + 900 * (clamp(lv, 1, 100) - 1) / 99);
    var stats = (def && def.stats) || [60, 60, 60, 60, 60, 60];
    var sum = stats.reduce(function (a, v) { return a + Math.max(1, v || 0); }, 0);
    var raw = stats.map(function (v) { return cap * Math.max(1, v || 0) / sum; });
    var out = raw.map(function (v) { return Math.floor(v); });
    var left = cap - out.reduce(function (a, v) { return a + v; }, 0);
    var order = [0, 1, 2, 3, 4, 5].sort(function (a, b) {
      return (raw[b] - out[b]) - (raw[a] - out[a]);
    });
    for (var i = 0; left > 0; i = (i + 1) % 6) { out[order[i]]++; left--; }
    return out;
  }
  function gapFrames(cs) {
    var f = g("gapFramesFor");
    if (f) { try { return f({ combatStats: cs }); } catch (e) { /* fallthrough */ } }
    return clamp(Math.round(13 - (cs[2] || 0) / 25), 8, 16);
  }
  function aiParryNeed(cs) {
    var f = g("aiParryNeedFrames");
    if (f) { try { return f({ combatStats: cs }); } catch (e) { /* fallthrough */ } }
    return clamp(Math.round(16 - (cs[2] || 0) / 18), 8, 15);
  }

  /* 現在の割り振り状態から戦闘性能一式を出す。
     extra: {stat, gain} を渡すと自由割り振りに gain を足した状態。 */
  function metrics(def, lv, free, extra) {
    var free2 = (free || [0, 0, 0, 0, 0, 0]).slice();
    if (extra) free2[extra.stat] = (free2[extra.stat] || 0) + extra.gain;
    var base = initialAlloc(def, lv);
    var cs = combatStatsForAlloc(def, base, free2);
    var fx = statFx(cs);
    var move = def && def.moves && def.moves[0];
    return {
      level: lv, baseAlloc: base, freeAlloc: free2, combatStats: cs,
      power: fx.power, dmgMul: fx.dmgMul, takenMul: fx.takenMul,
      hpMul: fx.hpMul, speedMul: fx.speedMul,
      maxHp: Math.round(((def && def.hp) || 0) * fx.hpMul),
      speed: ((def && def.speed) || 0) * fx.speedMul,
      gapFrames: gapFrames(cs), aiParryNeed: aiParryNeed(cs),
      normalMoveName: move ? move.name : null,
      normalMoveDmg: move ? move.dmg * fx.dmgMul : null
    };
  }

  function fmt(v, digits) { return Number(v).toFixed(digits); }
  function arrow(a, b, digits, unit) {
    return fmt(a, digits) + "→" + fmt(b, digits) + (unit || "");
  }

  /* 能力1項目について gain 分の変化を、実際に効く性能だけ文にする。
     返り値: {stat, gain, before, after, parts:[文字列], text} */
  function preview(def, lv, free, stat, gain) {
    gain = gain == null ? 1 : gain;
    var before = metrics(def, lv, free, null);
    var after = metrics(def, lv, free, { stat: stat, gain: gain });
    var parts = [];
    var csB = before.combatStats[stat], csA = after.combatStats[stat];
    parts.push("戦闘換算 " + csB + "→" + csA);
    if (stat === 0) {
      parts.push("最大HP " + before.maxHp + "→" + after.maxHp);
      parts.push("受けるダメージ ×" + arrow(before.takenMul, after.takenMul, 4));
    }
    if (stat === 3) {
      parts.push("受けるダメージ ×" + arrow(before.takenMul, after.takenMul, 4));
    }
    if (stat === 2) {
      parts.push("強攻撃の隙 " + before.gapFrames + "→" + after.gapFrames + "フレーム（小さいほどパリィされにくい）");
      parts.push("AIパリィ必要隙 " + before.aiParryNeed + "→" + after.aiParryNeed + "フレーム");
    }
    if (stat === 4) {
      parts.push("移動速度 " + arrow(before.speed, after.speed, 2));
    }
    /* 全項目共通: power 経由の与ダメージ倍率（唯一の共通効果） */
    parts.push("与ダメージ ×" + arrow(before.dmgMul, after.dmgMul, 4) +
      (before.normalMoveName
        ? "（『" + before.normalMoveName + "』倍率換算 " +
          arrow(before.normalMoveDmg, after.normalMoveDmg, 1) + "）"
        : ""));
    if (stat === 1 || stat === 5) {
      parts.push("総合power " + arrow(before.power, after.power, 1) + "（吹き飛ばしにも効く）");
    }
    var unchanged = csB === csA &&
      fmt(before.dmgMul, 4) === fmt(after.dmgMul, 4) &&
      before.maxHp === after.maxHp &&
      fmt(before.takenMul, 4) === fmt(after.takenMul, 4) &&
      fmt(before.speed, 2) === fmt(after.speed, 2) &&
      before.gapFrames === after.gapFrames;
    var note = "";
    if (stat === 5) note = "※ゆうき専用の効果は今は無く、与ダメージ倍率だけに効くよ";
    if (stat === 1) note = "※ちから専用の効果は無いけど、与ダメージへの重みは6項目で一番大きいよ";
    if (stat === 3) note = "※ガード性能・スタン耐性には今は効かないよ";
    if (stat === 4) note = "※攻撃後の復帰の速さには今は効かないよ";
    if (stat === 2) note = "※判断の賢さ・技選びには今は効かないよ";
    if (unchanged) {
      note = (note ? note + "。" : "") +
        "+" + gain + "では換算値が丸めで変わらず、性能は表示上そのまま。もっと積むと効いてくるよ";
    }
    return {
      stat: stat, statName: STAT_NAMES[stat], gain: gain,
      before: before, after: after, parts: parts, note: note,
      unchanged: unchanged,
      text: STAT_NAMES[stat] + "+" + gain + "　" + parts.join("・") +
        (note ? "　" + note : "")
    };
  }

  /* ストーリー20Rの実戦換算（abilValue表示とは別物）。
     eff: effStats(M,T) の6項目。実戦では
       - clone def.stats=eff を基礎割り振りの比率に使う
       - statShift = round((eff平均-70)*0.5) が全戦闘換算値に加算
       - 与ダメージ追加倍率 1+0.09*((eff[1]-50)/50)   …ちから
       - 移動速度追加倍率 1+0.05*((eff[4]-50)/50)     …すばやさ
     が実際に効く（story-v299.js 実コード確認済み）。
     げんき/かしこさ/こころ/ゆうきは比率とshift経由の間接効果のみ。 */
  function storyMetrics(def, lv, eff) {
    var avg = eff.reduce(function (a, v) { return a + v; }, 0) / 6;
    var shift = Math.round((avg - 70) * 0.5);
    var clone = Object.assign({}, def, { stats: eff.slice() });
    var base = initialAlloc(clone, lv);
    var cs = combatStatsForAlloc(
      { growth: { training: [0, 0, 0, 0, 0, 0] }, _weaponAlloc: (def && def._weaponAlloc) || [0, 0, 0, 0, 0, 0] },
      base, [0, 0, 0, 0, 0, 0]
    ).map(function (v) { return Math.max(1, v + shift); });
    var fx = statFx(cs);
    var px = (clamp(eff[1], 0, 120) - 50) / 50;
    var sx = (clamp(eff[4], 0, 120) - 50) / 50;
    return {
      eff: eff.slice(), avg: avg, shift: shift, combatStats: cs,
      power: fx.power,
      dmgMulTotal: fx.dmgMul * (1 + 0.09 * px),
      takenMul: fx.takenMul,
      maxHp: Math.round(((def && def.hp) || 0) * fx.hpMul),
      speed: ((def && def.speed) || 0) * fx.speedMul * (1 + 0.05 * sx),
      gapFrames: gapFrames(cs)
    };
  }
  function storyPreview(def, lv, effBefore, effAfter) {
    var b = storyMetrics(def, lv, effBefore);
    var a = storyMetrics(def, lv, effAfter);
    return {
      before: b, after: a,
      text: "最大HP " + b.maxHp + "→" + a.maxHp +
        "・与ダメージ ×" + arrow(b.dmgMulTotal, a.dmgMulTotal, 4) +
        "・受けるダメージ ×" + arrow(b.takenMul, a.takenMul, 4) +
        "・移動速度 " + arrow(b.speed, a.speed, 2) +
        "・強攻撃の隙 " + b.gapFrames + "→" + a.gapFrames + "フレーム"
    };
  }

  /* ---------- DOM注入（自由割り振りオーバーレイ） ---------- */
  function currentCharState() {
    var charDef = g("charDef"), playerId = g("playerId");
    var freeAllocForChar = g("freeAllocForChar");
    var playerLevel = g("playerLevel"), charSheetLevel = g("charSheetLevel");
    if (!charDef || !freeAllocForChar) return null;
    var charId = (window.allocOpen && window.allocOpen.charId) ||
      (playerId ? playerId() : "terushian");
    var def = charDef(charId) || (playerId && charDef(playerId()));
    if (!def) return null;
    var lv = (playerId && charId === playerId() && playerLevel)
      ? playerLevel()
      : (charSheetLevel ? charSheetLevel(charId) : 1);
    return { charId: charId, def: def, level: lv, free: freeAllocForChar(charId) };
  }

  function summaryHtml(st) {
    var m = metrics(st.def, st.level, st.free, null);
    return "<b>いまの戦闘性能</b>（Lv." + st.level + "・" +
      (st.def.name || "") + "）　最大HP " + m.maxHp +
      "・与ダメージ ×" + fmt(m.dmgMul, 4) +
      "・受けるダメージ ×" + fmt(m.takenMul, 4) +
      "・移動速度 " + fmt(m.speed, 2) +
      "・強攻撃の隙 " + m.gapFrames + "フレーム" +
      "<br><span class=\"growth300-note\">下の各行は「種×1で+1したとき」の実数値だよ。" +
      "与ダメージは相手の受ける倍率や試合中の補正が別にかかるよ。</span>";
  }

  function renderInto(overlay) {
    if (!overlay || overlay.dataset.growth300) return false;
    var rows = overlay.querySelectorAll(".alloc-row");
    if (rows.length !== 6) return false;
    var st = currentCharState();
    if (!st) return false;
    overlay.dataset.growth300 = "1";
    var rowsBox = overlay.querySelector(".alloc-rows");
    if (rowsBox && rowsBox.parentNode) {
      var sum = document.createElement("p");
      sum.className = "growth300-summary";
      sum.innerHTML = summaryHtml(st);
      rowsBox.parentNode.insertBefore(sum, rowsBox);
    }
    Array.prototype.forEach.call(rows, function (row, i) {
      var p1 = preview(st.def, st.level, st.free, i, 1);
      var p5 = preview(st.def, st.level, st.free, i, 5);
      var div = document.createElement("div");
      div.className = "growth300-line";
      div.setAttribute("aria-label", p1.text);
      div.innerHTML =
        "<span class=\"growth300-plus\">+1で</span> " +
        p1.parts.join("・") +
        "<span class=\"growth300-ref\">（参考 +5で " + p5.parts.join("・") + "）</span>" +
        (p1.note ? "<span class=\"growth300-note\">" + p1.note + "</span>" : "");
      row.appendChild(div);
      var btn = row.querySelector("[data-seed-i]");
      if (btn) {
        btn.setAttribute("aria-label",
          (btn.getAttribute("aria-label") || "") + "。" + p1.text);
      }
    });
    return true;
  }

  function boot() {
    if (typeof document === "undefined") return;
    var scheduled = false;
    function scan() {
      scheduled = false;
      var ovs = document.querySelectorAll(".alloc-overlay:not([data-growth300])");
      Array.prototype.forEach.call(ovs, renderInto);
    }
    function schedule() {
      if (scheduled) return;
      scheduled = true;
      setTimeout(scan, 0);
    }
    if (typeof MutationObserver !== "undefined" && document.body) {
      new MutationObserver(schedule).observe(document.body, {
        childList: true, subtree: true
      });
    }
    schedule();
  }

  var api = {
    STAT_NAMES: STAT_NAMES, WEIGHTS: WEIGHTS,
    metrics: metrics, preview: preview,
    storyMetrics: storyMetrics, storyPreview: storyPreview,
    renderInto: renderInto, currentCharState: currentCharState
  };
  if (typeof window !== "undefined") {
    window.GrowthV300 = api;
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", boot);
    } else {
      boot();
    }
  }
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
