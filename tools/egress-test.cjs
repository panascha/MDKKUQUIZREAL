// เส้นทางโหลด/ซิงค์จริงกับ PostgREST จำลอง: ข้อมูลต้องถูก และนับไบต์ที่ออกจาก Supabase
//   NODE_PATH=/tmp/t/node_modules node tools/egress-test.cjs
//   เทียบกับโค้ดรุ่นอื่น (วัดอย่างเดียว ไม่ตรวจ): ROOT=<โฟลเดอร์ repo รุ่นนั้น> node tools/egress-test.cjs --measure
const { JSDOM } = require('jsdom'), fs = require('fs'), path = require('path'), zlib = require('zlib'), assert = require('assert');
const ROOT = process.env.ROOT || path.join(__dirname, '..');
const js = (f, root = ROOT) => fs.readFileSync(path.join(root, 'js', f), 'utf8').replace(/\r\n/g, '\n');
const T0 = Date.parse('2026-12-01T00:00:00Z'), iso = m => new Date(T0 + m * 60000).toISOString();

// 45 วิชา, 1,480 หมวด, 43,894 ข้อ ~1.5 KB/ข้อ = ขนาดของฐานจริง (วัด 2026-12-29)
function makeDb(total = 43894) {
    const words = 'heart lung renal acute chronic patient fever cough pain left right valve murmur edema ไข้ ไอ เจ็บ บวม หัวใจ ปอด ไต ตับ'.split(' ');
    let seed = 7; const rnd = n => (seed = (seed * 48271) % 2147483647) % n;
    const text = n => { let s = ''; while (s.length < n) s += words[rnd(words.length)] + rnd(1000) + ' '; return s; };
    const db = { structure: [], categories: [], announcements: [], questions: [], sig: 'sig1', gone: new Set() };
    for (let s = 0; s < 45; s++) for (let g = 0; g < 6; g++) db.structure.push({ Year: 1 + s % 6, SubjectID: 'S' + s, SubjectName: 'วิชา ' + s, AccordionGroup: 'G' + g, SheetOrder: db.structure.length });
    for (let c = 0; c < 1480; c++) db.categories.push({ CategoryID: 'S' + c % 45 + '_หมวด, (' + c + ')', SubjectRef: 'S' + c % 45, AccordionGroup: 'G1', CategoryName: 'Lecture ' + c, SourceExamDriveID: null, SourceKeyDriveID: null, SheetOrder: c, Status: 'live' });
    for (let a = 1; a <= 6; a++) db.announcements.push({ Id: a, Text: text(400), Type: 'info', Active: true, Order: a });
    for (let i = 0; i < total; i++) db.questions.push({ questionId: db.categories[i % 1480].CategoryID + '_' + i, problem: text(220), img: '', choices: text(200), answer: text(40), explain: text(650), updatedAt: iso(0), deletedAt: null, category: [db.categories[i % 1480].CategoryID] });
    return db;
}

// ถอดค่าใน {...} / (...) แบบเดียวกับ PostgREST: ครอบ " และ escape ด้วย backslash
const list = s => { const out = []; for (const m of s.slice(1, -1).matchAll(/"((?:\\.|[^"\\])*)"/g)) out.push(m[1].replace(/\\(.)/g, '$1')); return out; };

function server(db, meter) {
    const send = (obj, headers = {}) => {
        const body = JSON.stringify(obj); meter.raw += Buffer.byteLength(body); meter.gzip += zlib.gzipSync(body).length; meter.n++;
        return { ok: true, status: 200, headers: { get: k => headers[k] || null }, json: async () => JSON.parse(body), text: async () => body };
    };
    return async (url, init) => {
        if (url.startsWith('https://gas.test')) { meter.gas++; return meter.gasReply(url); }
        assert(url.length < 8000, 'URL ยาวเกิน ' + url.length);
        const u = new URL(url), view = u.pathname.split('/rest/v1/')[1], p = u.searchParams;
        meter.log.push(view + ' ' + (p.get('select') || ''));
        if (db.down) return { ok: false, status: 402, headers: { get: () => null }, text: async () => 'exceed_egress_quota' };
        const alive = db.questions.filter(q => !q.deletedAt);
        if (view === 'rpc/data_version') return send({ questions: db.questions.reduce((m, q) => q.updatedAt > m ? q.updatedAt : m, ''), serverTime: iso(9e5), questionCount: alive.length, structure: db.sig });
        let rows = { v_structure: db.structure, v_categories: db.categories, v_announcements: db.announcements, v_questions: alive, v_questions_delta: db.questions }[view].slice();
        for (const [k, v] of p) {
            if (['select', 'order', 'limit', 'offset'].includes(k)) continue;
            const [, op, val] = /^(\w+)\.([^]*)$/.exec(v), set = op === 'in' || op === 'ov' ? new Set(list(val)) : null;
            assert(['eq', 'gt', 'in', 'ov'].includes(op), op);
            rows = rows.filter(r => op === 'eq' ? String(r[k]) === val : op === 'gt' ? r[k] > val : op === 'in' ? set.has(r[k]) : r[k].some(c => set.has(c)));
        }
        if (/^questionId=in\./.test(u.search.split('&')[1] || '')) rows = rows.filter(r => !db.gone.has(r.questionId));
        const keys = p.get('order').split(',');
        rows.sort((a, b) => { for (const k of keys) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1; return 0; });
        const all = rows.length, off = +p.get('offset'), cols = p.get('select');
        rows = rows.slice(off, off + +p.get('limit'));
        if (view === 'v_questions') rows = rows.map(({ deletedAt, ...r }) => r);
        if (cols !== '*') rows = rows.map(r => Object.fromEntries(cols.split(',').map(c => { assert(c in r, view + ' ไม่มีคอลัมน์ ' + c); return [c, r[c]]; })));
        return send(rows, init.headers.Prefer ? { 'Content-Range': '0-0/' + all } : {});
    };
}

