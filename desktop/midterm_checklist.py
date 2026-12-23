"""Offline stocktake review. The only writes are new PDF checklists."""
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from itertools import combinations
import json
from pathlib import Path
import re
import shutil
import tempfile
import unicodedata

from merge_manager import location_tokens, overlap_tokens
from stockcount import DEFAULT_HEADERS, header_norm, norm, timekey, valid_quantity


@dataclass(frozen=True, order=True)
class Location:
    floor: int
    code: str
    tokens: tuple

    @classmethod
    def parse(cls, code, floor=None):
        code = unicodedata.normalize('NFKC', norm(code))
        if floor is None:
            match = re.match(r'^[A-P]\d{2}(\d{2})', code)
            if not match:
                raise ValueError(f'库位缺少楼层：{code}')
            floor = (int(match[1]) - 1) // 4 + 1
        return cls(floor, code, location_tokens(code, floor))

    @property
    def shelf(self):
        return self.floor, self.code[:3]

    @property
    def label(self):
        return f'{self.floor}F · {self.code}'

    def overlaps(self, other):
        return self.floor == other.floor and overlap_tokens(self.tokens, other.tokens)

    def contains(self, other):
        return self.overlaps(other) and len(self.tokens) <= len(other.tokens)


@dataclass(frozen=True)
class Reference:
    erp: str
    part: str
    locations: tuple
    quantity: Decimal | None
    uncertain: bool


@dataclass(frozen=True)
class Finding:
    locations: tuple
    material: str
    old: Decimal | None
    counted: Decimal | None
    action: str
    workers: frozenset = frozenset()
    administrator: bool = False


def identifier(value):
    return unicodedata.normalize('NFKC', norm(value))


def employee(value):
    return ' '.join(unicodedata.normalize('NFKC', str(value or '')).split()).casefold()


def parse_assignments(text):
    """One line per employee: name, A01-A14, 2F K01-K07."""
    assignments = defaultdict(set)
    names = {}
    for line in text.splitlines():
        if not line.strip():
            continue
        name, *ranges = re.split(r'[,，、;；]', line)
        name = name.strip()
        if not name or not ranges:
            raise ValueError(f'分工须填写姓名及范围，例如 李雷，A01到A14：{line}')
        key = employee(name)
        names.setdefault(key, name)
        for value in ranges:
            match = re.fullmatch(r'(?:(1|2|3)F\s*)?([A-P])(\d{1,2})(?:\s*[-–—~到至]\s*([A-P])?(\d{1,2}))?',
                                 identifier(value))
            if not match:
                raise ValueError(f'分工范围无效：{value}')
            floor, col, start, end_col, end = match.groups()
            last = int(end or start)
            if end_col not in (None, col) or last < int(start):
                raise ValueError(f'请按同一货架列、从小到大填写范围：{value}')
            for row in range(int(start), last + 1):
                for f in (int(floor),) if floor else (1, 2, 3):
                    location = Location.parse(f'{col}{row:02}', f)
                    assignments[location.shelf].add(key)
    return assignments, names


