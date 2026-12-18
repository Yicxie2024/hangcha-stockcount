/* Read-only search over the already-loaded reference catalog. */
'use strict';

const catalogSearchKeys = new WeakMap();
const catalogSearchText = value => String(value ?? '').normalize('NFKC').trim().toUpperCase();
const catalogSearchCode = value => value.replace(/[^A-Z0-9]/g, '');

function catalogQuery(value) {
  const text = catalogSearchText(value);
  const code = /^[\x20-\x7e]+$/.test(text) ? catalogSearchCode(text) : '';
  return {text, code, words:text.split(/\s+/), ready:(code || text.replace(/\s/g, '')).length >= 2};
}

function catalogSearchFields(identifiers, names, notes) {
  const ids = identifiers.map(catalogSearchText).filter(Boolean);
  return {
    ids, codes:ids.map(catalogSearchCode).filter(Boolean),
    description:catalogSearchText(names.join(' ')),
    remarks:catalogSearchText(notes.join(' ')),
  };
}

function catalogFieldsForRow(row) {
  if (!catalogSearchKeys.has(row)) {
    catalogSearchKeys.set(row, catalogSearchFields(
      [row.erp, row.partNo, ...(row.legacyCodes || [])], [row.name], [row.referenceNote]
    ));
  }
  return catalogSearchKeys.get(row);
}

function catalogSearchRank(fields, query) {
  if (fields.ids.includes(query.text)) return 6;
  if (query.code && fields.codes.includes(query.code)) return 5;
  if (query.code && fields.codes.some(code => code.startsWith(query.code))) return 4;
  if (query.code && fields.codes.some(code => code.includes(query.code))) return 3;
  if (query.words.every(word => fields.description.includes(word))) return 2;
  if (query.words.every(word => fields.remarks.includes(word))) return 1;
  return 0;
}

function catalogLocations(row) {
  return row.locations?.length ? row.locations : String(row.location || '').split('/').filter(Boolean);
}

