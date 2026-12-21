/* Hangcha StockCount Offline v0.4.25 */
'use strict';
const wheelMode=()=>typeof usesWheelPicker==='function'&&usesWheelPicker();
const DB_NAME='hangcha-stockcount-01'; let db;let catalog=[];let meta={};let records=[];
const STEPS=['floor','col','row','level','slot','partition','suffix','part','measure','qty','note'];
const TITLES=['选择物理楼层','选择列','选择货架号','选择高度','选择箱号','选择箱层','输入备注号','选择零件','尺寸 / 重量','实际数量','备注'];
const STAGE={floor:0,col:1,row:2,level:3,slot:4,partition:5,suffix:6,part:7,measure:8,qty:9,note:10};
const BOX_NUMBERS=['01','02','03','04','05','06','07'];
const FIELDS=['col','row','level','slot','partition','suffix'];
const empty=()=>({floor:0,col:'',row:'',level:'',slot:'',partition:'',suffix:'',partKey:'',erp:'',partNo:'',partName:'',noPartId:false,lengthCm:'',widthCm:'',heightCm:'',weightKg:'',qty:'',mode:'normal',originalLocation:'',note:''});
let form=empty(),step=0,lastLocation=null,editId=null,workingFloor=0;let shelves=[];let partSearch='', searchTimer=null;
let closePartSearchViewport=null;
let openStockCodeScanner=null;
let refreshAssignedProgress=()=>{};
function maxShelfRow(col){return col==='F'||col==='G'?8:col==='H'?13:14}
// Normal wizard state (form) is separate from a temporary, uncommitted node edit.
// An edit holds the original draft until the user explicitly confirms.
let tempEdit=null, focusBookmark=null, draftTimer=null, persistedDraft=null, savingRecord=false, maxStageReached=0;
let countStarted=false;
const NODE_GROUPS=[
 [{id:'floor',label:'楼层',fields:['floor'],stage:STAGE.floor},
  {id:'col',label:'列',fields:['col'],stage:STAGE.col},
  {id:'row',label:'货架号',fields:['row'],stage:STAGE.row},
  {id:'level',label:'高度',fields:['level'],stage:STAGE.level},
  {id:'slot',label:'箱号',fields:['slot'],stage:STAGE.slot},
  {id:'partition',label:'箱层',fields:['partition'],stage:STAGE.partition},
  {id:'suffix',label:'备注号',fields:['suffix'],stage:STAGE.suffix}],
 [{id:'part',label:'零件',fields:['partKey','erp','partNo','partName','noPartId'],stage:STAGE.part},
  {id:'dimensions',label:'尺寸',fields:['lengthCm','widthCm','heightCm'],stage:STAGE.measure},
  {id:'weight',label:'重量',fields:['weightKg'],stage:STAGE.measure},
  {id:'qty',label:'数量',fields:['qty'],stage:STAGE.qty},
  {id:'note',label:'备注',fields:['note'],stage:STAGE.note}]
];
const NODES=NODE_GROUPS.flat();
const nodeById=id=>NODES.find(x=>x.id===id);
function parseQuantity(v){const s=String(v??'').trim().replace(',','.');if(!/^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/.test(s))return NaN;const n=Number(s);return Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER?n:NaN}
function validQuantity(v){return Number.isFinite(parseQuantity(v))}
function clone(v){return JSON.parse(JSON.stringify(v))}
function savedDraft(){const x=tempEdit?{form:tempEdit.originalForm,step:tempEdit.originStep,partSearch:tempEdit.originalSearch}: {form,step,partSearch};return {version:2,form:clone(x.form),step:x.step,maxStageReached,partSearch:x.partSearch,editId,worker:$('worker')?.value.trim()||'',session:$('session')?.value.trim()||'',savedAt:new Date().toISOString()}}
async function persistDraft(){if(!db)return;try{{const d=savedDraft();await req('metadata','put',{key:'activeDraft',value:d});persistedDraft=d}}catch(e){console.warn('Draft persistence failed',e)}}
function scheduleDraftSave(){if(!db)return;clearTimeout(draftTimer);draftTimer=setTimeout(persistDraft,350)}
function hasPartId(x){return Boolean(String(x?.erp||'').trim()||String(x?.partNo||'').trim())}
function unidentified(x){return x?.noPartId===true&&!hasPartId(x)}
function hasUnfinishedInput(d){
 const x=d?.form||{};
 if(d?.editId||d?.partSearch||unidentified(x)||d?.step>=STAGE.part||
    ['erp','partNo','lengthCm','widthCm','heightCm','weightKg','qty','note'].some(k=>String(x[k]??'')!==''))return true;
 const detailed=FIELDS.slice(2).some(k=>Boolean(x[k]));
 if(!detailed||!wheelMode())return detailed;
 // A freshly prefilled location is available again when starting a new entry.
 const last=nextCountForm(lastLocation);
 return Number(x.floor)!==last.floor||FIELDS.some(k=>String(x[k]||'')!==last[k]);
}
function nodeText(n,x){switch(n.id){case 'floor':return validFloor(x.floor)?x.floor+'F':'—';case 'part':return x.partNo||x.erp||(unidentified(x)?'无编号':'—');case 'dimensions':return [x.lengthCm,x.widthCm,x.heightCm].some(Boolean)?[x.lengthCm,x.widthCm,x.heightCm].map(y=>y||'–').join('×'):'—';case 'weight':return x.weightKg?x.weightKg+'kg':'—';case 'qty':return x.qty===''?'—':String(x.qty);case 'note':return x.note?(x.note.length>7?x.note.slice(0,7)+'…':x.note):'—';default:return x[n.fields[0]]||'—'}}
function noteInputFocus(el){if(tempEdit||!el?.dataset?.draftField)return;let start=null,end=null;try{start=el.selectionStart;end=el.selectionEnd}catch(e){}focusBookmark={step,key:el.dataset.draftField,start,end,scrollY:window.scrollY,inputScrollTop:el.scrollTop||0}}
function restoreReturnPoint(bookmark){if(!bookmark)return;requestAnimationFrame(()=>{const el=[...document.querySelectorAll('#stepArea [data-draft-field]')].find(x=>x.dataset.draftField===bookmark.key);if(el&&bookmark.step===step){try{el.focus({preventScroll:true});if(bookmark.start!==null&&bookmark.end!==null)el.setSelectionRange(bookmark.start,bookmark.end);if(Number.isFinite(bookmark.inputScrollTop))el.scrollTop=bookmark.inputScrollTop}catch(e){}}if(Number.isFinite(bookmark.scrollY))window.scrollTo(0,bookmark.scrollY)})}
// Previously visited optional nodes can be revisited even when left blank.
// Future nodes stay unavailable, and a history record exposes all nodes.
function isFilledNode(node,x){
 if(node.id==='floor')return validFloor(x.floor);
 if(node.id==='part')return hasPartId(x)||unidentified(x);
 if(node.id==='dimensions')return ['lengthCm','widthCm','heightCm'].some(k=>String(x[k]??'').trim());
 return node.fields.some(k=>String(x[k]??'').trim()!=='');
}
function canEditNode(node,x,reach=maxStageReached){
 if(!node)return false;
 if(node.stage>reach&&!isFilledNode(node,x))return false;
 if(node.stage>=STAGE.row&&node.stage<=STAGE.suffix&&!x.col)return false;
 if(node.stage>=STAGE.level&&node.stage<=STAGE.suffix&&!validFloor(x.floor))return false;
 return true;
}
function originNodeId(stage,bookmark){
 if(stage===STAGE.measure&&bookmark?.key==='weightKg')return 'weight';
 if(stage===STAGE.measure)return 'dimensions';
 return (NODES.find(n=>n.stage===stage)||{}).id||null;
}
function hasPendingTempChange(){
 if(!tempEdit)return false;
 const node=nodeById(tempEdit.target);
 if(!node)return false;
 const changed=node.fields.some(k=>String(form[k]??'')!==String(tempEdit.originalForm[k]??''));
 return changed||(node.id==='part'&&partSearch!==tempEdit.originalSearch);
}
// Switching edit targets does not commit the old temporary value. Never nest an
// edit: retain one immutable original draft and one original return bookmark.
function switchTempEdit(id){
 if(!tempEdit){beginTempEdit(id);return}
 const node=nodeById(id);if(!node)return;
 if(id===tempEdit.originNode){exitTempEdit(false);return}
 if(id===tempEdit.target)return;
 if(!canEditNode(node,tempEdit.originalForm,tempEdit.originReach))return;
 const discarded=hasPendingTempChange();
 clearTimeout(searchTimer);
 form=clone(tempEdit.originalForm);
 partSearch=tempEdit.originalSearch;
 tempEdit.target=id;
 step=node.stage;
 renderStep();focusQuantityInput();scheduleDraftSave();
 if(discarded)showToast('未确认的修改已放弃');
}
function beginTempEdit(id){
 if(tempEdit)return;
 const node=nodeById(id);if(!node)return;
 if(!canEditNode(node,form)){showToast('此节点尚未到达');return}
 // A row needs a column, and the height selection requires a physical floor.
 if(node.stage>=STAGE.row&&node.stage<=STAGE.suffix&&!form.col){showToast('请先选择货架列');return}
 if(node.stage>=STAGE.level&&node.stage<=STAGE.suffix&&!validFloor(form.floor)){showToast('请先选择物理楼层');return}
 const bookmark=focusBookmark?.step===step?{...focusBookmark}:null;
 tempEdit={target:id,originStep:step,originNode:originNodeId(step,bookmark),originReach:maxStageReached,originalForm:clone(form),originalSearch:partSearch,bookmark,originScrollY:window.scrollY};
 form=clone(form);step=node.stage;renderStep();focusQuantityInput();
}
function checkLocation(x){
 if(x.floor&&!validFloor(x.floor))return '物理楼层必须是1F、2F或3F';
 if(x.col&&!/^[A-P]$/.test(String(x.col)))return '货架列必须是A–P';
 if(x.row){const n=Number(x.row),max=maxShelfRow(x.col);if(!x.col||!/^\d{2}$/.test(x.row)||n<1||n>max)return `${x.col||'该'}列的货架号无效（允许01–${pad2(max)}）`}
 if(x.level){const n=Number(x.level);if(!x.row)return '请先填写货架号，再设置高度';if(!validFloor(x.floor)||!/^\d{2}$/.test(x.level)||n<1||n>12||floorFromLevel(x.level)!==Number(x.floor))return `高度 ${x.level} 不属于当前 ${x.floor||'未选'}F`}
 if(x.slot){if(!x.level)return '请先填写高度，再设置箱号';if(!BOX_NUMBERS.includes(x.slot))return '箱号必须是01–07'}
 if(x.partition){if(!x.slot)return '请先填写箱号，再设置箱层';if(!['I','II','III'].includes(x.partition))return '箱层只允许 I、II、III'}
 if(x.suffix&&!x.partition)return '备注号前需要先选择箱层';
 return '';
}
function checkEditedValue(id,proposal){
 const locationError=checkLocation(proposal);if(locationError)return locationError;
 // Clearing the selected part is allowed in the draft; the final save still requires an identity.
 if(id==='dimensions'||id==='weight'){
  for(const k of (id==='weight'?['weightKg']:['lengthCm','widthCm','heightCm'])){
   const s=String(proposal[k]??'').trim();if(s&&!/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(s))return '尺寸/重量必须为数字，或留空';
   const n=measurementValue(s);if(s&&(!Number.isFinite(n)||n<=0||n>1000000))return '尺寸/重量必须大于0，或留空';
  }
 }
 if(id==='qty'&&String(proposal.qty)!==''&&!validQuantity(proposal.qty))return '请输入非负数量（支持小数）';
 return '';
}
// Full-record saving is separate from confirming a single node. A temporary
// node edit stays uncommitted until either "confirm node" or "save record".
function proposedSaveForm(){
 if(!tempEdit)return clone(form);
 const x=clone(tempEdit.originalForm), node=nodeById(tempEdit.target);
 if(node)for(const key of node.fields)x[key]=form[key];
 return x;
}
// Create a proposed whole-record state. Clearing an intermediate location node
// can only clear its descendants after explicit consent; cargo data is never
// part of that cascade. The unconfirmed edit buffer stays intact on cancel.
function resolvedTempProposal(confirmCascade){
 if(!tempEdit)return clone(form);
 const x=proposedSaveForm();
 const id=tempEdit.target,idx=FIELDS.indexOf(id);
 if(idx>=0&&String(tempEdit.originalForm[id]||'')&&String(x[id]||'')===''){
  const downstream=FIELDS.slice(idx+1).filter(k=>String(x[k]||'').trim());
  if(downstream.length){
   if(!confirmCascade)return x;
   const labels={row:'货架号',level:'高度',slot:'箱号',partition:'箱层',suffix:'备注号'};
   const text=downstream.map(k=>`${labels[k]||k} ${x[k]}`).join('、');
   if(!confirm(`清空${nodeById(id).label}将同时清空更细库位：${text}。\n零件、尺寸、重量、数量与普通备注都会保留。\n确定清空吗？`))return null;
   for(const k of downstream)x[k]='';
  }
 }
 return x;
}
function recordValidationError(x){
 if(wheelMode()&&!x?.col)return '请先选择货架列';
 if(!x||!validFloor(x.floor))return wheelMode()?'请选择高度，或给短库位补选楼层':'请先选择有效物理楼层';
 if(!x.col)return '请先选择货架列';
 const locError=checkLocation(x);if(locError)return locError;
 if(x.noPartId===true&&hasPartId(x))return '无编号模式不能同时填写零件编号';
 if(!hasPartId(x)&&!unidentified(x))return '请先确认 ERP No. 或 Part No.，或选择无编号';
 if(unidentified(x)&&!String(x.note||'').trim())return '无编号零件必须填写备注（描述实物）';
 for(const key of ['lengthCm','widthCm','heightCm','weightKg']){
  const raw=String(x[key]??'').trim();if(!raw)continue;
  const value=measurementValue(raw);
  if(!/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(raw)||!Number.isFinite(value)||value<=0||value>1000000)return '尺寸或重量无效，请输入大于0的数字';
 }
 const qty=String(x.qty??'');
 if(!validQuantity(qty))return '请填写有效的非负数量（支持小数）';
 return '';
}
function refreshSaveAction(){
 const b=$('finishBtn');if(!b)return;
 if(wheelMode()){
  b.style.display=step>STAGE.suffix?'flex':'none';
  b.textContent=editId?'保存修改':'保存本条';
  b.disabled=savingRecord;
  $('nextBtn').disabled=savingRecord;
  updateWheelTabs();
  return;
 }
 const proposed=proposedSaveForm();
 const ready=!recordValidationError(proposed);
 // A complete draft can be saved from any step. The normal note page already
 // has the primary save button; do not show two identical actions.
 const visible=(Boolean(editId)||ready)&&(Boolean(tempEdit)||step!==STAGE.note);
 b.style.display=visible?'flex':'none';
 b.textContent=editId?'✓ 保存记录并返回列表':'✓ 保存本条，开始下一条';
 b.disabled=savingRecord;
 const nextBtn=$('nextBtn');if(nextBtn)nextBtn.disabled=savingRecord;
}
async function saveDirect(){
 if(savingRecord)return false;
 if(wheelMode())flushWheelEditors?.();
 const proposed=resolvedTempProposal(true);
 if(!proposed)return false;
 if(tempEdit){
  const e=checkEditedValue(tempEdit.target,proposed);
  if(e){showToast(e);return false}
 }
 const error=recordValidationError(proposed);
 if(error){showToast(error);return false}
 return await saveRecord(proposed);
}
function exitTempEdit(commit){
 if(!tempEdit)return;
 clearTimeout(searchTimer);
 const edit=tempEdit;const original=clone(edit.originalForm);
 const proposed=commit?resolvedTempProposal(true):original;
 if(!proposed)return;
 if(commit){const err=checkEditedValue(edit.target,proposed);if(err){showToast(err);return}}
 const floorChanged=commit&&edit.target==='floor'&&Number(original.floor)!==Number(proposed.floor);
 form=commit?proposed:original;partSearch=edit.originalSearch;
 step=edit.originStep;tempEdit=null;renderStep();
 if(floorChanged){workingFloor=Number(form.floor);req('metadata','put',{key:'workingFloor',value:workingFloor}).catch(e=>console.warn(e));}
 scheduleDraftSave();restoreReturnPoint(edit.bookmark||{scrollY:edit.originScrollY});
 if(commit)showToast('已确认修改 · 返回原步骤');
}