def read_phone_exports(paths, allow_mixed=False):
    versions = ({}, {})
    names = {}
    for path in paths:
        doc = json.loads(path.read_text(encoding='utf-8-sig'))
        if not isinstance(doc, dict) or doc.get('format') != 'hangcha-stockcount-export' or doc.get('version') != 2:
            raise ValueError(f'请选择手机导出的 v2 JSON：{path.name}')
        for field, selected in zip(('records', 'shelfCompletions'), versions):
            entries = doc.get(field, [] if field == 'shelfCompletions' else None)
            if not isinstance(entries, list):
                raise ValueError(f'记录格式无效：{path.name} / {field}')
            for row in entries:
                if not isinstance(row, dict) or not isinstance(row.get('id'), str) or not row['id']:
                    raise ValueError(f'缺少记录 ID：{path.name}')
                if not isinstance(row.get('updatedAt'), str) or type(row.get('deleted', False)) is not bool:
                    raise ValueError(f'记录时间或删除标记无效：{path.name} / {row["id"]}')
                stamp = timekey(row['updatedAt'])
                prior = selected.get(row['id'])
                if not prior or stamp > prior[0]:
                    selected[row['id']] = (stamp, row, False)
                elif stamp == prior[0] and row != prior[1]:
                    selected[row['id']] = (stamp, prior[1], True)

    for collection in versions:
        for _, row, conflicting in collection.values():
            if conflicting:
                raise ValueError(f'同 ID、同时间的记录内容不同：{row["id"]}')
    records, marks = ([row for _, row, _ in collection.values() if not row.get('deleted')]
                      for collection in versions)
    live = records + marks
    if not live:
        raise ValueError('所选文件没有有效盘点记录或货架完成标记')
    sessions = {str(row.get('session') or '').strip() for row in live}
    if len(sessions) != 1 or '' in sessions:
        raise ValueError('请选择同一次盘库、批次名相同的员工文件')
    references = {str(row.get('snapshotId') or '') for row in live}
    if len(references) > 1 and not allow_mixed:
        raise ValueError('发现多个参考基准。确认文件属于同一次实盘后，勾选允许混用参考基准。')
    for row in live:
        worker = row.get('worker')
        if not employee(worker) or type(row.get('physicalFloor')) is not int:
            raise ValueError(f'记录缺少员工或楼层：{row["id"]}')
        names.setdefault(employee(worker), str(worker).strip())
    for row in records:
        if not valid_quantity(row.get('qty')):
            raise ValueError(f'盘点数量无效：{row["id"]}')
    closed = {}
    for row in marks:
        location = Location.parse(row.get('shelf'), row['physicalFloor'])
        if len(location.tokens) != 2:
            raise ValueError(f'完成标记须指定货架号：{row["id"]}')
        closed.setdefault(location.shelf, set()).add(employee(row['worker']))
    return records, closed, names


def load_reference(path):
    from openpyxl import load_workbook

    aliases = {
        'erp': (DEFAULT_HEADERS['erp'], 'ERP', 'ERP编号', '物料编号', '物料编码'),
        'partNo': (DEFAULT_HEADERS['partNo'], 'Part No.', 'Part No', '图号', '零件号'),
        'location': (DEFAULT_HEADERS['location'], '库位', '库位号', '库位编码', '货架号', 'Rack No'),
        'stock': (DEFAULT_HEADERS['stock'], '库存数量', '库存'),
        'floor': ('物理楼层', '楼层'),
    }
    wanted = {name: {header_norm(s) for s in values} for name, values in aliases.items()}
    book = load_workbook(path, read_only=True, data_only=True)
    try:
        sheet = next((book[name] for name in ('库存已有备件', '库存表') if name in book.sheetnames), None)
        if sheet is None:
            if len(book.sheetnames) != 1:
                raise ValueError('旧库存 Excel 须包含「库存已有备件」或「库存表」')
            sheet = book.active
        rows = sheet.iter_rows(values_only=True)
        for _, row in zip(range(15), rows):
            headers = [header_norm(value) for value in row]
            matches = {name: [i for i, label in enumerate(headers) if label in keys]
                       for name, keys in wanted.items()}
            if matches['location'] and matches['stock'] and (matches['erp'] or matches['partNo']):
                if any(len(indexes) > 1 for indexes in matches.values()):
                    raise ValueError('旧库存 Excel 表头重复，请确认库存、库位和物料编号列')
                columns = {name: hits[0] for name, hits in matches.items() if hits}
                break
        else:
            raise ValueError('未找到库存表头，需要 ERP 或 Part No.、库位和库存数量')
        result = []
        for row in rows:
            values = {name: row[i] for name, i in columns.items()}
            erp, part = identifier(values.get('erp')), identifier(values.get('partNo'))
            if not (erp or part):
                continue
            floor_text = identifier(values.get('floor')).removesuffix('F')
            floor = int(floor_text) if floor_text in ('1', '2', '3') else None
            raw_location = identifier(values['location'])
            assigned = set()
            uncertain = not raw_location or bool(floor_text and floor is None)
            previous_box = ''
            for code in filter(None, re.split(r'\s*[/,;、|\r\n]+\s*', raw_location)):
                if previous_box and code in ('I', 'II', 'III', '-I', '-II', '-III'):
                    code = f'{previous_box}-{code.lstrip("-")}'
                try:
                    location = Location.parse(code, floor)
                except ValueError:
                    uncertain = True
                    previous_box = ''
                else:
                    if len(location.tokens) >= 2:
                        assigned.add(location)
                    else:
                        uncertain = True
                    previous_box = location.code[:7] if len(location.tokens) >= 4 else ''
            locations = tuple(sorted(loc for loc in assigned
                                     if not any(other != loc and other.contains(loc) for other in assigned)))
            quantity = values['stock']
            result.append(Reference(erp, part, locations,
                                    Decimal(str(quantity)) if valid_quantity(quantity) else None,
                                    uncertain or not locations))
        if not result:
            raise ValueError('旧库存 Excel 没有可对比的物料')
        return result
    finally:
        book.close()


