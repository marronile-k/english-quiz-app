// 英単語クイズ アプリ本体
// ステップ2：その日の10問を決めて、同じ日は開き直しても同じ10問（途中からの続き）にする。
//            分かった／分からなかったをスマホの中（localStorage）に保存し、
//            前に「分からなかった」単語や、検索回数が増えた単語を次の日に優先して出す。
// 2026-12-11 追加：結果画面の「次の10問」で、今日まだ出していない単語からもう10問（セット）を出す。
//            追加のセットも朝の10問と同じように記録する。今日の単語を出し切ったらボタンは出さない。
// 2026-12-11 追加：正解が続くほど、次に出すまでの間隔を延ばす（3日→7日→14日→30日→60日）。
//            分からなかった単語は翌日に出し、間隔は最初から。また調べた単語（検索回数が増えた）もすぐ出し、最初から。

const QUESTIONS_PER_DAY = 10; // 1セットの問題数
const INTERVALS = [3, 7, 14, 30, 60]; // 「分かった」が1回・2回…続いたときに、次に出すまであける日数（最後の値が上限）
const UNSURE_DAYS = 2; // 「自信なし」のとき、次に出すまであける日数（「分からなかった」は翌日）
const STORAGE_KEY = 'english-quiz-v1'; // スマホの中に記録をしまうときの名前

// 問題の種類と、画面に出す名前
const TYPE_LABELS = {
  fill: '穴埋め',
  ja2en: '日→英',
  en2ja: '英→日',
  ctx: '例文で英→日',
};
const TYPES = Object.keys(TYPE_LABELS);

const app = document.getElementById('app');
const progress = document.getElementById('progress');
const tabs = document.getElementById('tabs');

let words = [];          // words.json の中身
let pics = {};           // pics.json の中身（単語 → 絵の SVG。絵のない単語もある）
let wordsUpdatedAt = null; // words.json がサーバーで最後に更新された日時（Last-Modified。取れなければ null）
let state = null;        // 保存している記録（loadState を参照）
let questions = [];      // 今解いているセットの問題
let round = 1;           // 今日の何セット目か（朝の10問が1）
let current = 0;         // セットの中で今何問目か（0から数える。結果の画面では -1）
let reviewing = false;   // 「もう一度解く」の最中は記録しない
let reviewResults = [];  // 「もう一度解く」の結果（保存しない）
let currentView = null;  // 今出している画面を出し直す関数（「記録」の画面から戻るときに使う）
let inRecords = false;   // 「記録」の画面を出しているか

const EXPORT_REMIND_DAYS = 14; // 最後に書き出してからこの日数たったら、結果の画面で書き出しを勧める

start();

// 画面の上の「設定」ボタン：記録の書き出し・読み込みと、毎朝の通知の画面を出す（問題の途中でも開ける）
document.getElementById('records-btn').onclick = () => {
  if (!inRecords) showRecords();
};

// アプリを開いたまま日付が変わったとき（朝にスマホで開き直したときなど）は、新しい10問にする
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state && state.today && state.today.date !== todayString()) {
    start();
  }
});

// ---- 起動：単語と記録を読み込み、今日の10問を用意する ----
async function start() {
  try {
    const res = await fetch('words.json', { cache: 'no-store' });
    words = await res.json();
    wordsUpdatedAt = res.headers.get('last-modified'); // 単語の一覧に「最後に単語が更新された日時」として出す
  } catch (e) {
    app.innerHTML = '<p class="error">words.json を読み込めませんでした。serve.ps1 で開いているか確認してください。</p>';
    return;
  }

  loadPics(); // 待たずに問題を始める（電波が弱くても止まらないように）

  state = loadState();
  const today = todayString();
  if (!state.today || state.today.date !== today) {
    state.today = { date: today, items: [] }; // 日付が変わっていたら、新しく10問を選ぶ
    state.today.items = pickSet(1);
    saveState();
  }

  // 今日の最後のセットを出す（前の版で保存した10問には round がないので、1セット目として扱う）
  round = Math.max(...state.today.items.map((it) => it.round || 1));
  questions = buildQuestions(state.today.items.filter((it) => (it.round || 1) === round));
  reviewing = false;

  // 途中まで解いていたら続きから。全部終わっていたら結果を出す
  goOn();
}

// 絵を読む。読めるまでと、読めなかったときは、絵なしで続ける
async function loadPics() {
  try {
    pics = await (await fetch('pics.json', { cache: 'no-store' })).json();
  } catch (e) {
    // 絵なしのまま（前に読めていれば、その絵を使う）
  }
}

