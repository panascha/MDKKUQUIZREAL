// exam-convert.js — แปลงข้อสอบที่ยังขาดด้วย AI (เรียกจากแผง exam-tracker ปุ่ม "แปลงข้อสอบนี้")
// ส่วนที่ 1: lazy loader ไลบรารีร่วมจาก DATABASE, probe ลิงก์ Drive, ดึง PDF เป็น chunk, ทางเลือกไฟล์ในเครื่อง, claim
// ส่วนที่ 2: batch loop (convertPdfBatch + claimId), draft IndexedDB, หน้าทบทวน, submitConvertedExam (Admin/DEVELOPER = ลงทันที, นักศึกษา = รออนุมัติ)
// Backend: driveProbe / drivePdfChunk (drive-proxy.gs), claimMissingExam (exam-tracker.gs); ต้อง login (session token เท่านั้น)
// คืนค่าทุกฟังก์ชันเป็น {ok, ...} — ไม่ throw ในกรณี error ที่คาดไว้; ไม่ log token

window.EXAM_CONVERT = window.EXAM_CONVERT || { libsPromise: null, session: null };

// REAL และ DATABASE อยู่ origin เดียวกัน (panascha.github.io) → โหลดข้ามโฟลเดอร์ได้ ผ่าน CSP script-src 'self'
window.EXAM_CONVERT_LIBS = ['../MDKKUQUIZDATABASE/js/clinic-ids.js', '../MDKKUQUIZDATABASE/js/splitter.js', '../MDKKUQUIZDATABASE/js/converter-core.js'];

// error ที่ยังให้ผู้ใช้เลือกไฟล์จากเครื่องแทนได้
window.EXAM_CONVERT_LOCAL_OK = ['drive_no_access', 'too_large', 'not_allowed_source', 'private_file', 'drive_error', 'bad_link', 'not_pdf'];
// error ที่ยังเก็บ fileId ของลิงก์ไว้ลง Source_Exam_Drive_ID ได้ (ดู design edge 11); not_allowed_source/private_file ไม่เก็บ
window.EXAM_CONVERT_KEEP_ID = ['drive_no_access', 'too_large'];

window.EXAM_CONVERT_MSG = {
    bad_link: 'ลิงก์ Drive ไม่ถูกต้อง', drive_no_access: 'เปิดไฟล์นี้ไม่ได้ (สิทธิ์ไม่พอหรือไม่พบไฟล์)', not_pdf: 'ไฟล์นี้ไม่ใช่ PDF',
    too_large: 'ไฟล์ใหญ่เกินกว่าจะดึงผ่านระบบ', private_file: 'ไฟล์นี้ไม่อนุญาตให้ดึงผ่านระบบ', not_allowed_source: 'ไฟล์นี้ไม่ได้อยู่ในโฟลเดอร์ข้อสอบของสโมสร',
    bad_range: 'ดึงไฟล์ผิดพลาด (ช่วงข้อมูลไม่ถูกต้อง)', drive_error: 'ดึงไฟล์จาก Drive ไม่สำเร็จ ลองใหม่อีกครั้ง',
    session_expired: 'กรุณาเข้าสู่ระบบใหม่', rate_limited: 'ใช้งานถี่เกินไป รอสักครู่แล้วลองใหม่',
    already_has_questions: 'ข้อสอบนี้มีข้อสอบในระบบแล้ว', already_claimed: 'มีคนจองข้อสอบนี้ไว้แล้ว', daily_cap: 'ครบโควตาการจองต่อวันแล้ว',
    unknown_category: 'ไม่พบหมวดข้อสอบนี้ในรายการที่ขาด', bad_request: 'ข้อมูลไม่ถูกต้อง', pick_file: 'เลือกไฟล์ในโฟลเดอร์',
    claim_invalid: 'การจองข้อสอบนี้หมดอายุหรือไม่ใช่ของคุณ — เริ่มใหม่จากรายการ', claim_budget_exhausted: 'ใช้โควตาการแปลงของข้อสอบนี้ครบแล้ว',
    no_questions: 'ไม่มีข้อสอบให้ส่ง', too_many_questions: 'ข้อสอบเกิน 200 ข้อต่อครั้ง', payload_write_failed: 'บันทึกข้อสอบไม่สำเร็จ ลองใหม่อีกครั้ง'
};
window.examConvertMsg = function (code) { return window.EXAM_CONVERT_MSG[code] || ('เกิดข้อผิดพลาด (' + code + ')'); };

