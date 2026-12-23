// 계좌 연결 화면 시험: 데모·빈 잔고·재시작이 내 기록을 망가뜨리지 않는지 확인한다.
//   node tests/ui_link.mjs   (가짜 증권사 서버 tests/mock_brokers.py 를 함께 띄운다)
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const py = process.env.PYTHON || 'python3', MOCK = 18998;
const home = mkdtempSync(join(tmpdir(), 'jjl-')), dir = join(home, '.jageum-jeonseon'), stateFile = join(dir, 'state.json');
const env = { ...process.env, HOME: home, USERPROFILE: home, WARROOM_KIWOOM_BASE: `http://127.0.0.1:${MOCK}`, WARROOM_TOSS_BASE: `http://127.0.0.1:${MOCK}` };
const up = () => new Promise((res, rej) => {
  const s = spawn(py, ['server/warroom.py', '--no-browser', '--no-update-check', '--port', '8797'], { env });
  let buf = ''; const t = setTimeout(() => rej(new Error('실행기가 주소를 출력하지 않음: ' + buf)), 15000);
  s.stdout.on('data', d => { buf += d; const m = buf.match(/http:\S+\?t=\S+/); if (m) { clearTimeout(t); res([s, m[0]]); } });
});
const down = s => new Promise(r => { s.on('exit', r); s.kill('SIGINT'); });
const fail = [], check = (ok, msg) => { console.log((ok ? 'ok   ' : 'FAIL ') + msg); if (!ok) fail.push(msg); };
const saved = () => existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null;

// 예전 버전이 데모 잔고를 내 기록으로 저장해 둔 상태에서 시작
const demo = [['삼성전자', '005930', 80, 72000], ['SK하이닉스', '000660', 10, 180000], ['NAVER', '035420', 12, 215000], ['현대차', '005380', 8, 245000], ['에코프로비엠', '247540', 15, 260000], ['KODEX 국고채10년', '', 40, 98000]];
mkdirSync(dir);
writeFileSync(stateFile, JSON.stringify({ v: 1, cash: 1, updatedAt: 5, holdings: demo.map((d, i) => ({ id: 'd' + i, name: d[0], code: d[1], qty: d[2], avg: d[3], price: d[3], unit: 'arm' })), history: [], journal: [{ ts: 1, text: '데모 때 일지' }] }));

