// exam-convert.js (ส่วนที่ 1) — เตรียมแหล่งไฟล์ PDF + จองข้อสอบ ก่อนแปลงด้วย AI
// ขอบเขตไฟล์นี้: lazy loader ไลบรารีร่วมจาก DATABASE, probe ลิงก์ Drive, ดึง PDF เป็น chunk, ทางเลือกไฟล์ในเครื่อง, claim
// ยังไม่มี: batch loop / draft / review / submit (ส่วนที่ 2) และยังไม่ผูกปุ่มใน exam-tracker (ไม่มี UI ผู้ใช้จนกว่าส่วนที่ 2 เสร็จ)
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
    unknown_category: 'ไม่พบหมวดข้อสอบนี้ในรายการที่ขาด', bad_request: 'ข้อมูลไม่ถูกต้อง', pick_file: 'เลือกไฟล์ในโฟลเดอร์'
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
