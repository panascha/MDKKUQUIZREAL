// exam-tracker.js — แผง "ข้อสอบที่ยังขาด" (อ่านอย่างเดียว) อ่านจาก GAS GET getMissingExams
// ขอบเขต v1: พรีคลินิก + คลินิก (NL ยังไม่มี); ปุ่มแปลงข้อสอบเรียก window.startExamConvert (exam-convert.js)
// รูปตอบกลับ: {status:'success', anchor:{batch,source,inferred,warning}, items:[{subjectId,subjectName,curriculumYear,scope,
//   expectedBatch,group,categoryId,sourceExamDriveId,state,claim:{status,mine}|null}], summary}
// ไม่ต้อง login (public GET) — ทำงานได้ตอน logged-out และตอน offline จะใช้แคชล่าสุดถ้ามี

window.EXAM_TRACKER = window.EXAM_TRACKER || { data: null, scope: 'all', state: 'all' };

window._etEsc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
};

// โหลดข้อมูล — แคช IndexedDB 5 นาที (key missing_exams_v1); force=true ข้ามแคช
window.fetchMissingExams = async function (force) {
    var TTL_MS = 5 * 60 * 1000;
    var cached = null;
    try { cached = await window.getCacheDB('missing_exams_v1'); } catch (e) { cached = null; }
    if (!force && cached && cached.data && Date.now() - cached.fetchedAt < TTL_MS) return cached.data;
    try {
        var res = await window.fetchGAS(function () {
            return window.APPSCRIPT_URL + '?action=getMissingExams&scope=preclinic,clinic&_=' + Date.now();
        });
        if (!res || res.status !== 'success' || !Array.isArray(res.items)) throw new Error((res && res.message) || 'bad response');
        try { await window.setCacheDB('missing_exams_v1', { data: res, fetchedAt: Date.now() }); } catch (e) { /* แคชพลาดไม่เป็นไร */ }
        return res;
    } catch (err) {
        if (cached && cached.data) return cached.data; // offline / GAS ล่ม → ใช้ของเก่า
        throw err;
    }
};

window._etStateBadge = function (it) {
    var esc = window._etEsc;
    var b = {
        MISSING_CATEGORY: ['et-b-miss', 'fa-circle-xmark', 'ยังไม่มีหมวด'],
        EMPTY_WITH_PDF: ['et-b-pdf', 'fa-file-pdf', 'มีไฟล์ PDF ยังไม่แปลง'],
        EMPTY_NO_PDF: ['et-b-empty', 'fa-inbox', 'หมวดว่าง ไม่มี PDF']
    }[it.state] || ['et-b-empty', 'fa-circle-question', esc(it.state)];
    var html = '<span class="et-badge ' + b[0] + '"><i class="fas ' + b[1] + '"></i> ' + b[2] + '</span>';
    if (it.claim) {
        var label = it.claim.status === 'SUBMITTED' ? 'ส่งแล้ว รออนุมัติ' : 'มีคนกำลังทำ';
        html += ' <span class="et-badge et-b-claim"><i class="fas fa-user-clock"></i> ' + label + (it.claim.mine ? ' (คุณ)' : '') + '</span>';
    }
    return html;
};

