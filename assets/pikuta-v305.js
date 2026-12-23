/* v305 静かな命令じゃんけん層
   強さは内部値のみで画面に数値・％・状態説明の文字を出さない。
   段階: 命令のみ / 相手の命令に勝ち / シンクロ の3段で少しずつ強くなる。
   ▲次の攻撃、✕ガード削り・スタン、■次の被ダメージ軽減＋反撃機会。
   有効4秒or対象行動1回、同種重複なし。従来三すくみ補正と旧バフは置換。
   命令は自分も相手もキャラの色で示し、上部チップ・連勝文字・予備動作の
   文字は出さない（小さい発光と体力ゲージ上のマーク1つだけ）。
   CPU性格傾向・封印方式の後出し禁止・癖・リザルト分かれ目はv300から継続。 */
(function(){
  "use strict";

  /* ---------- 定数 ---------- */
  var BUFF_SEC = 4;                 // 恩恵の有効時間
  /* v305: 強さは内部値のみ。画面には数値・％を出さない。
     段階は 命令のみ / じゃんけん勝ち / シンクロ の3段。 */
  var TIER = { base:1.08, win:1.12, sync:1.18 };
  var CMD_MUL_CAP = 1.18;           // 命令由来の総攻撃倍率上限（PERFECT権利の既存倍率は除く）
  var POP_MS = 600;                 // 命令勝ち表示 約0.6秒
  var TECH_WARN_SEC = 0.6;          // コマンド技の予備動作 約0.6秒
  var BEATS = { imada:"kuzuse", kuzuse:"mamore", mamore:"imada" };
  var SHAPE = { imada:"▲", kuzuse:"✕", mamore:"■" };
  var LABEL = { imada:"いまだ！", kuzuse:"崩せ！", mamore:"守れ！" };
  var BUFF_ICON = { imada:'<svg class="jk-hand" viewBox="0 0 24 24" aria-hidden="true"><g class="jk-fill"><rect x="6" y="5" width="3.2" height="8" rx="1.6"/><rect x="9.6" y="4" width="3.2" height="9" rx="1.6"/><rect x="13.2" y="4.6" width="3.2" height="8.4" rx="1.6"/><rect x="16.6" y="6" width="3" height="7" rx="1.5"/><rect x="5.4" y="11" width="14.4" height="10" rx="4.5"/><ellipse cx="5.6" cy="15.5" rx="2.4" ry="3.6" transform="rotate(18 5.6 15.5)"/></g></svg>', kuzuse:'<svg class="jk-hand" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3l4 10M17 3l-4 10"/><rect x="6" y="13" width="12" height="8" rx="4"/></svg>', mamore:'<svg class="jk-hand" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V4M11 11V3M15 11V3M19 11V5"/><path d="M5 11h16v4a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6z"/></svg>' };
  var BUFF_COLOR = { imada:"#ff5d5d", kuzuse:"#ffd93b", mamore:"#4da3ff" };

  /* ---------- C: 性格タイプと基礎傾向（いまだ/崩せ/守れ） ---------- */
  var PERSONALITY = {
    hot:     { name:"熱血型", w:{ imada:55, kuzuse:25, mamore:20 } },
    careful: { name:"慎重型", w:{ imada:20, kuzuse:25, mamore:55 } },
    tactician:{ name:"策士型", w:{ imada:25, kuzuse:50, mamore:25 } },
    free:    { name:"自由型", w:{ imada:33, kuzuse:34, mamore:33 } }
  };

  /* キャラ対応表。根拠は既存キャラ定義の性格文・ai・stats
     （game-core-v299.js の BUILTIN_PROFILES / MAIN_ROSTER）。
     habit は E-2 の癖:
       lowHpGuard      … HPが少なくなると守りに入りやすい
       repeatAttack    … 攻撃が成功すると再び攻撃しやすい
       guardGuardBreak … 2回連続で守った後に崩しを狙いやすい
       whiffAggro      … 大技を外すと焦って攻撃的になる */
  var CHAR_TABLE = {
    /* 素直で元気・近づいて押し切る。ai.aggr1.15 */
    "terushian":       { type:"hot",       habit:"repeatAttack" },
    "terushian-ex":    { type:"hot",       habit:"repeatAttack" },
    /* 熱血でまっすぐ・推進力で突っ込む */
    "telshaan":        { type:"hot",       habit:"whiffAggro" },
    "telshaanWeapon":  { type:"hot",       habit:"whiffAggro" },
    /* 前向きで世話焼き・見切り発車しがち。stats ちから86 */
    "pikutasun":       { type:"hot",       habit:"repeatAttack" },
    /* 負けず嫌い・強い相手ほど嬉しそうに笑う。ちから92 */
    "terushiemperor":  { type:"hot",       habit:"whiffAggro" },
    /* 落ち着いてよく観る・無理はしない */
    "terubird":        { type:"careful",   habit:"lowHpGuard" },
    /* 慎重に観察してから動く・観察してから反撃。かしこさ82 */
    "pikuta":          { type:"careful",   habit:"guardGuardBreak" },
    /* 静かに見て作戦を立て直す指揮官。かしこさ88・ai.observe */
    "babita":          { type:"tactician", habit:"lowHpGuard" },
    /* いたずら好きで観察好き・見通しが立つと大胆。すばやさ93 */
    "lunastars":       { type:"tactician", habit:"repeatAttack" },
    /* 明るくて素直・きらきら輝くことが大好き */
    "terukoV21":       { type:"free",      habit:"guardGuardBreak" }
  };

  /* 3連勝時のキャラ固有セリフ（E-1）。無いキャラは汎用例を使う */
  var SYNC_LINES = {
    "terushian":"「考えてること、一緒だね！」",
    "terushian-ex":"「ブレードも一緒に光ってる！」",
    "telshaan":"「合図、全部届いてるぞ！」",
    "telshaanWeapon":"「照準も合図も、ぴったりだ！」",
    "terukoV21":"「きらきら、ぴったり合ったね！」",
    "terubird":"「風向き、読めてるよ」",
    "pikuta":"「構図、ぴったり合ったね」",
    "babita":"「号令、完全に届きました！」",
    "lunastars":"「足音、全部聞こえてるよ」",
    "pikutasun":"「読み、合っとるな！」",
    "terushiemperor":"「貴様の合図、悪くない！」"
  };
  var SYNC_LINE_FALLBACK = "「次もわかるよ！」";

  /* ---------- 純粋ロジック（node単体確認用にexport） ---------- */
  function judgeWinner(c0, c1){
    if(!BEATS[c0] || !BEATS[c1]) return null;
    if(BEATS[c0] === c1) return 0;
    if(BEATS[c1] === c0) return 1;
    return null; /* あいこ */
  }

  /* 性格・癖の決定。対応表に無いキャラ（読み込みキャラ等）は
     既存定義の ai / stats から決める */
  function personalityOf(def){
    if(def && CHAR_TABLE[def.id]) return CHAR_TABLE[def.id].type;
    var ai = (def && def.ai) || {}, st = (def && def.stats) || [];
    if((ai.aggr || 0) >= 1.05) return "hot";
    if((st[2] || 0) >= 80) return "tactician";       /* かしこさが高い */
    if((ai.guardP || 0) >= 0.5 || (ai.aggr != null && ai.aggr <= 0.7))
      return "careful";
    return "free";
  }
  function habitOf(def){
    if(def && CHAR_TABLE[def.id]) return CHAR_TABLE[def.id].habit;
    var ai = (def && def.ai) || {};
    if((ai.aggr || 0) >= 1.05) return "repeatAttack";
    if((ai.guardP || 0) >= 0.5) return "lowHpGuard";
    return "guardGuardBreak";
  }

  /* CPU傾向の重み計算。snap は封印時点のスナップショットで、
     プレイヤーの pending / 現在の stance を含まないことが前提。
     snap: {type, habit, hpRate, foeHpRate, ownHistory[], foeHistory[],
            attackHitRecent, whiffBigRecent} */
  function weightsFor(snap){
    var base = PERSONALITY[snap.type] || PERSONALITY.free;
    var w = { imada:base.w.imada, kuzuse:base.w.kuzuse, mamore:base.w.mamore };
    var own = snap.ownHistory || [], foe = snap.foeHistory || [];
    var lastOwn = own.length ? own[own.length - 1] : null;
    var prevOwn = own.length > 1 ? own[own.length - 2] : null;
    var lastFoe = foe.length ? foe[foe.length - 1] : null;

    /* 残りHPによる変化 */
    if(snap.hpRate != null && snap.hpRate < 0.35){
      if(snap.type === "hot"){ w.imada += 12; w.mamore += 4; }
      else if(snap.type === "careful"){ w.mamore += 25; w.imada -= 8; }
      else if(snap.type === "tactician"){ w.kuzuse += 10; w.mamore += 10; }
      else { w.mamore += 12; }
      if(snap.hpRate < 0.2 && snap.type !== "hot") w.mamore += 10;
      /* E-2 癖: HP少で守る */
      if(snap.habit === "lowHpGuard"){ w.mamore += 22; w.imada -= 6; }
    }
    /* 相手の残りHPが少ないと押し切りにいく */
    if(snap.foeHpRate != null && snap.foeHpRate < 0.3){
      w.imada += (snap.type === "hot" ? 18 : 12);
    }
    /* 直近の確定済み命令による変化:
       相手の直近命令に勝てる命令を少し選びやすくする
       （策士は強め。確定済み＝公開情報だけを使う） */
    if(lastFoe && BEATS[lastFoe]){
      var counterCmd = null;
      for(var k in BEATS) if(BEATS[k] === lastFoe) counterCmd = k;
      if(counterCmd) w[counterCmd] += (snap.type === "tactician" ? 14 : 4);
    }
    /* 同じ命令の3連打は避ける（読みやすさと単調さ回避） */
    if(lastOwn && lastOwn === prevOwn) w[lastOwn] -= 15;

    /* E-2 癖 */
    if(snap.attackHitRecent){
      w.imada += 8;
      if(snap.habit === "repeatAttack"){ w.imada += 25; w.kuzuse += 8; }
    }
    if(lastOwn === "mamore" && prevOwn === "mamore"){
      w.kuzuse += 10;
      if(snap.habit === "guardGuardBreak"){ w.kuzuse += 35; w.mamore -= 20; }
    }
    if(snap.whiffBigRecent){
      w.imada += 8;
      if(snap.habit === "whiffAggro"){ w.imada += 28; w.mamore -= 12; }
    }
    /* 下限を保証して正規化できる形にする */
    ["imada","kuzuse","mamore"].forEach(function(c){
      if(w[c] < 5) w[c] = 5;
    });
    return w;
  }
  function pickCmd(weights, r){
    var total = weights.imada + weights.kuzuse + weights.mamore;
    var x = r * total;
    if(x < weights.imada) return "imada";
    if(x < weights.imada + weights.kuzuse) return "kuzuse";
    return "mamore";
  }
  /* SYNC/PERFECT 排他的抽選（通常80 / SYNC15 / PERFECT5） */
  function gradeFor(r){
    if(r < 0.05) return "PERFECT";
    if(r < 0.20) return "SYNC";
    return "NORMAL";
  }
  /* 命令由来倍率の上限: 既存の命令由来倍率 innerCmdMul に対して
     本層の倍率をどこまで掛けてよいか */
  function cappedImadaMul(innerCmdMul, tierMul){
    if(!(innerCmdMul > 0)) innerCmdMul = 1;
    var target = Math.min(tierMul || TIER.base, CMD_MUL_CAP);
    if(innerCmdMul >= target) return 1; /* 既存の命令倍率で足りている分は足さない */
    return target / innerCmdMul;
  }

  /* ---------- 試合状態 ---------- */
  function createState(){
    return {
      buffs:[{}, {}],          /* side -> {imada:{until},...} */
      streak:[0, 0],
      lastKey:"",
      events:[],               /* E-3 用の実イベント記録 */
      cpu:[null, null],        /* side -> 封印情報 */
      pressedHistory:[[], []], /* 自分が予約した命令（確定済み） */
      lastAttackHitAt:[-9, -9],
      lastWhiffBigAt:[-9, -9],
      prevAct:[null, null],
      prevWhiffCount:[0, 0],
      stanceKey:["", ""],
      iconSig:""
    };
  }
  function stateOf(b){
    if(!b.pikuta300) b.pikuta300 = createState();
    return b.pikuta300;
  }
  /* 恩恵付与。同種は時間更新のみ（重複しない） */
  function grantBuff(state, side, cmd, t, tierMul){
    var slot = state.buffs[side];
    var tier = tierMul || TIER.base;
    if(slot[cmd]){
      slot[cmd].until = t + BUFF_SEC;
      if(tier > (slot[cmd].tier || TIER.base)) slot[cmd].tier = tier;
      return slot[cmd];
    }
    slot[cmd] = { until:t + BUFF_SEC, tier:tier };
    return slot[cmd];
  }
  function activeBuff(state, side, cmd, t){
    var bf = state.buffs[side][cmd];
    if(!bf) return null;
    if(t >= bf.until){ delete state.buffs[side][cmd]; return null; }
    return bf;
  }
  function expireBuffs(state, t){
    [0,1].forEach(function(side){
      ["imada","kuzuse","mamore"].forEach(function(cmd){
        activeBuff(state, side, cmd, t);
      });
    });
  }

  /* ---------- E-3: 分かれ目の生成（記録だけから） ---------- */
  function turningPointText(rec){
    /* rec: {events, climaxes, biggestHit, winner, names[2],
             jankenWin[2]} 数値は rec にあるものだけ使う */
    var evs = (rec && rec.events) || [];
    var winner = rec && rec.winner;
    var names = (rec && rec.names) || ["", ""];
    function nameOf(side){ return names[side] || ""; }
    var i, e;

    /* 1) 低HPで守れ恩恵を受け切った（勝者側を優先） */
    var best = null;
    for(i = 0; i < evs.length; i++){
      e = evs[i];
      if(e.kind === "mamoreUse" && e.hpRate != null && e.hpRate <= 0.35){
        if(!best || (e.side === winner && best.side !== winner) ||
           e.hpRate < best.hpRate) best = e;
      }
    }
    if(best){
      return "残りHP" + Math.round(best.hpRate * 100) + "%で" +
        nameOf(best.side) + "の「■守れ！」が相手の命令に勝ち、" +
        "次の被ダメージを受け切って反撃の機会をつかんだ場面が分かれ目だった。";
    }
    /* 2) 崩せ恩恵でスタンを取った */
    for(i = 0; i < evs.length; i++){
      e = evs[i];
      if(e.kind === "kuzuseUse" && e.stunTriggered){
        return Math.round(e.t) + "秒、" + nameOf(e.side) +
          "の「✕崩せ！」が相手の命令に勝ち、ガードを削り切ってスタンを奪った場面が分かれ目だった。";
      }
    }
    /* 3) いまだ恩恵の大ダメージ / 決着打 */
    best = null;
    for(i = 0; i < evs.length; i++){
      e = evs[i];
      if(e.kind === "imadaUse" && e.dealt != null &&
         (e.ko || e.dealt >= 40)){
        if(!best || e.dealt > best.dealt) best = e;
      }
    }
    if(best){
      return Math.round(best.t) + "秒、" + nameOf(best.side) +
        "の「▲いまだ！」が命令勝ち、次の攻撃が" + best.dealt +
        "ダメージ" + (best.ko ? "で決着した" : "入った") +
        "場面が分かれ目だった。";
    }
    /* 4) 3連勝以上の読み合い */
    best = null;
    for(i = 0; i < evs.length; i++){
      e = evs[i];
      if(e.kind === "jankenWin" && e.streak >= 3){
        if(!best || e.streak > best.streak) best = e;
      }
    }
    if(best){
      return nameOf(best.side) + "が命令の読み合いで" + best.streak +
        "連勝した場面が分かれ目だった。相手の命令を読む流れが試合を傾けた。";
    }
    /* 5) 既存記録の山場（逆転・大ダメージ） */
    var climaxes = (rec && rec.climaxes) || [];
    for(i = 0; i < climaxes.length; i++){
      e = climaxes[i];
      if(e.kind === "comeback" && e.dmg != null){
        return Math.round(e.t) + "秒、" + nameOf(e.who) + "が『" +
          (e.move || "攻撃") + "』" + e.dmg +
          "ダメージで逆転した場面が分かれ目だった。";
      }
    }
    if(rec && rec.biggestHit && rec.biggestHit.dmg != null){
      e = rec.biggestHit;
      return Math.round(e.t) + "秒、" + nameOf(e.who) + "の『" +
        (e.move || "攻撃") + "』" + e.dmg +
        "ダメージがこの試合最大の一撃で、分かれ目になった。";
    }
    /* 6) 命令勝ち回数の記録だけある場合 */
    var jw = (rec && rec.jankenWin) || [0, 0];
    if(jw[0] || jw[1]){
      var lead = jw[0] === jw[1] ? null : (jw[0] > jw[1] ? 0 : 1);
      if(lead != null){
        return "命令の読み合いは" + nameOf(lead) + "が" + jw[lead] +
          "回勝ち、相手の" + jw[1 - lead] +
          "回を上回った。その積み重ねが分かれ目だった。";
      }
      return "命令の読み合いは互いに" + jw[0] +
        "回ずつ勝つ互角で、最後は少しずつの差の積み重ねが分かれ目だった。";
    }
    /* 7) 記録が無い場合は数値を出さない */
    return "記録に残る大きな分かれ目はなく、少しずつの差が積み重なった試合だった。";
  }

  var api = {
    judgeWinner:judgeWinner, personalityOf:personalityOf, habitOf:habitOf,
    weightsFor:weightsFor, pickCmd:pickCmd, gradeFor:gradeFor,
    cappedImadaMul:cappedImadaMul, createState:createState,
    grantBuff:grantBuff, activeBuff:activeBuff, expireBuffs:expireBuffs,
    turningPointText:turningPointText,
    PERSONALITY:PERSONALITY, CHAR_TABLE:CHAR_TABLE,
    BUFF_SEC:BUFF_SEC, CMD_MUL_CAP:CMD_MUL_CAP
  };
  if(typeof module !== "undefined" && module.exports) module.exports = api;
  if(typeof window === "undefined") return;
  window.Pikuta300 = api;

  var B = window.Battle255;
  if(!B || typeof document === "undefined") return;
  var PARAMS = B.PARAMS || {};
  function paramOr(v, d){ return (typeof v === "number" && v > 0) ? v : d; }
  var TRI_WIN = paramOr(PARAMS.triangleWin, 1.05);
  var TRI_LOSE = paramOr(PARAMS.triangleLose, 0.96);
  var SYNC_SMALL_MUL = paramOr(PARAMS.syncSmallMul, 1.03);
  var PERFECT_MUL = paramOr(PARAMS.perfectAtkMul, 1.3);
  var CPU_MIN = paramOr(PARAMS.cpuCmdMin, 2);
  var CPU_MAX = paramOr(PARAMS.cpuCmdMax, 2.7);

  function $(id){ return document.getElementById(id); }
  function clampNum(v, lo, hi){ return v < lo ? lo : v > hi ? hi : v; }
  function stunMax(){
    return (typeof CMD_SPEC !== "undefined" && CMD_SPEC.stunMax) || 100;
  }
  function rngOf(b){
    if(b.v255 && !b.v255.rng && typeof makeRng === "function"){
      /* battle-v299 と同じ種・同じ式で作る（決定性を壊さない） */
      b.v255.rng = makeRng((b.seed || 1) ^ 2445909);
    }
    return (b.v255 && b.v255.rng) || Math.random;
  }
  function se(name){
    try{ if(typeof AudioSys !== "undefined") AudioSys.se(name); }catch(e){}
  }

  /* ---------- DOM: ポップ・バフアイコン ---------- */
  function stageEl(){ return document.querySelector(".stage"); }
  function popNear(b, side, text, cls, ms){
    var stage = stageEl();
    if(!stage || !b.fighters[side]) return;
    var el = document.createElement("div");
    el.className = "pikuta300-pop " + (cls || "") +
      (side === 0 ? " pikuta300-self" : " pikuta300-foe");
    el.textContent = text;
    el.setAttribute("role", "status");
    var fr = null;
    try{
      if(window.Battle255UI && window.Battle255UI.fieldRect)
        fr = window.Battle255UI.fieldRect();
    }catch(e){}
    var f = b.fighters[side];
    if(fr){
      el.style.left = (fr.x + clampNum(f.x / 384 * fr.w, 30, fr.w - 30)) + "px";
      el.style.top = (fr.y + fr.h * 0.30) + "px";
    }else{
      el.style.left = (side === 0 ? "28%" : "72%");
      el.style.top = "30%";
    }
    stage.appendChild(el);
    setTimeout(function(){ if(el.parentNode) el.parentNode.removeChild(el); },
               ms || POP_MS);
    /* 発光: 既存のパーティクル burst があれば使う */
    try{
      if(typeof burst === "function"){
        var gy = (typeof GROUND !== "undefined" ? GROUND : 298);
        burst(f.x, gy - 64, 14,
              [side === 0 ? "#7cc4ff" : "#ff9ed2", "#ffd93b", "#ffffff"], 130);
      }
    }catch(e){}
  }
  function glowOnly(b, side){
    /* 予備動作は文字でなく小さい発光だけで示す */
    try{
      var f = b.fighters[side];
      if(f && typeof burst === "function"){
        var gy = (typeof GROUND !== "undefined" ? GROUND : 298);
        burst(f.x, gy - 58, 7, ["#ffd93b", "#ffffff"], 80);
      }
    }catch(e){}
  }
  function ensureTriangle(){
    var stage = stageEl();
    if(!stage) return;
    var el = $("janken-triangle");
    if(!el){
      el = document.createElement("div");
      el.id = "janken-triangle";
      el.className = "janken-triangle";
      el.setAttribute("aria-hidden", "true");
      el.innerHTML =
        '<svg viewBox="0 0 36 32">' +
        '<path d="M18 2 L32 28 L4 28 Z" fill="rgba(10,16,40,.45)" stroke="rgba(201,162,39,.55)" stroke-width="1.2"/>' +
        '<g transform="translate(12.5 3) scale(0.46)" fill="none" stroke="#ff5d5d" stroke-width="2.6" stroke-linecap="round"><g class="jk-fill"><rect x="6" y="5" width="3.2" height="8" rx="1.6"/><rect x="9.6" y="4" width="3.2" height="9" rx="1.6"/><rect x="13.2" y="4.6" width="3.2" height="8.4" rx="1.6"/><rect x="16.6" y="6" width="3" height="7" rx="1.5"/><rect x="5.4" y="11" width="14.4" height="10" rx="4.5"/><ellipse cx="5.6" cy="15.5" rx="2.4" ry="3.6" transform="rotate(18 5.6 15.5)"/></g></g>' +
        '<g transform="translate(4 16.5) scale(0.46)" fill="none" stroke="#ffd93b" stroke-width="2.6" stroke-linecap="round"><path d="M7 3l4 10M17 3l-4 10"/><rect x="6" y="13" width="12" height="8" rx="4"/></g>' +
        '<g transform="translate(21 16.5) scale(0.46)" fill="none" stroke="#4da3ff" stroke-width="2.6" stroke-linecap="round"><path d="M7 11V4M11 11V3M15 11V3M19 11V5"/><path d="M5 11h16v4a6 6 0 0 1-6 6h-4a6 6 0 0 1-6-6z"/></g>' +
        '</svg>';
      stage.appendChild(el);
    }
    var fr = null;
    try{ if(window.Battle255UI && window.Battle255UI.fieldRect) fr = window.Battle255UI.fieldRect(); }catch(e){}
    var inBattle = document.body && document.body.dataset.screen === "scr-battle";
    if(!fr || !inBattle){ el.style.display = "none"; return; }
    el.style.display = "";
    el.style.left = (fr.x + fr.w / 2) + "px";
    /* v305: 相性表は体力ゲージに被らないギリギリまで上・中央。目立たなく淡く */
    el.style.top = (fr.y + fr.h * 0.215) + "px";
  }
  function ensureIconBox(side){
    var stage = stageEl();
    if(!stage) return null;
    var id = "pikuta300-buffs-" + side;
    var box = $(id);
    if(!box){
      box = document.createElement("div");
      box.id = id;
      box.className = "pikuta300-buffs " +
        (side === 0 ? "pikuta300-buffs-self" : "pikuta300-buffs-foe");
      box.setAttribute("aria-hidden", "true");
      stage.appendChild(box);
    }
    return box;
  }
  function renderIcons(b){
    /* v305: 体力ゲージ上に小さいマーク1つだけ。数値・文字・残り時間は出さない */
    var state = stateOf(b);
    var marks = [null, null];
    [0,1].forEach(function(side){
      ["imada","kuzuse","mamore"].forEach(function(cmd){
        var bf = activeBuff(state, side, cmd, b.t);
        if(bf && (!marks[side] || (bf.tier||0) > (marks[side].tier||0)))
          marks[side] = { cmd:cmd, tier:bf.tier || TIER.base };
      });
    });
    var sig = marks.map(function(m){ return m ? m.cmd : ""; }).join("#");
    var fr = null;
    try{ if(window.Battle255UI && window.Battle255UI.fieldRect) fr = window.Battle255UI.fieldRect(); }catch(e){}
    if(fr) sig += "@" + Math.round(fr.x) + "," + Math.round(fr.y) + "," + Math.round(fr.w) + "," + Math.round(fr.h);
    if(sig === state.iconSig) return;
    state.iconSig = sig;
    [0,1].forEach(function(side){
      var box = ensureIconBox(side);
      if(!box) return;
      box.innerHTML = "";
      if(!marks[side] || !fr){ box.style.display = "none"; return; }
      var pill = document.createElement("span");
      pill.className = "pikuta300-buff-pill";
      pill.innerHTML = BUFF_ICON[marks[side].cmd];
      pill.style.color = BUFF_COLOR[marks[side].cmd];
      pill.style.borderColor = BUFF_COLOR[marks[side].cmd];
      box.appendChild(pill);
      /* HPゲージ（canvas論理座標: 左52..168 / 右216..332, y21..34）の内側に置き、時計に重ねない */
      var gx = side === 0 ? 160 : 224;
      box.style.left = (fr.x + gx / 384 * fr.w) + "px";
      box.style.right = "auto";
      box.style.top = (fr.y + 90 / 428 * fr.h) + "px";
      box.style.display = "";
    });
  }
  function hideIcons(){
    [0,1].forEach(function(side){
      var box = $("pikuta300-buffs-" + side);
      if(box) box.style.display = "none";
    });
  }

  /* ---------- B/E-1: じゃんけん判定（自前・恩恵付与） ---------- */
  function neutralizeJankenBuff(b){
    /* janken-v299 の +8%/+6% を置き換えるため、判定直後に消す */
    var jk = b.janken299;
    if(!jk || jk.buffSide == null) return;
    var f = b.fighters[jk.buffSide];
    var speedMul = (window.Janken299 && window.Janken299.BUFF_SPEED) || 1.06;
    if(f && jk.speedApplied)
      f.speedMulExtra = (f.speedMulExtra || 1) / speedMul;
    jk.buffSide = null; jk.buffUntil = -9; jk.speedApplied = false;
  }
  function updateChip(b, winner, c0, c1){
    /* v305: 上部の長いチップは廃止。命令はキャラの色で示す */
    var chip = $("janken-chip");
    if(chip) chip.classList.add("hidden");
  }
  function grantStanceBase(b){
    if(!b.v255 || b.phase !== "fight") return;
    var state = stateOf(b);
    [0,1].forEach(function(side){
      var st = b.v255.sides[side];
      if(!st.stance || b.t >= st.stanceUntil){ state.stanceKey[side] = ""; return; }
      var key = st.stance + "@" + st.stanceUntil.toFixed(2);
      if(key === state.stanceKey[side]) return;
      state.stanceKey[side] = key;
      var tier = (st.lastGrade === "SYNC" || st.lastGrade === "PERFECT")
        ? TIER.sync : TIER.base;
      grantBuff(state, side, st.stance, b.t, tier);
    });
  }
  function judgeOverlap(b){
    if(!b.v255 || b.phase !== "fight") return;
    var state = stateOf(b);
    var s0 = b.v255.sides[0], s1 = b.v255.sides[1];
    var a0 = s0.stance && b.t < s0.stanceUntil;
    var a1 = s1.stance && b.t < s1.stanceUntil;
    if(!(a0 && a1)){ state.lastKey = ""; return; }
    var key = s0.stance + "@" + s0.stanceUntil.toFixed(2) + "|" +
              s1.stance + "@" + s1.stanceUntil.toFixed(2);
    if(key === state.lastKey) return;
    state.lastKey = key;
    var winner = judgeWinner(s0.stance, s1.stance);
    if(winner === null){
      state.streak = [0, 0];       /* あいこ通常・連勝は途切れる */
      updateChip(b, null, s0.stance, s1.stance);
      return;
    }
    var cmd = winner === 0 ? s0.stance : s1.stance;
    grantBuff(state, winner, cmd, b.t, TIER.win);
    state.streak[winner] += 1;
    state.streak[1 - winner] = 0;
    var streak = state.streak[winner];
    var f = b.fighters[winner];
    state.events.push({
      kind:"jankenWin", t:b.t, side:winner, cmd:cmd, streak:streak,
      hpRate:f.maxhp ? f.hp / f.maxhp : null
    });
    /* v305: 文字は出さない。小さい発光だけ（連勝でも文字・セリフなし） */
    try{
      if(typeof burst === "function"){
        var gy2 = (typeof GROUND !== "undefined" ? GROUND : 298);
        burst(f.x, gy2 - 64, streak >= 3 ? 16 : 8,
              [BUFF_COLOR[cmd], "#ffffff"], 110);
      }
    }catch(e){}
    if(winner === 0) se("cheer");
    updateChip(b, winner, s0.stance, s1.stance);
    renderIcons(b);
  }

  /* ---------- B: applyDamage ラップ ---------- */
  function predictedInnerCmdMul(b, atk, opt){
    /* battle-v299 ラップが掛ける命令由来倍率を同じ条件で予測する */
    var ast = b.v255.sides[atk.side];
    var mul = 1;
    if(!opt.command){
      if(ast.nextAtkMul && b.t < ast.nextAtkUntil) mul *= ast.nextAtkMul;
      if(ast.syncSmall && b.t < ast.syncSmall.until &&
         ast.syncSmall.type === "imada") mul *= SYNC_SMALL_MUL;
      if(ast.perfectAtkUntil && b.t < ast.perfectAtkUntil) mul *= PERFECT_MUL;
    }
    return mul;
  }
  function triangleMul(b, atk, def){
    var ast = b.v255.sides[atk.side], dst = b.v255.sides[def.side];
    if(ast.stance && dst.stance &&
       b.t < ast.stanceUntil && b.t < dst.stanceUntil){
      if(BEATS[ast.stance] === dst.stance) return TRI_WIN;
      if(BEATS[dst.stance] === ast.stance) return TRI_LOSE;
    }
    return 1;
  }
  if(typeof window.applyDamage === "function"){
    var _applyDamage = window.applyDamage;
    window.applyDamage = function(b, atk, def, raw, srcName, opt){
      opt = opt || {};
      if(!b || !b.v255 || !atk || !def || !(raw > 0))
        return _applyDamage(b, atk, def, raw, srcName, opt);
      var state = stateOf(b);
      var scaled = raw;
      var usedImada = null, usedKuzuse = null, usedMamore = null;
      var mamoreUntil = null;

      if(!opt.special && !opt.support){
        /* 従来の三すくみ倍率1.05/0.96を割り戻して置き換える
           （敗北側の0.96も消える＝敗北デバフなし） */
        scaled /= triangleMul(b, atk, def);
        /* janken-v299 の+8%が万一残っていれば割り戻す */
        var jk = b.janken299;
        if(jk && jk.buffSide === atk.side && b.t < jk.buffUntil){
          scaled /= (window.Janken299 && window.Janken299.BUFF_ATK) || 1.08;
        }
        var atkEligible = !opt.counter && !opt.commandStrong;
        var imadaBuff = atkEligible ? activeBuff(state, atk.side, "imada", b.t) : null;
        if(imadaBuff){
          var innerMul = predictedInnerCmdMul(b, atk, opt);
          var applied = cappedImadaMul(innerMul, imadaBuff.tier);
          scaled *= applied;
          usedImada = { applied:applied, innerMul:innerMul };
          delete state.buffs[atk.side].imada;
        }
        var kuzuseBuff = atkEligible ? activeBuff(state, atk.side, "kuzuse", b.t) : null;
        if(kuzuseBuff){
          usedKuzuse = { tier:kuzuseBuff.tier || TIER.base };
          delete state.buffs[atk.side].kuzuse;
        }
      }
      /* ■守れ恩恵: 次の被ダメージ-35%（必殺・サポート含む）。
         ただし PERFECT守れのジャストガードが成立する攻撃では
         ダメージ自体が0になるので消費しない */
      var dst = b.v255.sides[def.side];
      var ast2 = b.v255.sides[atk.side];
      var justGuardWillFire = dst.right && b.t < dst.right.until &&
        dst.right.type === "mamore" && !opt.unavoidable &&
        !opt.commandStrong && ast2.stance !== "kuzuse" &&
        !opt.special && !opt.support;
      var mamoreBuff = !justGuardWillFire ? activeBuff(state, def.side, "mamore", b.t) : null;
      if(mamoreBuff){
        mamoreUntil = mamoreBuff.until;
        var mamoreTier = mamoreBuff.tier || TIER.base;
        scaled *= (2 - mamoreTier); /* 内部値: 段階に応じて被ダメージを下げる */
        usedMamore = { hpRate:def.maxhp ? def.hp / def.maxhp : null, tier:mamoreTier };
        delete state.buffs[def.side].mamore;
      }

      var stunBefore = def.stunGauge || 0;
      var blocksBefore = (def.cnt && def.cnt.blocks) || 0;
      var breaksBefore = def.postureBroken || 0;
      var dealt = _applyDamage(b, atk, def, scaled, srcName, opt);
      var blocked = ((def.cnt && def.cnt.blocks) || 0) > blocksBefore ||
                    !!(atk.act && atk.act.wasBlocked);

      if(usedImada){
        state.events.push({
          kind:"imadaUse", t:b.t, side:atk.side, dealt:dealt,
          appliedMul:usedImada.applied, ko:def.hp <= 0
        });
      }
      if(usedKuzuse){
        /* ガード削り+50%・スタン蓄積+30%を、実際に増えた
           スタンゲージ量へ上乗せする（推測値を使わない） */
        var gain = (def.stunGauge || 0) - stunBefore;
        var extra = 0, triggered = (def.postureBroken || 0) > breaksBefore;
        if(gain > 0 && !triggered && def.hp > 0 && def.state !== "stun"){
          var factor = usedKuzuse.tier * (blocked ? usedKuzuse.tier : 1);
          extra = gain * (factor - 1);
          def.stunGauge = clampNum((def.stunGauge || 0) + extra, 0, stunMax());
          def.lastStunGainAt = b.t;
          if(def.stunGauge >= stunMax() &&
             def.state !== "blow" && def.state !== "down" &&
             def.state !== "getup" && !(def.stunImmuneT > 0)){
            /* core のスタン成立処理と同じ形で成立させる */
            def.stunGauge = 0;
            def.postureBroken = (def.postureBroken || 0) + 1;
            if(def.cnt && def.cnt.posture) def.cnt.posture.breaks++;
            def.stunT = (typeof CMD_SPEC !== "undefined" &&
                         CMD_SPEC.stunDur) || 1.8;
            def.act = null; def.state = "stun"; def.arcY = 0;
            def.guardT = 0; def.counterT = 0;
            def.stunId = (def.stunId || 0) + 1;
            triggered = true;
            try{
              if(typeof ev === "function")
                ev(b, "stunStart", def.side,
                   { move:srcName, x:def.x, dur:def.stunT });
            }catch(e){}
          }
        }
        state.events.push({
          kind:"kuzuseUse", t:b.t, side:atk.side, dealt:dealt,
          blocked:blocked, stunExtra:Math.round(extra * 10) / 10,
          stunTriggered:triggered
        });
      }
      if(usedMamore){
        if(dealt > 0){
          /* 反撃機会: 既存の counterT（反撃判定）と
             riposteT（反撃しやすさ）を与える */
          if(usedMamore.tier >= TIER.win){
            def.counterT = Math.max(def.counterT || 0, 1.0);
            def.riposteT = Math.max(def.riposteT || 0, 1.2);
          }
          state.events.push({
            kind:"mamoreUse", t:b.t, side:def.side, dealt:dealt,
            hpRate:usedMamore.hpRate
          });
        }else if(b.t < mamoreUntil){
          /* 被ダメージが無かった（回避・ジャスガ等）ので戻す */
          state.buffs[def.side].mamore = { until:mamoreUntil, tier:usedMamore.tier };
        }
      }
      /* E-2 用: 攻撃成功の記録（ガードされていない命中） */
      if(dealt > 0 && !blocked) state.lastAttackHitAt[atk.side] = b.t;
      if(usedImada || usedKuzuse || usedMamore) renderIcons(b);
      return dealt;
    };
  }

  /* ---------- C/E-2: CPU封印 ---------- */
  function isCpuSide(b, side){
    if(!b.v255) return false;
    if(side === 1) return !b.v255.versus;
    return !!b.v255.autoL;
  }
  function sealCpu(b, side){
    var state = stateOf(b);
    var st = b.v255.sides[side];
    var f = b.fighters[side], o = b.fighters[1 - side];
    /* スナップショット: 相手の pending と現在の stance は含めない。
       相手情報は確定済み命令の履歴とHPだけ（公開情報）。 */
    var snap = {
      type:personalityOf(f.def),
      habit:habitOf(f.def),
      hpRate:f.maxhp ? f.hp / f.maxhp : 1,
      foeHpRate:o.maxhp ? o.hp / o.maxhp : 1,
      ownHistory:state.pressedHistory[side].slice(-4),
      foeHistory:(b.v255.sides[1 - side].history || [])
        .map(function(h){ return h.cmd; }).slice(-4),
      attackHitRecent:(b.t - state.lastAttackHitAt[side]) <= 5,
      whiffBigRecent:(b.t - state.lastWhiffBigAt[side]) <= 6
    };
    var weights = weightsFor(snap);
    var cmd = pickCmd(weights, rngOf(b)());
    state.cpu[side] = {
      cmd:cmd, forCpuNext:st.cpuNext, sealedAt:b.t,
      type:snap.type, habit:snap.habit, weights:weights,
      techWarned:false
    };
    return state.cpu[side];
  }
  function techSlotForCmd(b, side, cmd){
    /* 封印した命令でコマンド技が発動するか（予備動作表示用） */
    var st = b.v255.sides[side];
    try{ if(B.updateTechReach) B.updateTechReach(b, side); }catch(e){}
    for(var i = 0; i < 6; i++){
      var id = st.slots[i];
      if(!id || B.skillKind(id) !== "tech") continue;
      if(st.techState[i] && st.techState[i].reach &&
         B.techCondOf(id).cmd === cmd &&
         B.techReady(b, side, i) != null) return i;
    }
    return null;
  }
  function cpuPreStep(b){
    if(!b.v255 || b.phase !== "fight") return;
    var state = stateOf(b);
    [0,1].forEach(function(side){
      if(!isCpuSide(b, side)) return;
      var st = b.v255.sides[side];
      var f = b.fighters[side];
      if(!f || f.hp <= 0) return;
      var sealed = state.cpu[side];
      if(!sealed || sealed.forCpuNext !== st.cpuNext)
        sealed = sealCpu(b, side);
      /* コマンド技の予備動作（発動の約0.6秒前から表示） */
      if(!sealed.techWarned && b.t >= st.cpuNext - TECH_WARN_SEC &&
         b.t < st.cpuNext){
        var slot = techSlotForCmd(b, side, sealed.cmd);
        if(slot != null){
          sealed.techWarned = true;
          glowOnly(b, side);
        }
      }
      if(b.t < st.cpuNext || st.pending || b.t < st.nextInputAt) return;
      /* 封印した命令を予約する。pending が入るので既存 cpuThink は
         この周期では動けない（後出し禁止の構造的担保）。
         SYNC/PERFECT は排他的抽選で決める。 */
      var grade = gradeFor(rngOf(b)());
      var res = B.press(b, side, sealed.cmd, { syncGrade:grade });
      if(res && res.ok){
        state.pressedHistory[side].push(sealed.cmd);
        if(state.pressedHistory[side].length > 8)
          state.pressedHistory[side].shift();
        st.cpuNext = b.t + CPU_MIN + rngOf(b)() * (CPU_MAX - CPU_MIN);
        state.cpu[side] = null;   /* 次周期分は次フレームで封印 */
      }else{
        st.cpuNext = b.t + 0.5;   /* 予約できない間は少し待つ */
        sealed.forCpuNext = st.cpuNext;
      }
    });
  }

  /* ---------- 後段: 判定・失効・空振り記録・予備動作 ---------- */
  function trackWhiff(b){
    var state = stateOf(b);
    [0,1].forEach(function(side){
      var f = b.fighters[side];
      if(!f) return;
      /* コマンド技の空振りは core の cnt.command.whiff が記録する */
      var whiff = (f.cnt && f.cnt.command && f.cnt.command.whiff) || 0;
      if(whiff > state.prevWhiffCount[side])
        state.lastWhiffBigAt[side] = b.t;
      state.prevWhiffCount[side] = whiff;
      /* 大技（move.dmg>=34、core の big 判定と同じ）の空振り */
      var prev = state.prevAct[side];
      if(prev && f.act !== prev && prev.move &&
         (prev.move.dmg || 0) >= 34 && !prev.hitLanded &&
         !prev.wasBlocked &&
         (prev.move.kind === "melee" || prev.move.kind === "dash" ||
          prev.command)){
        state.lastWhiffBigAt[side] = b.t;
      }
      state.prevAct[side] = f.act || null;
    });
  }
  function pendingTechWarn(b){
    if(!b.v255) return;
    [0,1].forEach(function(side){
      var st = b.v255.sides[side];
      var pend = st.pending;
      if(!pend || pend.techSlot == null || pend._pikuta300Warned) return;
      pend._pikuta300Warned = true;
      /* CPU分は封印段階で予備動作を出している場合があるので、
         ここではプレイヤー側と、出せなかった場合の補完だけ */
      var sealed = stateOf(b).cpu[side];
      if(isCpuSide(b, side) && sealed && sealed.techWarned) return;
      glowOnly(b, side);
    });
  }
  function postStep(b){
    if(!b || !b.v255) return;
    var state = stateOf(b);
    neutralizeJankenBuff(b);
    if(b.phase === "fight"){
      grantStanceBase(b);
      judgeOverlap(b);
      expireBuffs(state, b.t);
      trackWhiff(b);
      pendingTechWarn(b);
      renderIcons(b);
    }else{
      hideIcons();
      state.iconSig = "";
    }
  }

  if(typeof window.stepBattle === "function"){
    var _step = window.stepBattle;
    window.stepBattle = function(b, dt){
      if(b && b.v255 && b.phase === "fight") cpuPreStep(b);
      var r = _step(b, dt);
      postStep(b);
      return r;
    };
  }

  /* ---------- E-3: リザルトへ分かれ目を差し込む ---------- */
  function currentBattle(){
    try{
      if(typeof battle !== "undefined" && battle) return battle;
    }catch(e){}
    return null;
  }
  function injectTurningPoint(){
    var ov = document.querySelector(".result-overlay");
    if(!ov) return;
    var b = currentBattle();
    if(!b || !b.fighters) return;
    if(ov._pikuta300Battle === b) return;
    var old = ov.querySelector(".pikuta300-turning");
    if(old && old.parentNode) old.parentNode.removeChild(old);
    var state = b.pikuta300 || createState();
    var jw = [0, 0];
    if(b.v255){
      [0,1].forEach(function(side){
        var st = b.v255.sides[side] && b.v255.sides[side].stats;
        jw[side] = (st && st.jankenWin) || 0;
      });
    }
    var text = turningPointText({
      events:state.events,
      climaxes:b.climaxes || [],
      biggestHit:b.biggestHit || null,
      winner:(typeof b.winner === "number" ? b.winner : null),
      names:[b.fighters[0].def.name, b.fighters[1].def.name],
      jankenWin:jw
    });
    var box = document.createElement("div");
    box.className = "pikuta300-turning";
    var head = document.createElement("b");
    head.textContent = "今回の勝負の分かれ目";
    var body = document.createElement("p");
    body.textContent = text;
    box.appendChild(head);
    box.appendChild(body);
    var content = ov.querySelector(".mu-content");
    if(content) content.appendChild(box);
    else ov.appendChild(box);
    ov._pikuta300Battle = b;
  }
  setInterval(function(){
    try{
      injectTurningPoint();
      ensureTriangle();
      if(document.body &&
         document.body.dataset.screen !== "scr-battle") hideIcons();
    }catch(e){}
  }, 400);

  api._internal = { sealCpu:sealCpu, cpuPreStep:cpuPreStep,
                    judgeOverlap:judgeOverlap, stateOf:stateOf };
})();
