/* Read-only search over the already-loaded reference catalog. */
'use strict';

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

  const normalized = value => String(value ?? '').normalize('NFKC').trim().toUpperCase();
  const code = value => normalized(value).replace(/[^A-Z0-9]/g, '');
  function getIndex() {
    const source = getCatalog();
    if (source === indexedCatalog) return index;
    indexedCatalog = source;
    const groups = new Map();
    for (const [i, row] of source.entries()) {
      const erp = String(row.erp ?? '').trim(), part = String(row.partNo ?? '').trim();
      const name = String(row.name ?? '').trim();
      if (!erp && !part && !name) continue;
      const key = erp || part ? JSON.stringify([normalized(erp), normalized(part)]) : i;
      if (!groups.has(key)) {
        groups.set(key, {erp, part, codes:[code(erp),code(part)], names:new Set(), locations:new Set()});
      }
      const item = groups.get(key);
      if (name) item.names.add(name);
      for (const location of [row.location, ...(row.locations || [])]) {
        for (const value of normalized(location).split('/').map(s => s.trim()).filter(Boolean)) {
          item.locations.add(value);
        }
      }
    }
    index = [...groups.values()].map(item => ({...item, description:normalized([...item.names].join(' '))}));
    return index;
  }

  function rank(item, words, codeQuery) {
    if (codeQuery && item.codes.includes(codeQuery)) return 4;
    if (codeQuery && item.codes.some(value => value.startsWith(codeQuery))) return 3;
    if (codeQuery && item.codes.some(value => value.includes(codeQuery))) return 2;
    if (words.every(word => item.description.includes(word))) return 1;
    return 0;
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
    for (const value of item.locations.size ? [...item.locations].sort() : ['参考基准未登记库位']) {
      const chip = document.createElement('span');
      chip.className = item.locations.size ? 'lookup-location' : 'muted';
      chip.textContent = value;
      locations.append(chip);
    }
    body.append(locations);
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
    const query = normalized(input.value);
    clear.disabled = !query;
    if (!getCatalog().length) {
      status.textContent = '本机暂无库存基准。可在首页导入库存 JSON。';
      return;
    }
    if (!query) {
      status.textContent = '输入 ERP、Part No. 或零件描述。';
      return;
    }
    const codeQuery = code(query);
    const words = query.split(/\s+/);
    const matches = [[], [], [], []];
    let total = 0;
    for (const item of getIndex()) {
      const score = rank(item, words, codeQuery);
      if (!score) continue;
      total++;
      if (matches[score-1].length < limit) matches[score-1].push(item);
    }
    if (!total) {
      status.textContent = '库存基准中没有匹配项。';
      return;
    }
    status.textContent = total > limit ? `匹配 ${total} 项，显示前 ${limit} 项。请继续输入缩小范围。` : `匹配 ${total} 项`;
    results.append(...matches.reverse().flat().slice(0,limit).map(item => card(item, false)));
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