window._ecToken = function () {
    return (window.EDIT_SESSION && window.EDIT_SESSION.sessionToken) || localStorage.getItem('mdkku_session_token') || '';
};

// POST ไป GAS ด้วย session token — ส่งต่อ response เดิม; network ล้ม → {result:'error', message:'drive_error'}
window._ecPost = async function (payload) {
    payload.sessionToken = window._ecToken();
    if (!payload.sessionToken) return { result: 'error', message: 'session_expired' };
    try { return (await window.sendWithRetry(payload)) || { result: 'error', message: 'drive_error' }; }
    catch (e) { return { result: 'error', message: 'drive_error' }; }
};

// โหลด clinic-ids / splitter / converter-core ครั้งเดียว (ต่อกันทีละไฟล์); ล้มแล้วลองใหม่ได้
window.loadExamConvertLibs = function () {
    var S = window.EXAM_CONVERT;
    if (typeof checkAndSplitPDF === 'function' && typeof buildConverterPrompt === 'function' && typeof parseExamFilename === 'function') return Promise.resolve(true);
    if (S.libsPromise) return S.libsPromise;
    S.libsPromise = window.EXAM_CONVERT_LIBS.reduce(function (p, src) {
        return p.then(function () {
            return new Promise(function (resolve, reject) {
                var el = document.createElement('script');
                el.src = src;
                el.onload = resolve;
                el.onerror = function () { reject(new Error('load ' + src)); };
                document.head.appendChild(el);
            });
        });
    }, Promise.resolve()).then(function () { return true; }, function (e) { S.libsPromise = null; throw e; });
    return S.libsPromise;
};

// ดึง file id จากลิงก์ไฟล์ (ไม่รวมโฟลเดอร์) — ใช้เก็บ Source_Exam_Drive_ID ตอนต้องใช้ไฟล์ในเครื่องแทน
window.examConvertFileIdFromLink = function (link) {
    var s = String(link || '').trim();
    if (!s || /\/folders\/|folderview/.test(s)) return '';
    var m = s.match(/\/file\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{25,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{25,})/) || s.match(/^([A-Za-z0-9_-]{25,})$/);
    return m ? m[1] : '';
};

// probe ลิงก์: {ok:true, probe:{kind,files,folders,truncated,resourceKey,maxBytes,chunkBytes}} | {ok:false, message}
window.examConvertProbe = async function (link) {
    var r = await window._ecPost({ action: 'driveProbe', link: String(link || '') });
    if (!r || r.result !== 'success') return { ok: false, message: (r && r.message) || 'drive_error' };
    return { ok: true, probe: r };
};

// ดึง PDF ทั้งไฟล์ทีละ chunk → {ok:true, bytes:Uint8Array} | {ok:false, message}
window.examConvertFetchPdf = async function (fileId, resourceKey, chunkBytes, maxBytes, onProgress) {
    var bytes = null, offset = 0, total = 0;
    while (true) {
        var r = await window._ecPost({ action: 'drivePdfChunk', fileId: fileId, offset: offset, length: chunkBytes || 4194304, resourceKey: resourceKey || '' });
        if (!r || r.result !== 'success') return { ok: false, message: (r && r.message) || 'drive_error' };
        if (r.offset !== offset || !(r.length > 0) || typeof r.b64 !== 'string') return { ok: false, message: 'drive_error' };
        if (!bytes) {
            total = r.totalSize;
            if (!(total > 0) || (maxBytes && total > maxBytes)) return { ok: false, message: 'too_large' };
            bytes = new Uint8Array(total);
        }
        var bin = atob(r.b64);
        if (bin.length !== r.length || offset + bin.length > total) return { ok: false, message: 'drive_error' };
        for (var i = 0; i < bin.length; i++) bytes[offset + i] = bin.charCodeAt(i);
        offset += bin.length;
        if (onProgress) onProgress(offset, total);
        if (r.done || offset >= total) break;
    }
    return offset === total ? { ok: true, bytes: bytes } : { ok: false, message: 'drive_error' };
};

