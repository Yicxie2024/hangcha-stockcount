/* Location edits must preserve cargo data and remain valid for existing exporters. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = name => fs.readFileSync(path.join(__dirname,'..',name),'utf8');
const context = vm.createContext({assert,window:{localStorage:{getItem:()=>null}}});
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
`,context);
console.log('PASS: wheel locations, partial floors, invalid descendants and cargo preservation');
