// verify-ai.js — นักเรียนกด "ตรวจเฉลยด้วย AI" (2 โมเดล + ผู้ตัดสิน) → GAS action 'verifyQuestionStudent'
// ส่งแค่ qid; backend โหลดโจทย์เองและแคชผลไว้ (ผลที่แคชไม่นับโควต้า)
// แสดงเฉพาะหลังตอบข้อนี้แล้ว (spoiler guard); ข้อมีรูปตรวจได้ (picker แสดงเฉพาะโมเดลที่อ่านรูปได้); ต้องล็อกอิน

window._aiVerifyMemo = window._aiVerifyMemo || {};
window._aiVerifyBlocked = window._aiVerifyBlocked || {}; // qid ที่ backend ตอบ not_verifiable
window._aiVerifyBusy = false;

window._aivEsc = function (s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
};

window._aivLetter = function (i) {
    return String.fromCharCode(65 + Number(i));
};

window.renderAiVerifyPanel = function () {
    const q = window.APP.current_question;
    const $panel = $('#ai-verify-panel');
    const revealed = q && q.questionId !== undefined && (q.state || window.APP.isShowingAllAnswers);
    if (!revealed || window._aiVerifyBlocked[q.questionId]) {
        $panel.hide().empty();
        return;
    }
    const memo = window._aiVerifyMemo[window._aivMemoKey(q.questionId)];
    if (memo) {
        $panel.html('<div class="aiv-result"></div>').show();
        window.renderAiVerifyResult(memo);
        return;
    }
    const picks = window._aivGetPicks();
    const pickTxt = picks ? window._aivEsc(window._aivModelLabel(picks.solverA) + ' + ' + window._aivModelLabel(picks.solverB)) : 'ค่าเริ่มต้น';
    $panel.html(
        '<button type="button" id="ai-verify-btn" class="aiv-btn">🤖 ตรวจเฉลยด้วย AI (2 โมเดล + ผู้ตัดสิน)</button>' +
        '<div class="aiv-hint">ใช้โควต้า AI ร่วมกัน · 5 ครั้ง/ชม. · โมเดล: <span class="aiv-pick-txt">' + pickTxt + '</span>' +
        ' · <a href="#" id="ai-verify-pick-btn">เปลี่ยน</a></div>' +
        '<div class="aiv-picker" style="display:none"></div>' +
        '<div class="aiv-result"></div>'
    ).show();
    if (window._aiVerifyBusy) { // กลับมาข้อเดิม/ข้ออื่นระหว่าง request ยังวิ่ง — คงสถานะล็อกไว้
        $('#ai-verify-btn').prop('disabled', true);
        $('#ai-verify-pick-btn').addClass('aiv-disabled').attr('aria-disabled', 'true');
    }
};

// ── ตัวเลือกโมเดล (Multi-AI verify): ค่าที่เลือกจำไว้ในเครื่อง, server ตรวจซ้ำกับ whitelist ทุกครั้ง ──
window.AIV_PICKS_KEY = 'mdkku_aiv_models';
window._aivOptions = null; // listModels.verify.student = {solvers, judges, defaults}

window._aivModelLabel = function (id) {
    id = String(id || '');
    return id.indexOf('aistudio:') === 0 ? id.slice(9) + ' (AI Studio)' : id;
};

window._aivGetPicks = function () {
    try {
        const p = JSON.parse(localStorage.getItem(window.AIV_PICKS_KEY) || 'null');
        return p && p.solverA && p.solverB && p.judge ? p : null;
    } catch (e) { return null; }
};

// The server silently swaps an off-whitelist pick for its default, so a saved pick that is no longer
// offered would keep showing in the hint (and split the memo key) while a different model answers.
window._aivPruneStalePicks = function (o) {
    const p = window._aivGetPicks();
    if (!p || !o) return;
    const ok = o.solvers.indexOf(p.solverA) >= 0 && o.solvers.indexOf(p.solverB) >= 0 && o.judges.indexOf(p.judge) >= 0;
    if (ok) return;
    try { localStorage.removeItem(window.AIV_PICKS_KEY); } catch (e) { /* no storage */ }
    $('#ai-verify-panel .aiv-pick-txt').text('ค่าเริ่มต้น');
};

window._aivMemoKey = function (qid) {
    const p = window._aivGetPicks();
    return String(qid) + (p ? '|' + p.solverA + '|' + p.solverB + '|' + p.judge : '');
};