// ---- 1セット（10語）を選ぶ。今日もう出した単語は除く ----
// 優先順（2026-12-16 から）：
//        ①まだ一度も出していない単語を NEW_PER_SET 語まで（先に調べた単語から。出なかった単語は翌日もここに残り、先頭に来る）
//        → ②苦手で、出す日が来た単語（また調べた単語はすぐ） → ③出す日が来た単語（遅れているものから）
//        → ④①に入りきらなかった、まだ出していない単語 → ⑤出す日がまだ先の単語（日が近いものから。10問に足りないときだけ）
// それまでは未出題が③の後ろで、出す日が来た単語で10問が埋まると新しい単語がいつまでも出なかった。
// 新しい単語に上限を付けるのは、たくさん調べた翌日も復習（②③）を止めないため。
// count：選ぶ数（ふつうは10。設定の「今日の残りを選び直す」では解いていない問題の数）
const NEW_PER_SET = 6;
function pickSet(setNumber, count = QUESTIONS_PER_DAY) {
  const stats = state.stats;
  const byDue = (a, b) => dueDate(stats[a.word]).localeCompare(dueDate(stats[b.word]));
  // 先に調べた単語から。調べた日（added）が同じなら検索回数が多いものから
  const byAddedThenLookups = (a, b) => (a.added || '').localeCompare(b.added || '') || (b.lookups || 0) - (a.lookups || 0);
  const pool = wordsLeftToday();
  const seen = pool.filter((w) => stats[w.word]);

  // 同じ条件の中では順番がばらばらになるよう、先に混ぜてから並べ替える
  const weak = shuffle(seen.filter((w) => isWeak(w) && isDue(w))).sort(byDue);
  const due = shuffle(seen.filter((w) => !isWeak(w) && isDue(w))).sort(byDue);
  const fresh = shuffle(pool.filter((w) => !stats[w.word])).sort(byAddedThenLookups);
  const early = shuffle(seen.filter((w) => !isDue(w))).sort(byDue);
  const chosen = [...fresh.slice(0, NEW_PER_SET), ...weak, ...due, ...fresh.slice(NEW_PER_SET), ...early].slice(0, count);

  // 形式はどれもだいたい同じ数に（10問を4形式で分けると2つの形式が1問多くなる。どれが多くなるかも毎回くじ引き）
  const order = shuffle(TYPES);
  const types = shuffle(chosen.map((_, i) => order[i % order.length]));

  // 苦手な単語ばかりが最初に続かないよう、出す順番も混ぜる
  return shuffle(chosen.map((w, i) => ({
    word: w.word,
    type: types[i],
    ex: Math.floor(Math.random() * (w.examples ? w.examples.length : 1)), // どの例文を使うか
    round: setNumber, // 今日の何セット目か
  })));
}

// 出したことのある単語で、出す日が来ているもの（また調べた単語は日を待たずに出す）
function isDue(w) {
  const s = state.stats[w.word];
  return !!s && (lookedUpAgain(w) || dueDate(s) <= state.today.date);
}

// 今日まだ出していない単語
function wordsLeftToday() {
  const used = new Set(state.today.items.map((it) => it.word));
  return words.filter((w) => !used.has(w.word));
}

// 苦手な単語：前に「分からなかった」単語か、最後に出したあとで検索回数が増えた単語
// （また調べたということは、まだ覚えていないということなので）
function isWeak(word) {
  const s = state.stats[word.word];
  if (!s) return false;
  return s.lastKnown === false || lookedUpAgain(word);
}

// 最後に出したあとで、プロジェクトでまた調べた（検索回数が増えた）単語
function lookedUpAgain(word, lookups = word.lookups || 0) {
  const s = state.stats[word.word];
  return !!s && s.lookupsAtLast !== undefined && lookups > s.lookupsAtLast;
}

// ---- 間隔（次に出す日） ----
// 「分かった」が何回続いているか。この仕組みを入れる前の記録には streak がないので、最後の結果から決める
function streakOf(s) {
  if (s.streak !== undefined) return s.streak;
  return s.lastKnown ? 1 : 0;
}

// 次に出す日（"2026-12-14" の形）。前の記録には due がないので、最後に出した日と結果から決める
function dueDate(s) {
  if (s.due) return s.due;
  return addDays(s.lastDate, s.lastKnown ? INTERVALS[0] : 1);
}

// 「分かった」が streak 回続いたときにあける日数
function intervalFor(streak) {
  return INTERVALS[Math.min(streak, INTERVALS.length) - 1];
}

// 保存してある「今日の10問」から、表示用の問題を作る
function buildQuestions(items) {
  return items
    .map((item) => {
      const w = words.find((x) => x.word === item.word);
      return w ? { item, ...makeQuestion(w, item.type, item.ex) } : null; // words.json から消えた単語は飛ばす
    })
    .filter(Boolean);
}

// ---- 1語から1問を作る ----
function makeQuestion(word, type, exIndex) {
  const list = word.examples || [];
  const ex = list[exIndex] || list[0] || null;

  if (type === 'fill') {
    const blanked = ex ? blankOut(ex.en, ex.blank) : null;
    if (blanked) {
      const n = countWords(ex.blank);
      return { type, word, ex, prompt: blanked, hint: ex.ja + (n > 1 ? `（※${n}語）` : '') };
    }
    type = 'ja2en'; // 例文に空欄にする語が見つからなければ、日→英で出す
  }

  if (type === 'ja2en') {
    return { type, word, ex, prompt: `「${word.meaning}」`, hint: lengthHint(word.word) };
  }

  if (type === 'ctx') {
    // 例文の中で単語を太字にして見せ、その意味を考えてもらう（同じ単語でも例文ごとに意味が違うことがある）
    if (ex && findWord(ex.en, ex.blank)) {
      return { type, word, ex, promptHtml: highlight(ex.en, ex.blank), ask: '太字の語の意味は？' };
    }
    type = 'en2ja'; // 例文に語が見つからなければ、ふつうの英→日で出す
  }

  return { type: 'en2ja', word, ex, prompt: word.word, hint: '' };
}

