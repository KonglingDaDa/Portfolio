#!/usr/bin/env python3
"""One-time fixture generator. Pass the extracted official v0.1.0 binary.

Download: https://github.com/KonglingDaDa/Portfolio/releases/download/v0.1.0/portfolio-linux-amd64.zip
Never run against an existing state directory. This script creates its own temporary
state and ephemeral loopback listener. Normal Go tests do not execute this script.
"""
import hashlib
import http.client
import json
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent
binary = Path(sys.argv[1]).resolve()
assert subprocess.check_output([binary, '--version'], text=True).strip() == 'v0.1.0'

def png_chunk(kind, data):
    return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))
picture = b'\x89PNG\r\n\x1a\n' + png_chunk(b'IHDR', struct.pack('!2I5B', 1, 1, 8, 2, 0, 0, 0)) + png_chunk(b'IDAT', zlib.compress(b'\x00\x22\x66\xaa')) + png_chunk(b'IEND', b'')

with tempfile.TemporaryDirectory(prefix='portfolio-frozen-v010-') as state:
    process = subprocess.Popen([binary, '--addr', '127.0.0.1:0', '--state-dir', state], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    assert process.stdout is not None
    try:
        for line in process.stdout:
            match = re.search(r'url=(http://127\.0\.0\.1:\d+)', line)
            if match:
                base = match[1] + '/api/v1'
                break
        else:
            raise RuntimeError('historical server exited before readiness')
        def request_bytes(method, path, body=None, mime='application/json') -> bytes:
            data = body if isinstance(body, bytes) else (json.dumps(body).encode() if body is not None else None)
            port = int(base.split(':')[2].split('/')[0])
            connection = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
            try:
                connection.request(method, '/api/v1' + path, body=data, headers={'Content-Type': mime})
                response = connection.getresponse()
                payload = response.read()
                if response.status >= 400:
                    raise RuntimeError(f'{method} {path}: {response.status} {payload.decode()}')
                return payload
            finally:
                connection.close()
        def request(method, path, body=None, mime='application/json'):
            return json.loads(request_bytes(method, path, body, mime))
        assert request('GET', '/health')['version'] == 'v0.1.0'
        request('PATCH', '/settings/update', {'repo_url': 'https://github.com/KonglingDaDa/Portfolio', 'check_interval_hours': 0, 'auto_download': False, 'auto_apply_idle': True})
        instrument = request('POST', '/settings/instruments', {'symbol':'FIX', 'name':'Frozen fixture future', 'asset_class':'FUTURES', 'root_symbol':'FIX', 'multiplier':'12.5', 'tick_size':'0.25', 'default_fee_per_unit':'0.37', 'currency':'USD', 'is_active':True})
        boundary = 'frozen-fixture-boundary'
        body = f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="fixture.png"\r\nContent-Type: image/png\r\n\r\n'.encode() + picture + f'\r\n--{boundary}--\r\n'.encode()
        attachment = request('POST', '/attachments', body, 'multipart/form-data; boundary=' + boundary)
        pattern = request('POST', '/settings/pattern-cards', {'title':'Frozen second entry', 'category':'Trend', 'summary':'Wait for the second signal.', 'book_name':'Synthetic reference book', 'chapter_ref':'Chapter 2', 'print_page':'12', 'pdf_page':'18', 'is_book_explicit':True, 'attachment_id':attachment['id']})
        book = request('POST', '/journal/workbooks', {'name':'Frozen LIVE', 'kind':'LIVE', 'include_in_stats':True, 'sort_order':2, 'is_archived':False})
        wb = book['id']
        quick = request('POST', '/intraday/trades', {'mode':'QUICK', 'workbook_id':wb, 'symbol':'FIX', 'direction':'LONG', 'opened_at':'2026-11-01T01:30:00.123456789-04:00', 'trading_day':'2026-11-01', 'total_qty':'2', 'avg_entry_price':'100.25', 'avg_exit_price':'102.75', 'initial_stop_price':'99.25', 'net_pnl':'37.123456789', 'notes_md':'Frozen quick 亚秒', 'attachments':[{'attachment_id':attachment['id'], 'category':'ENTRY', 'sort_order':0}]})
        executions = request('POST', '/intraday/trades', {'mode':'EXECUTIONS','workbook_id':wb,'symbol':'FIX','initial_stop_price':'99','notes_md':'Frozen executions','execution_legs':[
            {'executed_at':'2026-11-02T10:00:00.000000001-05:00','action':'BUY','qty':'2','price':'100','fee':'0.74'},
            {'executed_at':'2026-11-02T10:05:00.000000002-05:00','action':'BUY','qty':'1','price':'101','fee':'0.37'},
            {'executed_at':'2026-11-02T10:10:00.000000003-05:00','action':'SELL','qty':'3','price':'102','fee':'1.11'}]})
        day_path = '/journal/workbooks/'+wb+'/days/2026-11-02'
        review = request('PUT', day_path, {'overview':{'daily_grade':'A','grade_comment':'Frozen grade','executive_summary':'Frozen overview 总览','edge_note':'Frozen edge','danger_note':'Frozen danger','market_phases':[{'title':'Open','narrative':'Frozen opening range'}]}, 'reference':{'my_chart_attachment_id':attachment['id'],'ref_chart_attachment_id':attachment['id'],'ref_source_title':'Frozen reference','ref_source_url':'https://example.com/fixture','ref_english_text':'Wait for confirmation.','ref_chinese_translation':'等待确认。'}, 'execution':{'notes':[{'category':'Timing','comment':'Frozen execution'}]}, 'conclusion':{'what_worked':['Frozen patience'],'what_didnt':['Frozen haste'],'lessons':[{'title':'Frozen lesson','action':'Wait two bars'}],'linked_pattern_i_ds':[pattern['id']]}, 'scratchpad':{'markdown':'Frozen scratchpad 随手记'}})
        account = request('POST', '/stocks/accounts', {'name':'Frozen brokerage','currency':'USD'})
        acc = account['id']
        def activity(kind, timestamp, net, **extra):
            return request('POST', '/stocks/activities', dict(account_id=acc,activity_type=kind,occurred_at=timestamp,net_amount=net,fee='0',notes_md='Frozen '+kind,**extra))
        activity('DEPOSIT','2026-10-01T10:00:00-04:00','10000')
        activity('BUY','2026-11-01T01:30:00.123456789-04:00','-100.01',symbol='FRZ',qty='10',price='10')
        activity('BUY','2026-11-01T01:30:00.123456790-05:00','-60.02',symbol='FRZ',qty='5',price='12')
        activity('SPLIT','2026-11-02T10:00:00-05:00','0',symbol='FRZ',split_ratio='2')
        activity('SELL','2026-11-03T10:00:00-05:00','174.97',symbol='FRZ',qty='25',price='7')
        activity('DIVIDEND','2026-11-04T10:00:00-05:00','1.23',symbol='FRZ')
        activity('WITHDRAWAL','2026-11-05T10:00:00-05:00','-50')
        request('PUT','/stocks/quotes/FRZ',{'quote_date':'2026-11-05','close_price':'8','currency':'USD'})
        request('PUT',f'/stocks/accounts/{acc}/position-plans/FRZ',{'stop_price':'6','target_price':'9','notes_md':'Frozen holding plan'})
        paths = ['/settings/instruments','/settings/pattern-cards','/journal/workbooks','/intraday/trades','/analytics/overview','/analytics/breakdown?dimension=SYMBOL', day_path, '/stocks/accounts','/stocks/activities','/stocks/holdings']
        expected = {path:request('GET',path) for path in paths}
        (OUT/'v0.1.0-expected.json').write_text(json.dumps(expected,ensure_ascii=False,indent=2)+'\n', encoding='utf-8')
        (OUT/'v0.1.0-backup.zip').write_bytes(request_bytes('GET','/settings/backup'))
    finally:
        process.terminate()
        process.wait(timeout=15)
        process.stdout.close()
    ledger = Path(state)/'ledger.db'
    with sqlite3.connect(ledger) as connection:
        connection.execute('PRAGMA wal_checkpoint(TRUNCATE)')
        connection.execute('PRAGMA journal_mode=DELETE')
        connection.execute('PRAGMA page_size=512')
        connection.execute('VACUUM')
        assert connection.execute('PRAGMA integrity_check').fetchone() == ('ok',)
    assert not Path(str(ledger)+'-wal').exists()
    shutil.copyfile(ledger,OUT/'v0.1.0-ledger.db')
    (OUT/'v0.1.0-image.png').write_bytes(picture)
    provenance = {'release':'v0.1.0','url':'https://github.com/KonglingDaDa/Portfolio/releases/download/v0.1.0/portfolio-linux-amd64.zip','binary_sha256':hashlib.sha256(binary.read_bytes()).hexdigest(),'ledger_sha256':hashlib.sha256(ledger.read_bytes()).hexdigest(),'backup_sha256':hashlib.sha256((OUT/'v0.1.0-backup.zip').read_bytes()).hexdigest(),'workbook_id':wb,'account_id':acc,'attachment_id':attachment['id'],'page_size':512}
    (OUT/'v0.1.0-provenance.json').write_text(json.dumps(provenance,indent=2)+'\n', encoding='utf-8')
    print(json.dumps(provenance,indent=2))
    print('Frozen binary bytes:', (OUT/'v0.1.0-ledger.db').stat().st_size+(OUT/'v0.1.0-backup.zip').stat().st_size)