window.openAiVerifyPicker = async function () {
    const $box = $('#ai-verify-panel .aiv-picker');
    if (window._aiVerifyBusy || $box.is(':visible')) { $box.hide(); return; }
    $box.html('<div class="aiv-status"><i class="fas fa-spinner fa-spin"></i> โหลดรายชื่อโมเดล…</div>').show();
    try {
        if (!window._aivOptions) {
            const res = await window.sendWithRetry({ action: 'listModels' }, 2);
            if (!res || res.result !== 'success' || !res.verify || !res.verify.student) throw new Error('no options');
            window._aivOptions = res.verify.student;
        }
        window._aivPruneStalePicks(window._aivOptions);
    } catch (e) {
        $box.html('<div class="aiv-status aiv-err">โหลดรายชื่อโมเดลไม่สำเร็จ ใช้ค่าเริ่มต้นไปก่อน</div>');
        return;
    }
    if (window._aiVerifyBusy) { $box.hide(); return; }
    const o = window._aivOptions, cur = window._aivGetPicks() || o.defaults, esc = window._aivEsc;
    const hints = o.hints || {}; // listModels.verify.student.hints = {modelId: 'บทบาทสั้นๆ'} (backend เป็นแหล่งเดียว)
    // ข้อมีรูป: แสดงเฉพาะโมเดลที่อ่านรูปได้ (o.vision = id list; ไม่มี = backend เก่า → ไม่กรอง). กรองแค่ตอนแสดง — ไม่แตะ picks ที่เก็บไว้
    const q = window.APP.current_question;
    const imgQ = !!(q && q.img && String(q.img).trim());
    const vis = imgQ && Array.isArray(o.vision) ? o.vision : null;
    const keep = (list) => { const f = vis ? list.filter(m => vis.indexOf(m) >= 0) : list; return f.length ? f : list; };
    const solvers = keep(o.solvers), judges = keep(o.judges);
    // pick ที่เก็บไว้ไม่อยู่ในรายการที่กรอง → แสดงค่าเริ่มต้น/ตัวแรกแทน (ผู้ใช้ต้องกด "ใช้ชุดนี้" เองถึงจะบันทึก)
    const pickIn = (list, val, dflt, avoid) => {
        if (list.indexOf(val) >= 0 && val !== avoid) return val;
        if (list.indexOf(dflt) >= 0 && dflt !== avoid) return dflt;
        return list.filter(m => m !== avoid)[0] || list[0];
    };
    const selA = pickIn(solvers, cur.solverA, o.defaults.solverA);
    const selB = pickIn(solvers, cur.solverB, o.defaults.solverB, selA);
    const selJ = pickIn(judges, cur.judge, o.defaults.judge);
    const sel = (key, label, list, val) => '<label class="aiv-pick-row">' + label + ' <select data-k="' + key + '">' +
        list.map(m => '<option value="' + esc(m) + '"' + (m === val ? ' selected' : '') + '>' +
            esc(window._aivModelLabel(m) + (hints[m] ? ' · ' + hints[m] : '')) + '</option>').join('') +
        '</select></label>';
    $box.html(
        (vis ? '<div class="aiv-hint">ข้อนี้มีรูป — แสดงเฉพาะโมเดลที่อ่านรูปได้</div>' : '') +
        sel('solverA', 'โมเดล A', solvers, selA) + sel('solverB', 'โมเดล B', solvers, selB) +
        sel('judge', 'ผู้ตัดสิน', judges, selJ) +
        '<div class="aiv-pick-actions"><button type="button" class="aiv-btn aiv-btn-sm" id="ai-verify-pick-save">ใช้ชุดนี้</button> ' +
        '<button type="button" class="aiv-btn aiv-btn-sm" id="ai-verify-pick-reset">ค่าเริ่มต้น</button></div>' +
        '<div class="aiv-hint">ถ้าโมเดลที่เลือกไม่ว่าง ระบบจะใช้โมเดลสำรองและแจ้งในผลตรวจ</div>'
    );
    window._aivGuardSolverPair($box);
};