const $=id=>document.getElementById(id);
// Browser privacy settings can disable localStorage even when IndexedDB works.
// Convenience preferences must never turn a successful record write into a false failure.
const safeLocalStorage={
 getItem(k){try{return window.localStorage.getItem(k)}catch(e){return null}},
 setItem(k,v){try{window.localStorage.setItem(k,v)}catch(e){console.warn('localStorage unavailable:',e)}}
};
// All displayed locations are derived from the same form state.
function floorFromLevel(level){const n=Number(level);return n>=1&&n<=12?Math.ceil(n/4):0}
function currentFloor(){return Number(form.floor)||floorFromLevel(form.level)||0}
function validFloor(f){return Number.isInteger(Number(f))&&Number(f)>=1&&Number(f)<=3}
// For location edits, invalidate only descendant location components.
// Never silently wipe the selected part, measurements, quantity, or note.
function clearLocationDescendants(field,x=form){
 const index=FIELDS.indexOf(field);
 if(index<0)return;
 for(let i=index+1;i<FIELDS.length;i++)x[FIELDS[i]]='';
}
function clearSelectedPart(){form.partKey='';form.erp='';form.partNo='';form.partName='';form.noPartId=false}
function previewPlaceholder(key){return key==='col'?'A–P':key==='partition'?'I–III':key==='suffix'?'…':'□□'}
function buildLocationPreview(host,x,active){
 host.replaceChildren();
 let has=false;
 for(let i=0;i<FIELDS.length;i++){
  const key=FIELDS[i],value=String(x[key]||'');const showing=i===active;
  if(!value&&!showing)continue;
  if(i>=4){const dash=element('span',{class:'loc-dash'},'-');host.append(dash)}
  const span=element('span',{class:showing?'loc-live-slot':'loc-value'},value||(showing?previewPlaceholder(key):''));
  if(showing)span.setAttribute('aria-label',TITLES[i+1]+'，当前输入');
  host.append(span);has=true;
 }
 if(!has)host.append(element('span',{class:'loc-blank'},'—'));
}
function updateLocationView(){
 const host=$('locPreview');if(host){
  const origin=tempEdit?tempEdit.originalForm:form;
  const active=wheelMode()||tempEdit?-1:step>=STAGE.col&&step<=STAGE.suffix?step-1:-1;
  buildLocationPreview(host,origin,active);
 }
 const pending=$('pendingLocation');if(pending){
  const target=tempEdit&&FIELDS.includes(tempEdit.target);
  pending.hidden=!target;
  if(target){
   const next=proposedSaveForm(),idx=FIELDS.indexOf(tempEdit.target);
   let hint='';
   if(idx>=0&&String(tempEdit.originalForm[tempEdit.target]||'')&&String(next[tempEdit.target]||'')===''){
    const descend=FIELDS.slice(idx+1).filter(k=>String(next[k]||'').trim());
    if(descend.length){for(const k of descend)next[k]='';hint=' · 确认后清空下级库位'}
   }
   pending.textContent='待确认：'+(canonical(next)||'—')+hint;
  }
 }
 if(wheelMode()){
  const label=$('locationLabel');
  if(label)label.textContent='实际库位'+(currentFloor()?` · ${currentFloor()}F`:'');
 }else{
  const label=$('locationLabel');if(label)label.textContent='当前实际库位';
  const change=$('changeFloor');if(change)change.textContent=currentFloor()?`切换 ${currentFloor()}F`:'选楼层';
  renderTrail();
 }
}
function setLocationField(field,value){
 if(form[field]===value)return;
 form[field]=value;
 // Transactional edits never erase other fields, even temporarily.
 if(tempEdit){scheduleDraftSave();return}
 clearLocationDescendants(field);
 scheduleDraftSave();
}
function lastLocationField(){
 for(let i=FIELDS.length-1;i>=0;i--)if(String(form[FIELDS[i]]||'').trim())return i;
 return -1;
}
function jumpToStage(target){
 if(target<0||target>STAGE.suffix)return;
 if(target!==STAGE.floor&&!validFloor(form.floor)){step=STAGE.floor;renderStep();return}
 step=target;renderStep();
}
function renderTrail(){
 for(let group=0;group<NODE_GROUPS.length;group++){
  const host=$(group?'detailTrail':'locationTrail');if(!host)continue;
  host.replaceChildren();
  for(const node of NODE_GROUPS[group]){
   const selected=(tempEdit?tempEdit.target===node.id:node.stage===step&&((step!==STAGE.measure)||node.id==='dimensions'));
   const nodeView=tempEdit?tempEdit.originalForm:form;
   const originTarget=Boolean(tempEdit&&node.id===tempEdit.originNode);
   const canSwitch=tempEdit?(selected||originTarget||canEditNode(node,tempEdit.originalForm,tempEdit.originReach)):canEditNode(node,form);
   const b=element('button',{type:'button',class:'pipeline-node'+(selected?' current':'')+(nodeText(node,nodeView)==='—'?' unfilled':'')+(tempEdit&&originTarget&&!selected?' return-origin':''),onclick:()=>switchTempEdit(node.id)});
   b.append(element('small',{},node.label),element('strong',{},nodeText(node,nodeView)));
   b.title=tempEdit?(originTarget&&!selected?'返回之前的工作节点':selected?'正在编辑':canSwitch?'切换编辑（不保存当前修改）':'此节点尚未填写'): `点击临时修改${node.label}`;
   if(!canSwitch){b.disabled=true;b.setAttribute('aria-disabled','true')}
   if(tempEdit&&originTarget&&!selected)b.setAttribute('aria-label',`回到${node.label}继续输入，不保存临时修改`);
   host.append(b);
  }
 }
}
async function chooseFloor(f){
  if(!validFloor(f))return;
  if(tempEdit){form.floor=Number(f);exitTempEdit(true);return;}
  const n=Number(f), old=currentFloor();
  if(old!==n){
    // A physical floor has 4 rack levels; changing floors cannot retain a stale level.
    for(let i=2;i<FIELDS.length;i++)form[FIELDS[i]]='';
    // Keep the previously entered part and measurements for review.
  }
  form.floor=n;workingFloor=n;
  try{await req('metadata','put',{key:'workingFloor',value:n});meta.workingFloor=n}
  catch(e){showToast('楼层偏好保存失败，请检查浏览器存储');console.error(e)}
  step=STAGE.col;renderStep();
}
function backStep(){
  if(tempEdit){exitTempEdit(false);return}
  if(step===STAGE.floor){go('home');return;}
  if(step===STAGE.part){ // Back to the deepest *actual* location field; preserve it for editing.
    step=Math.max(STAGE.col,lastLocationField()+1);renderStep();return;
  }
  if(step>=STAGE.col&&step<=STAGE.suffix){
    // 'Back' deletes the last entered component and every descendant.
    const here=step-1;const clearFrom=String(form[FIELDS[here]]||'').trim()?here:here-1;
    if(clearFrom>=0){for(let i=clearFrom;i<FIELDS.length;i++)form[FIELDS[i]]=''}
  }
  step--;renderStep();
}
function showToast(str){const el=$('toast');el.textContent=str;el.classList.add('show');clearTimeout(showToast.t);showToast.t=setTimeout(()=>el.classList.remove('show'),3000)}
function showSavedFeedback(location,qty,revised=false){const el=$('saveFeedback');if(!el)return;$('savedLocation').textContent=location+(revised?' · 修改已保存':' · 保存成功');$('savedQuantity').textContent=qty+' 件';el.classList.remove('show');void el.offsetWidth;el.classList.add('show');clearTimeout(showSavedFeedback.t);showSavedFeedback.t=setTimeout(()=>el.classList.remove('show'),1900)}
function openDB(){return new Promise((resolve,reject)=>{const q=indexedDB.open(DB_NAME,2);q.onupgradeneeded=()=>{const d=q.result;if(!d.objectStoreNames.contains('records'))d.createObjectStore('records',{keyPath:'id'});if(!d.objectStoreNames.contains('catalog'))d.createObjectStore('catalog',{keyPath:'key'});if(!d.objectStoreNames.contains('metadata'))d.createObjectStore('metadata',{keyPath:'key'});if(!d.objectStoreNames.contains('shelves'))d.createObjectStore('shelves',{keyPath:'id'})};q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error)})}
function req(store,method,...args){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');const op=tx.objectStore(store)[method](...args);op.onsuccess=()=>resolve(op.result);op.onerror=()=>reject(op.error)})}
function all(store){return req(store,'getAll')}
async function load(){records=(await all('records')).filter(r=>!r.deleted);catalog=await all('catalog');shelves=await all('shelves');const m=await all('metadata');meta=Object.fromEntries(m.map(x=>[x.key,x.value]));$('worker').value=safeLocalStorage.getItem('worker')||'';$('session').value=safeLocalStorage.getItem('session')||new Date().getFullYear()+'年度盘库';persistedDraft=meta.activeDraft||null;lastLocation=meta.lastLocation||null;workingFloor=validFloor(meta.workingFloor)?Number(meta.workingFloor):(validFloor(lastLocation?.floor)?Number(lastLocation.floor):floorFromLevel(lastLocation?.level));refreshStats()}
function refreshStats(){const stats={shelfCount:shelves.filter(x=>!x.deleted).length,recordCount:records.length,catalogCount:catalog.length,catalogInfo:meta.catalogName?`${meta.catalogName} · ${catalog.length} 行 · ${meta.snapshotId||''}`:'尚未导入库存基准'};for(const [id,value] of Object.entries(stats)){const el=$(id);if(el)el.textContent=value;else console.warn('Missing optional UI element:',id)}refreshAssignedProgress()}
function go(view){revealDraftSwipe(false);if(tempEdit&&view!=='count'){showToast('请先确认或返回临时修改');return}if(view!=='count'){if(!savingRecord&&wheelMode()&&$('count').classList.contains('active'))flushWheelEditors?.();closePartSearchViewport?.();}for(const e of document.querySelectorAll('.view'))e.classList.toggle('active',e.id===view);for(const e of document.querySelectorAll('nav button'))e.classList.toggle('active',e.dataset.view===view);if(view==='history'){renderHistory();renderShelves()}if(view==='count'){countStarted=true;renderStep();scheduleDraftSave()}window.scrollTo({top:0,behavior:'instant'})}
function pad2(s){const n=String(s).trim();return /^\d{1,2}$/.test(n)?n.padStart(2,'0'):n}
function canonical(x){const base=(x.col||'')+(x.row||'')+(x.level||'')+(x.slot||'');return base+(x.partition?'-'+x.partition:'')+(x.suffix?'-'+x.suffix:'')}
function prefix(x){return (x.col||'')+(x.row||'')+(x.level||'')+(x.slot||'')}
function validLocation(){if(!validFloor(form.floor)||!form.col)return false;if(form.row){const r=Number(form.row);if(r<1||r>maxShelfRow(form.col))return false;}if(form.level&&(Number(form.level)<1||Number(form.level)>12||floorFromLevel(form.level)!==Number(form.floor)))return false;return true}
function element(tag,props={},text){const e=document.createElement(tag);for(const[k,v]of Object.entries(props)){if(k==='class')e.className=v;else if(k==='onclick')e.addEventListener('click',v);else e.setAttribute(k,v)}if(text!==undefined)e.textContent=text;return e}
function blockTitle(name,hint=''){const d=element('div');d.append(element('h2',{class:'step-title'},name));if(hint)d.append(element('p',{class:'step-hint'},hint));return d}
function keyGrid(values,selected,fn,three=false){const d=element('div',{class:'keys'+(three?' three':'')});for(const s of values){const b=element('button',{class:'key'+(s===selected?' selected':''),type:'button',onclick:()=>{fn(s);if(tempEdit){exitTempEdit(true);return}if(step>=STAGE.col&&step<=STAGE.partition)step++;renderStep()}},s);d.append(b)}return d}
function entry(current,placeholder,handler,type='text',fieldKey=''){
 const d=element('div',{class:'entry-block'});
 const x=element('input',{placeholder,type,autocapitalize:'off',autocomplete:'off'});
 if(fieldKey)x.dataset.draftField=fieldKey;
 if(fieldKey==='qty'){
  x.setAttribute('inputmode','decimal');
  x.setAttribute('enterkeyhint','done');
  x.setAttribute('aria-label','实际数量');
  x.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();x.blur()}});
 }
 x.value=current;
 x.addEventListener('input',()=>{handler(x.value);updateLocationView();if(step===STAGE.suffix&&!tempEdit)$('skipBtn').textContent=form.suffix?'✓ 确认库位':'✓ 库位到此结束'});
 d.append(x);
 if(fieldKey){
  d.append(clearAction('清空'+({suffix:'备注号',erp:'ERP No.',partNo:'Part No.',qty:'数量'}[fieldKey]||'内容'),()=>{
   x.value='';handler('');if(tempEdit){exitTempEdit(true);return}
   updateLocationView();refreshSaveAction();scheduleDraftSave();x.focus();
  }));
 }
 return d;
}
function focusQuantityInput(){
 if(step===STAGE.qty)$('stepArea').querySelector('[data-draft-field="qty"]')?.focus();
}
function clearAction(text,handler,detail=''){
 const wrap=element('div',{class:'clear-wrap'});
 const b=element('button',{class:'clear-field',type:'button',onclick:handler});
 b.append(element('span',{'aria-hidden':'true'},'×'),document.createTextNode(' '+text));
 wrap.append(b);
 if(detail)wrap.append(element('small',{class:'mini muted'},detail));
 return wrap;
}
function clearCurrentLocationField(field){
 setLocationField(field,'');
 if(tempEdit)exitTempEdit(true);else renderStep();
}
function selection(label,detail,selected,fn){const e=element('div',{class:'choice'+(selected?' selected':''),onclick:fn});const circle=element('span',{},selected?'◉':'◯');circle.style.color=selected?'#2777b2':'#8a99a5';const txt=element('div');txt.append(element('b',{},label));if(detail)txt.append(element('small',{},detail));e.append(circle,txt);return e}
function normalizeCode(v){return String(v??'').toUpperCase().replace(/[^A-Z0-9]/g,'')}
function referenceLocationScope(x){
 const current=canonical(x).toUpperCase(),base=prefix(x).toUpperCase();
 return {current,box:x.slot?base:'',height:x.level?base.slice(0,5):''};
}
function referenceLocationRank(location,scope){
 if(!scope.current)return 0;
 if(location===scope.current)return 3;
 if(scope.box&&(location===scope.box||location.startsWith(scope.box+'-')))return 2;
 if(scope.height){
  if(!location.startsWith(scope.height))return 0;
  const tail=location.slice(scope.height.length);
  return !tail||/^(?:-|[0-9]{2}(?:-|$))/.test(tail)?1:0;
 }
 return location.startsWith(scope.current)&&/^[0-9]/.test(location.slice(scope.current.length))?1:0;
}
function locationMatch(c,scope){
 let best={rank:0,location:''};
 for(const raw of catalogLocations(c)){
  const location=catalogSearchText(raw);
  const rank=referenceLocationRank(location,scope);
  if(rank>best.rank)best={rank,location};
  if(rank===3)break;
 }
 return best;
}
const partIdentity=c=>JSON.stringify([catalogSearchText(c.erp),catalogSearchText(c.partNo)]);
function localPartCandidates(rows,scope){
 const groups=[
  {rank:3,title:`${scope.current} · 精确库位`,hits:new Map()},
  {rank:2,title:`${scope.box} · 同箱`,hits:new Map()},
  {rank:1,title:scope.height?`${scope.height} · 同层`:`${scope.current} · 下级库位`,hits:new Map()},
 ];
 if(!scope.current)return {groups,count:0};
 const byRank=new Map(groups.map(group=>[group.rank,group.hits]));
 const identities=new Set();
 for(const c of rows){
  if(!c.erp&&!c.partNo)continue;
  let key;
  for(const raw of catalogLocations(c)){
   const location=catalogSearchText(raw);
   const rank=referenceLocationRank(location,scope);
   if(!rank)continue;
   key??=partIdentity(c);identities.add(key);
   const hits=byRank.get(rank);
   if(!hits.has(key))hits.set(key,{c,locations:new Set()});
   hits.get(key).locations.add(location);
  }
 }
 return {groups,count:identities.size};
}
function selectPart(c){
 const changed=form.partKey!==(c.erp+'|'+c.partNo);
 form.partKey=c.erp+'|'+c.partNo;form.erp=c.erp||'';form.partNo=c.partNo||'';form.partName=c.name||'';form.noPartId=false;
 if(changed&&!tempEdit&&['lengthCm','widthCm','heightCm','weightKg'].some(k=>form[k]!==''))showToast('零件已更换，请核对原有尺寸与重量');
 if(tempEdit){exitTempEdit(true);return}
 if(wheelMode()){step=STAGE.part;renderStep();return}
 step=STAGE.measure;renderStep();
}
function selectUnidentified(){
 clearTimeout(searchTimer);clearSelectedPart();form.noPartId=true;partSearch='';
 if(tempEdit){exitTempEdit(true);return}
 step=wheelMode()?STAGE.part:STAGE.measure;renderStep();scheduleDraftSave();
}
function renderPartResults(host,count,onAppend){
 if(!host||!host.isConnected)return;
 host.replaceChildren();
 host.scrollTop=0;
 count.textContent='';
 const query=catalogQuery(partSearch);
 if(query.text&&!query.ready){host.append(element('p',{class:'mini muted'},'输入至少两个字符搜索。'));return}
 const scope=referenceLocationScope(form);
 if(!query.text){
  const local=localPartCandidates(catalog,scope);
  count.textContent=`库位候选 ${local.count} 种`;
  for(const group of local.groups){
   if(group.hits.size)appendPartCandidates(host,[...group.hits.values()],query,onAppend,group.title);
  }
  if(!local.count)host.append(element('p',{class:'mini muted'},'此库位没有匹配零件，可以搜索编号。'));
  return;
 }
 const candidates=[];
 let exact=0;
 for(const c of catalog){
  if(!c.erp&&!c.partNo)continue;
  const matchRank=catalogSearchRank(catalogFieldsForRow(c),query);
  if(!matchRank)continue;
  const match=locationMatch(c,scope);
  if(matchRank>=5)exact=Math.max(exact,matchRank);
  candidates.push({c,match,matchRank});
 }
 candidates.sort((a,b)=>b.matchRank-a.matchRank||b.match.rank-a.match.rank);
 const unique=new Map();
 for(const hit of candidates){
  if(exact&&hit.matchRank<exact)break;
  const key=partIdentity(hit.c);
  if(!unique.has(key))unique.set(key,hit);
 }
 count.textContent=`匹配 ${unique.size} 种`;
 if(unique.size)appendPartCandidates(host,[...unique.values()],query,onAppend);
 else host.append(element('p',{class:'mini muted'},'没有匹配结果，可在下方手填编号。'));
}
function appendPartCandidates(host,hits,query,onAppend,title=''){
 const group=element('section',{class:'part-candidate-group'});
 if(title)group.append(element('h3',{},`${title} · ${hits.length} 种`));
 const list=element('div');
 let shown=0;
 const more=element('button',{class:'tiny part-group-more',type:'button',onclick:()=>{
  appendPage();
  onAppend();
 }});
 more.addEventListener('pointerdown',e=>{if(document.activeElement===$('partQuery'))e.preventDefault()});
 function appendPage(){
  const end=Math.min(shown+20,hits.length);
  for(const hit of hits.slice(shown,end))list.append(partCandidateCard(hit,query));
  shown=end;
  more.hidden=shown===hits.length;
  more.textContent=`显示更多零件（剩 ${hits.length-shown} 种）`;
 }
 group.append(list,more);host.append(group);appendPage();
}
function partCandidateCard({c,match,matchRank,locations},query){
 const locs=catalogLocations(c);
 const where=match?.location||locs[0]||c.referenceLocationNote||'库位未知';
 const locationText=locations?[...locations].join(' / '):locs.length>1?`${where} · 共 ${locs.length} 处`:where;
 const locationStatus=match?.rank===3?'✓ 当前库位':'';
 const qty=c.bookQty;
 const known=(typeof qty==='number'||typeof qty==='string'&&qty.trim()!=='')&&Number.isFinite(Number(qty));
 const reference=wheelMode()?`原库存（基准）${known?qty:'未知'}`:'';
 const note=matchRank===1?`备注 · ${c.referenceNote}`:'';
 const legacy=(c.legacyCodes||[]).find(code=>catalogSearchText(code)===query.text);
 const detail=[`ERP: ${c.erp||'—'}`,c.name,legacy&&`旧编码 ${legacy}`,locationStatus,locationText,reference,note].filter(Boolean).join(' · ');
 const item=selection(c.partNo||'（Part No. 未登记）',detail,form.partKey===(c.erp+'|'+c.partNo),()=>selectPart(c));
 item.setAttribute('role','button');item.setAttribute('tabindex','0');item.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();selectPart(c)}});
 return item;
}
function bindPartSearchViewport(panel,search,done){
 const viewport=window.visualViewport;
 const touchScreen=window.matchMedia('(pointer: coarse)');
 let frame=0,expanded=false,fullHeight=0,keyboardSeen=false;
 const currentHeight=()=>viewport?.height??window.innerHeight;
 function close(){
  if(!expanded)return;
  expanded=false;
  window.removeEventListener('resize',scheduleFit);
  viewport?.removeEventListener('resize',scheduleFit);
  viewport?.removeEventListener('scroll',scheduleFit);
  cancelAnimationFrame(frame);
  frame=0;
  if(panel.contains(document.activeElement))document.activeElement.blur();
  panel.classList.remove('keyboard-search');
  document.documentElement.classList.remove('part-search-open');
 }
 function fit(){
  frame=0;
  const height=currentHeight();
  // Browser chrome can move slightly. A much shorter viewport indicates a keyboard.
  if(height<fullHeight-100)keyboardSeen=true;
  else if(keyboardSeen){close();return}
  panel.style.setProperty('--part-view-top',Math.max(0,viewport?.offsetTop??0)+'px');
  panel.style.setProperty('--part-view-height',Math.floor(height)+'px');
 }
 function scheduleFit(){
  if(!frame)frame=requestAnimationFrame(fit);
 }
 search.addEventListener('focus',()=>{
  if(expanded||!touchScreen.matches)return;
  expanded=true;
  keyboardSeen=false;
  fullHeight=Math.max(currentHeight(),window.innerHeight);
  panel.classList.add('keyboard-search');
  document.documentElement.classList.add('part-search-open');
  fit();
  window.addEventListener('resize',scheduleFit);
  viewport?.addEventListener('resize',scheduleFit);
  viewport?.addEventListener('scroll',scheduleFit);
 });
 panel.addEventListener('focusout',e=>{
  // A tap on an iOS result can blur the field before the click arrives.
  if(e.relatedTarget&&e.relatedTarget!==document.body&&!panel.contains(e.relatedTarget))close();
 });
 panel.addEventListener('keydown',e=>{
  if(expanded&&e.key==='Escape'){e.preventDefault();close()}
 });
 done.addEventListener('click',close);
 closePartSearchViewport=close;
}
function parsedReference(c){
 const result={lengthCm:'',widthCm:'',heightCm:'',weightKg:''};
 const dims=String(c.referenceDimensions||'').trim().match(/^(\d+(?:[.,]\d+)?)\s*[*x×X]\s*(\d+(?:[.,]\d+)?)\s*[*x×X]\s*(\d+(?:[.,]\d+)?)$/);
 if(dims){for(let i=0;i<3;i++){const n=Number(dims[i+1].replace(',','.'));if(Number.isFinite(n)&&n>0)result[['lengthCm','widthCm','heightCm'][i]]=String(n)}}
 const weight=String(c.referenceWeight||'').trim().match(/^(\d+(?:[.,]\d+)?)\s*(kg|g)$/i);
 if(weight){const n=Number(weight[1].replace(',','.'))/(weight[2].toLowerCase()==='g'?1000:1);if(Number.isFinite(n)&&n>0)result.weightKg=String(Number(n.toFixed(6)))}
 return result;
}
function measurementValue(v){const s=String(v??'').trim().replace(',','.');return s===''?null:Number(s)}
function validMeasurements(){for(const [field,label] of [['lengthCm','长'],['widthCm','宽'],['heightCm','高'],['weightKg','重量']]){
 const text=String(form[field]??'').trim();if(!text)continue;
 if(!/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(text)||!Number.isFinite(measurementValue(text))||measurementValue(text)<=0||measurementValue(text)>1000000){showToast(label+'请输入大于0的数字，或留空');return false}
 }return true}
