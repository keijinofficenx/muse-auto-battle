/* ============================================================
   v300 サブモードNPC層（けーじんOKで登場。絵はヨルノスケ基準の
   カートゥーン似顔絵12人、128px×12のシート）。
   戦闘はしない住人12人を、ストーリー・ショップ・ホーム・遊び方・
   結果・工房・予言・杯・スコア・おうち時間へ分散配置する。
   戦闘キャラ選択/相手/サポート枠には入れない。戦闘判定・AI・
   セーブ形式・P2P仕様には一切触れない。カードをタップすると
   セリフが順に変わるだけの、読み取り専用の会話カード。
   目は作画と一体で、上から付け足す表示処理はない。

   【絵の差し替え方】絵とデータは分離してある。
   - 絵: assets/npc-portraits-v305.webp（512×384、128pxセル、4列×3行）
     同じ寸法・同じ並びのシートに置き換えるだけで差し替え完了。
     並びを変える場合は下の NPC_SHEET.order だけ直す。
   - データ: 下の NPC 配列（id・名前・役割・セリフ）と配置表
     （OVERLAY_NPC / inject）。絵を替えてもこちらは触らない。
   - シートの並び（左上から右へ）:
     1ヨルノスケ 2リン 3セオリー 4ポポル
     5月見博士 6アオイ 7ねむ 8ギア
     9マダム・ミカヅキ 10ジャッジ・クロ 11シオリ 12モカ
   - 個別128px素材: ~/workspace/muse-battle-game/npc-final-trial/
     yorunosuke/rin/theory/popol/hakase/aoi/nemu/gear/madam/
     judge/shiori/moka の各 -128.png（ポポルのidはpoporu）。
   ============================================================ */
