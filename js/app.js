// REFACTOR/js/app.js

// =========================================================
// 1. ระบบจัดการภาพรวมและ UI พื้นฐาน
// =========================================================

window.updateProgressHeader = function () {
    if (!window.APP.currentQuestions.length) return;

    let unansweredBack = 0;
    let unansweredForward = 0;

    window.APP.currentQuestions.forEach((q, idx) => {
        if (!q.state) {
            if (idx < window.APP.questionIndex) unansweredBack++;
            if (idx > window.APP.questionIndex) unansweredForward++;
        }
    });

    let skipWarning = unansweredBack > 0
        ? ` | <span style="color: #dc3545; padding: 2px 5px; border-radius: 4px;">⚠️ ข้ามมา ${unansweredBack} ข้อ</span>`
        : "";

    let statusColor = window.APP.current_question.state && window.APP.current_question.select === window.APP.current_question.answer ? "#198754" : "#dc3545";
    let statusSuffix = window.APP.current_question.state && window.APP.current_question.select === window.APP.current_question.answer ? " | สถานะ: ทำถูกแล้ว ✅" : "";

    $('#quiz-container h1').html(`
        Random Quiz | ข้อที่ <span id="questionIndex">${window.APP.questionIndex + 1}/${window.APP.currentQuestions.length}</span> | 
        คะแนน: <span id="score">${window.APP.score}/${window.APP.currentQuestions.length}</span>
        <div style="font-size: 0.9em; margin-top: 5px; color: #666;">
            (เหลือด้านหน้า: ${unansweredForward} ข้อ${skipWarning})
        </div>
        <div style="font-size: 0.9em; color: ${statusColor};">
            ข้อนี้ทำไป: ${window.APP.current_question.attemptCount || 0} | ผิด: ${window.APP.current_question.failCount || 0}${statusSuffix}
        </div>
    `);

    // อัปเดตคะแนนในส่วนของ Header ภาพรวมข้อสอบให้ตรงกับปัจจุบันเสมอ (จำนวนที่ถูก / จำนวนข้อที่ทำไปแล้ว)
    let totalAnswered = window.APP.currentQuestions.filter(q => q.state).length;
    $('#index-score-badge-header').text(`${window.APP.score} / ${totalAnswered}`);

    // อัปเดต Dot Grid ทันทีหากผู้ใช้เปิดแผงทิ้งไว้
    if ($('#index-grid-container').hasClass('open')) {
        window.renderIndexPanel();
    }
};

window.updateSubjectUI = function (subjectParam) {
    if (subjectParam) {
        const subjObj = window.APP.globalStructure.subjects.find(s => s.subjectId === subjectParam);
        const subjectName = subjObj?.subjectName || subjectParam;
        const yearLabel = subjObj?.year ? `[${window.yearDisplayLabel(subjObj.year)}] ` : '';
        $('.selection-container h2').html(`✅ เลือกหัวข้อ (วิชา: <span style="color:var(--color-primary)">${yearLabel}${subjectName}</span>)`);
    }
};

// รายชื่อวิชาไม่ซ้ำ (รูปเดียวกับ all_subjects_list_v2)
window.uniqueSubjectsFrom = function (subjects) {
    const uniqueSubjs = [];
    const seen = new Set();
    (subjects || []).forEach(s => {
        if (s.subjectId && !seen.has(s.subjectId)) {
            seen.add(s.subjectId);
            uniqueSubjs.push({ id: s.subjectId, name: s.subjectName, year: s.year });
        }
    });
    return uniqueSubjs;
};

// เดิม list นี้แคชครั้งเดียวไม่เคยรีเฟรช ⇒ วิชาใหม่ไม่โผล่จนกว่าจะล้าง cache
// B4: เทียบ data_version().structure (content hash, 013) กับ sb_struct_sig — ต่างเมื่อไรค่อยดึงใหม่
// มี cache ⇒ คืนทันที (initApp รอ populateSubjectSelector ก่อน finishLoading — ห้ามรอเน็ต; sbRequest ไม่มี timeout)
//   แล้วเช็ค sig เบื้องหลัง: ต่าง ⇒ ดึงใหม่ เก็บ list → เก็บ sig → populateSubjectSelector อีกรอบ
// ไม่มี key (ก่อน apply 013) / Supabase ล้ม / ดึงใหม่ล้ม ⇒ cache เดิม ; เก็บ sig หลังดึงสำเร็จเท่านั้น
window.getAllSubjectsList = async function () {
    const cached = await window.getCacheDB('all_subjects_list_v2');
    if (cached) {
        if (window.USE_SUPABASE_STRUCTURE && !window._subjSigCheck) {
            window._subjSigCheck = window._refreshSubjectsIfSigChanged()
                .finally(function () { window._subjSigCheck = null; });
        }
        return cached;
    }
    const resAllStruct = await window.fetchStructure('');
    if (resAllStruct && resAllStruct.subjects) {
        const allSubjects = window.uniqueSubjectsFrom(resAllStruct.subjects);
        await window.setCacheDB('all_subjects_list_v2', allSubjects);
        return allSubjects;
    }
    return null;
};

window._refreshSubjectsIfSigChanged = async function () {
    try {
        const dv = await window.fetchSupabaseDataVersion();
        const sig = dv && dv.structure;
        if (!sig || sig === await window.getCacheDB('sb_struct_sig')) return false;
        const resAllStruct = await window.fetchStructure('');
        if (!resAllStruct || !resAllStruct.subjects) return false;
        const fresh = window.uniqueSubjectsFrom(resAllStruct.subjects);
        await window.setCacheDB('all_subjects_list_v2', fresh);
        await window.setCacheDB('sb_struct_sig', sig);
        if (window.Swal && Swal.isVisible()) window.fillSubjectPickerList(fresh);
        // re-entry ปลอดภัย: _subjSigCheck ยังไม่ว่าง ⇒ getAllSubjectsList ไม่เริ่มเช็คซ้อน
        await window.populateSubjectSelector(new URLSearchParams(window.location.search).get('subject') || '');
        return true;
    } catch (err) {
        console.warn('[Struct] subjects sig check failed, keeping cache:', err);
        return false;
    }
};

// B4 poll: structure เปลี่ยน (013) ⇒ รีเฟรช list วิชาทั้งหมด + structure ของวิชานี้ แล้ว re-render
// กำลังทำข้อสอบ (isUserBusy) ⇒ ไม่เก็บ sig ปล่อย poll รอบหน้าลองใหม่ ; renderAccordionUI จำหมวดที่ติ๊กไว้เอง
window.syncStructureSig = async function (dv, subjectParam, cacheKey) {
    var sig = dv && dv.structure;
    if (!sig || window.isUserBusy()) return;
    if (sig === await window.getCacheDB('sb_struct_sig')) return;

    var full = await window.fetchStructure('');
    if (!full || !full.subjects) return;
    var scoped = subjectParam ? await window.fetchStructure(subjectParam) : full;
    if (!scoped || !scoped.subjects) return;

    await window.setCacheDB('all_subjects_list_v2', window.uniqueSubjectsFrom(full.subjects));
    var existingCache = await window.getCacheDB(cacheKey);
    if (existingCache) {
        existingCache.structure = scoped;
        await window.setCacheDB(cacheKey, existingCache);
    }
    await window.setCacheDB('sb_struct_sig', sig);

    window.APP.globalStructure = scoped;
    window.renderAccordionUI(scoped);
    window.renderAnnouncementsUI(scoped.announcements || []);
    await window.populateSubjectSelector(subjectParam);
    console.log('[Sync] Structure changed (sig) — subjects/categories/announcements refreshed');
};

// ── ความถี่การเลือกวิชา (ดันวิชาที่ใช้บ่อยขึ้นบนสุด) ──────────────────────────
// นับไว้ใน localStorage แล้วยิง "ยอดสะสม" (absolute ไม่ใช่ delta) ขึ้น cloud ด้วย beacon
// ต้องเป็น beacon เพราะทุกทางที่เลือกวิชาจะ navigate ทันที — setTimeout/fetch ธรรมดาตายไปพร้อมหน้า
window.getSubjectPopularityCounts = function () {
    try { return JSON.parse(localStorage.getItem('mdkku_subject_popularity') || '{}'); }
    catch (e) { return {}; }
};

// ปีตัวเลขขึ้นก่อน (น้อย→มาก) ปีที่ไม่ใช่ตัวเลข (เช่น NL) ไว้ท้ายสุด
window.yearSortKey = function (y) {
    const n = Number(y);
    if (y === '' || y == null) return 0;
    if (String(y) === '123') return Infinity; // KKUDQ (Year = "123") อยู่ท้ายสุด ต่อจาก NL
    return isNaN(n) ? Number.MAX_SAFE_INTEGER : n;
};
window.yearDisplayLabel = function (y) {
    if (String(y) === 'NL') return 'NL & Compre';
    if (String(y) === '123') return 'KKUDQ';
    return `ปี ${y}`;
};

