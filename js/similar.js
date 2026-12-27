// REFACTOR/js/similar.js — Similar Questions v1: client-side similarity engine
// สองผู้ใช้ engine เดียวกัน: (1) แผงข้อสอบคล้ายกันใต้คำถาม (โชว์หลังตอบแล้วเท่านั้น — spoiler guard)
// (2) รายงานข้อออกบ่อยราย category (union-find clustering + copy เป็น Markdown)
// Client-side ล้วน ไม่แตะ backend — token-equality เหมือน relationsTokenize ฝั่ง GAS

// ── I. Engine ──────────────────────────────────────────────

// cache ต่อวิชา: invalidate เมื่อ window.APP.allQuestions ถูกแทนที่ (เปลี่ยนวิชา/sync ใหม่)
window._similarState = { source: null, count: 0, sets: [], byQid: {}, postings: null, idxByQid: null, hyByQid: {}, hySet: null };

window.similarTokenize = function (q) {
    // ตัดเลขข้อนำหน้า (เช่น "12.") และ annotation [⚠️…] ของแอดมินออกก่อน — กัน false-positive
    const problem = String(q.problem || '').replace(/^\s*\d+[.)]\s*/, '');
    const text = (problem + ' ' + (q.choices || '')).replace(/\[⚠️?.*?\]/g, ' ').toLowerCase();
    const set = new Set();
    text.split(/[^a-z0-9ก-๙]+/).forEach(t => { if (t.length >= 2) set.add(t); });
    return set;
};

window.buildSimilarIndex = function () {
    const qs = window.APP.allQuestions || [];
    const st = window._similarState;
    if (st.source === qs && st.count === qs.length) return st;

    const rawSets = qs.map(q => window.similarTokenize(q));
    const df = {};
    rawSets.forEach(set => set.forEach(t => { df[t] = (df[t] || 0) + 1; }));
    // token ที่โผล่เกิน SIMILAR_STOPWORD_RATIO ของวิชา = stopword; ขั้นต่ำ 2 กันวิชาเล็กๆ ที่ 20% < 2
    // (token ร่วมมี df >= 2 เสมอ — cutoff ต่ำกว่า 2 จะฆ่าทุก match)
    const cutoff = Math.max(2, qs.length * window.SIMILAR_STOPWORD_RATIO);
    st.sets = rawSets.map(set => {
        const s = new Set();
        set.forEach(t => { if (df[t] <= cutoff) s.add(t); });
        return s;
    });
    // posting lists: token → [index ของข้อที่มี token นั้น] (null-proto กัน token อย่าง constructor/__proto__)
    const postings = Object.create(null);
    st.sets.forEach((s, i) => s.forEach(t => { (postings[t] || (postings[t] = [])).push(i); }));
    st.postings = postings;
    const idxByQid = Object.create(null);
    qs.forEach((x, i) => { if (!(x.questionId in idxByQid)) idxByQid[x.questionId] = i; });
    st.idxByQid = idxByQid;
    st.source = qs;
    st.count = qs.length;
    st.byQid = {};
    st.hyByQid = {};
    st.hySet = null;
    return st;
};

window.similarSharedCount = function (a, b) {
    const small = a.size < b.size ? a : b;
    const big = small === a ? b : a;
    let shared = 0;
    small.forEach(t => { if (big.has(t)) shared++; });
    return shared;
};

// คืน [{q, score}] เรียง score มาก→น้อย, ไม่จำกัดจำนวน
// threshold คู่: shared >= SIMILAR_MIN_SHARED และ overlap coefficient >= SIMILAR_MIN_OVERLAP
// (absolute อย่างเดียวไม่ scale — ข้อยาวๆ ในวิชาใหญ่ match กันเองเป็นร้อยด้วยคำทั่วไป)
// คำนวณผ่าน posting lists (inverted index) — นับ token ร่วมเฉพาะข้อที่แชร์ token จริง
// รวมข้อซ้ำเป๊ะด้วย (นั่นแหละประเด็น — ข้อเดิมออกซ้ำคนละปีต้องขึ้นบนสุด), memoize ต่อ questionId
window.getSimilarQuestions = function (q) {
    const st = window.buildSimilarIndex();
    const qs = window.APP.allQuestions || [];
    const qid = q.questionId;
    if (st.byQid[qid]) return st.byQid[qid];

    const myIdx = st.idxByQid[qid];
    if (myIdx === undefined) return [];
    const mySet = st.sets[myIdx];
    // นับ token ร่วมผ่าน posting lists (แทนการวนทุกข้อ) — counts[i] == similarSharedCount(mySet, sets[i])
    const counts = new Map();
    mySet.forEach(t => {
        const p = st.postings[t];
        if (!p) return;
        for (let k = 0; k < p.length; k++) {
            const i = p[k];
            if (i !== myIdx) counts.set(i, (counts.get(i) || 0) + 1);
        }
    });
    // เรียง index จากน้อยไปมากก่อน sort ตาม score (stable) — tie order เท่า brute-force เดิม
    const idxs = Array.from(counts.keys()).sort((a, b) => a - b);
    const results = [];
    for (let k = 0; k < idxs.length; k++) {
        const i = idxs[k];
        const shared = counts.get(i);
        const minSize = Math.min(mySet.size, st.sets[i].size);
        if (shared >= window.SIMILAR_MIN_SHARED && shared / minSize >= window.SIMILAR_MIN_OVERLAP) {
            results.push({ q: qs[i], score: shared });
        }
    }
    results.sort((a, b) => b.score - a.score);
    st.byQid[qid] = results;
    return results;
};

// SSOT "ข้อออกบ่อย": ปีอื่นที่มีข้อคล้ายกัน (filter เดียวกับแผงข้อสอบคล้ายกัน)
// คืน {years: [เลขปีเรียงน้อย→มาก รวมปีตัวเอง], count: years.length, twins: [{q, score}] ของปีอื่นเท่านั้น}
window.getHighYieldInfo = function (q) {
    const st = window.buildSimilarIndex();
    const qid = q.questionId;
    if (st.hyByQid[qid]) return st.hyByQid[qid];
    const empty = { years: [], count: 0, twins: [] };
    if (st.idxByQid[qid] === undefined) return empty;
    const myYear = window.similarYearOf(q);
    if (myYear === 'N/A') return (st.hyByQid[qid] = empty);
    const twins = window.getSimilarQuestions(q).filter(s => {
        const y = window.similarYearOf(s.q);
        return y !== 'N/A' && y !== myYear;
    });
    const years = [...new Set([myYear, ...twins.map(s => window.similarYearOf(s.q))]
        .map(y => parseInt(y, 10)).filter(Number.isFinite))].sort((a, b) => a - b);
    return (st.hyByQid[qid] = { years, count: years.length, twins });
};