def analyze(reference, records, closed):
    """Use actual counts only. Unresolved duplicates never inflate compared quantities."""
    by_part = defaultdict(set)
    for row in reference:
        if row.erp and row.part:
            by_part[row.part].add(row.erp)
    documented_parts = set(by_part)
    for row in records:
        erp, part = identifier(row.get('erp')), identifier(row.get('partNo'))
        if erp and part and part not in documented_parts:
            by_part[part].add(erp)

    def identity(erp, part):
        if erp:
            return 'erp', erp
        if len(by_part[part]) == 1:
            return 'erp', next(iter(by_part[part]))
        return 'part', part

    history = defaultdict(list)
    for row in reference:
        history[identity(row.erp, row.part)].append(row)

    findings = []
    actual = defaultdict(list)
    blocked = defaultdict(list)
    unknown_locations = []
    by_shelf = defaultdict(list)
    for row in records:
        erp, part = identifier(row.get('erp')), identifier(row.get('partNo'))
        worker, quantity = employee(row['worker']), Decimal(str(row['qty']))
        material = ' / '.join(filter(None, (part, erp))) or str(row.get('note') or '无编号实物')
        try:
            location = Location.parse(row.get('location'), row['physicalFloor'])
        except ValueError:
            findings.append(Finding((), material, None, quantity, '核实库位', frozenset({worker}), True))
            if erp or part:
                blocked[identity(erp, part)].append(None)
            continue
        if len(location.tokens) < 2:
            findings.append(Finding((location,), material, None, quantity, '补充货架号', frozenset({worker}), True))
            if erp or part:
                blocked[identity(erp, part)].append(location)
            continue
        if (not erp and len(by_part[part]) > 1) or (erp and by_part[part] and erp not in by_part[part]):
            for candidate in by_part[part]:
                blocked['erp', candidate].append(location)
            if erp:
                blocked['erp', erp].append(location)
            findings.append(Finding((location,), material, None, quantity, '核实编号', frozenset({worker}), True))
            continue
        if not (erp or part) and not quantity:
            continue
        key = identity(erp, part) if erp or part else ('note', ' '.join(identifier(row.get('note')).split()))
        by_shelf[key, location.shelf].append((location, quantity, worker, material))

    for (key, _), group in by_shelf.items():
        duplicates = set()
        for (i, a), (j, b) in combinations(enumerate(group), 2):
            if a[2] != b[2] and a[0].overlaps(b[0]) and key[1]:
                duplicates.update((i, j))
        if duplicates:
            disputed = [group[i] for i in sorted(duplicates)]
            locations = tuple(sorted({r[0] for r in disputed}))
            workers = frozenset(r[2] for r in disputed)
            findings.append(Finding(locations, disputed[0][3], None, None, '核对重复盘点', workers))
            blocked[key].extend(locations)
            if key[0] == 'note':
                unknown_locations.extend(locations)
        for i, row in enumerate(group):
            if i in duplicates:
                continue
            if key[0] == 'note':
                unknown_locations.append(row[0])
                findings.append(Finding((row[0],), row[3], None, row[1], '核对无编号实物', frozenset({row[2]})))
            else:
                actual[key].append(row)

    for key, old_rows in history.items():
        if key[0] == 'part' and len(by_part[key[1]]) > 1:
            continue
        new_rows = actual[key]
        old_locations = {loc for old in old_rows for loc in old.locations}
        known_old_locations = old_locations and not any(old.uncertain for old in old_rows)

        def in_doubt(locations):
            return any(loc is None or any(loc.overlaps(scope) for scope in locations)
                       for loc in (*blocked[key], *unknown_locations))

        missing = []
        for old in old_rows:
            scopes = old.locations
            if old.uncertain or old.quantity is None:
                continue
            if any(a.overlaps(b) for sibling in old_rows if sibling is not old
                   for a in scopes for b in sibling.locations):
                continue
            matching = [row for row in new_rows if any(loc.contains(row[0]) for loc in scopes)]
            if in_doubt(scopes) or any(row[0].contains(loc) and row[0] != loc
                                      for row in new_rows for loc in scopes):
                continue
            closed_scope = all(loc.shelf in closed for loc in scopes)
            counted = sum((row[1] for row in matching), Decimal(0))
            material = ' / '.join(filter(None, (old.part, old.erp))) or key[1]
            workers = frozenset(row[2] for row in matching)
            if closed_scope and not matching and old.quantity > 0:
                missing.append(Finding(scopes, material, old.quantity, None, '查找实物', workers))
                continue
            delta = counted - old.quantity
            if (delta > 0 or closed_scope) and (abs(delta) >= 10 or
                    (abs(delta) >= 3 and abs(delta) * 100 >= old.quantity * 20) or
                    (old.quantity == 0 and counted > 0)):
                action = '重数' if len(scopes) == 1 else '复核多库位合计'
                findings.append(Finding(scopes, material, old.quantity, counted, action, workers))

        if missing and known_old_locations:
            outside = defaultdict(list)
            for row in new_rows:
                if not any(loc.overlaps(row[0]) for loc in old_locations):
                    outside[row[0]].append(row)
            if outside:
                old_labels = '、'.join(scope.label for item in missing for scope in item.locations)
                for loc, rows in sorted(outside.items()):
                    quantity = sum((row[1] for row in rows), Decimal(0))
                    if quantity > 0:
                        findings.append(Finding((loc,), rows[0][3], None, quantity, f'核对移位 · 原 {old_labels}',
                                                frozenset(row[2] for row in rows)))
        findings.extend(missing)
    return findings


