/* Location edits must preserve cargo data and remain valid for existing exporters. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = name => fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const context = vm.createContext({assert,window:{localStorage:{getItem:()=>null}}});
vm.runInContext(source('location-lookup.js'),context);
vm.runInContext(source('wheel-picker.js'),context);
vm.runInContext(source('app.js').replace(/\binit\(\);\s*$/,''),context);
vm.runInContext(`
 showToast=()=>{};
 form={...empty(),floor:1,col:'A',row:'14',level:'03',slot:'07',partition:'II',suffix:'X',
       erp:'DEMO',partNo:'P',qty:'2.5',note:'keep',lengthCm:'8'};
 const cargo=()=>[form.erp,form.partNo,form.qty,form.note,form.lengthCm];
 const initial=cargo();
 setWheelLocation('level','09');
 assert.equal(canonical(form),'A140907-II-X');
 assert.equal(form.floor,3);
 assert.equal(recordValidationError(form),'');
 setWheelLocation('level','');
 assert.equal(canonical(form),'A14');
 assert.equal(form.floor,3);
 assert.equal(recordValidationError(form),'');
 setWheelLocation('col','F');
 assert.equal(canonical(form),'F');
 assert.equal(form.row,'');
 assert.deepEqual(cargo(),initial);
 assert.equal(recordValidationError(form),'');
 form.floor=0;
 assert.match(recordValidationError(form),/楼层/);

 workingFloor=3;
 lastLocation={...empty(),floor:3,col:'P',row:'14',level:'12',slot:'07',partition:'III',suffix:'X',
               erp:'DEMO',partNo:'P',qty:'2.5',note:'keep',lengthCm:'8'};
 const prefilled=nextCountForm(lastLocation);
 assert.equal(canonical(prefilled),'P141207-III-X');
 assert.equal(prefilled.floor,3);
 assert.deepEqual([prefilled.erp,prefilled.partNo,prefilled.qty,prefilled.note,prefilled.lengthCm],['','','','','']);
 assert.equal(hasUnfinishedInput({form:prefilled,step:STAGE.level}),false);
 assert.equal(hasUnfinishedInput({form:{...prefilled,slot:'06'},step:STAGE.level}),true);
 assert.equal(hasUnfinishedInput({form:{...prefilled,qty:'1'},step:STAGE.qty}),true);
 assert.equal(canonical(nextCountForm(lastLocation,2)),'');
 window.localStorage.getItem=()=> 'classic';
 assert.equal(canonical(nextCountForm(lastLocation)),'P14');
 window.localStorage.getItem=()=>null;

 const scope=referenceLocationScope({col:'A',row:'01',level:'02',slot:'03',partition:'I'});
 const reference=[
  {erp:'A',partNo:'T1',locations:['A010207','A010203-I','A010203-I-X','A010203-II']},
  {erp:'B',partNo:'T2',locations:['A010203','A010301','A0102']},
  {erp:'C',partNo:'T3',locations:['A010303','A0102030','B010203-I','A01']},
  {erp:'A',partNo:'T1',location:'A010203-III'},
 ];
 const hits=localPartCandidates(reference,scope);
 assert.equal(hits.count,2);
 const locations=hits.groups.map(group=>[...group.hits.values()].map(item=>[item.c.partNo,[...item.locations]]));
 assert.deepEqual(locations,[
  [['T1',['A010203-I']]],
  [['T1',['A010203-I-X','A010203-II','A010203-III']],['T2',['A010203']]],
  [['T1',['A010207']],['T2',['A0102']]],
 ]);
 assert.equal(locationMatch(reference[0],scope).rank,3);
`,context);
console.log('PASS: wheel locations, retained positions, location suggestion tiers and cargo preservation');