// Set ของ questionId ที่ข้อออกซ้ำ >= 2 ปี (ปีตัวเองนับด้วย)
window.computeAllHighYield = function () {
    const st = window.buildSimilarIndex();
    if (st.hySet) return st.hySet;
    const qs = window.APP.allQuestions || [];
    const set = new Set();
    qs.forEach(q => { if (window.getHighYieldInfo(q).count >= 2) set.add(q.questionId); });
    st.hySet = set;
    return set;
};

// async เป็นก้อน (กัน UI ค้างในวิชาใหญ่); ถ้า allQuestions ถูกแทนที่กลางทาง → คืนผล sync ใหม่
window.computeAllHighYieldAsync = function (batch) {
    const st = window.buildSimilarIndex();
    const qs = window.APP.allQuestions || [];
    if (st.hySet || qs.length <= 1500) return Promise.resolve(window.computeAllHighYield());
    const size = batch || 200;
    const set = new Set();
    return new Promise(resolve => {
        let i = 0;
        const step = () => {
            if (window.APP.allQuestions !== st.source) return resolve(window.computeAllHighYield());
            const end = Math.min(i + size, qs.length);
            for (; i < end; i++) {
                if (window.getHighYieldInfo(qs[i]).count >= 2) set.add(qs[i].questionId);
            }
            if (i < qs.length) return setTimeout(step, 0);
            st.hySet = set;
            resolve(set);
        };
        setTimeout(step, 0);
    });
};

// ── II. Helpers ────────────────────────────────────────────

