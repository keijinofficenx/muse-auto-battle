const MIME={webp:'image/webp',png:'image/png',mp3:'audio/mpeg',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',ogg:'audio/ogg',wav:'audio/wav'};
self.addEventListener('install',e=>{self.skipWaiting();});
self.addEventListener('activate',e=>{e.waitUntil(self.clients.claim());});
self.addEventListener('fetch',e=>{
  const url=new URL(e.request.url);
  if(url.origin!==self.location.origin) return;
  const m=url.pathname.match(/\.(webp|png|mp3|jpg|jpeg|gif|ogg|wav)$/i);
  if(!m) return;
  e.respondWith((async()=>{
    const res=await fetch(url.pathname+'.b64');
    if(!res.ok) return res;
    const b64=(await res.text()).replace(/\s+/g,'');
    const bin=atob(b64);
    const bytes=new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++) bytes[i]=bin.charCodeAt(i);
    const type=MIME[m[1].toLowerCase()]||'application/octet-stream';
    const range=e.request.headers.get('range');
    if(range){
      const mm=/bytes=(\d+)-(\d*)/.exec(range);
      if(mm){
        const start=parseInt(mm[1],10);
        const end=mm[2]?Math.min(parseInt(mm[2],10),bytes.length-1):bytes.length-1;
        if(start<bytes.length&&end>=start){
          return new Response(bytes.slice(start,end+1),{status:206,headers:{'Content-Type':type,'Content-Range':`bytes ${start}-${end}/${bytes.length}`,'Accept-Ranges':'bytes','Content-Length':String(end-start+1)}});
        }
      }
    }
    return new Response(bytes,{status:200,headers:{'Content-Type':type,'Accept-Ranges':'bytes','Content-Length':String(bytes.length)}});
  })());
});
