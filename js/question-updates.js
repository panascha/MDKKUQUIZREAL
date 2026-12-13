// js/question-updates.js — "ข้อสอบที่ถูกแก้ไข": ดูว่าข้อไหนถูกแก้ (เฉลย/โจทย์/ตัวเลือก/คำอธิบาย/รูป) ตั้งแต่ sync ครั้งก่อน
// แหล่งข้อมูล = ฝั่งเครื่องล้วน (option A): db.js mergeChangedQuestionsToCache ส่งคู่ {old,new} มาก่อนเขียนทับ
//   ไม่มี backend / ไม่มีชื่อผู้แก้ / ไม่เก็บทั้งแถว — เก็บเฉพาะ field ที่เปลี่ยนจริง (ตัดยาว, SVG เป็น placeholder)
// storage IndexedDB `question_updates_log` = [{runId, at, qid, subject, fields:{answer:[old,new], ...}}] ใหม่สุดก่อน
// ข้อจำกัดที่ตั้งใจ: เห็นเฉพาะข้อที่เครื่องนี้ cache ไว้ และเฉพาะตั้งแต่ sync ครั้งก่อน (โหลดทั้งวิชาใหม่ = ไม่มี entry)
// ทุกฟังก์ชันอยู่บน window.* ตาม invariant ของ repo ; harness: test-question-updates.cjs (monorepo root)

window.QU_FIELDS = ['answer', 'problem', 'choices', 'explain', 'img'];   // category ไม่นับ = เนื้อหาเท่านั้น
window.QU_LOG_KEY = 'question_updates_log';
window.QU_MAX_ENTRIES = 500;
window.QU_MAX_AGE_MS = 30 * 864e5;
window.QU_COLLAPSE_AT = 20;     // รอบ sync ที่มีเกินนี้ ⇒ ยุบเป็นบรรทัดเดียว (เฉลยเปลี่ยน/ข้อของฉัน ยังแสดงแยก)
window.QU_PART_MAX = 2000;      // ตัวอักษรต่อชิ้น (ชิ้น = ส่วนที่คั่นด้วย ///)

window.quNorm = function (v) {
    if (v == null) return '';
    if (Array.isArray(v)) v = v.join('///');
    return String(v).trim();
};

// ค่าที่จะเก็บลง log: SVG → placeholder, ตัดยาวต่อชิ้น ; answer ห้ามตัด (ต้องเทียบตรงกับ select ของผู้ใช้)
window.quStoreVal = function (field, v) {
    var s = window.quNorm(v);
    return s.split('///').map(function (p) {
        var t = p.trim();
        if (/^<svg/i.test(t) || /<svg[\s>]/i.test(t)) return '[SVG]';
        if (field !== 'answer' && t.length > window.QU_PART_MAX) t = t.slice(0, window.QU_PART_MAX) + '…';
        return t;
    }).join('///');
};

// คืน {field:[old,new]} เฉพาะ field เนื้อหาที่เปลี่ยนจริง ; ไม่มี ⇒ null (category-only / updatedAt-only / null vs '')
window.quDiffQuestion = function (oldQ, newQ) {
    if (!oldQ || !newQ) return null;
    var out = null;
    window.QU_FIELDS.forEach(function (f) {
        var a = window.quNorm(oldQ[f]), b = window.quNorm(newQ[f]);
        if (a === b) return;
        out = out || {};
        out[f] = [window.quStoreVal(f, a), window.quStoreVal(f, b)];
    });
    return out;
};

window.getQuestionUpdatesLog = async function () {
    try {
        var log = await window.getCacheDB(window.QU_LOG_KEY);
        return Array.isArray(log) ? log : [];
    } catch (e) { return []; }
};

// เรียกจาก mergeChangedQuestionsToCache หนึ่งครั้งต่อ merge = หนึ่ง "รอบ sync" (runId เดียวกัน)
window.recordQuestionUpdates = async function (pairs, subject) {
    if (!pairs || !pairs.length) return 0;
    var at = Date.now();
    var runId = at + '_' + Math.random().toString(36).slice(2, 8);
    var entries = [];
    pairs.forEach(function (p) {
        var fields = window.quDiffQuestion(p.old, p.new);
        if (fields) entries.push({ runId: runId, at: at, qid: String(p.new.questionId), subject: subject || '', fields: fields });
    });
    if (!entries.length) return 0;
    // cap ตัดท้าย ⇒ รอบที่ใหญ่เกิน cap ต้องไม่ทิ้งข้อที่เฉลยเปลี่ยน: เอาไว้หน้าสุด ; runTotal = จำนวนจริงของรอบ
    entries.sort(function (a, b) { return (b.fields.answer ? 1 : 0) - (a.fields.answer ? 1 : 0); });
    entries.forEach(function (e) { e.runTotal = entries.length; });
    var minAt = at - window.QU_MAX_AGE_MS;
    var log = entries.concat((await window.getQuestionUpdatesLog()).filter(function (e) { return e && e.at > minAt; }));
    if (log.length > window.QU_MAX_ENTRIES) log = log.slice(0, window.QU_MAX_ENTRIES);
    await window.setCacheDB(window.QU_LOG_KEY, log);
    console.log('[QuestionUpdates] recorded ' + entries.length + ' content changes (run ' + runId + ')');
    return entries.length;
};

