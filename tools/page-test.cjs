// ทดสอบโค้ดหน้าเว็บจริงใน jsdom + jQuery (เครือข่าย/Swal จำลอง)
//   npm install --no-save --prefix /tmp/t jsdom@26.1.0 jquery@3.7.1 && NODE_PATH=/tmp/t/node_modules node tools/page-test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), path = require('path'), assert = require('assert');
const js = f => fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8');
const w = new JSDOM('<body><div id="vote-rows-container"></div><div id="out"></div></body>', { runScripts: 'outside-only', url: 'https://x.test/' }).window;
w.eval(fs.readFileSync(require.resolve('jquery/dist/jquery.min.js'), 'utf8'));
w.eval(js('purify.min.js')); w.eval(js('safe-html.js'));
const swal = []; w.Swal = { fire: (...a) => { swal.push(a); return Promise.resolve({}); }, showLoading() {} };
w.APP = { globalStructure: { subjects: [], category: [] }, votedQuestionIds: new Set(), sessionAutoVoteCount: 0, pendingVotesCache: {} };
w.addHook = () => {};
w.eval(js('vote.js'));
const live = el => [...el.querySelectorAll('*')].some(x => /^(img|script)$/i.test(x.nodeName) || [...x.attributes].some(a => /^on/i.test(a.name)));

(async () => {
    // ชิปตัวกรอง: value ต้องอ่านกลับได้ค่าเดิม (เคย escape ซ้อนจน "O&G" กลายเป็น "O&amp;G" แล้วหาข้อไม่เจอ)
    const ui = js('ui.js').replace(/\r\n/g, '\n');
    const grab = n => { const i = ui.indexOf('window.' + n + ' = '); assert(i >= 0, n); return ui.slice(i, ui.indexOf('\n};', i) + 3); };
    w.eval(grab('escapeAttrHtml') + '\n' + grab('buildAttributeFilterHTML'));
    w.formatAttrLabel = (d, r) => r; w.getAttrSelectionLabels = () => []; w.isJunkAttrTopic = () => false; w.getAttrTopicTier = () => 1;
    const raws = ['O&G', 'a"b', "it's", '<b>x</b>', 'A&amp;B'];
    const lists = new Proxy({}, { get: (t, k) => (k === 'topic' || k === 'examgroup' || k === 'year' ? raws.map(raw => ({ raw, count: 1 })) : []) });
    const selected = new Proxy({}, { get: () => [] });
    w.document.getElementById('out').innerHTML = w.buildAttributeFilterHTML({ lists, matchCount: 1 }, selected, {}, {});
    for (const dim of ['year', 'examgroup']) assert.deepStrictEqual([...w.document.querySelectorAll('input[name="filter-' + dim + '"]')].map(x => x.value).sort(), raws.slice().sort(), dim);

    // ชื่อหมวด/วิชาในกล่องโหวตเป็นข้อความ ไม่ใช่ HTML
    const evil = 'LEC <img src=x onerror=alert(1)>';
    w.APP.globalStructure = { subjects: [{ subjectId: 'S', subjectName: evil }], category: [{ subjectRef: 'S', accordionGroup: evil, categoryId: 'c1', categoryName: evil }] };
    w.addVoteRow('S');
    const box = w.document.getElementById('vote-rows-container');
    assert(!live(box));
    assert.strictEqual(box.querySelector('.category-select option[value="c1"]').textContent, evil);

    // โหวตที่เซิร์ฟเวอร์ปฏิเสธ: ห้ามขึ้นสำเร็จ ห้ามแก้หมวดในเครื่อง
    let patched = 0; w.applyQuestionPatchLocally = () => patched++; w.syncQuestionsToCache = async () => {}; w.showQuestion = () => {};
    for (const [res, ok] of [[{ result: 'error', message: 'ไม่พบหัวข้อ' }, false], [undefined, false], [{ result: 'success' }, true]]) {
        swal.length = 0; patched = 0; w.sendWithRetry = async () => res;
        await w.submitVoteData(['c1'], { questionId: 'q1', problem: 'p', category: [] });
        assert.strictEqual(patched, ok ? 1 : 0);
        assert.strictEqual(swal[swal.length - 1][0].icon, ok ? 'success' : 'error');
        assert.strictEqual(swal.some(a => a[0].icon === 'success'), ok);
    }
    console.log('page-test: ok');
})().catch(e => { console.error(e); process.exit(1); });