function renderStep(){
  closePartSearchViewport?.();
  closePartSearchViewport=null;
  revealDraftSwipe(false);
  const discardButton=$('discardDraftBtn'),swipeMore=$('draftSwipeMore');
  if(discardButton){discardButton.textContent=editId?'放弃修改':'删除草稿';discardButton.setAttribute('aria-label',editId?'放弃本次未保存的修改':'删除当前未保存的盘点草稿')}
  if(swipeMore)swipeMore.setAttribute('aria-label',editId?'展开放弃修改操作':'展开删除当前草稿操作');
  if(!tempEdit)maxStageReached=Math.max(maxStageReached,step);
  const key=STEPS[step];
  document.body.classList.toggle('wheel-entry',wheelMode());
  if(wheelMode()){
   document.body.classList.remove('temp-edit','floor-stage');
   $('editBanner').hidden=true;
   $('backBtn').style.display='none';$('skipBtn').style.display='none';
   $('nextBtn').classList.remove('node-apply','record-save');
   $('nextBtn').style.display=step<=STAGE.suffix?'flex':'none';$('nextBtn').textContent='录入货物 →';
   const host=$('stepArea');host.replaceChildren();
   renderWheelWorkspace(host);updateLocationView();refreshSaveAction();scheduleDraftSave();
   return;
  }
  $('backBtn').style.display='';
  document.body.classList.toggle('temp-edit',Boolean(tempEdit));
  document.body.classList.toggle('floor-stage',key==='floor');
  const banner=$('editBanner');if(banner){banner.hidden=!tempEdit;if(tempEdit)banner.textContent='临时修改 · '+nodeById(tempEdit.target).label;} 
  $('stepNumber').textContent=`${step+1} / ${STEPS.length}`;
  $('stepName').textContent=TITLES[step];
  $('progressFill').style.width=(step+1)/STEPS.length*100+'%';
  updateLocationView();
  $('changeFloor').style.display=(step===STAGE.floor&&!tempEdit)?'none':'';
  const a=$('stepArea');a.replaceChildren();
  $('backBtn').style.visibility='visible';
  $('backBtn').textContent=tempEdit?'取消本次修改':step===STAGE.part?'← 修改库位':'← 上一步';
  $('skipBtn').style.display=(step>=STAGE.row&&step<=STAGE.suffix&&form.col)||step===STAGE.measure?'block':'none';
  $('skipBtn').textContent=step===STAGE.measure?'跳过':step===STAGE.suffix&&form.suffix?'✓ 确认库位':'✓ 库位到此结束';
  if(tempEdit)$('skipBtn').style.display='none';
  $('skipBtn').classList.toggle('location-finish',!tempEdit&&step>=STAGE.row&&step<=STAGE.suffix);
  $('nextBtn').textContent=step===STAGE.note?(editId?'✓ 保存记录并返回列表':'✓ 保存本条，开始下一条'):step===STAGE.suffix?'确认库位 →':step===STAGE.measure?'下一步：数量 →':'继续 →';
  // Fixed-choice nodes commit immediately when tapped (including temporary edits),
  // so showing a redundant 'manual input confirmation' button is misleading.
  const fixedChoiceNode=step>=STAGE.floor&&step<=STAGE.partition;
  if(tempEdit)$('nextBtn').textContent='确认手动输入';
  // Full-record saves have a single prominent style, distinct from draft-only edits.
  $('nextBtn').classList.toggle('record-save',!tempEdit&&step===STAGE.note);
  $('nextBtn').classList.toggle('node-apply',Boolean(tempEdit));
  $('backBtn').classList.toggle('edit-cancel',Boolean(tempEdit));
  $('nextBtn').style.display=(tempEdit&&!fixedChoiceNode||step>STAGE.suffix)?'flex':'none';
  $('nextBtn').disabled=false;
  $('completeShelf').style.display=(!tempEdit&&step>=STAGE.row&&step<=STAGE.suffix&&form.col&&form.row)?'inline-flex':'none';
  if(key==='floor'){
    a.append(blockTitle('物理楼层'));
    const d=element('div',{class:'floor-choice-grid'});
    for(const f of [1,2,3]){
      const b=element('button',{class:'floor-choice'+(currentFloor()===f?' selected':''),type:'button',onclick:()=>chooseFloor(f)});
      b.append(element('b',{},f+'F'),element('small',{},`高度 ${pad2((f-1)*4+1)}–${pad2(f*4)}`));d.append(b);
    }
    a.append(d);
  }
  if(key==='col'){
    a.append(blockTitle('选择列'));
    a.append(keyGrid('ABCDEFGHIJKLMNOP'.split(''),form.col,v=>setLocationField('col',v)));
  }
  if(key==='row'){
    a.append(blockTitle('选择货架号'));
    const max=maxShelfRow(form.col);
    a.append(keyGrid(Array.from({length:max},(_,i)=>pad2(i+1)),form.row,v=>setLocationField('row',v),true));
    if(tempEdit)a.append(clearAction('清空货架号',()=>clearCurrentLocationField('row')));
  }
  if(key==='level'){
    a.append(blockTitle('选择高度'));
    const start=(currentFloor()-1)*4+1;
    a.append(keyGrid(Array.from({length:4},(_,i)=>pad2(start+i)),form.level,v=>setLocationField('level',v),true));
    if(tempEdit)a.append(clearAction('清空高度',()=>clearCurrentLocationField('level')));
  }
  if(key==='slot'){
    a.append(blockTitle('选择箱号'));
    a.append(keyGrid(BOX_NUMBERS,form.slot,v=>setLocationField('slot',v),true));
    if(tempEdit)a.append(clearAction('清空箱号',()=>clearCurrentLocationField('slot')));
  }
  if(key==='partition'){
    a.append(blockTitle('选择箱层'));
    a.append(keyGrid(['I','II','III'],form.partition,v=>setLocationField('partition',v),true));
    if(tempEdit)a.append(clearAction('清空箱层',()=>clearCurrentLocationField('partition')));
  }
  if(key==='suffix'){
    a.append(blockTitle('备注号（可选）'));
    a.append(entry(form.suffix,'例如 1 / AB12 / 001',v=>setLocationField('suffix',v.trim().toUpperCase()),'text','suffix'));
  }
 renderCargoFields(a,key);
 refreshSaveAction();
}
function renderCargoFields(a,key){
 if(key==='part'){
  if(!wheelMode())a.append(blockTitle('选择零件'));
  const unknown=element('button',{type:'button',class:'secondary',onclick:selectUnidentified},unidentified(form)?'✓ 已选：无零件号 / ERP（备注必填）':'无零件号 / ERP（备注必填）');
  a.append(unknown);
  const wrap=element('div',{class:'part-search'});
  const label=element('label',{for:'partQuery'},'搜索零件');
  const search=element('input',{id:'partQuery',type:'search',placeholder:'ERP、Part No.、旧编码或备注',autocapitalize:'off',autocomplete:'off',inputmode:'search'});
  const done=element('button',{type:'button',class:'tiny part-search-done'},'完成输入');
  search.value=partSearch;search.dataset.draftField='search';
  const results=element('div',{id:'partResults',class:'part-results',role:'region','aria-label':'零件候选'});
  const count=element('p',{class:'mini muted search-count',role:'status'});
  const more=element('button',{type:'button',class:'tiny part-results-more','aria-controls':'partResults'},'更多候选 ↓');
  const resultBar=element('div',{class:'part-results-bar'});
  const atEnd=()=>results.scrollTop+results.clientHeight>=results.scrollHeight-2;
  function updateScrollHint(){
    more.hidden=results.scrollHeight-results.clientHeight<=2;
    const text=atEnd()?'回到顶部 ↑':'更多候选 ↓';
    if(more.textContent!==text)more.textContent=text;
  }
  function refreshResults(){
    results.inert=false;results.removeAttribute('aria-busy');
    renderPartResults(results,count,updateScrollHint);
    updateScrollHint();
  }
  more.addEventListener('pointerdown',e=>{if(document.activeElement===search)e.preventDefault()});
  more.addEventListener('click',()=>{
    if(atEnd())results.scrollTop=0;
    else results.scrollBy(0,Math.max(52,results.clientHeight-24));
  });
  results.addEventListener('scroll',updateScrollHint,{passive:true});
  function updateSearch(){
    partSearch=search.value;
    clearSelectedPart();
    clearTimeout(searchTimer);
    searchTimer=setTimeout(refreshResults,wheelMode()?180:130);
  }
  search.addEventListener('input',e=>{if(!e.isComposing)updateSearch()});
  search.addEventListener('compositionend',updateSearch);
  search.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing)e.preventDefault()});
  const searchHeader=element('div',{class:'part-search-header'});
  searchHeader.append(label);
  if(openStockCodeScanner){
    searchHeader.append(element('button',{type:'button',class:'tiny scan-stock-code','aria-haspopup':'dialog',
      onclick:()=>{done.click();openStockCodeScanner()}},'扫描编号'));
  }
  searchHeader.append(done);resultBar.append(count,more);
  wrap.append(searchHeader,search,resultBar,results);a.append(wrap);
  bindPartSearchViewport(wrap,search,done);
  if(typeof ResizeObserver==='function'){
    const resize=new ResizeObserver(updateScrollHint);
    resize.observe(results);
    const closeViewport=closePartSearchViewport;
    closePartSearchViewport=()=>{resize.disconnect();closeViewport()};
  }
  refreshResults();
  const manual=element('details',{class:'manual-part'});
  // When a long Part No. was being typed, keep the manual section expanded after a temporary detour.
  if(!catalog.length||(!form.partKey&&(form.erp||form.partNo)))manual.open=true;
  manual.append(element('summary',{},'手动填写零件编号'));
  manual.append(element('label',{},'ERP No.'));
  manual.append(entry(form.erp,'ERP No.（至少填写一种）',v=>{form.erp=v.trim();form.partKey='';form.partName='';form.noPartId=false},'text','erp'));
  manual.append(element('label',{},'Part No.'));
  manual.append(entry(form.partNo,'Part No.',v=>{form.partNo=v.trim();form.partKey='';form.partName='';form.noPartId=false},'text','partNo'));
  a.append(manual);
  if(form.erp||form.partNo||form.partKey||unidentified(form))a.append(clearAction('清空已选零件',()=>{clearSelectedPart();if(tempEdit){exitTempEdit(true);return}renderStep();showToast('已清空临时零件选择，保存前需重新选定')}));
  return refreshResults;
 }
 if(key==='measure'){
  a.append(blockTitle('尺寸与重量（选填）'));
  const scope=referenceLocationScope(form);
  const selected=hasPartId(form)?catalog.filter(c=>c.erp===form.erp&&c.partNo===form.partNo)
   .sort((a,b)=>locationMatch(b,scope).rank-locationMatch(a,scope).rank)[0]:null;
  if(selected&&(selected.referenceDimensions||selected.referenceWeight)){
    const ref=parsedReference(selected);
    const reference=element('div',{class:'measure-reference'});
    reference.append(element('span',{},'ERP 参考值'));
    if(selected.referenceDimensions)reference.append(element('small',{},'尺寸 '+selected.referenceDimensions));
    if(selected.referenceWeight)reference.append(element('small',{},'重量 '+selected.referenceWeight));
    if(Object.values(ref).some(v=>v!=='')){
      const use=element('button',{class:'ref-compact',type:'button',onclick:()=>{
        for(const [k,v] of Object.entries(ref))if(v!==''&&(!tempEdit||nodeById(tempEdit.target).fields.includes(k)))form[k]=v;
        renderStep();showToast('已填入参考值，请核对');
      }},'填入参考值');reference.append(use);
    }
    a.append(reference);
  }
  const dims=element('section',{class:'measure-section dim-section'});
  dims.append(element('div',{class:'measure-section-title'},'尺寸'),element('span',{class:'measure-unit'},'cm'));
  const dimGrid=element('div',{class:'dim-fields'});
  const weightBox=element('section',{class:'measure-section weight-section'});
  weightBox.append(element('div',{class:'measure-section-title'},'重量'),element('span',{class:'measure-unit'},'kg'));
  function numericField(field,label,last=false){
    const wrap=element('label',{class:'measure-field'});
    wrap.append(element('span',{},label));
    const input=element('input',{type:'text',inputmode:'decimal',autocomplete:'off',placeholder:'—',enterkeyhint:last?'done':'next','aria-label':label});
    input.value=String(form[field]??'');input.dataset.draftField=field;
    input.addEventListener('input',()=>{form[field]=input.value.trim()});
    input.addEventListener('keydown',e=>{
      if(e.key!=='Enter')return;e.preventDefault();
      const inputs=[...a.querySelectorAll('.measure-section input')],idx=inputs.indexOf(input);
      if(idx<inputs.length-1)inputs[idx+1].focus();else{input.blur();if(!tempEdit&&!wheelMode())next()}
    });
    wrap.append(input);
    const clear=element('button',{class:'measure-clear',type:'button','aria-label':`清空${label}`,onclick:()=>{form[field]='';input.value='';if(tempEdit){exitTempEdit(true);return}refreshSaveAction();scheduleDraftSave();input.focus()}},'× 清空');
    wrap.append(clear);return wrap;
  }
  for(const [field,label] of [['lengthCm','长'],['widthCm','宽'],['heightCm','高']])dimGrid.append(numericField(field,label));
  dims.append(dimGrid);weightBox.append(numericField('weightKg','重量',true));
  if(!tempEdit||tempEdit.target==='dimensions')a.append(dims);
  if(!tempEdit||tempEdit.target==='weight')a.append(weightBox);
 }
 if(key==='qty'){
  a.append(blockTitle('实际数量'),entry(form.qty,'数量，例如 12.5',v=>{form.qty=v},'text','qty'));
  if(!wheelMode()){
   const keypad=element('div',{class:'keys three'});
   for(const n of ['1','2','3','4','5','6','7','8','9','.','0','⌫']){
    keypad.append(element('button',{class:'key',onclick:()=>{
     if(n==='⌫')form.qty=form.qty.slice(0,-1);
     else if(n==='.'){if(!/[.,]/.test(form.qty))form.qty+=(form.qty?'':'0')+'.'}
     else form.qty+=n;
     renderStep();
    }},n));
   }
   a.append(keypad);
  }
 }