// ทางเลือก: ให้ผู้ใช้เลือก PDF จากเครื่อง → {ok:true, bytes, fileName} | {ok:false, message:'cancelled'|'not_pdf'}
window.examConvertPickLocalFile = function () {
    return new Promise(function (resolve) {
        var inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = 'application/pdf,.pdf';
        inp.onchange = async function () {
            var f = inp.files && inp.files[0];
            if (!f) return resolve({ ok: false, message: 'cancelled' });
            if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name)) return resolve({ ok: false, message: 'not_pdf' });
            try { resolve({ ok: true, bytes: new Uint8Array(await f.arrayBuffer()), fileName: f.name }); }
            catch (e) { resolve({ ok: false, message: 'drive_error' }); }
        };
        inp.addEventListener('cancel', function () { resolve({ ok: false, message: 'cancelled' }); });
        inp.click();
    });
};

// จองข้อสอบ — claim ซ้ำโดยคนเดิมได้ claimId เดิม (resumed:true) → {ok:true, claimId, batchBudget, resumed} | {ok:false, message}
window.examConvertClaim = async function (categoryId, driveFileId, pageCount) {
    var r = await window._ecPost({ action: 'claimMissingExam', categoryId: categoryId, driveFileId: driveFileId || '', pageCount: pageCount });
    if (!r || r.result !== 'success') return { ok: false, message: (r && r.message) || 'drive_error', categoryId: r && r.categoryId };
    return { ok: true, claimId: r.claimId, batchBudget: r.batchBudget, resumed: !!r.resumed };
};

// ลำดับตาม design: ดึงไฟล์ → เปิดด้วย pdf.js (ได้ pageCount) → claim
// opts: {categoryId, link?, fileId?, resourceKey?, localFile?:{bytes,fileName}, onProgress?}
//  - link ที่เป็นโฟลเดอร์ → {ok:false, message:'pick_file', probe} ให้ผู้ใช้เลือกไฟล์แล้วเรียกใหม่พร้อม fileId (+resourceKey)
//  - ล้มและ canLocalFile=true → เรียกใหม่พร้อม localFile (+ link เดิม; driveFileId ที่เก็บได้อยู่ใน r.driveFileId)
// สำเร็จ: {ok:true, session:{categoryId,claimId,batchBudget,resumed,driveFileId,fileName,bytes,pdfDoc,pageCount}} ที่ EXAM_CONVERT.session ด้วย
window.examConvertPrepare = async function (opts) {
    opts = opts || {};
    if (!window._ecToken()) return { ok: false, message: 'session_expired' };
    try { await window.loadExamConvertLibs(); } catch (e) { return { ok: false, message: 'drive_error' }; }
    if (typeof pdfjsLib === 'undefined') return { ok: false, message: 'drive_error' };
    var bytes, fileName = '', driveFileId = '', fail;
    if (opts.localFile && opts.localFile.bytes) {
        bytes = opts.localFile.bytes; fileName = opts.localFile.fileName || '';
        driveFileId = window.examConvertFileIdFromLink(opts.link);
    } else {
        var fileId = opts.fileId || '', rk = opts.resourceKey || '', chunk = 0, max = 0;
        if (!fileId) {
            var p = await window.examConvertProbe(opts.link);
            if (!p.ok) {
                fail = { ok: false, message: p.message, canLocalFile: window.EXAM_CONVERT_LOCAL_OK.indexOf(p.message) >= 0 };
                if (window.EXAM_CONVERT_KEEP_ID.indexOf(p.message) >= 0) fail.driveFileId = window.examConvertFileIdFromLink(opts.link);
                return fail;
            }
            if (p.probe.kind === 'folder') return { ok: false, message: 'pick_file', probe: p.probe };
            fileId = p.probe.files[0].id; fileName = p.probe.files[0].name;
            rk = p.probe.resourceKey || ''; chunk = p.probe.chunkBytes; max = p.probe.maxBytes;
        }
        var f = await window.examConvertFetchPdf(fileId, rk, chunk, max, opts.onProgress);
        if (!f.ok) {
            fail = { ok: false, message: f.message, canLocalFile: window.EXAM_CONVERT_LOCAL_OK.indexOf(f.message) >= 0 };
            if (window.EXAM_CONVERT_KEEP_ID.indexOf(f.message) >= 0) fail.driveFileId = fileId;
            return fail;
        }
        bytes = f.bytes; driveFileId = fileId;
    }
    var pdfDoc;
    try { pdfDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise; } // pdf.js ยึด buffer ที่ส่งเข้าไป → ส่งสำเนา เก็บต้นฉบับไว้ใช้ส่ง native PDF
    catch (e) { return { ok: false, message: 'not_pdf', canLocalFile: true }; }
    var c = await window.examConvertClaim(opts.categoryId, driveFileId, pdfDoc.numPages);
    if (!c.ok) { try { pdfDoc.destroy(); } catch (e) { /* ignore */ } return { ok: false, message: c.message, categoryId: c.categoryId }; }
    var session = { categoryId: opts.categoryId, claimId: c.claimId, batchBudget: c.batchBudget, resumed: c.resumed,
        driveFileId: driveFileId, fileName: fileName, bytes: bytes, pdfDoc: pdfDoc, pageCount: pdfDoc.numPages };
    window.EXAM_CONVERT.session = session;
    return { ok: true, session: session };
};

