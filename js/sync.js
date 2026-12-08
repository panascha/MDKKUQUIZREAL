// js/sync.js — ซิงค์ความคืบหน้าข้ามอุปกรณ์ (ต้องล็อกอินด้วยบัญชี KKU — Admin หรือ Student)
// Flow: saveProgressToCache (db.js) → markProgressDirty → flushProgressSync (debounced POST saveProgress)
// ตอนเปิดวิชา: checkCloudProgress ถูกเรียกจาก checkAndPromptRestoreProgress (app.js) — ถ้า cloud ใหม่กว่า local จะถามผู้ใช้

window._progressPending = null;   // { subject, state } ล่าสุดที่ยังไม่ได้อัปโหลด
window._lastProgressSync = 0;
window._isSyncInFlight = false;   // กันยิง saveProgress ซ้อนกันจากหลาย trigger (interval + visibilitychange + beforeunload)
window.PROGRESS_SYNC_INTERVAL_MS = 120000; // อัปโหลดไม่ถี่กว่า 2 นาที (ยกเว้น force)

// rev = เลขเวอร์ชันที่ server ออกให้ (แทน client clock) · _syncRev[subject] = rev ที่เครื่องนี้ต่อยอดมา (base)
// server: base == rev บน cloud → เขียนทับ · ตามหลังและมีคำตอบ → union merge · ตามหลังและว่าง → stale (ไม่เขียน)
window._syncRev = {};
// อัปโหลดถูกบล็อกจนกว่าจะได้เทียบกับ cloud (มี session) อย่างน้อยครั้งหนึ่งในหน้านี้ — กันเครื่องที่ยังไม่ล็อกอินทับ cloud ตอนล็อกอิน
window._cloudCompareDone = false;
window._compareFlight = null;
window._syncHeld = false;          // ผู้ใช้กดยกเลิกการเทียบแบบบังคับ → ไม่อัปโหลดอีกจนกว่าจะเปิดหน้าใหม่
window._lastAckedFp = null;

window._syncSubject = function () {
    return new URLSearchParams(window.location.search).get('subject') || 'default';
};
window._answeredCount = function (state) {
    return ((state && state.currentQuestionsState) || []).filter(e => e && e.state).length;
};

// ธง "เริ่มใหม่/ใช้ข้อมูลเครื่องนี้" → อัปโหลดรอบถัดไปด้วย intent overwrite (ทับ cloud ทั้งก้อน)
// ค่า = อีเมลของ session ตอนกด — ตั้งเฉพาะตอนล็อกอินอยู่ (รีเซ็ตตอนไม่ได้ล็อกอินเป็นเรื่องในเครื่อง ห้ามไปล้าง cloud ทีหลัง)
// อยู่ใน sessionStorage เพื่อข้าม reload ของ clearAllCategories; ลบเมื่อ server ตอบรับ
window._resetFlagKey = function (subj) { return 'mdkku_progress_reset_' + subj; };
window.markProgressOverwrite = function (subj) {
    window._syncRev[subj] = 0;
    const email = window.EDIT_SESSION && window.EDIT_SESSION.sessionToken && window.EDIT_SESSION.email;
    if (email) sessionStorage.setItem(window._resetFlagKey(subj), String(email).trim().toLowerCase());
};
window.progressOverwritePending = function (subj) {
    const flag = sessionStorage.getItem(window._resetFlagKey(subj));
    if (!flag) return false;
    const email = window.EDIT_SESSION && window.EDIT_SESSION.email;
    if (!email) return false;
    if (flag === String(email).trim().toLowerCase()) return true;
    sessionStorage.removeItem(window._resetFlagKey(subj)); // ธงของบัญชีอื่น
    return false;
};

// ชุดฝึกข้อผิด/ชุดของฉัน (setSource) เก็บในเครื่องอย่างเดียว ไม่แย่งช่อง cloud ของชุดหลัก
// base = 0 → กลับไปชุดหลักแล้วอัปโหลด จะเข้า merge ไม่ใช่เขียนทับคำตอบบน cloud
window.markProgressDirty = function (subjectParam, state) {
    const subj = subjectParam || 'default';
    if (state && state.setSource) {
        window._progressPending = null;
        window._syncRev[subj] = 0;
        return;
    }
    window._progressPending = { subject: subj, state: state };
};

