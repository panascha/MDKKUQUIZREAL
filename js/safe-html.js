// safe-html.js — ตัวกรอง/แปลงข้อความเป็น HTML ที่ใช้ร่วมกัน
// ★ ไฟล์นี้ต้องเหมือนกันทุกตัวอักษรใน MDKKUQUIZREAL/js และ MDKKUQUIZDATABASE/js — แก้แล้วคัดลอกไปอีกฝั่งด้วย
// ต้องโหลดหลัง purify.min.js และก่อน config.js / db.js / api.js
//
// ข้อสอบมี HTML/SVG จริงปนอยู่ และถูกแสดงด้วย .html() หลายสิบจุด จึงกรองที่ "ทางเข้า" (cleanDeep ใน getCacheDB,
// fetchGAS, sendWithRetry, Supabase fetch) แทนการไล่แก้ทุกจุด. ผลของ cleanHtml มีได้ 2 แบบเท่านั้น:
//   1. ทุก tag ผ่าน SIMPLE_TAG (HTML จัดหน้าทั่วไป, attribute ใน list) → string เดิม
//   2. นอกนั้น → ผลลัพธ์ของ DOMPurify เสมอ (ห้ามคืนของเดิมโดยดูว่า DOMPurify ลบอะไร: มันไม่รายงานครบ)
// "<" ที่ไม่ได้เปิด tag จริง ("pH <pKa", "<Normal>") หรือ tag ที่ไม่มี ">" ปิด กลายเป็น &lt; — แสดงผลเป็นข้อความตามเดิม
// และต่อกับ string อื่นหรือ /// แล้วไม่กลายเป็น tag. answer กับ choices ผ่านฟังก์ชันเดียวกันจึงยังเทียบกันด้วย === ได้
// cleanDeep กันได้เฉพาะ tag — ค่าที่ใส่ใน attribute (title="...", onclick="f('...')") ต้องใช้ escHtml เสมอ