// ── ส่วนที่ 2 ──
// error ที่ชุดถัดไปพังเหมือนกันแน่ → หยุดทั้งไฟล์ (เก็บของที่แปลงได้แล้วใน draft)
window.EXAM_CONVERT_FATAL = /session_expired|token_expired|claim_invalid|claim_budget_exhausted|daily_cap|rate_limited|บ่อยเกินไป|ไม่มี Gemini API Key|โควต้า/;

// จำนวนข้อที่คาดไว้ + เลขข้อแรกของชุด (จาก detectQuestionCount) — 0 = นับไม่ได้
window._ecBatchInfo = function (det, b) {
    if (!det || !det.perPage || !(det.expected > 0)) return { expect: 0, qFrom: 0 };
    var expect = 0, items = (det.items || []).filter(function (it) { return it.page >= b.start && it.page <= b.end; });
    for (var p = b.start; p <= b.end; p++) expect += det.perPage.get(p) || 0;
    return { expect: expect, qFrom: items.length && items.every(function (it) { return it.section === items[0].section; }) ? items[0].n : 0 };
};

// ล้างฟิลด์เหมือนเส้นทาง DATABASE; category = [categoryId] อย่างเดียว (server บังคับ [0] อยู่แล้ว); img เหลือ '' | 'require_img'
window._ecClean = function (q, cat) {
    var ch = Array.isArray(q.choices) ? q.choices.map(stripDelimiter).join('///') : String(q.choices || ''); // string = /// คือตัวคั่นจริง ห้ามล้าง
    var problem = stripImagePlaceholder(stripChoiceTail(stripDelimiter(q.problem), ch));
    ch = stripChoiceLetters(ch);
    return { problem: problem, img: q.img === 'require_img' ? 'require_img' : '', choices: ch,
        answer: sanitizeAnswer(stripDelimiter(q.answer), ch), explain: stripExplainIntro(stripDelimiter(q.explain)), category: [cat] };
};

// เงื่อนไขเดียวกับ backend (problem/answer ไม่ว่าง, choices 2..8 ช่องไม่ว่าง) — ข้อที่ไม่ผ่านส่งไม่ได้
window._ecValid = function (q) {
    var c = String(q.choices || '').split('///');
    return !!(q.problem && q.answer && c.length >= 2 && c.length <= 8 && c.every(function (x) { return x.trim(); }));
};