window.sortSubjectsByPopularity = function (list) {
    if (!Array.isArray(list)) return list;
    const counts = window.getSubjectPopularityCounts();
    return list.slice().sort((a, b) => {
        const ca = counts[a.id] || 0;
        const cb = counts[b.id] || 0;
        if (cb !== ca) return cb - ca;                    // ใช้บ่อยสุดขึ้นก่อน
        const ya = window.yearSortKey(a.year), yb = window.yearSortKey(b.year);
        if (ya !== yb) return ya < yb ? -1 : 1;                  // เสมอกัน → ปีน้อยก่อน
        return String(a.id || '').localeCompare(String(b.id || ''));
    });
};

window.trackSubjectSelect = function (subjectId) {
    if (!subjectId) return;
    const counts = window.getSubjectPopularityCounts();
    counts[subjectId] = (counts[subjectId] || 0) + 1;
    try { localStorage.setItem('mdkku_subject_popularity', JSON.stringify(counts)); }
    catch (e) { return; }

    if (!window.EDIT_SESSION || !window.EDIT_SESSION.sessionToken) return;
    const payload = JSON.stringify({
        action: 'syncSubjectPopularity',
        sessionToken: window.EDIT_SESSION.sessionToken,
        subjectId: subjectId,
        count: counts[subjectId]
    });
    try {
        // text/plain เท่านั้น — application/json ทำให้เกิด CORS preflight ที่ GAS ไม่ตอบ
        const blob = new Blob([payload], { type: 'text/plain;charset=utf-8' });
        const sent = navigator.sendBeacon ? navigator.sendBeacon(window.APPSCRIPT_URL, blob) : false;
        if (!sent) {
            fetch(window.APPSCRIPT_URL, {
                method: 'POST', redirect: 'follow', keepalive: true,
                headers: { 'Content-Type': 'text/plain;charset=utf-8' },
                body: payload
            }).catch(function () { /* fire-and-forget */ });
        }
    } catch (e) { /* fire-and-forget */ }
};

window.populateSubjectSelector = async function (subjectParam) {
    let allSubjects = null;
    try {
        allSubjects = await window.getAllSubjectsList();
    } catch (err) {
        console.warn("Failed to fetch all subjects:", err);
    }

    window.APP.allSubjectsList = allSubjects;

    let currentYear = "";
    if (subjectParam && allSubjects) {
        const currentSubj = allSubjects.find(s => String(s.id) === String(subjectParam));
        if (currentSubj && currentSubj.year) {
            currentYear = String(currentSubj.year);
        }
    }

    const $yearSelect = $('#year-select');
    if ($yearSelect.length) {
        $yearSelect.val(currentYear);
    }

    // เรียงตามความถี่ที่ผู้ใช้เลือก — วิชาที่กำลังเรียนอยู่จะลอยขึ้นบนสุดเอง
    if (window.APP.allSubjectsList) {
        window.APP.allSubjectsList = window.sortSubjectsByPopularity(window.APP.allSubjectsList);
    }
    window.filterSubjectOptions(currentYear, subjectParam);
    if ($yearSelect.length) $yearSelect.val(currentYear); // NL option ถูกเติมใน filterSubjectOptions
};

window.filterSubjectOptions = function (selectedYear, activeSubjectId) {
    const $select = $('#subject-select');
    const allSubjects = window.APP.allSubjectsList;

    // ปีที่ไม่ใช่ตัวเลข (NL) ไม่มีใน HTML คงที่ → เติมก่อน KKUDQ (หรือท้ายสุด) ของ #year-select เมื่อมีวิชาปีนั้น
    const $yearSel = $('#year-select');
    if ($yearSel.length && allSubjects && allSubjects.some(s => String(s.year) === 'NL') && !$yearSel.find('option[value="NL"]').length) {
        const $nlOpt = $(`<option value="NL">${window.yearDisplayLabel('NL')}</option>`);
        const $kkudq = $yearSel.find('option[value="123"]');
        if ($kkudq.length) $kkudq.before($nlOpt); else $yearSel.append($nlOpt);
    }

    if ($select.length && allSubjects) {
        $select.empty().append('<option value="">-- แสดงทั้งหมด (All Subjects) --</option>');
        allSubjects.forEach(s => {
            if (selectedYear && String(s.year) !== String(selectedYear)) {
                return;
            }
            const selected = (String(s.id) === String(activeSubjectId)) ? 'selected' : '';
            const yearLabel = s.year ? `[${window.yearDisplayLabel(s.year)}] ` : '';
            $select.append(`<option value="${window.escHtml(s.id)}" ${selected}>${yearLabel}${s.id} - ${s.name}</option>`);
        });
        // อัปเดต badge รีวิวตามวิชาที่เลือก (ครอบทั้ง initial load + เปลี่ยนชั้นปี — change event ไม่ยิงตอน set ด้วยโค้ด)
        if (typeof window.renderSubjectReviewBadge === 'function') window.renderSubjectReviewBadge($select.val());
        if (typeof window.renderLiveCounts === 'function') window.renderLiveCounts(); // ตัวเลขอาจมาก่อนรายชื่อวิชา
    }
};

// Popup กลางจอบังคับเลือกวิชาก่อนโหลดข้อมูล — กันการดึงข้อสอบทุกวิชาโดยไม่ตั้งใจ (ช้ามาก)
window.showSubjectPickerModal = async function () {
    $('#selected-category-status p').text('กรุณาเลือกวิชาที่ต้องการทำข้อสอบ');
    Swal.fire({
        title: 'เลือกวิชาก่อนเริ่ม',
        html: `
            <p style="margin:0 0 10px; font-size:0.9em; color:var(--color-text-muted, #666);">เลือกวิชาที่ต้องการ เพื่อให้โหลดข้อสอบเร็วขึ้น</p>
            <select id="sp-year-filter" class="swal2-select" style="margin:0 0 10px; width:100%;">
                <option value="">-- ทุกชั้นปี --</option>
            </select>
            <div id="sp-subject-list" style="max-height:45vh; overflow-y:auto; text-align:left;">
                <div class="loading-spinner"></div>
            </div>
            <button type="button" id="sp-load-all" style="margin-top:12px; background:none; border:none; color:var(--color-text-muted, #888); text-decoration:underline; cursor:pointer; font-size:0.85em;">โหลดทุกวิชา (ช้า ไม่แนะนำ)</button>
        `,
        showConfirmButton: false,
        allowOutsideClick: false,
        allowEscapeKey: false,
        didOpen: async () => {
            $('#sp-load-all').on('click', function () {
                sessionStorage.setItem('mdkku_load_all', '1');
                Swal.close();
                window.initApp();
            });

            let subjects = null;
            try {
                subjects = await window.getAllSubjectsList();
            } catch (err) {
                console.warn('[SubjectPicker] fetch subjects failed:', err);
            }
            window.fillSubjectPickerList(subjects);
        }
    });
};

// เรียกได้ทั้งตอนเปิด modal และตอน sig check เจอ structure ใหม่ระหว่างที่ modal ยังเปิดอยู่
// ไม่มี #sp-subject-list (modal ปิดแล้ว / เป็น Swal อื่น) ⇒ ไม่ทำอะไร ; จำชั้นปีที่ผู้ใช้เลือกไว้
window.fillSubjectPickerList = function (subjects) {
    const $list = $('#sp-subject-list');
    const $year = $('#sp-year-filter');
    if (!$list.length || !$year.length) return;
    if (!subjects || !subjects.length) {
        $list.html('<p style="text-align:center; color:#c00;">โหลดรายชื่อวิชาไม่สำเร็จ กรุณารีเฟรชหน้าใหม่</p>');
        return;
    }

    // เรียงตามความถี่ที่ผู้ใช้เลือก — วิชาที่ใช้บ่อยขึ้นบนสุด
    subjects = window.sortSubjectsByPopularity(subjects);

    const renderList = (year) => {
        $list.empty();
        subjects.forEach(s => {
            if (year && String(s.year) !== String(year)) return;
            const yearLabel = s.year ? `[${window.yearDisplayLabel(s.year)}] ` : '';
            $list.append(
                $('<button type="button"></button>')
                    .attr('data-subject-id', s.id)
                    .css({
                        display: 'block', width: '100%', textAlign: 'left',
                        margin: '4px 0', padding: '10px 12px',
                        border: '1px solid var(--color-border, #ddd)', borderRadius: '8px',
                        // สีตัวอักษรต้องคู่กับพื้น --color-surface — inherit จาก popup Swal (เทา) อ่านไม่ออกในธีม dark
                        background: 'var(--color-surface, #fff)', color: 'var(--color-text, inherit)',
                        cursor: 'pointer', fontSize: '0.95em'
                    })
                    .text(`${yearLabel}${s.id} - ${s.name}`)
                    .on('click', function () {
                        window.trackSubjectSelect(s.id);
                        window.location.search = '?subject=' + encodeURIComponent(s.id);
                    })
            );
        });
        if (typeof window.renderLiveCounts === 'function') { window.renderLiveCounts(); window.refreshLiveCounts(); }
    };

    const years = [...new Set(subjects.map(s => s.year).filter(Boolean))]
        .sort((a, b) => { const ka = window.yearSortKey(a), kb = window.yearSortKey(b); return ka === kb ? 0 : (ka < kb ? -1 : 1); });
    const keep = String($year.val() || '');
    $year.find('option').not('[value=""]').remove();
    years.forEach(y => $year.append(`<option value="${window.escHtml(y)}">${window.yearDisplayLabel(y)}</option>`));
    const year = years.some(y => String(y) === keep) ? keep : '';
    $year.val(year).off('change').on('change', function () { renderList($(this).val()); });
    renderList(year);
};

