/* ============================================================
   v277 UI刷新層。既存の入口ボタンへの鏡クリックと配置換えだけを行い、
   戦闘判定・AI・予約/シンクロ時刻・技条件・育成・勝敗・P2P仕様・
   ファイル互換・セーブキーには一切触れない。
   ============================================================ */
(function(){
"use strict";
function $(id){ return document.getElementById(id); }
function se(name){ try{ AudioSys.init(); AudioSys.se(name); }catch(e){} }
function mirror(id){
  var b=$(id);
  if(b&&!b.disabled) b.click();
  return !!b;
}
function screen(){ return document.body?document.body.dataset.screen:""; }

/* ---------- 上端バー: ☾月あかり杯・画面名・設定 ---------- */
function buildShell(){
  var bar=$("shell-bar"); if(!bar||$("shell277-settings")) return;
  var cup=document.createElement("span");
  cup.className="shell-cup"; cup.textContent="☾ 月あかり杯";
  bar.insertBefore(cup,bar.firstChild);
  var btn=document.createElement("button");
  btn.type="button"; btn.id="shell277-settings"; btn.textContent="設定";
  btn.setAttribute("aria-label","設定を開く。音・動き・版情報");
  btn.addEventListener("click",function(){ openSettings(btn); });
  bar.appendChild(btn);
  var nameEl=$("shell-screen");
  if(nameEl){
    var fix=function(){
      if(nameEl.textContent==="タイトル") nameEl.textContent="ホーム";
    };
    fix();
    new MutationObserver(fix).observe(nameEl,
      {childList:true,characterData:true,subtree:true});
  }
}

/* ---------- キャンバスを切らずに残り高さへ収める ---------- */
var fitRaf=0;
function fitCanvas277(){
  if(fitRaf) return;
  fitRaf=requestAnimationFrame(function(){
    fitRaf=0;
    var stage=document.querySelector(".stage"), cv=$("cv");
    if(!stage||!cv) return;
    var sw=stage.clientWidth, sh=stage.clientHeight;
    if(sw<40||sh<40) return;
    var battle=screen()==="scr-battle";
    var deck=$("pad-deck");
    var availW=sw, availH=sh;
    if(battle&&deck){
      var landscape=window.innerWidth>window.innerHeight
        &&window.innerHeight<=520;
      if(landscape) availW=sw-deck.offsetWidth;
      else availH=sh-deck.offsetHeight;
    }
    if(availW<40||availH<40) return;
    var ratio=battle?(384/288):(96/107);
    var w=Math.min(availW,availH*ratio);
    var h=w/ratio;
    cv.style.width=Math.floor(w)+"px";
    cv.style.height=Math.floor(h)+"px";
  });
}
function watchFit(){
  var stage=document.querySelector(".stage"), deck=$("pad-deck");
  if(window.ResizeObserver){
    var ro=new ResizeObserver(fitCanvas277);
    if(stage) ro.observe(stage);
    if(deck) ro.observe(deck);
  }
  window.addEventListener("resize",function(){
    fitCanvas277(); setTimeout(fitCanvas277,60); });
  window.addEventListener("orientationchange",function(){
    setTimeout(fitCanvas277,80); });
  new MutationObserver(function(){
    fitCanvas277(); setTimeout(fitCanvas277,80);
    updateHomeLabels();
  }).observe(document.body,
    {attributes:true,attributeFilter:["data-screen"]});
  fitCanvas277();
}

/* ---------- 試合デッキの並び: セリフ→予約→命令→必殺→条件→補助 ---------- */
function arrangeBattleDeck(){
  var deck=$("pad-deck"); if(!deck||deck.dataset.v277) return;
  var dlg=$("dlg255-wrap"), info=$("info255"), cheer=$("cheer-row"),
      manual=$("manual255"), strip=$("cmd255-strip"),
      rogue=$("rogue-item-row"), fold=$("battle-log-fold"),
      cmdmove=$("cmdmove-row");
  if(!dlg||!cheer||!manual) return; /* battle-uiの構築待ち */
  deck.dataset.v277="1";
  var controls=document.querySelector(".battle-controls");
  if(controls&&fold){
    fold.open=false;
    var summary=fold.querySelector("summary");
    if(summary) summary.textContent="ログ";
    controls.appendChild(fold);
  }
  [dlg,info,cheer,manual,strip,rogue,controls,cmdmove].forEach(function(el){
    if(el) deck.appendChild(el);
  });
  var p2p=$("p2p-bar"), stage=document.querySelector(".stage");
  if(p2p&&stage){
    p2p.style.cssText="position:absolute;top:6px;left:50%;"
      +"transform:translateX(-50%);z-index:20;max-width:94%";
    stage.appendChild(p2p);
  }
  fitCanvas277();
}

/* ---------- シート共通（戻る左上・Esc/背景で閉じる・フォーカス復帰） ---------- */
var sheetOpener=null;
function closeSheet277(){
  var back=$("sheet277-backdrop");
  if(back) back.remove();
  if(sheetOpener&&document.contains(sheetOpener)){
    try{ sheetOpener.focus({preventScroll:true}); }catch(e){}
  }
  sheetOpener=null;
}
function openSheet277(title,build,opener){
  closeSheet277();
  sheetOpener=opener||document.activeElement;
  var back=document.createElement("div");
  back.className="sheet277-backdrop"; back.id="sheet277-backdrop";
  var sheet=document.createElement("div");
  sheet.className="sheet277"; sheet.setAttribute("role","dialog");
  sheet.setAttribute("aria-modal","true");
  sheet.setAttribute("aria-label",title);
  var head=document.createElement("div"); head.className="sheet277-head";
  var backBtn=document.createElement("button");
  backBtn.type="button"; backBtn.className="sheet277-back";
  backBtn.textContent="◀ もどる";
  backBtn.setAttribute("aria-label",title+"を閉じて戻る");
  backBtn.addEventListener("click",function(){ se("cancel"); closeSheet277(); });
  var ttl=document.createElement("span");
  ttl.className="sheet277-title"; ttl.textContent=title;
  head.appendChild(backBtn); head.appendChild(ttl);
  sheet.appendChild(head);
  var body=document.createElement("div");
  sheet.appendChild(body);
  build(body);
  back.appendChild(sheet);
  back.addEventListener("click",function(e){
    if(e.target===back) closeSheet277();
  });
  sheet.addEventListener("keydown",function(e){
    if(e.key==="Escape"){ e.stopPropagation(); closeSheet277(); }
  });
  document.body.appendChild(back);
  try{ backBtn.focus({preventScroll:true}); }catch(e){}
  return body;
}
function sheetItem(parent,label,sub,cls,onClick){
  var b=document.createElement("button");
  b.type="button"; b.className="sheet277-item"+(cls?" "+cls:"");
  b.innerHTML="";
  var main=document.createElement("span"); main.textContent=label;
  b.appendChild(main);
  var sm=document.createElement("small"); sm.textContent=sub||"";
  if(!sub) sm.style.display="none";
  b.appendChild(sm);
  b.setAttribute("aria-label",label+(sub?"。"+sub:""));
  b.addEventListener("click",onClick);
  parent.appendChild(b);
  return b;
}
function mirrorItem(parent,id,label,sub,cls){
  return sheetItem(parent,label,sub,cls,function(){
    closeSheet277();
    mirror(id);
  });
}
function sheetNote(parent,html){
  var p=document.createElement("p");
  p.className="sheet277-note"; p.innerHTML=html;
  parent.appendChild(p);
  return p;
}
function smallTextOf(id){
  var b=$(id); if(!b) return "";
  var sm=b.querySelector("small");
  return sm?sm.textContent.trim():"";
}

/* ---------- ホーム ---------- */
function opponentName(){
  try{
    var def=charDef(opponentId());
    if(def&&def.name) return def.name;
  }catch(e){}
  return "";
}
function partnerName(){
  try{
    var def=charDef(playerId());
    if(def&&def.name) return def.name;
  }catch(e){}
  return "";
}
function updateHomeLabels(){
  var sub=$("home277-quick-sub");
  if(sub){
    var foe=opponentName();
    sub.textContent="フリーマッチ"+(foe?"　対 "+foe:"")
      +"・作戦を選んで開始";
  }
  var storySub=$("home277-story-sub");
  if(storySub){
    var restart=$("btn-story-restart");
    var cont=restart&&!restart.classList.contains("hidden");
    var ch=smallTextOf("btn-story-challenge");
    storySub.textContent=cont
      ?("続きから"+(ch?"・"+ch:""))
      :"前編・後編・最終章";
  }
  var navPartner=$("home277-nav-partner");
  if(navPartner){
    var me=partnerName();
    navPartner.textContent="相棒";
    navPartner.setAttribute("aria-label",
      "相棒"+(me?"（"+me+"）":"")+"。読み込み・変更・ステータス・装備");
  }
}
function openStorySheet(opener){
  openSheet277("物語",function(body){
    var list=document.createElement("div"); list.className="sheet277-list";
    body.appendChild(list);
    mirrorItem(list,"btn-story-meet","前編　迎えにいく",
      smallTextOf("btn-story-meet")||"相棒を迎える","berry");
    mirrorItem(list,"btn-story-challenge","後編　ふたりで挑む",
      smallTextOf("btn-story-challenge")||"後編・最終章「月あかり杯」","berry");
    var restart=$("btn-story-restart");
    if(restart&&!restart.classList.contains("hidden")){
      mirrorItem(list,"btn-story-restart","始めから",
        "後編のはじめからやり直す（確認あり）","danger");
    }
    sheetNote(body,"会話はセリフ枠タップで次へ。スキップは右上、"
      +"選択肢の手前で止まるよ。キャラ読込・ステータス・中断は物語の中から。");
  },opener);
}
function openChallengeSheet(opener){
  openSheet277("挑戦",function(body){
    var cont="";
    try{
      var run=(typeof suspendedRun==="function")?suspendedRun():null;
      if(run) cont="月あかりの塔 "+run.floor+"階から再開できるよ。";
    }catch(e){}
    if(cont) sheetNote(body,"<b>前回の続き</b>　"+cont);
    sheetNote(body,"<b>大会・塔</b>");
    var grid=document.createElement("div"); grid.className="sheet277-grid";
    body.appendChild(grid);
    mirrorItem(grid,"btn-menu-cup","月あかり杯",
      "3連勝トーナメント・体力持ち越し","teal");
    mirrorItem(grid,"btn-menu-rogue","月あかりの塔",
      cont||"10階をめざす・分岐と強化","teal");
    sheetNote(body,"<b>短い遊び</b>");
    var grid2=document.createElement("div"); grid2.className="sheet277-grid";
    body.appendChild(grid2);
    mirrorItem(grid2,"btn-menu-minigame","かんたんバトル",
      "30秒の短い試合","");
    mirrorItem(grid2,"btn-menu-score","スコアアタック",
      "無限湧き・5体ごとにボス","");
  },opener);
}
function openVersusSheet(opener){
  openSheet277("友人戦・対戦モード",function(body){
    var list=document.createElement("div"); list.className="sheet277-list";
    body.appendChild(list);
    mirrorItem(list,"btn-menu-friend","友人戦（画面共有）",
      "1P/2P交代で作戦決め→両者準備完了で開始","");
    mirrorItem(list,"btn-menu-battle","対戦モード",
      "フリーマッチ・ランクマッチ","");
    sheetItem(list,"友人対戦（P2P通信）",
      "別の端末の友人と直接つなぐ・招待ファイルの手動往復","",function(){
        closeSheet277();
        mirror("btn-menu-battle");
        var flag=$("btn-p2p-flag");
        if(flag&&flag.getAttribute("aria-pressed")!=="true"){
          setTimeout(function(){ mirror("btn-p2p-flag"); },30);
        }
      });
  },opener);
}
function openPartnerSheet(opener){
  openSheet277("相棒",function(body){
    var meNote=document.createElement("p");
    meNote.className="sheet277-note";
    body.appendChild(meNote);
    function refreshPartnerNote(){
      var name="",custom=false;
      try{
        var def=charDef(playerId());
        if(def){ name=def.name||""; custom=!!def.custom; }
      }catch(e){}
      if(!name) name=partnerName();
      meNote.innerHTML=name
        ?"今の相棒は <b></b>"+(custom?"（読み込み）":"")+"。"
        :"";
      var b=meNote.querySelector("b");
      if(b) b.textContent=name;
      meNote.style.display=name?"":"none";
    }
    refreshPartnerNote();
    var list=document.createElement("div"); list.className="sheet277-list";
    body.appendChild(list);
    /* 読込: ホーム→相棒→ファイル選択の2タップ */
    var lab=document.createElement("label");
    lab.className="sheet277-item yellow";
    lab.innerHTML="<span>キャラを読み込む</span>"
      +"<small>画像入りJSON・ZIP・JSON＋PNG に対応</small>";
    var inp=document.createElement("input");
    inp.type="file"; inp.multiple=true;
    inp.accept=".json,.png,.webp,.jpg,.jpeg,.gif,.zip,"
      +"application/json,image/*,application/zip";
    inp.setAttribute("aria-label",
      "自キャラのファイルを選ぶ。画像入りJSONやcharacter.json入りのZIPは1ファイル、"
      +"画像なしJSONはcharacter.pngと一緒に選ぶ");
    lab.appendChild(inp);
    list.appendChild(lab);
    var status=document.createElement("div");
    status.className="sheet277-status"; status.setAttribute("role","status");
    status.setAttribute("aria-live","polite");
    body.appendChild(status);
    var poll=null;
    inp.addEventListener("click",function(){
      se("click");
      status.textContent="ファイル選択を開いているよ…"
        +"選ばずに戻ったら、もう一度押してね。";
    });
    /* 選ばずに戻った時、「開いているよ…」のまま固まらないように戻す。
       cancelイベント未対応の環境では従来どおり文言が残るが、
       もう一度押せば選び直せる(読み込み自体には影響しない) */
    inp.addEventListener("cancel",function(){
      if(poll){ clearInterval(poll); poll=null; }
      status.textContent="ファイルは選ばれなかったよ。"
        +"読み込む時は、もう一度「キャラを読み込む」を押してね。";
    });
    inp.addEventListener("change",function(){
      /* input.valueを消すとFileListも空になるので先に写す(v279修正:
         写さずに消していたため、選んでも必ず空判定で戻っていた) */
      var files=Array.prototype.slice.call(inp.files||[]);
      inp.value=""; /* 同じファイルを選び直せるようにする */
      if(!files.length){
        status.textContent="ファイルは選ばれなかったよ。"
          +"読み込む時は、もう一度「キャラを読み込む」を押してね。";
        return;
      }
      status.textContent="読み込み中…";
      /* 結果表示の追従先は2か所(menu側/裏モード側)。空のmenu側を
         先に掴むと結果が映らないため、変化した方を拾う */
      function statusText(id){
        var el=$(id); return el?el.textContent.trim():"";
      }
      var beforeMenu=statusText("menu-load-status");
      var beforeChar=statusText("charfile-status");
      try{ loadCharacterFiles(files,"self"); }
      catch(e){
        status.textContent="読み込めなかったよ（理由: "
          +((e&&e.message)?e.message:String(e))
          +"）。もう一度「キャラを読み込む」から選び直してね。";
        return;
      }
      var tries=0;
      if(poll) clearInterval(poll);
      poll=setInterval(function(){
        tries++;
        var menuTxt=statusText("menu-load-status");
        var charTxt=statusText("charfile-status");
        if(menuTxt&&menuTxt!==beforeMenu) status.textContent=menuTxt;
        else if(charTxt&&charTxt!==beforeChar)
          status.textContent=charTxt;
        refreshPartnerNote();
        updateHomeLabels();
        /* 結果が出たら追従を止める(後からcancel表示等を上書きしない) */
        var done=/読み込んだよ|読み込めなかったよ|開けなかったよ/
          .test(status.textContent);
        if(done||tries>40||!document.body.contains(status)){
          clearInterval(poll); poll=null;
        }
      },300);
    });
    mirrorItem(list,"btn-menu-ura","キャラ・サポート変更",
      "主人公・相手・サポートの選択","");
    mirrorItem(list,"btn-menu-status","ステータス",
      "能力値・技・武器を見る","");
    sheetItem(list,"装備（スキル6枠）",
      "★技／◇条件／+バフを6枠に編成","",function(){
        closeSheet277();
        mirror("btn-menu-free");
        setTimeout(function(){
          var b=$("ov-mu-skillset")||$("btn-equip255");
          if(b) b.click();
        },90);
      });
    mirrorItem(list,"btn-menu-hometime","おうち時間",
      "なでる／遊ぶ／休む・思い出帳","");
    mirrorItem(list,"btn-menu-workshop","キャラシート工房",
      "発行・セーブ・書き出し","");
    sheetNote(body,"読み込みに失敗したら元の相棒のまま。"
      +"足りないファイル名は上の表示に出るよ。");
  },opener);
}
function openHowtoSheet(opener){
  openSheet277("遊び方",function(body){
    sheetNote(body,"<b>作戦を託して、見守るバトル。</b>"
      +"試合前に作戦を4つから1つ選ぶだけ（性格6割・作戦4割）。"
      +"試合中は赤▲いまだ！・黄✕崩せ！・青■守れ！の3命令で介入できるよ。"
      +"押すと<b>予約</b>されて少し後に反映される（次の命令まで通常2.0秒、"
      +"攻撃が伸び切る瞬間に合わせたSYNCで1.4秒・PERFECTで0.9秒に短縮）。"
      +"命令しなくても相棒は自律で戦うし、必殺とサポートは下のボタンで自分で撃てるよ。");
    sheetNote(body,"スキルは6枠自由装備（★技／◇条件／+バフ）。"
      +"★技は条件が揃うとリーチになり、指定された命令を1回打つと一度だけ発動するよ。"
      +"★強の技は特定のステータスが80を超えたキャラだけリーチする強い技だよ。"
      +"条件とリーチは必殺ボタンの下の帯に出るから暗記不要だよ。");
    var list=document.createElement("div"); list.className="sheet277-list";
    body.appendChild(list);
    sheetItem(list,"ルールの詳しい説明","判定・シンクロ・育成の全部","",
      function(){
        closeSheet277();
        mirror("btn-menu-ura");
        setTimeout(function(){
          var d=$("home-explain");
          if(d){ d.open=true;
            try{ d.scrollIntoView({block:"start"}); }catch(e){} }
        },90);
      });
    sheetItem(list,"キャラ形式の詳しい説明",
      "自分のMuseにキャラを作らせる頼み方","",function(){
        closeSheet277();
        mirror("btn-menu-ura");
        setTimeout(function(){
          var d=$("charfile-format");
          if(d){ d.open=true;
            try{ d.scrollIntoView({block:"start"}); }catch(e){} }
        },90);
      });
  },opener);
}
function openSettings(opener){
  openSheet277("設定",function(body){
    var list=document.createElement("div"); list.className="sheet277-list";
    body.appendChild(list);
    var soundBtn=sheetItem(list,"音","", "",function(){
      mirror("btn-sound");
      setTimeout(syncLabels,30);
    });
    var motionBtn=sheetItem(list,"動き","", "",function(){
      mirror("btn-motion");
      setTimeout(syncLabels,30);
    });
    function syncLabels(){
      var s=$("btn-sound"), m=$("btn-motion");
      var ss=soundBtn.querySelector("small"),
          ms=motionBtn.querySelector("small");
      ss.textContent=s?s.textContent.trim():"";
      ss.style.display=ss.textContent?"":"none";
      ms.textContent=m?m.textContent.trim():"";
      ms.style.display=ms.textContent?"":"none";
    }
    syncLabels();
    mirrorItem(list,"btn-menu-ura","キャラ・サポート・音量の設定",
      "裏モードでまとめて変更","");
    sheetNote(body,"<b>情報</b>　Museオートバトル "
      +(window.GAME_VERSION||"v277")
      +"「月あかり杯・観てるよ」。セーブはこの端末のブラウザに保存されるよ。");
    sheetItem(list,"ゲームを再起動する",
      "テスト用・保存データは消えない","",function(){
        closeSheet277();
        mirror("btn-test-restart");
      });
  },opener);
}
function wireHome(){
  var quick=$("home277-quick");
  if(quick) quick.addEventListener("click",function(){
    /* すぐ対戦はフリーマッチの作戦画面へ直行（即開戦しない） */
    mirror("btn-menu-free");
  });
  var story=$("home277-story");
  if(story) story.addEventListener("click",function(){
    se("click"); openStorySheet(story); });
  var chal=$("home277-challenge");
  if(chal) chal.addEventListener("click",function(){
    se("click"); openChallengeSheet(chal); });
  var vs=$("home277-versus");
  if(vs) vs.addEventListener("click",function(){
    se("click"); openVersusSheet(vs); });
  var navHome=$("home277-nav-home");
  if(navHome) navHome.addEventListener("click",function(){ se("click"); });
  var navPartner=$("home277-nav-partner");
  if(navPartner) navPartner.addEventListener("click",function(){
    se("click"); openPartnerSheet(navPartner); });
  var navShop=$("home277-nav-shop");
  if(navShop) navShop.addEventListener("click",function(){
    mirror("btn-menu-shop"); });
  var navHowto=$("home277-nav-howto");
  if(navHowto) navHowto.addEventListener("click",function(){
    se("click"); openHowtoSheet(navHowto); });
  updateHomeLabels();
  setInterval(function(){
    if(screen()==="scr-title") updateHomeLabels();
  },2000);
}

/* ---------- 作戦画面: 編成集約・構え演出・相手変更 ---------- */
var POSE277={
  attack:"踏み込んで押す構えだよ",
  guard:"身を引いて、受けて返す構えだよ",
  distance:"下がって間合いを取る構えだよ",
  special:"構えて必殺を溜める構えだよ"
};
function enhanceMatchup(){
  var ov=$("stage-overlay");
  if(!ov) return;
  var scr=screen();
  if(scr!=="scr-matchup"&&scr!=="scr-cmd") return;
  var skillBtn=ov.querySelector('[id$="-skillset"]');
  if(skillBtn&&!ov.querySelector(".hensei277")){
    /* 旧ボタンはbattle-uiが「6枠装備」へ戻し続けるため隠し、
       入口は「編成を変える」1つに集約する（押す先は同じ） */
    skillBtn.style.display="none";
    var hensei=document.createElement("button");
    hensei.type="button"; hensei.className="hensei277";
    hensei.textContent="編成を変える";
    hensei.setAttribute("aria-label",
      "編成を変える。スキル6枠（★技／◇条件／+バフ）の自由装備を開く");
    hensei.addEventListener("click",function(){ skillBtn.click(); });
    skillBtn.parentNode.insertBefore(hensei,skillBtn.nextSibling);
  }
  var cmdBtn=ov.querySelector('[id$="-cmdset"]');
  if(cmdBtn) cmdBtn.style.display="none";
  var grid=ov.querySelector(".mu-tac-grid");
  if(grid&&!ov.querySelector(".pose277-caption")){
    var cap=document.createElement("p");
    cap.className="pose277-caption"; cap.setAttribute("aria-live","polite");
    var on=grid.querySelector(".mu-tac.on");
    var tac=on?on.getAttribute("data-tac"):"";
    cap.textContent=POSE277[tac]||"";
    grid.parentNode.insertBefore(cap,grid.nextSibling);
  }
  if(scr==="scr-matchup"&&!ov.querySelector(".row277-matchup")){
    var partnerLine=ov.querySelector(".mu-partner-line");
    if(partnerLine){
      var row=document.createElement("div");
      row.className="mu-partner-line row277-matchup";
      var label=document.createElement("span");
      label.textContent="相手・キャラ";
      row.appendChild(label);
      var change=document.createElement("button");
      change.type="button"; change.textContent="相手を変える";
      change.setAttribute("aria-label","裏モードで主人公・相手・サポートを変える");
      change.addEventListener("click",function(){
        mirror("btn-matchup-ura"); });
      row.appendChild(change);
      var status=document.createElement("button");
      status.type="button"; status.textContent="ステータス";
      status.setAttribute("aria-label","ステータス確認を開く。閉じると作戦画面に戻る");
      status.addEventListener("click",function(){
        mirror("btn-matchup-status"); });
      row.appendChild(status);
      partnerLine.parentNode.insertBefore(row,partnerLine.nextSibling);
    }
  }
}
document.addEventListener("click",function(e){
  var t=e.target&&e.target.closest?e.target.closest("[data-tac]"):null;
  if(!t) return;
  var tac=t.getAttribute("data-tac");
  setTimeout(function(){
    var ov=$("stage-overlay");
    if(!ov) return;
    ov.setAttribute("data-pose277",tac);
    var cap=ov.querySelector(".pose277-caption");
    if(cap) cap.textContent=POSE277[tac]||"";
    setTimeout(function(){
      if(ov.getAttribute("data-pose277")===tac)
        ov.removeAttribute("data-pose277");
    },850);
  },30);
},true);

/* ---------- 結果: もう一戦／作戦を変える／ホームを必ず揃える ---------- */
function enhanceResult(){
  if(screen()!=="scr-result") return;
  var ov=$("stage-overlay");
  if(!ov||ov.querySelector(".home277-result")) return;
  var sub=ov.querySelector(".result-sub-actions");
  if(!sub) return;
  sub.classList.add("has277");
  if(!$("ov-btn-change-cmd")){
    var change=document.createElement("button");
    change.type="button"; change.id="ov-btn-change-cmd-277";
    change.textContent="作戦を変える";
    change.setAttribute("aria-label","作戦を選び直して再戦する");
    change.addEventListener("click",function(){
      mirror("btn-change-cmd"); });
    sub.insertBefore(change,sub.firstChild);
  }
  var home=document.createElement("button");
  home.type="button"; home.className="home277-result";
  home.textContent="ホーム";
  home.setAttribute("aria-label","結果を閉じてホームに戻る");
  home.addEventListener("click",function(){
    se("cancel");
    try{ battle=null; }catch(e){}
    if(typeof goTitle==="function") goTitle();
    else { mirror("btn-result-menu");
      setTimeout(function(){ mirror("btn-menu-title"); },60); }
  });
  sub.appendChild(home);
  var menuBtn=$("ov-result-menu");
  if(menuBtn) menuBtn.textContent="◀ ホームへ";
}

/* ---------- 装備シート: 取消（保存しない）と移行文の削除 ---------- */
var equipOpener=null;
document.addEventListener("click",function(e){
  var t=e.target&&e.target.closest
    ?e.target.closest('[id$="-skillset"],[id$="-cmdset"],#btn-equip255')
    :null;
  if(t) equipOpener=t;
},true);
function enhanceEquip(){
  var box=document.querySelector(".equip255-box");
  if(!box||box.dataset.v277) return;
  box.dataset.v277="1";
  var p=box.querySelector("p");
  if(p) p.textContent="枠を選んで、下から入れるものをタップ。"
    +"技は条件が揃うとリーチになり、指定命令を1回打つと一度だけ発動するよ。"
    +"★強の技は特定ステータスが80を超えたキャラだけリーチするよ（未達でも装備はできるけど発動しないよ）。"
    +"バフ/条件はどの枠でも効くよ。";
  /* 候補だけスクロール: 選択表示〜候補群を1つの領域へ包む */
  var sel=box.querySelector(".equip255-sel");
  var clearBtn=box.querySelector(".equip255-clear");
  if(sel&&clearBtn&&!box.querySelector(".equip277-pool")){
    var pool=document.createElement("div");
    pool.className="equip277-pool";
    box.insertBefore(pool,sel);
    var node=sel;
    while(node&&node!==clearBtn){
      var next=node.nextSibling;
      pool.appendChild(node);
      node=next;
    }
  }
  var close=$("equip255-close");
  if(close){
    close.textContent="保存して戻る";
    var cancel=document.createElement("button");
    cancel.type="button"; cancel.id="equip255-cancel277";
    cancel.textContent="◀ キャンセル（変更を捨てる）";
    cancel.setAttribute("aria-label",
      "装備の変更を保存せずに作戦画面へ戻る");
    cancel.addEventListener("click",function(){
      se("cancel");
      var wrap=$("equip255");
      if(wrap) wrap.remove();
      if(equipOpener&&document.contains(equipOpener)){
        try{ equipOpener.focus({preventScroll:true}); }catch(e){}
      }
    });
    close.parentNode.insertBefore(cancel,close.nextSibling);
    var backBtn=$("equip317-back");
    try{ (backBtn||close).focus({preventScroll:true}); }catch(e){}
  }
}

/* ---------- ショップ: 購入前に所持・消費後残高を確認 ---------- */
var shopBypass=false;
document.addEventListener("click",function(e){
  if(shopBypass) return;
  var t=e.target&&e.target.closest
    ?e.target.closest(".shop-item"):null;
  if(!t||t.disabled||screen()!=="scr-shop") return;
  var id=(t.id||"").replace(/^ov-shop-/,"");
  var item=null;
  try{
    item=(typeof SHOP_CATALOG!=="undefined"?SHOP_CATALOG:[])
      .filter(function(x){ return x.id===id; })[0];
  }catch(err){}
  if(!item) return;
  e.preventDefault(); e.stopPropagation();
  var coins=0;
  try{ coins=progressState().coins; }catch(err){}
  openSheet277("購入の確認",function(body){
    sheetNote(body,"<b>"+item.name+"</b><br>"+item.desc);
    sheetNote(body,"価格 <b>"+item.price+"コイン</b>／所持 <b>"
      +coins+"コイン</b>／購入後の残高 <b>"
      +Math.max(0,coins-item.price)+"コイン</b>");
    var list=document.createElement("div"); list.className="sheet277-list";
    body.appendChild(list);
    sheetItem(list,"この内容で購入する",
      "確定するまでコインは減らないよ","yellow",function(){
        closeSheet277();
        shopBypass=true;
        t.click();
        shopBypass=false;
      });
    sheetItem(list,"やめておく","プレビューだけでは消費しないよ","",
      function(){ se("cancel"); closeSheet277(); });
  },t);
},true);

/* ---------- オーバーレイ再構築のたびに整える ---------- */
function enhanceAll(){
  arrangeBattleDeck();
  enhanceMatchup();
  enhanceResult();
  enhanceEquip();
  fitCanvas277();
}
var enhanceTimer=0;
function scheduleEnhance(){
  if(enhanceTimer) return;
  enhanceTimer=setTimeout(function(){
    enhanceTimer=0; enhanceAll();
  },60);
}

function init277(){
  buildShell();
  wireHome();
  watchFit();
  enhanceAll();
  var ov=$("stage-overlay");
  if(ov) new MutationObserver(scheduleEnhance)
    .observe(ov,{childList:true,subtree:false});
  new MutationObserver(function(mutations){
    var hit=false;
    mutations.forEach(function(m){
      Array.prototype.forEach.call(m.addedNodes,function(n){
        if(n.nodeType===1&&(n.id==="equip255"
          ||(n.querySelector&&n.querySelector(".equip255-box"))))
          hit=true;
      });
    });
    if(hit) scheduleEnhance();
  }).observe(document.body,{childList:true,subtree:true});
  document.addEventListener("keydown",function(e){
    if(e.key==="Escape"&&$("sheet277-backdrop")){
      e.stopPropagation(); closeSheet277();
    }else if(e.key==="Escape"&&$("equip255")){
      /* v317: スキル装備画面からEscでも戻れる（変更は捨てる） */
      e.stopPropagation();
      var cancelBtn=$("equip255-cancel277");
      if(cancelBtn) cancelBtn.click();
      else $("equip255").remove();
    }
  },true);
}
if(document.readyState==="loading"){
  document.addEventListener("DOMContentLoaded",init277);
}else{
  init277();
}
})();