// ยิง 1 ชุดไป convertPdfBatch — ไม่ retry (กันเผาโควตา); response หาย → poll getConvertedResult ด้วย requestId (backend เก็บ 10 นาที)
window._ecConvertBatch = async function (prompt, images) {
    var requestId = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    var json = null;
    try {
        var res = await fetch(window.APPSCRIPT_URL, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'convertPdfBatch', prompt: prompt, images: images, claimId: window.EXAM_CONVERT.session.claimId, requestId: requestId, sessionToken: window._ecToken() }) });
        if (res.ok) json = JSON.parse(await res.text());
    } catch (e) { json = null; }
    for (var i = 0; !json && i < 36; i++) {
        await new Promise(function (r) { setTimeout(r, 10000); });
        var g = await window._ecPost({ action: 'getConvertedResult', requestId: requestId });
        if (g && g.result !== 'not_found' && g.message !== 'drive_error') json = g;
    }
    if (!json || json.result !== 'success') throw new Error((json && json.message) || 'drive_error');
    if (json.finishReason === 'MAX_TOKENS') {
        var rec = recoverQuestionsFromJSON(json.raw || '');
        if (rec.length) return { questions: rec, partial: true };
        throw new Error('MAX_TOKENS');
    }
    if (json.finishReason && json.finishReason !== 'STOP') throw new Error(json.finishReason);
    var p = parseGeminiResponse(json.raw || '');
    return { questions: p.questions, partial: !!(p.meta && p.meta.source === 'partial') };
};

// แปลงทีละชุด เก็บ draft (IndexedDB exam_conv_draft_<claimId>) หลังทุกชุด — เรียกซ้ำ = ข้ามชุดที่เสร็จแล้ว
// คืน {draft, aborted}; ชุดที่ล้ม = b.done false + b.error
window.examConvertRun = async function (onStatus) {
    var s = window.EXAM_CONVERT.session, key = 'exam_conv_draft_' + s.claimId, draft = null;
    try { draft = await window.getCacheDB(key); } catch (e) { draft = null; }
    if (!draft || draft.pageCount !== s.pageCount) {
        var det = await detectQuestionCount(s.pdfDoc), bs = [];
        (await checkAndSplitPDF(s.pdfDoc, det)).forEach(function (b) {
            for (var p = b.start; p <= b.end; p += 15) { // backend รับรูปไม่เกิน 20 ต่อชุด
                var sb = { start: p, end: Math.min(p + 14, b.end), done: false, questions: [] };
                bs.push(Object.assign(sb, window._ecBatchInfo(det, sb)));
            }
        });
        draft = { claimId: s.claimId, categoryId: s.categoryId, driveFileId: s.driveFileId, fileName: s.fileName, pageCount: s.pageCount, batches: bs };
    }
    var aborted = null;
    for (var i = 0; i < draft.batches.length && !aborted; i++) {
        var b = draft.batches[i];
        if (b.done) continue;
        if (onStatus) onStatus('ชุดที่ ' + (i + 1) + '/' + draft.batches.length + ' (หน้า ' + b.start + '-' + b.end + ')');
        try {
            var pages = await renderPagesAsBase64(s.pdfDoc, b);
            var note = 'หมายเหตุ: รูปที่แนบมาคือหน้า ' + b.start + ' ถึง ' + b.end + ' ของ PDF (เรียงตามลำดับ) — pageHint ต้องใช้เลขหน้าจริงของ PDF';
            var r = await window._ecConvertBatch(buildConverterPrompt('', note, [], s.categoryId, b.expect, b.qFrom), pages.map(function (p) { return p.dataUrl; }));
            b.questions = r.questions.map(function (q) { return window._ecClean(q, s.categoryId); });
            b.partial = r.partial; b.done = true; delete b.error;
        } catch (e) {
            b.error = String((e && e.message) || e);
            if (window.EXAM_CONVERT_FATAL.test(b.error)) aborted = b.error;
        }
        try { await window.setCacheDB(key, draft); } catch (e) { /* draft พลาดไม่เป็นไร */ }
    }
    return { draft: draft, aborted: aborted };
};