function open(db, subject, cache, apiRoot) {
    const w = new JSDOM('<body></body>', { runScripts: 'outside-only', url: 'https://x.test/?subject=' + subject }).window;
    const meter = { raw: 0, gzip: 0, n: 0, gas: 0, log: [], gasReply: () => { throw new Error('GAS ไม่ควรถูกเรียก'); } };
    w.eval(fs.readFileSync(require.resolve('jquery/dist/jquery.min.js'), 'utf8'));
    w.console.log = w.console.warn = () => {}; w.console.error = (...a) => console.error(...a);
    w.Swal = { mixin: () => ({ fire() {} }), fire: async () => ({}), isVisible: () => false };
    for (const f of ['purify.min.js', 'safe-html.js', 'config.js', 'db.js']) w.eval(js(f));
    w.eval(js('api.js', apiRoot));
    w.APPSCRIPT_URL = 'https://gas.test/exec';
    w.fetch = server(db, meter);
    w.getCacheDB = async k => structuredClone(cache.get(k)); w.setCacheDB = async (k, v) => { cache.set(k, structuredClone(v)); };
    w.APP = { allQuestions: [], globalStructure: null };
    w._pendingQuestionUpdates = []; w.isUserBusy = () => false; w._isSyncing = false;
    for (const n of ['renderAccordionUI', 'renderAnnouncementsUI', 'renderAttributeFilterUI', 'updateSubjectUI', 'finishLoading', 'checkAndPromptRestoreProgress', 'startPendingUpdateWatcher', 'startIncrementalPolling', 'fillSubjectPickerList', 'applyPendingUpdates', 'recordQuestionUpdates']) w[n] = () => {};
    w.fetchAllPendingVotesReports = async () => {};
    const app = js('app.js');
    for (const n of ['uniqueSubjectsFrom', 'getAllSubjectsList', 'loadSubjectsList', '_refreshSubjectsIfSigChanged', 'syncStructureSig', 'runIncrementalSync', '_syncInBackground', 'initApp']) {
        const i = app.indexOf('window.' + n + ' = '); if (i < 0) { assert(ROOT !== path.join(__dirname, '..'), n); continue; }
        w.eval(app.slice(i, app.indexOf('\n};', i) + 3));
    }
    w.populateSubjectSelector = async () => { w.APP.allSubjectsList = await w.getAllSubjectsList(); };
    w.meter = meter; w.cache = cache;
    w.settle = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 5)); if (w._subjSigCheck) await w._subjSigCheck; while (w._isSyncing) await new Promise(r => setTimeout(r, 5)); };
    w.visit = async () => { await w.initApp(); await w.settle(); return w; };
    w.poll = async () => { await w.runIncrementalSync(); if (w._subjSigCheck) await w._subjSigCheck; };
    w.reset = () => Object.assign(meter, { raw: 0, gzip: 0, n: 0, gas: 0, log: [] });
    return w;
}
const have = (w, s) => new Map(w.cache.get('data_' + s).questions.map(q => [q.questionId, q]));
const kb = m => ({ KB: Math.round(m.raw / 1024), gzipKB: Math.round(m.gzip / 1024), requests: m.n });

