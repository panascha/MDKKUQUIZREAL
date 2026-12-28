// live-count.js — "ตอนนี้มีคนทำข้อสอบวิชาไหนกี่คน"
// ส่ง:   ตอบข้อสอบ 1 ข้อ → GA event `quiz_answer` ที่ page_title = 'quiz:<รหัสวิชา>'
//        ส่งแค่รหัสวิชา ห้ามใส่อีเมล ชื่อ รหัสข้อ หรือคำตอบ
// แสดง: GAS action=getLiveCounts (live-count.gs, cache 60 วิ) → #live-count-bar + ป้ายใน popup เลือกวิชา
//        ดึงไม่ได้ ⇒ คงเลขเดิมไว้ไม่เกิน KEEP_MS แล้วเว้นว่าง ไม่ขึ้น error ; ลองใหม่ห่างขึ้นเรื่อย ๆ
(function () {
    var POLL_MS = 120000, TICK_MS = 15000, BUSY_MS = 30000, MAX_WAIT_MS = 600000, TIMEOUT_MS = 20000, TOP_N = 5;
    var KEEP_MS = 300000; // นับจากครั้งล่าสุดที่ดึงได้ = ค้างเลขเดิมไว้ราว 3 นาทีหลังพลาดครั้งแรก
    var counts = null, countsAt = 0, fails = 0, nextAt = 0, inFlight = false, stopped = false, barOnScreen = false;

    var MIN_SHOWN = 3, MAX_SHOWN = 500, STORE_KEY = 'mdkku_live_counts';

    // จำผลล่าสุดไว้ในแท็บ: เปิดหน้าใหม่หรือเปลี่ยนวิชาภายใน 2 นาทีไม่ต้องถาม backend ซ้ำ (รวมเวลารอหลังพลาดด้วย)
    function save() {
        try { sessionStorage.setItem(STORE_KEY, JSON.stringify({ counts: counts, countsAt: countsAt, fails: fails, nextAt: nextAt })); } catch (e) { /* storage ปิด/เต็ม: ถามใหม่ตามปกติ */ }
    }
    function restore() {
        try {
            var s = JSON.parse(sessionStorage.getItem(STORE_KEY)), now = Date.now();
            // เวลาในอนาคตเกินจริง = นาฬิกาเครื่องถูกแก้ → ไม่ใช้
            if (!s || !(s.nextAt <= now + MAX_WAIT_MS) || !(s.countsAt <= now)) return;
            nextAt = s.nextAt; fails = Number(s.fails) || 0;
            if (s.counts && now - s.countsAt <= KEEP_MS) { counts = s.counts; countsAt = s.countsAt; }
        } catch (e) { /* ข้อมูลเสีย: เริ่มใหม่ */ }
    }

    // null = ไม่มีคน ; ไม่ถึง 3 คน backend บอกแค่ชื่อวิชา (กันเดาตัวคน)
    function label(id) {
        if (!counts || !Object.prototype.hasOwnProperty.call(counts, id)) return null;
        var n = Number(counts[id]);
        if (!(n >= 0)) return null;
        return n < MIN_SHOWN ? 'น้อยกว่า ' + MIN_SHOWN + ' คน' : (n >= MAX_SHOWN ? MAX_SHOWN + '+' : n) + ' คน';
    }

    // วิชาใน URL เฉพาะที่มีจริง — ข้อความอื่นที่พิมพ์มาใน ?subject= ห้ามหลุดเข้า GA
    // ?subject=cvs เปิดวิชา CVS ได้ (api.js ไม่สนตัวพิมพ์) ตัวเลขจึงต้องนับรวมกัน
    function urlSubject() {
        var raw = (new URLSearchParams(window.location.search).get('subject') || '').trim();
        var known = ((window.APP && window.APP.allSubjectsList) || []).find(function (s) {
            return String(s.id).toUpperCase() === raw.toUpperCase();
        });
        return known ? String(known.id) : '';
    }

    // เปิดแบบเลือกวิชา → วิชาใน URL ; โหมดทุกวิชา → วิชาของหมวดแรกที่รู้จักของข้อนั้น
    function subjectOf(q) {
        var fromUrl = urlSubject();
        if (fromUrl) return fromUrl;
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
            return s.id && label(s.id) && !seen[s.id] && (seen[s.id] = true);
        }).map(function (s) { return { id: String(s.id), n: Number(counts[s.id]) }; })
            .sort(function (a, b) { return b.n - a.n || a.id.localeCompare(b.id); });
    }

    window.renderLiveCounts = function () {
        var bar = document.getElementById('live-count-bar');
        if (bar) {
            var current = urlSubject();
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
                    top.map(function (r) { return r.id + ' ' + label(r.id); }).join(' · ')));
            }
        }
        document.querySelectorAll('#sp-subject-list [data-subject-id]').forEach(function (btn) {
            var old = btn.querySelector('.live-count-badge');
            if (old) old.remove();
            var text = label(btn.getAttribute('data-subject-id'));
            if (!text) return;
            var badge = document.createElement('span');
            badge.className = 'live-count-badge';
            badge.textContent = ' กำลังทำ ' + text;
            btn.appendChild(badge);
        });
    };

    // ถามเมื่อเห็นตัวเลขอยู่จริงเท่านั้น: แถบอยู่บนจอ หรือ popup เลือกวิชาเปิดอยู่ (ระหว่างทำข้อสอบไม่ถาม)
    function wanted() {
        return !!window.USE_LIVE_COUNT && !stopped && !inFlight && !document.hidden &&
            (barOnScreen || !!document.getElementById('sp-subject-list'));
    }

    // เรียกซ้ำได้: ทิ้งเลขที่เก่าเกิน แล้วถามใหม่เฉพาะเมื่อถึงเวลา
    // ไม่ใช้ fetchGAS: ตัวเลขนี้ไม่สำคัญพอให้ retry ซ้อนกินโควต้า execution ของ GAS
    window.refreshLiveCounts = async function () {
        if (counts && Date.now() - countsAt > KEEP_MS) { counts = null; window.renderLiveCounts(); }
        if (!wanted() || Date.now() < nextAt) return;
        inFlight = true;
        var wait = POLL_MS;
        var ctrl = new AbortController();
        var timer = setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS);
        try {
            var res = await fetch(window.APPSCRIPT_URL + '?action=getLiveCounts&_=' + Date.now(), { redirect: 'follow', signal: ctrl.signal, priority: 'low' });
            var data = JSON.parse(await res.text());
            if (data && data.result === 'success' && data.counts) {
                counts = data.counts;
                [].concat(data.low || []).forEach(function (id) { counts[id] = 0; }); // 0 = มีคนแต่ไม่ถึง 3
                countsAt = Date.now();
                fails = 0;
            } else if (data && data.message === 'not_configured') {
                stopped = true; // ยังไม่ได้ตั้งค่า GA: เลิกถามจนกว่าจะโหลดหน้าใหม่
                counts = null;
            } else if (data && data.message === 'busy') {
                wait = BUSY_MS; // อีก request กำลังถาม GA อยู่ ไม่ใช่ความล้มเหลว
            } else {
                throw new Error((data && data.message) || 'bad response');
            }
        } catch (e) {
            fails++;
            wait = Math.min(POLL_MS * Math.pow(2, fails), MAX_WAIT_MS); // 4, 8, 10, 10… นาที แล้วกลับมาเองเมื่อ GA หาย
            console.warn('[live-count]', e.message);
        } finally {
            clearTimeout(timer);
            inFlight = false;
        }
        nextAt = Date.now() + wait;
        save();
        window.renderLiveCounts();
    };

    $(function () {
        restore();
        var bar = document.getElementById('live-count-bar');
        if (bar && window.USE_LIVE_COUNT) bar.style.display = 'block'; // จองที่ 1 บรรทัดไว้ก่อน เนื้อหาข้างล่างไม่ขยับตอนเลขมา
        if (bar && typeof IntersectionObserver === 'function') {
            new IntersectionObserver(function (entries) {
                barOnScreen = entries[entries.length - 1].isIntersecting;
                window.refreshLiveCounts();
            }).observe(bar);
        } else {
            barOnScreen = !!bar;
            window.refreshLiveCounts();
        }
        setInterval(window.refreshLiveCounts, TICK_MS);
        document.addEventListener('visibilitychange', window.refreshLiveCounts);
    });
})();
