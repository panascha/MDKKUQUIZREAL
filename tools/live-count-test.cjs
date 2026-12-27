// js/live-count.js ใน jsdom (GAS และ gtag จำลอง) — NODE_PATH=/tmp/t/node_modules node tools/live-count-test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), path = require('path'), assert = require('assert');
const js = f => fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8').replace(/\r\n/g, '\n');
const core = js('quiz-core.js'), app = js('app.js');
const fn = name => { const i = app.indexOf('window.' + name + ' = '); assert(i >= 0, name); return app.slice(i, app.indexOf('\n};', i) + 3); };
const tick = () => new Promise(r => setTimeout(r, 20));

async function page(search, reply) {
    const w = new JSDOM('<body><div class="selection-container"><select id="year-select"></select><select id="subject-select"></select><div id="live-count-bar" style="display:none"></div></div>' +
        '<select id="sp-year-filter"><option value="">-</option></select><div id="sp-subject-list"></div></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://x.test/' + search }).window;
    w.eval(fs.readFileSync(require.resolve('jquery/dist/jquery.min.js'), 'utf8'));
    w.console.warn = () => {};
    w.events = []; w.gtag = (...a) => w.events.push(a);
    w.calls = 0; w.reply = reply;
    w.fetch = async url => { assert(url.includes('action=getLiveCounts')); w.calls++; const r = w.reply(); if (r instanceof Error) throw r; return { text: async () => r }; };
    w.APPSCRIPT_URL = 'https://gas.test/exec'; w.USE_LIVE_COUNT = true; w.escHtml = s => String(s);
    w.APP = { globalStructure: { category: [{ categoryId: 'c1', subjectRef: 'RP' }] }, allSubjectsList: null };
    w.eval(core.slice(0, core.indexOf('// REFACTOR/js/quiz-core.js')));
    w.eval("window.submitQuestion = window.hookable('submitQuestion', function () { if (window.pick) window.APP.current_question.state = true; });");
    w.eval(['yearSortKey', 'yearDisplayLabel', 'getSubjectPopularityCounts', 'sortSubjectsByPopularity', 'filterSubjectOptions', 'fillSubjectPickerList'].map(fn).join('\n'));
    w.eval(js('live-count.js'));
    await tick();
    return w;
}
const SUBJECTS = [{ id: 'CVS', name: 'Heart', year: 2 }, { id: 'RP', name: 'Repro', year: 3 }, { id: 'NS', name: 'Neuro', year: 2 }];
const ok = counts => () => JSON.stringify({ result: 'success', counts });
const bar = w => w.document.getElementById('live-count-bar');

(async () => {
    // แสดง: ตัวเลขมาก่อนรายชื่อวิชาก็ต้องขึ้น, วิชาที่เลือกอยู่หน้าสุด, ชื่อที่ไม่มีจริงไม่ขึ้น
    let w = await page('?subject=RP', ok({ CVS: 12, RP: 5, '<img>': 99, constructor: 4 }));
    assert.strictEqual(bar(w).style.display, 'none');
    w.APP.allSubjectsList = SUBJECTS; w.filterSubjectOptions('', 'RP');
    assert.strictEqual(bar(w).textContent, ' คนทำข้อสอบใน 30 นาทีล่าสุด: RP 5 คน · CVS 12 คน');
    assert.strictEqual(bar(w).style.display, 'block');
    w.fillSubjectPickerList(SUBJECTS); w.renderLiveCounts();
    const badge = id => [...w.document.querySelectorAll('[data-subject-id="' + id + '"] .live-count-badge')].map(x => x.textContent);
    assert.deepStrictEqual([badge('CVS'), badge('NS')], [['กำลังทำ 12 คน'], []]);

    // ดึงไม่ได้ทุกแบบ ⇒ ซ่อน และหยุดถามหลังพลาด 3 ครั้ง
    for (const bad of [() => new Error('offline'), () => 'Action not defined', () => '<html>404</html>', () => JSON.stringify({ result: 'error', message: 'unavailable' })]) {
        w.reply = bad; await w.refreshLiveCounts();
        assert.strictEqual(bar(w).style.display, 'none'); assert.deepStrictEqual(badge('CVS'), []);
        w.reply = ok({ CVS: 1 }); await w.refreshLiveCounts(); assert.strictEqual(bar(w).style.display, 'block');
    }
    w.reply = () => new Error('offline'); const before = w.calls;
    for (let i = 0; i < 6; i++) await w.refreshLiveCounts();
    assert.strictEqual(w.calls - before, 3);

    // ส่ง: ครั้งเดียวต่อข้อ มีแค่รหัสวิชา ไม่ส่งถ้ายังไม่ได้เลือกคำตอบ
    const q = () => ({ questionId: 'q1', select: 'A', answer: 'A', state: false, category: ['zz', 'c1'] });
    w.APP.current_question = q(); w.pick = false; w.submitQuestion(); assert.strictEqual(w.events.length, 0);
    w.pick = true; w.submitQuestion(); w.submitQuestion();
    const sent = JSON.stringify(w.events);
    assert.strictEqual(sent, '[["event","quiz_answer",{"page_title":"quiz:RP"}]]');
    w = await page('', ok({})); w.pick = true; // โหมดทุกวิชา: ใช้วิชาของหมวด
    w.APP.current_question = q(); w.submitQuestion(); assert.strictEqual(w.events[0][2].page_title, 'quiz:RP');
    w.USE_LIVE_COUNT = false; w.APP.current_question = q(); w.submitQuestion(); assert.strictEqual(w.events.length, 1);
    const c = w.calls; await w.refreshLiveCounts(); assert.strictEqual(w.calls, c);
    w.USE_LIVE_COUNT = true; delete w.gtag; w.APP.current_question = q(); w.submitQuestion(); // ad blocker: ไม่พัง
    console.log('live-count-test: ok');
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
