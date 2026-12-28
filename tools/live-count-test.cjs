// js/live-count.js ใน jsdom (GAS และ gtag จำลอง) — NODE_PATH=/tmp/t/node_modules node tools/live-count-test.cjs
const { JSDOM } = require('jsdom'), fs = require('fs'), path = require('path'), assert = require('assert');
const js = f => fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8').replace(/\r\n/g, '\n');
const core = js('quiz-core.js'), app = js('app.js');
const fn = name => { const i = app.indexOf('window.' + name + ' = '); assert(i >= 0, name); return app.slice(i, app.indexOf('\n};', i) + 3); };
const tick = () => new Promise(r => setTimeout(r, 20));

async function page(search, reply, stored) {
    const w = new JSDOM('<body><div class="selection-container"><select id="year-select"></select><select id="subject-select"></select><div id="live-count-bar" style="display:none"></div></div>' +
        '<select id="sp-year-filter"><option value="">-</option></select><div id="sp-subject-list"></div></body>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://x.test/' + search }).window;
    w.eval(fs.readFileSync(require.resolve('jquery/dist/jquery.min.js'), 'utf8'));
    w.console.warn = () => {};
    if (stored) w.sessionStorage.setItem('mdkku_live_counts', stored);
    w.clock = 1e12; w.Date.now = () => w.clock; w.eval('window.setInterval = () => 0');
    w.IntersectionObserver = class { constructor(cb) { w.show = on => cb([{ isIntersecting: on }]); } observe() { w.show(true); } };
    w.events = []; w.gtag = (...a) => w.events.push(a);
    w.calls = 0; w.reply = reply;
    w.after = async s => { w.clock += s * 1e3; await w.refreshLiveCounts(); };
    w.fetch = async (url, opt) => { assert.strictEqual(opt.priority, 'low'); assert(url.includes('action=getLiveCounts')); w.calls++; const r = w.reply(); if (r instanceof Error) throw r; return { text: async () => r }; };
    w.APPSCRIPT_URL = 'https://gas.test/exec'; w.USE_LIVE_COUNT = true; w.escHtml = s => String(s);
    w.APP = { globalStructure: { category: [{ categoryId: 'c1', subjectRef: 'RP' }] }, allSubjectsList: null };
    if (stored) w.APP.allSubjectsList = SUBJECTS;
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
    assert.strictEqual(bar(w).style.display, 'block'); assert.strictEqual(bar(w).textContent, ''); // จองที่ไว้ก่อนเลขมา
    w.APP.allSubjectsList = SUBJECTS; w.filterSubjectOptions('', 'RP');
    assert.strictEqual(bar(w).textContent, ' คนทำข้อสอบใน 30 นาทีล่าสุด: RP 5 คน · CVS 12 คน');
    w.fillSubjectPickerList(SUBJECTS); w.renderLiveCounts();
    const badge = id => [...w.document.querySelectorAll('[data-subject-id="' + id + '"] .live-count-badge')].map(x => x.textContent);
    assert.deepStrictEqual([badge('CVS'), badge('NS')], [[' กำลังทำ 12 คน'], []]);
    assert(w.document.querySelector('[data-subject-id="CVS"]').textContent.endsWith('Heart กำลังทำ 12 คน'));

    // พลาดครั้งเดียวทุกแบบ ⇒ เลขเดิมยังอยู่ราว 3 นาที แล้วค่อยหาย และกลับมาเองเมื่อ backend หาย
    const down = () => JSON.stringify({ result: 'error', message: 'unavailable' });
    for (const bad of [() => new Error('offline'), () => 'Action not defined', () => '<html>404</html>', down]) {
        w = await page('', ok({ CVS: 7 })); w.APP.allSubjectsList = SUBJECTS; w.renderLiveCounts();
        w.reply = bad; await w.after(121); assert.strictEqual(w.calls, 2);
        assert(bar(w).textContent.includes('CVS 7'), 'kept after one miss');
        await w.after(170); assert(bar(w).textContent.includes('CVS 7'), 'kept for about 3 minutes');
        await w.after(15); assert.strictEqual(bar(w).textContent, '', 'dropped when too old');
    }
    // ล่มนาน (20 นาที): ถามห่างขึ้น ไม่เลิก แล้วเลขกลับมาภายใน 10 นาทีหลังหาย
    let from = w.calls; for (let i = 0; i < 80; i++) await w.after(15);
    assert(w.calls - from >= 1 && w.calls - from <= 4, 'backs off: ' + (w.calls - from));
    w.reply = ok({ CVS: 8 }); for (let i = 0; i < 41; i++) await w.after(15);
    assert(bar(w).textContent.includes('CVS 8'), 'comes back without a reload');
    // หน้าที่เปิดมาตอน GA ล่มพอดี ก็ต้องกลับมาเอง
    w = await page('', down); w.APP.allSubjectsList = SUBJECTS;
    for (let i = 0; i < 24; i++) await w.after(15);
    w.reply = ok({ CVS: 9 }); for (let i = 0; i < 41; i++) await w.after(15);
    assert(bar(w).textContent.includes('CVS 9'), 'page opened during a failure recovers');
    // busy ไม่นับเป็นพลาด: เลขเดิมอยู่ และถามใหม่ใน 30 วินาที
    w.reply = () => JSON.stringify({ result: 'error', message: 'busy' }); await w.after(601);
    w.reply = ok({ CVS: 10 }); await w.after(31); assert(bar(w).textContent.includes('CVS 10'), 'busy retries soon');
    // ยังไม่ตั้งค่า GA ⇒ เลิกถาม
    w = await page('', () => JSON.stringify({ result: 'error', message: 'not_configured' }));
    for (let i = 0; i < 80; i++) await w.after(15);
    assert.strictEqual(w.calls, 1);
    // แถบเลื่อนพ้นจอ (กำลังทำข้อสอบ) ⇒ ไม่ถาม ; กลับมาเห็น หรือเปิด popup เลือกวิชา ⇒ ถาม
    w = await page('', ok({ CVS: 3 })); w.APP.allSubjectsList = SUBJECTS; w.document.getElementById('sp-subject-list').remove();
    w.show(false); for (let i = 0; i < 80; i++) await w.after(15);
    assert.strictEqual(w.calls, 1, 'no request while the bar is off screen');
    w.show(true); await tick(); assert.strictEqual(w.calls, 2);
    w.show(false); w.clock += 121e3; w.$('body').append('<div id="sp-subject-list"></div>'); w.fillSubjectPickerList(SUBJECTS); await tick();
    assert.strictEqual(w.calls, 3);

    // ?subject=cvs = วิชา CVS ทั้งตอนส่งและตอนแสดง
    w = await page('?subject=cvs', ok({ RP: 9, CVS: 4 })); w.pick = true;
    w.APP.allSubjectsList = SUBJECTS;
    w.APP.current_question = { questionId: 'q0', state: false }; w.submitQuestion(); assert.strictEqual(w.events[0][2].page_title, 'quiz:CVS');
    w.renderLiveCounts(); assert(bar(w).textContent.includes(': CVS 4'));

    // ข้อความที่ไม่ใช่รหัสวิชาใน URL ห้ามหลุดเข้า GA (รวมตอนที่รายชื่อวิชายังไม่มา)
    for (const list of [SUBJECTS, null]) {
        w = await page('?subject=someone@example.com', ok({})); w.APP.allSubjectsList = list; w.pick = true;
        w.APP.current_question = { questionId: 'q0', state: false, category: [] }; w.submitQuestion(); assert.deepStrictEqual(w.events, []);
        w.APP.current_question = { questionId: 'q0', state: false, category: ['c1'] }; w.submitQuestion(); assert.strictEqual(w.events[0][2].page_title, 'quiz:RP');
    }

    // ไม่ถึง 3 คน / เลขสูงผิดปกติ
    w = await page('', () => JSON.stringify({ result: 'success', counts: { CVS: 500 }, low: ['RP', 'constructor'] }));
    w.APP.allSubjectsList = SUBJECTS; w.renderLiveCounts(); w.fillSubjectPickerList(SUBJECTS);
    assert.strictEqual(bar(w).textContent, ' คนทำข้อสอบใน 30 นาทีล่าสุด: CVS 500+ คน · RP น้อยกว่า 3 คน');
    assert.strictEqual(w.document.querySelector('[data-subject-id="RP"] .live-count-badge').textContent, ' กำลังทำ น้อยกว่า 3 คน');

    // เปิดหน้าใหม่ในแท็บเดิม: ใช้ผลที่จำไว้ ไม่ถามซ้ำใน 2 นาที แล้วถามใหม่ตามปกติ
    const kept = v => v.sessionStorage.getItem('mdkku_live_counts');
    w = await page('', ok({ CVS: 7 })); const memo = kept(w); assert(memo);
    w = await page('?subject=RP', ok({ CVS: 8 }), memo); w.renderLiveCounts();
    assert.strictEqual(w.calls, 0, 'no request on a page load within 2 minutes'); assert(bar(w).textContent.includes('CVS 7'));
    await w.after(100); assert.strictEqual(w.calls, 0); await w.after(21); assert.strictEqual(w.calls, 1); assert(bar(w).textContent.includes('CVS 8'));
    // จำช่วงพักหลังพลาดด้วย แต่ยังกลับมาเอง ; ข้อมูลเสียหรือเวลาในอนาคตไม่ทำให้ค้าง
    w = await page('', down); w = await page('', ok({ CVS: 9 }), kept(w)); assert.strictEqual(w.calls, 0);
    for (let i = 0; i < 41; i++) await w.after(15); assert(bar(w).textContent.includes('CVS 9'));
    for (const bad of ['{', 'null', '5', '{"nextAt":9e15,"countsAt":0}', '{"nextAt":0,"countsAt":9e15,"counts":{"CVS":99}}']) {
        w = await page('', ok({ CVS: 9 }), bad); w.renderLiveCounts(); assert.strictEqual(w.calls, 1, bad); assert(bar(w).textContent.includes('CVS 9'));
    }

    w = await page('?subject=RP', ok({})); w.APP.allSubjectsList = SUBJECTS;
    // ส่ง: ครั้งเดียวต่อข้อ มีแค่รหัสวิชา ไม่ส่งถ้ายังไม่ได้เลือกคำตอบ
    const q = () => ({ questionId: 'q1', select: 'A', answer: 'A', state: false, category: ['zz', 'c1'] });
    w.APP.current_question = q(); w.pick = false; w.submitQuestion(); assert.strictEqual(w.events.length, 0);
    w.pick = true; w.submitQuestion(); w.submitQuestion();
    const sent = JSON.stringify(w.events);
    assert.strictEqual(sent, '[["event","quiz_answer",{"page_title":"quiz:RP"}]]');
    w = await page('', ok({})); w.pick = true; // โหมดทุกวิชา: ใช้วิชาของหมวด
    w.APP.current_question = q(); w.submitQuestion(); assert.strictEqual(w.events[0][2].page_title, 'quiz:RP');
    w.USE_LIVE_COUNT = false; w.APP.current_question = q(); w.submitQuestion(); assert.strictEqual(w.events.length, 1);
    const c = w.calls; await w.after(9999); assert.strictEqual(w.calls, c);
    w.USE_LIVE_COUNT = true; delete w.gtag; w.APP.current_question = q(); w.submitQuestion(); // ad blocker: ไม่พัง
    console.log('live-count-test: ok');
    process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
