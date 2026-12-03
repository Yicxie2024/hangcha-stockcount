/* Node-only logic regression; browser IndexedDB / Service Worker deployment needs device acceptance. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8').replace(/\binit\(\);\s*$/,'');
const store={worker:'TEST',session:'TEST-BATCH'};
const c=vm.createContext({console,assert,crypto:{randomUUID},setTimeout,clearTimeout,confirm:()=>true,
 document:{getElementById:id=>({value:store[id]||''}),body:{classList:{remove(){}}}},
 window:{localStorage:{getItem:k=>store[k],setItem:(k,v)=>store[k]=v}}});
vm.runInContext(source,c);
vm.runInContext(`
 const written=[];let toast='';
 refreshSaveAction=()=>{};renderStep=()=>{};scheduleDraftSave=()=>{};showSavedFeedback=()=>{};go=()=>{};showToast=s=>toast=s;
 req=async (table,action,data)=>{if(table==='records'&&action==='put'){written.push(clone(data));records=records.filter(r=>r.id!==data.id);records.push(clone(data));}};
 load=async()=>{};persistDraft=async()=>{persistedDraft=savedDraft()};
 const make=()=>({...empty(),floor:1,col:'A',row:'01',level:'04',qty:'3'});
 meta={snapshotId:'same-reference'};
`,c);
(async()=>{
 await vm.runInContext(`(async()=>{
  // Ordinary blank identity, even with notes, must not bypass explicit mode.
  form={...make(),note:'hose'};assert.ok(recordValidationError(form));
  // Old draft/record does not contain the new property; still valid.
  form={...make(),erp:'E1'};delete form.noPartId;assert.equal(recordValidationError(form),'');
  assert.equal(await saveRecord(),true);const old=clone(written[0]);assert.equal(old.erp,'E1');assert.equal(old.noPartId,undefined);
  form=make();step=STAGE.part;selectUnidentified();assert.equal(step,STAGE.measure);assert.equal(form.noPartId,true);
  assert.equal(form.erp,'');assert.equal(form.partNo,'');assert.ok(isFilledNode(nodeById('part'),form));
  form.note='  ';assert.ok(recordValidationError(form));assert.equal(await saveDirect(),false);assert.equal(written.length,1);
  form.note='black hose';form.lengthCm='20';form.weightKg='0.5';assert.equal(recordValidationError(form),'');
  const draft=savedDraft();assert.equal(draft.version,2);assert.equal(draft.form.noPartId,true);assert.equal(draft.form.note,'black hose');
  assert.equal(await saveDirect(),true);let raw=clone(written[1]);assert.equal(raw.noPartId,true);assert.equal(raw.erp,'');assert.equal(raw.partNo,'');assert.equal(raw.note,'black hose');assert.equal(raw.qty,3);assert.equal(raw.lengthCm,20);assert.equal(raw.weightKg,0.5);assert.equal(raw.snapshotId,'same-reference');assert.equal(form.noPartId,false);
  // Existing count remains unchanged after a new unidentified count.
  assert.equal(JSON.stringify(records.find(r=>r.id===old.id)),JSON.stringify(old));
  editRecord(raw);assert.equal(form.noPartId,true);assert.equal(form.note,'black hose');assert.equal(editId,raw.id);
  // Catalog selection clears the flag; revision keeps old identity evidence.
  selectPart({erp:'E2',partNo:'',name:'Hose'});assert.equal(form.noPartId,false);assert.equal(await saveRecord(),true);const revised=written[2];assert.equal(revised.id,raw.id);assert.equal(revised.noPartId,undefined);assert.equal(revised.revisions[0].noPartId,true);
  // No-ID form can be resumed from old-compatible draft schema.
  form={...make(),noPartId:true,note:'metal plate'};step=STAGE.note;await persistDraft();assert.equal(persistedDraft.form.noPartId,true);assert.equal(hasUnfinishedInput(persistedDraft),true);
  // An unidentified flag never coexists with an actual code.
  assert.ok(recordValidationError({...form,erp:'E3'}));
 })()`,c);
 console.log('PASS: existing record and draft compatibility, explicit no-ID mode, required note, dimensions and quantity, save, revision, flag reset');
})().catch(err=>{console.error(err);process.exitCode=1;});