window.similarSnippet = function (text, maxLen) {
    let s = String(text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (s.length > maxLen) s = s.slice(0, maxLen) + '…';
    return s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
};

window.similarYearChip = function (q) {
    const meta = typeof window.parseQuestionMetadata === 'function'
        ? window.parseQuestionMetadata(q) : { year: 'N/A', examGroup: 'N/A' };
    if (meta.year === 'N/A') return '';
    const group = meta.examGroup !== 'N/A' ? ' ' + meta.examGroup : '';
    return `<span class="similar-year-chip">ปี ${meta.year}${group}</span>`;
};

window.similarYearOf = function (q) {
    return typeof window.parseQuestionMetadata === 'function'
        ? window.parseQuestionMetadata(q).year : 'N/A';
};

// ── III-a. Header stamp "ออกซ้ำ N ปี" (ปลอดภัยก่อนตอบ: ไม่เปิดเผยเฉลย) ──────
window.renderHighYieldStamp = function () {
    const $s = $('#similar-hy-stamp');
    const q = window.APP.current_question;
    if (!q || q.questionId === undefined || !window.APP.allQuestions || !window.APP.allQuestions.length) {
        $s.hide();
        return;
    }
    const hy = window.getHighYieldInfo(q);
    if (hy.count < 2) { $s.hide(); return; }
    const shown = hy.years.length > 4 ? hy.years.slice(-4) : hy.years;
    const extra = hy.years.length - shown.length;
    $s.empty().append('<i class="fas fa-fire"></i> ', document.createTextNode('ออกซ้ำ ' + hy.count + ' ปี (' + shown.join(', ') + ')' + (extra > 0 ? ' +' + extra : '')))
        .removeClass('hy-tier1 hy-tier2')
        .addClass(hy.count >= 3 ? 'hy-tier2' : 'hy-tier1')
        .show();
};

window.onHighYieldStampActivate = function () {
    const q = window.APP.current_question;
    if (!q) return;
    if (q.state || window.APP.isShowingAllAnswers) {
        const el = document.getElementById('similar-panel');
        if (!el || el.style.display === 'none') return;
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.remove('hy-flash');
        void el.offsetWidth;
        el.classList.add('hy-flash');
        setTimeout(() => el.classList.remove('hy-flash'), 1200);
    } else {
        window.bgToast.fire({ icon: 'info', title: 'ตอบข้อนี้ก่อนเพื่อทำข้อแฝด' });
    }
};

// ── III. Surface 1: แผงข้อสอบคล้ายกันใต้คำถาม ─────────────────

window.renderSimilarPanel = function () {
    const q = window.APP.current_question;
    const $panel = $('#similar-panel');
    // spoiler guard: โชว์เฉพาะเมื่อตอบข้อนี้แล้ว (จังหวะเดียวกับคำอธิบายเฉลย)
    const revealed = q && q.questionId !== undefined && (q.state || window.APP.isShowingAllAnswers);
    if (!revealed || !window.APP.allQuestions || !window.APP.allQuestions.length) {
        $panel.hide();
        return;
    }
    // action strip: แสดงเฉพาะเมื่อมีข้อแฝด (twins = ข้อคล้ายจาก "ปีอื่น" เท่านั้น, SSOT = getHighYieldInfo)
    const twins = window.getHighYieldInfo(q).twins;
    window._similarPanelSims = twins;
    if (!twins.length) {
        $panel.hide();
        return;
    }
    const myYear = parseInt(window.similarYearOf(q), 10);
    const otherYears = window.getHighYieldInfo(q).years.filter(y => y !== myYear);
    $('#similar-strip-label').empty().append('<i class="fas fa-fire"></i> ', document.createTextNode('ข้อแฝด ' + twins.length + ' ข้อ จาก ปี ' + otherYears.join(', ')));
    $('#similar-strip-drill').toggle(window.twinDrillOrder().length > 0);
    $panel.show();
};

// ── IV. Preview modal (โครง markup เดียวกับ search-card ใน search.js) ──

window.buildSimilarPreviewHtml = function (q, opts) {
    const drill = opts && opts.drill;
    let categoryLabel = 'Unknown';
    if (window.APP.globalStructure.category) {
        const found = window.APP.globalStructure.category.find(t =>
            Array.isArray(q.category) ? q.category.includes(t.categoryId) : q.category === t.categoryId
        );
        if (found) categoryLabel = found.categoryName;
    }

    const imgArray = q.img ? q.img.split('///').map(u => u.trim()).filter(Boolean) : [];
    let problemImgs = '';
    if (imgArray.length > 0) {
        problemImgs = `
            <div class="search-card-images" style="margin: 10px 0;">
                <div class="search-image-gallery" style="position: relative; display: flex; align-items: center; justify-content: center; background: #f5f5f5; border-radius: 8px; padding: 10px; min-height: 250px;">
                    <img src="${window.transformUrl(imgArray[0])}" class="search-gallery-main-img" style="max-width: 100%; max-height: 400px; object-fit: contain; cursor: pointer;">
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
    }

    const choicesList = q.choices ? q.choices.split('///').map((c, ci) => {
        const trimmed = c.trim();
        const hasPrefix = /^[A-E]\s*[\.\)]/i.test(trimmed);
        const prefix = hasPrefix ? "" : (String.fromCharCode(65 + ci) + ". ");

        if (window.isUrl(trimmed)) return `<li style="display: flex; align-items: center; gap: 4px;"><span>${prefix}</span><img src="${window.transformUrl(trimmed)}" style="height:40px;"></li>`;
        if (trimmed.startsWith('<svg')) return `<li style="display: flex; align-items: center; gap: 4px;"><span>${prefix}</span><div style="height:40px;">${trimmed}</div></li>`;
        return `<li style="display: flex; align-items: center; gap: 4px;"><span>${prefix}${trimmed}</span></li>`;
    }).join('') : '';

    const answerDisplay = window.isUrl(q.answer) ? `<img src="${window.transformUrl(q.answer)}" style="max-height:60px;">` : (q.answer || '');

    return `
        <div class="search-card" style="width: 100%; box-sizing: border-box;">
            <div class="search-card-header">
                <span class="search-card-category">${categoryLabel}</span>
                ${window.similarYearChip(q)}
            </div>
            <div class="search-card-body">
                <div class="search-card-problem">${(q.problem || '').replace(/\n/g, '<br>')}</div>
                ${problemImgs}
                ${drill ? '<div class="twin-drill-choices"></div>' : `<ul class="search-card-choices">${choicesList}</ul>`}
            </div>
            ${drill ? '' : `<div class="search-card-answer">
                <b>เฉลย:</b>
                <div class="search-card-answer-val">${answerDisplay}</div>
            </div>
            ${q.explain ? `
            <div class="search-card-footer">
                ${window.renderExplainHtmlForSearchCard(q.explain)}
            </div>` : ''}
            <div class="search-card-actions">
                <button class="btn-search-action btn-similar-report-q">
                    <i class="fas fa-exclamation-triangle"></i> แจ้งปัญหา
                </button>
                <button class="btn-search-action btn-similar-vote-q">
                    <i class="fas fa-tags"></i> แยกเลค
                </button>
            </div>`}
        </div>`;
};

// wiring แยกต่อการ์ด — $card คือ .search-card เฉพาะใบ; scope ทุก handler ด้วย $card.find
// เพื่อให้หลายการ์ดอยู่ใน DOM พร้อมกันได้ (cluster stack, compare 2 คอลัมน์) โดย gallery/ปุ่มไม่ชนกัน
window.wireSimilarCard = function ($card, q) {
    const imgArray = q.img ? q.img.split('///').map(u => u.trim()).filter(Boolean) : [];
    if (imgArray.length > 0) {
        let currentIdx = 0;
        const $mainImg = $card.find('.search-gallery-main-img');
        const $counter = $card.find('.search-gallery-counter');
        const showIdx = () => {
            $mainImg.attr('src', window.transformUrl(imgArray[currentIdx]));
            $counter.text(`${currentIdx + 1} / ${imgArray.length}`);
        };
        $card.find('.search-gallery-prev').on('click', function (e) {
            e.preventDefault();
            currentIdx = (currentIdx - 1 + imgArray.length) % imgArray.length;
            showIdx();
        });
        $card.find('.search-gallery-next').on('click', function (e) {
            e.preventDefault();
            currentIdx = (currentIdx + 1) % imgArray.length;
            showIdx();
        });
        $mainImg.on('click', function () {
            window.open(window.transformUrl(imgArray[currentIdx]), '_blank');
        });
    }

    $card.find('.btn-similar-report-q').on('click', function () { window.openReportModal(q); });
    $card.find('.btn-similar-vote-q').on('click', function () { window.openVoteModal(q, false); });
};

// เทียบข้อปัจจุบัน (ซ้าย) กับข้อคล้ายจากปีอื่น (ขวา) ในภาพเดียว — ไม่ต้องสลับหน้าต่างไปมา
// ปุ่ม ก่อนหน้า/ถัดไป เลื่อนดูข้อคล้ายทั้งหมดใน _similarPanelSims โดยข้อปัจจุบัน (ซ้าย) คงเดิม
window.openSimilarCompare = function (startIdx) {
    const cur = window.APP.current_question;
    const sims = window._similarPanelSims || [];
    if (!cur || !sims.length) return;
    window._similarCompareIdx = Math.max(0, Math.min(startIdx || 0, sims.length - 1));

    const $body = $('#similar-preview-body');
    $('#similar-preview-modal').removeClass('drill-mode').addClass('compare-wide');
    $body.html(`
        <div class="similar-compare">
            <div class="similar-compare-col">
                <div class="similar-compare-head">ข้อปัจจุบัน ${window.similarYearChip(cur)}</div>
                <div class="similar-compare-slot" data-side="cur"></div>
            </div>
            <div class="similar-compare-col">
                <div class="similar-compare-head">
                    <span>ข้อคล้ายจากปีอื่น <span class="similar-compare-simyear"></span></span>
                </div>
                <div class="similar-compare-slot" data-side="sim"></div>
            </div>
        </div>
        <div class="similar-compare-footer">
            <button class="similar-compare-prev"><i class="fas fa-chevron-left"></i> ก่อนหน้า</button>
            <span class="similar-compare-pos"></span>
            <button class="similar-compare-next">ถัดไป <i class="fas fa-chevron-right"></i></button>
        </div>`);

    const $cur = $body.find('[data-side="cur"]');
    $cur.html(window.buildSimilarPreviewHtml(cur));
    window.wireSimilarCard($cur.find('.search-card'), cur);

    window.renderSimilarCompareSim();
    $('#similar-preview-modal').fadeIn(200);
};

// เรนเดอร์เฉพาะคอลัมน์ขวา (ข้อคล้าย) ตาม _similarCompareIdx + อัปเดตปุ่มนำทาง
window.renderSimilarCompareSim = function () {
    const sims = window._similarPanelSims || [];
    const idx = window._similarCompareIdx || 0;
    const simQ = sims[idx] && sims[idx].q;
    if (!simQ) return;

    const $sim = $('#similar-preview-body [data-side="sim"]');
    $sim.html(window.buildSimilarPreviewHtml(simQ));
    window.wireSimilarCard($sim.find('.search-card'), simQ);

    $('.similar-compare-simyear').html(window.similarYearChip(simQ));
    $('.similar-compare-pos').text(`${idx + 1} / ${sims.length}`);
    $('.similar-compare-prev').prop('disabled', idx === 0);
    $('.similar-compare-next').prop('disabled', idx === sims.length - 1);
    setTimeout(window.renderAllMath, 50);
};

// ── Twin drill: ทำข้อแฝดทีละข้อใน modal — ไม่แตะ state/คะแนน/จุดดัชนีของชุดหลัก
// ผลลัพธ์เดียวที่บันทึกคือ recordAnswerResult(twinQid, correct) (wrong-practice history)

window._twinDrill = null;

window.twinChoiceList = function (q) {
    return ((q && q.choices) || '').split('///').map(s => s.trim()).filter(Boolean);
};

// ตำแหน่งใน _similarPanelSims ที่ทำได้จริง — ข้อที่ยังไม่มีรูปถูกข้ามเฉพาะตอนทำ ยังอยู่ในหน้าเทียบและในจำนวนปีที่ออกซ้ำ
window.twinDrillOrder = function () {
    return (window._similarPanelSims || []).map((s, i) => i).filter(i => !window.isMissingImage(window._similarPanelSims[i].q));
};

window.openTwinDrill = function (idx) {
    const cur = window.APP.current_question;
    const sims = window._similarPanelSims || [];
    if (!(cur && (cur.state || window.APP.isShowingAllAnswers) && Number.isInteger(idx) && sims[idx])) return;
    const twin = sims[idx].q;
    const order = window.twinDrillOrder();
    const pos = order.indexOf(idx);
    if (pos < 0) return;
    window._twinDrill = { idx: idx, qid: twin.questionId, picked: null, correct: null };

    const done = (window.APP.currentQuestions || []).some(x => x.questionId === twin.questionId && x.state);
    const $modal = $('#similar-preview-modal').removeClass('compare-wide').addClass('drill-mode');
    $('#similar-preview-body').html(`
        <div class="twin-drill-head">
            <span>⚡ ข้อแฝด ${pos + 1} / ${order.length}</span>
            ${window.similarYearChip(twin)}
            ${done ? '<span class="twin-done-badge">เคยทำแล้วในชุดหลัก</span>' : ''}
        </div>
        ${window.buildSimilarPreviewHtml(twin, { drill: true })}
        <div class="twin-drill-footer">
            <button id="twin-next-btn" class="twin-btn"${pos === order.length - 1 ? ' disabled' : ''}>แฝดถัดไป <i class="fas fa-chevron-right"></i></button>
            <button id="twin-compare-btn" class="twin-btn" style="display:none;">🔍 เทียบ 2 ข้อ</button>
        </div>`);

    const $card = $('#similar-preview-body .search-card');
    window.wireSimilarCard($card, twin);

    const choices = window.twinChoiceList(twin);
    const $box = $card.find('.twin-drill-choices');
    if (!choices.length) {
        $box.html('<div class="twin-drill-note">ข้อนี้ไม่มีตัวเลือก</div>');
    } else {
        // สลับลำดับเฉพาะรอบนี้ ไม่เก็บ/ไม่แตะ APP._choiceOrder*
        const shuffled = choices.map((c, i) => i);
        for (let i = shuffled.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            const t = shuffled[i]; shuffled[i] = shuffled[j]; shuffled[j] = t;
        }
        shuffled.forEach((ci, slot) => {
            const raw = choices[ci];
            const text = raw.replace(/^[A-E]\s*[\.\)]\s*/i, '');
            let body;
            if (window.isUrl(raw)) body = `<img src="${window.transformUrl(raw)}" alt="">`;
            else if (raw.startsWith('<svg')) body = `<div>${raw}</div>`;
            else body = `<span>${text}</span>`;
            const $btn = $(`<button type="button" class="twin-choice"><b>${String.fromCharCode(65 + slot)}</b>${body}</button>`);
            $btn.attr('data-answer', raw);
            $box.append($btn);
        });
    }

    $modal.fadeIn(200);
    setTimeout(window.renderAllMath, 50);
};

window.twinDrillPick = function (val) {
    const d = window._twinDrill;
    if (!d || d.picked !== null) return;
    const sims = window._similarPanelSims || [];
    const twin = sims[d.idx] && sims[d.idx].q;
    if (!twin) return;
    d.picked = val;
    d.correct = (val === twin.answer);

    const $btns = $('#similar-preview-body .twin-choice').prop('disabled', true);
    $btns.each(function () {
        const a = $(this).attr('data-answer');
        if (a === twin.answer) $(this).addClass('twin-correct');
        else if (a === val) $(this).addClass('twin-wrong');
    });

    $('#similar-preview-body .search-card').append(`
        <div class="twin-answer-block">
            <b>เฉลย:</b> ${window.displayAnswerContent(twin.answer)}
            ${twin.explain ? window.renderExplainHtmlForSearchCard(twin.explain) : ''}
        </div>`);
    $('#twin-compare-btn').show();

    if (typeof window.recordAnswerResult === 'function') {
        Promise.resolve(window.recordAnswerResult(twin.questionId, d.correct)).catch(function () {});
    }
    setTimeout(window.renderAllMath, 50);
};

window.twinDrillNext = function () {
    const d = window._twinDrill;
    const next = d ? window.twinDrillOrder().find(i => i > d.idx) : undefined;
    if (next !== undefined) window.openTwinDrill(next);
};

window.closeTwinDrill = function () {
    window._twinDrill = null;
    $('#similar-preview-modal').removeClass('drill-mode compare-wide');
};

// ── V. Surface 2: รายงานข้อออกบ่อยราย category ─────────────────

// clustering ราย category: union-find, edge = overlap coefficient >= CLUSTER_OVERLAP
// (คนละ threshold กับแผง — ใช้ >=3 token ตรงนี้จะ chain ทั้ง category เป็นก้อนเดียว)
window.buildSimilarReportData = function () {
    const st = window.buildSimilarIndex();
    const qs = window.APP.allQuestions || [];
    const catList = window.APP.globalStructure.category || [];
    const data = [];

    catList.forEach(cat => {
        // จัดกลุ่มเฉพาะหมวด lecture (category[1] / Standardized_CategoryID) — ไม่เอาหมวดปี (category[0])
        const idxs = [];
        qs.forEach((q, i) => {
            const cats = Array.isArray(q.category) ? q.category : [q.category];
            if (cats[1] === cat.categoryId) idxs.push(i);
        });
        if (!idxs.length) return;

        const parent = {};
        idxs.forEach(i => { parent[i] = i; });
        const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
        const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };

        for (let a = 0; a < idxs.length; a++) {
            for (let b = a + 1; b < idxs.length; b++) {
                const A = st.sets[idxs[a]], B = st.sets[idxs[b]];
                const minSize = Math.min(A.size, B.size);
                if (!minSize) continue;
                if (window.similarSharedCount(A, B) / minSize >= window.CLUSTER_OVERLAP) union(idxs[a], idxs[b]);
            }
        }

        const groups = {};
        idxs.forEach(i => { const r = find(i); (groups[r] = groups[r] || []).push(i); });

        const clusters = Object.values(groups).map(members => {
            const withYear = members.map(i => {
                const meta = typeof window.parseQuestionMetadata === 'function'
                    ? window.parseQuestionMetadata(qs[i]) : { year: 'N/A' };
                return { i, year: parseInt(meta.year) || 0 };
            });
            withYear.sort((x, y) => y.year - x.year); // ตัวแทน = ข้อปีล่าสุด
            const years = [...new Set(withYear.map(m => m.year).filter(Boolean))].sort((a, b) => a - b);
            return { members: withYear.map(m => m.i), years };
        });
        // "ซ้ำ" = ออกซ้ำข้ามปี → เรียงตามจำนวนปีที่ออก (ข้อปีเดียวกันไม่นับว่าซ้ำ)
        clusters.sort((a, b) => (b.years.length - a.years.length) || (b.members.length - a.members.length));
        data.push({
            catName: cat.categoryName,
            catId: cat.categoryId,
            accordionGroup: cat.accordionGroup || 'อื่นๆ',
            clusters
        });
    });
    return data;
};

// "ข้อซ้ำ" = คลัสเตอร์ที่ออกซ้ำข้ามปี (>=2 ปี); ข้อในปีเดียวกันไม่นับ (ใช้ทั้ง chart, dropdown, เรียงลำดับ)
window.similarCatRepeatCount = function (cat) {
    return cat.clusters.reduce((s, cl) => s + (cl.years.length >= 2 ? 1 : 0), 0);
};

// เติม dropdown เลือกหัวข้อ (lecture) — เฉพาะหัวข้อที่มีคลัสเตอร์ เรียงตามจำนวนข้อซ้ำมาก→น้อย
window.populateSimilarLectureFilter = function () {
    const data = window._similarReportData || [];
    const prev = $('#similar-report-lecture-filter').val() || '';
    const opts = data
        .map((cat, ci) => ({ cat, ci, n: window.similarCatRepeatCount(cat) }))
        .filter(x => x.n > 0)
        .sort((a, b) => b.n - a.n)
        .map(x => `<option value="${window.escHtml(x.cat.catId)}">${x.cat.catName} (${x.n})</option>`)
        .join('');
    $('#similar-report-lecture-filter').html(`<option value="">ทุกหัวข้อ</option>${opts}`).val(prev);
};

// bar chart แบบ div (ไม่พึ่ง lib) — Top หัวข้อ ตามจำนวนข้อซ้ำ
window.renderSimilarReportChart = function () {
    const rows = (window._similarReportData || [])
        .map(cat => ({ name: cat.catName, count: window.similarCatRepeatCount(cat) }))
        .filter(r => r.count > 0)
        .sort((a, b) => b.count - a.count)
        .slice(0, 10);
    if (!rows.length) { $('#similar-report-chart').empty(); return; }
    const max = rows[0].count;
    const bars = rows.map(r => `
        <div class="chart-row">
            <span class="chart-label" title="${window.escHtml(r.name)}">${r.name}</span>
            <div class="chart-bar-track"><div class="chart-bar" style="width:${(r.count / max * 100).toFixed(1)}%"></div></div>
            <span class="chart-val">${r.count}</span>
        </div>`).join('');
    $('#similar-report-chart').html(
        `<h3 class="chart-title"><i class="fas fa-fire"></i> หัวข้อที่ออกซ้ำบ่อยสุด (Top ${rows.length})</h3>${bars}`
    );
};

window.renderSimilarReport = function () {
    const qs = window.APP.allQuestions || [];
    const showSingles = $('#similar-report-singleton-toggle').is(':checked');
    const lectureFilter = $('#similar-report-lecture-filter').val() || '';
    const data = window._similarReportData || [];

    // จัดกลุ่มตาม accordionGroup; กลุ่มเรียงตามชื่อ, หัวข้อในกลุ่มเรียงตามจำนวนข้อซ้ำมาก→น้อย
    const groups = {};
    data.forEach((cat, ci) => {
        if (lectureFilter && cat.catId !== lectureFilter) return;
        const g = cat.accordionGroup || 'อื่นๆ';
        (groups[g] = groups[g] || []).push({ cat, ci });
    });

    let html = '';
    Object.keys(groups).sort((a, b) => a.localeCompare(b, 'th')).forEach(gName => {
        const cats = groups[gName].slice()
            .sort((x, y) => window.similarCatRepeatCount(y.cat) - window.similarCatRepeatCount(x.cat));

        let groupHtml = '';
        cats.forEach(({ cat, ci }) => {
            const visible = cat.clusters
                .map((cl, clIdx) => ({ cl, clIdx }))
                .filter(x => showSingles || x.cl.years.length >= 2);
            if (!visible.length) return;

            let clustersHtml = '';
            visible.forEach(({ cl, clIdx }) => {
                const rep = qs[cl.members[0]];
                const yearChips = cl.years.map(y => `<span class="similar-year-chip">ปี ${y}</span>`).join('');
                clustersHtml += `
                <div class="similar-cluster">
                    <div class="similar-cluster-head" data-ci="${ci}" data-cl="${clIdx}">
                        <span class="similar-badge">ออก ${cl.years.length || cl.members.length} ครั้ง</span>
                        ${yearChips}
                        <span class="similar-cluster-stem">${window.similarSnippet(rep.problem, 140)}</span>
                        <i class="fas fa-chevron-down"></i>
                    </div>
                    <div class="similar-cluster-members" style="display:none;"></div>
                </div>`;
            });

            // หัวข้อกางได้ (dropdown) — เปิดอัตโนมัติเมื่อกรองเหลือหัวข้อเดียว, ที่เหลือพับไว้
            const bodyStyle = lectureFilter ? '' : 'display:none;';
            const chevOpen = lectureFilter ? ' open' : '';
            groupHtml += `
            <div class="similar-report-cat">
                <div class="similar-report-cat-head">
                    <i class="fas fa-chevron-down similar-cat-chevron${chevOpen}"></i>
                    <h3>${cat.catName}</h3>
                    <span class="similar-cat-count">${visible.length}</span>
                    <button class="btn-xs teal similar-copy-md-btn" data-ci="${ci}"><i class="fas fa-copy"></i> คัดลอก Markdown</button>
                </div>
                <div class="similar-report-cat-body" style="${bodyStyle}">${clustersHtml}</div>
            </div>`;
        });

        if (groupHtml) {
            html += `<div class="similar-report-group"><h2 class="similar-report-group-head">${gName}</h2>${groupHtml}</div>`;
        }
    });

    $('#similar-report-content').html(html || '<p class="similar-empty" style="text-align:center;">ไม่พบคลัสเตอร์ข้อสอบซ้ำในวิชานี้</p>');
};

// เรนเดอร์การ์ดเต็มของคลัสเตอร์แบบ lazy (ตอนกางครั้งแรก) — ข้อซ้ำทั้งหมดเรียงลงมาในภาพเดียว
window.renderSimilarClusterCards = function ($members, ci, cl) {
    const cluster = (((window._similarReportData || [])[ci] || {}).clusters || [])[cl];
    if (!cluster) return;
    const qs = window.APP.allQuestions || [];
    $members.empty();
    cluster.members.forEach(mi => {
        const $wrap = $('<div class="similar-cluster-card"></div>').html(window.buildSimilarPreviewHtml(qs[mi]));
        $members.append($wrap);
        window.wireSimilarCard($wrap.find('.search-card'), qs[mi]);
    });
    $members.data('rendered', true);
    setTimeout(window.renderAllMath, 50);
};

window.openSimilarReport = function () {
    if (!window.APP.allQuestions || !window.APP.allQuestions.length) {
        Swal.fire('ยังไม่มีข้อสอบ', 'กรุณาเลือกวิชาเพื่อโหลดข้อสอบก่อน', 'info');
        return;
    }
    window._similarReportData = window.buildSimilarReportData();
    window.populateSimilarLectureFilter();
    window.renderSimilarReportChart();
    window.renderSimilarReport();
    $('#similar-report-overlay').fadeIn(200);
};

// Markdown ของทุกหัวข้อที่แสดงอยู่ (เคารพ singleton toggle + lecture filter)
window.buildSimilarReportMarkdown = function () {
    const qs = window.APP.allQuestions || [];
    const showSingles = $('#similar-report-singleton-toggle').is(':checked');
    const lectureFilter = $('#similar-report-lecture-filter').val() || '';
    const subj = new URLSearchParams(location.search).get('subject') || '';
    let md = `# ข้อออกบ่อย${subj ? ' — ' + subj : ''}\n\n`;
    (window._similarReportData || []).forEach(cat => {
        if (lectureFilter && cat.catId !== lectureFilter) return;
        const clusters = cat.clusters.filter(cl => showSingles || cl.years.length >= 2);
        if (!clusters.length) return;
        md += `## ${cat.catName}\n`;
        clusters.forEach(cl => {
            const years = cl.years.length ? ` (ปี ${cl.years.join(', ')})` : '';
            md += `- ออก ${cl.years.length || cl.members.length} ครั้ง${years}: ${window.similarSnippet(qs[cl.members[0]].problem, 200)}\n`;
        });
        md += `\n`;
    });
    return md;
};

window.copySimilarReportMarkdown = function () {
    const md = window.buildSimilarReportMarkdown();
    const done = () => window.bgToast.fire({ icon: 'success', title: 'คัดลอก Markdown ทั้งหมดแล้ว' });
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(md).then(done).catch(() => window.similarCopyFallback(md, done));
    } else {
        window.similarCopyFallback(md, done);
    }
};

// ── PDF สรุปข้อออกบ่อย (สร้างเองด้วย jsPDF แทน browser print) ──
// เฉพาะคลัสเตอร์ข้ามปี, แสดงทุกปีแบบย่อ (ปี · โจทย์ · ช้อยส์ inline เฉลยติดดาว) + รูปย่อ → แน่นสุด

// ย่อรูปเป็น thumbnail เล็ก (base64 + ขนาด mm); throw ถ้า decode ไม่ได้ (ให้ caller ข้าม)
window.similarPdfDecodeThumb = async function (url) {
    const base64 = await window.convertImgToBase64(window.transformUrl(url));
    const dims = await window.getScaledDimensions(base64, 40, 26); // px→mm quirk เดิม: ภาพใหญ่กว่า 40px จะกลายเป็น 40mm
    return { base64, dims };
};

// วาดช้อยส์แบบ inline ไหลบรรทัด — ข้อที่เป็นเฉลยเป็น "สีเขียว" (แทนดาว)
// draw=false = โหมดวัดความสูงอย่างเดียว (คืน y ปลาย โดยไม่วาด) เพื่อคำนวณ page-break
window.similarPdfFlowChoices = function (doc, choices, ansIdx, xLeft, right, y, LH, draw) {
    doc.setFontSize(9);
    const space = doc.getTextWidth(' ');
    let x = xLeft;
    choices.forEach((c, i) => {
        const label = String.fromCharCode(97 + i);
        const t = (window.isUrl(c) || c.startsWith('<svg')) ? '[รูป]' : c;
        if (draw) { if (i === ansIdx) doc.setTextColor(21, 128, 61); else doc.setTextColor(0); }
        (`${label}) ${t}`).split(/\s+/).filter(Boolean).forEach(w => {
            const ww = doc.getTextWidth(w);
            if (x + ww > right) { y += LH; x = xLeft; }
            if (draw) doc.text(w, x, y);
            x += ww + space;
        });
        x += space * 2; // เว้นวรรคคั่นช้อยส์
    });
    if (draw) doc.setTextColor(0);
    return y + LH;
};

// สร้างเอกสาร jsPDF แล้ว "คืน doc" (แยกจากการ save เพื่อวัดจำนวนหน้า/เขียนเทสได้)
window.buildSimilarReportPDF = async function () {
    await window.ensureThSarabunFont();
    const qs = window.APP.allQuestions || [];
    const lectureFilter = $('#similar-report-lecture-filter').val() || '';
    const subj = new URLSearchParams(location.search).get('subject') || '';

    // เฉพาะคลัสเตอร์ข้ามปี (>=2 ปี), เคารพตัวกรองหัวข้อที่เลือกบนจอ
    const cats = (window._similarReportData || [])
        .filter(cat => !lectureFilter || cat.catId === lectureFilter)
        .map(cat => ({ name: cat.catName, clusters: cat.clusters.filter(cl => cl.years.length >= 2) }))
        .filter(c => c.clusters.length);

    // รวม URL รูปไม่ซ้ำ → decode เป็นชุด (กัน browser ตัน) + pre-flight กัน CORS ล่มยกแผง
    const urlSet = new Set();
    cats.forEach(c => c.clusters.forEach(cl => cl.members.forEach(mi => {
        const q = qs[mi];
        if (q && q.img) q.img.split('///').map(u => u.trim()).filter(Boolean).forEach(u => urlSet.add(u));
    })));
    let urls = [...urlSet];
    const imgMap = {};
    if (urls.length) {
        try { imgMap[urls[0]] = await window.similarPdfDecodeThumb(urls[0]); }
        catch (e) { console.warn('[SimilarPDF] รูปโหลดไม่ได้ (CORS?) — ข้ามรูปทั้งหมด', e); urls = []; }
    }
    const BATCH = 6;
    for (let i = 1; i < urls.length; i += BATCH) {
        const chunk = urls.slice(i, i + BATCH);
        const res = await Promise.allSettled(chunk.map(u => window.similarPdfDecodeThumb(u)));
        res.forEach((r, k) => { if (r.status === 'fulfilled') imgMap[chunk[k]] = r.value; });
        await new Promise(r => setTimeout(r, 1));
    }

    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ orientation: 'p', unit: 'mm', format: 'a4' });
    doc.addFileToVFS('THSarabunNew.ttf', window.thSarabunBase64);
    doc.addFont('THSarabunNew.ttf', 'THSarabunNew', 'normal');
    doc.setFont('THSarabunNew', 'normal');

    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const M = 12, CW = pageW - M * 2, LH = 4.6;
    let y = M;
    const brk = (h) => { if (y + h > pageH - M) { doc.addPage(); y = M; } };

    doc.setFontSize(18);
    doc.text(`ข้อออกบ่อย${subj ? ' — ' + subj : ''}`, pageW / 2, y + 4, { align: 'center' });
    y += 10;
    doc.setFontSize(11); doc.setTextColor(120);
    doc.text('เฉพาะข้อที่ออกซ้ำข้ามปี (≥2 ปี) · จัดกลุ่มข้อคล้ายกัน', pageW / 2, y, { align: 'center' });
    y += 8; doc.setTextColor(0);

    let totalClusters = 0;
    cats.forEach(cat => {
        brk(12);
        doc.setFontSize(14);
        doc.text(cat.name, M, y); y += 2;
        doc.setDrawColor(180); doc.line(M, y, pageW - M, y); y += 5;

        cat.clusters.forEach(cl => {
            totalClusters++;
            brk(8);
            doc.setFontSize(10); doc.setTextColor(13, 148, 136);
            doc.text(`■ ออก ${cl.years.length} ปี: ${cl.years.join(', ')}`, M, y);
            y += LH; doc.setTextColor(0);

            cl.members.forEach(mi => {
                const q = qs[mi];
                if (!q) return;
                const meta = (typeof window.parseQuestionMetadata === 'function') ? window.parseQuestionMetadata(q) : { year: 'N/A' };
                const yr = (meta.year && meta.year !== 'N/A') ? `ปี ${meta.year}` : 'ปี ?';
                const stem = (q.problem || '').replace(/\s+/g, ' ').trim();
                doc.setFontSize(10);
                const stemLines = doc.splitTextToSize(`${yr} · ${stem}`, CW - 4);

                const choices = (q.choices || '').split('///').map(s => s.trim()).filter(Boolean);
                const ansIdx = choices.indexOf(q.answer);
                // เฉลยเป็นรูป/ไม่ตรงช้อยส์ → แสดงบรรทัดเฉลยแยก (สีเขียว)
                doc.setFontSize(9);
                const ansLines = (ansIdx === -1 && q.answer)
                    ? doc.splitTextToSize(`เฉลย: ${(window.isUrl(q.answer) || String(q.answer).startsWith('<svg')) ? '[รูป]' : q.answer}`, CW - 6)
                    : [];

                const thumbs = (q.img ? q.img.split('///').map(u => u.trim()).filter(Boolean) : [])
                    .map(u => imgMap[u]).filter(Boolean);
                const thumbH = thumbs.length ? Math.max(...thumbs.map(t => t.dims.height)) + 2 : 0;

                const chH = choices.length ? window.similarPdfFlowChoices(doc, choices, ansIdx, M + 4, pageW - M, 0, LH, false) : 0;
                brk(stemLines.length * LH + chH + ansLines.length * LH + thumbH + 3);

                doc.setFontSize(10);
                stemLines.forEach(l => { doc.text(l, M + 1, y); y += LH; });
                if (choices.length) { y = window.similarPdfFlowChoices(doc, choices, ansIdx, M + 4, pageW - M, y, LH, true); }
                if (ansLines.length) {
                    doc.setFontSize(9); doc.setTextColor(21, 128, 61);
                    ansLines.forEach(l => { doc.text(l, M + 4, y); y += LH; });
                    doc.setTextColor(0);
                }
                if (thumbs.length) {
                    let x = M + 4, rowH = 0;
                    thumbs.forEach(t => {
                        if (x + t.dims.width > pageW - M) { x = M + 4; y += rowH + 2; rowH = 0; brk(t.dims.height + 2); }
                        doc.addImage(t.base64, 'JPEG', x, y, t.dims.width, t.dims.height);
                        x += t.dims.width + 2; rowH = Math.max(rowH, t.dims.height);
                    });
                    y += rowH + 2;
                }
                y += 2;
            });
            y += 2;
        });
        y += 3;
    });

    if (!cats.length) {
        doc.setFontSize(13);
        doc.text('ไม่พบข้อที่ออกซ้ำข้ามปีในวิชานี้', pageW / 2, y + 10, { align: 'center' });
    }

    window._lastSimilarPdf = { pages: doc.getNumberOfPages(), cats: cats.length, clusters: totalClusters };
    return doc;
};