// โมเดล A กับ B ต้องต่างกัน: ปิด option ที่อีกช่องเลือกอยู่ ; ถ้าค่าที่จำไว้ซ้ำกันอยู่แล้ว ปิดปุ่มบันทึกจนกว่าจะแก้
window._aivGuardSolverPair = function ($box) {
    const $a = $box.find('select[data-k="solverA"]'), $b = $box.find('select[data-k="solverB"]');
    $a.find('option').each(function () { this.disabled = this.value === $b.val() && this.value !== $a.val(); });
    $b.find('option').each(function () { this.disabled = this.value === $a.val() && this.value !== $b.val(); });
    const same = $a.val() === $b.val();
    $box.find('#ai-verify-pick-save').prop('disabled', same);
    $box.find('.aiv-pair-err').remove();
    if (same) $box.find('.aiv-pick-actions').after('<div class="aiv-status aiv-err aiv-pair-err">โมเดล A และ B ต้องไม่ซ้ำกัน</div>');
};

window.saveAiVerifyPicks = function (reset) {
    if (window._aiVerifyBusy) return;
    const $box = $('#ai-verify-panel .aiv-picker');
    const p = {};
    $box.find('select').each(function () { p[$(this).data('k')] = $(this).val(); });
    if (!reset && p.solverA === p.solverB) { window._aivGuardSolverPair($box); return; }
    try {
        if (reset) localStorage.removeItem(window.AIV_PICKS_KEY);
        else localStorage.setItem(window.AIV_PICKS_KEY, JSON.stringify(p));
    } catch (e) { /* ไม่มี storage = ใช้ค่าเริ่มต้นทุกครั้ง */ }
    window.renderAiVerifyPanel();
};

window.runAiVerify = async function () {
    const q = window.APP.current_question;
    if (!q || window._aiVerifyBusy) return;
    if (!window.EDIT_SESSION || !window.EDIT_SESSION.isLoggedIn) {
        window.showGoogleSignInModal('เข้าสู่ระบบเพื่อตรวจเฉลยด้วย AI');
        return;
    }
    window.logFeature && window.logFeature('ai_verify');
    const reqQid = q.questionId;
    const $btn = $('#ai-verify-btn');
    const $out = $('#ai-verify-panel .aiv-result');
    window._aiVerifyBusy = true;
    $btn.prop('disabled', true);
    // ล็อกตัวเลือกโมเดลระหว่างรอ — กันเปลี่ยน picks กลางคัน (memoKey/requested จะไม่ตรงกับ localStorage)
    $('#ai-verify-panel .aiv-picker').hide();
    $('#ai-verify-pick-btn').addClass('aiv-disabled').attr('aria-disabled', 'true');

    const stale = () => !window.APP.current_question || window.APP.current_question.questionId !== reqQid;
    const status = (txt) => { if (!stale()) $out.html('<div class="aiv-status"><i class="fas fa-spinner fa-spin"></i> ' + txt + '</div>'); };
    status('กำลังให้ 2 โมเดลคิดเทียบกัน อาจใช้เวลา 15–45 วินาที กรุณาอย่าปิด/รีเฟรชหน้า');
    const showErr = (msg) => { if (!stale()) { $out.html('<div class="aiv-status aiv-err">' + window._aivEsc(msg) + '</div>'); $btn.prop('disabled', false); } };

    try {
        const token = (window.EDIT_SESSION && window.EDIT_SESSION.sessionToken) || localStorage.getItem('mdkku_session_token');
        const picks = window._aivGetPicks();
        const memoKey = window._aivMemoKey(reqQid);
        const req = { action: 'verifyQuestionStudent', sessionToken: token, qid: String(reqQid) };
        if (picks) req.models = picks;
        let res = null;
        for (let i = 0; i < 10; i++) {
            res = await window.sendWithRetry(req, 2);
            if (!res || res.result !== 'pending') break;
            status('มีคำขอตรวจข้อนี้กำลังประมวลผลอยู่แล้ว รอผลร่วมกัน… (เช็คสถานะครั้งที่ ' + (i + 1) + '/10)');
            await new Promise(r => setTimeout(r, (res.retryAfterSec || 8) * 1000));
        }
        if (!res || res.result === 'pending') { showErr('AI ยังประมวลผลอยู่ ลองกดใหม่อีกครั้งในอีกสักครู่'); return; }
        if (res.result === 'success') {
            // server swaps off-whitelist picks for its defaults; `requested` = what it actually resolved
            const r = res.verified && res.verified.requested;
            if (picks && r && (r.solverA !== picks.solverA || r.solverB !== picks.solverB || r.judge !== picks.judge)) {
                try { localStorage.removeItem(window.AIV_PICKS_KEY); } catch (e) { /* no storage */ }
                $('#ai-verify-panel .aiv-pick-txt').text('ค่าเริ่มต้น');
            }
            window._aiVerifyMemo[memoKey] = res;
            if (!stale()) window.renderAiVerifyResult(res);
            return;
        }
        const m = res.message;
        if (m === 'session_expired') { if (!stale()) { $out.empty(); $btn.prop('disabled', false); window.showGoogleSignInModal('เข้าสู่ระบบเพื่อตรวจเฉลยด้วย AI'); } }
        else if (m === 'rate_limited') showErr('ใช้ครบ 5 ครั้ง/ชม. แล้ว (ผลที่มีในแคชยังเปิดได้)');
        else if (m === 'budget_exhausted') showErr('โควต้า AI รวมของวันนี้หมดแล้ว ลองใหม่พรุ่งนี้');
        else if (m === 'not_verifiable') {
            window._aiVerifyBlocked[reqQid] = true;
            if (!stale()) $('#ai-verify-panel').html('<div class="aiv-status">ข้อนี้ AI อ่านรูป/ตัวเลือกไม่ได้ (svg, ภาพที่ต้องดูต้นฉบับ, PDF หรือรูปเกิน 4) ตรวจด้วย AI ไม่ได้</div>');
        }
        else if (m === 'ai_failed') showErr(res.detail || 'AI ตรวจไม่สำเร็จ');
        else showErr('เกิดข้อผิดพลาด ลองใหม่อีกครั้ง');
    } catch (e) {
        showErr('เชื่อมต่อไม่สำเร็จ ลองใหม่อีกครั้ง');
    } finally {
        window._aiVerifyBusy = false;
        $('#ai-verify-pick-btn').removeClass('aiv-disabled').removeAttr('aria-disabled');
    }
};

