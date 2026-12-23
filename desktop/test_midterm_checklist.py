from datetime import date
from decimal import Decimal
import json
from pathlib import Path
import tempfile
import unittest

from midterm_checklist import (
    Finding, Location, Reference, analyze, assign, export_checklists, load_reference,
    parse_assignments, read_phone_exports, write_pdf,
)


def loc(code):
    return Location.parse(code)


def stock(erp, qty, *locations):
    return Reference(erp, f'P-{erp}', tuple(map(loc, locations)), Decimal(qty), False)


def count(id, erp, location, qty, worker='李雷', **changes):
    return dict(id=id, erp=erp, partNo=f'P-{erp}' if erp else '', location=location,
                physicalFloor=loc(location).floor, qty=qty, worker=worker,
                session='年度盘库', snapshotId='original',
                updatedAt='2026-12-01T10:00:00Z', deleted=False) | changes


def write_json(path, records, marks=()):
    path.write_text(json.dumps(dict(format='hangcha-stockcount-export', version=2,
                                   records=records, shelfCompletions=list(marks))), encoding='utf-8')
    return path


def mark(id='mark'):
    return dict(id=id, shelf='A01', physicalFloor=1, worker='李雷',
                session='年度盘库', snapshotId='original',
                updatedAt='2026-12-01T10:00:00Z', deleted=False)


class ChecklistTests(unittest.TestCase):
    def test_partial_and_closed_shelves(self):
        old = [stock('E1', 100, 'A010203'), stock('E2', 6, 'A010204'), stock('E3', 10, 'A010205')]
        rows = [count('a', 'E1', 'A010203', 60), count('b', 'E3', 'A010205', 25)]
        self.assertEqual([x.counted for x in analyze(old, rows, {})], [Decimal(25)])
        findings = analyze(old, rows, {(1, 'A01'): {'李雷'}})
        self.assertEqual({(f.material, f.action) for f in findings},
                         {('P-E1 / E1', '重数'), ('P-E2 / E2', '查找实物'), ('P-E3 / E3', '重数')})
        owner, _ = parse_assignments('Xie，2F A01\n李雷，1F A01')
        people, admin = assign(findings, owner)
        self.assertEqual(len(people['李雷']), 3)
        self.assertFalse(admin)

    def test_duplicate_exclusion_and_separate_shelves(self):
        old = [stock('E', 20, 'A010203'), stock('E', 20, 'A020203')]
        rows = [count('a', 'E', 'A0102', 18), count('b', 'E', 'A010203', 18, '王梅'),
                count('c', 'E', 'A020203', 34, '王梅')]
        findings = analyze(old, rows, {(1, 'A01'): {'李雷'}})
        self.assertEqual({(f.locations[0].shelf, f.action) for f in findings},
                         {((1, 'A01'), '核对重复盘点'), ((1, 'A02'), '重数')})
        people, admin = assign(findings, {})
        self.assertEqual(len(people['王梅']), 1)
        self.assertEqual(len(admin), 1)
        group, _ = parse_assignments('王梅，A01-A02')
        people, admin = assign(findings, group)
        self.assertEqual(len(people['王梅']), 2)
        self.assertFalse(admin)

    def test_multilocation_quantities_and_move(self):
        old = [stock('E', 50, 'A010203', 'K020203'), stock('M', 8, 'A030203')]
        rows = [count('a', 'E', 'A010203', 15), count('b', 'M', 'A050203', 1)]
        results = analyze(old, rows, {(1, 'A01'): set(), (1, 'A03'): set()})
        self.assertEqual({row.action for row in results}, {'查找实物', '核对移位 · 原 1F · A030203'})
        closed = {(1, 'A01'): set(), (1, 'K02'): set(), (1, 'A03'): set()}
        compared = [x for x in analyze(old, rows, closed) if x.action == '复核多库位合计']
        self.assertEqual([(x.old, x.counted) for x in compared], [(50, 15)])

    def test_part_only_reference_matches_unique_counted_erp(self):
        old = [Reference('', 'P-E', (loc('A010203'),), Decimal(8), False)]
        rows = [count('a', 'E', 'A010203', 8)]
        self.assertFalse(analyze(old, rows, {(1, 'A01'): {'李雷'}}))
        rows.append(count('b', 'F', 'A020203', 3, partNo='P-E'))
        self.assertFalse(analyze(old, rows, {(1, 'A01'): {'李雷'}}))

    def test_records_are_reconciled_without_rewriting(self):
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory)
            earlier = count('x', 'E', 'A010203', 2)
            removed = earlier | dict(updatedAt='2026-12-01T11:00:00Z', deleted=True)
            superseded_mark = mark() | dict(updatedAt='2026-12-01T12:00:00Z', deleted=True)
            b = count('b', 'E', 'A020203', 2, snapshotId='new')
            files = [write_json(p / 'a.json', [earlier, count('y', 'E', 'A020205', 1)], [mark()]),
                     write_json(p / 'b.json', [removed, b], [superseded_mark])]
            originals = [f.read_bytes() for f in files]
            with self.assertRaisesRegex(ValueError, '多个参考基准'):
                read_phone_exports(files)
            result, closed, _ = read_phone_exports(files, allow_mixed=True)
            self.assertEqual({row['id'] for row in result}, {'y', 'b'})
            self.assertFalse(closed)
            self.assertEqual([f.read_bytes() for f in files], originals)

    def test_xlsx_and_pdf_end_to_end(self):
        from openpyxl import Workbook

        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            old = folder / 'old.xlsx'
            wb = Workbook()
            ws = wb.active
            ws.title = '库存表'
            ws.append(['ERP', 'Part No.', '库位', '存', '物理楼层'])
            ws.append(['E', 'P-E', 'A010203', 20, 1])
            ws.append(['F', 'P-F', 'A010204', 6, 1])
            ws.append(['G', 'P-G', 'A01', '=2+2', 1])
            wb.save(old)
            wb.close()
            self.assertIsNone(load_reference(old)[2].quantity)
            original = old.read_bytes()
            raw = write_json(folder / 'employee.json', [count('a', 'E', 'A010203', 8)], [mark()])
            destination, n, pending = export_checklists(old, [raw], '李雷，1F A01\nXie，K01到K07', folder)
            self.assertEqual((n, pending), (2, 0))
            self.assertEqual(old.read_bytes(), original)
            pdfs = sorted(destination.glob('*.pdf'))
            self.assertEqual(len(pdfs), 3)
            self.assertTrue(all(pdf.read_bytes().startswith(b'%PDF-') for pdf in pdfs))
            long_pdf = folder / 'multipage.pdf'
            write_pdf(long_pdf, '李雷', date(2026, 12, 1),
                      [Finding((loc('A010203'),), f'销轴 / {n:03}', Decimal(20), Decimal(8), '重数')
                       for n in range(80)])
            self.assertGreater(len(long_pdf.read_bytes()), 2000)


if __name__ == '__main__':
    unittest.main()
