// js/sync.js — ซิงค์ความคืบหน้าข้ามอุปกรณ์ (ต้องล็อกอินด้วยบัญชี KKU — Admin หรือ Student)
// Flow: saveProgressToCache (db.js) → markProgressDirty → flushProgressSync (debounced POST saveProgress)
// cloud เก็บแยกช่อง (slot) ต่อเครื่อง: (email, subject, deviceId) — เครื่องหนึ่งเขียนได้เฉพาะช่องตัวเอง ไม่ทับ/ไม่ merge ช่องอื่นเอง
// ตอนเปิดวิชา: checkCloudProgress (เรียกจาก checkAndPromptRestoreProgress ใน app.js) — มีช่องอื่นใหม่กว่าที่เคยเห็น → picker ให้ผู้ใช้เลือก

window._progressPending = null;   // { subject, state } ล่าสุดที่ยังไม่ได้อัปโหลด
window._lastProgressSync = 0;
window._isSyncInFlight = false;   // กันยิง saveProgress ซ้อนกันจากหลาย trigger (interval + visibilitychange + beforeunload)
window.PROGRESS_SYNC_INTERVAL_MS = 120000; // อัปโหลดไม่ถี่กว่า 2 นาที (ยกเว้น force)

// rev = เลขเวอร์ชันที่ server ออกให้ (แทน client clock) · _syncRev[subject] = rev ของช่องเครื่องนี้ที่ต่อยอดมา (base)
// server: base == rev ของช่องตัวเอง → เขียนทับ · ตามหลังและมีคำตอบ → union merge · ตามหลังและว่าง → stale (ไม่เขียน)
window._syncRev = {};
// อัปโหลดถูกบล็อกจนกว่าจะได้เทียบกับ cloud (มี session) อย่างน้อยครั้งหนึ่งในหน้านี้ — กันเครื่องที่ยังไม่ล็อกอินทับ cloud ตอนล็อกอิน
window._cloudCompareDone = false;
window._compareFlight = null;
window._syncHeld = false;          // สลับบัญชีแล้วกดยกเลิก → ไม่อัปโหลดอีกจนกว่าจะเปิดหน้าใหม่ (local อาจเป็นของบัญชีก่อน)
window._lastAckedFp = null;
window._lastSlots = {};            // subject → รายการช่องอื่นจาก getProgress ล่าสุด (ใช้ตอนกดเริ่มใหม่)

window._syncSubject = function () {
    return new URLSearchParams(window.location.search).get('subject') || 'default';
};
window._answeredCount = function (state) {
    return ((state && state.currentQuestionsState) || []).filter(e => e && e.state).length;
};
window._progressModeKey = function (state) {
    return String((state && state.filterMode) || 'category') + (state && state.setSource ? ':' + state.setSource : '');
};

// ── อุปกรณ์ ──────────────────────────────────────────────────────────────────
// deviceId สุ่มครั้งเดียวต่อเครื่อง (ต้องตรง /^[A-Za-z0-9_-]{8,64}$/ ของ server) · ไม่มี crypto → สุ่มจากเวลา+Math.random
window._deviceId = function () {
    let id = localStorage.getItem('mdkku_device_id');
    if (!id || id === 'legacy' || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
        id = (typeof crypto !== 'undefined' && crypto.randomUUID)
            ? crypto.randomUUID()
            : 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
        localStorage.setItem('mdkku_device_id', id);
    }
    return id;
};
// ชื่อเครื่องแบบหยาบจาก UA (เก็บแค่ชื่อนี้ ไม่ส่ง UA ดิบ) — ผู้ใช้เปลี่ยนชื่อเองได้ (renameThisDevice)
window._deviceLabel = function () {
    const saved = localStorage.getItem('mdkku_device_label');
    if (saved) return saved;
    const nav = typeof navigator !== 'undefined' ? navigator : {};
    const ua = nav.userAgent || '';
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1)) return 'iPad';
    if (/iPhone/.test(ua)) return 'iPhone';
    if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'มือถือ Android' : 'แท็บเล็ต Android';
    if (/CrOS/.test(ua)) return 'Chromebook';
    if (/Windows/.test(ua)) return 'คอม Windows';
    if (/Macintosh/.test(ua)) return 'Mac';
    if (/Linux/.test(ua)) return 'คอม Linux';
    return 'อุปกรณ์';
};