window.finishLoading = function () {
    $('#loading-overlay').hide();
};

// checkPendingReports (getPendingReportCount fetch) ถูกแทนที่ด้วย window.renderPendingReportsEntryPoints
// ใน js/pending-reports.js — banner + ปุ่มอ่านจาก window.APP.pendingReportsCache ที่ bulk fetch เติมไว้แล้ว
// (ตัด network call ซ้ำซ้อน + ปิดปัญหา count-drift/timing race กับ setTimeout 4s เดิม)

// =========================================================
// 2. ระบบ INCREMENTAL SYNC (ต้องประกาศก่อนเรียกใช้งาน)
// =========================================================

window._pendingQuestionUpdates = [];
window._syncInterval = null;
window._isSyncing = false;

window.isUserBusy = function () {
    if ($('#report-card').is(':visible')) return true;
    if ($('#vote-category-modal').is(':visible')) return true;
    if ($('#pdf-choice-modal').is(':visible')) return true;
    if ($('#progress-modal-card').is(':visible')) return true;
    if ($('#donate-modal-card').is(':visible')) return true;
    if ($('#donate-key-modal-card').is(':visible')) return true;
    if ($('#auto-grader-modal').is(':visible')) return true;
    if ($('#quiz-edit-modal').is(':visible')) return true;
    if ($('#reviews-drawer').is(':visible')) return true;
    if ($('#submit-review-modal').is(':visible')) return true;
    if ($('.qu-modal').length && typeof Swal !== 'undefined' && Swal.isVisible()) return true;   // กำลังอ่านข้อที่ถูกแก้ — bgToast (Swal.mixin) จะปิด modal

    var currentQ = window.APP.currentQuestions[window.APP.questionIndex];
    if (currentQ && !currentQ.state) return true;

    return false;
};

window.applyPendingUpdates = function () {
    if (window._pendingQuestionUpdates.length === 0) return;

    var updates = window._pendingQuestionUpdates.splice(0);
    var applied = 0;

    updates.forEach(function (newQ) {
        if (!Array.isArray(newQ.category)) {
            newQ.category = newQ.category ? [newQ.category] : [];
        }

        var allIdx = window.APP.allQuestions.findIndex(function (q) {
            return q.questionId === newQ.questionId;
        });

        var isNewGlobally = allIdx === -1;

        if (allIdx !== -1) {
            // อัปเดตข้อมูลเก่า โดยรักษาสถานะคำตอบเดิม
            var preserved = {
                state: window.APP.allQuestions[allIdx].state,
                select: window.APP.allQuestions[allIdx].select,
                attemptCount: window.APP.allQuestions[allIdx].attemptCount,
                failCount: window.APP.allQuestions[allIdx].failCount,
                _originalIndex: window.APP.allQuestions[allIdx]._originalIndex
            };
            window.APP.allQuestions[allIdx] = Object.assign({}, newQ, preserved);
            applied++;
        } else {
            // เพิ่มข้อมูลข้อสอบใหม่ และตั้ง _originalIndex ป้องกันระบบ Sorting พัง
            var newOriginalIndex = window.APP.allQuestions.length;
            window.APP.allQuestions.push(Object.assign({
                state: false, select: '', attemptCount: 0, failCount: 0,
                _originalIndex: newOriginalIndex
            }, newQ));
            applied++;
        }

        // อัปเดต currentQuestions (ชุดข้อสอบที่กำลังทำอยู่) แบบ in-place ตาม questionId เดียวกัน
        // ไม่เรียก updateQuestionSet เพื่อไม่ให้สุ่ม/กรองชุดข้อสอบใหม่ทั้งหมดระหว่างทำข้อสอบอยู่
        var curIdx = window.APP.currentQuestions.findIndex(function (q) {
            return q.questionId === newQ.questionId;
        });
        if (curIdx !== -1) {
            var curPreserved = {
                state: window.APP.currentQuestions[curIdx].state,
                select: window.APP.currentQuestions[curIdx].select,
                attemptCount: window.APP.currentQuestions[curIdx].attemptCount,
                failCount: window.APP.currentQuestions[curIdx].failCount,
                _originalIndex: window.APP.currentQuestions[curIdx]._originalIndex
            };
            window.APP.currentQuestions[curIdx] = Object.assign({}, newQ, curPreserved);
        } else if (isNewGlobally) {
            // ข้อใหม่ทั้งระบบ (ไม่เคยมีมาก่อน) — ต่อท้ายชุดข้อสอบปัจจุบันเฉพาะถ้าตรงกับตัวกรองหมวดที่เลือกอยู่
            var matchesActiveFilter = !window.isMissingImage(newQ);
            if (matchesActiveFilter && window.APP.filterMode === 'category') {
                var selectedCategoryIds = $('input[type="checkbox"][name="category"]:checked').map(function () {
                    return this.value;
                }).get();
                if (selectedCategoryIds.length > 0) {
                    matchesActiveFilter = selectedCategoryIds.some(function (c) { return window.isInCategoryPool(newQ, c); });
                }
            }
            if (matchesActiveFilter) {
                // ใช้สำเนาแยกจาก allQuestions กัน submitQuestion() แก้ currentQuestions แล้วดันไปกระทบ allQuestions โดยไม่ตั้งใจ
                window.APP.currentQuestions.push(Object.assign({}, window.APP.allQuestions[window.APP.allQuestions.length - 1]));
            }
        }
    });

    if (applied > 0) {
        // นับคะแนนใหม่ — เดิม updateQuestionSet() เป็นคนคำนวณส่วนนี้ให้
        window.APP.score = window.APP.currentQuestions.filter(function (q) {
            return q.state && q.select === q.answer;
        }).length;
        $('#score').text(window.APP.score + '/' + window.APP.currentQuestions.length);

        window.bgToast.fire({
            icon: 'info',
            title: 'อัปเดตข้อมูล ' + applied + ' ข้อเรียบร้อย',
            timer: 2000
        });

        // การ์ดกันชุดข้อสอบว่าง (เช่น sync auto-apply ทำงานตอนยังไม่เลือกหมวด/ยังไม่เริ่มทำข้อสอบ)
        if (window.APP.currentQuestions.length > 0) {
            window.APP.current_question = window.APP.currentQuestions[window.APP.questionIndex];
            window.showQuestion(false);
            window.renderIndexPanel();
            window.updateProgressHeader();

            // บันทึกสถานะที่รวมแล้วลง IndexedDB ทันที — เดิม updateQuestionSet() เป็นคนเรียกให้
            // ต้องอยู่ในเงื่อนไขนี้เท่านั้น ไม่งั้นตอน currentQuestions ว่าง (sync มาเจอตอนยังไม่เริ่มทำ)
            // จะเขียนทับ session เดิมที่บันทึกไว้ใน IndexedDB ด้วยชุดว่าง
            window.saveProgressToCache();
        }

        console.log('[Sync] Applied ' + applied + ' updates and preserved active question state');
    }
};

window.startPendingUpdateWatcher = function () {
    setInterval(function () {
        if (!window.isUserBusy() && window._pendingQuestionUpdates.length > 0) {
            console.log('[Sync] User is free, applying ' + window._pendingQuestionUpdates.length + ' pending updates...');
            window.applyPendingUpdates();
        }
    }, 5000);
};

