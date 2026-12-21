/* Local OCR for printed ERP and Part No. labels. */
'use strict';

const stockCodeIndexes = new WeakMap();
const stockCodeLabel = /^(ERP(?:[ .-]*(?:NO\.?|NUMBER))?|PART[ .-]*NO\.?)(?=\s|[:#]|$)\s*[:#]?\s*(.*)$/;
const stockCodeText = value=>catalogSearchText(value).replace(/[‐‑‒–—―]/g,'-');
const stockCodeWord = /[\p{L}\p{N}]+(?:[.．\/_＿／‐‑‒–—―－-]+[\p{L}\p{N}]+)*[.．]?/gu;

function stockCodeIndex(catalog) {
  if (stockCodeIndexes.has(catalog)) return stockCodeIndexes.get(catalog);
  const index = {erp:new Map(), partNo:new Map(), either:new Map()};
  for (const row of catalog) {
    const erp = catalogSearchText(row.erp);
    const partNo = catalogSearchText(row.partNo);
    const identity = JSON.stringify([erp,partNo]);
    for (const [field,code] of [['erp',stockCodeText(erp)],['partNo',stockCodeText(partNo)]]) {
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

function initStockCodeTextSelection(text,highlight,handles,onSelect) {
  const pane = text.parentElement;
  let firstTap, touchStart, touchRange, drag;
  let selected = '';

  function report(value) {
    const trimmed = value.trim();
    if (trimmed === selected) return;
    selected = trimmed;
    onSelect(selected);
  }

  function clearTouchRange() {
    touchRange = drag = undefined;
    highlight.replaceChildren();
    handles.forEach(handle=>{handle.hidden=true});
  }

  function nativeRange() {
    const selection = document.getSelection();
    const node = text.firstChild;
    if (!node || !selection?.rangeCount || selection.isCollapsed ||
        (!text.contains(selection.anchorNode) && !text.contains(selection.focusNode))) return;
    const range = selection.getRangeAt(0).cloneRange();
    if (!range.intersectsNode(node)) return;
    if (range.startContainer!==node) range.setStart(node,0);
    if (range.endContainer!==node) range.setEnd(node,node.length);
    if (!range.collapsed) return range;
  }

  function reset() {
    touchStart = firstTap = undefined;
    const selection = document.getSelection();
    if (text.contains(selection?.anchorNode) || text.contains(selection?.focusNode)) selection.removeAllRanges();
    clearTouchRange();
    report('');
  }

  function caretOffset(x,y) {
    const position = document.caretPositionFromPoint?.(x,y);
    if (position) return position.offsetNode===text.firstChild ? position.offset : undefined;
    const range = document.caretRangeFromPoint?.(x,y);
    if (range?.startContainer===text.firstChild) return range.startOffset;
  }

  function drawTouchRange(start,end) {
    const range = document.createRange();
    range.setStart(text.firstChild,start);
    range.setEnd(text.firstChild,end);
    const rects = [...range.getClientRects()].filter(rect=>rect.width>0);
    if (!rects.length) return;
    touchRange = range;
    const frame = pane.getBoundingClientRect();
    highlight.replaceChildren(...rects.map(rect=>{
      const box = document.createElement('span');
      Object.assign(box.style,{left:rect.left-frame.left+'px',top:rect.top-frame.top+'px',
                              width:rect.width+'px',height:rect.height+'px'});
      return box;
    }));
    handles.forEach((handle,index)=>{
      const rect = index===0 ? rects[0] : rects.at(-1);
      handle.style.left = (index===0 ? rect.left : rect.right)-frame.left+'px';
      handle.style.top = rect.bottom-frame.top+'px';
      handle.hidden = false;
    });
    report(range.toString());
  }

  document.addEventListener('selectionchange',()=>{
    if (!text.offsetWidth) return;
    const range = nativeRange();
    if (range) {
      clearTouchRange();
      report(range.toString());
    } else {
      const selection = document.getSelection();
      // The browser may dismiss the highlight when the user presses Confirm.
      // Keep that candidate until another selection starts in the transcript.
      if (selection && !selection.isCollapsed &&
          (text.contains(selection.anchorNode) || text.contains(selection.focusNode))) report('');
    }
  });

  text.addEventListener('pointerdown',event=>{
    report('');
    clearTouchRange();
    if (event.pointerType==='touch' && event.isPrimary) {
      touchStart = {x:event.clientX,y:event.clientY,time:event.timeStamp};
    }
  });

  // Some mobile browsers pan or do nothing on a double tap in static text.
  // Give them a text range with draggable endpoints if native selection is absent.
  text.addEventListener('pointerup',event=>{
    if (event.pointerType!=='touch' || !event.isPrimary || !touchStart) return;
    const tap = {x:event.clientX,y:event.clientY,time:event.timeStamp};
    const near = position=>Math.hypot(tap.x-position.x,tap.y-position.y)<24;
    const isTap = near(touchStart) && tap.time-touchStart.time<300;
    touchStart = undefined;
    const isDouble = isTap && firstTap && near(firstTap) && tap.time-firstTap.time<380;
    firstTap = isTap && !isDouble ? tap : undefined;
    if (!isDouble) return;
    const node = text.firstChild;
    requestAnimationFrame(()=>{
      if (text.firstChild!==node || !text.offsetWidth || nativeRange()) return;
      const offset = caretOffset(tap.x,tap.y);
      if (offset===undefined) return;
      const token = [...node.data.matchAll(stockCodeWord)].find(word=>
        offset>=word.index && offset<=word.index+word[0].length);
      if (token) drawTouchRange(token.index,token.index+token[0].length);
    });
  });
  text.addEventListener('pointercancel',()=>{touchStart=firstTap=undefined});

  handles.forEach((handle,index)=>{
    handle.addEventListener('pointerdown',event=>{
      if (!touchRange || !event.isPrimary || event.button!==0) return;
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const rects = [...touchRange.getClientRects()].filter(rect=>rect.width>0);
      const rect = index===0 ? rects[0] : rects.at(-1);
      drag = {id:event.pointerId,dx:(index===0 ? rect.left : rect.right)-event.clientX,
              dy:(rect.top+rect.bottom)/2-event.clientY};
    });
    handle.addEventListener('pointermove',event=>{
      if (drag?.id!==event.pointerId || !touchRange) return;
      const offset = caretOffset(event.clientX+drag.dx,event.clientY+drag.dy);
      if (offset===undefined) return;
      const {startOffset:start,endOffset:end} = touchRange;
      if (index===0 && offset<end) drawTouchRange(offset,end);
      if (index===1 && offset>start) drawTouchRange(start,offset);
    });
    handle.addEventListener('lostpointercapture',()=>{drag=undefined});
  });
  window.addEventListener('resize',()=>{
    if (touchRange) drawTouchRange(touchRange.startOffset,touchRange.endOffset);
  });

  return reset;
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

function initStockCodePhotoCrop(onRescan) {
  const dialog = document.getElementById('stockCodeCropDialog');
  const find = id=>dialog.querySelector('#'+id);
  const surface = find('stockCodeCropSurface'), frame = find('stockCodeCropFrame');
  const image = find('stockCodeCropImage'), outline = find('stockCodeSelection');
  const zoomIn = find('stockCodeZoomIn'), zoomOut = find('stockCodeZoomOut'), zoomLevel = find('stockCodeZoomLevel');
  const pan = find('stockCodePan'), hint = find('stockCodeCropHint'), rescan = find('stockCodeRescan');
  const clamp = (value,min,max)=>Math.min(max,Math.max(min,value));
  let photoSize, placement, area, drag, rescanTouch;
  let zoom = 1, centerX = .5, centerY = .5, panning = false;

  function layout() {
    if (!dialog.open || !photoSize) return;
    const viewportWidth = surface.clientWidth, viewportHeight = surface.clientHeight;
    if (!viewportWidth || !viewportHeight) return;
    const fit = Math.min(viewportWidth/photoSize.width,viewportHeight/photoSize.height);
    const width = photoSize.width*fit*zoom, height = photoSize.height*fit*zoom;
    const offset = (space,length,center)=>length<=space ? (space-length)/2
      : clamp(space/2-center*length,space-length,0);
    const left = offset(viewportWidth,width,centerX), top = offset(viewportHeight,height,centerY);
    centerX = (viewportWidth/2-left)/width;
    centerY = (viewportHeight/2-top)/height;
    placement = {width,height};
    Object.assign(frame.style,{width:width+'px',height:height+'px',transform:'translate('+left+'px,'+top+'px)'});
  }

  function drawArea() {
    outline.hidden = !area?.width || !area.height;
    if (!outline.hidden) {
      outline.style.left = area.x*100+'%';
      outline.style.top = area.y*100+'%';
      outline.style.width = area.width*100+'%';
      outline.style.height = area.height*100+'%';
    }
    rescan.disabled = Boolean(drag) || outline.hidden ||
      area.width*photoSize.width<8 || area.height*photoSize.height<8;
  }

  function setPanning(active) {
    panning = active;
    surface.toggleAttribute('data-panning',active);
    pan.setAttribute('aria-pressed',String(active));
    hint.textContent = active ? '拖动照片，再点「移动照片」继续框选。' : '拖出方框，圈住完整编号。';
  }

  function setZoom(level) {
    if (level>1 && zoom===1 && area) {
      centerX = area.x+area.width/2;
      centerY = area.y+area.height/2;
    }
    zoom = level;
    zoomLevel.value = zoom+'×';
    zoomOut.disabled = pan.disabled = zoom===1;
    zoomIn.disabled = zoom===4;
    if (zoom===1) setPanning(false);
    layout();
  }

  function pointInPhoto(event) {
    const rect = frame.getBoundingClientRect();
    return {x:(event.clientX-rect.left)/rect.width,y:(event.clientY-rect.top)/rect.height};
  }

  function move(event) {
    if (drag?.id!==event.pointerId) return;
    if (drag.pan) {
      centerX = drag.centerX-(event.clientX-drag.clientX)/placement.width;
      centerY = drag.centerY-(event.clientY-drag.clientY)/placement.height;
      layout();
      return;
    }
    const point = pointInPhoto(event);
    const x = clamp(point.x,0,1), y = clamp(point.y,0,1);
    area = {x:Math.min(drag.x,x),y:Math.min(drag.y,y),
            width:Math.abs(drag.x-x),height:Math.abs(drag.y-y)};
    drawArea();
  }

  surface.addEventListener('pointerdown',event=>{
    if (!event.isPrimary || event.button!==0 || !placement) return;
    const point = pointInPhoto(event);
    if (!panning && (point.x<0 || point.x>1 || point.y<0 || point.y>1)) return;
    surface.setPointerCapture(event.pointerId);
    drag = {id:event.pointerId,pan:panning,previous:area,...point,
            clientX:event.clientX,clientY:event.clientY,centerX,centerY};
    if (!panning) area = undefined;
    drawArea();
  });
  surface.addEventListener('pointermove',move);
  surface.addEventListener('pointerup',event=>{
    if (drag?.id!==event.pointerId) return;
    move(event);
    drag = undefined;
    drawArea();
  });
  surface.addEventListener('lostpointercapture',event=>{
    if (drag?.id!==event.pointerId) return;
    area = drag.previous;
    drag = undefined;
    drawArea();
  });
  new ResizeObserver(layout).observe(surface);
  zoomIn.onclick = ()=>setZoom(zoom+1);
  zoomOut.onclick = ()=>setZoom(zoom-1);
  pan.onclick = ()=>setPanning(!panning);
  function rescanArea() {
    if (!dialog.open || rescan.disabled || !area) return;
    const selected = area;
    dialog.close();
    onRescan(selected);
  }
  rescan.onclick = rescanArea;
  // Some touch browsers suppress the click immediately after a captured drag.
  rescan.addEventListener('touchstart',event=>{
    rescanTouch = event.touches.length===1 ? event.changedTouches[0] : undefined;
  },{passive:true});
  rescan.addEventListener('touchend',event=>{
    const start = rescanTouch, end = event.changedTouches[0];
    rescanTouch = undefined;
    if (!start || !end || start.identifier!==end.identifier ||
        Math.hypot(start.clientX-end.clientX,start.clientY-end.clientY)>10) return;
    event.preventDefault();
    rescanArea();
  },{passive:false});
  rescan.addEventListener('touchcancel',()=>{rescanTouch=undefined});
  dialog.addEventListener('close',()=>{
    if (dialog.open) return;
    image.removeAttribute('src');
    drag = area = photoSize = placement = rescanTouch = undefined;
  });

  return {
    open(source) {
      if (dialog.open || !source.naturalWidth) return;
      photoSize = {width:source.naturalWidth,height:source.naturalHeight};
      centerX = centerY = .5;
      drag = area = undefined;
      image.src = source.src;
      dialog.showModal();
      setZoom(1);
      drawArea();
    },
    close() {
      if (dialog.open) dialog.close();
    },
  };
}

function initStockCodeScanner(getCatalog,onConfirm) {
  const dialog = document.getElementById('stockCodeScanner');
  const find = id=>dialog.querySelector('#'+id);
  const live = find('stockCodeLive'), video = find('stockCodeVideo'), guide = find('stockCodeGuide');
  const image = find('stockCodeImage'), fileInput = find('stockCodeFile');
  const status = find('stockCodeStatus'), reading = find('stockCodeReading'), match = find('stockCodeMatch');
  const review = find('stockCodeReview'), lookup = find('stockCodeLookup');
  const transcript = find('stockCodeTranscript'), editReading = find('stockCodeEditReading');
  const transcriptPane = transcript.parentElement;
  const photo = find('stockCodePhoto'), crop = find('stockCodeCrop');
  const confirm = find('stockCodeConfirm'), camera = find('stockCodeCamera'), capture = find('stockCodeCapture');
  const vendor = new URL('vendor/ocr/',document.baseURI);
  let stream, worker, photoUrl, matchedCatalog;
  let selectionForClick;
  let matchRow = null, reviewedText = '';
  let generation = 0;
  const current = turn=>dialog.open && turn===generation;
  const photoCrop = initStockCodePhotoCrop(area=>{
    const width = image.naturalWidth, height = image.naturalHeight;
    const canvas = labelCanvas(image,area.x*width,area.y*height,area.width*width,area.height*height);
    void recognize(canvas,clearAttempt(true),{preview:null,singleLine:true});
  });
  const resetSelection = initStockCodeTextSelection(
    transcript,find('stockCodeTextHighlight'),[find('stockCodeTextStart'),find('stockCodeTextEnd')],
    selected=>{
      if (!dialog.open || review.hidden || editReading.open) return;
      if (selected) matchChosen(selected);
      else {
        clearMatch();
        status.textContent = '';
      }
    },
  );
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
    match.hidden = true;
    match.textContent = '';
    confirm.disabled = true;
    matchRow = matchedCatalog = null;
    reviewedText = '';
  }

  function showPhoto(url) {
    photoUrl = url;
    image.src = url;
    photo.hidden = false;
  }

  function clearAttempt(keepPhoto=false) {
    generation++;
    stopCamera();
    if (worker) void worker.terminate().catch(()=>{});
    worker = undefined;
    photoCrop.close();
    if (!keepPhoto) {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
      photoUrl = undefined;
      image.removeAttribute('src');
      photo.hidden = true;
    }
    review.hidden = true;
    resetSelection();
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
    transcript.textContent = text;
    transcriptPane.hidden = !text;
    reading.value = text;
    reading.setSelectionRange(0,0);
    review.hidden = false;
    editReading.open = false;
    status.textContent = text ? '' : '未读到文字。可框选照片重读，或更正编号。';
  }

  async function recognize(canvas,turn,{preview=canvas,singleLine=false}={}) {
    status.textContent = '正在准备离线识别…';
    let activeWorker;
    try {
      const blob = await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if (!current(turn)) return;
      if (!blob) throw Error('Could not read label image');
      if (preview) {
        const previewBlob = preview===canvas ? blob : await new Promise(resolve=>preview.toBlob(resolve,'image/png'));
        if (!current(turn)) return;
        if (!previewBlob) throw Error('Could not read label image');
        showPhoto(URL.createObjectURL(previewBlob));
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
      await activeWorker.setParameters({tessedit_pageseg_mode:singleLine ? tess.PSM.SINGLE_LINE : tess.PSM.SINGLE_BLOCK});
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
    void recognize(canvas,clearAttempt(),{preview:fullPhoto});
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
      if (!current(turn)) return;
      const canvas = labelCanvas(source,0,0,source.naturalWidth,source.naturalHeight);
      showPhoto(sourceUrl);
      await recognize(canvas,turn,{preview:null});
    } catch (error) {
      if (current(turn)) status.textContent = '无法读取这张照片，请选择清晰的标签照片重试。';
    } finally {
      if (photoUrl!==sourceUrl) URL.revokeObjectURL(sourceUrl);
    }
  };
  function chosenText() {
    const selected = reading.value.slice(reading.selectionStart,reading.selectionEnd).trim();
    return selected || reading.value.trim();
  }
  editReading.addEventListener('toggle',()=>{
    if (review.hidden) return;
    transcriptPane.hidden = editReading.open || !transcript.textContent;
    if (editReading.open) {
      resetSelection();
      clearMatch();
      status.textContent = '';
    }
  });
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
    matchChosen(selected);
  };
  function matchChosen(selected) {
    clearMatch();
    const catalog = getCatalog();
    const result = /[\r\n]/.test(selected) ? {status:'multipleLines'} : matchStockCode(selected,catalog);
    if (result.status !== 'matched') {
      status.textContent = messages[result.status];
      return;
    }
    matchRow = result.row;
    matchedCatalog = catalog;
    reviewedText = reading.value;
    match.textContent = ['所选编号 '+selected,matchRow.name,matchRow.erp && 'ERP '+matchRow.erp,
                         matchRow.partNo && 'Part No. '+matchRow.partNo].filter(Boolean).join('\n');
    match.hidden = false;
    status.textContent = '';
    confirm.disabled = false;
  }

  crop.onclick = ()=>photoCrop.open(image);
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