// 例文の中の blank の部分を ____ に置き換え、最初の語にだけ頭文字を付ける（"piss off" → "p____ ____"）。見つからなければ null
// 頭文字は例文の中の形のまま（文頭なら大文字）。空欄だけだと言い換えがいくつも入るので、頭文字で答えを絞る。
// 2語以上でも頭文字は最初の1つだけ（2026-12-16 から）
function blankOut(sentence, blank) {
  const m = findWord(sentence, blank);
  if (!m) return null;
  const line = sentence.slice(m.index, m.index + m.length).trim().split(/\s+/)
    .map((w, i) => (i === 0 ? `${w[0]}____` : '____')).join(' ');
  return sentence.slice(0, m.index) + line + sentence.slice(m.index + m.length);
}

// 文の中から語を探す（大文字・小文字は区別しない、単語の途中では当てない）
function findWord(sentence, target) {
  if (!target) return null;
  const re = new RegExp(`\\b${escapeRegExp(target.trim())}\\b`, 'i');
  const m = re.exec(sentence);
  return m ? { index: m.index, length: m[0].length } : null;
}

// 日→英のヒント：「c で始まる6文字」「o で始まる2語」
function lengthHint(answer) {
  const n = countWords(answer);
  if (n > 1) return `${answer[0]} で始まる${n}語`;
  return `${answer[0]} で始まる${answer.length}文字`;
}

function countWords(s) {
  return s.trim().split(/\s+/).length;
}

// ---- 見出しタブ：このセットの問題を1問1枚で並べ、解いた問題に ○△× を残す ----
// 解いた問題のタブを押すと、その答えに戻って ○△× を付け直せる。次に解く問題のタブを押すと、続きに戻る
function resultOf(i) {
  if (reviewing) return reviewResults[i];
  const { known, unsure } = questions[i].item;
  return known === undefined ? undefined : { known, unsure: !!unsure };
}

// まだ解いていない最初の問題（全部解いていれば -1）
function nextOpen() {
  return questions.findIndex((_, i) => !resultOf(i));
}

// 付け直せるか。before（答える前の記録）を残す前の版で解いた問題は、元に戻せないので付け直せない
function canRejudge(i) {
  return !!resultOf(i) && (reviewing || questions[i].item.before !== undefined);
}

function renderTabs() {
  tabs.hidden = false;
  document.getElementById('records-btn').hidden = false;
  scrollTo(0, 0); // 長い結果の画面から移ったときも、上から見せる
  const open = nextOpen();
  tabs.innerHTML = questions.map((q, i) => {
    const r = resultOf(i);
    const mark = r ? (r.unsure ? '△' : r.known ? '○' : '×') : i + 1;
    const cls = [r && (r.unsure ? 'mid' : r.known ? 'ok' : 'ng'), i === current && 'now'].filter(Boolean).join(' ');
    const tag = i !== current && (canRejudge(i) || i === open) ? 'button' : 'span';
    return `<${tag} class="${cls}" data-i="${i}" aria-label="${i + 1}問目${r ? ` ${mark}` : ''}">${mark}</${tag}>`;
  }).join('');
  tabs.querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      current = Number(b.dataset.i);
      if (resultOf(current)) showAnswer(questions[current]);
      else showQuestion();
    };
  });
}

// 次に解く問題へ。全部解いていれば結果へ
function goOn() {
  current = nextOpen();
  if (current === -1) showSummary();
  else showQuestion();
}

// 上の帯に出す「3 / 10」
function progressText() {
  return `${reviewing ? '復習 ' : ''}${round > 1 ? `${round}セット目 ` : ''}${current + 1} / ${questions.length}`;
}

// ---- 問題を表示する ----
function showQuestion() {
  currentView = showQuestion;
  inRecords = false;
  const q = questions[current];
  progress.textContent = progressText();

  renderTabs();

  // promptHtml は太字などを含む表示用（highlight() で安全に作ったもの）。ふつうは prompt を文字のまま出す
  // 空欄（____）は下線の枠にして見せる。日→英だけは問題文が日本語なので、書体を分ける
  // 頭文字と空欄の枠は、行の途中で分かれないよう1つにまとめる（頭文字のない2語目以降は枠だけ）
  const promptHtml = q.promptHtml
    || esc(q.prompt).replace(/(\S?)____/g, (_, c) => (c
      ? `<span class="blank-word">${c}<span class="blank" role="img" aria-label="${c} で始まる空欄"></span></span>`
      : '<span class="blank" role="img" aria-label="空欄"></span>'));
  const single = q.type === 'ja2en' || q.type === 'en2ja'; // 文ではなく単語だけの問題は大きく出す
  let html = `<p class="type">${TYPE_LABELS[q.type]}</p>
    <p class="prompt${single ? ' single' : ''}${q.type === 'ja2en' ? '' : ' en'}" lang="${q.type === 'ja2en' ? 'ja' : 'en'}">${promptHtml}</p>`;
  if (q.ask) html += `<p class="hint">${esc(q.ask)}</p>`;
  if (q.hint) html += `<p class="hint">ヒント：${esc(q.hint)}</p>`;
  html += `<div class="actions">
      <button id="reveal" class="primary">答えを見る</button>
    </div>`;
  app.innerHTML = html;

  const reveal = document.getElementById('reveal');
  reveal.onclick = () => showAnswer(q);
  reveal.focus(); // PC では Enter キーでも押せるように
}