// ข้อที่ยังไม่แตะเลยส่งเป็น qid เปล่า (server ขยายกลับ) — ชุดทั้งวิชา 5,000 ข้อจาก ~2.4 MB เหลือราว 1/10
window._wireState = function (state) {
    const wire = Object.assign({}, state);
    wire.currentQuestionsState = (state.currentQuestionsState || []).map(e =>
        (!e.state && !e.select && !e.attemptCount && !e.failCount) ? e.questionId : e
    );
    return wire;
};
window._progressFp = function (wire) {
    return JSON.stringify(Object.assign({}, wire, { timestamp: 0, rev: 0 }));
};

window._applyMergedProgress = async function (subj, res) {
    const key = 'session_state_' + subj;
    await window.setCacheDB(key, res.state);
    window._syncRev[subj] = res.rev;
    if (await window.loadProgressFromCache()) {
        window.showQuestion(false);
        window.updateProgressHeader();
        window.showSubmission($('#submission-filter').val());
    }
};

window.flushProgressSync = async function (force) {
    if (!window._progressPending) return;
    if (!window.EDIT_SESSION || !window.EDIT_SESSION.sessionToken) return;
    if (window._syncHeld) return;
    if (!force && Date.now() - window._lastProgressSync < window.PROGRESS_SYNC_INTERVAL_MS) return;
    // กันยิงซ้อน: ถ้ามี flush ค้างอยู่ ปล่อย _progressPending ไว้ให้รอบถัดไปเก็บ (interval/visibilitychange/beforeunload อาจยิงพร้อมกัน)
    if (window._isSyncInFlight) return;

    const subj = window._progressPending.subject;
    const overwrite = window.progressOverwritePending(subj);
    if (!overwrite && !window._cloudCompareDone) {
        window.syncCompareNow({});
        return;
    }
    const pendingState = window._progressPending.state;
    if (!overwrite && !pendingState.rev && window._answeredCount(pendingState) === 0) {
        window._progressPending = null; // ชุดว่างที่ยังไม่เคยซิงค์ — ไม่มีอะไรให้ส่ง
        return;
    }
    const wire = window._wireState(pendingState);
    const fp = window._progressFp(wire);
    if (!overwrite && fp === window._lastAckedFp) {
        window._progressPending = null;
        return;
    }

    window._isSyncInFlight = true;
    const pending = window._progressPending;
    window._progressPending = null;
    window._lastProgressSync = Date.now();
    try {
        const payload = {
            action: 'saveProgress',
            sessionToken: window.EDIT_SESSION.sessionToken,
            subject: subj,
            state: wire
        };
        if (overwrite) payload.intent = 'overwrite';
        const res = await window.sendWithRetry(payload);
        if (res && (res.result === 'success' || res.result === 'merged')) {
            if (overwrite) sessionStorage.removeItem(window._resetFlagKey(subj));
            const queued = window._progressPending;
            if (res.result === 'success') {
                window._syncRev[subj] = res.rev;
                window._lastAckedFp = fp;
                if (queued && queued.subject === subj) queued.state.rev = res.rev; // คิวใหม่ต่อยอดจากที่เพิ่งส่ง
            } else if (!queued && !(window.APP && window.APP.setSource)) {
                // cloud มีคำตอบจากเครื่องอื่น → รับชุดที่ merge แล้วเข้าหน้าจอ (ถ้าระหว่างรอมีคำตอบใหม่ คง base เดิม รอบหน้า merge อีกที)
                await window._applyMergedProgress(subj, res);
            }
        } else if (res && res.result === 'stale') {
            // cloud ใหม่กว่าและ server ไม่ merge ให้ (ชุดว่าง/คนละโหมด) → เก็บของเครื่องไว้ แล้วให้ผู้ใช้เลือก
            console.log('[sync] Cloud state newer — asking user');
            if (!window._progressPending) window._progressPending = pending;
            window._cloudCompareDone = false;
            window.syncCompareNow({ forcePrompt: true, holdOnCancel: true });
        }
    } catch (err) {
        // ส่งไม่สำเร็จ → คืน pending ไว้รอรอบหน้า แต่ถ้ามี state ใหม่กว่าถูกคิวไว้ระหว่างรอ (timestamp ใหม่กว่า) อย่าทับ
        const queued = window._progressPending;
        const pendingTs = (pending.state && pending.state.timestamp) || 0;
        const queuedTs = (queued && queued.state && queued.state.timestamp) || 0;
        if (!queued || pendingTs > queuedTs) window._progressPending = pending;
        console.warn('[sync] saveProgress failed:', err);
    } finally {
        window._isSyncInFlight = false;
    }
};

