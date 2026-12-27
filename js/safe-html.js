// safe-html.js — ตัวกรอง/แปลงข้อความเป็น HTML ที่ใช้ร่วมกัน
// ★ ไฟล์นี้ต้องเหมือนกันทุกตัวอักษรใน MDKKUQUIZREAL/js และ MDKKUQUIZDATABASE/js — แก้แล้วคัดลอกไปอีกฝั่งด้วย
// ต้องโหลดหลัง purify.min.js และก่อน config.js / db.js / api.js
//
// ข้อสอบมี HTML/SVG จริงปนอยู่ และถูกแสดงด้วย .html() หลายสิบจุด จึงกรองที่ "ทางเข้า" (cleanDeep ใน getCacheDB,
// fetchGAS, sendWithRetry, Supabase fetch) แทนการไล่แก้ทุกจุด. ข้อความที่ไม่มีโค้ดอันตรายจะได้ string เดิมกลับไปทุกตัวอักษร:
//   - คำตอบเทียบกับตัวเลือกด้วย === และหน้าแก้ไขบันทึกค่ากลับลงฐานข้อมูล
//   - "pH <pKa" หน้าตาเหมือน tag แต่ไม่ใช่ ห้ามหาย
// cleanDeep กันได้เฉพาะ tag — ค่าที่ใส่ใน attribute (title="...", onclick="f('...')") ต้องใช้ escHtml เสมอ