window.runIncrementalSync = async function () {
    if (window._isSyncing) return;
    window._isSyncing = true;

    var urlParams = new URLSearchParams(window.location.search);
    var subjectParam = urlParams.get('subject') || '';
    var verKey = 'ver_' + subjectParam;
    var cacheKey = 'data_' + subjectParam;

    try {
        var changed;
        if (window.USE_SUPABASE_QUESTIONS) {
            // poll ไม่แตะ GAS: data_version (RPC เล็ก) → มีอะไรใหม่ค่อยดึง v_questions_delta
            // หมวด/วิชา/ประกาศ: data_version().structure (013) → syncStructureSig ; ล้ม = ไม่กระทบ delta ข้อสอบ
            var delta = await window.fetchSupabaseQuestionDelta(subjectParam);
            try {
                await window.syncStructureSig(window._lastDataVersion, subjectParam, cacheKey);
            } catch (structErr) {
                console.warn('[Sync] Structure sig refresh failed, retry next poll:', structErr);
            }
            if (!delta) {
                console.log('[Sync] No changes (Supabase cursor match)');
                return;
            }
            await window.mergeChangedQuestionsToCache(delta.changed, subjectParam);
            await window.setCacheDB('sb_cursor_' + subjectParam, delta.cursor);
            await window.setCacheDB(verKey, delta.cursor);   // search.js ใช้ ver_ เป็นกุญแจ cache AI overview

            // ข้อที่ถูกลบ: เอาออกจาก allQuestions (ชุดที่กำลังทำอยู่ไม่แตะ) ; ที่เหลือเข้าคิว pending ตามเดิม
            var deletedIds = new Set(delta.changed.filter(function (q) { return q.deletedAt; }).map(function (q) { return q.questionId; }));
            if (deletedIds.size) {
                window.APP.allQuestions = window.APP.allQuestions.filter(function (q) { return !deletedIds.has(q.questionId); });
                window.searchDictionaryDirty = true;
            }
            changed = delta.changed.filter(function (q) { return !q.deletedAt; });
            if (!changed.length) return;
        } else {
            var resVer = await window.fetchGAS(function () {
                return window.APPSCRIPT_URL + '?action=checkVersion&_=' + Date.now();
            });

            var localVer = await window.getCacheDB(verKey);
            if (localVer === resVer.v) {
                console.log('[Sync] No changes (version match)');
                return;
            }

            var lastSync = await window.getLastSyncTime(subjectParam);
            var res = await window.fetchGAS(function () {
                return window.APPSCRIPT_URL
                    + '?action=getChangedSince'
                    + '&since=' + lastSync
                    + (subjectParam ? '&subject=' + subjectParam : '')
                    + '&_=' + Date.now();
            });

            if (!res.changed || res.changed.length === 0) {
                var structRes = await window.fetchStructure(subjectParam);

                if (structRes && structRes.subjects) {
                    var existingCache = await window.getCacheDB(cacheKey);
                    if (existingCache) {
                        existingCache.structure = structRes;
                        await window.setCacheDB(cacheKey, existingCache);
                        window.APP.globalStructure = structRes;
                        window.renderAccordionUI(window.APP.globalStructure);
                        window.renderAnnouncementsUI(window.APP.globalStructure.announcements || []);
                        console.log('[Sync] Structure & Categories updated successfully');
                    }
                }

                await window.setCacheDB(verKey, resVer.v);
                await window.saveLastSyncTime(subjectParam, res.serverTime || Date.now());
                return;
            }

            await window.mergeChangedQuestionsToCache(res.changed, subjectParam);
            await window.setCacheDB(verKey, resVer.v);
            await window.saveLastSyncTime(subjectParam, res.serverTime || Date.now());
            changed = res.changed;
        }

        console.log('[Sync] Got ' + changed.length + ' changed questions');

        changed.forEach(function (q) {
            if (!window._pendingQuestionUpdates.some(function (pq) { return pq.questionId === q.questionId; })) {
                window._pendingQuestionUpdates.push(q);
            }
        });

        if (!window.isUserBusy()) {
            window.applyPendingUpdates();
        } else {
            console.log('[Sync] User busy, queued ' + changed.length + ' updates');
            window._showPendingBadge(window._pendingQuestionUpdates.length);
        }

    } catch (err) {
        console.warn('[Sync] Incremental sync failed:', err.message);
    } finally {
        window._isSyncing = false;
    }
};

window._showPendingBadge = function (count) {
    var $badge = $('#sync-pending-badge');
    if ($badge.length === 0) {
        $badge = $('<div id="sync-pending-badge"></div>').css({
            position: 'fixed', bottom: '20px', left: '20px',
            background: 'var(--color-primary)', color: 'white',
            padding: '8px 14px', borderRadius: '20px',
            fontSize: '0.9rem', fontWeight: '700',
            zIndex: 500, cursor: 'pointer',
            boxShadow: '0 2px 8px rgba(0,0,0,0.2)',
            fontFamily: 'var(--font-primary)'
        }).on('click', function () {
            // ผู้ใช้กดขอเอง — ไม่เช็ค isUserBusy() (จะบล็อกผิดตอนข้อยังไม่ตอบ) เช็คเฉพาะหน้าต่างแก้ไข/แจ้งปัญหาที่เปิดค้างอยู่
            var isBlocked = $('#quiz-edit-modal').is(':visible') || $('#report-card').is(':visible') || $('#vote-category-modal').is(':visible');
            if (!isBlocked) {
                $badge.html('<i class="fas fa-spinner fa-spin"></i> กำลังดึงข้อมูล...').css('pointer-events', 'none');
                setTimeout(function () {
                    window.applyPendingUpdates();   // คิวว่างก็ไม่เป็นไร (return ทันที)
                    $badge.fadeOut(300, function () { $(this).remove(); });
                    // merge เขียน question_updates_log ไปแล้วตอน sync ⇒ เปิดดูได้เลยว่าข้อไหนถูกแก้
                    if (typeof window.openQuestionUpdatesModal === 'function') window.openQuestionUpdatesModal();
                }, 100);
            } else {
                // แจ้งเตือนผู้ใช้ให้ปิดหน้าต่างย่อย (Modal) ที่ทำงานค้างอยู่ก่อนเพื่อความปลอดภัยของระบบ
                if (typeof window.bgToast !== 'undefined') {
                    window.bgToast.fire({
                        icon: 'warning',
                        title: 'กรุณาปิดหน้าต่างแก้ไข/แจ้งปัญหาที่เปิดค้างอยู่ก่อนอัปเดต'
                    });
                }
            }
        });
        $('body').append($badge);
    }
    $badge.html('<i class="fas fa-sync-alt"></i> มีข้อมูลใหม่ ' + count + ' ข้อ (คลิกอัปเดต)').fadeIn();
};

window._syncInterval = null;
window._idleTimeout = null;
window._currentPollingMode = 'ACTIVE';
window._isUserIdle = false;
window._pollTimer = null;

window.startIncrementalPolling = function () {
    // T2.1: เพิ่ม interval เป็น 5 นาที (active) + random jitter ±30s เพื่อกระจาย herd
    var INTERVALS = {
        ACTIVE: 300000, // 5 minutes
        HIDDEN: 600000  // 10 minutes
    };

    function scheduleNextPoll() {
        clearTimeout(window._pollTimer);
        var base = document.hidden ? INTERVALS.HIDDEN : INTERVALS.ACTIVE;
        var jitter = Math.floor(Math.random() * 60000) - 30000; // ±30000ms
        var delay = Math.max(30000, base + jitter); // ไม่ต่ำกว่า 30s ต่อให้ jitter ดึงต่ำ
        console.log('[Sync] Next poll in ' + Math.round(delay / 1000) + 's (' + (document.hidden ? 'HIDDEN' : 'ACTIVE') + ')');
        window._pollTimer = setTimeout(function () {
            console.log("Auto-checking for data updates...");
            window.runIncrementalSync();
            scheduleNextPoll();
        }, delay);
    }

    // ปรับ schedule ใหม่เมื่อ visibility เปลี่ยน (เพื่อใช้ interval ที่เหมาะสม)
    document.removeEventListener('visibilitychange', scheduleNextPoll);
    // สลับแท็บรัวๆ = checkVersion ทุกครั้ง → throttle sync ตอนกลับมาเป็น ≤1 ครั้ง/นาที
    var lastVisibleSyncAt = 0;
    document.addEventListener('visibilitychange', function () {
        scheduleNextPoll();
        if (!document.hidden && Date.now() - lastVisibleSyncAt > 60000) {
            lastVisibleSyncAt = Date.now();
            window.runIncrementalSync();
        }
    });

    scheduleNextPoll();
    console.log('[Sync] Adaptive incremental polling system active (5 min active / 10 min background, ±30s jitter)');
};


// =========================================================
// 3. ระบบแสดงข้อมูลและวิเคราะห์เฉลย
// =========================================================

