/* Personal progress based on counted shelves and the loaded inventory reference. */
'use strict';

const countScopeFloors = [1,2,3];

function parseCountScope(value){
 const ranges=String(value||'').normalize('NFKC').toUpperCase().split(/[\n\r,;、]+/).map(x=>x.trim()).filter(Boolean);
 const shelves=new Set();
 for(const range of ranges){
  const match=range.match(/^([A-P])\s*(\d{1,2})(?:\s*[-–—~～到至]\s*([A-P])?\s*(\d{1,2}))?$/);
  if(!match)return {error:`范围「${range}」无效，例如 A01到A14。`};
  const [,col,first,endCol,last=first]=match;
  const from=Number(first),to=Number(last);
  if(endCol&&endCol!==col)return {error:`请将「${range}」按列分别填写。`};
  if(from<1||to<from||to>maxShelfRow(col))return {error:`「${range}」超出范围，${col} 列允许 01–${pad2(maxShelfRow(col))}，请从小到大填写。`};
  for(let row=from;row<=to;row++)shelves.add(col+pad2(row));
 }
 return {shelves:[...shelves].sort()};
}

function countBaselineShelfPoints(rows){
 const shelfParts=new Map();
 for(const row of rows){
  if(String(row.bookQty??'').trim()&&Number(row.bookQty)===0)continue;
  if(!String(row.erp??'').trim()&&!String(row.partNo??'').trim())continue;
  const identity=partIdentity(row);
  for(const location of catalogLocations(row)){
   const match=catalogSearchText(location).match(/^([A-P]\d{2})(\d{2})(?:\d{2})?(?:-[A-Z0-9-]+)?$/);
   if(!match)continue;
   const floor=floorFromLevel(match[2]);
   if(!floor)continue;
   const key=`${floor}:${match[1]}`;
   if(!shelfParts.has(key))shelfParts.set(key,new Set());
   shelfParts.get(key).add(identity);
  }
 }
 return new Map([...shelfParts].map(([key,parts])=>[key,parts.size]));
}

function getCountScopeProgress(shelfNames,markers,rows,worker,session,pointWeights=new Map()){
 const completed=new Set();
 for(const marker of markers){
  if(marker.deleted||marker.worker!==worker||marker.session!==session||!validFloor(marker.physicalFloor))continue;
  const match=String(marker.shelf||'').trim().toUpperCase().match(/^([A-P])(\d{1,2})$/);
  if(match)completed.add(`${Number(marker.physicalFloor)}:${match[1]}${pad2(match[2])}`);
 }
 for(const record of rows){
  if(record.deleted||record.worker!==worker||record.session!==session)continue;
  const shelf=String(record.location||'').trim().toUpperCase().match(/^[A-P]\d{2}(?=(?:\d{2}){0,2}(?:-|$))/)?.[0];
  const floor=validFloor(record.physicalFloor)?Number(record.physicalFloor):floorFromLevel(record.locationFields?.level);
  if(shelf&&floor)completed.add(`${floor}:${shelf}`);
 }
 let pointsTotal=0,pointsDone=0;
 const remaining=countScopeFloors.map(floor=>{
  const shelves=[];
  let pointsLeft=0;
  for(const shelf of shelfNames){
   const key=`${floor}:${shelf}`;
   const points=pointWeights.get(key)??0;
   pointsTotal+=points;
   if(completed.has(key)){
    pointsDone+=points;
   }else{
    shelves.push(shelf);
    pointsLeft+=points;
   }
  }
  return {floor,shelves,pointsLeft};
 });
 const total=shelfNames.length*countScopeFloors.length;
 const left=remaining.reduce((sum,group)=>sum+group.shelves.length,0);
 return {total,done:total-left,left,remaining,pointsTotal,pointsDone};
}

function initCountProgress(){
 const editor=$('countScope');
 if(!editor)return ()=>{};
 const input=$('countScopeInput'),save=$('countScopeSave'),status=$('countScopeStatus');
 const button=$('countProgressButton'),summary=$('countProgressSummary'),fill=$('countProgressFill');
 const dialog=$('countProgressDialog'),pending=$('countProgressRemaining');
 const identity=()=>{
  const worker=$('worker').value.trim(),session=$('session').value.trim();
  return {worker,session,key:'countScope:'+JSON.stringify([worker,session])};
 };
 let loadedKey,loadedValue,saving=false,progress;
 let indexedCatalog,pointWeights;

 function showEditorStatus(){
  const parsed=parseCountScope(input.value);
  const total=(parsed.shelves?.length||0)*countScopeFloors.length;
  const changed=input.value.trim()!==loadedValue;
  const message=parsed.error||(total?`共 ${total} 个盘点位置 · 每个货架按 3 层统计`:'');
  status.textContent=message;
  input.setAttribute('aria-invalid',String(Boolean(parsed.error)));
  save.disabled=saving||Boolean(parsed.error)||!changed||!identity().worker;
 }
 function showRemaining(){
  pending.replaceChildren();
  if(!progress.left){pending.append(element('p',{},'范围内的位置均已盘完。'));return}
  if(!progress.pointsTotal)pending.append(element('p',{class:'mini muted'},'范围内暂无基准点，当前按货架显示进度。'));
  for(const {floor,shelves,pointsLeft} of progress.remaining){
   if(!shelves.length)continue;
   const section=element('section');
   const points=progress.pointsTotal?` · ${pointsLeft} 个基准点`:'';
   section.append(element('h3',{},`${floor}F · 剩余 ${shelves.length} 处${points}`),
    element('p',{},shelves.join('、')));
   pending.append(section);
  }
 }
 function refresh(){
  const {worker,session,key}=identity();
  const saved=worker?String(meta[key]||''):'';
  if(key!==loadedKey||saved!==loadedValue){
   loadedKey=key;loadedValue=saved;input.value=saved;
  }
  showEditorStatus();
  const {shelves:shelfNames=[]}=parseCountScope(saved);
  if(shelfNames.length&&catalog!==indexedCatalog){
   pointWeights=countBaselineShelfPoints(catalog);
   indexedCatalog=catalog;
  }
  progress=getCountScopeProgress(shelfNames,shelves,records,worker,session,pointWeights);
  button.hidden=!progress.total;
  const {pointsTotal,pointsDone,done,total,left}=progress;
  const ratio=total?(pointsTotal?pointsDone/pointsTotal:done/total):0;
  const percent=Math.floor(ratio*1000)/10;
  summary.textContent=pointsTotal
   ?`基准进度 ${pointsDone}/${pointsTotal} · ${percent}% · 货架 ${done}/${total}`
   :`已盘完 ${done}/${total} · 剩余 ${left} · ${percent}%`;
  fill.style.width=`${ratio*100}%`;
  if(dialog.open)showRemaining();
 }
 editor.addEventListener('submit',async e=>{
  e.preventDefault();
  const {worker,key}=identity(),value=input.value.trim();
  if(!worker||saving||parseCountScope(value).error)return;
  saving=true;showEditorStatus();
  try{
   await new Promise((resolve,reject)=>{
    const tx=db.transaction('metadata','readwrite');
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error);
    tx.objectStore('metadata').put({key,value});
   });
   meta[key]=value;
   saving=false;refresh();
   showToast(value?'盘库范围已保存':'盘库范围已清空');
  }catch{
   saving=false;showEditorStatus();
   showToast('盘库范围保存失败，请重试');
  }
 });
 input.addEventListener('input',showEditorStatus);
 for(const id of ['worker','session'])$(id).addEventListener('change',refresh);
 button.addEventListener('click',()=>{showRemaining();dialog.showModal()});
 refresh();
 return refresh;
}