def assign(findings, assignments):
    people = defaultdict(list)
    admin = []
    for finding in sorted(findings, key=lambda x: (not x.locations, x.locations, x.material, x.action)):
        owners = [assignments.get(loc.shelf, set()) for loc in finding.locations]
        candidates = set.union(*owners) if owners else set()
        if finding.administrator:
            admin.append(finding)
        elif len(candidates) == 1 and all(owners):
            people[next(iter(candidates))].append(finding)
        elif not candidates and len(finding.workers) == 1:
            people[next(iter(finding.workers))].append(finding)
        else:
            admin.append(finding)
    return people, admin


def export_checklists(workbook, exports, assignments_text, destination, allow_mixed=False):
    assignments, expected = parse_assignments(assignments_text)
    reference = load_reference(workbook)
    records, closed, received = read_phone_exports(exports, allow_mixed)
    people, admin = assign(analyze(reference, records, closed), assignments)
    names = received | expected
    missing = [expected[key] for key in sorted(expected.keys() - received.keys())]
    now = datetime.now()
    final = destination / now.strftime('盘库复核_%Y-%m-%d_%H%M%S_%f')
    temporary = Path(tempfile.mkdtemp(prefix='.盘库复核_', dir=destination))
    try:
        for index, key in enumerate(sorted(names), 1):
            name = names[key]
            clean_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', name).strip(' .')[:70] or '员工'
            write_pdf(temporary / f'{index:02d}_{clean_name}.pdf', name, now.date(),
                      people[key], '尚未收到该员工的有效盘点记录或货架完成标记' if key not in received else '')
        if admin or missing:
            write_pdf(temporary / '管理员_待分配.pdf', '管理员', now.date(), admin,
                      f'尚未收到有效盘点数据：{"、".join(missing)}' if missing else '')
        temporary.rename(final)
    finally:
        if temporary.exists():
            shutil.rmtree(temporary)
    return final, len(names), len(admin)


