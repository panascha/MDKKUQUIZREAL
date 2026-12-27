// REFACTOR/js/quiz-render.js — Markdown & media rendering

window.renderExplainMediaInQuiz = function (explainRaw, containerSelector) {
    const $container = $(containerSelector);
    $container.empty();
    if (!explainRaw) return;

    const parsed = window.parseExplain(explainRaw);

    // 1. Text Explanation
    if (parsed.text) {
        $container.append(`<div class="explain-text-content" style="margin-top: 10px; font-weight: 500; font-size: 1.15rem; line-height: 1.6; color: var(--color-text);">${window.renderMarkdownSafe(parsed.text)}</div>`);
    }

    // 2. Media container
    if (parsed.media && parsed.media.length > 0) {
        const $mediaDiv = $('<div class="explain-media-group" style="display: flex; flex-direction: column; gap: 10px; margin-top: 10px; width: 100%;"></div>');

        let images = [];
        let pdfs = [];
        let svgs = [];

        parsed.media.forEach(url => {
            const type = window.getMediaType(url);
            if (type === 'pdf') pdfs.push(url);
            else if (type === 'svg') svgs.push(url);
            else images.push(url);
        });

        // SVG rendering
        svgs.forEach(svg => {
            $mediaDiv.append(`<div class="svg-render-area" onclick="viewFullImageSVG(this, event)" style="cursor: pointer; max-height: 200px; width: auto; background: white; border: 1px solid var(--color-border); border-radius: 8px;">${svg}</div>`);
        });

        // Images as simple list/gallery
        if (images.length > 0) {
            const $imgGallery = $('<div class="explain-image-gallery"></div>');
            images.forEach(img => {
                const transformed = window.transformUrl(img);
                $imgGallery.append(`<img src="${transformed}" class="explain-img-thumb" onclick="viewFullImage('${transformed}', event)">`);
            });
            $mediaDiv.append($imgGallery);
        }

        // PDFs as prominent buttons
        pdfs.forEach(pdf => {
            const transformed = window.transformUrl(pdf);
            $mediaDiv.append(`
                <a href="${transformed}" target="_blank" class="btn btn-outline-primary btn-sm" style="display: inline-flex; align-items: center; justify-content: center; gap: 8px; font-weight: 700; font-size: 1.1rem; padding: 8px 16px; border-radius: 8px; text-decoration: none; border: 1.5px solid var(--color-primary); color: var(--color-primary); background: var(--color-primary-pale); transition: all 0.15s;">
                    <i class="fas fa-file-pdf text-danger" style="font-size: 1.4rem;"></i> 📄 เปิดดูเอกสาร PDF ประกอบคำอธิบาย
                </a>
            `);
        });

        $container.append($mediaDiv);
    }
};

/*
   =========================================
   AI Study Assistant — KKU IntelSphere Shared Pool
   (Idea/interested-using-kkuintel.md — v7: per-question only, no RAG)
   =========================================
*/

// โจทย์ (problem): พฤติกรรมเดิมทุกอย่าง (raw HTML ไม่ escape + \n -> <br>) ยกเว้นเมื่อมีแถวคั่น markdown |---|
// -> บล็อกตารางที่ถูกต้องกลายเป็น <table> (เซลล์ถูก escape; คงเฉพาะ b/i/u/sup/sub/br ไม่มี attribute)
// ไม่ผ่าน renderMarkdownSafe (กัน "15." กลายเป็น <ol>)
window.renderProblemHtml = function (problem) {
    var text = String(problem == null ? '' : problem);
    var plain = function (t) { return t.replace(/\n/g, '<br>'); };
    var SEP = /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*\r?$/;
    if (!/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*\r?$/m.test(text)) return plain(text);
    var esc = function (s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
    var cellHtml = function (s) { return esc(s).replace(/&lt;(\/?)(b|i|u|sup|sub|br)&gt;/gi, '<$1$2>'); };
    var cells = function (l) {
        var t = l.trim().replace(/^\|/, '').replace(/\|$/, '');
        return t.replace(/\\\|/g, '\u0001').split('|').map(function (c) { return c.replace(/\u0001/g, '|').trim(); });
    };
    var lines = text.split('\n');
    var parts = [], buf = [], i = 0;
    var flush = function () { if (buf.length) { parts.push(plain(buf.join('\n'))); buf = []; } };
    while (i < lines.length) {
        if (lines[i].indexOf('|') !== -1 && !SEP.test(lines[i]) && i + 1 < lines.length && SEP.test(lines[i + 1])) {
            var head = cells(lines[i]), n = head.length, rows = [], j = i + 2, ok = cells(lines[i + 1]).length === n;
            while (ok && j < lines.length && lines[j].indexOf('|') !== -1 && lines[j].trim() !== '') {
                var c = cells(lines[j]);
                if (c.length > n) ok = false; else rows.push(c);
                j++;
            }
            if (ok) {
                flush();
                var html = '<div class="md-table-wrap"><table class="md-table"><tr>' + head.map(function (h) { return '<th>' + cellHtml(h) + '</th>'; }).join('') + '</tr>';
                rows.forEach(function (c) {
                    while (c.length < n) c.push('');
                    html += '<tr>' + c.map(function (x) { return '<td>' + cellHtml(x) + '</td>'; }).join('') + '</tr>';
                });
                parts.push(html + '</table></div>');
                i = j;
                continue;
            }
        }
        buf.push(lines[i]);
        i++;
    }
    flush();
    return parts.join('');
};

// จำแนกประเภทคำถามนิสิต (keyword heuristic ไทย/อังกฤษ) → ใช้เลือกโมเดลอัตโนมัติ