// หน้าทบทวน: ติ๊กเอาข้อออกได้ (ข้อที่ backend จะปฏิเสธส่งไม่ได้) → คืน questions ที่เลือก | null (ยกเลิก)
window.examConvertReview = async function (draft) {
    var esc = window._etEsc, qs = [], warn = [];
    draft.batches.forEach(function (b) {
        (b.questions || []).forEach(function (q) { qs.push(q); });
        if (b.partial || (b.expect > 0 && b.questions.length < b.expect)) warn.push('หน้า ' + b.start + '-' + b.end);
    });
    var rows = qs.map(function (q, i) {
        var ok = window._ecValid(q), n = String(q.choices).split('///').length;
        return '<label class="ec-row"><input type="checkbox" data-i="' + i + '"' + (ok ? ' checked' : ' disabled') + '> <span><b>' + esc(q.problem.slice(0, 140)) + '</b><br><span class="small-text">'
            + n + ' ตัวเลือก · เฉลย: ' + esc(q.answer.slice(0, 60)) + '</span>'
            + (q.img ? ' <span class="et-badge et-b-pdf"><i class="fas fa-image"></i> ต้องมีรูป (ผู้ดูแลเพิ่มให้)</span>' : '')
            + (ok ? '' : ' <span class="et-badge et-b-miss"><i class="fas fa-circle-xmark"></i> ข้อมูลไม่ครบ ส่งไม่ได้</span>') + '</span></label>';
    }).join('');
    var r = await Swal.fire({ title: 'ตรวจข้อสอบ ' + draft.categoryId, width: 760, showCancelButton: true, confirmButtonText: 'ส่งข้อสอบ', cancelButtonText: 'เก็บฉบับร่างไว้',
        html: '<div class="small-text">ได้ ' + qs.length + ' ข้อ — ติ๊กออกข้อที่ไม่ต้องการ</div>'
            + (warn.length ? '<div class="et-warn">อาจได้ข้อไม่ครบ (' + esc(warn.join(', ')) + ') — ตรวจกับ PDF ก่อนส่ง</div>' : '') + '<div class="ec-list">' + rows + '</div>',
        preConfirm: function () {
            var pick = [].slice.call(Swal.getHtmlContainer().querySelectorAll('input[data-i]:checked')).map(function (c) { return qs[+c.dataset.i]; });
            if (!pick.length) { Swal.showValidationMessage('เลือกอย่างน้อย 1 ข้อ'); return false; }
            return pick;
        } });
    return r.isConfirmed ? r.value : null;
};

// ส่งข้อสอบ — retry ได้ปลอดภัย (backend idempotent ด้วย claimId) → {ok, mode, count, requireImgCount} | {ok:false, message}
window.examConvertSubmit = async function (claimId, questions) {
    var r = await window._ecPost({ action: 'submitConvertedExam', claimId: claimId, questions: questions });
    if (!r || r.result !== 'success') return { ok: false, message: (r && r.message) || 'drive_error' };
    return { ok: true, mode: r.mode, count: (r.mode === 'published' ? r.added : r.queued) || questions.length, requireImgCount: r.requireImgCount || 0 };
};

