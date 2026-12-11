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

let words = [];          // words.json の中身
let state = null;        // 保存している記録（loadState を参照）
let questions = [];      // 今解いているセットの問題
let round = 1;           // 今日の何セット目か（朝の10問が1）
let current = 0;         // セットの中で今何問目か（0から数える）
let reviewing = false;   // 「もう一度解く」の最中は記録しない
let reviewResults = [];  // 「もう一度解く」の結果（保存しない）

start();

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
  } catch (e) {
    app.innerHTML = '<p class="error">words.json を読み込めませんでした。serve.ps1 で開いているか確認してください。</p>';
    return;
  }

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
  current = questions.findIndex((q) => q.item.known === undefined);
  if (current === -1) showSummary();
  else showQuestion();
}

// ---- 1セット（10語）を選ぶ。今日もう出した単語は除く ----
// 優先順：①苦手で、出す日が来た単語（また調べた単語はすぐ） → ②出す日が来た単語（遅れているものから）
//        → ③まだ出していない単語（検索回数が多いものから） → ④出す日がまだ先の単語（日が近いものから。10問に足りないときだけ）
function pickSet(setNumber) {
  const stats = state.stats;
  const today = state.today.date;
  const byDue = (a, b) => dueDate(stats[a.word]).localeCompare(dueDate(stats[b.word]));
  const byLookups = (a, b) => (b.lookups || 0) - (a.lookups || 0);
  const pool = wordsLeftToday();
  const seen = pool.filter((w) => stats[w.word]);
  const isDue = (w) => lookedUpAgain(w) || dueDate(stats[w.word]) <= today;

  // 同じ条件の中では順番がばらばらになるよう、先に混ぜてから並べ替える
  const weak = shuffle(seen.filter((w) => isWeak(w) && isDue(w))).sort(byDue);
  const due = shuffle(seen.filter((w) => !isWeak(w) && isDue(w))).sort(byDue);
  const fresh = shuffle(pool.filter((w) => !stats[w.word])).sort(byLookups);
  const early = shuffle(seen.filter((w) => !isDue(w))).sort(byDue);
  const chosen = [...weak, ...due, ...fresh, ...early].slice(0, QUESTIONS_PER_DAY);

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
function lookedUpAgain(word) {
  const s = state.stats[word.word];
  return !!s && s.lookupsAtLast !== undefined && (word.lookups || 0) > s.lookupsAtLast;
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

// 例文の中の blank の部分を ____ に置き換える。見つからなければ null
function blankOut(sentence, blank) {
  const m = findWord(sentence, blank);
  if (!m) return null;
  const line = blank.trim().split(/\s+/).map(() => '____').join(' ');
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

// ---- 問題を表示する ----
function showQuestion() {
  const q = questions[current];
  progress.textContent = `${reviewing ? '復習 ' : ''}${round > 1 ? `${round}セット目 ` : ''}${current + 1} / ${questions.length}`;

  // promptHtml は太字などを含む表示用（highlight() で安全に作ったもの）。ふつうは prompt を文字のまま出す
  let html = `<p class="type">【${TYPE_LABELS[q.type]}】</p>
    <p class="prompt">${q.promptHtml || esc(q.prompt)}</p>`;
  if (q.ask) html += `<p class="hint">${esc(q.ask)}</p>`;
  if (q.hint) html += `<p class="hint">ヒント：${esc(q.hint)}</p>`;
  html += `<button id="reveal" class="primary">答えを見る</button>
    <p class="tip">頭の中で答えを決めてから押す。迷ったら「分からなかった」</p>`;
  app.innerHTML = html;

  const reveal = document.getElementById('reveal');
  reveal.onclick = () => showAnswer(q);
  reveal.focus(); // PC では Enter キーでも押せるように
}

// ---- 答えを見せて、分かったかどうかを自分で押してもらう ----
function showAnswer(q) {
  app.innerHTML = `
    <p class="type">【${TYPE_LABELS[q.type]}】</p>
    ${answerCard(q)}
    <div class="choices">
      <button id="known" class="ok">○ 分かった</button>
      <button id="unknown" class="ng">× 分からなかった</button>
    </div>`;
  document.getElementById('known').onclick = () => record(q, true);
  document.getElementById('unknown').onclick = () => record(q, false);
}

// 押した結果を記録して、次の問題へ
function record(q, known) {
  if (reviewing) {
    reviewResults.push({ q, known }); // 復習は記録しない
  } else {
    q.item.known = known;
    const today = state.today.date;
    const isNew = !state.stats[q.word.word];
    const s = state.stats[q.word.word] || (state.stats[q.word.word] = { seen: 0, known: 0 });

    // 次に出す日を決める
    let streak = isNew ? 0 : streakOf(s);
    if (!isNew && lookedUpAgain(q.word)) streak = 0; // また調べた＝覚えていなかったので、最初から
    if (known) {
      // 予定の日より早く出たときは、分かっても間隔は延ばさない（早く出たぶん、本当に覚えたかは分からないため）
      const early = !isNew && streak > 0 && dueDate(s) > today;
      if (!early) streak += 1;
      s.due = addDays(today, intervalFor(streak));
    } else {
      streak = 0;
      s.due = addDays(today, 1); // 分からなかった単語は翌日
    }
    s.streak = streak;

    s.seen += 1;
    if (known) s.known += 1;
    s.lastDate = today;
    s.lastKnown = known;
    s.lookupsAtLast = q.word.lookups || 0; // このときの検索回数を覚えておき、あとで増えたかを見る
    saveState(); // 1問ごとに保存（途中でアプリを閉じても消えない）
  }
  current += 1;
  if (current < questions.length) showQuestion();
  else showSummary();
}

// 答えのカード：単語・意味・例文（答えの部分を太字）・訳
function answerCard(q) {
  const w = q.word;
  let html = `<div class="card">
    <p class="word">${esc(w.word)}</p>
    <p>意味：${esc(w.meaning)}</p>`;
  if (q.ex) {
    html += `<p class="ex">${highlight(q.ex.en, q.ex.blank || w.word)}</p>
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
  const results = reviewing ? reviewResults : questions.map((q) => ({ q, known: q.item.known }));
  const known = results.filter((r) => r.known).length;
  const unknown = results.filter((r) => !r.known);
  const [, m, d] = state.today.date.split('-').map(Number);

  const setName = round > 1 ? `${round}セット目` : '';
  progress.textContent = reviewing ? '復習の結果' : (setName ? `${setName}の結果` : '今日の結果');
  let html = `<p class="type">${m}月${d}日${setName ? ` ${setName}` : ''}${reviewing ? '（復習・記録なし）' : ''}</p>
    <p class="score">${results.length}問中 ${known}問 分かった</p>`;
  if (unknown.length > 0) {
    html += '<p>分からなかった単語：</p><ul class="wrong-list">'
      + unknown.map((r) => `<li><strong>${esc(r.q.word.word)}</strong>：${esc(r.q.word.meaning)}</li>`).join('')
      + '</ul>';
  }

  // 今日の記録（2セット以上解いた日は合計も出す）と、これまでの記録
  const answered = state.today.items.filter((it) => it.known !== undefined);
  const seenCount = words.filter((w) => state.stats[w.word]).length;
  const weakCount = words.filter((w) => isWeak(w)).length;
  html += '<div class="card stats">';
  if (round > 1) {
    html += `<p>今日の合計：${answered.length}問中 ${answered.filter((it) => it.known).length}問 分かった</p>`;
  }
  const longCount = words.filter((w) => state.stats[w.word] && streakOf(state.stats[w.word]) >= 3).length;
  html += `<p>これまでに出した単語：${seenCount} / ${words.length}語</p>
      <p>苦手として残っている単語：${weakCount}語</p>
      <p>2週間以上あけて出す単語（ほぼ覚えた）：${longCount}語</p>
    </div>`;

  // 次のセット：今日まだ出していない単語があれば出せる（追加のセットも記録する）
  const left = wordsLeftToday().length;
  if (left > 0) {
    html += `<button id="next" class="primary">次の${Math.min(left, QUESTIONS_PER_DAY)}問</button>
      <p class="tip">今日まだ出していない単語から選びます。結果は記録します。</p>`;
  } else {
    html += `<p class="tip">今日はすべての単語（${words.length}語）を出しました。</p>`;
  }
  html += `<button id="again" class="wide">この${questions.length}問をもう一度（記録しない）</button>
    <p class="tip">明日の朝、新しい10問が出ます。分からなかった単語は翌日、分かった単語は 3日→7日→14日→30日→60日 と間をあけて出します。</p>`;
  app.innerHTML = html;

  if (left > 0) {
    document.getElementById('next').onclick = () => {
      round += 1;
      const items = pickSet(round);
      state.today.items.push(...items);
      saveState(); // 途中で閉じても、このセットの続きから始まるように先に保存する
      questions = buildQuestions(items);
      reviewing = false;
      current = 0;
      showQuestion();
    };
  }
  document.getElementById('again').onclick = () => {
    reviewing = true;
    reviewResults = [];
    current = 0;
    showQuestion();
  };
}

// ---- 記録の読み書き ----
// 中身：{ version, stats: { 単語: { seen, known, lastDate, lastKnown, lookupsAtLast, streak, due } }, today: { date, items: [{ word, type, ex, round, known }] } }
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