// ---- 答えを見せて、分かったかどうかを自分で押してもらう ----
function showAnswer(q) {
  currentView = () => showAnswer(q);
  inRecords = false;
  const now = resultOf(current); // タブで戻ってきたときは、前に付けた ○△×
  const pressed = (on) => (now && on ? ' aria-pressed="true"' : '');
  progress.textContent = progressText();
  renderTabs();
  app.innerHTML = `
    <p class="type">${TYPE_LABELS[q.type]}</p>
    ${answerCard(q)}
    ${now ? '<button id="keep" class="wide">変えずに戻る</button>' : ''}
    <div class="actions choices">
      <button id="known" class="ok"${pressed(now?.known)}><span class="mark">○</span>分かった</button>
      <button id="unsure" class="mid"${pressed(now?.unsure)}><span class="mark">△</span>自信なし</button>
      <button id="unknown" class="ng"${pressed(now && !now.known && !now.unsure)}><span class="mark">×</span>分からない</button>
    </div>`;
  // 「答えを見る」と同じ場所に出るので、続けて2回触れたときに誤って記録しないよう、出た直後は受け付けない
  // （2026-12-24 350ms → 600ms。3つ並びにして真ん中の △ に当たりやすくなったため。ボタンの文言も Pixel の幅に収まるよう「分からない」に）
  const judge = afterDelay((result) => record(q, result));
  document.getElementById('known').onclick = () => judge('ok');
  document.getElementById('unsure').onclick = () => judge('unsure');
  document.getElementById('unknown').onclick = () => judge('ng');
  if (now) document.getElementById('keep').onclick = goOn;
}

// 画面を出してから 0.6 秒は、押しても何もしないようにする
function afterDelay(action) {
  const shownAt = Date.now();
  return (...args) => { if (Date.now() - shownAt > 600) action(...args); };
}

// 押した結果を記録して、次の問題へ。result は 'ok'（○ 分かった）・'unsure'（△ 自信なし）・'ng'（× 分からなかった）
// △（2026-12-18 追加）：記録の上では「分からなかった」の仲間（known は false、苦手として翌日以降に優先）だが、
//   次に出すのは UNSURE_DAYS 日後。間隔の段階は1つ戻すだけなので、次に分かれば △ の前と同じ間隔に戻る（延ばさない）。
function record(q, result) {
  const known = result === 'ok';
  const unsure = result === 'unsure';
  if (reviewing) {
    reviewResults[current] = { q, known, unsure }; // 復習は記録しない
  } else {
    const { word } = q.word;
    let lookups = q.word.lookups || 0;
    if (q.item.before !== undefined) {
      // 付け直し：答える前の記録に戻してから、もう一度付ける（出た回数や間隔が二重に変わらないように）
      // 検索回数は最初に答えたときの値を使う（答えたあとにまた調べた単語が、すぐ出るままになるように）
      lookups = state.stats[word].lookupsAtLast;
      if (q.item.before) state.stats[word] = { ...q.item.before };
      else delete state.stats[word];
    } else {
      q.item.before = state.stats[word] ? { ...state.stats[word] } : null;
    }
    q.item.known = known;
    q.item.unsure = unsure || undefined;
    const today = state.today.date;
    const isNew = !state.stats[word];
    const s = state.stats[word] || (state.stats[word] = { seen: 0, known: 0 });

    // 次に出す日を決める
    let streak = isNew ? 0 : streakOf(s);
    if (!isNew && lookedUpAgain(q.word, lookups)) streak = 0; // また調べた＝覚えていなかったので、最初から
    if (known) {
      // 予定の日より早く出たときは、分かっても間隔は延ばさない（早く出たぶん、本当に覚えたかは分からないため）
      const early = !isNew && streak > 0 && dueDate(s) > today;
      if (!early) streak += 1;
      s.due = addDays(today, intervalFor(streak));
    } else if (unsure) {
      streak = Math.max(0, streak - 1);
      s.due = addDays(today, UNSURE_DAYS);
    } else {
      streak = 0;
      s.due = addDays(today, 1); // 分からなかった単語は翌日
    }
    s.streak = streak;

    s.seen += 1;
    if (known) s.known += 1;
    if (unsure) s.unsure = (s.unsure || 0) + 1;
    s.lastDate = today;
    s.lastKnown = known;
    s.lastUnsure = unsure;
    s.lookupsAtLast = lookups; // このときの検索回数を覚えておき、あとで増えたかを見る
    saveState(); // 1問ごとに保存（途中でアプリを閉じても消えない）
  }
  goOn();
}

// 単語の絵（pics.json にあるものだけ）。img で出すので、絵の中に何が書かれていても動くことはない
function picture(word) {
  if (!Object.hasOwn(pics, word)) return '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 150">${pics[word]}</svg>`;
  return `<img class="pic" alt="" src="data:image/svg+xml,${encodeURIComponent(svg)}">`;
}

// 答え：絵・単語・意味・例文（答えの部分を太字）・訳
function answerCard(q) {
  const w = q.word;
  let html = `<div class="answer">
    ${picture(w.word)}
    <p class="word en" lang="en">${esc(w.word)}</p>
    <p class="meaning">${esc(w.meaning)}</p>`;
  if (q.ex) {
    html += `<p class="ex en" lang="en">${highlight(q.ex.en, q.ex.blank || w.word)}</p>
      <p class="ja">${esc(q.ex.ja)}</p>`;
  }
  return html + '</div>';
}

function highlight(sentence, target) {
  const m = findWord(sentence, target);
  if (!m) return esc(sentence);
  return esc(sentence.slice(0, m.index))
    + '<strong>' + esc(sentence.slice(m.index, m.index + m.length)) + '</strong>'
    + esc(sentence.slice(m.index + m.length));
}