(function () {
    // ชื่อ tag ที่มีจริง ชื่ออื่นถือเป็นข้อความ. ขาดชื่อไหนไป = tag นั้นแสดงเป็นตัวหนังสือ ไม่ใช่ช่องโหว่
    var KNOWN = {};
    ('a abbr acronym address applet area article aside audio b base basefont bdi bdo big blink blockquote body br button canvas ' +
     'caption center cite code col colgroup command content data datalist dd del details dfn dialog dir div dl dt element em ' +
     'embed fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe ' +
     'image img input ins kbd label legend li link main map mark marquee math menu menuitem meta meter nav nobr noembed noframes ' +
     'noscript object ol optgroup option output p param picture plaintext pre progress q rp rt ruby s samp script section select ' +
     'shadow slot small source spacer span strike strong style sub summary sup svg table tbody td template textarea tfoot th ' +
     'thead time title tr track tt u ul var video wbr xmp ' +
     'altglyph animate animatecolor animatemotion animatetransform circle clippath cursor defs desc ellipse filter flowroot ' +
     'foreignobject g glyph glyphref hatch hkern image line lineargradient marker mask mesh metadata mpath path pattern polygon ' +
     'polyline radialgradient rect set solidcolor stop switch symbol text textpath tref tspan use view vkern ' +
     'mi mn mo ms mtext mrow mfrac msqrt mroot msub msup msubsup munder mover munderover mtable mtr mtd mspace mstyle mpadded ' +
     'mphantom menclose mfenced semantics annotation').split(' ').forEach(function (n) { KNOWN[n] = 1; });

    var ATTR = '\\s+[a-z][a-z-]*(?:\\s*=\\s*(?:"[^"<>]*"|\'[^\'<>]*\'|[^\\s"\'<>=`]+))?';
    var SIMPLE_TAG = new RegExp('^</?(?:b|i|u|s|br|p|em|strong|sub|sup|ul|ol|li|span|div|table|thead|tbody|tr|td|th|hr|h[1-6]|' +
        'img|a|small|big|mark|font|center|code|pre|blockquote|del)((?:' + ATTR + ')*)\\s*/?>', 'i');
    var SIMPLE_ATTR = /^(style|class|alt|title|width|height|border|colspan|rowspan|align|valign|cellpadding|cellspacing|color|size|face|loading|target|rel|src|href)$/i;
    // ไม่มี : และ & = path ธรรมดา (javascript: และ &#106;avascript: จึงไม่ผ่าน)
    var SIMPLE_URL = /^(?:https?:\/\/.*|data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+\/=\s]*|[^:&\u0000-\u001f]*)$/i;

    function simpleAttrs(attrs) {
        var re = /([a-z][a-z-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+)))?/gi, m;
        while ((m = re.exec(attrs))) {
            if (!SIMPLE_ATTR.test(m[1])) return false;
            if (/^(src|href)$/i.test(m[1]) && !SIMPLE_URL.test(m[2] || m[3] || m[4] || '')) return false;
        }
        return true;
    }

    var hooked = false;
    function purify(s) {
        if (!hooked) {
            window.DOMPurify.addHook('uponSanitizeAttribute', function (node, ev) {
                var svg = node.namespaceURI === 'http://www.w3.org/2000/svg';
                // attribute ที่มี < > ข้างใน: ถ้าโค้ดปลายทางแทรก <mark>/<br> ลงใน string จะหลุดออกจาก attribute ได้
                if (/[<>]/.test(ev.attrValue)) ev.keepAttr = false;
                // <use> อ้างได้เฉพาะของใน SVG เดียวกัน
                else if (/^use$/i.test(node.nodeName) && /href$/i.test(ev.attrName) && !/^\s*#/.test(ev.attrValue)) ev.keepAttr = false;
                // DOMPurify ตัด id ที่ชนกับชื่อใน document (เช่น marker id="head") ทำให้ลูกศรหาย; id ใน SVG ทับ document.* ไม่ได้
                else if (svg && ev.attrName === 'id') ev.forceKeepAttr = true;
            });
            hooked = true;
        }
        // FORCE_BODY: ไม่งั้นช่องว่าง/<style> ที่อยู่หน้าสุดหาย
        return window.DOMPurify.sanitize(s, {
            FORCE_BODY: true, ADD_TAGS: ['use'], ADD_ATTR: ['target'],
            FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select']
        });
    }

    function cleanPart(s) {
        if (s.indexOf('<') === -1) return s;
        if (!window.DOMPurify || !window.DOMPurify.isSupported) return s.replace(/</g, '&lt;');
        var out = '', from = 0, simple = true, lastGt = s.lastIndexOf('>'), at;
        while ((at = s.indexOf('<', from)) !== -1) {
            out += s.slice(from, at);
            from = at + 1;
            var next = s.charAt(from);
            // "<" ท้าย string ต่อกับ string ถัดไปเป็น tag ได้; "< 5" กับ "<90" ไม่มีทางเป็น tag
            if (next && !/[a-z\/!?]/i.test(next)) { out += '<'; continue; }
            var head = s.substr(at, 40);
            var name = /^<\/?([a-z][^\s\/>]*)/i.exec(head);
            var real = at < lastGt && (name ? KNOWN.hasOwnProperty(name[1].toLowerCase()) : /^<(!--|!doctype|!\[CDATA\[|\?xml)/i.test(head));
            if (/^<[a-z][^\s\/>]*\s+[^\sa-z\/>]/i.test(head)) real = false; // "<P 10>" = เปอร์เซ็นไทล์
            if (!real) { out += '&lt;'; continue; }
            var m = simple && SIMPLE_TAG.exec(s.slice(at, s.indexOf('>', at) + 1));
            if (m && simpleAttrs(m[1])) { out += m[0]; from = at + m[0].length; }
            else { simple = false; out += '<'; }
        }
        out += s.slice(from);
        return simple ? out : purify(out);
    }

    // กรองแยกทีละส่วนของ /// เพื่อให้ตัวเลือกใน choices กับ answer ได้ผลเหมือนกัน
    // ทุกส่วนที่กรองแล้วไม่มี tag ค้าง จึงต่อกลับแบบไหนก็ไม่เกิด tag ใหม่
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
    // &#39; / &quot; ใน attribute ถูกแปลงเป็นเครื่องหมายคำพูดก่อน JS อ่าน จึง encode & ที่ขึ้นต้น entity ด้วย (& คั่น query คงเดิม)
    window.safeUrl = function (u) {
        var s = String(u == null ? '' : u).replace(/&(?:amp;)+/gi, '&');
        if (/^(javascript|vbscript|data:text)/i.test(s.replace(/[\u0000-\u0020\u00a0]/g, ''))) return '';
        return s.replace(/&(?=#|[a-z][a-z0-9]*;|(?:quot|lt|gt)(?![a-z0-9=]))/gi, '%26')
            .replace(/["'<>`\\]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); });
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