if(key==='note'){const unknown=unidentified(form);a.append(blockTitle(unknown?'备注（必填）':'备注（可选）',unknown?'请描述实物名称、外观、规格或用途，供后续确认编号。':''));const t=element('textarea',{placeholder:unknown?'例如：黑色液压油管，两个弯头，无标签':'输入备注，不需要可留空',rows:'4'});if(unknown)t.required=true;t.value=form.note;t.dataset.draftField='note';t.addEventListener('input',()=>form.note=t.value);a.append(t);a.append(clearAction('清空备注',()=>{form.note='';t.value='';if(tempEdit){exitTempEdit(true);return}refreshSaveAction();scheduleDraftSave();t.focus()}));const s=element('div',{class:'panel'});const dims=['lengthCm','widthCm','heightCm'].map(k=>form[k]||'—').join(' × ');s.append(element('h3',{},'保存前核对'),element('p',{class:'mini'},`库位：${canonical(form)}\nPart No.：${form.partNo||'—'}\nERP：${form.erp||'—'}\n尺寸：${dims} cm · 重量：${form.weightKg||'—'} kg\n数量：${form.qty}`));s.style.whiteSpace='pre-line';if(!tempEdit&&!wheelMode())a.append(s)}
}
function validStep(){
  const k=STEPS[step];
  if(k==='floor'&&!validFloor(form.floor)){showToast('请先选择物理楼层');return false}
  if(k==='col'&&!form.col){showToast('请选择货架列');return false}
  if(k==='row'&&form.row&&!validLocation()){showToast('货架号超出该列范围');return false}
  if(k==='level'&&form.level&&!validLocation()){showToast('高度不属于当前物理楼层');return false}
  if(k==='slot'&&form.slot&&!BOX_NUMBERS.includes(form.slot)){showToast('箱号只允许01–07');return false}
  if(k==='partition'&&form.partition&&!['I','II','III'].includes(form.partition)){showToast('箱层只允许 I、II、III');return false}
  if(k==='part'&&!hasPartId(form)&&!unidentified(form)){showToast('请选择或输入 ERP No. / Part No.，或选择无编号');return false}
  if(k==='measure'&&!validMeasurements())return false;
  if(k==='qty'&&!validQuantity(form.qty)){showToast('请输入非负数量（支持小数）');return false}
  return true;
}
async function next(){if(savingRecord)return;if(wheelMode()){
 flushWheelEditors?.();
 if(!form.col||!validLocation()){showToast(!form.col?'请先选择货架列':'请选择高度，或给短库位补选楼层');return}
 openWheelCargo(wheelReturnStage??STAGE.part);return;
 }if(tempEdit){exitTempEdit(true);return}if(!validStep())return;if(step===STAGE.note){await saveDirect();return}step++;renderStep();focusQuantityInput()}