// หมายเหตุ: ใช้ res.choices จาก server เสมอ — ลำดับตัวเลือกฝั่ง client อาจถูกสุ่ม
window.renderAiVerifyResult = function (res) {
    const esc = window._aivEsc, L = window._aivLetter;
    const v = res.verified || {};
    const choices = res.choices || [];
    const md = (t) => window.renderMarkdownSafe(t || '');
    const chTxt = (i) => esc(L(i) + '. ' + (choices[i] != null ? choices[i] : ''));

    let badge;
    if (res.verdictTag === 'matches_db') {
        badge = '<div class="aiv-badge aiv-badge-ok">✅ AI ยืนยันว่าตรงกับเฉลย (' + chTxt(res.dbAnswerIndex) + ')</div>';
    } else if (res.verdictTag === 'disagrees_db') {
        badge = '<div class="aiv-badge aiv-badge-warn">⚠️ AI เห็นต่างจากเฉลยในระบบ — ตรวจสอบกับอาจารย์/ตำรา<br>' +
            'เฉลยในระบบ: ' + chTxt(res.dbAnswerIndex) + '<br>AI เห็นว่า: ' + chTxt(v.verifiedAnswer) + '</div>';
    } else {
        badge = '<div class="aiv-badge aiv-badge-grey">❔ ตรวจไม่สำเร็จ ยังสรุปไม่ได้</div>';
    }

    const solverTints = ['aiv-card-a', 'aiv-card-b'];
    const ML = window._aivModelLabel;
    const subNote = (served, requested) => (requested && served !== requested)
        ? ' <span class="aiv-conf">(สำรองแทน ' + esc(ML(requested)) + ')</span>' : '';
    let cards = (v.solvers || []).map(function (s, i) {
        return '<div class="aiv-card ' + solverTints[i % 2] + '"><b>โมเดล ' + (i % 2 ? 'B' : 'A') + ' · ' + esc(ML(s.model)) + '</b>' +
            subNote(s.model, s.requested) +
            '<div>เลือก: ' + chTxt(s.choice) + '</div><div class="aiv-md">' + md(s.rationale) + '</div></div>';
    }).join('');
    cards += (v.solverErrors || []).map(function (e) {
        return '<div class="aiv-card aiv-card-fail"><b>' + esc(e.model) + '</b> ล้มเหลว: ' + esc(e.error) + '</div>';
    }).join('');

    if (v.judgeUsed && v.confidence === 'debate-resolved') {
        const dist = Object.keys(v.distractors || {}).map(function (k) {
            return '<li>' + esc(L(k)) + ': ' + esc(v.distractors[k]) + '</li>';
        }).join('');
        cards += '<div class="aiv-card aiv-card-arb"><b>ผู้ตัดสิน · ' + esc(ML(v.judgeModel)) + '</b>' +
            subNote(v.judgeModel, v.requested && v.requested.judge) +
            (v.judgeConfidence ? ' <span class="aiv-conf">ความมั่นใจ: ' + esc(v.judgeConfidence) + '</span>' : '') +
            '<div>ตัดสิน: ' + chTxt(v.verifiedAnswer) + '</div><div class="aiv-md">' + md(v.rationale) + '</div>' +
            (dist ? '<ul class="aiv-dist">' + dist + '</ul>' : '') + '</div>';
    } else if (res.verdictTag !== 'inconclusive' && v.confidence === 'solver-consensus-unjudged') {
        cards += '<div class="aiv-card aiv-card-fail">Arbiter ล่ม — ตัดสินจากโมเดลทั้งสองที่เห็นตรงกันเท่านั้น</div>';
    }

    const foot = (v.imageCount > 0 ? '<div class="aiv-foot">AI ดูรูปประกอบโจทย์ ' + esc(v.imageCount) + ' รูป</div>' : '') +
        (v.fallbackUsed ? '<div class="aiv-foot">บางโมเดลที่เลือกไม่ว่าง ระบบใช้โมเดลสำรองแทน (ผลนี้แคชไว้แค่ 10 นาที)</div>' : '') +
        (res.cached ?'<div class="aiv-foot">ผลจากแคช · ตรวจเมื่อ ' + esc(new Date(res.verifiedAt).toLocaleString('th-TH')) + '</div>' : '') +
        '<div class="aiv-foot">AI อาจผิด — ใช้ประกอบการตัดสินใจ ไม่ใช่เฉลยทางการ</div>';
    const reportBtn = res.verdictTag === 'disagrees_db'
        ? '<button type="button" id="ai-verify-report-btn" class="aiv-btn aiv-btn-sm">แจ้งเฉลยผิด</button>' : '';

    $('#ai-verify-panel .aiv-result').html(
        '<details open><summary>ผลตรวจด้วย AI</summary>' + badge + cards + reportBtn + foot + '</details>'
    );
    $('#ai-verify-btn').prop('disabled', false);
    if (typeof window.renderAllMath === 'function') window.renderAllMath();
};

