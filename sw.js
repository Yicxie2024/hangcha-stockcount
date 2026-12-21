const CACHE='hangcha-stockcount-v0.4.25';
const STATIC=['./','./index.html','./styles.css?v=0.4.25','./app.js','./app.js?v=0.4.25','./count-progress.js?v=0.4.25','./location-lookup.js?v=0.4.25','./wheel-picker.js?v=0.4.25','./stockcode-ocr.js?v=0.4.25','./manifest.webmanifest','./icon.svg'];
const OCR_CACHE='stockcount-ocr-engine-7.0.0';
const OCR_ASSETS=new Set(['tesseract.min.js','worker.min.js','tesseract-core-lstm.wasm.js','eng.traineddata.gz']
  .map(name=>new URL('vendor/ocr/'+name,self.registration.scope).pathname));
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(STATIC)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(Promise.all([caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('hangcha-stockcount-')&&k!==CACHE).map(k=>caches.delete(k)))),self.clients.claim()])));
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET')return;
  const url=new URL(e.request.url);
  if(url.origin!==self.location.origin||!url.pathname.startsWith(new URL(self.registration.scope).pathname))return;
  if(OCR_ASSETS.has(url.pathname)){
    e.respondWith((async()=>{
      const cache=await caches.open(OCR_CACHE).catch(()=>null);
      const cached=await cache?.match(e.request);
      if(cached)return cached;
      const response=await fetch(e.request);
      if(response.ok&&cache)await cache.put(e.request,response.clone()).catch(()=>{});
      return response;
    })());
    return;
  }
  if(e.request.mode==='navigate'){
    e.respondWith(fetch(e.request).then(response=>{
      if(response.ok){const copy=response.clone();caches.open(CACHE).then(c=>c.put(e.request,copy)).catch(()=>{});}return response;
    }).catch(()=>caches.match(e.request).then(hit=>hit||caches.match('./index.html'))));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit=>hit||fetch(e.request)));
});
