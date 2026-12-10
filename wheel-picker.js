/* Scroll-snap controls for the optional wheel workspace. */
'use strict';

function usesWheelPicker(){return safeLocalStorage.getItem('stockcountEntryMode')!=='classic'}

function countWheel(label,onSelect){
 const wheel=element('div',{class:'count-wheel',tabindex:'0',role:'spinbutton','aria-label':label});
 const shell=element('div',{class:'count-wheel-shell'});
 const title=element('span',{class:'count-wheel-label'},label);
 const wrap=element('div',{class:'count-wheel-field'});
 shell.append(wheel);wrap.append(title,shell);
 const rowHeight=40;
 let values=[],buttons=[],selected=0,disabled=false,timer;
 const nearest=()=>Math.min(values.length-1,Math.max(0,Math.round(wheel.scrollTop/rowHeight)));
 function paint(index){
  buttons.forEach((b,i)=>b.classList.toggle('wheel-centered',i===index));
 }
 function select(index){
  if(disabled||!values.length)return;
  clearTimeout(timer);
  wheel.scrollTop=index*rowHeight;
  if(index===selected){paint(index);return}
  selected=index;
  paint(index);
  wheel.setAttribute('aria-valuenow',String(index));
  wheel.setAttribute('aria-valuetext',buttons[index].textContent);
  onSelect(values[index]);
 }
 function settle(){
  if(wheel.isConnected&&wheel.offsetHeight&&!disabled&&values.length)select(nearest());
 }
 wheel.addEventListener('scroll',()=>{
  if(disabled||!values.length)return;
  const index=nearest();
  paint(index);
  clearTimeout(timer);
  if(index!==selected||Math.abs(wheel.scrollTop-index*rowHeight)>1)timer=setTimeout(settle,150);
 },{passive:true});
 wheel.addEventListener('keydown',event=>{
  const index={ArrowUp:()=>selected-1,ArrowDown:()=>selected+1,Home:()=>0,End:()=>values.length-1}[event.key];
  if(!index||disabled)return;
  event.preventDefault();select(Math.max(0,Math.min(values.length-1,index())));
 });
 function sync(next,value,enabled=true,display=v=>v||'—'){
  const changed=next.length!==values.length||next.some((v,i)=>v!==values[i]);
  const previous=values[selected];
  disabled=!enabled;
  wrap.classList.toggle('wheel-disabled',disabled);
  wheel.tabIndex=disabled?-1:0;
  wheel.setAttribute('aria-disabled',String(disabled));
  if(changed){
   values=next;
   buttons=values.map((v,i)=>element('button',{class:'count-wheel-option',type:'button',tabindex:'-1',onclick:()=>select(i)},display(v)));
   wheel.replaceChildren(...buttons);
  }
  if(changed||previous!==value||disabled){
   clearTimeout(timer);
   selected=Math.max(0,values.indexOf(value));
   wheel.scrollTop=selected*rowHeight;
   paint(selected);
  }
  for(const button of buttons)button.disabled=disabled;
  wheel.setAttribute('aria-valuemin','0');wheel.setAttribute('aria-valuemax',String(values.length-1));
  wheel.setAttribute('aria-valuenow',String(selected));wheel.setAttribute('aria-valuetext',buttons[selected].textContent);
 }
 return {wrap,sync,settle,recenter:()=>{wheel.scrollTop=selected*rowHeight}};
}

function setWheelLocation(field,value){
 if(form[field]===value)return;
 form[field]=value;
 if(!value)clearLocationDescendants(field);
 if(field==='col'&&value&&form.row&&Number(form.row)>maxShelfRow(value)){
  clearLocationDescendants('col');
  showToast('该列没有这个货架号，请重新选择');
 }
 const inferred=floorFromLevel(form.level);
 if(inferred)form.floor=inferred;
}

const CARGO_PANELS=[['零件','part'],['尺寸 / 重量','measure'],['数量','qty'],['备注','note']];
let flushWheelEditors=null;
let wheelReturnStage=null;

function renderWheelQuantity(host){
 host.append(blockTitle('实际数量','0 表示已检查但无货；小数可以手动输入。'));
 const box=element('div',{class:'wheel-qty'});
 host.append(box);
 const values=['',...Array.from({length:11},(_,i)=>String(i)),'manual'];
 let control;
 let manual=form.qty!==''&&!values.slice(0,-1).includes(String(form.qty));
 function mount(){
  box.replaceChildren();
  control=null;
  if(manual){
   box.append(entry(form.qty,'输入实际数量，例如 12.5',v=>{form.qty=v},'text','qty'));
   box.append(element('button',{class:'tiny',type:'button',onclick:()=>{manual=false;mount()}},'用转轮'));
   return;
  }
  control=countWheel('实际数量',value=>{
   if(value==='manual'){
    form.qty='';manual=true;mount();
   }else form.qty=value;
   refreshSaveAction();scheduleDraftSave();
  });
  box.append(control.wrap,element('button',{class:'tiny',type:'button',onclick:()=>{
   control.settle();manual=true;mount();box.querySelector('input')?.focus();
  }},'手动输入'));
  control.sync(values,String(form.qty),true,v=>v==='manual'?'手输':v||'—');
 }
 mount();
 return ()=>control?.settle();
}