function stopLocation(){
 if(tempEdit)return;
  if(!form.col||!validLocation()){showToast('请先选有效库位');return}
  const i=step-1;
  const from=String(form[FIELDS[i]]||'').trim()?i+1:i;
  for(let j=Math.max(0,from);j<FIELDS.length;j++)form[FIELDS[j]]='';
  step=STAGE.part;renderStep();
}
function nextCountForm(previous,floor=workingFloor){
 const next=empty();
 const previousFloor=validFloor(previous?.floor)?Number(previous.floor):floorFromLevel(previous?.level);
 next.floor=validFloor(floor)?Number(floor):previousFloor;
 if(!previous||previousFloor&&previousFloor!==next.floor)return next;
 const fields=wheelMode()?FIELDS:FIELDS.slice(0,2);
 for(const field of fields){
  next[field]=String(previous[field]||'');
  if(checkLocation(next)){next[field]='';break}
 }
 return next;
}
function setNextCountLocation(previous,floor){
 form=nextCountForm(previous,floor);
 step=form.floor?(form.col&&form.row?STAGE.level:form.col?STAGE.row:STAGE.col):STAGE.floor;
}
async function saveRecord(proposed=form){
 if(savingRecord)return false;
 const error=recordValidationError(proposed);
 if(error){showToast(error);return false}
 const wasEditing=Boolean(editId),savedLocation=canonical(proposed),savedQty=String(proposed.qty);
 const who=$('worker').value.trim(),session=$('session').value.trim();
 if(!who){showToast('请先在首页填写盘点人');return false}
 const duplicate=records.filter(r=>r.id!==editId&&r.session===session&&r.worker===who&&r.location===savedLocation&&(!r.physicalFloor||Number(r.physicalFloor)===Number(proposed.floor))&&(((proposed.erp||'').trim()&&(r.erp||'').trim()&&normalizeCode(r.erp)===normalizeCode(proposed.erp))||((proposed.partNo||'').trim()&&(r.partNo||'').trim()&&normalizeCode(r.partNo)===normalizeCode(proposed.partNo))||(unidentified(proposed)&&unidentified(r)&&String(r.note||'').trim().toLowerCase()===String(proposed.note||'').trim().toLowerCase())));
 if(duplicate.length&&!confirm(`提醒：你已经在同一批次记录过这个库位和零件 ${duplicate.length} 次。\n仍要保留这次新盘点吗？系统不会覆盖旧记录。`))return false;
 savingRecord=true;refreshSaveAction();
 try{
  const now=new Date().toISOString();
  const original=wasEditing?records.find(r=>r.id===editId):null;
  if(wasEditing&&!original)throw Error('原始记录已不存在，无法保存修改');
  const data={id:editId||crypto.randomUUID(),schemaVersion:1,session,worker:who,snapshotId:meta.snapshotId||'',location:savedLocation,physicalFloor:Number(proposed.floor),locationFields:Object.fromEntries(FIELDS.map(x=>[x,proposed[x]])),erp:proposed.erp.trim(),partNo:proposed.partNo.trim(),partName:proposed.partName||'',lengthCm:measurementValue(proposed.lengthCm),widthCm:measurementValue(proposed.widthCm),heightCm:measurementValue(proposed.heightCm),weightKg:measurementValue(proposed.weightKg),qty:parseQuantity(proposed.qty),mode:proposed.mode,originalLocation:proposed.originalLocation.trim(),note:proposed.note.trim(),updatedAt:now,createdAt:original?.createdAt||now,deleted:false};
  if(unidentified(proposed))data.noPartId=true;
  if(original){
   // Pressing save without changing anything must not manufacture a revision.
   const unchanged=['location','physicalFloor','erp','partNo','partName','lengthCm','widthCm','heightCm','weightKg','qty','note','noPartId'].every(k=>String(original[k]??'')===String(data[k]??''));
   data.revisions=[...(original.revisions||[])];
   if(!unchanged)data.revisions.push({updatedAt:original.updatedAt,location:original.location,erp:original.erp,partNo:original.partNo,qty:original.qty,lengthCm:original.lengthCm??null,widthCm:original.widthCm??null,heightCm:original.heightCm??null,weightKg:original.weightKg??null,note:original.note,...(original.noPartId===true?{noPartId:true}:{})});
   else data.updatedAt=original.updatedAt;
  }
  // The IDB put resolves before we navigate; if it fails, preserve the entire
  // current draft and pending node edit instead of pretending to have saved.
  await req('records','put',data);
  if(!wasEditing){
   try{await req('metadata','put',{key:'lastLocation',value:clone(proposed)});if(wheelMode())await req('metadata','put',{key:'workingFloor',value:Number(proposed.floor)})}catch(e){console.warn('Could not persist last location',e)}
  }
  editId=null;tempEdit=null;focusBookmark=null;partSearch='';maxStageReached=0;
  document.body.classList.remove('temp-edit');
  safeLocalStorage.setItem('worker',who);safeLocalStorage.setItem('session',session);
  await load();
  if(!wasEditing)lastLocation=clone(proposed);
  setNextCountLocation(lastLocation,wasEditing?workingFloor:Number(proposed.floor));
  clearTimeout(draftTimer);
  await persistDraft();
  if(wasEditing)go('history');else{go('count');renderStep()}
  showSavedFeedback(savedLocation,savedQty,wasEditing);
  return true;
 }catch(e){console.error('Save record failed',e);showToast('保存失败，草稿未丢失：'+(e?.message||e));return false}
 finally{savingRecord=false;refreshSaveAction()}
}
function startNew(){
 const who=$('worker').value.trim();if(!who){showToast('请先填写盘点人');return}
 const session=$('session').value.trim();safeLocalStorage.setItem('worker',who);safeLocalStorage.setItem('session',session);
 // Never silently discard unfinished work, including partly typed search and notes.
 const d=persistedDraft;
 if(wheelMode())wheelReturnStage=null;
 if(d&&d.form&&hasUnfinishedInput(d)&&d.worker===who&&d.session===session&&confirm('检测到本机未完成的盘点草稿。\n点击「确定」继续上次输入；点击「取消」开始新记录。')){
  form={...empty(),...clone(d.form)};step=Math.max(0,Math.min(STEPS.length-1,Number(d.step)||0));maxStageReached=Math.max(step,Number(d.maxStageReached)||step);partSearch=String(d.partSearch||'');editId=d.editId||null;
  tempEdit=null;go('count');return;
 }
 editId=null;partSearch='';tempEdit=null;maxStageReached=0;
 setNextCountLocation(lastLocation);
 go('count');scheduleDraftSave();
}

