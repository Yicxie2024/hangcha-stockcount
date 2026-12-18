/* Local OCR for printed ERP and Part No. labels. */
'use strict';

const stockCodeIndexes = new WeakMap();
const stockCodeLabel = /^(ERP(?:[ .-]*(?:NO\.?|NUMBER))?|PART[ .-]*NO\.?)(?=\s|[:#]|$)\s*[:#]?\s*(.*)$/;

function stockCodeIndex(catalog) {
  if (stockCodeIndexes.has(catalog)) return stockCodeIndexes.get(catalog);
  const index = {erp:new Map(), partNo:new Map(), either:new Map()};
  for (const row of catalog) {
    const erp = catalogSearchText(row.erp);
    const partNo = catalogSearchText(row.partNo);
    const identity = JSON.stringify([erp,partNo]);
    for (const [field,code] of [['erp',erp],['partNo',partNo]]) {
      if (!code) continue;
      for (const byCode of [index[field],index.either]) {
        if (!byCode.has(code)) byCode.set(code,new Map());
        byCode.get(code).set(identity,row);
      }
    }
  }
  stockCodeIndexes.set(catalog,index);
  return index;
}

function matchStockCode(text,catalog) {
  const lines = String(text || '').split(/\r?\n/).map(catalogSearchText).filter(Boolean);
  if (!lines.length) return {status:'empty'};
  const index = stockCodeIndex(catalog);
  const labelled = [];
  const unlabelled = [];
  for (let i=0;i<lines.length;i++) {
    const label = lines[i].match(stockCodeLabel);
    if (!label) {
      unlabelled.push(lines[i]);
      continue;
    }
    const field = label[1].startsWith('ERP') ? 'erp' : 'partNo';
    const code = label[2] || (lines[i+1] && !stockCodeLabel.test(lines[i+1]) ? lines[++i] : '');
    labelled.push({field,code});
  }
  if (!labelled.length && lines.length !== 1) return {status:'multipleLines'};
  const evidence = labelled.length
    ? [...labelled,...unlabelled.filter(code=>index.either.has(code)).map(code=>({field:'either',code}))]
    : [{field:'either',code:lines[0]}];
  if (evidence.some(({field,code})=>!code || !index[field].has(code))) return {status:'unknown'};
  const hits = evidence.map(({field,code})=>index[field].get(code));
  if (hits.some(hit=>hit.size !== 1)) return {status:'ambiguous'};
  const [identity,row] = hits[0].entries().next().value;
  if (hits.some(hit=>!hit.has(identity))) return {status:'conflict'};
  return {status:'matched',row};
}

let stockOcrLibrary;
function loadStockOcrLibrary(base) {
  if (!stockOcrLibrary) {
    stockOcrLibrary = new Promise((resolve,reject)=>{
      const script = document.createElement('script');
      script.src = new URL('tesseract.min.js',base).href;
      script.onload = ()=>globalThis.Tesseract ? resolve(globalThis.Tesseract) : reject(Error('OCR library missing'));
      script.onerror = ()=>{script.remove();reject(Error('OCR library unavailable'))};
      document.head.append(script);
    }).catch(error=>{stockOcrLibrary=undefined;throw error});
  }
  return stockOcrLibrary;
}

function initStockCodeScanner(getCatalog,onConfirm) {
  const dialog = document.getElementById('stockCodeScanner');
  const find = id=>dialog.querySelector('#'+id);
  const live = find('stockCodeLive'), video = find('stockCodeVideo'), guide = find('stockCodeGuide');
  const image = find('stockCodeImage'), fileInput = find('stockCodeFile');
  const status = find('stockCodeStatus'), reading = find('stockCodeReading'), match = find('stockCodeMatch');
  const confirm = find('stockCodeConfirm'), camera = find('stockCodeCamera'), capture = find('stockCodeCapture');
  const vendor = new URL('vendor/ocr/',document.baseURI);
  let stream, worker, photoUrl, matchedCatalog;
  let matchRow = null;
  let generation = 0;
  const current = turn=>dialog.open && turn===generation;
  const messages = {
    empty:'没读到编号，请靠近标签再拍一次。',
    multipleLines:'请对准一行 ERP 或 Part No. 再拍一次。',
    unknown:'当前参考基准里没有这个完整编号，请检查标签后重拍。',
    ambiguous:'这个编号对应多个候选，请核对标签。',
    conflict:'读出的编号对应不同零件，请分别扫描核对。',
  };

  function stopCamera() {
    stream?.getTracks().forEach(track=>track.stop());
    stream = undefined;
    video.srcObject = null;
    live.hidden = capture.hidden = true;
  }

  function clearAttempt() {
    generation++;
    stopCamera();
    if (worker) void worker.terminate().catch(()=>{});
    worker = undefined;
    if (photoUrl) URL.revokeObjectURL(photoUrl);
    photoUrl = undefined;
    image.removeAttribute('src');
    image.hidden = true;
    reading.hidden = match.hidden = true;
    reading.textContent = match.textContent = '';
    confirm.disabled = true;
    matchRow = matchedCatalog = null;
    return generation;
  }

  async function startCamera() {
    const turn = clearAttempt();
    if (!navigator.mediaDevices?.getUserMedia) {
      status.textContent = '此浏览器无法直接打开相机，可以选择一张标签照片。';
      return;
    }
    status.textContent = '正在打开相机…';
    try {
      const opened = await navigator.mediaDevices.getUserMedia({
        audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}},
      });
      if (!current(turn) || document.hidden) {
        opened.getTracks().forEach(track=>track.stop());
        return;
      }
      stream = opened;
      video.srcObject = stream;
      live.hidden = false;
      await video.play();
      if (!current(turn) || !stream) return;
      capture.hidden = false;
      status.textContent = '将一行 ERP 或 Part No. 对准框内，再按拍照识别。';
    } catch (error) {
      if (!current(turn)) return;
      stopCamera();
      status.textContent = error.name==='NotAllowedError'
        ? '相机权限未开启，可以选择标签照片。' : '无法打开相机，可以重试或选择标签照片。';
    }
  }

  function labelCanvas(source,x,y,width,height) {
    const scale = Math.min(1,1600/Math.max(width,height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1,Math.round(width*scale));
    canvas.height = Math.max(1,Math.round(height*scale));
    const context = canvas.getContext('2d',{alpha:false});
    context.fillStyle = '#fff';
    context.fillRect(0,0,canvas.width,canvas.height);
    context.drawImage(source,x,y,width,height,0,0,canvas.width,canvas.height);
    return canvas;
  }

  async function recognize(canvas,turn) {
    status.textContent = '正在准备离线识别…';
    let activeWorker;
    try {
      const blob = await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if (!current(turn)) return;
      if (!blob) throw Error('Could not read label image');
      photoUrl = URL.createObjectURL(blob);
      image.src = photoUrl;
      image.hidden = false;
      const tess = await loadStockOcrLibrary(vendor);
      if (!current(turn)) return;
      activeWorker = await new Promise((resolve,reject)=>{
        tess.createWorker('eng',1,{
          workerPath:new URL('worker.min.js',vendor).href,
          corePath:new URL('tesseract-core-lstm.wasm.js',vendor).href,
          langPath:vendor.href.replace(/\/$/,''),
          workerBlobURL:false,cacheMethod:'none',errorHandler:reject,
        }).then(resolve,reject);
      });
      if (!current(turn)) {
        await activeWorker.terminate();
        return;
      }
      worker = activeWorker;
      await activeWorker.setParameters({tessedit_pageseg_mode:tess.PSM.SINGLE_BLOCK});
      if (!current(turn)) return;
      status.textContent = '正在识别编号…';
      const {data} = await activeWorker.recognize(blob);
      if (!current(turn)) return;
      const text = data.text.trim();
      reading.hidden = !text;
      reading.textContent = text ? '读到的编号\n'+text : '';
      const catalog = getCatalog();
      const result = matchStockCode(text,catalog);
      if (result.status !== 'matched') {
        status.textContent = messages[result.status];
        return;
      }
      matchRow = result.row;
      matchedCatalog = catalog;
      match.textContent = [matchRow.name,matchRow.erp && 'ERP '+matchRow.erp,
                           matchRow.partNo && 'Part No. '+matchRow.partNo].filter(Boolean).join('\n');
      match.hidden = false;
      status.textContent = '已找到唯一零件，请对照照片核对编号。';
      confirm.disabled = false;
    } catch (error) {
      if (current(turn)) status.textContent = '识别未完成。可以重拍，或联网加载识别资源后重试。';
    } finally {
      if (activeWorker && worker===activeWorker) {
        worker = undefined;
        await activeWorker.terminate().catch(()=>{});
      }
    }
  }

  capture.onclick = ()=>{
    if (!video.videoWidth || !video.videoHeight) return;
    const frame = guide.getBoundingClientRect(), shown = video.getBoundingClientRect();
    // The preview uses object-fit: cover. Map the visible guide to the camera frame.
    const scale = Math.max(shown.width/video.videoWidth,shown.height/video.videoHeight);
    const left = (frame.left-shown.left+(video.videoWidth*scale-shown.width)/2)/scale;
    const top = (frame.top-shown.top+(video.videoHeight*scale-shown.height)/2)/scale;
    const canvas = labelCanvas(video,left,top,frame.width/scale,frame.height/scale);
    void recognize(canvas,clearAttempt());
  };
  fileInput.onchange = async ()=>{
    const selected = fileInput.files[0];
    fileInput.value = '';
    if (!selected) return;
    const turn = clearAttempt();
    const sourceUrl = URL.createObjectURL(selected);
    try {
      const source = new Image();
      source.src = sourceUrl;
      await source.decode();
      if (current(turn)) await recognize(labelCanvas(source,0,0,source.naturalWidth,source.naturalHeight),turn);
    } catch (error) {
      if (current(turn)) status.textContent = '无法读取这张照片，请选择清晰的标签照片重试。';
    } finally {
      URL.revokeObjectURL(sourceUrl);
    }
  };
  camera.onclick = ()=>void startCamera();
  confirm.onclick = ()=>{
    if (!matchRow || !dialog.open || confirm.disabled) return;
    if (getCatalog() !== matchedCatalog) {
      clearAttempt();
      status.textContent = '参考基准已更新，请重新扫描。';
      return;
    }
    const row = matchRow;
    clearAttempt();
    dialog.close();
    onConfirm(row);
  };
  dialog.addEventListener('close',()=>{if (!dialog.open) clearAttempt()});
  window.addEventListener('pagehide',()=>{
    if (dialog.open) {
      clearAttempt();
      dialog.close();
    }
  });
  document.addEventListener('visibilitychange',()=>{
    if (document.hidden && stream) {
      stopCamera();
      status.textContent = '相机已暂停，可以重新打开。';
    }
  });

  return ()=>{
    if (dialog.open) return;
    dialog.showModal();
    const hasCatalog = getCatalog().length>0;
    camera.disabled = fileInput.disabled = !hasCatalog;
    fileInput.parentElement.hidden = !hasCatalog;
    if (hasCatalog) void startCamera();
    else status.textContent = '请先在首页导入库存参考，再扫描零件编号。';
  };
}