// รอให้ session resume (setupGoogleSSO ดีเลย์ 1.2s + roundtrip verifySession) เสร็จก่อนเช็ค cloud
// คืน true เมื่อมี sessionToken พร้อมใช้, false เมื่อไม่ได้ล็อกอิน/รอเกิน maxMs
window.waitForSyncSession = function (maxMs) {
    return new Promise(function (resolve) {
        if (window.EDIT_SESSION && window.EDIT_SESSION.sessionToken) return resolve(true);
        if (!localStorage.getItem('mdkku_session_token')) return resolve(false);
        let waited = 0;
        const iv = setInterval(function () {
            if (window.EDIT_SESSION && window.EDIT_SESSION.sessionToken) {
                clearInterval(iv);
                resolve(true);
            } else if ((waited += 200) >= maxMs) {
                clearInterval(iv);
                resolve(false);
            }
        }, 200);
    });
};

// แปลง timestamp เป็นข้อความอ่านง่าย (สำหรับการ์ดเทียบข้อมูล)
window._fmtSyncTs = function (ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '—'; // ts เพี้ยน (null/สตริงพัง) → กันโชว์ "Invalid Date"
    try {
        return d.toLocaleString('th-TH', {
            day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
        });
    } catch (e) {
        return d.toLocaleString();
    }
};

// การ์ดข้อมูลด้านเดียว (ใช้ทั้งฝั่ง local และ cloud ในโมดัลเทียบ)
window._syncCardHtml = function (label, color, state, ts) {
    const qStates = (state && state.currentQuestionsState) || [];
    const total = qStates.length;
    const cardOpen = `<div style="flex:1 1 180px; min-width:160px; border:2px solid ${color}; border-radius:10px; padding:12px; text-align:left;">
            <div style="font-weight:800; color:${color}; margin-bottom:8px;">${label}</div>`;
    if (!state || total === 0) {
        // ยังไม่มีข้อมูลฝั่งนี้ (เช่นเครื่องใหม่ หรือคลาวด์ว่าง) → อย่าโชว์ 0/0 ข้อ ให้บอกตรงๆ
        return `${cardOpen}
            <div style="font-size:0.95rem; line-height:1.9; color:var(--color-text-muted);">ยังไม่มีข้อมูล</div>
        </div>`;
    }
    const doneCount = qStates.filter(s => s.state).length;
    const score = (state && typeof state.score === 'number') ? state.score : 0;

    // หมวดที่เลือก (สูงสุด 3 ชื่อ แล้วต่อ +N) — ชื่ออาจหาไม่เจอถ้า structure ยังไม่โหลด/id จากเครื่องอื่น → fallback เป็น id
    const cats = (state.selectedCategories || []).filter(Boolean);
    let catLine = '';
    if (cats.length) {
        const nameOf = function (id) {
            const n = (typeof window.getCategoryNameById === 'function') ? window.getCategoryNameById(id) : '';
            return n || id;
        };
        const shown = cats.slice(0, 3).map(nameOf);
        const more = cats.length - shown.length;
        catLine = `หมวด: <strong>${shown.join(', ')}${more > 0 ? ` +${more}` : ''}</strong><br>`;
    } else if (state.filterMode === 'attribute') {
        // โหมดกรองตามคุณสมบัติ (ปี/กลุ่มสอบ/ท้ายชื่อ) — ไม่ได้เลือกหมวด แสดงตัวกรองที่ใช้แทน
        const attrs = [
            ...(state.selectedYears || []).map(y => 'ปี ' + y),
            ...(state.selectedGroups || []),
            ...(state.selectedSuffixes || [])
        ].filter(Boolean);
        if (attrs.length) catLine = `ตัวกรอง: <strong>${attrs.join(', ')}</strong><br>`;
    }

    // ป้ายสถานะโหมด — index/สุ่ม แสดงเสมอ, ทวนข้อผิด/Fast โชว์เฉพาะตอนเปิด (undefined ก็ไม่พัง)
    const badge = function (txt, bg) {
        return `<span style="display:inline-block; background:${bg}; color:#fff; font-size:0.72rem; font-weight:700; padding:2px 7px; border-radius:999px; margin:2px 4px 2px 0; white-space:nowrap;">${txt}</span>`;
    };
    let badges = badge(`ข้อที่ ${(state.questionIndex || 0) + 1}`, '#475569');
    badges += badge(state.isRandomized ? 'สุ่มข้อ' : 'เรียงข้อ', '#0369a1');
    if (state.isReviewMode) badges += badge('ทวนข้อผิด', '#b45309');
    if (state.isFastMode) badges += badge('Fast Mode', '#7c3aed');

    return `${cardOpen}
            <div style="font-size:0.95rem; line-height:1.9;">
                ทำแล้ว: <strong>${doneCount}/${total}</strong> ข้อ<br>
                คะแนน: <strong>${score}</strong><br>
                ${catLine}
                <span style="color:var(--color-text-muted); font-size:0.85rem;">${window._fmtSyncTs(ts)}</span>
            </div>
            <div style="display:flex; flex-wrap:wrap; margin-top:6px;">${badges}</div>
        </div>`;
};