// ── สถานะต่อ (บัญชี, วิชา) ใน localStorage ─────────────────────────────────────
window._slotUserKey = function (subj) {
    const email = (window.EDIT_SESSION && window.EDIT_SESSION.email) || '';
    return String(email).trim().toLowerCase() + '|' + subj;
};
// rev ล่าสุดของแต่ละช่องอื่นที่ผู้ใช้เห็นแล้ว (โหลด/ปิด picker/กดเริ่มใหม่) — ถามซ้ำเฉพาะเมื่อมีช่องที่เดินหน้าไปอีก
window._slotSeen = function (subj) {
    try { return JSON.parse(localStorage.getItem('mdkku_slot_seen_' + window._slotUserKey(subj)) || '{}'); } catch (e) { return {}; }
};
window._markSlotsSeen = function (subj, slots) {
    const seen = window._slotSeen(subj);
    (slots || []).forEach(s => { seen[s.slotId] = Math.max(seen[s.slotId] || 0, s.rev || 0); });
    localStorage.setItem('mdkku_slot_seen_' + window._slotUserKey(subj), JSON.stringify(seen));
};
// หลังกดเริ่มใหม่: ห้ามกู้ช่องอื่นกลับมาเงียบๆ จนกว่าผู้ใช้จะโหลดช่องเอง หรือตอบในเครื่องนี้อย่างน้อย 1 ข้อ
window._slotSuppressKey = function (subj) { return 'mdkku_slot_suppress_' + window._slotUserKey(subj); };
// กู้จากช่องอื่นโดยที่เครื่องนี้ยังไม่มีช่อง → ไม่อัปโหลดสำเนาซ้ำจนกว่าคำตอบจะเปลี่ยน
window._slotEchoKey = function (subj) { return 'mdkku_slot_echo_' + window._slotUserKey(subj); };
window._answersHash = function (state) {
    const s = ((state && state.currentQuestionsState) || []).filter(e => e && e.state)
        .map(e => e.questionId + ':' + (e.select || '')).sort().join('|');
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return s.length + ':' + h.toString(36);
};