def write_pdf(path, name, day, findings, message=''):
    import os
    from xml.sax.saxutils import escape

    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.cidfonts import UnicodeCIDFont
    from reportlab.pdfbase.ttfonts import TTFont, TTFError
    from reportlab.platypus import Flowable, Paragraph, SimpleDocTemplate, Table, TableStyle

    font = 'StocktakeChinese'
    if font not in pdfmetrics.getRegisteredFontNames():
        fonts = Path(os.environ.get('WINDIR', 'C:/Windows')) / 'Fonts'
        for candidate in (fonts / 'msyh.ttc', fonts / 'simsun.ttc',
                          Path('/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc')):
            if candidate.is_file():
                try:
                    pdfmetrics.registerFont(TTFont(font, str(candidate), subfontIndex=0))
                    break
                except (OSError, TTFError, ValueError):
                    continue
        else:
            font = 'STSong-Light'
            if font not in pdfmetrics.getRegisteredFontNames():
                pdfmetrics.registerFont(UnicodeCIDFont(font))

    class Checkbox(Flowable):
        def __init__(self):
            super().__init__()
            self.width = self.height = 8

        def draw(self):
            self.canv.setStrokeColor(colors.HexColor('#707070'))
            self.canv.rect(0, 0, self.width, self.height)

    paper_width, paper_height = A4
    margin = 36
    line_width = paper_width - 2 * margin
    primary = colors.HexColor('#1e1e1e')
    secondary = colors.HexColor('#555555')
    rule = colors.HexColor('#cecece')
    body = ParagraphStyle('checklist', fontName=font, fontSize=9.5, leading=14, wordWrap='CJK', textColor=primary)
    label = ParagraphStyle('labels', parent=body, fontSize=9)
    title = ParagraphStyle('title', parent=body, fontSize=17, leading=22)

    def paragraph(text, style=body):
        return Paragraph(escape(' '.join(str(text).split())), style)

    def quantity(value):
        return '—' if value is None else format(value.normalize(), 'f')

    def page_header(canvas, document):
        canvas.setTitle(f'盘库复核清单 - {name}')
        canvas.setFillColor(primary)
        canvas.setFont(font, 17)
        canvas.drawString(margin, paper_height - 49, '盘库复核清单')
        canvas.setFillColor(secondary)
        canvas.setFont(font, 10)
        canvas.drawString(margin, paper_height - 68, f'{name[:75]}   ·   {day:%Y-%m-%d}   ·   待复核 {len(findings)} 项')
        canvas.setStrokeColor(rule)
        canvas.line(margin, 43, paper_width - margin, 43)
        canvas.drawRightString(paper_width - margin, 27, str(document.page))

    document = SimpleDocTemplate(str(path), pagesize=A4, leftMargin=margin, rightMargin=margin,
                                 topMargin=88, bottomMargin=54)
    content = []
    if message:
        content.append(paragraph(message))
    if findings:
        data = [[paragraph(cell, label) for cell in ('', '库位', '物料', '基准 / 实盘', '复核事项', '核实结果')]]
        for finding in findings:
            location = ' / '.join(loc.label for loc in finding.locations) or '—'
            quantities = f'{quantity(finding.old)} / {quantity(finding.counted)}'
            data.append([Checkbox(), paragraph(location), paragraph(finding.material), paragraph(quantities),
                         paragraph(finding.action), ''])
        # Frame padding consumes six points at each edge inside SimpleDocTemplate.
        widths = (21, 107, 108, 69, 119, line_width - 12 - (21 + 107 + 108 + 69 + 119))
        table = Table(data, colWidths=widths, repeatRows=1, splitInRow=1, hAlign='LEFT')
        table.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#f2f2f2')),
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('LEFTPADDING', (0, 0), (-1, -1), 5),
            ('RIGHTPADDING', (0, 0), (-1, -1), 5),
            ('TOPPADDING', (0, 0), (-1, -1), 8),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
            ('LINEBELOW', (0, 0), (-1, -1), 0.35, rule),
        ]))
        content.append(table)
    elif not message:
        content.append(paragraph('暂无待复核项', title))
    document.build(content, onFirstPage=page_header, onLaterPages=page_header)