// ---- 結果 ----
function showSummary() {
  currentView = showSummary;
  inRecords = false;
  current = -1;
  const results = reviewing ? reviewResults : questions.map((q) => ({ q, known: q.item.known, unsure: !!q.item.unsure }));
  const known = results.filter((r) => r.known).length;
  const unsureList = results.filter((r) => r.unsure);
  const unknown = results.filter((r) => !r.known && !r.unsure);
  const [, m, d] = state.today.date.split('-').map(Number);

  const setName = round > 1 ? `${round}セット目` : '';
  progress.textContent = reviewing ? '復習の結果' : (setName ? `${setName}の結果` : '今日の結果');
  renderTabs();
  let html = `<p class="type">${m}月${d}日${setName ? ` ${setName}` : ''}${reviewing ? '（復習・記録なし）' : ''}</p>
    <p class="score">${results.length}問中 ${known}問 分かった${unsureList.length ? `<small>（自信なし ${unsureList.length}問）</small>` : ''}</p>`;
  const wordList = (title, list) => `<h2>${title}</h2><ul class="wrong-list">`
    + list.map((r) => `<li><span class="en" lang="en">${esc(r.q.word.word)}</span><span>${esc(r.q.word.meaning)}</span></li>`).join('')
    + '</ul>';
  if (unknown.length > 0) html += wordList('分からなかった単語', unknown);
  if (unsureList.length > 0) html += wordList('自信がなかった単語', unsureList);

  // 次にすることを選ぶ。結果は1問ごとに保存してあるので、どれを押しても消えない
  // 「次の10問」は、今日まだ出していない単語があるときだけ（追加のセットも記録する）
  const left = wordsLeftToday().length;
  html += `<div class="next-steps">
      <button id="finish" class="primary">今日は終わり</button>
      <button id="again" class="wide">この${questions.length}問をもう一度</button>
      ${left > 0 ? `<button id="next" class="wide">次の${Math.min(left, QUESTIONS_PER_DAY)}問</button>` : ''}
    </div>`;
  app.innerHTML = html;

  // 最後の問題の ○△× と同じ場所に出ることがあるので、続けて2回触れても進まないようにする
  document.getElementById('finish').onclick = afterDelay(showFinish);
  if (left > 0) {
    document.getElementById('next').onclick = afterDelay(() => {
      round += 1;
      const items = pickSet(round);
      state.today.items.push(...items);
      saveState(); // 途中で閉じても、このセットの続きから始まるように先に保存する
      questions = buildQuestions(items);
      reviewing = false;
      current = 0;
      showQuestion();
    });
  }
  document.getElementById('again').onclick = afterDelay(() => {
    reviewing = true;
    reviewResults = [];
    current = 0;
    showQuestion();
  });
}

// ---- 「今日は終わり」の画面：これまでの記録と、今日の残り ----
function showFinish() {
  currentView = showFinish;
  inRecords = false;
  progress.textContent = '今日は終わり';
  renderTabs();

  // 今日の記録（2セット以上解いた日は合計も出す）と、これまでの記録
  const answered = state.today.items.filter((it) => it.known !== undefined);
  const seenCount = words.filter((w) => state.stats[w.word]).length;
  const weakCount = words.filter((w) => isWeak(w)).length;
  let html = '<h2 class="first">これまでの記録</h2><dl class="stats">';
  if (round > 1) {
    html += `<div><dt>今日の合計（分かった）</dt><dd>${answered.filter((it) => it.known).length} / ${answered.length}問</dd></div>`;
  }
  const longCount = words.filter((w) => state.stats[w.word] && streakOf(state.stats[w.word]) >= 3).length;
  html += `<div><dt>これまでに出した単語</dt><dd>${seenCount} / ${words.length}語</dd></div>
      <div><dt>苦手として残っている単語</dt><dd>${weakCount}語</dd></div>
      <div><dt>ほぼ覚えた単語<small>2週間以上あけて出すもの</small></dt><dd>${longCount}語</dd></div>
    </dl>`;

  // 出す日が来ているのに今日まだ出していない単語の数も出す（1日10問で復習が追いついているかを見るため。2026-12-16 追加）
  const leftWords = wordsLeftToday();
  const dueLeft = leftWords.filter(isDue).length;
  const newLeft = leftWords.filter((w) => !state.stats[w.word]).length;
  if (dueLeft > 0 || newLeft > 0) {
    html += `<h2>今日の残り</h2><dl class="stats">
      <div><dt>出す日が来ている単語<small>今日まだ出していないもの</small></dt><dd>あと${dueLeft}語</dd></div>
      <div><dt>まだ一度も出していない単語</dt><dd>あと${newLeft}語</dd></div>
    </dl>`;
  }
  html += `<p class="tip">明日の朝、新しい10問が出ます。分からなかった単語は翌日、自信がなかった単語は${UNSURE_DAYS}日後、分かった単語は 3日→7日→14日→30日→60日 と間をあけて出します。</p>`;

  // 書き出しを勧める：一度も書き出していないか、最後に書き出してから EXPORT_REMIND_DAYS 日以上たったとき
  const sinceExport = state.lastExport ? daysBetween(state.lastExport, state.today.date) : null;
  if (seenCount > 0 && (sinceExport === null || sinceExport >= EXPORT_REMIND_DAYS)) {
    html += `<div class="card remind">
        <p>${sinceExport === null ? '記録をまだ書き出していません。' : `最後に記録を書き出してから${sinceExport}日たちました。`}
        スマホのデータが消えたときや機種を変えたときに戻せるよう、書き出しておくと安心です。</p>
        <button id="to-records" class="wide">記録を書き出す</button>
      </div>`;
  }
  html += '<button id="to-summary" class="wide">結果に戻る</button>';
  app.innerHTML = html;
  document.getElementById('to-summary').onclick = showSummary;

  const toRecords = document.getElementById('to-records');
  if (toRecords) toRecords.onclick = () => showRecords();
}