(function () {
    var _orig = window.showQuestion;
    if (typeof _orig !== 'function') {
        console.warn('[AiVerify] window.showQuestion not found at hook time — panel will not render');
        return;
    }
    window.showQuestion = function (shouldFocus) {
        _orig.call(this, shouldFocus);
        window.renderAiVerifyPanel();
    };
})();

$(function () {
    $('#ai-verify-panel').on('click', '#ai-verify-btn', window.runAiVerify);
    $('#ai-verify-panel').on('click', '#ai-verify-pick-btn', function (e) { e.preventDefault(); window.openAiVerifyPicker(); });
    $('#ai-verify-panel').on('click', '#ai-verify-pick-save', function () { window.saveAiVerifyPicks(false); });
    $('#ai-verify-panel').on('click', '#ai-verify-pick-reset', function () { window.saveAiVerifyPicks(true); });
    $('#ai-verify-panel').on('change', '.aiv-picker select[data-k^="solver"]', function () {
        window._aivGuardSolverPair($('#ai-verify-panel .aiv-picker'));
    });
    // ปุ่มแจ้งเฉลยผิด: เปิด modal รายงานเดิม + เติมข้อความให้ (นักเรียนกดส่งเอง ไม่ auto-report)
    $('#ai-verify-panel').on('click', '#ai-verify-report-btn', function () {
        const q = window.APP.current_question;
        const res = q && window._aiVerifyMemo[window._aivMemoKey(q.questionId)];
        if (!res) return;
        window.openReportModal(q);
        const v = res.verified || {};
        const ch = res.choices || [];
        $('#report_text').val('AI ตรวจแล้วเห็นต่างจากเฉลย: เฉลยในระบบ = ' + (ch[res.dbAnswerIndex] || '') + ' / AI เห็นว่า = ' + (ch[v.verifiedAnswer] || ''));
    });
});
