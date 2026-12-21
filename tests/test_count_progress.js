const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const source = name => readFileSync(join(__dirname,'..',name),'utf8');
const context = vm.createContext({assert});
vm.runInContext(source('count-progress.js'),context);
vm.runInContext(source('app.js').replace(/\binit\(\);\s*$/,''),context);
vm.runInContext(`
 const assigned=parseCountScope('Ａ０１到Ａ１４，K1到K7\\nA03-A05');
 assert.equal(assigned.shelves.length,21);
 assert.equal(parseCountScope('K01到A03').error.includes('按列'),true);
 assert.equal(parseCountScope('K07到K01').error.includes('范围'),true);
 assert.equal(parseCountScope('F07到F09').error.includes('01–08'),true);
 assert.equal(parseCountScope('K00到K04').error.includes('范围'),true);
 const mark=(shelf,physicalFloor,options={})=>({shelf,physicalFloor,worker:'A',session:'B',...options});
 const markers=[mark('A01',1),mark('a1','1'),mark('A01',2,{deleted:true}),mark('A01',3),
  mark('K02',2,{snapshotId:'previous-catalog'}),mark('K02',1,{worker:'other'}),mark('K03',1,{session:'other'}),
  mark('K08',1),mark('A01',0)];
 const progress=getCountScopeProgress(assigned.shelves,markers,'A','B');
 assert.deepEqual([progress.total,progress.done,progress.left],[63,3,60]);
 assert.equal(progress.remaining[1].shelves.includes('A01'),true);
 assert.equal(progress.remaining[1].shelves.includes('K02'),false);
 assert.equal(getCountScopeProgress(assigned.shelves,markers.slice(1),'A','B').done,3);
 assert.equal(getCountScopeProgress(assigned.shelves,markers.slice(2),'A','B').done,2);
`,context);