// ---- 設定の画面：記録の書き出し・読み込み、毎朝の通知（2026-12-11 追加） ----
// 記録はスマホの Chrome の中（localStorage）にしかないので、データを消したときや機種を変えたときに戻せるよう、
// ファイルに書き出して、あとで読み込めるようにする。
let recordsReturn = null; // 設定の画面を閉じたときに戻る先（問題の途中など）と、そのときの上の表示

function showRecords() {
  if (!state) return; // words.json を読めていないときなど
  if (!inRecords) recordsReturn = { view: currentView, progress: progress.textContent }; // 単語の一覧から戻ったときは取り直さない
  inRecords = true;
  progress.textContent = '設定';
  tabs.hidden = true;
  document.getElementById('records-btn').hidden = true;
  scrollTo(0, 0);

  // 共有（ドライブ・Gmail などに渡す）が使えるか。Chrome は JSON を共有で渡せないので、テキストファイルにして渡す
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [exportFile('txt')] }));
  const latest = latestAdded();
  let html = `<h2 class="first">登録されている単語</h2>
    <dl class="stats">
      <div><dt>単語の数</dt><dd>${words.length}語</dd></div>
      <div><dt>いちばん新しく調べた日</dt><dd>${latest ? `${formatJa(latest)}（${words.filter((w) => w.added === latest).length}語）` : '—'}</dd></div>
      <div><dt>単語の一覧が更新された日時</dt><dd>${wordsUpdatedText()}</dd></div>
    </dl>
    <p class="tip">プロジェクトで調べた単語は、毎晩23時すぎに取り込まれます。前の日に調べた単語がここに出ていなければ、取り込みが止まっています。</p>
    <button id="wordlist" class="wide">単語の一覧を見る</button>
    <button id="repick" class="wide">今日の残りの問題を選び直す</button>
    <p class="tip">まだ解いていない問題を、いま入っている単語から選び直します。まだ出ていない単語（新しく入った単語など）を先に入れます。解いた問題の記録はそのまま。外れた単語は明日以降に出ます。</p>
    <p id="repick-msg" class="msg"></p>

    <h2>記録の書き出し・読み込み</h2>
    <dl class="stats">
      <div><dt>記録のある単語</dt><dd>${Object.keys(state.stats).length} / ${words.length}語</dd></div>
      <div><dt>最後に書き出した日</dt><dd id="last-export">${lastExportText()}</dd></div>
    </dl>
    <p>記録はこのスマホの Chrome の中にだけあります。Chrome のデータを消したり機種を変えたりすると消えるので、ときどき書き出してください。Google ドライブに保存しておくと、機種を変えても読み込めます。</p>`;
  if (canShare) html += '<button id="share" class="primary">書き出して共有（ドライブ・Gmail など）</button>';
  html += `<button id="download" class="${canShare ? 'wide' : 'primary'}">書き出してこのスマホに保存（ダウンロード）</button>
    <button id="import" class="wide">書き出した記録を読み込む</button>
    <input id="import-file" type="file" accept=".json,.txt,application/json,text/plain" hidden>
    <p class="tip">読み込むと、今の記録はファイルの内容に置き換わります。</p>
    <p id="records-msg" class="msg"></p>

    <h2>毎朝の通知</h2>
    <dl class="stats"><div><dt>状態</dt><dd id="push-status">確認中…</dd></div></dl>
    <button id="push-on" class="wide" hidden>毎朝の通知を受け取る</button>
    <div id="push-sub" hidden>
      <p>下の文字列をコピーして、Claude のチャットに貼ってください。職場の PC に登録すると、毎朝5時に通知が届きます。</p>
      <textarea id="push-json" readonly rows="5"></textarea>
      <button id="push-copy" class="wide">文字列をコピーする</button>
      <button id="push-off" class="wide">通知をやめる</button>
    </div>
    <p id="push-msg" class="msg"></p>

    <button id="back" class="wide">戻る</button>`;
  app.innerHTML = html;
  setupPush();

  const msg = (text, isError) => {
    const el = document.getElementById('records-msg');
    el.textContent = text;
    el.classList.toggle('error', !!isError);
  };
  const done = (text) => {
    state.lastExport = todayString();
    saveState();
    document.getElementById('last-export').textContent = lastExportText();
    msg(text);
  };

  if (canShare) {
    document.getElementById('share').onclick = async () => {
      try {
        await navigator.share({ files: [exportFile('txt')], title: 'Ortho Words の記録' });
        done('書き出しました。');
      } catch (e) {
        if (e.name !== 'AbortError') msg('共有できませんでした。「このスマホに保存」を試してください。', true); // AbortError は自分でやめたとき
      }
    };
  }

  document.getElementById('download').onclick = () => {
    const file = exportFile('json');
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    done(`「${file.name}」を保存しました（スマホの「ダウンロード」フォルダ）。`);
  };

  const fileInput = document.getElementById('import-file');
  document.getElementById('import').onclick = () => fileInput.click();
  fileInput.onchange = async () => {
    const f = fileInput.files[0];
    fileInput.value = ''; // 同じファイルをもう一度選んでも動くように
    if (!f) return;
    let data = null;
    try {
      data = JSON.parse(await f.text());
    } catch (e) {
      // 下でまとめて知らせる
    }
    if (!data || data.app !== 'ortho-words' || !data.state || data.state.version !== 1
        || !data.state.stats || typeof data.state.stats !== 'object') {
      msg('このファイルは読み込めません（Ortho Words で書き出した記録ではないようです）。', true);
      return;
    }
    const when = data.exportedAt ? formatJa(formatDate(new Date(data.exportedAt))) : '日付の分からない日';
    const ok = confirm(`${when}に書き出した記録（${Object.keys(data.state.stats).length}語分）を読み込みます。\n`
      + `今の記録（${Object.keys(state.stats).length}語分）は置き換わります。よろしいですか？`);
    if (!ok) return;
    state = data.state;
    saveState();
    inRecords = false;
    start(); // 読み込んだ記録で、今日の問題を出し直す
  };

  document.getElementById('wordlist').onclick = showWordList;
  document.getElementById('repick').onclick = repickToday;

  document.getElementById('back').onclick = () => {
    inRecords = false;
    progress.textContent = recordsReturn.progress;
    if (recordsReturn.view) recordsReturn.view();
    else start();
  };
}