window.renderMissingExams = function () {
    var esc = window._etEsc;
    var S = window.EXAM_TRACKER, d = S.data;
    var box = document.getElementById('exam-tracker-list');
    if (!box || !d) return;
    var items = d.items.filter(function (it) {
        return (S.scope === 'all' || it.scope === S.scope) && (S.state === 'all' || it.state === S.state);
    });
    var head = '';
    if (d.anchor && d.anchor.warning) {
        head += '<div class="et-warn"><i class="fas fa-triangle-exclamation"></i> ค่ารุ่นอ้างอิง (รุ่น ' + esc(d.anchor.batch)
            + ') อาจไม่ตรงกับข้อมูลจริง (ประมาณจากโครงสร้าง: ' + esc(d.anchor.inferred) + ') — รายการอาจคลาดเคลื่อน</div>';
    }
    if (!items.length) {
        box.innerHTML = head + '<p class="small-text">ไม่พบข้อสอบที่ยังขาดตามตัวกรองนี้</p>';
        return;
    }
    var bySubject = {};
    items.forEach(function (it) { (bySubject[it.subjectId] = bySubject[it.subjectId] || []).push(it); });
    var ids = Object.keys(bySubject).sort(function (a, b) {
        var x = bySubject[a][0], y = bySubject[b][0];
        return (x.curriculumYear - y.curriculumYear) || String(x.subjectName).localeCompare(String(y.subjectName));
    });
    box.innerHTML = head + ids.map(function (sid) {
        var list = bySubject[sid], f = list[0];
        return '<div class="et-subject"><div class="et-subject-head">ปี ' + esc(f.curriculumYear) + ' · ' + esc(f.subjectName)
            + ' <span class="small-text">(รุ่น ' + esc(f.expectedBatch) + ')</span></div>'
            + list.map(function (it) {
                var pdf = /^[\w-]+$/.test(it.sourceExamDriveId || '')
                    ? ' <a href="https://drive.google.com/file/d/' + it.sourceExamDriveId + '/view" target="_blank" rel="noopener" class="et-pdf-link"><i class="fas fa-up-right-from-square"></i> เปิด PDF</a>' : '';
                var canConvert = !it.claim || (it.claim.mine && it.claim.status === 'CLAIMED'); // ว่าง หรือเป็นของเราที่ทำค้างอยู่
                var btn = canConvert ? ' <button class="et-convert quiz-button btn-light" data-cat="' + esc(it.categoryId) + '" data-pdf="' + esc(it.sourceExamDriveId || '')
                    + '"><i class="fas fa-wand-magic-sparkles"></i> ' + (it.claim ? 'ทำต่อ' : 'แปลงข้อสอบนี้') + '</button>' : '';
                return '<div class="et-row"><span class="et-group">' + esc(it.group) + '</span> '
                    + '<code class="et-cat">' + esc(it.categoryId) + '</code> ' + window._etStateBadge(it) + pdf + btn + '</div>';
            }).join('') + '</div>';
    }).join('');
};

window.loadExamTracker = async function (force) {
    var box = document.getElementById('exam-tracker-list');
    var sum = document.getElementById('exam-tracker-summary');
    if (box) box.innerHTML = '<p class="small-text"><i class="fas fa-spinner fa-spin"></i> กำลังโหลด...</p>';
    try {
        window.EXAM_TRACKER.data = await window.fetchMissingExams(force);
        var s = window.EXAM_TRACKER.data.summary || {};
        if (sum) sum.textContent = 'ขาดทั้งหมด ' + (s.total || 0) + ' รายการ (ไม่มีหมวด ' + (s.missingCategory || 0)
            + ' · มี PDF รอแปลง ' + (s.emptyWithPdf || 0) + ' · ว่างไม่มี PDF ' + (s.emptyNoPdf || 0) + ')';
        window.renderMissingExams();
    } catch (err) {
        if (sum) sum.textContent = '';
        if (box) box.innerHTML = '<p class="small-text" style="color: var(--color-wrong);">โหลดไม่สำเร็จ ลองใหม่อีกครั้ง</p>';
    }
};

window.openExamTrackerModal = function () {
    var m = document.getElementById('exam-tracker-modal');
    if (!m) return;
    if (window.jQuery) $(m).fadeIn(200); else m.style.display = 'block';
    window.loadExamTracker(false);
};

window.closeExamTrackerModal = function () {
    var m = document.getElementById('exam-tracker-modal');
    if (!m) return;
    if (window.jQuery) $(m).fadeOut(150); else m.style.display = 'none';
};

$(document).ready(function () {
    $('#btn-open-exam-tracker').on('click', window.openExamTrackerModal);
    $('#exam-tracker-close').on('click', window.closeExamTrackerModal);
    $('#exam-tracker-refresh').on('click', function () { window.loadExamTracker(true); });
    $('#exam-tracker-list').on('click', '.et-convert', function () { // exam-convert.js โหลดพร้อมหน้า; ไลบรารีแปลงโหลดตอนกดเท่านั้น
        if (window.startExamConvert) window.startExamConvert(this.dataset.cat, this.dataset.pdf);
    });
    $('#exam-tracker-scope').on('change', function () { window.EXAM_TRACKER.scope = this.value; window.renderMissingExams(); });
    $('#exam-tracker-state').on('change', function () { window.EXAM_TRACKER.state = this.value; window.renderMissingExams(); });
});