window.exportSimilarReportPDF = async function () {
    if (!window._similarReportData || !window._similarReportData.length) {
        Swal.fire('ยังไม่มีข้อมูล', 'กรุณาเปิดรายงานข้อออกบ่อยก่อน', 'info'); return;
    }
    Swal.fire({ title: 'กำลังสร้าง PDF...', html: 'กำลังย่อรูปและจัดหน้า', allowOutsideClick: false, didOpen: () => Swal.showLoading() });
    try {
        const doc = await window.buildSimilarReportPDF();
        const subj = new URLSearchParams(location.search).get('subject') || 'report';
        doc.save(`MDKKU-ออกบ่อย-${subj}.pdf`);
        Swal.close();
    } catch (e) {
        console.error('[SimilarPDF]', e);
        Swal.fire('สร้าง PDF ไม่สำเร็จ', String((e && e.message) || e), 'error');
    }
};

window.copySimilarCategoryMarkdown = function (ci) {
    const qs = window.APP.allQuestions || [];
    const cat = (window._similarReportData || [])[ci];
    if (!cat) return;
    const showSingles = $('#similar-report-singleton-toggle').is(':checked');

    let md = `## ${cat.catName}\n`;
    cat.clusters.filter(cl => showSingles || cl.years.length >= 2).forEach(cl => {
        const years = cl.years.length ? ` (ปี ${cl.years.join(', ')})` : '';
        md += `- ออก ${cl.years.length || cl.members.length} ครั้ง${years}: ${window.similarSnippet(qs[cl.members[0]].problem, 200)}\n`;
    });

    const done = () => window.bgToast.fire({ icon: 'success', title: 'คัดลอก Markdown แล้ว' });
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(md).then(done).catch(() => window.similarCopyFallback(md, done));
    } else {
        window.similarCopyFallback(md, done);
    }
};

