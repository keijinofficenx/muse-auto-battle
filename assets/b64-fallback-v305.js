/* GitHub Pages公開用フォールバック(2026-12-21)
   公開一式では画像・音声を .b64 テキストで置き、通常は sw.js が
   元の拡張子のリクエストを横取りして復元する。ただし環境によっては
   Service Worker が効かず(登録できない/iframeを制御しない等)、
   画像が全部404になって試合が始められないことがあった。
   その場合に備え、画像・音声の取得が失敗したら .b64 を直接取って
   このページ側で復元する。SWが効いている環境では通常経路のまま。 */
(function(){
  "use strict";
  var MIME={webp:"image/webp",png:"image/png",mp3:"audio/mpeg",
    jpg:"image/jpeg",jpeg:"image/jpeg",gif:"image/gif",
    ogg:"audio/ogg",wav:"audio/wav"};
  var EXT=/\.(webp|png|mp3|jpg|jpeg|gif|ogg|wav)(\?.*)?$/i;
  var cache={};
  function extOf(url){
    var m=EXT.exec(String(url||"").split("#")[0]);
    return m?m[1].toLowerCase():null;
  }
  function b64Url(url){
    var s=String(url), q=s.indexOf("?");
    return q>=0 ? s.slice(0,q)+".b64"+s.slice(q) : s+".b64";
  }
  function decode(text,type){
    var bin=atob(String(text).replace(/\s+/g,""));
    var bytes=new Uint8Array(bin.length);
    for(var i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i);
    return new Blob([bytes],{type:type||"application/octet-stream"});
  }
  var origFetch=window.fetch?window.fetch.bind(window):null;
  function fetchB64Blob(url){
    var key=String(url);
    if(cache[key]) return cache[key];
    var p=origFetch(b64Url(url)).then(function(res){
      if(!res.ok) throw new Error("http "+res.status+" "+b64Url(url));
      return res.text();
    }).then(function(text){
      return decode(text,MIME[extOf(url)]);
    });
    cache[key]=p;
    p.catch(function(){ delete cache[key]; });
    return p;
  }
  window.__b64BlobUrl=function(url){
    return fetchB64Blob(url).then(function(blob){
      return URL.createObjectURL(blob);
    });
  };
  if(origFetch){
    window.fetch=function(input,init){
      var url=(typeof input==="string")?input:(input&&input.url);
      if(!url||!extOf(url)||/\.b64(\?.*)?$/i.test(url))
        return origFetch(input,init);
      return origFetch(input,init).then(function(res){
        if(res.ok) return res;
        return fetchB64Blob(url).then(function(blob){
          return new Response(blob,{status:200,headers:{
            "Content-Type":blob.type,
            "Content-Length":String(blob.size)}});
        });
      },function(err){
        return fetchB64Blob(url).then(function(blob){
          return new Response(blob,{status:200,headers:{
            "Content-Type":blob.type,
            "Content-Length":String(blob.size)}});
        },function(){ throw err; });
      });
    };
  }
  function fixElement(el){
    if(!el||el.__b64Retried) return;
    var src=el.currentSrc||el.src||"";
    if(!src||!extOf(src)||/^(blob:|data:)/.test(src)) return;
    el.__b64Retried=true;
    window.__b64BlobUrl(src).then(function(u){
      el.src=u;
      if(el.tagName==="AUDIO"||el.tagName==="VIDEO"){
        try{ el.load(); }catch(e){}
      }
    }).catch(function(){});
  }
  document.addEventListener("error",function(e){
    var t=e.target;
    if(t&&(t.tagName==="IMG"||t.tagName==="AUDIO"||t.tagName==="VIDEO"))
      fixElement(t);
  },true);
  /* DOMに入っていない Image / Audio (ストーリー顔・ミニゲーム音等) */
  var OrigImage=window.Image;
  if(OrigImage){
    var PatchedImage=function(w,h){
      var img=(w!==undefined)?new OrigImage(w,h):new OrigImage();
      img.addEventListener("error",function(){ fixElement(img); });
      return img;
    };
    PatchedImage.prototype=OrigImage.prototype;
    window.Image=PatchedImage;
  }
  var OrigAudio=window.Audio;
  if(OrigAudio){
    var PatchedAudio=function(src){
      var a=src?new OrigAudio(src):new OrigAudio();
      a.addEventListener("error",function(){ fixElement(a); },true);
      return a;
    };
    PatchedAudio.prototype=OrigAudio.prototype;
    window.Audio=PatchedAudio;
  }
  /* CSS背景(NPCポートレート・ミニゲーム背景)はerrorが取れないので、
     読み込み可否をImageで確かめ、ダメならblob URLで上書きする */
  var CSS_BG=[
    ["assets/npc-portraits-v305.webp",".npc296-face"],
    ["assets/mini-dither.png","#mg-app .mg-dither"],
    ["assets/mini-arena-bg-wide.png",
     "#mg-app #mg-vs,#mg-app #mg-arena,#mg-app #mg-scr-result"]
  ];
  function fixCssBackgrounds(){
    CSS_BG.forEach(function(pair){
      var probe=new OrigImage();
      probe.onload=function(){};
      probe.onerror=function(){
        window.__b64BlobUrl(pair[0]).then(function(u){
          var st=document.createElement("style");
          st.textContent=pair[1]+"{background-image:url("+u+")!important}";
          document.head.appendChild(st);
        }).catch(function(){});
      };
      probe.src=pair[0];
    });
  }
  if(document.head) fixCssBackgrounds();
  else document.addEventListener("DOMContentLoaded",fixCssBackgrounds);
})();