// ---- 単語の一覧（2026-12-16 追加）：調べた単語がちゃんと取り込まれているかを確かめる ----
// 調べた日（added）の新しい順に、日ごとにまとめて出す。いちばん新しい日の単語は色を変える。
// 右側は、このスマホでの出題の状態（まだ出ていない／次に出す日）
function showWordList() {
  progress.textContent = '単語の一覧';
  scrollTo(0, 0);
  const latest = latestAdded();
  const groups = new Map();
  [...words]
    .sort((a, b) => (b.added || '').localeCompare(a.added || ''))
    .forEach((w) => {
      const key = w.added || '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(w);
    });

  let html = `<p class="tip">全部で ${words.length}語。調べた日の新しい順です。右は、このスマホで次に出る日です。</p>`;
  for (const [date, list] of groups) {
    html += `<h2>${date ? formatJa(date) : '調べた日が分からない単語'}（${list.length}語）</h2><ul class="wordlist">`;
    for (const w of list) {
      html += `<li${date && date === latest ? ' class="new"' : ''}><span class="s">${esc(wordStatus(w))}</span>`
        + `<span class="w en" lang="en">${esc(w.word)}</span><span class="m">${esc(w.meaning)}</span></li>`;
    }
    html += '</ul>';
  }
  html += '<button id="list-back" class="wide">設定に戻る</button>';
  app.innerHTML = html;
  document.getElementById('list-back').onclick = showRecords;
}

// ---- 今日の残りの問題を選び直す（2026-12-16 追加） ----
// 今日の10問は朝に決まるので、その後で取り込まれた単語は翌日まで出ない。すぐ解きたいときに使う。
// 今のセットのうち解いていない問題を外し、同じ数を、まだ出ていない単語を先にして選び直す。解いた問題と記録はそのまま。
async function repickToday() {
  const msg = (text, isError) => {
    const el = document.getElementById('repick-msg');
    el.textContent = text;
    el.classList.toggle('error', !!isError);
  };
  try {
    const res = await fetch('words.json', { cache: 'no-store' }); // 取り込まれたばかりの単語も入れる
    words = await res.json();
    wordsUpdatedAt = res.headers.get('last-modified');
  } catch (e) {
    // 読めなければ、いま持っている単語で選ぶ
  }
  const items = state.today.items;
  const lastRound = Math.max(...items.map((it) => it.round || 1));
  const open = items.filter((it) => (it.round || 1) === lastRound && it.known === undefined);
  if (open.length === 0) {
    msg('今のセットはもう全部解いてあります。結果の画面の「次の10問」で、今日まだ出していない単語から出せます。');
    return;
  }
  if (!confirm(`まだ解いていない${open.length}問を、選び直します。よろしいですか？`)) return;
  state.today.items = items.filter((it) => !open.includes(it));
  const picked = pickSet(lastRound, open.length);
  state.today.items.push(...picked);
  saveState();
  inRecords = false;
  progress.textContent = recordsReturn ? recordsReturn.progress : '';
  start(); // 解いた問題の次から続ける
}

// このスマホでの出題の状態
function wordStatus(w) {
  const s = state.stats[w.word];
  if (!s) return 'まだ出ていない';
  if (lookedUpAgain(w)) return 'また調べた→次に出る';
  const due = dueDate(s);
  if (due <= state.today.date) return '次に出る';
  const [, m, d] = due.split('-').map(Number);
  return `次は${m}/${d}`;
}

// いちばん新しく調べた日（"2026-12-15" の形）。added のない単語しかなければ null
function latestAdded() {
  return words.reduce((max, w) => (w.added && (!max || w.added > max) ? w.added : max), null);
}