// เช็ค state บน cloud เทียบกับ local + แสดงโมดัลเทียบแบบ side-by-side
// คืน: 'restored' (เลือก cloud, เขียน IndexedDB แล้ว) · 'kept-local' (เลือกเครื่องนี้, ดันขึ้น cloud แล้ว)
//      · 'cancelled' (ปิดเฉยๆ ไม่แตะข้อมูล) · 'no-cloud' (ยังไม่มีข้อมูลบนคลาวด์) · 'no-session' (ยังไม่ล็อกอิน) · null
// options.forcePrompt = true → ข้ามการเงียบเมื่อ cloud ไม่ใหม่กว่า local (สำหรับปุ่มซิงค์เอง)
window.checkCloudProgress = async function (subjectParam, sessionKey, options) {
    options = options || {};
    // ปุ่มสั่งเอง: ผู้ใช้กำลังรออยู่ → รอ session สั้นลง; auto-startup รอนานกว่าได้
    const hasSession = await window.waitForSyncSession(options.forcePrompt ? 2000 : 5000);
    if (!hasSession) return 'no-session';
    const subj = subjectParam || 'default';
    // เพิ่งกดเริ่มใหม่/ใช้ข้อมูลเครื่องนี้ → ไม่ต้องเทียบ อัปโหลดทับได้เลย
    if (!options.forcePrompt && window.progressOverwritePending(subj)) {
        window._cloudCompareDone = true;
        return null;
    }

    let res;
    try {
        res = await window.sendWithRetry({
            action: 'getProgress',
            sessionToken: window.EDIT_SESSION.sessionToken,
            subject: subjectParam || 'default'
        });
    } catch (err) {
        console.warn('[sync] getProgress failed:', err);
        return options.forcePrompt ? 'network-error' : null; // auto-startup เงียบ ไม่รบกวนผู้ใช้ offline
    }
    // token หมดอายุ/ถูกลบบน GAS → sendWithRetry ล้าง session เงียบไปแล้ว แจ้งให้ผู้ใช้ล็อกอินใหม่
    if (res && res.result === 'error' && (res.message === 'session_expired' || res.message === 'token_expired')) return 'no-session';
    window._cloudCompareDone = true;
    if (!res || res.result !== 'success' || !res.state) return 'no-cloud';

    let local = await window.getCacheDB(sessionKey);
    // กำลังทำชุดฝึกข้อผิด/ชุดของฉัน → ไม่ดึง cloud ทับชุดนั้นเอง
    if (!options.forcePrompt && local && local.setSource) return null;
    const localTs = (local && local.timestamp) || 0;
    const localRev = (local && local.rev) || 0;
    const cloudRev = res.state.rev || res.timestamp || 0;
    const restoreCloud = async function () {
        await window.setCacheDB(sessionKey, res.state);
        window._syncRev[subj] = cloudRev;
        // กันโยน state ที่เพิ่งดึงมากลับขึ้น cloud ทันที (echo) — เคลียร์คิว + รีเซ็ตตัวจับเวลา
        window._progressPending = null;
        window._lastProgressSync = Date.now();
        return 'restored';
    };
    // เครื่องนี้ยังไม่ได้ทำสักข้อ แต่ cloud มีคำตอบที่ใหม่กว่า → รับ cloud เงียบๆ ไม่ต้องถาม
    if (window._answeredCount(local) === 0 && window._answeredCount(res.state) > 0 && cloudRev > localRev) {
        return restoreCloud();
    }
    if (!options.forcePrompt) {
        const localSet = new Set(((local && local.currentQuestionsState) || []).filter(e => e && e.state).map(e => e.questionId));
        const cloudDone = (res.state.currentQuestionsState || []).filter(e => e && e.state);
        const sameAnswers = cloudDone.length === localSet.size && cloudDone.every(e => localSet.has(e.questionId));
        if (cloudRev <= localRev || sameAnswers) return null; // cloud ไม่ใหม่กว่า หรือคำตอบเหมือนกัน → เงียบ (เฉพาะ auto)
    }

    $('#loading-overlay').hide();
    const result = await Swal.fire({
        title: 'เทียบความคืบหน้ากับคลาวด์',
        html: `
            <div style="display:flex; gap:12px; flex-wrap:wrap; justify-content:center; margin-top:8px;">
                ${window._syncCardHtml('เครื่องนี้', '#64748b', local, localTs)}
                ${window._syncCardHtml('คลาวด์', '#1a73e8', res.state, res.timestamp)}
            </div>`,
        icon: 'question',
        showDenyButton: true,
        showCancelButton: true,
        confirmButtonText: 'ใช้ข้อมูลบนคลาวด์',
        denyButtonText: 'ใช้ข้อมูลเครื่องนี้',
        cancelButtonText: 'ยกเลิก',
        confirmButtonColor: '#1a73e8',
        denyButtonColor: '#64748b',
        allowOutsideClick: false
    });

    if (result.isConfirmed) return restoreCloud();

    if (result.isDenied) {
        // เครื่องใหม่ที่ยังไม่เคย save ลง IndexedDB → snapshot state ในหน่วยความจำก่อน ไม่งั้นจะดันของว่างขึ้น cloud
        if (!local && typeof window.saveProgressToCache === 'function') {
            await window.saveProgressToCache();
            local = await window.getCacheDB(sessionKey);
        }
        // เลือกเครื่องนี้ → ดัน local ขึ้นทับ cloud ทั้งก้อน (intent overwrite, จะได้ไม่ถามซ้ำ)
        if (local) {
            window.markProgressOverwrite(subj);
            window._syncHeld = false;
            local.timestamp = Date.now();
            await window.setCacheDB(sessionKey, local);
            window.markProgressDirty(subj, local);
            window.flushProgressSync(true);
        }
        return 'kept-local';
    }

    // Swal อื่นเปิดทับ (ถามรหัสนักศึกษา/ป้ายต้อนรับ) → ปิดแบบไม่มี dismiss: ผู้ใช้ยังไม่ได้เลือก ให้ถามใหม่รอบ flush ถัดไป
    if (result.dismiss !== Swal.DismissReason.cancel) {
        window._cloudCompareDone = false;
        return 'preempted';
    }
    return 'cancelled'; // ยกเลิก → ไม่แตะข้อมูลทั้งสองฝั่ง
};