// ธง "เริ่มใหม่/ใช้ข้อมูลเครื่องนี้" → อัปโหลดรอบถัดไปด้วย intent overwrite (ทับช่องของเครื่องนี้ทั้งก้อน)
// ค่า = อีเมลของ session ตอนกด — ตั้งเฉพาะตอนล็อกอินอยู่ (รีเซ็ตตอนไม่ได้ล็อกอินเป็นเรื่องในเครื่อง ห้ามไปล้าง cloud ทีหลัง)
// อยู่ใน sessionStorage เพื่อข้าม reload ของ clearAllCategories; ลบเมื่อ server ตอบรับ
window._resetFlagKey = function (subj) { return 'mdkku_progress_reset_' + subj; };
window.markProgressOverwrite = function (subj) {
    window._syncRev[subj] = 0;
    const email = window.EDIT_SESSION && window.EDIT_SESSION.sessionToken && window.EDIT_SESSION.email;
    if (!email) return;
    sessionStorage.setItem(window._resetFlagKey(subj), String(email).trim().toLowerCase());
    window._markSlotsSeen(subj, window._lastSlots[subj]);
    localStorage.setItem(window._slotSuppressKey(subj), '1');
    localStorage.removeItem(window._slotEchoKey(subj));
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
    if (window._answeredCount(state) > 0) localStorage.removeItem(window._slotSuppressKey(subj));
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
window._slotSavePayload = function (subj, wire, state) {
    return {
        action: 'saveProgress',
        sessionToken: window.EDIT_SESSION.sessionToken,
        subject: subj,
        deviceId: window._deviceId(),
        label: window._deviceLabel(),
        summary: {
            answered: window._answeredCount(state),
            total: (state.currentQuestionsState || []).length,
            correct: Number(state.score) || 0
        },
        state: wire
    };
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
    if (!overwrite) {
        const echo = localStorage.getItem(window._slotEchoKey(subj));
        if (echo) {
            if (echo === window._answersHash(pendingState)) {
                window._progressPending = null; // ยังเป็นชุดที่เพิ่งกู้มาจากช่องอื่น — ไม่สร้างสำเนา
                return;
            }
            localStorage.removeItem(window._slotEchoKey(subj));
        }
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
        const payload = window._slotSavePayload(subj, wire, pendingState);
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
                // แท็บอื่นของเครื่องนี้เขียนช่องนี้ไปก่อน → รับชุดที่ merge แล้วเข้าหน้าจอ (ถ้าระหว่างรอมีคำตอบใหม่ คง base เดิม รอบหน้า merge อีกที)
                await window._applyMergedProgress(subj, res);
            }
        } else if (res && res.result === 'stale') {
            // ช่องของเครื่องนี้ถูกแท็บอื่นเขียนไปก่อน และ merge ไม่ได้ (ชุดว่าง/คนละโหมด)
            // ชุดที่มีคำตอบ → ต่อยอดจาก rev ล่าสุดแล้วเขียนทับรอบหน้า · ชุดว่าง → ทิ้ง (ไม่ล้างคำตอบของแท็บอื่น)
            window._syncRev[subj] = res.rev;
            if (!window._progressPending && window._answeredCount(pending.state) > 0) {
                pending.state.rev = res.rev;
                window._progressPending = pending;
            }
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

// แปลง timestamp เป็นข้อความอ่านง่าย (สำหรับรายการช่องใน picker)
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
window._escSync = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
};

window._fetchSlotState = async function (subj, slotId) {
    try {
        const res = await window.sendWithRetry({
            action: 'getProgress', sessionToken: window.EDIT_SESSION.sessionToken,
            subject: subj, deviceId: window._deviceId(), slotId: slotId
        });
        return res && res.result === 'success' && res.state ? res.state : null;
    } catch (err) {
        console.warn('[sync] getProgress slot failed:', err);
        return null;
    }
};

// เขียน state ที่ได้มาลง IndexedDB โดยต่อยอดจาก rev ช่องของเครื่องนี้ (ไม่ใช่ rev ของช่องต้นทาง)
// source 'own' = ช่องตัวเอง (ไม่ต้องส่งซ้ำ) · 'foreign' + มีช่องตัวเอง = อัปโหลดทับช่องตัวเอง · 'foreign' ไม่มีช่อง = กันส่งสำเนา (echo)
window._restoreSlotState = async function (subj, sessionKey, state, ownRev, source, hasOwn) {
    state.rev = ownRev;
    await window.setCacheDB(sessionKey, state);
    window._syncRev[subj] = ownRev;
    window._lastProgressSync = Date.now();
    localStorage.removeItem(window._slotSuppressKey(subj));
    if (source === 'foreign' && hasOwn) {
        localStorage.removeItem(window._slotEchoKey(subj));
        window._progressPending = { subject: subj, state: state };
    } else {
        window._progressPending = null;
        if (source === 'foreign') localStorage.setItem(window._slotEchoKey(subj), window._answersHash(state));
    }
    return 'restored';
};

// picker: เลือกโหลด/รวม/ลบช่องของเครื่องอื่น · คืน {action, slotId} | 'cancel' | 'preempted'
// ปุ่มจริงอยู่ใน html → ตั้งค่า picked แล้ว Swal.clickConfirm() ให้ preConfirm คืน {action, slotId}
window._showSlotPicker = async function (slots, local) {
    const esc = window._escSync;
    const localAnswered = window._answeredCount(local);
    const localTotal = ((local && local.currentQuestionsState) || []).length;
    window._slotPicker = { slots: slots };
    let picked = null;
    const btn = (act, i, text, color, enabled, hint) =>
        `<button type="button" data-slot-act="${act}" data-slot-idx="${i}" ${enabled ? '' : 'disabled'} title="${esc(hint || '')}"
            style="border:none; border-radius:8px; padding:6px 12px; margin:2px; font-weight:700; color:#fff; background:${enabled ? color : '#cbd5e1'}; cursor:${enabled ? 'pointer' : 'not-allowed'};">${text}</button>`;
    const rows = slots.map((s, i) => {
        const info = s.corrupt
            ? '<span style="color:#dc2626;">ข้อมูลเสีย อ่านไม่ได้ — กดลบเพื่อเคลียร์</span>'
            : `ทำแล้ว <strong>${s.answered}/${s.total}</strong> ข้อ${s.correct != null ? ` · คะแนน <strong>${s.correct}</strong>` : ''}`
                + (s.mode && s.mode !== 'category' ? ` · <span style="color:#b45309;">โหมด ${esc(s.mode)}</span>` : '');
        const actions = (s.corrupt ? '' :
            btn('load', i, 'โหลด', '#1a73e8', true) +
            btn('merge', i, 'รวมกับเครื่องนี้', '#0f766e', s.canMerge, s.canMerge ? '' : 'รวมได้เฉพาะเมื่อทั้งสองเครื่องใช้โหมดเลือกหมวด/ตัวกรองเดียวกัน')) +
            btn('delete', i, 'ลบ', '#dc2626', true);
        return `<div style="border:2px solid #e2e8f0; border-radius:10px; padding:10px; margin:8px 0; text-align:left;">
                <div style="font-weight:800;">${esc(s.label || 'อุปกรณ์')}</div>
                <div style="font-size:0.9rem; line-height:1.7;">${info}<br>
                    <span style="color:var(--color-text-muted); font-size:0.85rem;">บันทึกล่าสุด ${window._fmtSyncTs(s.rev)}</span></div>
                <div style="margin-top:6px;">${actions}</div>
            </div>`;
    }).join('');
    const result = await Swal.fire({
        title: 'เลือกความคืบหน้า',
        html: `<div style="font-size:0.9rem; color:var(--color-text-muted);">แต่ละเครื่องเก็บความคืบหน้าแยกกัน — เลือกว่าจะทำต่อแบบไหน</div>
            <div style="border:2px solid #64748b; border-radius:10px; padding:10px; margin:8px 0; text-align:left;">
                <div style="font-weight:800;">เครื่องนี้ (${esc(window._deviceLabel())})</div>
                <div style="font-size:0.9rem;">${localTotal ? `ทำแล้ว <strong>${localAnswered}/${localTotal}</strong> ข้อ` : 'ยังไม่มีข้อมูล'}</div>
                <div style="margin-top:6px;">${btn('rename', -1, 'เปลี่ยนชื่อเครื่องนี้', '#64748b', true)}</div>
            </div>${rows}`,
        showConfirmButton: false,
        showCancelButton: true,
        cancelButtonText: 'ทำต่อในเครื่องนี้',
        allowOutsideClick: false,
        didOpen: function (popup) {
            popup.querySelectorAll('[data-slot-act]').forEach(function (el) {
                el.addEventListener('click', function () {
                    const i = Number(el.getAttribute('data-slot-idx'));
                    picked = { action: el.getAttribute('data-slot-act'), slotId: i >= 0 ? slots[i].slotId : null };
                    Swal.clickConfirm();
                });
            });
        },
        preConfirm: function () { return picked; }
    });
    if (result.isConfirmed && result.value && result.value.action) return result.value;
    if (result.dismiss === Swal.DismissReason.cancel) return 'cancel';
    return 'preempted';
};

window.renameThisDevice = async function () {
    const r = await Swal.fire({
        title: 'ตั้งชื่อเครื่องนี้',
        input: 'text',
        inputValue: window._deviceLabel(),
        inputAttributes: { maxlength: 40 },
        showCancelButton: true,
        confirmButtonText: 'บันทึก',
        cancelButtonText: 'ยกเลิก'
    });
    const label = r.isConfirmed ? String(r.value || '').trim().slice(0, 40) : '';
    if (!label) return;
    localStorage.setItem('mdkku_device_label', label);
    try {
        await window.sendWithRetry({
            action: 'renameProgressDevice', sessionToken: window.EDIT_SESSION.sessionToken,
            slotId: window._deviceId(), label: label
        });
    } catch (err) {
        console.warn('[sync] rename failed:', err);
    }
};

// ทำตามที่เลือกใน picker · คืนสถานะแบบเดียวกับ checkCloudProgress
window._applySlotChoice = async function (subj, sessionKey, choice, ctx) {
    const slot = ctx.slots.find(s => s.slotId === choice.slotId);
    if (choice.action === 'rename') {
        await window.renameThisDevice();
        return 'cancelled';
    }
    if (!slot) return 'cancelled';
    if (choice.action === 'delete') {
        try {
            const res = await window.sendWithRetry({
                action: 'deleteProgressSlot', sessionToken: window.EDIT_SESSION.sessionToken,
                subject: subj, slotId: slot.slotId
            });
            if (res && res.result === 'success') {
                window._lastSlots[subj] = (window._lastSlots[subj] || []).filter(s => s.slotId !== slot.slotId);
                window.bgToast.fire({ icon: 'success', title: 'ลบความคืบหน้าของ ' + (slot.label || 'อุปกรณ์') + ' แล้ว' });
                return 'deleted';
            }
        } catch (err) {
            console.warn('[sync] deleteProgressSlot failed:', err);
        }
        window.bgToast.fire({ icon: 'error', title: 'ลบไม่สำเร็จ กรุณาลองใหม่' });
        return 'cancelled';
    }
    if (choice.action === 'load') {
        const st = await window._fetchSlotState(subj, slot.slotId);
        if (!st) {
            window.bgToast.fire({ icon: 'error', title: 'โหลดความคืบหน้าไม่สำเร็จ กรุณาลองใหม่' });
            return 'cancelled';
        }
        return window._restoreSlotState(subj, sessionKey, st, ctx.ownRev, 'foreign', ctx.hasOwn);
    }
    if (choice.action === 'merge') {
        if (!slot.canMerge) {
            window.bgToast.fire({ icon: 'info', title: 'รวมไม่ได้: สองเครื่องใช้โหมดต่างกัน' });
            return 'cancelled';
        }
        // คำตอบที่ยังไม่ได้บันทึกลง IndexedDB ต้องไปด้วย
        if (window.APP && window.APP.currentQuestions && window.APP.currentQuestions.length && typeof window.saveProgressToCache === 'function') {
            await window.saveProgressToCache({ skipCloudSync: true });
        }
        const local = await window.getCacheDB(sessionKey);
        if (!local) {
            const st = await window._fetchSlotState(subj, slot.slotId);
            return st ? window._restoreSlotState(subj, sessionKey, st, ctx.ownRev, 'foreign', ctx.hasOwn) : 'cancelled';
        }
        local.rev = ctx.ownRev;
        let res = null;
        try {
            const payload = window._slotSavePayload(subj, window._wireState(local), local);
            payload.mergeSlotId = slot.slotId;
            res = await window.sendWithRetry(payload);
        } catch (err) {
            console.warn('[sync] merge failed:', err);
        }
        if (!res || res.result !== 'merged' || !res.state) {
            window.bgToast.fire({ icon: 'error', title: 'รวมความคืบหน้าไม่สำเร็จ กรุณาลองใหม่' });
            return 'cancelled';
        }
        await window.setCacheDB(sessionKey, res.state);
        window._syncRev[subj] = res.rev;
        window._progressPending = null;
        window._lastProgressSync = Date.now();
        window._lastAckedFp = null;
        localStorage.removeItem(window._slotSuppressKey(subj));
        localStorage.removeItem(window._slotEchoKey(subj));
        return 'restored';
    }
    return 'cancelled';
};

// เช็คช่องบน cloud เทียบกับ local
// คืน: 'restored' (เขียน IndexedDB แล้ว) · 'kept-local' (ไม่มีช่องอื่น ดันของเครื่องนี้ขึ้นแล้ว — เฉพาะ forcePrompt)
//      · 'cancelled' (ปิด picker) · 'deleted' · 'preempted' · 'no-cloud' · 'no-session' · 'network-error' · null (ไม่มีอะไรต้องถาม)
// options.forcePrompt = true → แสดง picker แม้ไม่มีช่องที่ใหม่กว่าที่เคยเห็น (ปุ่มซิงค์เอง/สลับบัญชี)
window.checkCloudProgress = async function (subjectParam, sessionKey, options) {
    options = options || {};
    // ปุ่มสั่งเอง: ผู้ใช้กำลังรออยู่ → รอ session สั้นลง; auto-startup รอนานกว่าได้
    const hasSession = await window.waitForSyncSession(options.forcePrompt ? 2000 : 5000);
    if (!hasSession) return 'no-session';
    const subj = subjectParam || 'default';
    // เพิ่งกดเริ่มใหม่ → ไม่ต้องเทียบ อัปโหลดทับช่องตัวเองได้เลย
    if (!options.forcePrompt && window.progressOverwritePending(subj)) {
        window._cloudCompareDone = true;
        return null;
    }

    let res;
    try {
        res = await window.sendWithRetry({
            action: 'getProgress',
            sessionToken: window.EDIT_SESSION.sessionToken,
            subject: subj,
            deviceId: window._deviceId()
        });
    } catch (err) {
        console.warn('[sync] getProgress failed:', err);
        return options.forcePrompt ? 'network-error' : null; // auto-startup เงียบ ไม่รบกวนผู้ใช้ offline
    }
    // token หมดอายุ/ถูกลบบน GAS → sendWithRetry ล้าง session เงียบไปแล้ว แจ้งให้ผู้ใช้ล็อกอินใหม่
    if (res && res.result === 'error' && (res.message === 'session_expired' || res.message === 'token_expired')) return 'no-session';
    window._cloudCompareDone = true;
    if (!res || res.result !== 'success') return 'no-cloud';

    const slots = res.slots || [];
    window._lastSlots[subj] = slots;
    const own = res.own || null;
    const ownRev = own ? own.rev : 0;
    const local = await window.getCacheDB(sessionKey);
    // กำลังทำชุดฝึกข้อผิด/ชุดของฉัน → ไม่ดึง cloud ทับชุดนั้นเอง
    if (!options.forcePrompt && local && local.setSource) return null;
    const localAnswered = window._answeredCount(local);
    const ownAnswered = own ? window._answeredCount(own.state) : 0;

    // ช่องของเครื่องนี้ใหม่กว่า local ที่ว่าง (IndexedDB ถูกล้าง) → รับคืนเงียบๆ
    if (own && localAnswered === 0 && ownAnswered > 0 && ownRev > ((local && local.rev) || 0)) {
        return window._restoreSlotState(subj, sessionKey, own.state, ownRev, 'own', true);
    }

    const listed = slots.filter(s => s.corrupt || s.answered > 0);
    const usable = listed.filter(s => !s.corrupt);
    const suppressed = !!localStorage.getItem(window._slotSuppressKey(subj));
    // เครื่องใหม่ (ยังไม่ตอบสักข้อ) + มีช่องที่มีคำตอบอยู่ช่องเดียว → รับช่องนั้นเงียบๆ ไม่ต้องถาม
    if (!options.forcePrompt && localAnswered === 0 && ownAnswered === 0 && !suppressed && usable.length === 1) {
        const st = await window._fetchSlotState(subj, usable[0].slotId);
        if (!st) return null;
        window._markSlotsSeen(subj, slots);
        return window._restoreSlotState(subj, sessionKey, st, ownRev, 'foreign', !!own);
    }

    const seen = window._slotSeen(subj);
    const fresh = listed.filter(s => (s.rev || 0) > (seen[s.slotId] || 0));
    if (!options.forcePrompt && fresh.length === 0) return null;
    if (listed.length === 0) {
        if (!own) return 'no-cloud';
        window.flushProgressSync(true);
        return 'kept-local';
    }

    const localMode = window._progressModeKey(local || { filterMode: (window.APP && window.APP.filterMode) || 'category', setSource: window.APP && window.APP.setSource });
    const mergeOk = localMode === 'category' || localMode === 'attribute';
    const pickerSlots = listed.map(s => ({
        slotId: s.slotId, label: s.label, rev: s.rev, answered: s.answered, total: s.total, correct: s.correct, mode: s.mode,
        corrupt: !!s.corrupt, canMerge: !s.corrupt && mergeOk && s.mode === localMode
    }));

    $('#loading-overlay').hide();
    const choice = await window._showSlotPicker(pickerSlots, local);
    // Swal อื่นเปิดทับ (ถามรหัสนักศึกษา/ป้ายต้อนรับ) → ผู้ใช้ยังไม่ได้เลือก ให้ถามใหม่รอบ flush ถัดไป
    if (choice === 'preempted') {
        window._cloudCompareDone = false;
        return 'preempted';
    }
    window._markSlotsSeen(subj, slots);
    if (choice === 'cancel') return 'cancelled';
    return window._applySlotChoice(subj, sessionKey, choice, { slots: pickerSlots, ownRev: ownRev, hasOwn: !!own });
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
                    <li>ทำข้อสอบตามปกติ — ระบบบันทึกความคืบหน้าของเครื่องนี้ให้อัตโนมัติ
                        (อัปโหลดทุก ~2 นาที และตอนสลับแอป/ปิดแท็บ)</li>
                    <li>ที่เครื่องอีกเครื่อง ล็อกอิน<strong>บัญชีเดียวกัน</strong>แล้วเปิดวิชาเดิม</li>
                    <li>ถ้ามีเครื่องอื่นบันทึกไว้ใหม่กว่า ระบบจะเปิดหน้าต่าง "เลือกความคืบหน้า" —
                        กด <strong>โหลด</strong> เพื่อทำต่อจากเครื่องนั้น,
                        <strong>รวมกับเครื่องนี้</strong> เพื่อรวมข้อที่ทำแล้วของทั้งสองเครื่อง,
                        <strong>ลบ</strong> เพื่อลบความคืบหน้าของเครื่องนั้น
                        หรือ <strong>ทำต่อในเครื่องนี้</strong></li>
                </ol>
                <p style="font-size: 0.9rem; color: var(--color-text-muted); margin-top: 10px;">
                    <i class="fas fa-info-circle"></i> ความคืบหน้าแยกเก็บรายวิชาและรายเครื่อง (สูงสุด 5 เครื่องต่อวิชา เครื่องที่ไม่ได้บันทึกนานสุดจะถูกแทนที่) ·
                    ล็อกอินค้างไว้ได้สูงสุด 10 เครื่อง ·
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