async function measure() {
    const db = makeDb(), out = {}, mine = db.questions.filter(q => q.category[0].startsWith('S7_'));
    const cache = new Map(); let w = await open(db, 'S7', cache).visit(); await w.poll();
    out['เปิดวิชาครั้งแรก'] = kb(w.meter);
    out['  เฉพาะข้อสอบของวิชา'] = { KB: Math.round(Buffer.byteLength(JSON.stringify(mine.map(({ deletedAt, ...q }) => q))) / 1024) };
    const first = new Map(structuredClone([...cache]));
    w = await open(db, 'S7', cache).visit(); out['เปิดซ้ำ ไม่มีอะไรเปลี่ยน'] = kb(w.meter);
    w.reset(); for (let i = 0; i < 12; i++) await w.poll(); out['เปิดค้าง 1 ชั่วโมง (poll 12 ครั้ง)'] = kb(w.meter);
    db.questions.forEach((q, i) => { if (i % 49 === 0) q.updatedAt = iso(100); });
    const edited = db.questions.filter(q => q.updatedAt === iso(100));
    w.reset(); await w.poll();
    out['แก้ข้อสอบ ' + edited.length + ' ข้อ (วิชานี้ ' + edited.filter(q => q.category[0].startsWith('S7_')).length + ')'] = kb(w.meter);
    db.sig = 'sig2'; w.reset(); await w.poll(); out['แก้หมวด/ประกาศ'] = kb(w.meter);
    db.questions.forEach((q, i) => { if (i % 2 === 0) q.updatedAt = iso(200); });
    w = await open(db, 'S7', first).visit(); out['กลับมาหลังแก้ไปครึ่งฐาน'] = kb(w.meter);
    console.log(JSON.stringify(out, null, 1));
}

