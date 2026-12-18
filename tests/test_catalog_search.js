const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '..', 'location-lookup.js'), 'utf8');
const search = vm.runInNewContext(source + '\n({catalogQuery,catalogSearchRank,catalogFieldsForRow,catalogLocations})');
const item = {
  erp:'91.00.00.000000001', partNo:'SYNTH-01', name:'测试油封',
  legacyCodes:['B0099991'], referenceNote:'纸盒标注 蓝标签',
  locations:['A010203','A010204'],
};
const fields = search.catalogFieldsForRow(item);
const rank = value => search.catalogSearchRank(fields, search.catalogQuery(value));
assert.equal(rank('Ｂ００９９９９１'), 6);
assert.equal(rank('SYNTH01'), 5);
assert.equal(rank('B0099'), 4);
assert.equal(rank('测试油封'), 2);
assert.equal(rank('纸盒 蓝标签'), 1);
assert.equal(rank('别的零件 0099991'), 0);
assert.equal(search.catalogQuery('轴').ready, false);
assert.deepEqual(search.catalogLocations(item), item.locations);
assert.deepEqual(Array.from(search.catalogLocations({location:'A010203/C0203'})), ['A010203','C0203']);