// คำตอบของผู้ใช้: ชุดปัจจุบัน (exact select) + wrong_history (รู้แค่ว่าเคยผิด)
window.quBuildContext = async function (subject) {
    var selected = {};
    ((window.APP && window.APP.currentQuestions) || []).forEach(function (q) {
        if (q && q.state && q.select) selected[q.questionId] = q.select;
    });
    var wrong = new Set();
    try {
        var key = 'wrong_history_' + (subject || 'default');
        var wh = await window.getCacheDB(key);
        if (wh) Object.keys(wh).forEach(function (k) { wrong.add(k); });
    } catch (e) { }
    return { selected: selected, wrong: wrong };
};

// null = ไม่เกี่ยวกับผู้ใช้ ; kind: now-right | now-wrong | still-wrong | answered | was-wrong
window.quOwnFlag = function (entry, ctx) {
    if (!entry || !ctx) return null;
    var sel = ctx.selected[entry.qid];
    if (sel !== undefined) sel = window.quNorm(sel);   // answer ใน log ถูก trim แล้ว
    var ans = entry.fields && entry.fields.answer;
    if (sel !== undefined) {
        if (ans) {
            var wasRight = sel === ans[0], nowRight = sel === ans[1];
            if (nowRight && !wasRight) return { kind: 'now-right', label: 'คำตอบของคุณถูกแล้วตามเฉลยใหม่' };
            if (wasRight && !nowRight) return { kind: 'now-wrong', label: 'คำตอบของคุณผิดตามเฉลยใหม่' };
            return { kind: 'still-wrong', label: 'คุณตอบข้อนี้แล้ว — เฉลยถูกแก้' };
        }
        return { kind: 'answered', label: 'คุณตอบข้อนี้แล้ว — เนื้อหาถูกแก้' };
    }
    if (ctx.wrong.has(entry.qid)) return { kind: 'was-wrong', label: 'เคยตอบผิด + คำถาม/เฉลยถูกแก้' };
    return null;
};

// จัดกลุ่มตาม runId (ใหม่สุดก่อน) ; รอบใหญ่ ⇒ collapsed แต่เฉลยเปลี่ยน + ข้อของฉัน อยู่ใน highlights เสมอ
window.quGroupRuns = function (entries, ctx) {
    var groups = [], byRun = {};
    (entries || []).forEach(function (e) {
        var g = byRun[e.runId];
        if (!g) { g = byRun[e.runId] = { runId: e.runId, at: e.at, entries: [] }; groups.push(g); }
        g.entries.push(e);
        if (e.runTotal > (g.runTotal || 0)) g.runTotal = e.runTotal;
    });
    groups.sort(function (a, b) { return b.at - a.at; });
    return groups.map(function (g) {
        var total = Math.max(g.entries.length, g.runTotal || 0);   // รอบที่โดน cap ตัด ยังแสดงจำนวนจริง
        var collapsed = total > window.QU_COLLAPSE_AT;
        var highlights = [], rest = [];
        g.entries.forEach(function (e) {
            if (!collapsed || (e.fields && e.fields.answer) || window.quOwnFlag(e, ctx)) highlights.push(e);
            else rest.push(e);
        });
        return { runId: g.runId, at: g.at, total: total, collapsed: collapsed, highlights: highlights, rest: rest };
    });
};

// ── rendering (ทุกข้อความผ่าน renderMarkdownSafe/escape ; ไม่ฉีด <svg> ดิบ ; รูปผ่าน transformUrl) ──
window.quEscape = function (s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
};

window.quSafeText = function (s) {
    var t = String(s == null ? '' : s).replace(/<svg[\s\S]*?(<\/svg>|$)/gi, '[SVG]');
    return window.renderMarkdownSafe ? window.renderMarkdownSafe(t) : window.quEscape(t);
};

window.QU_FIELD_LABEL = { answer: 'เฉลย', problem: 'โจทย์', choices: 'ตัวเลือก', explain: 'คำอธิบาย', img: 'รูปภาพ' };

