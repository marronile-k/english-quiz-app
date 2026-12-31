"""アプリを実際に開いて動かす点検。公開（push）の前に行う。10秒ほど。

使い方：
  python tools/check_app.py
  python tools/check_app.py --root 別のフォルダ   # 写しを点検する（点検そのものを試すとき）

画面の出ない Chrome を一時的な設定で開くので、ふだんのブラウザの記録には触らない。
終了コード：0＝合格、1＝不合格、2＝点検が最後まで動かなかった（Chrome がない、時間切れなど）。
文の形や必要な項目の点検は check_words.py・check_pics.py。こちらは「動くか」を見る。
"""
import argparse
import functools
import http.server
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading

LIMIT = 120  # 秒
CHROMES = [
    r'%ProgramFiles%\Google\Chrome\Application\chrome.exe',
    r'%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe',
    r'%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe',
]

# 点検用のページ。このスクリプトだけが配るので、公開したアプリの側には出ない
PAGE = r"""<!DOCTYPE html><meta charset="utf-8"><title>点検</title>
<iframe id="f" style="width:412px;height:840px;border:0"></iframe>
<script>
const f = document.getElementById('f');
const results = [];
const errors = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail: ok ? '' : String(detail) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const $ = (id) => f.contentDocument.getElementById(id);
const text = (id) => $(id).textContent.trim();
const saved = () => JSON.parse(localStorage.getItem('english-quiz-v1'));
const inApp = (code) => f.contentWindow.eval(code); // app.js の中の関数と変数を使う

async function until(test, what) {
  for (let i = 0; i < 100; i++) {
    try { if (test()) return; } catch (e) { /* まだ読み込み中 */ }
    await sleep(100);
  }
  throw new Error(`${what}（10秒待っても出ない）`);
}

async function open(date) {
  await new Promise((r) => { f.onload = r; f.src = `/index.html?date=${date}`; });
  f.contentWindow.addEventListener('error', (e) => errors.push(e.message));
  f.contentWindow.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
  await until(() => $('reveal') || $('again'), 'アプリの最初の画面');
}

async function solve(button) {
  $('reveal').click();
  const fits = f.contentDocument.documentElement.scrollWidth <= 412
    && [...f.contentDocument.querySelectorAll('.choices button')].every((b) => b.scrollWidth <= b.clientWidth);
  await sleep(650); // 答えが出た直後は押せない
  $(button).click();
  return fits;
}

async function run() {
  const D1 = '2027-01-30', D2 = '2027-01-31', D3 = '2027-02-01', D4 = '2027-02-02'; // 月をまたぐ日で試す
  const words = await (await fetch('/words.json')).json();
  const pics = await (await fetch('/pics.json')).json();
  localStorage.clear();

  await open(D1);
  check('最初に開くと10問が始まる', text('progress') === '1 / 10', text('progress'));
  check('10問がすべて違う単語', new Set(saved().today.items.map((i) => i.word)).size === 10);
  check('単語が全部読み込まれる', inApp('words.length') === words.length, inApp('words.length'));
  await until(() => inApp('Object.keys(pics).length') === Object.keys(pics).length, '絵の読み込み'); // 絵は問題が始まったあとに届く

  // 全単語・全例文を、4つの形式で実際に画面に出す
  // 値が抜けると「undefined」「null」と出る。nullify のように、もとの文にある分は数えない
  const blanks = (s) => (s.match(/undefined|null/g) || []).length;
  const bad = [];
  for (const w of words) {
    for (let ex = 0; ex < w.examples.length; ex++) {
      for (const type of ['fill', 'ja2en', 'en2ja', 'ctx']) {
        try {
          const q = inApp(`globalThis.__q = makeQuestion(words.find((w) => w.word === ${JSON.stringify(w.word)}), '${type}', ${ex})`);
          inApp('questions = [{ ...globalThis.__q, item: {} }]; current = 0; showQuestion()');
          const shown = f.contentDocument.querySelector('.prompt');
          const ok = q.type === type && shown.textContent.trim()
            && (type !== 'fill' || shown.querySelector('.blank'))
            && (type !== 'ctx' || shown.querySelector('strong'));
          $('reveal').click();
          const answer = f.contentDocument.querySelector('.answer');
          if (!ok || !answer.querySelector('.ex strong') || blanks(answer.textContent) > blanks([w.word, w.meaning, w.examples[ex].en, w.examples[ex].ja].filter((s) => typeof s === 'string').join('\n'))) bad.push(`${w.word}(${type} ${ex + 1})`);
        } catch (e) { bad.push(`${w.word}(${type} ${ex + 1}) ${e.message}`); }
      }
    }
  }
  check(`全${words.length}語がどの形式でも出せる`, !bad.length, bad.slice(0, 10).join('、'));

  const badPics = [];
  for (const word of Object.keys(pics)) {
    const box = document.createElement('div');
    box.innerHTML = inApp(`picture(${JSON.stringify(word)})`);
    try { await box.querySelector('img').decode(); } catch (e) { badPics.push(word); }
  }
  check(`絵${Object.keys(pics).length}枚が表示できる`, !badPics.length, badPics.join('、'));

  // 絵がいつまでも届かなくても、問題は始まる
  localStorage.clear();
  await fetch('/__hold_pics__', { method: 'POST' });
  try {
    await open(D1);
    check('絵が届かなくても問題が始まる', text('progress') === '1 / 10' && inApp('Object.keys(pics).length') === 0, text('progress'));
    $('reveal').click();
    check('絵が届かなくても答えが出る', !!f.contentDocument.querySelector('.answer') && !f.contentDocument.querySelector('.answer .pic'));
  } finally { await fetch('/__send_pics__', { method: 'POST' }); }

  // 1日目：3問解いて開き直し、残りを解く（○4・△3・×3）
  localStorage.clear();
  await open(D1);
  const plan = ['known', 'unsure', 'unknown', 'known', 'unsure', 'unknown', 'known', 'unsure', 'unknown', 'known'];
  let fits = true;
  for (const b of plan.slice(0, 3)) fits = await solve(b) && fits;
  await open(D1);
  check('途中で閉じても続きから始まる', text('progress') === '4 / 10', text('progress'));
  for (const b of plan.slice(3)) fits = await solve(b) && fits;
  check('スマホの幅（412px）に収まる', fits);
  $('next').click(); $('again').click(); $('finish').click();
  check('結果が出た直後に触れても進まない', !!$('again') && saved().today.items.length === 10, text('progress'));
  check('10問を最後まで解ける', $('again') && text('app').includes('10問中 4問 分かった') && text('app').includes('自信なし 3問'), text('app').slice(0, 80));

  const day1 = saved();
  const due = (b) => day1.today.items.filter((_, i) => plan[i] === b).map((i) => day1.stats[i.word].due);
  check('分かった単語は3日後', due('known').every((d) => d === D4), due('known'));
  check('自信なしの単語は2日後', due('unsure').every((d) => d === D3), due('unsure'));
  check('分からない単語は翌日', due('unknown').every((d) => d === D2), due('unknown'));

  // 押し間違いの付け直し：タブで戻って変えると、最初からそう答えたのと同じ記録になる
  const tab = (i) => f.contentDocument.querySelectorAll('#tabs > *')[i];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const rejudge = async (i, button) => { tab(i).click(); await sleep(650); $(button).click(); };
  const w0 = day1.today.items[0].word;
  await rejudge(0, 'unknown');
  const s0 = saved().stats[w0];
  check('結果の画面から付け直せる', s0.due === D2 && s0.seen === 1 && s0.known === 0 && text('app').includes('10問中 3問 分かった'), JSON.stringify(s0));
  tab(0).click();
  check('付け直しの画面に、前に付けた印が出る', $('unknown').getAttribute('aria-pressed') === 'true' && !$('known').hasAttribute('aria-pressed'));
  $('keep').click();
  check('変えずに戻れる', !!$('again') && same(saved().stats[w0], s0));
  await rejudge(0, 'known');
  check('付け直して元に戻すと、記録も元どおり', same(saved().stats[w0], day1.stats[w0]), JSON.stringify(saved().stats[w0]));

  await sleep(650); // 結果が出た直後は押せない
  $('finish').click();
  check('「今日は終わり」で記録の画面に移る', text('app').includes('これまでに出した単語') && text('app').includes('今日の残り') && !$('again'));
  $('to-summary').click();
  const before = saved();
  await sleep(650);
  $('again').click();
  check('「もう一度」で最初の問題に戻る', text('progress') === '復習 1 / 10', text('progress'));
  await solve('unknown');
  await rejudge(0, 'unsure');
  check('復習は、付け直しても記録しない', text('progress') === '復習 2 / 10' && tab(0).textContent === '△' && same(saved(), before), text('progress'));

  await open(D1);
  check('解き終えて開き直すと結果が出る', !!$('again'));
  await sleep(650);
  $('next').click();
  const extra = saved().today.items;
  check('「次の10問」に同じ単語が出ない', extra.length === 20 && new Set(extra.map((i) => i.word)).size === 20, extra.length);

  $('records-btn').click();
  check('設定の画面が開く', !!$('download') && text('app').includes(`${words.length}語`));
  await until(() => text('push-status') !== '確認中…', '通知の状態'); // 準備が終わる前に画面を移ると、無害なエラーが出る
  $('wordlist').click();
  check('単語の一覧に全部出る', f.contentDocument.querySelectorAll('.wordlist li').length === words.length);

  // 2日目：1日目の記録から
  localStorage.setItem('english-quiz-v1', JSON.stringify(day1));
  await open(D2);
  const day2 = saved().today.items.map((i) => i.word);
  const missed = day1.today.items.filter((_, i) => plan[i] === 'unknown').map((i) => i.word);
  check('分からなかった単語が翌日に出る', text('progress') === '1 / 10' && missed.every((w) => day2.includes(w)), `${missed} → ${day2}`);

  // 前から記録のある単語を、途中で付け直す（2回続けて分かっていた単語にして、間隔の段階も比べる）
  const day2start = saved();
  const at = day2.findIndex((w) => missed.includes(w));
  Object.assign(day2start.stats[day2[at]], { streak: 2, lastKnown: true });
  localStorage.setItem('english-quiz-v1', JSON.stringify(day2start));
  await open(D2);
  for (let i = 0; i < at; i++) await solve('known');
  await solve('unsure');
  const direct = saved().stats[day2[at]];
  localStorage.setItem('english-quiz-v1', JSON.stringify(day2start));
  await open(D2);
  for (let i = 0; i < at; i++) await solve('known');
  await solve('known');
  const place = at < 9 ? `${at + 2} / 10` : '今日の結果';
  const again = JSON.stringify(day2[at]);
  inApp(`{ const w = words.find((x) => x.word === ${again}); w.lookups = (w.lookups || 0) + 1; }`); // 答えたあとに、また調べた
  await rejudge(at, 'unsure');
  check('途中で付け直しても、最初からそう答えたのと同じ記録', same(saved().stats[day2[at]], direct), JSON.stringify([saved().stats[day2[at]], direct]));
  check('答えたあとにまた調べた単語は、付け直してもすぐ出る', inApp(`lookedUpAgain(words.find((x) => x.word === ${again}))`));
  check('付け直したあと、解いていた問題に戻る', text('progress') === place, text('progress'));

  // 電波がないとき用にしまうファイルが1つでも欠けると、全部しまえなくなる
  const list = (await (await fetch('/sw.js')).text()).match(/const FILES = \[([\s\S]*?)\]/)[1].match(/'[^']+'/g).map((s) => s.slice(1, -1));
  const missing = [];
  for (const p of list) if (!(await fetch(new URL(p, location.origin + '/'))).ok) missing.push(p);
  check('電波がないとき用のファイルがそろっている', list.length && !missing.length, missing.join('、'));
}

run()
  .catch((e) => check('点検が途中で止まった', false, e.message))
  .then(() => {
    check('動かしている間にエラーが出ない', !errors.length, errors.join(' / '));
    fetch('/__result__', { method: 'POST', body: JSON.stringify(results) });
  });
</script>"""


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.split('?')[0] == '/pics.json':
            self.server.pics.wait(LIMIT)
        if self.path != '/__check__':
            return super().do_GET()
        body = PAGE.encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        self.send_response(204)
        self.end_headers()
        if self.path == '/__hold_pics__':
            self.server.pics.clear()
        elif self.path == '/__send_pics__':
            self.server.pics.set()
        elif self.path == '/__result__':
            self.server.results = json.loads(body)
            self.server.done.set()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, *args):
        pass


