// live-count.js — "ตอนนี้มีคนทำข้อสอบวิชาไหนกี่คน"
// ส่ง:   ตอบข้อสอบ 1 ข้อ → GA event `quiz_answer` ที่ page_title = 'quiz:<รหัสวิชา>'
//        ส่งแค่รหัสวิชา ห้ามใส่อีเมล ชื่อ รหัสข้อ หรือคำตอบ
// แสดง: GAS action=getLiveCounts (live-count.gs, cache 60 วิ) → #live-count-bar + ป้ายใน popup เลือกวิชา
//        ดึงไม่ได้ / backend ยังไม่มี action นี้ / ยังไม่ตั้งค่า GA ⇒ ซ่อน ไม่ขึ้น error
(function () {
    var POLL_MS = 120000, TIMEOUT_MS = 20000, MAX_FAILS = 3, TOP_N = 5;
    var counts = null, fails = 0, lastFetch = 0, inFlight = false;

    // เปิดแบบเลือกวิชา → วิชาใน URL ; โหมดทุกวิชา → วิชาของหมวดแรกที่รู้จักของข้อนั้น
    function subjectOf(q) {
        var fromUrl = new URLSearchParams(window.location.search).get('subject');
        if (fromUrl) return fromUrl.trim();
        var cats = (window.APP.globalStructure && window.APP.globalStructure.category) || [];
        var ids = [].concat((q && q.category) || []);
        for (var i = 0; i < ids.length; i++) {
            var c = cats.find(function (x) { return x.categoryId === ids[i]; });
            if (c && c.subjectRef) return String(c.subjectRef).trim();
        }
        return '';
    }

    window.addHook('submitQuestion', {
        before: function () { return !!(window.APP.current_question && window.APP.current_question.state); },
        after: function (args, wasAnswered) {
            var q = window.APP.current_question;
            if (!window.USE_LIVE_COUNT || wasAnswered || !q || !q.state) return;
            var subject = subjectOf(q);
            if (subject && typeof window.gtag === 'function') {
                window.gtag('event', 'quiz_answer', { page_title: 'quiz:' + subject });
            }
        }
    });

    // เฉพาะวิชาที่มีจริงในรายการ เรียงมากไปน้อย (ใครก็ส่ง event เข้า GA ได้ ชื่อแปลกจึงไม่แสดง)
    function rows() {
        var seen = {};
        return ((window.APP && window.APP.allSubjectsList) || []).filter(function (s) {
            return s.id && counts && counts[s.id] > 0 && !seen[s.id] && (seen[s.id] = true);
        }).map(function (s) { return { id: String(s.id), n: Number(counts[s.id]) }; })
            .sort(function (a, b) { return b.n - a.n || a.id.localeCompare(b.id); });
    }

    window.renderLiveCounts = function () {
        var bar = document.getElementById('live-count-bar');
        if (bar) {
            var current = new URLSearchParams(window.location.search).get('subject') || '';
            var all = rows();
            var mine = all.filter(function (r) { return r.id === current; });
            var top = mine.concat(all.filter(function (r) { return r.id !== current; })).slice(0, TOP_N);
            bar.textContent = '';
            if (top.length) {
                var icon = document.createElement('i');
                icon.className = 'fas fa-users';
                icon.setAttribute('aria-hidden', 'true');
                bar.appendChild(icon);
                bar.appendChild(document.createTextNode(' คนทำข้อสอบใน 30 นาทีล่าสุด: ' +
                    top.map(function (r) { return r.id + ' ' + r.n + ' คน'; }).join(' · ')));
            }
            bar.style.display = top.length ? 'block' : 'none';
        }
        document.querySelectorAll('#sp-subject-list [data-subject-id]').forEach(function (btn) {
            var old = btn.querySelector('.live-count-badge');
            if (old) old.remove();
            var n = counts && Number(counts[btn.getAttribute('data-subject-id')]);
            if (!(n > 0)) return;
            var badge = document.createElement('span');
            badge.className = 'live-count-badge';
            badge.textContent = 'กำลังทำ ' + n + ' คน';
            btn.appendChild(badge);
        });
    };

    function wanted() {
        if (!window.USE_LIVE_COUNT || document.hidden || inFlight || fails >= MAX_FAILS) return false;
        return !!document.getElementById('sp-subject-list') || $('.selection-container').is(':visible');
    }

    // ไม่ใช้ fetchGAS: ตัวเลขนี้ไม่สำคัญพอให้ retry ซ้อนกินโควต้า execution ของ GAS
    window.refreshLiveCounts = async function () {
        if (!wanted()) return;
        inFlight = true;
        lastFetch = Date.now();
        var ctrl = new AbortController();
        var timer = setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS);
        try {
            var res = await fetch(window.APPSCRIPT_URL + '?action=getLiveCounts&_=' + Date.now(), { redirect: 'follow', signal: ctrl.signal });
            var data = JSON.parse(await res.text());
            if (!data || data.result !== 'success' || !data.counts) throw new Error((data && data.message) || 'bad response');
            counts = data.counts;
            fails = 0;
        } catch (e) {
            counts = null;
            fails++; // ครบ MAX_FAILS = หยุดถามจนกว่าจะโหลดหน้าใหม่
            console.warn('[live-count]', e.message);
        } finally {
            clearTimeout(timer);
            inFlight = false;
        }
        window.renderLiveCounts();
    };

    $(function () {
        window.refreshLiveCounts();
        setInterval(window.refreshLiveCounts, POLL_MS);
        document.addEventListener('visibilitychange', function () {
            if (!document.hidden && Date.now() - lastFetch >= POLL_MS) window.refreshLiveCounts();
        });
    });
})();
