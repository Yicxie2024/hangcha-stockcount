const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const source = name => readFileSync(join(__dirname,'..',name),'utf8');
const context = vm.createContext({assert});
vm.runInContext(source('location-lookup.js'),context);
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
 const progress=getCountScopeProgress(assigned.shelves,markers,[],'A','B');
 assert.deepEqual([progress.total,progress.done,progress.left],[63,3,60]);
 assert.equal(progress.remaining[1].shelves.includes('A01'),true);
 assert.equal(progress.remaining[1].shelves.includes('K02'),false);
 assert.equal(getCountScopeProgress(assigned.shelves,markers.slice(1),[],'A','B').done,3);
 assert.equal(getCountScopeProgress(assigned.shelves,markers.slice(2),[],'A','B').done,2);
 const count=(location,physicalFloor,options={})=>({location,physicalFloor,worker:'A',session:'B',...options});
 const earlierCount=count('A01',2,{qty:0});
 const moreCounts=[count('a010601-ii-r',2,{snapshotId:'previous-catalog'}),count('A010202',1),
  count('A020203',undefined,{locationFields:{level:'02'}}),count('A0304',1,{deleted:true}),
  count('A0405',2,{worker:'other'}),count('A05',3,{session:'other'}),count('K08',1),
  count('A',1),count('A06',undefined)];
 const counted=getCountScopeProgress(assigned.shelves,markers,[earlierCount,...moreCounts],'A','B');
 assert.deepEqual([counted.total,counted.done,counted.left],[63,5,58]);
 assert.equal(counted.remaining[0].shelves.includes('A02'),false);
 assert.equal(counted.remaining[1].shelves.includes('A01'),false);
 assert.equal(getCountScopeProgress(assigned.shelves,markers,[earlierCount],'A','B').done,4);
 assert.equal(getCountScopeProgress(assigned.shelves,markers,[{...earlierCount,deleted:true}],'A','B').done,3);
 const baseline=[
  {erp:'X',partNo:'PART',bookQty:20,locations:['A010201','A010202','A010202-I','A010601','K020501']},
  {erp:' x ',partNo:'part',bookQty:5,location:'A010203 / A010601'},
  {erp:'Y',bookQty:null,location:'A0103'},
  {erp:'Z',bookQty:'0.0',locations:['A0104','K010501']},
  {partNo:'OTHER',bookQty:1,locations:['A020207-I','K080501','A01','A0113','A010','备注']},
  {partNo:'PENDING',bookQty:1,locations:['A011201']},
  {name:'Unidentified entry',bookQty:2,locations:['A0301']},
 ];
 const weights=countBaselineShelfPoints(baseline);
 assert.deepEqual([...weights],[['1:A01',2],['2:A01',1],['2:K02',1],['1:A02',1],['2:K08',1],['3:A01',1]]);
 const weighted=getCountScopeProgress(assigned.shelves,[],[earlierCount,...moreCounts],'A','B',weights);
 assert.deepEqual([weighted.total,weighted.done,weighted.pointsTotal,weighted.pointsDone],[63,3,6,4]);
 assert.deepEqual(weighted.remaining.map(group=>group.pointsLeft),[0,1,1]);
 const marked=getCountScopeProgress(assigned.shelves,markers,[earlierCount],'A','B',weights);
 assert.deepEqual([marked.pointsTotal,marked.pointsDone],[6,5]);
 const removed=getCountScopeProgress(assigned.shelves,markers,[{...earlierCount,deleted:true}],'A','B',weights);
 assert.deepEqual([removed.pointsTotal,removed.pointsDone],[6,4]);
 const noPoints=getCountScopeProgress(['J01'],[mark('J01',1)],[],'A','B',weights);
 assert.deepEqual([noPoints.total,noPoints.done,noPoints.pointsTotal,noPoints.pointsDone],[3,1,0,0]);
`,context);