function renderWheelWorkspace(host){
 const editingLocation=step<=STAGE.suffix;
 const cargo=editingLocation?STAGE.part:step;
 $('stepName').textContent=editingLocation?'库位':'货物';
 $('changeFloor').textContent='编辑库位';
 $('changeFloor').style.display=editingLocation?'none':'';
 let refreshCandidates,lookupTimer,settleQuantity;
 const controls=[];
 const update=()=>{
  updateLocationView();refreshSaveAction();scheduleDraftSave();
  clearTimeout(lookupTimer);
  if(refreshCandidates){
   const results=panel.querySelector('#partResults');
   results.inert=true;
   results.setAttribute('aria-busy','true');
   panel.querySelector('.search-count').textContent='正在更新库位候选…';
   lookupTimer=setTimeout(()=>{if(panel.isConnected)refreshCandidates()},700);
  }
 };
 if(editingLocation){
  const wrap=element('section',{class:'wheel-location panel','aria-label':'库位转轮'});
  const wheels=element('div',{class:'wheel-grid'});
  const extra=element('details',{class:'wheel-fine'});
  extra.open=Boolean(form.partition||form.suffix);
  extra.append(element('summary',{},'更细库位'));
  const fine=element('div',{class:'wheel-fine-fields'});
  const fallback=element('label',{class:'wheel-floor'},'未选高度 · 物理楼层');
  const floorSelect=element('select',{'aria-label':'短库位物理楼层'});
  for(const n of [0,1,2,3])floorSelect.append(element('option',{value:String(n)},n?`${n}F`:'请选择'));
  fallback.append(floorSelect);
  floorSelect.addEventListener('change',()=>{form.floor=Number(floorSelect.value);update()});
  const suffixLabel=element('label',{},'库位备注号');
  const suffix=element('input',{type:'text',placeholder:'选填',autocapitalize:'characters',autocomplete:'off','data-draft-field':'suffix'});
  suffix.value=form.suffix||'';
  suffixLabel.append(suffix);
  suffix.addEventListener('input',()=>{form.suffix=suffix.value.trim().toUpperCase();update()});
  const defs=[['col','列',()=>['',...'ABCDEFGHIJKLMNOP']],['row','货架号',()=>['',...Array.from({length:maxShelfRow(form.col)},(_,i)=>pad2(i+1))]],
   ['level','高度',()=>['',...Array.from({length:12},(_,i)=>pad2(i+1))]],['slot','箱号',()=>['',...BOX_NUMBERS]],['partition','箱层',()=>['','I','II','III']]];
  function sync(){
   const enabled=[true,Boolean(form.col),Boolean(form.row),Boolean(form.level),Boolean(form.slot)];
   for(const [i,[key,,values]] of defs.entries())controls[i].sync(values(),form[key],enabled[i]);
   fallback.hidden=Boolean(form.level)||!form.col;
   floorSelect.value=String(Number(form.floor)||0);
   suffix.disabled=!form.partition;
   if(suffix.value.trim().toUpperCase()!==form.suffix)suffix.value=form.suffix;
  }
  for(const [key,label] of defs){
   const control=countWheel(label,value=>{setWheelLocation(key,value);sync();update()});
   controls.push(control);
   (key==='partition'?fine:wheels).append(control.wrap);
  }
  fine.append(suffixLabel);extra.append(fine);
  extra.addEventListener('toggle',()=>{if(extra.open&&form.partition)controls[4].recenter()});
  wrap.append(wheels,fallback,extra);host.append(wrap);
  sync();
 }
 flushWheelEditors=()=>{
  for(const control of controls)control.settle();
  settleQuantity?.();
 };
 const tabs=element('div',{class:'wheel-cargo-tabs','aria-label':'货物信息'});
 for(const [label,key] of CARGO_PANELS){
  const target=STAGE[key];
  const tab=element('button',{type:'button',class:'wheel-cargo-tab','data-wheel-cargo':key,'aria-pressed':String(target===cargo),onclick:()=>openWheelCargo(target)});
  tab.append(element('strong',{},label),element('small',{},'—'));
  tabs.append(tab);
 }
 host.append(tabs);
 const panel=element('section',{class:'wheel-cargo','aria-label':TITLES[cargo]});
 host.append(panel);
 if(cargo===STAGE.qty)settleQuantity=renderWheelQuantity(panel);
 else refreshCandidates=renderCargoFields(panel,STEPS[cargo]);
}

function openWheelCargo(target){
 flushWheelEditors?.();
 wheelReturnStage=null;
 step=target;renderStep();window.scrollTo({top:0,behavior:'instant'});
}

function openWheelLocation(){
 if(step<=STAGE.suffix)return;
 flushWheelEditors?.();
 wheelReturnStage=step;
 step=STAGE.col;renderStep();window.scrollTo({top:0,behavior:'instant'});
}

function updateWheelTabs(){
 const part=form.partNo||form.erp||(unidentified(form)?'无编号':'');
 const measure=[form.lengthCm,form.widthCm,form.heightCm,form.weightKg].some(Boolean)?'已填':'';
 const summaries={part,measure,qty:form.qty,note:form.note?'已填':unidentified(form)?'必填':''};
 for(const tab of document.querySelectorAll('[data-wheel-cargo]')){
  const summary=tab.querySelector('small');
  const value=summaries[tab.dataset.wheelCargo]||'—';
  if(summary.textContent!==value)summary.textContent=value;
 }
 $('completeShelf').style.display=step<=STAGE.suffix&&currentShelf()&&validFloor(form.floor)?'inline-flex':'none';
}