window.showSubmission = function (filter = 'all') {
    const $container = $('#submission-cards-container');
    let cardsHtml = '';

    const currentQ = window.APP.currentQuestions[window.APP.questionIndex];
    let topRowQ = null;

    if (currentQ && currentQ.state) {
        topRowQ = currentQ;
    } else if (window.APP.questionIndex > 0) {
        topRowQ = window.APP.currentQuestions[window.APP.questionIndex - 1];
    }

    let answeredQuestions = window.APP.currentQuestions.filter(q => q.state);
    if (filter === 'correct') answeredQuestions = answeredQuestions.filter(q => q.select === q.answer);
    if (filter === 'incorrect') answeredQuestions = answeredQuestions.filter(q => q.select !== q.answer);

    if (answeredQuestions.length === 0 && !topRowQ) {
        $container.html('<p class="small-text" style="grid-column: 1/-1; padding: 40px;">ยังไม่มีข้อมูลการตอบ</p>');
        return;
    }

    const otherQs = answeredQuestions
        .filter(q => !topRowQ || q.questionId !== topRowQ.questionId)
        .reverse();

    const finalDisplayList = topRowQ ? [topRowQ, ...otherQs] : otherQs;

    $('#btn-current-idx').text(window.APP.questionIndex + 1);

    finalDisplayList.forEach(q => {
        const isCorrect = q.select === q.answer;
        const isThisCurrent = q.questionId === window.APP.current_question.questionId;
        const realIdx = window.APP.currentQuestions.findIndex(orig => orig.questionId === q.questionId);

        let categoryLabel = 'ไม่ระบุหัวข้อ';
        if (q.category && window.APP.globalStructure.category) {
            const firstCatId = Array.isArray(q.category) ? q.category[0] : q.category;
            const foundCat = window.APP.globalStructure.category.find(t => t.categoryId == firstCatId);
            if (foundCat) categoryLabel = foundCat.categoryName;
        }

        const renderContent = (val) => {
            if (!val) return '';
            const trimmed = val.trim();
            if (trimmed.startsWith('<svg')) return `<div class="svg-render-area" onclick="viewFullImageSVG(this, event)">${trimmed}</div>`;
            if (window.isUrl(trimmed)) return `<img src="${window.transformUrl(trimmed)}" class="search-card-img" referrerpolicy="no-referrer" onclick="viewFullImage('${window.transformUrl(trimmed)}', event)">`;
            return trimmed;
        };

        let problemMedia = '';
        if (q.img) {
            const imgArray = q.img.split('///').map(url => url.trim()).filter(Boolean);
            if (imgArray.length > 0) {
                problemMedia = `
                    <div class="search-card-images" style="margin: 10px 0;">
                        <div class="search-image-gallery" style="position: relative; display: flex; align-items: center; justify-content: center; background: #f5f5f5; border-radius: 8px; padding: 10px; min-height: 250px;">
                            <img src="${window.transformUrl(imgArray[0])}" class="search-gallery-main-img" referrerpolicy="no-referrer" style="max-width: 100%; max-height: 400px; object-fit: contain; cursor: pointer;" data-img-index="0">
                            ${imgArray.length > 1 ? `
                            <button class="search-gallery-prev" style="position: absolute; left: 5px; background: rgba(0,0,0,0.5); color: white; border: none; padding: 10px 12px; border-radius: 4px; cursor: pointer; z-index: 10;">
                                <i class="fas fa-chevron-left"></i>
                            </button>
                            <button class="search-gallery-next" style="position: absolute; right: 5px; background: rgba(0,0,0,0.5); color: white; border: none; padding: 10px 12px; border-radius: 4px; cursor: pointer; z-index: 10;">
                                <i class="fas fa-chevron-right"></i>
                            </button>
                            <div class="search-gallery-counter" style="position: absolute; bottom: 10px; background: rgba(0,0,0,0.7); color: white; padding: 5px 12px; border-radius: 20px; font-size: 0.9rem; font-weight: bold;">
                                1 / ${imgArray.length}
                            </div>
                            ` : ''}
                        </div>
                    </div>`;

                setTimeout(() => {
                    const $card = $(`.result-card[data-search-idx="${realIdx}"]`);
                    $card.data('imgArray', imgArray);

                    let currentIdx = 0;
                    const $mainImg = $card.find('.search-gallery-main-img');
                    const $counter = $card.find('.search-gallery-counter');
                    const $prevBtn = $card.find('.search-gallery-prev');
                    const $nextBtn = $card.find('.search-gallery-next');

                    $prevBtn.on('click', function (e) {
                        e.preventDefault();
                        e.stopPropagation();
                        currentIdx = (currentIdx - 1 + imgArray.length) % imgArray.length;
                        $mainImg.attr('src', window.transformUrl(imgArray[currentIdx]));
                        $counter.text(`${currentIdx + 1} / ${imgArray.length}`);
                    });

                    $nextBtn.on('click', function (e) {
                        e.preventDefault();
                        e.stopPropagation();
                        currentIdx = (currentIdx + 1) % imgArray.length;
                        $mainImg.attr('src', window.transformUrl(imgArray[currentIdx]));
                        $counter.text(`${currentIdx + 1} / ${imgArray.length}`);
                    });

                    $mainImg.on('click', function (e) {
                        e.preventDefault();
                        e.stopPropagation();
                        window.open(window.transformUrl(imgArray[currentIdx]), '_blank');
                    });
                }, 50);
            }
        }

        const choicesList = q.choices ? q.choices.split('///').map((c, ci) => {
            const trimmed = c.trim();
            const hasPrefix = /^[A-E]\s*[\.\)]/i.test(trimmed);
            const prefix = hasPrefix ? "" : (String.fromCharCode(65 + ci) + ". ");

            if (window.isUrl(trimmed)) {
                return `<li style="display: flex; align-items: center; gap: 4px;"><span>${prefix}</span><img src="${window.transformUrl(trimmed)}" class="search-card-img" referrerpolicy="no-referrer" onclick="viewFullImage('${window.transformUrl(trimmed)}', event)"></li>`;
            }
            if (trimmed.startsWith('<svg')) {
                return `<li style="display: flex; align-items: center; gap: 4px;"><span>${prefix}</span><div class="svg-render-area" onclick="viewFullImageSVG(this, event)">${trimmed}</div></li>`;
            }
            return `<li style="display: flex; align-items: center; gap: 4px;"><span>${prefix}${trimmed}</span></li>`;
        }).join('') : '';
        const isFirstInList = topRowQ && q.questionId === topRowQ.questionId;

        cardsHtml += `
            <div class="result-card ${isCorrect ? 'is-correct' : 'is-incorrect'} ${isFirstInList ? 'current-active' : ''}" data-search-idx="${realIdx}">
                <div class="search-card-header">
                    <span class="search-card-category"><i class="fas fa-folder"></i> ${categoryLabel}</span>
                    <span class="badge ${isCorrect ? 'bg-success' : 'bg-danger'}">ข้อที่ ${realIdx + 1} ${isThisCurrent ? '(ปัจจุบัน)' : ''}</span>
                </div>
                <div class="result-card-body">
                    <div class="search-card-problem">${q.problem.startsWith('<svg') ? '[SVG โจทย์]' : q.problem.replace(/\n/g, '<br>')}</div>
                    ${problemMedia}
                    <ul class="search-card-choices"><b>ตัวเลือก:</b> ${choicesList}</ul>
                    <div class="result-ans-box user-ans"><small>คุณตอบ:</small><br><b>${renderContent(q.select)}</b></div>
                    ${!isCorrect ? `<div class="result-ans-box correct-ans"><small>เฉลยที่ถูก:</small><br><b>${renderContent(q.answer)}</b></div>` : ''}
                </div>
                ${q.explain ? `<div class="search-card-footer">${window.renderExplainHtmlForCard(q.explain)}</div>` : ''}
                <div class="search-card-actions">
                    <button class="btn-search-action btn-search-jump" onclick="event.stopPropagation(); jumpToQuestion(${realIdx})">
                        <i class="fas fa-arrow-right"></i> ไปที่ข้อนี้
                    </button>
                    <button class="btn-search-action btn-search-report" onclick="event.stopPropagation(); window.openReportModal(window.APP.currentQuestions[${realIdx}])">
                        <i class="fas fa-exclamation-triangle"></i> แจ้งปัญหา
                    </button>
                    <button class="btn-search-action btn-search-vote" onclick="event.stopPropagation(); window.openVoteModal(window.APP.currentQuestions[${realIdx}], false)">
                        <i class="fas fa-tags"></i> แยกเลค
                    </button>
                    <button class="btn-search-action btn-search-copy" onclick="event.stopPropagation(); window.copyQuestionPrompt(window.APP.currentQuestions[${realIdx}])" title="คัดลอกโจทย์และตัวเลือกไปถาม AI">
                        <i class="fas fa-copy"></i> คัดลอกคำถาม
                    </button>
                </div>
            </div>`;
    });

    $container.html(cardsHtml);
    setTimeout(window.renderAllMath, 50);
};

window.renderExplainHtmlForCard = function (explainRaw) {
    if (!explainRaw) return '';
    const parsed = window.parseExplain(explainRaw);
    const renderedMd = window.renderMarkdownSafe(parsed.text || '');
    let html = `<b>อธิบาย:</b><br>${renderedMd || 'ไม่มีคำอธิบาย'}`;

    if (parsed.media && parsed.media.length > 0) {
        html += `<div class="explain-media-group" style="display: flex; flex-direction: column; gap: 8px; margin-top: 8px; width: 100%;">`;

        let images = [];
        let pdfs = [];
        let svgs = [];

        parsed.media.forEach(url => {
            const type = window.getMediaType(url);
            if (type === 'pdf') pdfs.push(url);
            else if (type === 'svg') svgs.push(url);
            else images.push(url);
        });

        svgs.forEach(svg => {
            html += `<div class="svg-render-area" onclick="viewFullImageSVG(this, event)" style="cursor: pointer; max-height: 100px; width: auto; background: white; border: 1px solid var(--color-border); border-radius: 4px;">${svg}</div>`;
        });

        if (images.length > 0) {
            html += `<div class="explain-image-gallery">`;
            images.forEach(img => {
                const transformed = window.transformUrl(img);
                html += `<img src="${transformed}" class="explain-img-thumb" referrerpolicy="no-referrer" onclick="viewFullImage('${transformed}', event)">`;
            });
            html += `</div>`;
        }

        pdfs.forEach(pdf => {
            const transformed = window.transformUrl(pdf);
            html += `
                <a href="${transformed}" target="_blank" class="btn btn-outline-primary btn-sm" style="display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-weight: 700; font-size: 0.95rem; padding: 6px 12px; border-radius: 6px; text-decoration: none; border: 1.5px solid var(--color-primary); color: var(--color-primary); background: var(--color-primary-pale); transition: all 0.15s;">
                    <i class="fas fa-file-pdf text-danger" style="font-size: 1.1rem;"></i> เปิดดู PDF แนบ
                </a>
            `;
        });

        html += `</div>`;
    }
    return html;
};


