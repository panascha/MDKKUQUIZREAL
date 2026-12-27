// ตรวจไฟล์ก่อน push: node tools/check.cjs (ไม่ต้องติดตั้งอะไร) — ไฟล์นี้ใช้ร่วมกันทั้ง REAL และ DATABASE ให้เหมือนกันทุกตัวอักษร
const fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const problems = [];
const bad = (cond, msg) => { if (cond) problems.push(msg); };

// 1. syntax
const jsFiles = fs.readdirSync(path.join(root, 'js')).filter(f => f.endsWith('.js')).map(f => 'js/' + f);
if (fs.existsSync(path.join(root, 'service-worker.js'))) jsFiles.push('service-worker.js');
for (const f of jsFiles) {
    try { new vm.Script(read(f), { filename: f }); } catch (e) { problems.push(`${f}: ${e.message}`); }
}

// 2. index.html: ไฟล์ในเครื่องต้องมีจริง, ไฟล์จาก CDN ต้องล็อกเวอร์ชันและมี integrity
//    ยกเว้นปลายทางที่เนื้อหาเปลี่ยนได้เองจึงทำ SRI ไม่ได้
const NO_SRI = /^https:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|fonts\.cdnfonts\.com|www\.googletagmanager\.com|accounts\.google\.com)\//;
const html = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
const local = [];
for (const tag of html.match(/<(script|link)\b[^>]*>/g) || []) {
    if (/^<link/.test(tag) && !/rel=["']?stylesheet/.test(tag)) continue;
    const m = tag.match(/\b(?:src|href)=["']([^"']+)["']/);
    if (!m) continue;
    const url = m[1];
    if (/^https?:/.test(url)) {
        if (NO_SRI.test(url)) continue;
        bad(!/\bintegrity=["']sha(256|384|512)-/.test(tag), `index.html: ไม่มี integrity: ${url}`);
        bad(!/\bcrossorigin=/.test(tag), `index.html: ไม่มี crossorigin: ${url}`);
        bad(!/\d+\.\d+\.\d+/.test(url), `index.html: ไม่ได้ล็อกเวอร์ชันเต็ม: ${url}`);
    } else {
        const f = url.split('?')[0].replace(/^\.\//, '');
        local.push(f);
        bad(!fs.existsSync(path.join(root, f)), `index.html: ไม่พบไฟล์ ${f}`);
    }
}
bad(local.indexOf('js/purify.min.js') < 0 || local.indexOf('js/safe-html.js') < local.indexOf('js/purify.min.js') ||
    local.indexOf('js/safe-html.js') > local.indexOf('js/config.js'), 'index.html: ต้องโหลด purify.min.js → safe-html.js → config.js ตามลำดับ');

// 3. PWA (เฉพาะ REAL): ทุกไฟล์ที่หน้าเว็บใช้อยู่ใน STATIC_ASSETS และเวอร์ชันตรงกับ changelog
if (jsFiles.includes('service-worker.js')) {
    const sw = read('service-worker.js');
    const assets = [...sw.slice(sw.indexOf('STATIC_ASSETS = ['), sw.indexOf('];')).matchAll(/'([^']+)'/g)].map(m => m[1]);
    assets.filter(a => a !== './').forEach(a => bad(!fs.existsSync(path.join(root, a)), `service-worker.js: ไม่พบไฟล์ ${a}`));
    local.forEach(f => bad(!assets.includes(f), `service-worker.js: STATIC_ASSETS ขาด ${f}`));
    // เวอร์ชัน internal-only ไม่มี entry ได้ แต่ entry บนสุดต้องไม่ใหม่กว่า CACHE_NAME
    const num = v => v.split('.').reduce((n, x) => n * 1000 + Number(x), 0);
    const cache = (sw.match(/CACHE_NAME = 'mdkkuquiz-v([\d.]+)'/) || [])[1];
    const log = (read('js/changelog.js').match(/version: 'v([\d.]+)'/) || [])[1];
    bad(!cache || !log || num(log) > num(cache), `เวอร์ชัน changelog (${log}) ใหม่กว่า CACHE_NAME (${cache})`);
}

problems.forEach(p => console.log('FAIL', p));
console.log(`check: ${jsFiles.length} JS files, ${problems.length} problems`);
process.exitCode = problems.length ? 1 : 0;