// คู่มือการใช้งานซิงค์ข้ามอุปกรณ์ (เปิดจากลิงก์ในหน้าล็อกอิน และปุ่ม ? บนป้ายสถานะ)
window.showSyncHelpModal = function () {
    Swal.fire({
        title: '<i class="fas fa-cloud" style="color:#38bdf8;"></i> วิธีใช้การซิงค์ข้ามอุปกรณ์',
        html: `
            <div style="text-align: left; font-size: 1rem; line-height: 1.8;">
                <p><strong>ทำข้อสอบต่อจากที่ค้างไว้ ไม่ว่าจะเปิดจากมือถือหรือคอม</strong></p>
                <ol style="padding-left: 20px; margin: 10px 0;">
                    <li>กดปุ่มโลโก้ <strong>KKU</strong> (มุมขวาล่าง) แล้วล็อกอินด้วยบัญชี
                        <strong>@kkumail.com</strong> หรือ <strong>@kku.ac.th</strong></li>
                    <li>ทำข้อสอบตามปกติ — ระบบบันทึกความคืบหน้าให้อัตโนมัติ
                        (อัปโหลดทุก ~2 นาที และตอนสลับแอป/ปิดแท็บ)</li>
                    <li>ที่เครื่องอีกเครื่อง ล็อกอิน<strong>บัญชีเดียวกัน</strong>แล้วเปิดวิชาเดิม</li>
                    <li>ระบบจะถาม "พบความคืบหน้าจากอุปกรณ์อื่น" —
                        กด <strong>ทำต่อจากอุปกรณ์อื่น</strong> เพื่อทำต่อจากข้อที่ค้างไว้
                        หรือ <strong>ใช้ของเครื่องนี้</strong> เพื่อใช้ข้อมูลในเครื่องแทน</li>
                </ol>
                <p style="font-size: 0.9rem; color: var(--color-text-muted); margin-top: 10px;">
                    <i class="fas fa-info-circle"></i> ความคืบหน้าแยกเก็บรายวิชา ·
                    ล็อกอินค้างไว้ได้สูงสุด 10 เครื่อง (เครื่องที่ไม่ได้ใช้นานสุดจะหลุดเอง) ·
                    ถ้าไม่ล็อกอิน ข้อมูลยังบันทึกในเครื่องตามปกติ แต่จะไม่ซิงค์ข้ามอุปกรณ์
                </p>
            </div>
        `,
        confirmButtonText: 'เข้าใจแล้ว',
        width: 600
    }).then(function () {
        // เปิดจากหน้าล็อกอิน (Swal เปิดซ้อนไม่ได้ — หน้าล็อกอินถูกแทนที่) → พากลับไปล็อกอินต่อ
        if (!window.EDIT_SESSION || !window.EDIT_SESSION.isLoggedIn) window.showGoogleSignInModal();
    });
};