const mock = spawn(py, ['tests/mock_brokers.py', String(MOCK)]);
let [srv, url] = await up();
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const text = s => page.textContent(s), rows = () => page.$$eval('tr[data-row]', e => e.length);
  const generals = () => page.$$eval('#rTable [data-f=general]', e => e.map(x => x.value).join(','));
  // waitForFunction은 화면의 보안 정책(CSP, eval 금지)에 막혀 기다리지 못하는 버전이 있어 직접 되풀이해 확인한다
  const until = async (f, a) => { for (const end = Date.now() + 20000; Date.now() < end; await page.waitForTimeout(100)) if (await page.evaluate(f, a)) return true; return false; };
  const msg = t => until(t => document.getElementById('lkMsg').textContent.includes(t), t);
  const settle = () => page.waitForTimeout(1300);   // 저장은 0.8초 모아서 보낸다
  const stored = async f => { for (const end = Date.now() + 20000; Date.now() < end; await page.waitForTimeout(100)) { const s = saved(); if (s && f(s)) return true; } return false; };   // 저장 파일이 그렇게 될 때까지
  await page.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  await page.goto(url);
  await until(() => !document.getElementById('rLink').hidden);
  await page.waitForTimeout(400);
  check(await page.isVisible('#rExample'), '예전에 저장된 데모 기록은 내 기록으로 치지 않음');

  // 키움 연결: 저장 한 번으로 잔고까지 반영
  await page.selectOption('#lkBroker', 'kiwoom');
  await page.fill('#kw_appkey', 'APPKEY1234'); await page.fill('#kw_secretkey', 'S');
  await page.click('#lkSave');
  check(await msg('연결 성공 · 3개 종목'), '「저장하고 연결」 한 번으로 잔고 반영');
  await page.click('#rAssign'); await stored(s => s.holdings.length === 3 && s.holdings.every(h => h.general));
  const g0 = await generals();
  check(await rows() === 3 && saved().holdings.every(h => h.general) && !saved().journal.some(j => j.text === '데모 때 일지'), '실제 계좌 기록만 저장');

  // 데모를 봐도 내 기록은 그대로. 「지금 동기화」만 눌러도 고른 증권사가 저장된다
  await page.selectOption('#lkBroker', 'demo'); await page.click('#lkSync');
  check(await msg('저장되지 않습니다') && await rows() === 6, '데모 6개 종목 표시');
  check((await text('#rExampleT')).includes('내 실제 기록은 그대로'), '데모 체험 중 안내');
  await settle();
  check(saved().holdings.length === 3 && saved().holdings.map(h => h.general).join() === g0, '데모가 내 기록을 덮어쓰지 않음');
  await page.click('#rClearEx');
  check(await rows() === 3 && await generals() === g0, '데모를 끝내면 내 기록으로 복귀');

  // 증권사가 빈 잔고를 보내도 지우지 않음. 두 번 확인하면 반영하고, 다시 사면 장수가 돌아옴
  await page.selectOption('#lkBroker', 'kiwoom'); await page.click('#lkSave'); await msg('연결 성공');
  const empty = r => r.fulfill({ json: { source: '키움증권', broker: 'kiwoom', cash: 0, holdings: [] } });
  await page.route('**/api/balance', empty);
  await page.click('#lkSync');
  check(await msg('그대로 두었습니다') && await rows() === 3, '빈 잔고 한 번으로는 전선을 지우지 않음');
  await page.click('#lkSync');
  check(await msg('보유 종목은 없고') && await rows() === 0, '한 번 더 누르면 모두 매도로 반영');
  await page.unroute('**/api/balance', empty);
  await page.click('#lkSync'); await msg('3개 종목');
  check(await generals() === g0, '같은 종목이 돌아오면 장수 배치 복원');

  // 자동 동기화가 붙여넣던 글을 지우지 않음
  await page.fill('#rPaste', '한화 10 30000 31000'); await page.click('#lkSync'); await page.waitForTimeout(700);
  check(await page.inputValue('#rPaste') === '한화 10 30000 31000', '동기화가 붙여넣던 잔고를 지우지 않음');
  await page.fill('#rPaste', '');

  // 손절선 손실 계산: 삼성전자 80주, 현재가 78,500 → 손절가 70,000
  await page.click('#cnRisk [data-stopgo]'); await page.waitForTimeout(900);
  check(await page.evaluate(() => { const a = document.activeElement, r = a.getBoundingClientRect(), t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return a.dataset.f === 'stop' && t === a && a.closest('tr').querySelector('[data-f=name]').value === '삼성전자'; }), '「손절가 넣기」가 가장 큰 전선의 손절가 칸으로 데려감');
  await page.keyboard.type('70000'); await page.keyboard.press('Tab');
  check((await text('#cnRisk')).includes('68만') && (await text('#cnRisk')).includes('2곳'), '손절선까지 밀릴 때 손실 계산');

  // 일지 비우기와 취소
  await stored(s => s.holdings.some(h => h.stop === 70000)); const before = saved().journal.length;
  await page.click('#bkReset'); await page.click('#bkReset');
  check(await stored(s => s.journal.length < before && s.holdings.length === 3), '일지·추이만 비움');
  await page.click('#bkUndo');
  check(await stored(s => s.journal.length >= before), '방금 한 일 취소');

  // 두 탭: 나중 탭이 앞 탭의 변경을 덮어쓰지 않음
  const tab2 = await browser.newPage(); await tab2.route(/fonts\./, r => r.abort()); await tab2.goto(url); await tab2.waitForTimeout(1500);
  const cash = async p => (await p.inputValue('#rCash')).replace(/,/g, ''), goal = '#rTable tr[data-row]:first-child [data-f=goal]';
  const t0 = saved().updatedAt; await tab2.click('#lkSync'); await stored(s => s.updatedAt > t0);                                   // 탭 2가 저장 → 탭 1은 오래된 상태
  await page.fill('#rCash', '7777777'); await page.keyboard.press('Tab');                           // 오래된 탭 1에서 예수금 수정
  check(await stored(s => s.cash === 7777777), '다른 탭이 먼저 저장했어도 이 탭에서 고친 값이 남음');
  await tab2.fill(goal, '99000'); await tab2.keyboard.press('Tab');                           // 오래된 탭 2에서 목표가 수정
  check(await stored(s => s.cash === 7777777 && s.holdings.some(h => h.goal === 99000)) && await cash(tab2) === '7777777', '두 탭에서 고친 것이 모두 남음');
  const texts = saved().journal.map(j => j.text); check(saved().holdings.length === 3 && texts.length < 20, '합쳐도 종목·일지가 불어나지 않음 (일지 ' + texts.length + '건)');
  await tab2.close();                                                                             // 탭 1은 목표가를 아직 모르는 상태로 끊김

  // 실행기를 껐다 켜면 새 토큰이어도 같은 탭이 이어짐. 끊긴 동안의 변경도 저장
  await down(srv);
  await page.fill('#rCash', '8888888'); await page.keyboard.press('Tab');
  check(await page.waitForSelector('#lkDown:not([hidden])', { timeout: 30000 }).then(() => true, () => false), '끊기면 알림');
  let u2;[srv, u2] = await up();
  check(new URL(u2).port === new URL(url).port, '다시 켜도 같은 주소');
  check(await page.waitForSelector('#lkDown', { state: 'hidden', timeout: 20000 }).then(() => true, () => false), '같은 탭이 저절로 다시 연결');
  check(await stored(s => s.cash === 8888888 && s.holdings.some(h => h.goal === 99000)), '끊긴 동안 고친 값도 저장, 다른 탭의 변경도 유지');
  // 고치자마자(0.8초 안에) 새로고침해도 저장
  await page.fill('#rCash', '6666666'); await page.keyboard.press('Tab');
  await page.reload();
  check(await stored(s => s.cash === 6666666), '고치자마자 새로고침해도 저장');
  check(await until(() => !document.getElementById('rLink').hidden && document.querySelectorAll('tr[data-row]').length === 3), '새로고침해도 연결 유지');
  check(errors.length === 0, '페이지 오류 없음' + (errors.length ? ': ' + errors.join(' | ') : ''));
} finally {
  await browser.close(); srv.kill(); mock.kill();
}
if (fail.length) { console.error(`실패 ${fail.length}건`); process.exit(1); }
console.log('계좌 연결 화면 시험 통과');
