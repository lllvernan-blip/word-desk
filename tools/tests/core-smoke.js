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

  await test('MCQ en2zh: no semicolon leak and no overlapping distractors on polysemous words', async () => {
    const poly = wtp.library.filter((w) => w.meanings.length >= 2);
    assert(poly.length > 1000, 'many polysemous words exist');
    const step = Math.max(1, Math.floor(poly.length / 80));
    let checked = 0;
    for (let i = 0; i < poly.length && checked < 80; i += step) {
      const w = poly[i];
      const card = { word: w, dir: 'en2zh', method: 'choice', choices: [] };
      wtp.buildChoices(card);
      if (card.method !== 'choice') continue;
      checked++;
      assertEqual(card.choices.length, 4, '4 choices for ' + w.word);
      assertEqual(card.choices.filter((c) => c.ok).length, 1, 'exactly 1 ok for ' + w.word);
      const norms = new Set();
      for (const c of card.choices) {
        assert(!/[；;]/.test(c.text), 'choice text must not leak semicolon for ' + w.word + ': ' + c.text);
        assert(!norms.has(c.text), 'duplicate choice text for ' + w.word + ': ' + c.text);
        norms.add(c.text);
      }
      assert(w.meanings.join('；').includes('；'), 'full meanings still preserved for reveal/result');
    }
    assert(checked >= 50, 'verified at least 50 polysemous en2zh questions');
  });

  await test('MCQ zh2en: strictly single acceptable answer via gradeEnglish', async () => {
    const lib = wtp.library;
    const step = Math.max(1, Math.floor(lib.length / 80));
    let checked = 0;
    for (let i = 0; i < lib.length && checked < 80; i += step) {
      const w = lib[i];
      const card = { word: w, dir: 'zh2en', method: 'choice', choices: [] };
      wtp.buildChoices(card);
      if (card.method !== 'choice') continue;
      checked++;
      assertEqual(card.choices.length, 4, '4 choices for ' + w.word);
      for (const c of card.choices) {
        const g = wtp.gradeEnglish(w, c.text);
        if (c.ok) assertEqual(g.level, 'exact', 'correct choice grades exact for ' + w.word);
        else assertEqual(g.level, 'wrong', 'distractor ' + c.text + ' must grade wrong for ' + w.word + ', got ' + g.level);
      }
    }
    assert(checked >= 50, 'verified at least 50 zh2en questions');
  });

  await test('gloss fixes & noise demotion: still/mean corrected and noise retained', async () => {
    assertEqual(wtp.rawCoreCount, 3000, 'rawCoreCount stays 3000');
    const still = wtp.library.find((w) => w.lower === 'still');
    const mean = wtp.library.find((w) => w.lower === 'mean');
    assert(still && still.meanings[0].includes('仍然') && still.meanings.join('；').includes('静止的'), 'still gloss fixed');
    assert(mean && mean.meanings[0].includes('意思是') && mean.meanings.join('；').includes('打算'), 'mean gloss fixed');
    for (const k of ['erm', 'john', 'david', 'paul', 'george']) {
      assert(!!wtp.library.find((w) => w.lower === k), 'noise word retained for lookup: ' + k);
      assert(wtp.isDemotedWord(k), 'noise word marked demoted: ' + k);
    }
    assert(!wtp.isDemotedWord('peter'), 'verb peter kept normal');
  });

  await test('cache invalidation: setLibMode invalidates before pruning pos/letter/affix filters', async () => {
    const prevMode = wtp.settings.libMode;
    const prevFilters = wtp.filters;
    // Prime cache with 'all'
    assert(wtp.library.length > 3300, 'all mode library populated');
    prevFilters.prefixes.add('un-');
    prevFilters.pos = 'adj';
    prevFilters.letter = 'u';
    wtp.setLibMode('user');
    assertEqual(wtp.library.length, 0, 'user mode library empty');
    assertEqual(prevFilters.prefixes.size, 0, 'prefix pruned against new empty library');
    assertEqual(prevFilters.pos, '', 'pos pruned against new empty library');
    assertEqual(prevFilters.letter, '', 'letter pruned against new empty library');
    wtp.setLibMode(prevMode);
    assert(wtp.library.length > 3300, 'all mode restored after invalidate');
  });

  await test('newWordOrder: curated-first default, freq mode, due priority & backup compat', async () => {
    const prevOrder = wtp.settings.newWordOrder;
    const prevBatch = wtp.settings.reviewBatch;
    const prevDailyNew = wtp.settings.dailyNew;
    wtp.settings.reviewBatch = 10;
    wtp.settings.dailyNew = 15;

    wtp.settings.newWordOrder = 'curated';
    const bCurated = wtp.dailyBatch();
    assertEqual(bCurated.fresh.length, 10, 'curated batch has 10 fresh words');
    assert(bCurated.fresh.every((w) => wtp.isCuratedWord(w)), 'curated-first places curated affix words first');
    assert(bCurated.fresh.every((w) => !wtp.isDemotedWord(w)), 'no demoted noise word in curated batch');

    wtp.settings.newWordOrder = 'freq';
    const bFreq = wtp.dailyBatch();
    assertEqual(bFreq.fresh.length, 10, 'freq batch has 10 fresh words');
    assert(bFreq.fresh.some((w) => !wtp.isCuratedWord(w)), 'freq mode serves high-frequency core words');
    assert(bFreq.fresh.every((w) => !wtp.isDemotedWord(w)), 'no demoted noise word in top freq batch');

    // Due review always takes priority over new words in both orders
    wtp.srsMap.very = { word: 'very', due: 1, state: 'review', stability: 1, reps: 1 };
    wtp.settings.newWordOrder = 'curated';
    const bDue = wtp.dailyBatch();
    assertEqual(bDue.due[0].lower, 'very', 'due word stays ahead of curated new words');
    delete wtp.srsMap.very;

    // BACKUP_SCHEMA=1 compat: missing/invalid newWordOrder falls back cleanly, valid value preserved
    const parsedOld = wtp.parseBackup({ app: 'word-desk', schemaVersion: 1, data: { settings: { libMode: 'all' } } });
    assertEqual(parsedOld.settings.newWordOrder, 'curated', 'old backup preserves current newWordOrder');
    const parsedFreq = wtp.parseBackup({ app: 'word-desk', schemaVersion: 1, data: { settings: { newWordOrder: 'freq', libMode: 'builtin' } } });
    assertEqual(parsedFreq.settings.newWordOrder, 'freq', 'valid newWordOrder preserved');
    assertEqual(parsedFreq.settings.libMode, 'builtin', 'libMode unchanged');
    const parsedBad = wtp.parseBackup({ app: 'word-desk', schemaVersion: 1, data: { settings: { newWordOrder: 'bogus', libMode: 'bogus' } } });
    assertEqual(parsedBad.settings.newWordOrder, 'curated', 'invalid newWordOrder falls back');
    assertEqual(parsedBad.settings.libMode, 'all', 'invalid libMode falls back to all');

    wtp.settings.newWordOrder = prevOrder;
    wtp.settings.reviewBatch = prevBatch;
    wtp.settings.dailyNew = prevDailyNew;
  });

  __PRINT__('--');
  __PRINT__('JS_TESTS: PASS=' + pass + ' FAIL=' + fail);
  if (fail > 0) {
    if (typeof process !== 'undefined' && process.exit) process.exit(1);
    throw new Error('JS tests failed: ' + fail);
  }
})();