const UNDO_DURATION_MS=3000;
let openSwipeRecord=null, pendingUndo=null, undoOfferTimer=null, draftDiscardBusy=false;
let draftSwipeOpen=false;
function revealDraftSwipe(open){
 const shell=$('draftSwipe'),button=$('draftSwipeMore');
 draftSwipeOpen=Boolean(open);
 if(shell)shell.classList.toggle('swipe-open',draftSwipeOpen);
 if(button)button.setAttribute('aria-expanded',String(draftSwipeOpen));
}
function offerUndo(message,undo){
 clearTimeout(undoOfferTimer);
 const bar=$('undoDeletion');
 pendingUndo={undo};
 if(bar){$('undoDeletionInfo').textContent=message;bar.hidden=false;document.body.classList.add('undo-visible')}
 // Every undo offer has exactly the same three-second lifetime.
 undoOfferTimer=setTimeout(()=>{pendingUndo=null;if(bar)bar.hidden=true;document.body.classList.remove('undo-visible')},UNDO_DURATION_MS);
}
async function runUndo(){
 const offer=pendingUndo;
 if(!offer)return;
 pendingUndo=null;clearTimeout(undoOfferTimer);
 const bar=$('undoDeletion');if(bar)bar.hidden=true;
 document.body.classList.remove('undo-visible');
 try{await offer.undo()}catch(e){console.error('Undo failed',e);showToast('撤销失败：'+(e?.message||e))}
}
// The swipe target is limited to the current count card: never capture a
// gesture beginning in an interactive field or horizontally scrolling pipeline.
function initDraftSwipe(){
 const card=$('draftSwipe'),front=card?.querySelector('.draft-swipe-front');
 if(!card||!front)return;
 let startX=0,startY=0,active=false;
 front.addEventListener('touchstart',e=>{
  active=false;
  if(e.touches.length!==1||e.target.closest('button, input, textarea, select, .location-trail'))return;
  startX=e.touches[0].clientX;startY=e.touches[0].clientY;active=true;
 },{passive:true});
 front.addEventListener('touchend',e=>{
  if(!active||!e.changedTouches.length)return;active=false;
  const dx=e.changedTouches[0].clientX-startX,dy=e.changedTouches[0].clientY-startY;
  if(Math.abs(dx)>45&&Math.abs(dx)>Math.abs(dy)*1.2)revealDraftSwipe(dx<0);
 },{passive:true});
 front.addEventListener('touchcancel',()=>{active=false},{passive:true});
 $('draftSwipeMore').addEventListener('click',()=>revealDraftSwipe(!draftSwipeOpen));
 $('discardDraftBtn').addEventListener('click',discardCurrentDraft);
}
function snapshotCurrentDraft(){
 return {form:clone(form),step,maxStageReached,partSearch,editId,
         tempEdit:tempEdit?clone(tempEdit):null,focusBookmark:focusBookmark?clone(focusBookmark):null};
}
function restoreCurrentDraft(snapshot){
 form=clone(snapshot.form);step=snapshot.step;maxStageReached=snapshot.maxStageReached;
 partSearch=snapshot.partSearch;editId=snapshot.editId;
 tempEdit=snapshot.tempEdit?clone(snapshot.tempEdit):null;
 focusBookmark=snapshot.focusBookmark?clone(snapshot.focusBookmark):null;
}
function draftSignature(){return JSON.stringify({form,step,partSearch,editId,tempEdit});}
// Wait for IDB transaction completion before declaring that a draft has been
// discarded. This prevents a refresh from resurrecting the previous draft.
function putDraftDurably(snapshot){
 return new Promise((resolve,reject)=>{
  const tx=db.transaction('metadata','readwrite');
  tx.objectStore('metadata').put({key:'activeDraft',value:snapshot});
  tx.oncomplete=()=>{persistedDraft=snapshot;resolve()};
  tx.onerror=()=>reject(tx.error||new Error('草稿写入失败'));
  tx.onabort=()=>reject(tx.error||new Error('草稿写入被中止'));
 });
}
async function discardCurrentDraft(){
 if(draftDiscardBusy||savingRecord)return;
 draftDiscardBusy=true;revealDraftSwipe(false);
 if(!editId&&!tempEdit&&!partSearch&&!unidentified(form)&&!['col','row','level','slot','partition','suffix','erp','partNo','partKey','lengthCm','widthCm','heightCm','weightKg','qty','note'].some(k=>String(form[k]??'').trim())){
  draftDiscardBusy=false;showToast('当前没有未完成的盘点项');return;
 }
 const before=snapshotCurrentDraft();
 const wasEditing=Boolean(before.editId);
 const initialFloor=Number(before.tempEdit?.originalForm?.floor)||Number(before.form.floor)||workingFloor||0;
 clearTimeout(draftTimer);clearTimeout(searchTimer);
 form=empty();form.floor=validFloor(initialFloor)?Number(initialFloor):0;
 step=form.floor?STAGE.col:STAGE.floor;maxStageReached=0;
 editId=null;tempEdit=null;partSearch='';focusBookmark=null;
 const emptyDraft=savedDraft(),emptySignature=draftSignature();
 try{
  await putDraftDurably(emptyDraft);
  if(wasEditing)go('history');else{go('count');renderStep()}
  offerUndo(wasEditing?'已放弃本次修改，原记录不变':'当前草稿已删除',async()=>{
   if(draftSignature()!==emptySignature){showToast('已有新的输入，未覆盖当前草稿');return}
   restoreCurrentDraft(before);
   try{await putDraftDurably(savedDraft())}catch(e){showToast('草稿已恢复到页面，但本地备份失败');throw e}
   go('count');renderStep();
   if(before.focusBookmark)restoreReturnPoint(before.focusBookmark);
   showToast('草稿已恢复');
  });
 }catch(e){
  restoreCurrentDraft(before);
  go('count');renderStep();
  showToast('删除失败，草稿仍保留：'+(e?.message||e));
 }finally{draftDiscardBusy=false}
}