// words.json の Last-Modified を「12月16日 10:05」の形に。取れなければ「分からない」
function wordsUpdatedText() {
  const d = wordsUpdatedAt ? new Date(wordsUpdatedAt) : null;
  if (!d || isNaN(d)) return '分からない';
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ---- 毎朝の通知（Web プッシュ） ----
// スマホで「受け取る」を押すと、通知の宛先（購読の文字列）ができる。それを Claude 経由で職場の PC に登録すると、
// PC が毎朝5時に合図を送り、sw.js が通知を出す。PC 側の秘密の鍵と対になる公開の鍵が、下の VAPID_PUBLIC_KEY。
const VAPID_PUBLIC_KEY = 'BNBYv_mGcJtwfif-Qe8PsAwA_cK2ooI3eY0BZl7enl_eSkbqfcjjnSzUeZlMQKzwGy5Wih3AcQ5hB8atVN3mSFc';

async function setupPush() {
  const status = document.getElementById('push-status');
  const onBtn = document.getElementById('push-on');
  const subBox = document.getElementById('push-sub');
  const msg = (text, isError) => {
    const el = document.getElementById('push-msg');
    el.textContent = text;
    el.classList.toggle('error', !!isError);
  };

  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    status.textContent = 'このブラウザでは使えません';
    return;
  }
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) {
    status.textContent = 'まだ準備中です（電波のあるところでアプリを開き直してください）';
    return;
  }

  const refresh = async () => {
    const sub = await reg.pushManager.getSubscription();
    onBtn.hidden = !!sub;
    subBox.hidden = !sub;
    if (Notification.permission === 'denied') {
      status.textContent = '通知が止められています。スマホの「設定」→「アプリ」→ Ortho Words →「通知」で許可してください';
      onBtn.hidden = true;
    } else if (sub) {
      status.textContent = '受け取る（毎朝5時）';
      document.getElementById('push-json').value = JSON.stringify(sub);
    } else {
      status.textContent = '受け取らない';
    }
  };
  await refresh();

  onBtn.onclick = async () => {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        msg('通知が許可されませんでした。', true);
        await refresh();
        return;
      }
      await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64UrlToBytes(VAPID_PUBLIC_KEY) });
      await refresh();
      msg('受け取る設定にしました。下の文字列をコピーして、Claude に渡してください。');
    } catch (e) {
      msg(`設定できませんでした（${e.message}）`, true);
    }
  };

  document.getElementById('push-copy').onclick = async () => {
    const box = document.getElementById('push-json');
    try {
      await navigator.clipboard.writeText(box.value);
    } catch (e) {
      box.select();
      document.execCommand('copy'); // 古いやり方でもう一度
    }
    msg('コピーしました。Claude のチャットに貼ってください。');
  };

  document.getElementById('push-off').onclick = async () => {
    const sub = await reg.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
    await refresh();
    msg('通知をやめました。もう一度受け取るときは、また文字列を Claude に渡してください。');
  };
}

// "BNBY…"（URL で使える Base64）→ バイトの並び
function b64UrlToBytes(s) {
  const b64 = (s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

// 書き出すファイル。中身は記録そのもの（state）に、どのアプリのものか・いつ書き出したかを添えたもの
function exportFile(ext) {
  const data = {
    app: 'ortho-words',
    format: 1,
    exportedAt: new Date().toISOString(),
    state: { ...state, lastExport: todayString() },
  };
  const name = `ortho-words-record-${todayString()}.${ext}`;
  return new File([JSON.stringify(data)], name, { type: ext === 'txt' ? 'text/plain' : 'application/json' });
}

function lastExportText() {
  if (!state.lastExport) return 'まだ書き出していません';
  const n = daysBetween(state.lastExport, todayString());
  return `${formatJa(state.lastExport)}（${n === 0 ? '今日' : `${n}日前`}）`;
}

// ---- 記録の読み書き ----
// 中身：{ version, stats: { 単語: { seen, known, unsure, lastDate, lastKnown, lastUnsure, lookupsAtLast, streak, due } }, today: { date, items: [{ word, type, ex, round, known, unsure, before }] }, lastExport }
// unsure・lastUnsure は「自信なし」（2026-12-18 追加。△のとき known・lastKnown は false）
// before は、答える前のその単語の stats（初めての単語なら null）。○△× を付け直すときに、ここへ戻してから付ける
// lastExport は最後に記録を書き出した日（2026-12-11 追加）
// streak は「分かった」が続いた回数、due は次に出す日（2026-12-11 追加。それより前の記録にはないので streakOf・dueDate で補う）
// items には、その日に出したセットが順に並ぶ（round が何セット目か）
function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (s && s.version === 1) return s;
  } catch (e) {
    // 読めなければ新しく始める
  }
  return { version: 1, stats: {}, today: null };
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    // 保存できない環境（プライベートモードなど）でも、解くことはできるようにしておく
  }
}

// 今日の日付（スマホの時刻で "2026-12-11" の形）
// 動作確認用：アドレスの最後に ?date=2026-12-12 と付けると、その日として動く
function todayString() {
  const forced = new URLSearchParams(location.search).get('date');
  if (forced && /^\d{4}-\d{2}-\d{2}$/.test(forced)) return forced;
  return formatDate(new Date());
}

// "2026-12-11" に n 日足した日付（月末・年末もまたげる）
function addDays(dateString, n) {
  const [y, m, d] = dateString.split('-').map(Number);
  return formatDate(new Date(y, m - 1, d + n));
}

// 2つの日付（"2026-12-11" の形）の間の日数
function daysBetween(from, to) {
  const toDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  return Math.round((toDate(to) - toDate(from)) / 86400000);
}

// "2026-12-11" → "2026年12月11日"
function formatJa(s) {
  const [y, m, d] = s.split('-').map(Number);
  return `${y}年${m}月${d}日`;
}

function formatDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ---- 小さな道具 ----
// 配列の順番をばらばらにした新しい配列を返す（元の配列は変えない）
function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 文字をそのまま画面に出すときは、< や & を記号に置き換える（HTML として解釈されないように）
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