window.similarCopyFallback = function (text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { }
    document.body.removeChild(ta);
};

// ── VI. Wiring ─────────────────────────────────────────────

// Hook showQuestion: วาด/ซ่อนแผงทุกครั้งที่เรนเดอร์ข้อ (decorator pattern เดียวกับ meq.js)
window.addHook('showQuestion', {
    after: function (args) {
        window.renderHighYieldStamp();
        window.renderSimilarPanel();
    }
});

$(function () {
    // Cram filter: ติ๊ก → โหลด (chunked) → นับ N → สร้างชุดใหม่; เอาติ๊กออก → สร้างชุดใหม่ทันที
    $('#filter-high-yield').on('change', function () {
        const $cb = $(this), $lb = $('#filter-high-yield-label');
        const base = 'เฉพาะข้อออกซ้ำ (≥2 ปี)';
        if (!this.checked) { $lb.text(base); window.updateQuestionSet(); return; }
        $cb.prop('disabled', true);
        $lb.text(base + ' · กำลังคำนวณ…');
        window.computeAllHighYieldAsync().then(set => {
            $cb.prop('disabled', false);
            if (set.size === 0) {
                $cb.prop('checked', false);
                $lb.text(base);
                window.bgToast.fire({ icon: 'info', title: 'ชุดนี้ไม่มีข้อออกซ้ำ' });
                return;
            }
            $lb.text(base + ' · ' + set.size + ' ข้อ');
            window.updateQuestionSet();
        });
    });

    $('#similar-hy-stamp').on('click', window.onHighYieldStampActivate).on('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); window.onHighYieldStampActivate(); }
    });

    $('#similar-strip-drill').on('click', function () {
        window.openTwinDrill(window.twinDrillOrder()[0]);
    });
    $('#similar-strip-compare').on('click', function () {
        window.openSimilarCompare(0);
    });

    $(document).on('click', '.similar-compare-prev', function () {
        if ((window._similarCompareIdx || 0) > 0) {
            window._similarCompareIdx--;
            window.renderSimilarCompareSim();
        }
    });
    $(document).on('click', '.similar-compare-next', function () {
        if ((window._similarCompareIdx || 0) < (window._similarPanelSims || []).length - 1) {
            window._similarCompareIdx++;
            window.renderSimilarCompareSim();
        }
    });

    $(document).on('click', '.twin-choice', function () {
        window.twinDrillPick($(this).attr('data-answer'));
    });
    $(document).on('click', '#twin-next-btn', window.twinDrillNext);
    $(document).on('click', '#twin-compare-btn', function () {
        const i = window._twinDrill ? window._twinDrill.idx : 0;
        window.closeTwinDrill();
        window.openSimilarCompare(i);
    });

    $('#close-similar-preview').on('click', function () {
        window.closeTwinDrill();
        $('#similar-preview-modal').fadeOut(150);
    });

    $('#open-similar-report-btn').on('click', function () {
        if (!window.EDIT_SESSION || !window.EDIT_SESSION.isLoggedIn) {
            window.showGoogleSignInModal('เข้าสู่ระบบเพื่อดูข้อออกบ่อย (คลัสเตอร์ข้อสอบซ้ำ)');
            return;
        }
        window.openSimilarReport();
    });
    $('#close-similar-report').on('click', function () {
        $('#similar-report-overlay').fadeOut(150);
    });
    $('#similar-report-singleton-toggle').on('change', function () {
        window.renderSimilarReport();
    });
    $('#similar-report-lecture-filter').on('change', window.renderSimilarReport);
    $('#similar-report-export-md').on('click', window.copySimilarReportMarkdown);
    $('#similar-report-export-pdf').on('click', window.exportSimilarReportPDF);

    // กางหัวข้อ (dropdown) → โชว์/ซ่อนคลัสเตอร์ของหัวข้อนั้น (ไม่นับคลิกปุ่มคัดลอก)
    $(document).on('click', '.similar-report-cat-head', function (e) {
        if ($(e.target).closest('.similar-copy-md-btn').length) return;
        $(this).find('.similar-cat-chevron').toggleClass('open');
        $(this).next('.similar-report-cat-body').slideToggle(150);
    });

    // กางคลัสเตอร์ → เรนเดอร์การ์ดเต็มแบบ lazy ครั้งแรก แล้วเรียงลงมาในภาพเดียว
    $(document).on('click', '.similar-cluster-head', function () {
        const $members = $(this).next('.similar-cluster-members');
        $(this).find('.fa-chevron-down').toggleClass('open');
        if (!$members.data('rendered')) {
            window.renderSimilarClusterCards($members, $(this).data('ci'), $(this).data('cl'));
        }
        $members.slideToggle(150);
    });

    $(document).on('click', '.similar-copy-md-btn', function (e) {
        e.stopPropagation();
        window.copySimilarCategoryMarkdown($(this).data('ci'));
    });
});