// =========================================================
// 4. ระบบกู้คืนสถานะและความคืบหน้าการทำงาน (Progress Recovery)
// =========================================================

window._syncInBackground = function (subjectParam, localVer, verKey, cacheKey, sessionKey) {
    // bulk VR ยิงหลัง checkVersion เสร็จ (อาจ 16s+ ตอน GAS คิวเต็ม) — ระหว่างรอ showQuestion จาก cache จะยิง per-qid
    // votes+reports ทุกข้อที่เปิด → ซ้ำเติมคิว. ตั้ง flag ไว้ก่อน; fetchAllPendingVotesReports (ด้านล่าง ถูกเรียกเสมอ) reset ใน finally
    if (subjectParam) window._bulkPendingInFlight = true;
    (async function () {
        try {
            if (window.USE_SUPABASE_QUESTIONS) {
                // ไม่แตะ GAS: รีเฟรช structure ของวิชานี้จาก Supabase ทุกครั้งที่เปิดแอป (view เล็ก) — poll ใช้ sig ของ 013 แทน
                // แล้วดึง delta ข้อสอบผ่านเส้นทางเดียวกับ poll ; ล้มที่ไหน = เก็บ cache เดิม poll รอบหน้าลองใหม่
                try {
                    const structRes = await window.fetchStructure(subjectParam);
                    const existingCache = structRes && structRes.subjects ? await window.getCacheDB(cacheKey) : null;
                    if (existingCache) {
                        existingCache.structure = structRes;
                        await window.setCacheDB(cacheKey, existingCache);
                        window.APP.globalStructure = structRes;
                        window.renderAccordionUI(window.APP.globalStructure);
                        window.renderAnnouncementsUI(window.APP.globalStructure.announcements || []);
                        console.log('[SWR] Structure & Categories refreshed in background');
                    }
                } catch (structErr) {
                    console.warn('[SWR] Structure refresh failed, keeping cache:', structErr);
                }
                await window.runIncrementalSync();
            } else {
                const resVer = await window.fetchGAS(() => `${window.APPSCRIPT_URL}?action=checkVersion&_=${Date.now()}`);
                const serverVersion = resVer.v;

                if (localVer !== serverVersion) {
                    console.log('[SWR] Version mismatch, running background incremental sync...');
                    try {
                        const lastSync = await window.getLastSyncTime(subjectParam);
                        const res = await window.fetchGAS(() => `${window.APPSCRIPT_URL}?action=getChangedSince&since=${lastSync}${subjectParam ? '&subject=' + subjectParam : ''}&_=${Date.now()}`);

                        if (res.changed && res.changed.length > 0) {
                            await window.mergeChangedQuestionsToCache(res.changed, subjectParam);
                            const mergedCache = await window.getCacheDB(cacheKey);
                            if (mergedCache) {
                                window.APP.allQuestions = mergedCache.questions.map((q, index) => ({
                                    ...q,
                                    _originalIndex: (q._originalIndex !== undefined) ? q._originalIndex : index,
                                    category: Array.isArray(q.category) ? q.category : (q.category ? [q.category] : [])
                                }));
                                window.searchDictionaryDirty = true;
                            }
                        } else {
                            const structRes = await window.fetchStructure(subjectParam);
                            if (structRes && structRes.subjects) {
                                const existingCache = await window.getCacheDB(cacheKey);
                                if (existingCache) {
                                    existingCache.structure = structRes;
                                    await window.setCacheDB(cacheKey, existingCache);
                                    window.APP.globalStructure = structRes;
                                    window.renderAccordionUI(window.APP.globalStructure);
                                    window.renderAnnouncementsUI(window.APP.globalStructure.announcements || []);
                                    console.log('[SWR] Structure & Categories updated in background');
                                }
                            }
                        }

                        await window.setCacheDB(verKey, serverVersion);
                        await window.saveLastSyncTime(subjectParam, res.serverTime || Date.now());
                    } catch (incErr) {
                        // มี cache อยู่แล้ว → ไม่ full re-download (GAS ล่มตอนคนเยอะ = ทุก client โหลดใหม่ทั้งวิชาซ้ำเติม)
                        // ไม่เขียน verKey → poll รอบถัดไป (runIncrementalSync) ลองใหม่เอง
                        console.warn('[SWR] Background incremental sync failed, keeping cache (next poll retries):', incErr);
                    }
                } else {
                    console.log('[SWR] Cache up to date (version match)');
                }
            }
        } catch (err) {
            console.warn('[SWR] Background version check/sync failed (offline or GAS cold-start error):', err);
        }

        // T1.1: Bulk Pending Votes/Reports (fire-and-forget)
        if (subjectParam) {
            window.fetchAllPendingVotesReports(subjectParam).then(function () {
                var curQ = window.APP.current_question;
                if (curQ && curQ.questionId) {
                    if (!window._bulkPendingLoaded) {
                        window.fetchPendingVotes(curQ.questionId);
                        window.fetchPendingReports(curQ.questionId);
                    }
                    if (window.APP.pendingVotesCache[curQ.questionId]) {
                        window.renderVoteNotificationUI(curQ.questionId, window.APP.pendingVotesCache[curQ.questionId]);
                    }
                    if (window.APP.pendingReportsCache[curQ.questionId]) {
                        window.renderReportNotificationUI(curQ.questionId, window.APP.pendingReportsCache[curQ.questionId]);
                    }
                }
                // อัปเดต banner + ปุ่ม "ข้อที่รอตรวจสอบ" จาก cache ที่เพิ่งเติม (แทน checkPendingReports/getPendingReportCount เดิม)
                if (typeof window.renderPendingReportsEntryPoints === 'function') window.renderPendingReportsEntryPoints();
            }).catch(function (err) {
                console.warn('[Bulk VR] background fetch failed:', err);
            });
        }

        // Start watchers & polling
        window.startPendingUpdateWatcher();
        window.startIncrementalPolling();
    })();
};