window.quRenderParts = function (field, val) {
    var parts = String(val || '').split('///').map(function (p) { return p.trim(); }).filter(Boolean);
    if (!parts.length) return '<span class="qu-empty">(ว่าง)</span>';
    if (field === 'img') {
        return parts.map(function (u) {
            if (u === '[SVG]' || /<svg/i.test(u)) return '<span class="qu-svg">[รูป SVG]</span>';
            var src = window.transformUrl ? window.transformUrl(u) : u;
            if (!/^(https?:|data:image\/(png|jpe?g|gif|webp);|blob:)/i.test(src)) return '<span class="qu-svg">[รูป]</span>';
            return '<img class="qu-img" loading="lazy" alt="" src="' + window.quEscape(src) + '">';
        }).join('');
    }
    if (parts.length === 1) return window.quSafeText(parts[0]);
    return '<ol class="qu-list">' + parts.map(function (p) { return '<li>' + window.quSafeText(p) + '</li>'; }).join('') + '</ol>';
};

window.quRenderEntryHtml = function (entry, ctx) {
    var flag = window.quOwnFlag(entry, ctx);
    var h = '<div class="qu-entry' + (flag ? ' qu-own qu-' + flag.kind : '') + '">'
        + '<div class="qu-head"><b>' + window.quEscape(entry.qid) + '</b>'
        + (flag ? ' <span class="qu-flag">' + window.quEscape(flag.label) + '</span>' : '') + '</div>';
    window.QU_FIELDS.forEach(function (f) {
        var d = entry.fields && entry.fields[f];
        if (!d) return;
        h += '<div class="qu-field"><div class="qu-label">' + window.QU_FIELD_LABEL[f] + '</div>';
        if (f === 'answer') {
            // เฉลยสั้น ⇒ escape แบบ inline (renderMarkdownSafe ห่อ <p> ทำให้ลูกศรตกบรรทัด)
            var plain = function (s) { return window.quEscape(String(s || '(ว่าง)').replace(/<svg[\s\S]*?(<\/svg>|$)/gi, '[SVG]')); };
            h += '<div class="qu-answer">' + plain(d[0]) + ' <i class="fas fa-arrow-right"></i> ' + plain(d[1]) + '</div>';
        } else {
            h += '<div class="qu-old"><span class="qu-tag">เดิม</span>' + window.quRenderParts(f, d[0]) + '</div>'
                + '<div class="qu-new"><span class="qu-tag">ใหม่</span>' + window.quRenderParts(f, d[1]) + '</div>';
        }
        h += '</div>';
    });
    return h + '</div>';
};

window.quRenderModalHtml = function (groups, ctx) {
    if (!groups.length) return '<p class="qu-none">ยังไม่มีข้อที่ถูกแก้ไขตั้งแต่เปิดใช้ฟีเจอร์นี้ (เก็บไว้ในเครื่องนี้ 30 วัน)</p>';
    return groups.map(function (g) {
        var when = new Date(g.at).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });
        var h = '<section class="qu-run"><div class="qu-run-head">' + window.quEscape(when) + ' · แก้ไข ' + g.total + ' ข้อ</div>';
        h += g.highlights.map(function (e) { return window.quRenderEntryHtml(e, ctx); }).join('');
        if (g.rest.length) {
            h += '<details class="qu-collapse"><summary>อัปเดตเนื้อหาอื่นอีก ' + g.rest.length + ' ข้อ (เช่น แก้คำผิด/จัดรูปแบบ) — กดเพื่อดู</summary>'
                + g.rest.map(function (e) { return window.quRenderEntryHtml(e, ctx); }).join('') + '</details>';
        }
        return h + '</section>';
    }).join('');
};

window.openQuestionUpdatesModal = async function () {
    var subj = new URLSearchParams(location.search).get('subject') || '';
    var all = await window.getQuestionUpdatesLog();
    var entries = all.filter(function (e) { return (e.subject || '') === subj; });
    var ctx = await window.quBuildContext(subj || 'default');
    var groups = window.quGroupRuns(entries, ctx);
    if (typeof Swal === 'undefined') return;
    Swal.fire({
        title: '<i class="fas fa-file-pen"></i> ข้อสอบที่ถูกแก้ไข',
        html: '<div class="qu-modal">' + window.quRenderModalHtml(groups, ctx) + '</div>',
        width: 720,
        showCloseButton: true,
        confirmButtonText: 'ปิด',
        didOpen: function () { if (window.renderAllMath) { try { window.renderAllMath(Swal.getHtmlContainer()); } catch (e) { } } }
    });
};