function revealRecordSwipe(row,open){
 if(openSwipeRecord&&openSwipeRecord!==row){openSwipeRecord.classList.remove('swipe-open');openSwipeRecord=null}
 row.classList.toggle('swipe-open',Boolean(open));
 if(open)openSwipeRecord=row;
 else if(openSwipeRecord===row)openSwipeRecord=null;
}
function renderHistory(){
 const list=$('recordsList');list.replaceChildren();openSwipeRecord=null;
 for(const r of [...records].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))){
  const row=element('div',{class:'swipe-record'});
  const controls=element('div',{class:'swipe-actions'});
  controls.append(
   element('button',{type:'button',class:'swipe-edit','aria-label':`编辑 ${r.location} ${r.partNo||r.erp}`,onclick:()=>editRecord(r)},'编辑'),
   element('button',{type:'button',class:'swipe-delete','aria-label':`删除 ${r.location} ${r.partNo||r.erp}`,onclick:()=>deleteRecord(r)},'删除')
  );
  const e=element('div',{class:'rec swipe-front',tabindex:'0'}),top=element('div',{class:'top'});
  top.append(element('strong',{},r.location),element('b',{},r.qty+' 个'));
  const more=element('button',{class:'swipe-more',type:'button','aria-label':'展开编辑和删除操作','aria-expanded':'false',onclick:()=>{revealRecordSwipe(row,!row.classList.contains('swipe-open'));more.setAttribute('aria-expanded',String(row.classList.contains('swipe-open')))}},'⋯');
  top.append(more);
  e.append(top,element('div',{class:'meta'},`${unidentified(r)?'无编号 · 待识别':`Part No.: ${r.partNo||'—'} · ERP: ${r.erp||'—'}`}\n${r.physicalFloor?r.physicalFloor+'F · ':''}${r.worker} · ${r.updatedAt.slice(0,16).replace('T',' ')}${[r.lengthCm,r.widthCm,r.heightCm,r.weightKg].some(v=>v!==null&&v!==undefined&&v!=='')?'\n长×宽×高：'+[r.lengthCm,r.widthCm,r.heightCm].map(v=>v??'—').join('×')+' cm，重量 '+(r.weightKg??'—')+' kg':''} ${r.note?'\n备注：'+r.note:''}`));
  e.querySelector('.meta').style.whiteSpace='pre-line';
  row.append(controls,e);list.append(row);
  let startX=0,startY=0,activeTouch=false;
  row.addEventListener('touchstart',ev=>{if(ev.touches.length!==1)return;startX=ev.touches[0].clientX;startY=ev.touches[0].clientY;activeTouch=true},{passive:true});
  row.addEventListener('touchend',ev=>{if(!activeTouch||!ev.changedTouches.length)return;activeTouch=false;const dx=ev.changedTouches[0].clientX-startX,dy=ev.changedTouches[0].clientY-startY;if(Math.abs(dx)>45&&Math.abs(dx)>Math.abs(dy)*1.2){revealRecordSwipe(row,dx<0);more.setAttribute('aria-expanded',String(dx<0))}},{passive:true});
  e.addEventListener('keydown',ev=>{if(ev.key==='ArrowLeft'){revealRecordSwipe(row,true);more.setAttribute('aria-expanded','true')}else if(ev.key==='ArrowRight'||ev.key==='Escape'){revealRecordSwipe(row,false);more.setAttribute('aria-expanded','false')}});
 }
 if(!records.length)list.append(element('p',{class:'muted'},'还没有本地盘点记录。'));
}
function editRecord(r){form={...empty(),...r.locationFields,floor:Number(r.physicalFloor)||floorFromLevel(r.locationFields?.level)||workingFloor,erp:r.erp,partNo:r.partNo,partName:r.partName,noPartId:unidentified(r),lengthCm:r.lengthCm??'',widthCm:r.widthCm??'',heightCm:r.heightCm??'',weightKg:r.weightKg??'',qty:String(r.qty),mode:r.mode,originalLocation:r.originalLocation,note:r.note};editId=r.id;partSearch='';step=STAGE.part;maxStageReached=STAGE.note;tempEdit=null;go('count')}

