(async function runTests() {
  let pass = 0;
  let fail = 0;

  function assert(cond, msg) {
    if (!cond) {
      fail++;
      __PRINT__('FAIL  ' + msg);
      throw new Error('Assertion failed: ' + msg);
    }
  }

  function assertEqual(actual, expected, msg) {
    if (actual !== expected) {
      fail++;
      __PRINT__('FAIL  ' + msg + ' (got=' + JSON.stringify(actual) + ', expected=' + JSON.stringify(expected) + ')');
      throw new Error('Assertion failed: ' + msg);
    }
  }

  async function test(name, fn) {
    try {
      await fn();
      pass++;
      __PRINT__('PASS  ' + name);
    } catch (e) {
      fail++;
      __PRINT__('FAIL  ' + name + ': ' + (e && e.message ? e.message : e));
    }
  }

  // Wait for app.js async init() microtasks + timers to complete
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
    __drainTimers(10);
  }

  const wtp = window.__wtp;
  const pure = window.__WTP_PURE__;

  await test('boot: window.__wtp initialized with builtin corpus & sensitive list', async () => {
    assert(!!wtp, 'window.__wtp exists');
    assertEqual(wtp.builtinCount, 3400, 'builtinCount === 3400');
    assert(wtp.sensitive.loaded === true, 'sensitive.json loaded');
    assert(wtp.sensitive.removed.includes('rape'), 'high-risk word removed');
  });

  await test('corpus invariants: lowercase keys & no hidden words in distractors', async () => {
    const lib = wtp.library;
    assert(lib.length > 3300, 'library populated');
    for (const w of lib) {
      assertEqual(w.lower, w.word.toLowerCase(), 'lower matches word.toLowerCase(): ' + w.word);
      assert(!wtp.isHiddenWord(w), 'library() excludes hidden word: ' + w.word);
    }
    const sample = lib.find((w) => w.lower === 'important') || lib[0];
    // buildChoices mutates a card object; create a minimal card
    const card = { word: sample, dir: 'en2zh', method: 'choice', choices: [] };
    wtp.buildChoices(card);
    assert(card.choices.length === 4 || card.method === 'input', 'buildChoices populates 4 choices or falls back to input');
    if (card.choices.length === 4) {
      const correctCount = card.choices.filter((c) => c.ok).length;
      assertEqual(correctCount, 1, 'exactly 1 correct choice');
    }
  });

  await test('grading: gradeEnglish exact, close typo, short-word guard & negation guard', async () => {
    const imp = wtp.library.find((w) => w.lower === 'important');
    const happy = wtp.library.find((w) => w.lower === 'happy');
    const care = wtp.library.find((w) => w.lower === 'careful');
    assert(imp && happy && care, 'sample words exist');

    assertEqual(wtp.gradeEnglish(imp, 'Important ').level, 'exact', 'case & space insensitive');
    assertEqual(wtp.gradeEnglish(imp, 'importnat').level, 'close', 'typo within distance 2 on >=9 char word');
    assertEqual(wtp.gradeEnglish(imp, 'unimportant').level, 'wrong', 'negation prefix must never be close');
    assertEqual(wtp.gradeEnglish(happy, 'unhappy').level, 'wrong', 'unhappy vs happy is wrong');
    assertEqual(wtp.gradeEnglish(care, 'careless').level, 'wrong', 'careless vs careful is wrong');

    const book = { word: 'book', lower: 'book', meanings: ['书'], prefixes: [], suffixes: [] };
    assertEqual(wtp.gradeEnglish(book, 'look').level, 'wrong', 'short word (<5) has zero typo tolerance');
  });

  await test('FSRS: scheduling transitions, retrievability decay & interval bounds', async () => {
    const { FSRS } = pure;
    const now = 1700000000000;
    const empty = FSRS.empty('predict');
    assertEqual(empty.state, 'new', 'initial state is new');

    const rEasy = FSRS.schedule(empty, 4, now);
    assertEqual(rEasy.state, 'review', 'rating 4 on new word enters review directly');
    assert(rEasy.interval >= 1 && rEasy.interval <= 365, 'interval bounded [1, 365]');

    const rAgain = FSRS.schedule(rEasy, 1, now + 5 * 86400000);
    assertEqual(rAgain.state, 'relearning', 'rating 1 on review enters relearning');
    assertEqual(rAgain.lapses, 1, 'lapses incremented');

    const ret1 = FSRS.retrievability(1, rEasy.stability);
    const ret10 = FSRS.retrievability(10, rEasy.stability);
    assert(ret1 > ret10 && ret10 > 0, 'retrievability decreases monotonically');
  });

  await test('morphology: splitAffixes longest match & stem minimum length guard', async () => {
    const { splitAffixes } = pure;
    const res = splitAffixes({ word: 'uncomfortable', prefixes: ['un-'], suffixes: ['-able'] });
    assertEqual(res.prefix[0], 'un-', 'prefix extracted');
    assertEqual(res.suffix[0], '-able', 'suffix extracted');
    assertEqual(res.stem, 'comfort', 'stem extracted cleanly');

    const shortWord = splitAffixes({ word: 'redo', prefixes: ['re-'], suffixes: [] });
    assertEqual(shortWord.prefix.length, 0, 'requires > core.length + 2');
  });

  await test('backup: parseBackup validates schema & buildProgressPayload includes required stores', async () => {
    let threw = false;
    try { wtp.parseBackup({ schemaVersion: 1, data: {} }); } catch (e) { threw = true; }
    assert(threw, 'rejects backup missing app: word-desk');

    let futureThrew = false;
    try { wtp.parseBackup({ app: 'word-desk', schemaVersion: 999, data: {} }); } catch (e) { futureThrew = true; }
    assert(futureThrew, 'rejects future schemaVersion');

    const parsed = wtp.parseBackup({
      app: 'word-desk',
      schemaVersion: 1,
      data: {
        userWords: [{ word: 'BioTech', meaning: '生物技术' }],
        srs: [{ word: 'BioTech', stability: 4.5, difficulty: 5, reps: 2, state: 'review', due: 1800000000000 }],
        blocked: ['Foo'],
        settings: { endpoint: 'http://insecure.example/log', listenRate: 0.8 }
      }
    });
    assertEqual(parsed.userWords[0].lower, 'biotech', 'userWord normalized to lowercase');
    assertEqual(parsed.srs[0].word, 'biotech', 'srs key normalized to lowercase');
    assertEqual(parsed.blocked[0], 'foo', 'blocked normalized to lowercase');
    assertEqual(parsed.settings.endpoint, '', 'insecure cross-origin http endpoint stripped');
    assertEqual(parsed.settings.listenRate, 0.8, 'listenRate preserved');

    const payload = await wtp.buildProgressPayload();
    assertEqual(payload.app, 'word-desk', 'payload app marker');
    assert('userWords' in payload.data && 'srs' in payload.data && 'blocked' in payload.data && 'wrongBook' in payload.data, 'payload contains all core stores');
  });

  await test('imports & blocking: CSV/JSON/TXT parsing and blocked exclusion from snapshot', async () => {
    const csv = wtp.parseCSVWords('word,meaning,pos\ntestword,测试词,n.\n');
    assertEqual(csv.words.length, 1, 'CSV parsed 1 word');
    assertEqual(csv.words[0].lower, 'testword', 'CSV lowercase key');

    wtp.srsMap.abandon = { word: 'abandon', due: 1, state: 'review' };
    const before = wtp.todaySnapshot().dueTotal;
    assert(Number.isFinite(before) && before > 0, 'snapshot review count contains the synthetic due review');
    assert(wtp.blockWord('abandon', 'test'), 'blockWord succeeds');
    assert(wtp.blockedWords.includes('abandon'), 'abandon in blockedWords');
    assertEqual(wtp.todaySnapshot().dueTotal, before - 1, 'blocked word is excluded from due reviews');
    wtp.unblockLast();
    assert(!wtp.blockedWords.includes('abandon'), 'unblockLast restores abandon');
    assertEqual(wtp.todaySnapshot().dueTotal, before, 'snapshot consistent after block/unblock');
    delete wtp.srsMap.abandon;
  });

  __PRINT__('--');
  __PRINT__('JS_TESTS: PASS=' + pass + ' FAIL=' + fail);
  if (fail > 0) {
    if (typeof process !== 'undefined' && process.exit) process.exit(1);
    throw new Error('JS tests failed: ' + fail);
  }
})();