// เทียบกับ cloud แบบ single-flight (กัน Swal ซ้อนจากหลาย trigger) · คืนผลของ checkCloudProgress
// opts.holdOnCancel → ผู้ใช้กดยกเลิก = หยุดอัปโหลดในหน้านี้ (กันถามซ้ำทุกรอบ flush)
window.syncCompareNow = function (opts) {
    opts = opts || {};
    if (window._compareFlight) return window._compareFlight;
    window._compareFlight = (async function () {
        const subj = window._syncSubject();
        const key = 'session_state_' + subj;
        const status = await window.checkCloudProgress(subj, key, { forcePrompt: !!opts.forcePrompt });
        if (status === 'restored') {
            if (await window.loadProgressFromCache()) {
                window.showQuestion(false);
                window.updateProgressHeader();
                window.showSubmission($('#submission-filter').val());
                window.bgToast.fire({ icon: 'success', title: 'โหลดความคืบหน้าจากอุปกรณ์อื่นสำเร็จ' });
            }
        } else if (status === 'cancelled' && opts.holdOnCancel) {
            window._syncHeld = true;
        }
        return status;
    })().finally(function () { window._compareFlight = null; });
    return window._compareFlight;
};

// เรียกจาก auth-edit.js หลังล็อกอิน/กู้ session สำเร็จ: รอ flow กู้คืนตอนเปิดหน้าให้จบ → เทียบ cloud (ทุก role) → ดันของค้างขึ้น
// opts.forcePrompt = สลับบัญชี (ห้ามให้ local ของคนก่อนชนะเงียบๆ)
window.onSyncSessionReady = async function (opts) {
    opts = opts || {};
    try { await window._initRestorePromise; } catch (e) { }
    if (opts.forcePrompt || !window._cloudCompareDone) {
        await window.syncCompareNow({ forcePrompt: !!opts.forcePrompt, holdOnCancel: !!opts.forcePrompt });
    }
    window.flushProgressSync(true);
};

// Triggers (แบบเดียวกับ flushActivityLog ใน api.js): เช็คทุก 30s (throttle จริงใน flush),
// อัปโหลดทันทีเมื่อซ่อนแท็บ/ปิดหน้า
setInterval(function () { window.flushProgressSync(false); }, 30000);
window.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') window.flushProgressSync(true);
});
window.addEventListener('beforeunload', function () { window.flushProgressSync(true); });
