const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');

const scripts = ['location-lookup.js','stockcode-ocr.js'].map(name=>readFileSync(join(__dirname,'..',name),'utf8'));
const {matchStockCode:match,stockCodeFragments:fragments} = vm.runInNewContext(
  scripts.join('\n')+'\n({matchStockCode,stockCodeFragments})'
);
const part = {erp:'91.00.00.000000001',partNo:'00-AB/01',legacyCodes:['B0099991'],referenceNote:'ONLY-A-NOTE'};
const other = {erp:'91.00.00.000000002',partNo:'GB/T 70.1-2000'};
const catalog = [part,other,{...part,location:'A010203'}];
const status = (text,source=catalog)=>match(text,source).status;
assert.equal(status('ＥＲＰ：９１．００．００．００００００００１'), 'matched');
assert.equal(status('ERP No.# 91.00.00.000000001\nPart No.\n00-AB/01'), 'matched');
assert.equal(status('Part No: GB/T 70.1-2000'), 'matched');
assert.equal(status('ERP: 91.00.00.000000001\nPart No: GB/T 70.1-2000'), 'conflict');
assert.equal(status('ERP: 91.00.00.000000001\nPart No: 00-AB/O1'), 'unknown');
assert.equal(status('ERP:\nPart No: 00-AB/01'), 'unknown');
assert.equal(status('Part No: 91.00.00.000000001'), 'unknown');
assert.equal(status('00-AB/01', [...catalog,{erp:'91.00.00.000000003',partNo:'00-AB/01'}]), 'ambiguous');
assert.equal(status('000001'), 'unknown');
assert.equal(status('0-AB/01'), 'unknown');
assert.equal(status('00AB01'), 'unknown');
assert.equal(status('GB/T 70.1–2000'), 'matched');
assert.equal(status('GB/T 70.1–2000', [...catalog,{erp:'91.00.00.000000003',partNo:'GB/T 70.1–2000'}]), 'ambiguous');
assert.equal(status('B0099991'), 'unknown');
assert.equal(status('ONLY-A-NOTE'), 'unknown');
assert.equal(status('00-AB/01\nGB/T 70.1-2000'), 'multipleLines');
assert.equal(status(' '), 'empty');

const code = 'AP152-710002-000';
const fieldCatalog = [...catalog,{erp:'91.07.06.910716120',partNo:code}];
const selected = line=>Array.from(fragments(line,fieldCatalog).filter(x=>x.selected),x=>x.selected);
assert.deepEqual(selected('8 cable AP152–710002–000'), ['AP152–710002–000']);
assert.deepEqual(selected('Order number: 91.07.06.910716120'), []);
assert.deepEqual(selected('Lokaties: A05-2-108'), []);
assert.deepEqual(selected('Part No: GB/T 70.1-2000'), ['PART NO: GB/T 70.1-2000']);
assert.deepEqual(selected('00-AB/01 and AP152-710002-000'), ['00-AB/01',code]);
assert.deepEqual(selected('PN AP152-710002-999'), ['AP152-710002-999']);
assert.equal(fragments('8 cable AP152–710002–000',fieldCatalog).map(x=>x.text).join(''), '8 cable AP152–710002–000');