async function test() {
    const small = () => makeDb(3000), S = 'S7', of = (db, s) => db.questions.filter(q => !q.deletedAt && q.category.some(c => c.startsWith(s + '_')));
    let db = small(), w = await open(db, S, new Map()).visit();
    assert.strictEqual(have(w, S).size, of(db, S).length); assert.strictEqual(w.meter.gas, 0);
    assert.strictEqual(w.APP.allSubjectsList.length, 45); assert.deepStrictEqual({ ...w.APP.allSubjectsList[7] }, { id: 'S7', name: 'วิชา 7', year: 2 });
    assert.strictEqual(w.cache.get('sb_struct_sig'), 'sig1');
    assert.strictEqual(w.meter.log.filter(l => l.startsWith('v_categories')).length, 1, 'โหลดหมวดครั้งเดียว');
    w.reset(); await w.poll(); await w.poll(); assert(!w.meter.log.some(l => /v_categories|v_structure/.test(l)), 'sig ตรง ห้ามโหลดซ้ำ');

    // แก้ / เพิ่ม / ลบ / ย้ายเข้า / ย้ายออก / วิชาอื่น
    const [a, b, c] = of(db, S), [x, y] = of(db, 'S9'), catS = a.category[0];
    a.problem = 'แก้แล้ว'; b.deletedAt = iso(50); c.category = ['S9_หมวด, (9)']; x.category = [catS]; y.problem = 'ของวิชาอื่น';
    const odd = { ...a, questionId: 'ข้อ "แปลก", (1) \\ a&b=c', problem: 'ใหม่' }; db.questions.push(odd);
    for (const q of [a, b, c, x, y, odd]) q.updatedAt = iso(50);
    w.reset(); await w.poll(); let got = have(w, S);
    assert.strictEqual(got.get(a.questionId).problem, 'แก้แล้ว'); assert(got.get(a.questionId).explain); assert(!got.has(b.questionId));
    assert(!w.APP.allQuestions.some(q => q.questionId === b.questionId));
    assert.deepStrictEqual([...got.get(c.questionId).category], ['S9_หมวด, (9)']); assert.strictEqual(got.get(x.questionId).problem, x.problem);
    assert.strictEqual(got.get(odd.questionId).problem, 'ใหม่'); assert(!got.has(y.questionId));
    assert.strictEqual(w.cache.get('sb_cursor_' + S), iso(50));
    assert.deepStrictEqual(w.meter.log.filter(l => l.startsWith('v_questions')), ['v_questions_delta questionId,category,deletedAt', 'v_questions_delta *']);

    // เปลี่ยนเฉพาะวิชาอื่น: ไม่ขอเนื้อเต็ม แต่ cursor ต้องเดิน
    y.updatedAt = iso(60); w.reset(); await w.poll();
    assert(!w.meter.log.includes('v_questions_delta *')); assert.strictEqual(w.cache.get('sb_cursor_' + S), iso(60));

    // ได้ไม่ครบ: ไม่เขียนอะไร ไม่เลื่อน cursor แล้วรอบหน้าได้ครบ
    a.problem = 'รอบสอง'; a.updatedAt = c.updatedAt = iso(70); db.gone.add(c.questionId); await w.poll();
    assert.strictEqual(w.cache.get('sb_cursor_' + S), iso(60)); assert.strictEqual(have(w, S).get(a.questionId).problem, 'แก้แล้ว');
    db.gone.clear(); await w.poll();
    assert.strictEqual(w.cache.get('sb_cursor_' + S), iso(70)); assert.strictEqual(have(w, S).get(a.questionId).problem, 'รอบสอง');

    // หายไปนาน ทุกข้อถูกแก้: หลายก้อน ได้ครบทุกข้อ
    db.questions.forEach(q => { q.updatedAt = iso(80); q.answer = 'ใหม่หมด'; });
    w = await open(db, S, w.cache).visit(); got = have(w, S);
    assert([...got.values()].every(q => q.answer === 'ใหม่หมด')); for (const q of of(db, S)) assert(got.has(q.questionId));

    // หมวดเปลี่ยน: ได้โครงใหม่ + รายชื่อวิชาใหม่ ; รายชื่อวิชาล้ม = ไม่เก็บ sig แล้วรอบหน้าลองใหม่
    db.sig = 'sig2'; db.structure.push({ Year: 1, SubjectID: 'NEW', SubjectName: 'ใหม่', AccordionGroup: 'G', SheetOrder: 999 });
    const list0 = w.fetchSubjectsList; w.fetchSubjectsList = async () => null; await w.poll(); assert.strictEqual(w.cache.get('sb_struct_sig'), 'sig1');
    w.fetchSubjectsList = list0; await w.poll();
    assert.strictEqual(w.cache.get('sb_struct_sig'), 'sig2'); assert(w.cache.get('all_subjects_list_v2').some(s => s.id === 'NEW'));

    // โหลดทุกวิชา: ทางเดิม ขอเนื้อเต็มรอบเดียว
    w = open(db, '', new Map()); w.sessionStorage.setItem('mdkku_load_all', '1'); await w.visit();
    assert.strictEqual(have(w, '').size, db.questions.filter(q => !q.deletedAt).length); assert.strictEqual(w.APP.allSubjectsList.length, 46);
    y.updatedAt = iso(90); y.problem = 'ทุกวิชา'; await w.poll(); w.reset(); y.updatedAt = iso(95); await w.poll();
    assert.deepStrictEqual(w.meter.log.filter(l => l.startsWith('v_questions')), ['v_questions_delta *']); assert.strictEqual(have(w, '').get(y.questionId).problem, 'ทุกวิชา');

    // Supabase ปิด (402): เปิดครั้งแรกใช้ GAS ได้ครบ ; เครื่องที่มีข้อมูลแล้วยังใช้ของเดิม
    const gas = url => {
        const s = new URL(url).searchParams.get('subject') || '', body = url.includes('getQuestions')
            ? of(db, s).map(({ deletedAt, ...q }) => q)
            : { subjects: db.structure.filter(r => !s || r.SubjectID === s).map(r => ({ year: r.Year, subjectId: r.SubjectID, subjectName: r.SubjectName, accordionGroup: r.AccordionGroup })), category: db.categories.filter(r => !s || r.SubjectRef === s).map(r => ({ categoryId: r.CategoryID, subjectRef: r.SubjectRef })), announcements: [] };
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) };
    };
    const kept = w.cache; db.down = true;
    w = open(db, S, new Map()); w.meter.gasReply = gas; await w.visit();
    assert.strictEqual(have(w, S).size, of(db, S).length); assert.strictEqual(w.APP.allSubjectsList.length, 46); assert.strictEqual(w.cache.get('sb_struct_sig'), undefined);
    w = open(db, '', kept); w.sessionStorage.setItem('mdkku_load_all', '1'); w.meter.gasReply = gas; const before = have(w, '').size; await w.visit();
    assert.strictEqual(have(w, '').size, before); assert(w.APP.allSubjectsList.length >= 45);
    db.down = false;

    // app.js ใหม่ + api.js เก่าที่ค้างใน cache ของ GitHub Pages ต้องยังเปิดได้
    if (process.env.OLD_ROOT) {
        w = await open(db, S, new Map(), process.env.OLD_ROOT).visit();
        assert.strictEqual(have(w, S).size, of(db, S).length); assert.strictEqual(w.APP.allSubjectsList.length, 46); assert(!w.fetchSubjectsList);
    }
    console.log('egress-test: ok' + (process.env.OLD_ROOT ? ' (รวม api.js เก่า)' : ''));
}
(process.argv.includes('--measure') ? measure() : test()).then(() => process.exit(0), e => { console.error(e); process.exit(1); });
