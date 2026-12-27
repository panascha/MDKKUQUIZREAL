// dialogs.js — พฤติกรรมร่วมของหน้าต่างทุกบาน: โฟกัสเข้า/ออก, Esc ปิดบานบนสุด, ชื่อสำหรับโปรแกรมอ่านจอ
// หน้าต่างใหม่ไม่ต้องเขียนอะไรเพิ่ม แค่ใช้ class ตาม DIALOGS และใส่ data-dialog-close ที่ปุ่มปิดของมันเอง
// data-dialog-form = ฟอร์มที่มีค่านอกจากข้อความ (ดาว รูป ตัวเลือก) แตะแล้ว Esc จะไม่ปิด / data-dialog-filter = ช่องค้นหา ไม่นับเป็นงานค้าง

(function () {
    const DIALOGS = '.modal-card, .study-overlay, #similar-report-overlay, #pending-reports-overlay';
    const TEXT_FIELDS = ':is(textarea, input[type="text"], input[type="number"], input:not([type])):not([data-dialog-filter])';
    const stack = [];   // บานที่เปิดอยู่ เรียงตามลำดับที่เปิด: { el, opener, typed: Map(ช่อง → ค่าตอนเริ่มโฟกัส), unsaved }
    const watched = new WeakSet();
    let lastOutside = null;

    const shown = el => el.isConnected && getComputedStyle(el).display !== 'none';
    const top = () => stack[stack.length - 1];

    // toast มุมจอก็เป็น Swal แต่ไม่ได้บังหน้าต่าง จึงไม่นับ
    function messageBoxOpen() {
        const popup = typeof Swal !== 'undefined' && Swal.getPopup();
        return !!popup && popup.classList.contains('swal2-modal');
    }

    window.isDialogOpen = () => messageBoxOpen() || stack.some(d => shown(d.el));

    function nameDialog(el) {
        el.setAttribute('role', 'dialog');
        if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) return;
        const heading = el.querySelector('h1, h2, h3, h4, h5, h6');
        if (!heading) return;
        if (!heading.id) heading.id = el.id + '-heading';
        el.setAttribute('aria-labelledby', heading.id);
    }

    function opened(el) {
        const active = document.activeElement;
        const usable = active && active !== document.body && !el.contains(active) && !active.closest('.swal2-container');
        stack.push({ el, opener: usable ? active : lastOutside, typed: new Map(), unsaved: false });
        nameDialog(el);
        // ฟอร์มที่โฟกัสช่องเองทันทีที่เปิด: focusin มาก่อนบานนี้เข้า stack
        if (el.contains(active) && active.matches(TEXT_FIELDS)) top().typed.set(active, active.value);
        if (el.contains(active)) return;
        el.tabIndex = -1;
        el.focus({ preventScroll: true });
    }

    function closed(entry) {
        stack.splice(stack.indexOf(entry), 1);
        const active = document.activeElement;
        if (active && active !== document.body && !entry.el.contains(active)) return;
        let target = entry.opener;
        // ปุ่มในเมนูน้องซูชิถูกซ่อนไปแล้วเมื่อเมนูปิด
        if (target && !target.checkVisibility() && target.closest('#assistive-wrap')) target = document.getElementById('assistive-touch-trigger');
        if (top() && !(target && top().el.contains(target))) target = top().el;
        if (target && target.isConnected) target.focus({ preventScroll: true });
    }

    function sync(el) {
        const entry = stack.find(d => d.el === el);
        if (shown(el)) { if (!entry) opened(el); }
        else if (entry) closed(entry);
    }

    const styleObserver = new MutationObserver(records => new Set(records.map(r => r.target)).forEach(sync));

    function watch(el) {
        if (watched.has(el)) return;
        watched.add(el);
        styleObserver.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
        sync(el);
    }

    document.querySelectorAll(DIALOGS).forEach(watch);
    // study-sets.js กับ pending-reports.js เพิ่งสร้างหน้าต่างของตัวเองตอนเปิดครั้งแรก
    new MutationObserver(records => records.forEach(r => r.addedNodes.forEach(n => {
        if (n.nodeType === 1 && n.matches(DIALOGS)) watch(n);
    }))).observe(document.body, { childList: true });

    document.addEventListener('focusin', e => {
        const el = e.target;
        const dialog = el.closest(DIALOGS);
        if (!dialog) {
            // Safari ไม่โฟกัสปุ่มที่แตะ ถ้าจำช่องพิมพ์ไว้ ปิดหน้าต่างแล้วโฟกัสจะเด้งไปช่องค้นหา
            if (!el.closest('.swal2-container')) lastOutside = el.matches('input, textarea, select') ? null : el;
            return;
        }
        const entry = stack.find(d => d.el === dialog);
        if (entry && el.matches(TEXT_FIELDS) && !entry.typed.has(el)) entry.typed.set(el, el.value);
    });

    window.markDialogUnsaved = el => {
        sync(el);
        const entry = stack.find(d => d.el === el);
        if (entry) entry.unsaved = true;
    };

    function touched(e) {
        const form = e.target.closest('[data-dialog-form]');
        if (!form || e.target.closest('[data-dialog-close]') || e.target.matches(TEXT_FIELDS)) return;
        if (e.type === 'change' || e.target.closest('button, label, [role="button"], [onclick], [id^="review-star"]')) window.markDialogUnsaved(form);
    }
    document.addEventListener('click', touched, true);
    document.addEventListener('change', touched, true);

    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || e.isComposing || !top() || messageBoxOpen()) return;
        const { el, typed, unsaved } = top();
        const closeBtn = el.querySelector('[data-dialog-close]');
        if (!closeBtn) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        const pending = unsaved || [...typed].some(([field, before]) => field.isConnected && field.value !== before);
        if (pending) window.bgToast.fire({ icon: 'info', title: 'มีข้อมูลที่กรอกค้างไว้ กดปุ่มปิดในหน้าต่างถ้าต้องการปิด' });
        else closeBtn.click();
    }, true);
})();