// ทางเข้าจากแผง exam-tracker: ลิงก์/ไฟล์ → เตรียม+จอง → แปลง → ทบทวน → ส่ง
window.startExamConvert = async function (categoryId, driveId) {
    if (!window._ecToken()) return Swal.fire('กรุณาเข้าสู่ระบบ', 'ต้องเข้าสู่ระบบด้วยอีเมล KKU ก่อนแปลงข้อสอบ', 'info');
    var esc = window._etEsc;
    var pick = await Swal.fire({ title: 'แปลงข้อสอบด้วย AI', html: '<code>' + esc(categoryId) + '</code>', input: 'text',
        inputValue: /^[\w-]+$/.test(driveId || '') ? 'https://drive.google.com/file/d/' + driveId + '/view' : '', inputPlaceholder: 'วางลิงก์ไฟล์ PDF บน Google Drive',
        showCancelButton: true, showDenyButton: true, confirmButtonText: 'เริ่มแปลง', denyButtonText: 'เลือกไฟล์จากเครื่อง', cancelButtonText: 'ยกเลิก' });
    if (pick.isDismissed) return;
    var opts = { categoryId: categoryId, link: pick.value || '' }, r;
    if (pick.isDenied) {
        var lf = await window.examConvertPickLocalFile();
        if (!lf.ok) return lf.message === 'cancelled' ? null : Swal.fire('ไม่สำเร็จ', window.examConvertMsg(lf.message), 'error');
        opts.localFile = lf;
    }
    while (true) {
        Swal.fire({ title: 'กำลังเตรียมไฟล์...', html: '<div id="ec-status"></div>', allowOutsideClick: false, showConfirmButton: false, didOpen: function () { Swal.showLoading(); } });
        opts.onProgress = function (o, t) { var el = document.getElementById('ec-status'); if (el) el.textContent = 'ดึงไฟล์ ' + Math.round(o * 100 / t) + '%'; };
        r = await window.examConvertPrepare(opts);
        if (r.ok) break;
        if (r.message === 'pick_file') { // ลิงก์โฟลเดอร์ → เลือกไฟล์
            var inOpts = {}; r.probe.files.forEach(function (f) { inOpts[f.id] = f.name; });
            var f2 = await Swal.fire({ title: 'เลือกไฟล์ในโฟลเดอร์', input: 'select', inputOptions: inOpts, showCancelButton: true });
            if (!f2.isConfirmed) return;
            opts.fileId = f2.value; opts.resourceKey = r.probe.resourceKey || ''; continue;
        }
        if (r.canLocalFile && !opts.localFile) { // ดึงจาก Drive ไม่ได้ → เลือกไฟล์จากเครื่องแทน
            var ask = await Swal.fire({ icon: 'warning', title: window.examConvertMsg(r.message), text: 'เลือกไฟล์ PDF จากเครื่องแทนหรือไม่', showCancelButton: true, confirmButtonText: 'เลือกไฟล์' });
            if (!ask.isConfirmed) return;
            var lf2 = await window.examConvertPickLocalFile();
            if (!lf2.ok) return lf2.message === 'cancelled' ? null : Swal.fire('ไม่สำเร็จ', window.examConvertMsg(lf2.message), 'error');
            opts.localFile = lf2; continue;
        }
        return Swal.fire('ไม่สำเร็จ', window.examConvertMsg(r.message), 'error');
    }
    var run;
    while (true) {
        Swal.fire({ title: 'กำลังแปลงข้อสอบด้วย AI', html: '<div id="ec-status"></div><div class="small-text">อย่าปิดหน้านี้ (ใช้เวลาหลายนาที)</div>', allowOutsideClick: false, showConfirmButton: false, didOpen: function () { Swal.showLoading(); } });
        run = await window.examConvertRun(function (m) { var el = document.getElementById('ec-status'); if (el) el.textContent = m; });
        var bad = run.draft.batches.filter(function (b) { return !b.done; });
        if (!bad.length) break;
        var again = await Swal.fire({ icon: 'warning', title: 'แปลงไม่ครบ', showCancelButton: true, showConfirmButton: !run.aborted, confirmButtonText: 'ลองใหม่เฉพาะชุดที่ล้ม', cancelButtonText: 'เก็บฉบับร่างไว้',
            text: 'ชุดที่ยังไม่สำเร็จ: หน้า ' + bad.map(function (b) { return b.start + '-' + b.end; }).join(', ') + (run.aborted ? ' (' + window.examConvertMsg(run.aborted) + ')' : '') });
        if (!again.isConfirmed) return;
    }
    var qs = await window.examConvertReview(run.draft);
    if (!qs) return;
    Swal.fire({ title: 'กำลังส่งข้อสอบ...', allowOutsideClick: false, showConfirmButton: false, didOpen: function () { Swal.showLoading(); } });
    var sub = await window.examConvertSubmit(run.draft.claimId, qs);
    if (!sub.ok) return Swal.fire('ส่งไม่สำเร็จ', window.examConvertMsg(sub.message) + ' (ฉบับร่างยังอยู่ ลองใหม่ได้)', 'error');
    try { await window.setCacheDB('exam_conv_draft_' + run.draft.claimId, null); } catch (e) { /* ignore */ }
    await Swal.fire({ icon: 'success', title: sub.mode === 'published' ? 'เพิ่มข้อสอบเข้าระบบแล้ว ' + sub.count + ' ข้อ' : 'ส่งแล้ว ' + sub.count + ' ข้อ — รอผู้ดูแลตรวจและอนุมัติ',
        text: sub.requireImgCount ? 'มี ' + sub.requireImgCount + ' ข้อที่ต้องมีรูป — ผู้ดูแลจะเพิ่มรูปให้ตอนตรวจ' : '' });
    if (window.loadExamTracker) window.loadExamTracker(true);
};