function laterTimestamp(previous){
 const prior=Date.parse(previous||'');return new Date(Math.max(Date.now(),Number.isFinite(prior)?prior+1:0)).toISOString();
}
function showDeletionUndo(tombstone){
 const saved={id:tombstone.id,updatedAt:tombstone.updatedAt};
 offerUndo(`已删除 ${tombstone.location} · ${tombstone.partNo||tombstone.erp||'零件'}`,async()=>{
  const r=await req('records','get',saved.id);
  if(!r||!r.deleted||r.updatedAt!==saved.updatedAt){showToast('记录状态已变化，无法撤销');return}
  await req('records','put',{...r,deleted:false,updatedAt:laterTimestamp(r.updatedAt)});
  await load();renderHistory();showToast('删除已撤销');
 });
}
const deletionInProgress=new Set();
async function deleteRecord(r){
 if(deletionInProgress.has(r.id))return;deletionInProgress.add(r.id);
 try{
  const old=await req('records','get',r.id);if(!old||old.deleted)return;
  const tombstone={...old,deleted:true,updatedAt:laterTimestamp(old.updatedAt)};
  await req('records','put',tombstone);await load();renderHistory();showDeletionUndo(tombstone);
 }catch(e){console.error(e);showToast('删除失败，记录仍保留：'+(e?.message||e))}
 finally{deletionInProgress.delete(r.id)}
}

function download(name,obj){const blob=new Blob([JSON.stringify(obj,null,2)],{type:'application/json;charset=utf-8'});const url=URL.createObjectURL(blob);const a=element('a',{href:url,download:name});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000)}
async function exportRecords(){const raw=await all('records');const finished=await all('shelves');if(!raw.length&&!finished.length){showToast('尚无记录');return}const who=(safeLocalStorage.getItem('worker')||'employee').replace(/[^\w\u4e00-\u9fff-]/g,'_');const date=new Date().toISOString().slice(0,10);download(`stockcount_${date}_${who}.json`,{format:'hangcha-stockcount-export',version:2,exportedAt:new Date().toISOString(),snapshotId:meta.snapshotId||'',records:raw,shelfCompletions:finished});showToast('已生成 JSON 文件，请通过手机分享给电脑')}
function currentShelf(){const c=form.col||'';const r=form.row||'';return c&&r?c+r:''}
async function completeShelf(){const shelf=currentShelf();if(!shelf){showToast('请先选择列和货架号');return}const worker=$('worker').value.trim();const session=$('session').value.trim();if(!worker){showToast('请先填写盘点人');return}if(!confirm(`确认 ${currentFloor()}F · ${shelf} 的盘点已完成？\n这只是完成标记，不代表所有货物数量正确，也不阻止后续补盘。`))return;const id=crypto.randomUUID(),now=new Date().toISOString();await req('shelves','put',{id,shelf,physicalFloor:currentFloor(),worker,session,snapshotId:meta.snapshotId||'',completedAt:now,updatedAt:now,deleted:false});await load();showToast(`${currentFloor()}F · ${shelf} 已标记完成，导出时会一并提交`)}
function renderShelves(){const list=$('shelfList');if(!list)return;list.replaceChildren();for(const t of shelves.filter(x=>!x.deleted).sort((a,b)=>b.completedAt.localeCompare(a.completedAt)).slice(0,30)){const d=element('div',{class:'rec'});d.append(element('strong',{},`${t.physicalFloor?t.physicalFloor+'F · ':''}${t.shelf}`),element('p',{class:'mini muted'},`${t.worker} · ${t.session} · ${t.completedAt.slice(0,16).replace('T',' ')}`));d.append(element('button',{class:'tiny',onclick:async()=>{if(!confirm(`撤销 ${t.shelf} 的已完成标记？`))return;await req('shelves','put',{...t,deleted:true,updatedAt:new Date().toISOString()});await load();renderShelves()}},'撤销标记'));list.append(d)}}
function referenceCodes(values){
 return Array.isArray(values)?values.filter(value=>typeof value==='string').map(catalogSearchText).filter(Boolean):[];
}
async function importCatalog(file){
 if(!file)return;
 try{
  const data=JSON.parse(await file.text());
  if(data.format!=='hangcha-stockcount-catalog'||!Array.isArray(data.items))throw Error('库存文件格式不正确，请用电脑工具生成');
  if(data.items.length>120000)throw Error('库存行数超出安全限制');
  if(!confirm(`导入 ${data.items.length} 条参考记录？将替换本机参考，保留盘点记录。`))return;
  const rows=data.items.map((row,key)=>({
   key,erp:String(row.erp||''),partNo:String(row.partNo||''),
   name:typeof row.nameCn==='string'?row.nameCn:String(row.name||''),
   location:catalogSearchText(row.location),locations:referenceCodes(row.locations),
   legacyCodes:referenceCodes(row.legacyCodes),
   referenceNote:String(row.referenceNote||''),
   referenceLocationNote:String(row.referenceLocationNote||''),
   bookQty:row.bookQty??null,referenceDimensions:String(row.referenceDimensions||''),
   referenceWeight:String(row.referenceWeight||''),
  }));
  const tx=db.transaction(['catalog','metadata'],'readwrite');
  const store=tx.objectStore('catalog');
  store.clear();
  for(const row of rows)store.put(row);
  tx.objectStore('metadata').put({key:'catalogName',value:file.name});
  tx.objectStore('metadata').put({key:'snapshotId',value:data.snapshotId||''});
  await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});
  await load();
  showToast('库存基准已缓存在手机中，可离线联想');
 }catch(e){alert('导入失败：'+e.message)}
}
// Reloading the home screen before resuming must not replace the saved draft.
function persistOnLeave(){if(!db||!countStarted)return;if(wheelMode()&&!savingRecord)flushWheelEditors?.();persistDraft()}
async function init(){try{db=await openDB()}catch(e){alert('无法打开手机本地数据库（IndexedDB）。请确认不是无痕浏览，并在普通 Safari/Chrome 中重试。错误：'+(e?.message||e));return}try{await load()}catch(e){console.error('StockCount initialization failed:',e);alert('盘库 App 初始化失败（不一定是 IndexedDB 问题），请先备份已有记录，再检查版本或联系管理员。错误：'+(e?.message||e));return}for(const el of document.querySelectorAll('nav button[data-view]'))el.addEventListener('click',()=>{if(el.dataset.view==='count'&&!countStarted)startNew();else go(el.dataset.view)});if(typeof initCountProgress==='function')refreshAssignedProgress=initCountProgress();if(typeof initLocationLookup==='function')initLocationLookup(()=>catalog,()=>meta.catalogName);if(typeof initStockCodeScanner==='function')openStockCodeScanner=initStockCodeScanner(()=>catalog,selectPart);$('start').onclick=startNew;$('undoDelete').onclick=runUndo;initDraftSwipe();document.addEventListener('pointerdown',ev=>{if(openSwipeRecord&&!ev.target.closest('.swipe-record'))revealRecordSwipe(openSwipeRecord,false);if(draftSwipeOpen&&!ev.target.closest('#draftSwipe'))revealDraftSwipe(false)});$('catalogFile').onchange=e=>importCatalog(e.target.files[0]);$('nextBtn').onclick=next;$('finishBtn').onclick=saveDirect;$('completeShelf').onclick=completeShelf;$('skipBtn').onclick=()=>{if(step===STAGE.measure){step=STAGE.qty;renderStep();focusQuantityInput()}else stopLocation()};$('backBtn').onclick=backStep;$('changeFloor').onclick=()=>wheelMode()?openWheelLocation():switchTempEdit('floor');const mode=$('classicEntry');if(mode){mode.checked=!wheelMode();mode.onchange=()=>safeLocalStorage.setItem('stockcountEntryMode',mode.checked?'classic':'wheel')}for(const id of ['exportHome','exportHistory','exportSettings'])$(id).onclick=exportRecords;$('persistBtn').onclick=async()=>{if(!navigator.storage?.persist){$('persistStatus').textContent='当前浏览器不支持存储持久化请求';return}const yes=await navigator.storage.persist();$('persistStatus').textContent=yes?'浏览器已允许持久化存储（仍建议备份）':'浏览器未授予持久化，请频繁导出备份'};$('clearRecords').onclick=async()=>{if(!confirm('危险：这将删除本机全部盘点记录。确定已经备份到电脑？'))return;if(prompt('再次输入 DELETE 确认')!=='DELETE')return;const tx=db.transaction(['records','shelves'],'readwrite');tx.objectStore('records').clear();tx.objectStore('shelves').clear();await new Promise((r,j)=>{tx.oncomplete=r;tx.onerror=j});await load();showToast('本机盘点记录已清空')};$('worker').addEventListener('change',()=>safeLocalStorage.setItem('worker',$('worker').value.trim()));$('session').addEventListener('change',()=>safeLocalStorage.setItem('session',$('session').value.trim()));document.addEventListener('focusin',e=>noteInputFocus(e.target));document.addEventListener('keyup',e=>noteInputFocus(e.target));document.addEventListener('selectionchange',()=>noteInputFocus(document.activeElement));document.addEventListener('input',e=>{noteInputFocus(e.target);if($('count').classList.contains('active')){updateLocationView();refreshSaveAction();scheduleDraftSave()}});document.addEventListener('change',()=>{if($('count').classList.contains('active')){refreshSaveAction();scheduleDraftSave()}});window.addEventListener('pagehide',persistOnLeave);document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')persistOnLeave()});if('serviceWorker'in navigator&&location.protocol!=='file:')navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(()=>{});}
init();