(function(){
"use strict";
function $(id){ return document.getElementById(id); }

/* col,row はポートレートシートの位置（0始まり） */
var NPC=[
 {id:"yorunosuke",name:"ヨルノスケ",role:"あやしいおじさん",lines:[
   "へへ…いい半券、持ってるよ。効くかどうかは月のみぞ知る、だがね。",
   "裏の噂はタダじゃ教えられん。…まあ、今日は機嫌がいい。次に来たら話そうか。",
   "勝ちたいなら、まず相棒をよく見ることだ。道具より目だよ、坊や。",
   "この店の奥にはな、まだ誰も開けてない棚があるんだ。…開けたいかい？"]},
 {id:"rin",name:"リン",role:"実況者",lines:[
   "いやー、熱い試合でしたねー！ 会場の月も思わず顔を出したんじゃないですか！",
   "あの命令のタイミング、鳥肌ものでした！ もう一回見たい方はリプレイ…ないんですけどね！",
   "勝っても負けても、相棒との息の合い方が光ってましたよ！",
   "次戦も実況はこのリンがお届けします！ お耳の準備はいいですかー！"]},
 {id:"theory",name:"セオリー",role:"解説者",lines:[
   "解説しましょう。勝敗を分けたのは、命令の回数ではなく、打つ瞬間の選び方です。",
   "三すくみは暗記より観察です。相手の癖が見えたら、半分勝ったようなもの。",
   "スキル6枠は、派手さより噛み合い。条件が揃う組み合わせが強いんです。",
   "負けた試合ほど材料が多い。次に活かせば、それはもう投資ですよ。"]},
 {id:"poporu",name:"ポポル",role:"マスコット",lines:[
   "ぽぽっ！ 月あかり杯へようこそだよ！ ぼくはポポル、応援係なの！",
   "相棒とお話しすると、なんだか強くなれる気がするよ。気がするだけかもだけど！",
   "命令は、相棒ががんばってる瞬間に合わせると気持ちいいよ。ぽぽっ！",
   "まけちゃっても、ぼくは味方だよ。にんじん…じゃなくて、月あかりをあげるね！"]},
 {id:"hakase",name:"月見博士",role:"博士",lines:[
   "ふむ、Museというのは不思議な生き物でな。主人の作戦を、性格で味付けして戦うのじゃ。",
   "シンクロとは、命令と相棒の動きが重なる瞬間のこと。狙うなら攻撃が伸び切る時じゃよ。",
   "条件コマンド技は、条件が揃って初めてリーチになる。無理に狙わず、待つのも戦術じゃ。",
   "研究の結論じゃ。愛着は、数値に現れない一番のバフかもしれんのう。"]},
 {id:"aoi",name:"アオイ",role:"Museの主人",lines:[
   "あたしは戦わないよ。戦うのは、あたしの相棒。あたしは隣で信じてるだけ。",
   "半券、大事に持ってる。最後の一席まで、相棒と一緒に行きたいから。",
   "命令を打つとき、手が震えるんだ。でも、相棒はそれも分かってくれてる気がする。",
   "勝ち負けより、相棒が笑って帰ってくるか。それがあたしの作戦かな。"]},
 {id:"nemu",name:"ねむ",role:"ネット文化に詳しい",lines:[
   "昨日の試合、掲示板でめっちゃ語られてたよ。あの逆転、切り抜き向きすぎる。",
   "配信のコメント欄って、勝ってる時は祭りで、負けてると静かになるよね。分かりやすい。",
   "スラングは移り変わりが早いからね。今の流行りも来月には化石だよ、たぶん。",
   "深夜のスレは妙に考察が深いんだよね。眠い頭の方が冴えてる説、あると思う。"]},
 {id:"gear",name:"ギア",role:"修理工",lines:[
   "シートの調子はどうだい？ ほつれも切れ端も、あたしに任せな。",
   "キャラの絵は、目も口も一体で描くのが一番だよ。後付けはすぐバレるからね。",
   "道具は手入れ次第。相棒も同じさ、声をかけてやるのが一番の整備だよ。",
   "工房の棚に変な部品が増えててね。誰の仕業かは…まあ、月明かりのせいにしとくよ。"]},
 {id:"madam",name:"マダム・ミカヅキ",role:"占い師・半券売り",lines:[
   "あら、いらっしゃい。今夜の月は、あなたの相棒に微笑んでいるわ。",
   "半券はね、席の約束。最後の一席は、信じた者のところへ転がり込むのよ。",
   "予言は外れることもあるわ。でも、備えた者には外れも味方するの。",
   "水晶が曇る夜は、無理をしないこと。それも立派な作戦よ。"]},
 {id:"judge",name:"ジャッジ・クロ",role:"審判",lines:[
   "月あかり杯の審判、ジャッジ・クロだ。判定は公平に、笛は正確に。",
   "命令の予約は取り消せない。それがこの杯の決まりだ。覚悟して打て。",
   "反則は見逃さん。だが、相棒を思う気持ちは反則ではない。…いい試合をしろ。",
   "最後の一席に座るのは、勝者だけではない。見届けた者全員の席でもある。"]},
 {id:"shiori",name:"シオリ",role:"記録係",lines:[
   "記録係のシオリです。あなたの試合、全部帳面に残してありますよ。",
   "数字は嘘をつきません。でも、数字に残らない熱さも、私は覚えています。",
   "連勝も連敗も、並べると物語になりますね。次のページが楽しみです。",
   "昔の記録を読み返すと、相棒の成長がよく分かりますよ。おすすめです。"]},
 {id:"moca",name:"モカ",role:"カフェ店主",lines:[
   "いらっしゃい。試合の後は、温かいものが一番だよ。月あかりブレンド、どうぞ。",
   "相棒とゆっくりする時間も、立派な育成だと思うんだ。焦らない、焦らない。",
   "常連さんたちはみんな、相棒の自慢話をしに来るんだよ。聞くのも仕事のうちさ。",
   "疲れたら休む。勝ちたい時ほどね。それがこの店の合言葉だよ。"]}
];
/* シート対応表: 絵の並びはここだけ。差し替え時はこの順序に合わせる */
var NPC_SHEET={file:"npc-portraits-v305.webp",cols:4,rows:3,cell:128,
  order:["yorunosuke","rin","theory","poporu",
         "hakase","aoi","nemu","gear",
         "madam","judge","shiori","moca"]};
NPC.forEach(function(n){
  var i=NPC_SHEET.order.indexOf(n.id);
  n.col=i>=0?i%NPC_SHEET.cols:0;
  n.row=i>=0?Math.floor(i/NPC_SHEET.cols):0;
});
var byId={};
NPC.forEach(function(n){ byId[n.id]=n; });

function card(n){
  var b=document.createElement("button");
  b.type="button"; b.className="npc296"; b.id="npc296-"+n.id;
  b.setAttribute("aria-label",n.role+"の"+n.name+"と話す。タップで次のセリフ");
  var face=document.createElement("span");
  face.className="npc296-face"; face.setAttribute("aria-hidden","true");
  face.style.backgroundPosition=(n.col*100/(NPC_SHEET.cols-1))+"% "+(n.row*100/(NPC_SHEET.rows-1))+"%";
  var main=document.createElement("span"); main.className="npc296-main";
  var nm=document.createElement("span"); nm.className="npc296-name";
  nm.textContent=n.name;
  var rl=document.createElement("small"); rl.textContent=n.role;
  nm.appendChild(rl);
  var ln=document.createElement("span"); ln.className="npc296-line";
  ln.textContent=n.lines[0];
  main.appendChild(nm); main.appendChild(ln);
  var hint=document.createElement("span");
  hint.className="npc296-hint"; hint.textContent="タップで話す";
  b.appendChild(face); b.appendChild(main); b.appendChild(hint);
  var idx=0;
  b.addEventListener("click",function(){
    idx=(idx+1)%n.lines.length;
    ln.textContent=n.lines[idx];
    try{ AudioSys.init(); AudioSys.se("click"); }catch(e){}
  });
  b._npcSetLine=function(i){
    idx=((i%n.lines.length)+n.lines.length)%n.lines.length;
    /* 同じ文の再代入でもMutationObserverが発火し続けるため、変化時だけ書く */
    if(ln.textContent!==n.lines[idx]) ln.textContent=n.lines[idx];
  };
  return b;
}
function place(id,anchorId,after){
  if($("npc296-"+id)) return;
  var a=$(anchorId); if(!a||!a.parentNode) return;
  var c=card(byId[id]);
  if(after===false) a.parentNode.insertBefore(c,a);
  else a.parentNode.insertBefore(c,a.nextSibling);
}
function placeIn(id,parentId){
  if($("npc296-"+id)) return;
  var p=$(parentId); if(!p) return;
  p.appendChild(card(byId[id]));
}
/* 枠内オーバーレイが主操作の画面（下パネルは display:none）では、
   オーバーレイ本文の先頭へ入れる。オーバーレイは画面遷移のたび
   作り直されるので、無ければその都度入れ直す。 */
var OVERLAY_NPC={
  "scr-shop":"yorunosuke",       /* あやしいおじさん */
  "scr-workshop":"gear",         /* 修理工 */
  "scr-prophecy":"madam",        /* 占い師・半券売り */
  "scr-cup":"judge",             /* 審判 */
  "scr-score":"shiori",          /* 記録係 */
  "scr-hometime":"moca"          /* カフェ店主 */
};
function injectOverlay(){
  var scr=document.body?document.body.dataset.screen:"";
  var id=OVERLAY_NPC[scr];
  if(!id||$("npc296-"+id)) return;
  var ov=$("stage-overlay"); if(!ov) return;
  var body=ov.querySelector(".ov-body");
  var c=card(byId[id]);
  if(body) body.insertBefore(c,body.firstChild);
  else{
    var head=ov.querySelector(".ov-head");
    if(head&&head.parentNode===ov) ov.insertBefore(c,head.nextSibling);
    else ov.insertBefore(c,ov.firstChild);
  }
}
function inject(){
  place("poporu","home277-quick");
  /* 結果: 主操作は枠内オーバーレイ（下パネル#scr-resultは隠れる）なので、
     実況→解説の順にオーバーレイ本文の先頭へ入れる。オーバーレイは
     遷移のたび作り直されるので、無ければその都度入れ直す */
  if(document.body&&document.body.dataset.screen==="scr-result"
     &&!$("npc296-rin")){
    var ov=$("stage-overlay");
    if(ov){
      /* 結果オーバーレイには.ov-bodyが無い場合があるため、
         その時は見出しの直後へ入れる */
      var body=ov.querySelector(".ov-body");
      var th=card(byId.theory), rn=card(byId.rin);
      if(body){
        body.insertBefore(th,body.firstChild);
        body.insertBefore(rn,body.firstChild);
      }else{
        var head=ov.querySelector(".ov-head");
        var ref=head&&head.parentNode===ov?head.nextSibling:ov.firstChild;
        ov.insertBefore(th,ref);
        ov.insertBefore(rn,th);
      }
    }
  }
  injectOverlay();
  /* ストーリー: セリフボックスの直後（主人アオイ） */
  place("aoi","story-textbox");
  /* 遊び方シート: 開くたび作り直される。最初の説明の直後へ入れる */
  var sheet=document.querySelector(".sheet277");
  if(sheet){
    var ttl=sheet.querySelector(".sheet277-title");
    if(ttl&&ttl.textContent==="遊び方"){
      var body=sheet.children[1];
      if(body&&!$("npc296-nemu"))
        body.insertBefore(card(byId.nemu),body.children[1]||null);
      if(body&&!$("npc296-hakase"))
        body.insertBefore(card(byId.hakase),$("npc296-nemu"));
    }
  }
}
/* 結果画面では勝敗で実況・解説の最初のセリフを変える */
var lastResultKey=null;
function refreshResult(){
  if(!document.body||document.body.dataset.screen!=="scr-result"){
    lastResultKey=null; return;
  }
  var t=($("result-title")||{}).textContent||"";
  /* 同じ結果画面では最初の1回だけ勝敗セリフに合わせる。
     毎回上書きするとタップで送ったセリフがすぐ戻ってしまう */
  if(t===lastResultKey) return;
  lastResultKey=t;
  var win=/勝|勝利|WIN/i.test(t), lose=/敗|負|LOSE/i.test(t);
  var rn=$("npc296-rin"), th=$("npc296-theory");
  if(rn&&rn._npcSetLine) rn._npcSetLine(win?0:(lose?2:1));
  if(th&&th._npcSetLine) th._npcSetLine(win?0:(lose?3:1));
}
function boot(){
  inject();
  var mo=new MutationObserver(function(){
    /* 戦闘中はDOM変化が多いので何もしない（NPCは戦闘画面に出ない） */
    var scr=document.body?document.body.dataset.screen:"";
    if(scr==="scr-battle"||scr==="scr-versus") return;
    inject(); refreshResult(); });
  mo.observe(document.body,{childList:true,subtree:true,
    attributes:true,attributeFilter:["data-screen"]});
  refreshResult();
}
if(document.readyState==="loading")
  document.addEventListener("DOMContentLoaded",boot);
else boot();
/* 検証・一覧用（読み取り専用） */
window.NPC296=NPC.map(function(n){
  return {id:n.id,name:n.name,role:n.role,col:n.col,row:n.row,lines:n.lines.length};});
window.NPC296_SHEET=NPC_SHEET;
})();