def main():
    from concurrent.futures import ThreadPoolExecutor
    import tkinter as tk
    from tkinter import filedialog, messagebox, ttk

    root = tk.Tk()
    root.title('StockCount · 中期盘库复核')
    root.minsize(620, 340)
    frame = ttk.Frame(root, padding=18)
    frame.pack(fill='both', expand=True)
    frame.columnconfigure(1, weight=1)
    frame.rowconfigure(4, weight=1)
    paths = {}
    selected = {key: tk.StringVar(value='未选择') for key in ('baseline', 'exports', 'output')}
    status = tk.StringVar()
    mixed = tk.BooleanVar()

    def choose(key):
        if key == 'baseline':
            path = filedialog.askopenfilename(parent=root, filetypes=[('Excel', '*.xlsx *.xlsm')])
        elif key == 'exports':
            path = filedialog.askopenfilenames(parent=root, filetypes=[('员工 JSON', '*.json')])
        else:
            path = filedialog.askdirectory(parent=root, mustexist=True)
        if path:
            paths[key] = tuple(map(Path, path)) if key == 'exports' else Path(path)
            selected[key].set(f'已选 {len(path)} 份文件' if key == 'exports' else str(path))

    for row, (key, label) in enumerate((('baseline', '旧库存 Excel'), ('exports', '员工盘点 JSON'), ('output', 'PDF 输出文件夹'))):
        ttk.Label(frame, text=label).grid(row=row, column=0, sticky='w', pady=4)
        ttk.Entry(frame, textvariable=selected[key], state='readonly').grid(row=row, column=1, sticky='ew', padx=9)
        ttk.Button(frame, text='选择…', command=lambda k=key: choose(k)).grid(row=row, column=2)
    ttk.Label(frame, text='货架分工（每行一员工，例如 李雷，A01到A14，2F K01-K07）').grid(
        row=3, column=0, columnspan=3, sticky='w', pady=(12, 4))
    assignment = tk.Text(frame, height=5, width=56, wrap='word')
    assignment.grid(row=4, column=0, columnspan=3, sticky='nsew')
    ttk.Checkbutton(frame, text='允许同一次实盘使用不同参考基准', variable=mixed).grid(
        row=5, column=0, columnspan=3, sticky='w', pady=8)
    ttk.Label(frame, textvariable=status, wraplength=480).grid(row=6, column=0, columnspan=2, sticky='w')
    executor = ThreadPoolExecutor(max_workers=1)

    def collect(future):
        if not future.done():
            root.after(100, collect, future)
            return
        button.state(['!disabled'])
        try:
            output, employees, pending = future.result()
        except (OSError, ValueError, ImportError) as error:
            status.set('导出未完成')
            messagebox.showerror('导出未完成', str(error), parent=root)
        except Exception as error:
            status.set('导出未完成')
            messagebox.showerror('导出未完成', f'{type(error).__name__}：{error}', parent=root)
        else:
            status.set(f'已生成 {employees} 份员工清单 · 待管理员处理 {pending} 项')
            messagebox.showinfo('PDF 已导出', str(output), parent=root)

    def start():
        if paths.keys() != selected.keys():
            messagebox.showwarning('请选择文件', '请选择旧库存 Excel、员工 JSON 和输出文件夹。', parent=root)
            return
        button.state(['disabled'])
        status.set('正在核对并生成 PDF…')
        future = executor.submit(export_checklists, paths['baseline'], paths['exports'],
                                 assignment.get('1.0', 'end-1c'), paths['output'], mixed.get())
        root.after(100, collect, future)

    button = ttk.Button(frame, text='导出 PDF 清单', command=start)
    button.grid(row=6, column=2)
    try:
        root.mainloop()
    finally:
        executor.shutdown()


if __name__ == '__main__':
    main()