// ซิงค์กับคลาวด์แบบสั่งเอง (ปุ่ม FAB / ปุ่มในโมดัลบันทึก) — ดึงข้อสอบล่าสุด + เทียบความคืบหน้า cloud↔local
window.manualCloudSync = async function () {
    if (!window.EDIT_SESSION || !window.EDIT_SESSION.isLoggedIn) {
        window.showGoogleSignInModal('เข้าสู่ระบบด้วยบัญชี KKU เพื่อซิงค์ข้ามอุปกรณ์');
        return;
    }
    // ปิดหน้าต่างบันทึก/โหลด ถ้าเปิดอยู่ — กันโมดัลซ้อน + ข้อมูล export ค้างเก่าหลัง restore
    if ($('#progress-modal-card').is(':visible')) $('#progress-modal-card').fadeOut(150);
    var $btns = $('#btn-quick-refresh, #btn-sync-cloud');
    $btns.prop('disabled', true);
    $btns.find('i').addClass('fa-spin');
    try {
        await window.runIncrementalSync();
        var subjectParam = new URLSearchParams(window.location.search).get('subject') || 'default';
        var sessionKey = 'session_state_' + subjectParam;
        var status = await window.checkCloudProgress(subjectParam, sessionKey, { forcePrompt: true });
        if (status === 'restored') {
            var restored = await window.loadProgressFromCache();
            if (restored) {
                window.showQuestion(false);
                window.updateProgressHeader();
                window.showSubmission($('#submission-filter').val());
                window.bgToast.fire({ icon: 'success', title: 'โหลดความคืบหน้าจากคลาวด์แล้ว' });
            } else {
                // ดึง state จากคลาวด์มาแล้ว แต่โหลดเข้าหน้าจอไม่ขึ้น → อย่าโชว์ "สำเร็จ" ให้เข้าใจผิด
                window.bgToast.fire({ icon: 'warning', title: 'ดึงข้อมูลจากคลาวด์ได้ แต่โหลดเข้าหน้าจอไม่สำเร็จ กรุณารีเฟรชหน้า' });
            }
        } else if (status === 'kept-local') {
            window.bgToast.fire({ icon: 'success', title: 'อัปเดตข้อมูลเครื่องนี้ขึ้นคลาวด์แล้ว' });
        } else if (status === 'no-cloud') {
            window.bgToast.fire({ icon: 'info', title: 'ไม่พบข้อมูลบนคลาวด์' });
        } else if (status === 'no-session') {
            window.showGoogleSignInModal('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
        } else if (status === 'network-error') {
            window.bgToast.fire({ icon: 'error', title: 'เชื่อมต่อคลาวด์ไม่สำเร็จ กรุณาลองใหม่' });
        }
    } catch (err) {
        console.warn('[sync] manual sync failed:', err);
        window.bgToast.fire({ icon: 'error', title: 'ซิงค์ไม่สำเร็จ ลองใหม่อีกครั้ง' });
    } finally {
        $btns.prop('disabled', false);
        $btns.find('i').removeClass('fa-spin');
    }
};

window.checkAndPromptRestoreProgress = function (sessionKey) {
    // sync.js onSyncSessionReady รอ promise นี้ก่อนเทียบ cloud — กัน Swal ซ้อนกับ prompt กู้คืนตอนเปิดหน้า
    window._initRestorePromise = (async function () {
    // reload จากการอัปเดตเวอร์ชันแอป (version.js doReload) → กู้คืนเงียบๆ ไม่ต้องถาม
    // กันชุดข้อสอบรีเซ็ตเพราะผู้ใช้เผลอกด "เริ่มใหม่ทั้งหมด" หลังอัปเดต
    let resumeAfterUpdate = false;
    try {
        resumeAfterUpdate = sessionStorage.getItem('mdkku_resume_after_update') === '1';
        if (resumeAfterUpdate) sessionStorage.removeItem('mdkku_resume_after_update');
    } catch (e) { }
    if (resumeAfterUpdate) {
        const restored = await window.loadProgressFromCache();
        if (restored) {
            window.showQuestion();
            window.updateProgressHeader();
            window.showSubmission($('#submission-filter').val());
            window.bgToast.fire({ icon: 'success', title: 'อัปเดตเวอร์ชันสำเร็จ ทำต่อจากเดิมได้เลย' });
            return;
        }
        // กู้คืนไม่ได้ (เช่นไม่มี session) → ตกลงไปใช้ flow ปกติด้านล่าง
    }
    // Cross-device: เช็ค cloud ก่อน (no-op ถ้าไม่ได้ล็อกอิน) — ถ้า cloud ใหม่กว่าและผู้ใช้ยืนยัน
    // sync.js จะเขียน state ลง IndexedDB แล้วเราโหลดต่อเลยโดยไม่ถามซ้ำ
    // (sync.js เช็คธงเริ่มใหม่เอง — มีธงแล้วข้ามการเทียบ อัปโหลดทับได้เลย)
    if (typeof window.syncCompareNow === 'function') {
        const cloudRestored = await window.syncCompareNow({});
        if (cloudRestored === 'restored' && window.APP.currentQuestions.length > 0) return;
    }
    const savedState = await window.getCacheDB(sessionKey);
    if (savedState && savedState.currentQuestionsState && savedState.currentQuestionsState.length > 0) {
        $('#loading-overlay').hide();
        const result = await Swal.fire({
            title: 'พบข้อมูลการทำค้างไว้',
            text: `คุณต้องการทำต่อจากข้อที่ ${savedState.questionIndex + 1} หรือไม่?`,
            icon: 'question',
            showCancelButton: true,
            confirmButtonText: 'ทำต่อจากเดิม',
            cancelButtonText: 'เริ่มใหม่ทั้งหมด',
            confirmButtonColor: '#1a73e8',
            cancelButtonColor: '#d33',
            allowOutsideClick: false
        });

        // ปุ่ม "เริ่มใหม่ทั้งหมด" เท่านั้นที่ล้าง — Swal อื่นเปิดแทรก (เช่นถามรหัสนักศึกษา) ทำให้ prompt นี้ปิดแบบไม่มี dismiss → ทำต่อจากเดิม
        if (result.isConfirmed || result.dismiss !== Swal.DismissReason.cancel) {
            const success = await window.loadProgressFromCache();
            if (success) {
                window.showQuestion();
                window.updateProgressHeader();
                window.showSubmission($('#submission-filter').val());
                window.bgToast.fire({ icon: 'success', title: 'โหลดข้อมูลเดิมสำเร็จ' });
            }
        } else {
            if (typeof window.markProgressOverwrite === 'function') {
                window.markProgressOverwrite(new URLSearchParams(window.location.search).get('subject') || 'default');
            }
            const db = await window.openDB();
            const transaction = db.transaction("quiz_cache", "readwrite");
            transaction.objectStore("quiz_cache").delete(sessionKey);
            window.updateQuestionSet(true);
        }
    } else {
        window.updateQuestionSet(true);
    }
    })();
    return window._initRestorePromise;
};

window.initApp = async function () {
    const urlParams = new URLSearchParams(window.location.search);
    const subjectParam = urlParams.get('subject') || '';
    const cacheKey = `data_${subjectParam}`;
    const verKey = `ver_${subjectParam}`;
    const sessionKey = `session_state_${subjectParam || 'default'}`;

    // ไม่มี subject filter → บังคับเลือกวิชาผ่าน popup ก่อน (ข้าม data fetch ทั้งหมด)
    // ยกเว้นผู้ใช้กด "โหลดทุกวิชา" เอง (flag ต่อ tab ผ่าน sessionStorage)
    if (!subjectParam && sessionStorage.getItem('mdkku_load_all') !== '1') {
        window.showSubjectPickerModal();
        return;
    }

    if (window.currentZoom > window.minZoom) {
        window.currentZoom += window.zoomStep;
        window.applyZoom();
    }

    // 1. ตรวจค้นโครงสร้างและโจทย์วิชาจาก Cache ท้องถิ่น (IndexedDB)
    const localData = await window.getCacheDB(cacheKey);
    const localVer = await window.getCacheDB(verKey);

    // =============================
    // STALE-WHILE-REVALIDATE: มี Cache → แสดงทันที แล้วซิงค์เบื้องหลัง
    // =============================
    if (localData) {
        // แสดง UI จาก cache ทันที โดยไม่รอ GAS checkVersion
        window.APP.globalStructure = localData.structure;
        window.APP.allQuestions = localData.questions.map((q, index) => ({
            ...q,
            _originalIndex: (q._originalIndex !== undefined) ? q._originalIndex : index,
            category: Array.isArray(q.category) ? q.category : (q.category ? [q.category] : [])
        }));
        window.renderAccordionUI(window.APP.globalStructure);
        window.renderAnnouncementsUI(window.APP.globalStructure.announcements || []);
        window.renderAttributeFilterUI();
        window.searchDictionaryDirty = true;
        window.updateSubjectUI(subjectParam);

        await window.populateSubjectSelector(subjectParam);

        // กู้คืนความคืบหน้าหรือสร้างชุดใหม่ → แสดงข้อสอบทันที
        await window.checkAndPromptRestoreProgress(sessionKey);

        // ปิด loading overlay ทันที (GAS ยังไม่ได้ถูกเรียก)
        window.finishLoading();

        // ซิงค์เบื้องหลัง (fire-and-forget) — ไม่บล็อก UI
        window._syncInBackground(subjectParam, localVer, verKey, cacheKey, sessionKey);

        return; // ออกจาก initApp ทันที — ผู้ใช้ใช้แอปได้แล้ว
    }

    // =============================
    // FIRST RUN (no cache) → blocking fetch
    // =============================
    $('#loading-overlay').css('display', 'flex');
    let loadedSuccessfully = false;
    let subjectSelectorPopulated = false;

    try {
        // 2. ไม่รอ/ไม่ยิง GAS checkVersion ก่อนโหลด (GAS ช้า = หน้าโหลดค้าง) — ไม่เก็บ ver_ ไว้
        //    poll รอบถัดไป (runIncrementalSync) reconcile เอง: Supabase ผ่าน sb_cursor_, GAS ผ่าน getChangedSince

        if (!localData) {
            // ─── T3.6: First Run — ดึง Structure (scoped + full สำหรับ Dropdown) พร้อมกัน แล้วค่อยดึงข้อสอบ ───
            // Supabase ต้องรู้ก่อนว่าวิชานี้มีหมวดอะไรบ้างถึงจะกรองได้ → structure ต้องมาก่อน questions
            // (เดิมยิงคู่กันแบบ parallel — เสีย 1 round trip เฉพาะรอบแรกที่ยังไม่มี cache)
            const structFetchPromises = [
                window.fetchStructure(subjectParam)
            ];
            // ดึง Structure ทั้งหมด (ไม่ filter) พร้อมกันเพื่อ populate dropdown — เฉพาะเมื่อมี subject filter
            if (subjectParam) {
                structFetchPromises.push(
                    window.fetchStructure('')
                );
            }
            const structResults = await Promise.all(structFetchPromises);
            const resStruct = structResults[0];
            const resAllStruct = structResults[1]; // undefined เมื่อ subjectParam ว่าง (scoped = full ในกรณีนั้น)
            const resQues = await window.fetchQuestionsForSubject(subjectParam, resStruct);

            const newData = {
                structure: resStruct,
                questions: resQues.map((q, index) => ({
                    ...q,
                    _originalIndex: index,
                    category: Array.isArray(q.category) ? q.category : (q.category ? [q.category] : [])
                }))
            };

            await window.setCacheDB(cacheKey, newData);
            await window.saveLastSyncTime(subjectParam, Date.now());

            // T3.6: แคช subjects list ล่วงหน้า ป้องกัน getStructure ซ้ำใน populateSubjectSelector
            const subjectsSource = resAllStruct || resStruct;
            if (subjectsSource && subjectsSource.subjects) {
                const uniqueSubjs = [];
                const seen = new Set();
                subjectsSource.subjects.forEach(s => {
                    if (s.subjectId && !seen.has(s.subjectId)) {
                        seen.add(s.subjectId);
                        uniqueSubjs.push({ id: s.subjectId, name: s.subjectName, year: s.year });
                    }
                });
                await window.setCacheDB('all_subjects_list_v2', uniqueSubjs);
            }

            window.APP.globalStructure = newData.structure;
            window.APP.allQuestions = newData.questions;
            window.renderAccordionUI(window.APP.globalStructure);
            window.renderAnnouncementsUI(window.APP.globalStructure.announcements || []);
            window.renderAttributeFilterUI(); // สร้างชุดตัวกรองละเอียดแบบไดนามิกสำหรับการรันครั้งแรก
            window.searchDictionaryDirty = true; // T3.2: Lazy build
            loadedSuccessfully = true;
        }
    } catch (err) {
        console.error("Init Error:", err);
    } finally {
        // โหลดรายชื่อวิชาทั้งหมดใส่ Dropdown (เฉพาะกรณีที่ยังไม่ได้โหลดไว้ก่อนหน้า)
        if (!subjectSelectorPopulated) {
            await window.populateSubjectSelector(subjectParam);
        }

        if (loadedSuccessfully) {
            await window.checkAndPromptRestoreProgress(sessionKey);
        }

        // T1.1: ดาวน์โหลด Pending Votes/Reports แบบ Bulk ครั้งเดียวต่อ Session (fire-and-forget)
        // ไม่รอ await — ไม่บล็อก first render; เมื่อเสร็จจะ re-render badge ข้อปัจจุบัน
        if (loadedSuccessfully && subjectParam) {
            window.fetchAllPendingVotesReports(subjectParam).then(function () {
                var curQ = window.APP.current_question;
                if (curQ && curQ.questionId) {
                    if (!window._bulkPendingLoaded) {
                        // bulk ล้มเหลว/ไม่สำเร็จ (early-return หรือ catch ข้างใน) → fallback per-qid สำหรับข้อที่กำลังแสดงอยู่ ไม่งั้น badge หาย
                        window.fetchPendingVotes(curQ.questionId);
                        window.fetchPendingReports(curQ.questionId);
                    }
                    if (window.APP.pendingVotesCache[curQ.questionId]) {
                        window.renderVoteNotificationUI(curQ.questionId, window.APP.pendingVotesCache[curQ.questionId]);
                    }
                    if (window.APP.pendingReportsCache[curQ.questionId]) {
                        window.renderReportNotificationUI(curQ.questionId, window.APP.pendingReportsCache[curQ.questionId]);
                    }
                }
                // อัปเดต banner + ปุ่ม "ข้อที่รอตรวจสอบ" จาก cache ที่เพิ่งเติม (แทน checkPendingReports/getPendingReportCount เดิม)
                if (typeof window.renderPendingReportsEntryPoints === 'function') window.renderPendingReportsEntryPoints();
            }).catch(function (err) {
                console.warn('[Bulk VR] startup fetch failed:', err);
            });
        }

        // บูตระบบ Incremental Sync ทำงานในฝั่งผู้ใช้งาน (มีตัวรับส่งที่พร้อม 100%)
        window.startPendingUpdateWatcher();   // ตัวคอยตรวจสิทธิ์ว่างทุกๆ 5 วินาที
        window.startIncrementalPolling();      // บูตลูปตรวจสอบเซิร์ฟเวอร์ทุกๆ 5 นาที (active) / 10 นาที (background)

        window.finishLoading();
    }
};

window.forceSyncDatabase = async function () {
    const urlParams = new URLSearchParams(window.location.search);
    const subjectParam = urlParams.get('subject') || '';
    const cacheKey = `data_${subjectParam}`;
    const verKey = `ver_${subjectParam}`;
    const syncTimeKey = `last_sync_${subjectParam}`;

    const { isConfirmed } = await Swal.fire({
        title: 'ดึงข้อมูลใหม่ล่าสุดจากเซิร์ฟเวอร์?',
        text: 'ระบบจะทำการเคลียร์ข้อมูล Cache เก่าในเครื่องทั้งหมด และดึงข้อสอบล่าสุดโดยติดต่อตรงกับทาง Google Sheets',
        icon: 'question',
        showCancelButton: true,
        confirmButtonText: 'ตกลง, ดึงข้อมูลใหม่',
        cancelButtonText: 'ยกเลิก',
        confirmButtonColor: '#0d6efd'
    });

    if (!isConfirmed) return;

    $('#loading-overlay').fadeIn(150).css('display', 'flex').find('h5').text('กำลังล้าง Cache และดาวน์โหลดข้อสอบล่าสุด...');

    try {
        const db = await window.openDB();
        const transaction = db.transaction("quiz_cache", "readwrite");
        const store = transaction.objectStore("quiz_cache");
        
        // ล้างข้อมูล cache รายวิชา, ข้อมูลการ sync และ dropdown ทั้งหมด
        await store.delete(cacheKey);
        await store.delete(verKey);
        await store.delete(syncTimeKey);
        await store.delete('all_subjects_list_v2');

        Swal.fire({
            icon: 'success',
            title: 'ล้าง Cache สำเร็จ',
            text: 'ระบบกำลังเริ่มโหลดโครงสร้างและชุดข้อสอบล่าสุดใหม่...',
            timer: 1500,
            showConfirmButton: false
        }).then(() => {
            location.reload();
        });
    } catch (e) {
        Swal.fire('ข้อผิดพลาด', 'ไม่สามารถล้าง Cache ได้: ' + e.message, 'error');
        $('#loading-overlay').hide();
    }
};

// สั่งรันคำสั่งเมื่อ DOM พร้อมทำงานสมบูรณ์
$(function () {
    window.initApp();

    $(document).on('change', '#year-select', function () {
        const selectedYear = $(this).val();
        const activeSubjectId = $('#subject-select').val();
        window.filterSubjectOptions(selectedYear, activeSubjectId);
    });

    $(document).on('change', '#subject-select', function () {
        const selectedSubj = $(this).val();
        if (selectedSubj) {
            sessionStorage.removeItem('mdkku_load_all');
            window.trackSubjectSelect(selectedSubj);
            window.location.search = '?subject=' + encodeURIComponent(selectedSubj);
        } else {
            // เลือก "แสดงทั้งหมด" จาก dropdown = ตั้งใจโหลดทุกวิชา — ตั้ง flag กัน popup เด้งซ้ำ
            sessionStorage.setItem('mdkku_load_all', '1');
            window.location.search = '';
        }
    });

    $(document).on('click', '#btn-force-sync', function () {
        window.forceSyncDatabase();
    });
});

(function () {
    var deferredInstallPrompt = null;

    window.addEventListener('beforeinstallprompt', function (e) {
        e.preventDefault();
        deferredInstallPrompt = e;
        var $banner = $('#pwa-install-banner');
        $banner.css('display', 'flex').hide().fadeIn(400);
        setTimeout(function () { $banner.fadeOut(600); }, 8000);
    });

    $(document).on('click', '#pwa-install-btn', function () {
        if (!deferredInstallPrompt) return;
        deferredInstallPrompt.prompt();
        deferredInstallPrompt.userChoice.then(function (choice) {
            if (typeof gtag === 'function') {
                gtag('event', 'pwa_install', { outcome: choice.outcome });
            }
            deferredInstallPrompt = null;
            $('#pwa-install-banner').fadeOut(300);
        });
    });

    $(document).on('click', '#pwa-install-dismiss', function () {
        $('#pwa-install-banner').fadeOut(300);
    });

    window.addEventListener('appinstalled', function () {
        if (typeof gtag === 'function') {
            gtag('event', 'pwa_installed');
        }
        $('#pwa-install-banner').fadeOut(300);
    });

    // iOS/iPadOS: beforeinstallprompt not supported — show manual hint instead
    // iPadOS 13+ reports UA as Macintosh, so also check Mac + touch
    var isIOSLike = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
                    (/Mac/i.test(navigator.userAgent) && 'ontouchend' in document);
    if (isIOSLike && !navigator.standalone) {
        var $iosHint = $('#pwa-ios-hint');
        if (window.self !== window.top) {
            // Inside iframe (Google Sites) — user must open quiz directly to install
            $('#pwa-ios-share-text').hide();
            $('#pwa-ios-open-link').show();
        }
        $iosHint.css('display', 'flex');
        setTimeout(function () { $iosHint.fadeOut(600); }, 8000);
    }
}());