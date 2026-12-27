// ทดสอบ window.hookable / window.addHook ใน js/quiz-core.js: node tools/hooks-test.cjs
const fs = require('fs'), path = require('path'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', 'js', 'quiz-core.js'), 'utf8').replace(/\r\n/g, '\n');
const start = src.indexOf('window._hooks = {}'), end = src.indexOf('\n};\n', src.indexOf('window.hookable =', start)) + 4;
const w = {}, log = [], quiet = { error: () => log.push('logged') };
new Function('window', 'console', src.slice(start, end))(w, quiet);

w.f = w.hookable('f', (a = 1) => { log.push('core' + a); return 7; });
assert.strictEqual(w.f(), 7);
w.addHook('f', { before() { log.push('b1'); return 'v1'; }, after(args, v) { log.push('a1' + v); } });
w.addHook('f', { before() { log.push('b2'); throw 1; }, after(args) { log.push('a2-' + args[0]); throw 1; } });
w.addHook('f', { after() { log.push('a3'); } });
assert.strictEqual(w.f(5), 7);
// before ไล่จากหลังมาหน้า, after ไล่จากหน้าไปหลัง, hook ที่ throw ไม่หยุดตัวอื่น
assert.deepStrictEqual(log, ['core1', 'b2', 'logged', 'b1', 'core5', 'a1v1', 'a2-5', 'logged', 'a3']);

// กันการกลับไปห่อฟังก์ชันแกนกลางแบบเดิม
const dir = path.join(__dirname, '..', 'js');
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js'))) {
    const hits = fs.readFileSync(path.join(dir, f), 'utf8').match(/window\.(showQuestion|submitQuestion|updateQuestionSet)\s*=[^=].*/g) || [];
    hits.forEach(h => assert(f === 'quiz-core.js' && h.includes('window.hookable('), f + ': ใช้ window.addHook แทนการเขียนทับ — ' + h.trim()));
}
console.log('hooks-test: ok');