(function () {
    var RISKY_TAGS = /^(script|iframe|frame|frameset|object|embed|applet|link|meta|base|form|input|button|textarea|select|foreignobject|animate|set|template|noscript|noembed|noframes|xmp|plaintext|portal|handler|listener)$/i;
    var URL_ATTRS = /^(href|xlink:href|src|srcset|action|formaction|data|poster|background|from|to|values|by)$/i;

    function riskyAttr(name, value) {
        var v = String(value || '');
        if (/^on/i.test(name) || /^srcdoc$/i.test(name)) return true;
        // attribute ที่มี < > ข้างใน: ถ้าโค้ดปลายทางแทรก <mark>/<br> ลงใน string จะหลุดออกจาก attribute ได้
        if (/[<>]/.test(v)) return true;
        return URL_ATTRS.test(name) && /^(javascript|vbscript|data):/i.test(v.replace(/[\u0000-\u0020\u00a0]/g, ''));
    }

    function riskyRemoval(r) {
        if (r.attribute) return riskyAttr(r.attribute.name, r.attribute.value);
        var el = r.element;
        if (!el || el.nodeType !== 1) return false;
        if (RISKY_TAGS.test(el.nodeName)) return true;
        return Array.prototype.some.call(el.attributes || [], function (a) { return riskyAttr(a.name, a.value); });
    }

    var hooked = false;
    function purify(s) {
        if (!hooked) {
            window.DOMPurify.addHook('uponSanitizeAttribute', function (node, ev) {
                if (/[<>]/.test(ev.attrValue)) ev.keepAttr = false;
            });
            hooked = true;
        }
        // FORCE_BODY: ไม่งั้น <script>/<style> ที่อยู่หน้าสุดถูกย้ายไป <head> แล้วหายไปโดยไม่ลงบันทึกใน removed
        return window.DOMPurify.sanitize(s, { FORCE_BODY: true, FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select'] });
    }

    function cleanPart(s) {
        // tag จัดรูปแบบเปล่าๆ ไม่มี attribute ปลอดภัยอยู่แล้ว — ไม่ต้องเสียเวลา parse
        var rest = s.replace(/<\/?(?:b|i|u|br|p|em|strong|sub|sup|ul|ol|li)\s*\/?>/gi, '');
        if (!/<[a-z!\/?]/i.test(rest)) return s;
        if (!window.DOMPurify || !window.DOMPurify.isSupported) return s.replace(/</g, '&lt;');
        var out = purify(s);
        return window.DOMPurify.removed.some(riskyRemoval) ? out : s;
    }

    // กรองแยกทีละส่วนของ /// เพื่อให้ตัวเลือกใน choices กับ answer ได้ผลเหมือนกัน
    window.cleanHtml = function (s) {
        if (typeof s !== 'string' || s.indexOf('<') === -1) return s;
        return s.split('///').map(cleanPart).join('///');
    };

    // กรองทุก string ใน JSON (แก้ในที่เดิม คืนตัวเดิม)
    window.cleanDeep = function (v) {
        if (typeof v === 'string') return window.cleanHtml(v);
        if (!v || typeof v !== 'object') return v;
        if (!Array.isArray(v) && Object.prototype.toString.call(v) !== '[object Object]') return v; // Blob, Date, Map, ...
        for (var k in v) {
            var x = v[k];
            if (typeof x === 'string') { if (x.indexOf('<') !== -1) v[k] = window.cleanHtml(x); }
            else if (x && typeof x === 'object') window.cleanDeep(x);
        }
        return v;
    };

    // ข้อความธรรมดา → ใส่ใน HTML หรือ attribute ที่ครอบด้วย " หรือ ' ได้
    window.escHtml = function (s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    };

    // ค่าที่อยู่ใน string ของ handler: onclick="f('${escJs(x)}')" — HTML ถูก decode ก่อน JS อ่าน จึงต้อง escape สองชั้น
    window.escJs = function (s) {
        return window.escHtml(String(s == null ? '' : s).replace(/[\\'"<>\u2028\u2029\n\r]/g, function (c) {
            return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4);
        }));
    };

    // URL ที่จะไปอยู่ใน src="..." / onclick="f('...')" — encode ตัวที่ใช้หลุดออกจาก string ได้ และไม่รับ scheme ที่รันโค้ด
    window.safeUrl = function (u) {
        var s = String(u == null ? '' : u);
        if (/^(javascript|vbscript|data:text)/i.test(s.replace(/[\u0000-\u0020\u00a0]/g, ''))) return '';
        return s.replace(/["'<>`\\]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); });
    };
})();

window.parseExplain = function (explainRaw) {
    if (!explainRaw) return { text: "", media: [] };
    const parts = explainRaw.split('///').map(s => s.trim());
    return {
        text: parts[0] || "",
        media: parts.slice(1).filter(Boolean)
    };
};

// แปลง Markdown จาก AI เป็น HTML แบบปลอดภัย (whitelist tags, ไม่มี attribute ใดๆ)
// ลำดับสำคัญ: ดึง code ออกก่อน → ดึงสูตรคณิต ($...$) → escape ทั้งหมด → parse markdown → คืน code/math กลับ
window.renderMarkdownSafe = function (mdText) {
    if (mdText == null) return '';
    var text = String(mdText).replace(/\r\n/g, '\n');

    var escapeHtml = function (s) {
        return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    };

    var codeStore = [];
    var mathStore = [];
    var htmlStore = [];

    text = text.replace(/```[\w-]*\n?([\s\S]*?)```/g, function (_m, code) {
        codeStore.push({ block: true, code: code.replace(/\n$/, '') });
        return '\u0000C' + (codeStore.length - 1) + '\u0000';
    });
    text = text.replace(/`([^`\n]+)`/g, function (_m, code) {
        codeStore.push({ block: false, code: code });
        return '\u0000C' + (codeStore.length - 1) + '\u0000';
    });
    // เก็บสูตรทั้ง delimiter ไว้ — KaTeX (renderAllMath) จะอ่านจาก textContent หลัง insert
    text = text.replace(/\$\$[\s\S]+?\$\$/g, function (m) {
        mathStore.push(m);
        return '\u0000M' + (mathStore.length - 1) + '\u0000';
    });
    text = text.replace(/\$[^$\n]+?\$/g, function (m) {
        mathStore.push(m);
        return '\u0000M' + (mathStore.length - 1) + '\u0000';
    });

    // เก็บ legacy HTML tags (b/i/br/u/sup/sub/span) — DB มี tag จริงปนมากับคำอธิบาย
    // เก็บเฉพาะชื่อ tag ทิ้ง attribute ทั้งหมด (กัน onclick/onerror ที่มากับข้อความ AI)
    text = text.replace(/<(\/?)(b|i|br|u|sup|sub|span)\b[^>]*>/gi, function (_m, slash, tag) {
        htmlStore.push('<' + slash + tag.toLowerCase() + '>');
        return "___HTML_TAG_" + (htmlStore.length - 1) + "___";
    });

    text = escapeHtml(text);

    text = text.replace(/___HTML_TAG_(\d+)___/g, function (_m, n) {
        return htmlStore[+n];
    });

    var inlineMd = function (s) {
        return s
            .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
            .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
            .replace(/(^|\s)_([^_\n]+)_/g, '$1<em>$2</em>')
            .replace(/~~([^~]+)~~/g, '<del>$1</del>');
    };

    var lines = text.split('\n');
    var out = [];
    var para = [];
    var flushPara = function () {
        if (para.length) out.push('<p>' + inlineMd(para.join('<br>')) + '</p>');
        para = [];
    };

    var i = 0;
    while (i < lines.length) {
        var trimmed = lines[i].trim();

        if (!trimmed) { flushPara(); i++; continue; }

        // code block ที่อยู่บรรทัดเดี่ยว — วางนอก <p> กัน nesting เพี้ยน
        var soloCode = trimmed.match(/^\u0000C(\d+)\u0000$/);
        if (soloCode && codeStore[+soloCode[1]].block) { flushPara(); out.push(trimmed); i++; continue; }

        if (/^#{1,3}\s+/.test(trimmed)) {
            flushPara();
            var tag = trimmed.match(/^(#{1,3})/)[1].length >= 3 ? 'h5' : 'h4';
            out.push('<' + tag + '>' + inlineMd(trimmed.replace(/^#{1,3}\s+/, '')) + '</' + tag + '>');
            i++; continue;
        }
        if (/^---+$/.test(trimmed)) { flushPara(); out.push('<hr>'); i++; continue; }
        if (/^&gt;\s?/.test(trimmed)) {
            flushPara();
            var bq = [];
            while (i < lines.length && /^&gt;\s?/.test(lines[i].trim())) {
                bq.push(lines[i].trim().replace(/^&gt;\s?/, ''));
                i++;
            }
            out.push('<blockquote>' + inlineMd(bq.join('<br>')) + '</blockquote>');
            continue;
        }
        if (/^[-*]\s+/.test(trimmed) || /^\d+[.)]\s+/.test(trimmed)) {
            flushPara();
            var ordered = /^\d+[.)]\s+/.test(trimmed);
            var itemRe = ordered ? /^\d+[.)]\s+/ : /^[-*]\s+/;
            var items = [];
            while (i < lines.length && itemRe.test(lines[i].trim())) {
                items.push('<li>' + inlineMd(lines[i].trim().replace(itemRe, '')) + '</li>');
                i++;
            }
            out.push(ordered ? '<ol>' + items.join('') + '</ol>' : '<ul>' + items.join('') + '</ul>');
            continue;
        }
        if (/^\|.*\|$/.test(trimmed)) {
            flushPara();
            var rows = [];
            while (i < lines.length && /^\|.*\|$/.test(lines[i].trim())) {
                rows.push(lines[i].trim());
                i++;
            }
            var hasSep = rows.length > 1 && /^\|[\s:|-]+\|$/.test(rows[1]);
            var tableHtml = '<table>';
            rows.forEach(function (row, idx) {
                if (hasSep && idx === 1) return;
                var cellTag = (hasSep && idx === 0) ? 'th' : 'td';
                tableHtml += '<tr>' + row.slice(1, -1).split('|').map(function (c) {
                    return '<' + cellTag + '>' + inlineMd(c.trim()) + '</' + cellTag + '>';
                }).join('') + '</tr>';
            });
            out.push(tableHtml + '</table>');
            continue;
        }

        para.push(trimmed);
        i++;
    }
    flushPara();

    var html = out.join('');
    html = html.replace(/\u0000C(\d+)\u0000/g, function (_m, n) {
        var c = codeStore[+n];
        return c.block
            ? '<pre><code>' + escapeHtml(c.code) + '</code></pre>'
            : '<code>' + escapeHtml(c.code) + '</code>';
    });
    // escape entities ใน math ด้วย — textContent ใน DOM จะกลับเป็นอักขระจริงให้ KaTeX เอง
    html = html.replace(/\u0000M(\d+)\u0000/g, function (_m, n) {
        return escapeHtml(mathStore[+n]);
    });
    return html;
};
