/* Local OCR for printed ERP and Part No. labels. */
'use strict';

const stockCodeIndexes = new WeakMap();
const stockCodeLabel = /^(ERP(?:[ .-]*(?:NO\.?|NUMBER))?|PART[ .-]*NO\.?)(?=\s|[:#]|$)\s*[:#]?\s*(.*)$/;
const stockCodeText = value=>catalogSearchText(value).replace(/[‐‑‒–—―]/g,'-');
const stockCodeMetadata = /^(?:[^A-Z0-9]*)(?:(?:(?:YOUR|CUSTOMER)\s+)?ORDER\s+(?:NO\.?|NUMBER)|ORDERED\s+BY|LOKATIES|LOCATIONS?|SHIPPING\s+COST)\b/;
const stockCodeWord = /[\p{L}\p{N}]+(?:[.．\/_＿／‐‑‒–—―－-]+[\p{L}\p{N}]+)*[.．]?/gu;

function stockCodeIndex(catalog) {
  if (stockCodeIndexes.has(catalog)) return stockCodeIndexes.get(catalog);
  const index = {erp:new Map(), partNo:new Map(), either:new Map(), maxWords:1};
  for (const row of catalog) {
    const erp = catalogSearchText(row.erp);
    const partNo = catalogSearchText(row.partNo);
    const identity = JSON.stringify([erp,partNo]);
    for (const [field,code] of [['erp',stockCodeText(erp)],['partNo',stockCodeText(partNo)]]) {
      if (!code) continue;
      index.maxWords = Math.max(index.maxWords,code.split(/\s+/).length);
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
  const lines = String(text || '').split(/\r?\n/).map(stockCodeText).filter(Boolean);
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

function stockCodeFragments(line,catalog) {
  if (stockCodeMetadata.test(stockCodeText(line))) return [{text:line}];
  const index = stockCodeIndex(catalog);
  const label = stockCodeText(line).match(stockCodeLabel);
  const field = label ? (label[1].startsWith('ERP') ? 'erp' : 'partNo') : 'either';
  const tokens = [...line.matchAll(stockCodeWord)];
  const fragments = [];
  let offset = 0;
  for (let i=0;i<tokens.length;i++) {
    const start = tokens[i].index;
    let end = start+tokens[i][0].length;
    let used = i;
    let found = index[field].has(stockCodeText(tokens[i][0]));
    for (let j=i+1;j<tokens.length&&j-i<index.maxWords;j++) {
      const prevEnd = tokens[j-1].index+tokens[j-1][0].length;
      if (!/^\s+$/.test(line.slice(prevEnd,tokens[j].index))) break;
      const nextEnd = tokens[j].index+tokens[j][0].length;
      if (index[field].has(stockCodeText(line.slice(start,nextEnd)))) {
        end = nextEnd;
        used = j;
        found = true;
      }
    }
    const code = line.slice(start,end);
    const normalized = stockCodeText(code);
    // Keep counters on multi-word lines as text. Unknown code-shaped tokens
    // can still be selected so the user sees the exact lookup result.
    const counter = /^\d{1,3}$/.test(normalized)&&tokens.length>1&&!label;
    if (!found && !(normalized.length>=5 && /\d/.test(normalized))) continue;
    if (counter) continue;
    if (offset<start) fragments.push({text:line.slice(offset,start)});
    fragments.push({text:code,selected:(field==='either'?'':field==='erp'?'ERP: ':'PART NO: ')+code});
    offset = end;
    i = used;
  }
  if (offset<line.length) fragments.push({text:line.slice(offset)});
  return fragments;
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
  const review = find('stockCodeReview'), lookup = find('stockCodeLookup');
  const transcript = find('stockCodeTranscript'), editReading = find('stockCodeEditReading');
  const photo = find('stockCodePhoto'), outline = find('stockCodeSelection');
  const crop = find('stockCodeCrop'), rescan = find('stockCodeRescan');
  const confirm = find('stockCodeConfirm'), camera = find('stockCodeCamera'), capture = find('stockCodeCapture');
  const vendor = new URL('vendor/ocr/',document.baseURI);
  let stream, worker, photoUrl, matchedCatalog;
  let selectionForClick, activeToken;
  let matchRow = null, reviewedText = '', cropping = false, drag = null, area = null;
  let generation = 0;
  const current = turn=>dialog.open && turn===generation;
  const messages = {
    empty:'请选择或粘贴一条完整的 ERP 或 Part No.。',
    multipleLines:'请在识别文字中只选中一个完整编号。',
    unknown:'所选编号未在当前参考基准中收录。可以核对文字或重新框选照片。',
    ambiguous:'这个编号对应多个候选，请核对标签。',
    conflict:'读出的编号对应不同零件，请分别扫描核对。',
  };

  function stopCamera() {
    stream?.getTracks().forEach(track=>track.stop());
    stream = undefined;
    video.srcObject = null;
    live.hidden = capture.hidden = true;
  }

  function clearMatch() {
    activeToken?.setAttribute('aria-pressed','false');
    activeToken = undefined;
    match.hidden = true;
    match.textContent = '';
    confirm.disabled = true;
    matchRow = matchedCatalog = null;
    reviewedText = '';
  }

  function setCropping(active) {
    cropping = active;
    drag = area = null;
    photo.classList.toggle('stock-code-cropping',active);
    crop.textContent = active ? '取消框选' : '框选照片';
    outline.hidden = true;
    rescan.hidden = !active;
    rescan.disabled = true;
  }

  function clearAttempt(keepPhoto=false) {
    generation++;
    stopCamera();
    if (worker) void worker.terminate().catch(()=>{});
    worker = undefined;
    setCropping(false);
    if (!keepPhoto) {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      photoUrl = undefined;
      image.removeAttribute('src');
      photo.hidden = crop.hidden = true;
    }
    review.hidden = true;
    transcript.replaceChildren();
    editReading.open = false;
    reading.value = '';
    selectionForClick = undefined;
    clearMatch();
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

  function showReading(text) {
    let selectable = false, metadataContinues = false;
    transcript.replaceChildren();
    for (const line of text.split(/\r?\n/)) {
      const row = document.createElement('div');
      const normalized = stockCodeText(line);
      const fragments = metadataContinues&&!stockCodeLabel.test(normalized)
        ? [{text:line}] : stockCodeFragments(line,getCatalog());
      if (normalized) {
        const heading = normalized.match(stockCodeMetadata);
        metadataContinues = Boolean(heading && /^[:.\s]*$/.test(normalized.slice(heading[0].length)));
      }
      for (const fragment of fragments) {
        if (!fragment.selected) {
          row.append(document.createTextNode(fragment.text));
          continue;
        }
        selectable = true;
        const token = document.createElement('button');
        token.type = 'button';
        token.className = 'stock-code-token';
        token.textContent = fragment.text;
        token.setAttribute('aria-pressed','false');
        token.onclick = ()=>{if (activeToken!==token) matchChosen(fragment.selected,fragment.text,token)};
        row.append(token);
      }
      transcript.append(row);
    }
    transcript.hidden = !text;
    reading.value = text;
    reading.setSelectionRange(0,0);
    review.hidden = false;
    editReading.open = false;
    status.textContent = selectable ? '点选完整编号，再确认零件。'
      : '可框选照片重读，或更正编号。';
  }

  async function recognize(canvas,turn,fullPhoto=canvas) {
    status.textContent = '正在准备离线识别…';
    let activeWorker;
    try {
      const blob = await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if (!current(turn)) return;
      if (!blob) throw Error('Could not read label image');
      if (fullPhoto) {
        const preview = fullPhoto===canvas ? blob : await new Promise(resolve=>fullPhoto.toBlob(resolve,'image/png'));
        if (!current(turn)) return;
        if (!preview) throw Error('Could not read label image');
        photoUrl = URL.createObjectURL(preview);
        image.src = photoUrl;
        photo.hidden = crop.hidden = false;
      }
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
      await activeWorker.setParameters({tessedit_pageseg_mode:fullPhoto ? tess.PSM.SINGLE_BLOCK : tess.PSM.SINGLE_LINE});
      if (!current(turn)) return;
      status.textContent = '正在识别编号…';
      const {data} = await activeWorker.recognize(blob);
      if (!current(turn)) return;
      showReading(data.text.trim());
    } catch (error) {
      if (current(turn)) {
        showReading('');
        status.textContent = '识别未完成。可以粘贴编号，或联网加载识别资源后重试。';
      }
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
    const fullPhoto = labelCanvas(video,0,0,video.videoWidth,video.videoHeight);
    void recognize(canvas,clearAttempt(),fullPhoto);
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
  function chosenText() {
    const selected = reading.value.slice(reading.selectionStart,reading.selectionEnd).trim();
    return selected || reading.value.trim();
  }
  reading.addEventListener('pointerdown',()=>{
    if (matchRow) {
      clearMatch();
      status.textContent = '选中正确编号，再点「匹配基准」。';
    }
  });
  reading.addEventListener('input',()=>{
    clearMatch();
    status.textContent = '选中正确编号，再点「匹配基准」。';
  });
  lookup.onpointerdown = ()=>{selectionForClick=chosenText()};
  lookup.onclick = ()=>{
    const selected = selectionForClick ?? chosenText();
    selectionForClick = undefined;
    matchChosen(selected,selected);
  };
  function matchChosen(selected,display,token) {
    clearMatch();
    if (token) {
      activeToken = token;
      token.setAttribute('aria-pressed','true');
    }
    const catalog = getCatalog();
    const result = /[\r\n]/.test(selected) ? {status:'multipleLines'} : matchStockCode(selected,catalog);
    if (result.status !== 'matched') {
      status.textContent = messages[result.status];
      return;
    }
    matchRow = result.row;
    matchedCatalog = catalog;
    reviewedText = reading.value;
    match.textContent = ['所选编号 '+display,matchRow.name,matchRow.erp && 'ERP '+matchRow.erp,
                         matchRow.partNo && 'Part No. '+matchRow.partNo].filter(Boolean).join('\n');
    match.hidden = false;
    status.textContent = '找到唯一匹配，请核对后确认。';
    confirm.disabled = false;
  }

  function pointInPhoto(event) {
    const rect = image.getBoundingClientRect();
    const clamp = value=>Math.min(1,Math.max(0,value));
    return {x:clamp((event.clientX-rect.left)/rect.width),y:clamp((event.clientY-rect.top)/rect.height)};
  }
  function drawArea() {
    if (!area || !cropping) return;
    const parent = photo.getBoundingClientRect(), rect = image.getBoundingClientRect();
    outline.style.left = rect.left-parent.left+area.x*rect.width+'px';
    outline.style.top = rect.top-parent.top+area.y*rect.height+'px';
    outline.style.width = area.width*rect.width+'px';
    outline.style.height = area.height*rect.height+'px';
    outline.hidden = false;
    rescan.disabled = area.width*image.naturalWidth<8 || area.height*image.naturalHeight<8;
  }
  crop.onclick = ()=>{
    if (!image.complete || !image.naturalWidth) return;
    setCropping(!cropping);
    if (cropping) {
      clearMatch();
      status.textContent = '在照片上拖出包含完整编号的方框。';
    } else {
      status.textContent = '点选正确编号，再确认零件。';
    }
  };
  photo.addEventListener('pointerdown',event=>{
    if (!cropping || !event.isPrimary || event.button!==0) return;
    event.preventDefault();
    photo.setPointerCapture(event.pointerId);
    drag = {id:event.pointerId,...pointInPhoto(event)};
    area = null;
    outline.hidden = rescan.disabled = true;
  });
  function moveArea(event) {
    if (drag?.id!==event.pointerId) return;
    const point = pointInPhoto(event);
    area = {x:Math.min(drag.x,point.x),y:Math.min(drag.y,point.y),
            width:Math.abs(drag.x-point.x),height:Math.abs(drag.y-point.y)};
    drawArea();
  }
  photo.addEventListener('pointermove',moveArea);
  photo.addEventListener('pointerup',event=>{
    moveArea(event);
    drag = null;
  });
  photo.addEventListener('pointercancel',()=>{
    drag = area = null;
    outline.hidden = rescan.disabled = true;
  });
  window.addEventListener('resize',drawArea);
  rescan.onclick = ()=>{
    if (rescan.disabled || !area) return;
    const width = image.naturalWidth, height = image.naturalHeight;
    const canvas = labelCanvas(image,area.x*width,area.y*height,area.width*width,area.height*height);
    void recognize(canvas,clearAttempt(true),null);
  };
  camera.onclick = ()=>void startCamera();
  confirm.onclick = ()=>{
    if (!matchRow || !dialog.open || confirm.disabled || reading.value!==reviewedText) return;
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