class Server(http.server.ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        pass  # 画面を開き直すと、読み込み中の通信が切れることがある（点検の結果には関係ない）


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=str(pathlib.Path(__file__).resolve().parent.parent))
    a = ap.parse_args()
    chrome = next((p for p in map(os.path.expandvars, CHROMES) if os.path.exists(p)), None)
    if not chrome:
        print('点検できない：Chrome が見つからない')
        return 2

    server = Server(('127.0.0.1', 0), functools.partial(Handler, directory=a.root))
    server.done = threading.Event()
    server.pics = threading.Event()  # 下ろしている間は、絵（pics.json）を送らずに待たせる
    server.pics.set()
    server.results = []
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with tempfile.TemporaryDirectory(prefix='ortho-check-', ignore_cleanup_errors=True) as profile:
        proc = subprocess.Popen(
            [chrome, '--headless=new', f'--user-data-dir={profile}', '--no-first-run', '--disable-extensions',
             '--window-size=800,900', f'http://localhost:{server.server_port}/__check__'],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            finished = server.done.wait(LIMIT)
        finally:
            proc.terminate()
            proc.wait(10)
            server.shutdown()
    if not finished:
        print(f'点検できない：{LIMIT}秒待っても終わらない')
        return 2

    failed = [r for r in server.results if not r['ok']]
    for r in failed:
        print(f"✗ {r['name']}：{r['detail']}")
    print(f"不合格 {len(failed)}件／全{len(server.results)}件" if failed else f"合格（{len(server.results)}件）")
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
