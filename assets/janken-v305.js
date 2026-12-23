/* v300 命令じゃんけん層
   - 自分と相手の命令（stance）が重なった瞬間に相性で判定する
   - 有利な側は、両方の命令が重なっている間だけバフ
     （攻撃+8%・移動速度+6%。既存の三すくみ倍率 1.05/0.96 はそのまま）
   - あいこ・不利はバフなし。相性だけで勝敗は決まらない
   - 相手CPUの命令は判定チップで読める。CPUの性格傾向は battle-v305.js の
     cpuThink 側に入れた。友人戦/P2Pの相手入力はそのまま判定に使う */
(function(){
  "use strict";
  var B = window.Battle255;
  if(!B) return;
  var CMDS = B.CMDS;
  var BUFF_ATK = 1.08, BUFF_SPEED = 1.06;

  function $(id){ return document.getElementById(id); }
  function shape(cmd){ return CMDS[cmd] ? CMDS[cmd].shape : "?"; }
  function label(cmd){ return CMDS[cmd] ? CMDS[cmd].label : cmd; }
  function color(cmd){ return CMDS[cmd] ? CMDS[cmd].color : "#fff"; }

  /* ---------- 相性表（予約行の左。縦幅は変えない） ---------- */
  function ensureChart(){
    var info = $("info255");
    if(!info || $("janken-chart")) return;
    var chart = document.createElement("div");
    chart.id = "janken-chart";
    chart.className = "janken-chart";
    chart.setAttribute("role","img");
    chart.setAttribute("aria-label","命令の相性表。いまだは崩せに強く、崩せは守れに強く、守れはいまだに強い。相手の命令とぶつかって有利な間は攻撃と速度が少し上がる");
    chart.title = "相性：▲いまだ＞✕崩せ＞■守れ＞▲いまだ。有利な間バフ";
    chart.innerHTML =
      '<span style="color:'+color("imada")+'">▲</span><i>›</i>' +
      '<span style="color:'+color("kuzuse")+'">✕</span><i>›</i>' +
      '<span style="color:'+color("mamore")+'">■</span><i>›</i>' +
      '<span style="color:'+color("imada")+'">▲</span>';
    info.insertBefore(chart, info.firstChild);
  }

  /* ---------- 判定チップ（ステージ上部中央・小さく） ---------- */
  function ensureChip(){
    var stage = document.querySelector(".stage");
    if(!stage) return null;
    var chip = $("janken-chip");
    if(!chip){
      chip = document.createElement("div");
      chip.id = "janken-chip";
      chip.className = "janken-chip hidden";
      chip.setAttribute("role","status");
      stage.appendChild(chip);
    }
    return chip;
  }
  function showChip(html){
    var chip = ensureChip();
    if(!chip) return;
    if(chip._html !== html){ chip._html = html; chip.innerHTML = html; }
    chip.classList.remove("hidden");
  }
  function hideChip(){
    var chip = $("janken-chip");
    if(chip){ chip.classList.add("hidden"); chip._html = ""; }
  }
  function cmdSpan(cmd){
    return '<b style="color:'+color(cmd)+'">'+shape(cmd)+label(cmd)+'</b>';
  }

  /* ---------- バフの付与・解除 ---------- */
  function clearBuff(b){
    var jk = b.janken299;
    if(!jk || jk.buffSide == null) return;
    var f = b.fighters[jk.buffSide];
    if(f && jk.speedApplied){
      f.speedMulExtra = (f.speedMulExtra || 1) / BUFF_SPEED;
    }
    jk.buffSide = null; jk.buffUntil = -9; jk.speedApplied = false;
  }
  function grantBuff(b, side, until){
    clearBuff(b);
    var jk = b.janken299, f = b.fighters[side];
    jk.buffSide = side; jk.buffUntil = until;
    f.speedMulExtra = (f.speedMulExtra || 1) * BUFF_SPEED;
    jk.speedApplied = true;
  }

  /* ---------- じゃんけん判定 ---------- */
  function judge(b){
    if(!b.v255) return;
    if(!b.janken299) b.janken299 = { lastKey:"", buffSide:null, buffUntil:-9, speedApplied:false, result:null };
    var jk = b.janken299;
    var s0 = b.v255.sides[0], s1 = b.v255.sides[1];
    var a0 = s0.stance && b.t < s0.stanceUntil;
    var a1 = s1.stance && b.t < s1.stanceUntil;

    if(jk.buffSide != null && b.t >= jk.buffUntil) clearBuff(b);

    if(!(a0 && a1)){
      /* 片方だけ命令中：相手の命令だけ小さく見せる（読み合い用） */
      if(a1 && b.phase === "fight"){
        showChip('<span class="jk-foe">相手 '+cmdSpan(s1.stance)+'</span>');
      } else if(jk.buffSide == null){
        hideChip();
      }
      jk.lastKey = "";
      return;
    }

    var key = s0.stance + "@" + s0.stanceUntil.toFixed(2) + "|" + s1.stance + "@" + s1.stanceUntil.toFixed(2);
    if(key !== jk.lastKey){
      jk.lastKey = key;
      var overlapUntil = Math.min(s0.stanceUntil, s1.stanceUntil);
      var winner = null;
      if(CMDS[s0.stance].beats === s1.stance) winner = 0;
      else if(CMDS[s1.stance].beats === s0.stance) winner = 1;
      jk.result = { c0:s0.stance, c1:s1.stance, winner:winner, until:overlapUntil };
      [0,1].forEach(function(side){
        var st = b.v255.sides[side].stats;
        if(st){
          if(winner === null) st.jankenDraw = (st.jankenDraw||0)+1;
          else if(winner === side) st.jankenWin = (st.jankenWin||0)+1;
          else st.jankenLose = (st.jankenLose||0)+1;
        }
      });
      if(winner != null) grantBuff(b, winner, overlapUntil);
      else clearBuff(b);
    }

    var r = jk.result;
    if(r && b.t < r.until){
      var tail;
      if(r.winner === null) tail = '<span class="jk-draw">あいこ</span>';
      else if(r.winner === 0) tail = '<span class="jk-win">有利！ 攻撃+8% 速度+6%</span>';
      else tail = '<span class="jk-lose">相手が有利 攻撃+8% 速度+6%</span>';
      showChip(cmdSpan(r.c0) + '<span class="jk-vs">vs</span>' + cmdSpan(r.c1) + tail);
    }
  }

  /* ---------- バフの攻撃倍率 ---------- */
  if(typeof window.applyDamage === "function"){
    var _applyDamage = window.applyDamage;
    window.applyDamage = function(b, atk, def, raw, srcName, opt){
      opt = opt || {};
      if(b && b.janken299 && b.janken299.buffSide === atk.side &&
         b.t < b.janken299.buffUntil && !opt.special && !opt.support){
        raw = raw * BUFF_ATK;
      }
      return _applyDamage(b, atk, def, raw, srcName, opt);
    };
  }

  /* ---------- 試合ステップへ判定を差し込む ---------- */
  if(typeof window.stepBattle === "function"){
    var _step = window.stepBattle;
    window.stepBattle = function(b, dt){
      _step(b, dt);
      if(b && b.v255 && b.phase === "fight"){
        ensureChart();
        judge(b);
      } else if(b && b.janken299){
        clearBuff(b);
        hideChip();
      }
    };
  }

  document.addEventListener("DOMContentLoaded", function(){
    ensureChart(); ensureChip();
  });

  window.Janken299 = { judge: judge, BUFF_ATK: BUFF_ATK, BUFF_SPEED: BUFF_SPEED };
})();
