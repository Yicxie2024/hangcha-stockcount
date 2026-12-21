const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');

const scripts = ['location-lookup.js','stockcode-ocr.js'].map(name=>readFileSync(join(__dirname,'..',name),'utf8'));
const {matchStockCode:match,matchLiveStockCode,stockCodeQuadIsUsable,stockCodeQuadProjection} = vm.runInNewContext(
  scripts.join('\n')+'\n({matchStockCode,matchLiveStockCode,stockCodeQuadIsUsable,stockCodeQuadProjection})'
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
assert.equal(status('00AB01'), 'matched');
assert.equal(status('ERP: 910000000000001'), 'matched');
assert.equal(status('00★AB：01'), 'matched');
assert.equal(status('００＿ＡＢ：０１'), 'matched');
assert.equal(status('00 AB / 01'), 'matched');
assert.equal(status('00-AB'), 'unknown');
assert.equal(status('00-BA/01'), 'unknown');
assert.equal(status('GB/T 70.1–2000'), 'matched');
assert.equal(status('GB/T 70.1–2000', [...catalog,{erp:'91.00.00.000000003',partNo:'GB/T 70.1–2000'}]), 'ambiguous');
assert.equal(status('B0099991'), 'unknown');
assert.equal(status('ONLY-A-NOTE'), 'unknown');
assert.equal(status('00-AB/01\nGB/T 70.1-2000'), 'multipleLines');
assert.equal(status(' '), 'empty');

const code = 'AP152-710002-000';
const fieldCatalog = [...catalog,{erp:'91.07.06.910716120',partNo:code}];
assert.equal(status('AP152', fieldCatalog), 'unknown');
assert.equal(status('8 cable AP152–710002–000', fieldCatalog), 'unknown');
assert.equal(status('AP152–710002–000', fieldCatalog), 'matched');
assert.equal(status('Order number: 91.07.06.910716120', fieldCatalog), 'unknown');
assert.equal(status('Lokaties: A05-2-108', fieldCatalog), 'unknown');

const live = (text,source=fieldCatalog)=>matchLiveStockCode(text,source);
assert.equal(live('ERP: 910706910716120').row,fieldCatalog.at(-1));
assert.equal(live('Cable (AP152@710002★000)').row,fieldCatalog.at(-1));
assert.equal(live('Cable AP152710002000').row,fieldCatalog.at(-1));
assert.equal(live('AP152 710002 000').row,fieldCatalog.at(-1));
assert.equal(live('Part No: GBT7012000').row,other);
assert.equal(live('Cable AP152 710002 000').row,fieldCatalog.at(-1));
assert.equal(live('Cable AP152 / 710002 : 000').row,fieldCatalog.at(-1));
assert.equal(live('AP152 cable 710002 000').status,'unknown');
assert.equal(live('AP152-710002').status,'unknown');
assert.equal(live('ap152-710002-000:0%').status,'unknown');
assert.equal(live('ERP: AP152-710002-000').status,'unknown');
assert.equal(live('Your order number: AP152710002000').status,'unknown');
assert.equal(live('Your-order_no: AP152710002000').status,'unknown');
assert.equal(live('Order# AP152710002000').status,'unknown');
assert.equal(live('Lokaties: AP152710002000').status,'unknown');
assert.equal(live('Order number:\nAP152710002000').status,'unknown');
assert.equal(live('Cable AP152710002000 00AB01').status,'ambiguous');
const collision = [...fieldCatalog,{erp:'91.00.00.000000003',partNo:'AP152710002000'}];
assert.equal(status('AP152710002000',collision),'ambiguous');
assert.equal(status('AP152-710002-000',collision),'ambiguous');
assert.equal(live('Cable AP152@710002★000',collision).status,'ambiguous');
assert.equal(live('ERP: 910706910716120',collision).row,fieldCatalog.at(-1));

const quad = [{x:.12,y:.21},{x:.81,y:.08},{x:.89,y:.45},{x:.08,y:.71}];
assert.equal(stockCodeQuadIsUsable(quad,1000,800),true);
assert.equal(stockCodeQuadIsUsable([quad[0],quad[2],quad[1],quad[3]],1000,800),false);
assert.equal(stockCodeQuadIsUsable([quad[0],quad[0],quad[2],quad[3]],1000,800),false);

const projection = stockCodeQuadProjection(quad);
for (const [i,[u,v]] of [[0,0],[1,0],[1,1],[0,1]].entries()) {
  const weight = 1+projection.perspectiveX*u+projection.perspectiveY*v;
  const x = (projection.originX+projection.alongX*u+projection.downX*v)/weight;
  const y = (projection.originY+projection.alongY*u+projection.downY*v)/weight;
  assert.ok(Math.abs(x-quad[i].x)<1e-10);
  assert.ok(Math.abs(y-quad[i].y)<1e-10);
}