function initLocationLookup(getCatalog, getCatalogName) {
  const dialog = document.getElementById('locationLookup');
  const input = document.getElementById('lookupQuery');
  const status = document.getElementById('lookupStatus');
  const results = document.getElementById('lookupResults');
  const clear = document.getElementById('lookupClear');
  const back = document.getElementById('lookupBack');
  const viewport = window.visualViewport;
  const limit = 30;
  let indexedCatalog, index = [], selected = null, timer;

  function getIndex() {
    const source = getCatalog();
    if (source === indexedCatalog) return index;
    indexedCatalog = source;
    const groups = new Map();
    for (const [i, row] of source.entries()) {
      const erp = String(row.erp ?? '').trim(), part = String(row.partNo ?? '').trim();
      const name = String(row.name ?? '').trim();
      if (!erp && !part && !name) continue;
      const key = erp || part ? JSON.stringify([catalogSearchText(erp), catalogSearchText(part)]) : i;
      if (!groups.has(key)) {
        groups.set(key, {erp, part, legacyCodes:new Set(), names:new Set(), notes:new Set(),
                         locations:new Set(), locationNotes:new Set()});
      }
      const item = groups.get(key);
      if (name) item.names.add(name);
      if (row.referenceNote) item.notes.add(row.referenceNote);
      if (row.referenceLocationNote) item.locationNotes.add(row.referenceLocationNote);
      for (const alias of row.legacyCodes || []) item.legacyCodes.add(alias);
      const locationValues = [...catalogLocations(row), ...String(row.location || '').split('/')];
      for (const location of locationValues.map(catalogSearchText).filter(Boolean)) item.locations.add(location);
    }
    index = [...groups.values()].map(item => ({...item, search:catalogSearchFields(
      [item.erp, item.part, ...item.legacyCodes], [...item.names], [...item.notes]
    )}));
    return index;
  }

  function card(item, isDetail) {
    const entry = document.createElement('li');
    const body = document.createElement(isDetail ? 'div' : 'button');
    if (!isDetail) {
      body.type = 'button';
      body.addEventListener('click', () => {
        clearTimeout(timer);
        selected = item;
        input.blur();
        render();
        back.focus({preventScroll:true});
      });
    }
    const identity = document.createElement('strong');
    identity.textContent = [item.erp && `ERP ${item.erp}`, item.part && `Part No. ${item.part}`].filter(Boolean).join(' · ') || '无编号';
    body.append(identity);
    if (item.names.size) {
      const description = document.createElement('span');
      description.className = 'lookup-description';
      description.textContent = [...item.names].join(' / ');
      body.append(description);
    }
    const locations = document.createElement('span');
    locations.className = 'lookup-locations';
    const values = [...item.locations].sort();
    if (!isDetail && values.length > 3) values.splice(3, values.length, `另有 ${values.length - 3} 处`);
    if (!values.length) values.push(item.locationNotes.size ? [...item.locationNotes][0] : '参考基准未登记库位');
    for (const value of values) {
      const chip = document.createElement('span');
      chip.className = item.locations.size ? 'lookup-location' : 'muted';
      chip.textContent = value;
      locations.append(chip);
    }
    body.append(locations);
    if (isDetail) {
      for (const [label, values] of [['旧编码',item.legacyCodes],['库存备注',item.notes],
                                      ['原表库位写法',item.locationNotes]]) {
        if (!values.size) continue;
        const detail = document.createElement('span');
        detail.className = 'lookup-description';
        detail.textContent = `${label} · ${[...values].join(' / ')}`;
        body.append(detail);
      }
    }
    entry.append(body);
    return entry;
  }

  function render() {
    results.replaceChildren();
    results.scrollTop = 0;
    back.hidden = !selected;
    if (selected) {
      status.textContent = `${selected.locations.size} 个参考库位`;
      results.append(card(selected, true));
      return;
    }
    const query = catalogQuery(input.value);
    clear.disabled = !query.text;
    if (!getCatalog().length) {
      status.textContent = '本机暂无库存基准。可在首页导入库存 JSON。';
      return;
    }
    if (!query.ready) {
      status.textContent = '输入至少两字的 ERP、Part No.、旧编码、描述或库存备注。';
      return;
    }
    const matches = Array.from({length:6}, () => []);
    for (const item of getIndex()) {
      const score = catalogSearchRank(item.search, query);
      if (score) matches[score-1].push(item);
    }
    const best = matches[5].length ? matches[5] : matches[4].length ? matches[4] : matches.reverse().flat();
    const total = best.length;
    if (!total) {
      status.textContent = '库存基准中没有匹配项。';
      return;
    }
    status.textContent = total > limit ? `匹配 ${total} 项，显示前 ${limit} 项。请继续输入缩小范围。` : `匹配 ${total} 项`;
    results.append(...best.slice(0,limit).map(item => card(item, false)));
  }

  function updateViewport() {
    if (!dialog.open || !viewport) return;
    dialog.style.setProperty('--lookup-height', `${viewport.height}px`);
    dialog.style.setProperty('--lookup-top', `${viewport.offsetTop}px`);
  }
  document.getElementById('openLocationLookup').addEventListener('click', () => {
    document.getElementById('lookupSource').textContent = getCatalogName() || '本机库存基准';
    input.value = '';
    selected = null;
    dialog.showModal();
    updateViewport();
    render();
  });
  dialog.addEventListener('close', () => clearTimeout(timer));
  for (const event of ['resize', 'scroll']) viewport?.addEventListener(event, updateViewport);
  input.addEventListener('input', event => {
    event.stopPropagation();
    selected = null;
    clearTimeout(timer);
    timer = setTimeout(render, 100);
  });
  input.addEventListener('change', event => event.stopPropagation());
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    clearTimeout(timer);
    render();
    input.blur();
  });
  clear.addEventListener('click', () => {
    clearTimeout(timer);
    input.value = '';
    selected = null;
    render();
    input.focus();
  });
  back.addEventListener('click', () => {
    selected = null;
    render();
    results.querySelector('button')?.focus({preventScroll:true});
  });
}
