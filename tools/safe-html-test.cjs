// ทดสอบตัวกรอง HTML (js/safe-html.js + js/purify.min.js) กับ DOM จริงของ jsdom
//   npm install --no-save --prefix /tmp/t jsdom@26.1.0 && NODE_PATH=/tmp/t/node_modules node tools/safe-html-test.cjs
// ไฟล์นี้ใช้ร่วมกันทั้ง REAL และ DATABASE ให้เหมือนกันทุกตัวอักษร
const { JSDOM } = require('jsdom'), fs = require('fs'), path = require('path'), assert = require('assert');
const js = f => fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8');
const w = new JSDOM('<body></body>', { runScripts: 'outside-only' }).window;
w.eval(js('purify.min.js')); w.eval(js('safe-html.js'));
let n=0;const same=s=>{assert.strictEqual(w.cleanHtml(s),s);n++};
const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="100%"><style>.a{fill:red}</style><defs><marker id="m"><path d="M0 0"/></marker></defs><g class="a" transform="translate(1,2)"><rect x="1" y="2" style="fill:#fff"/><text x="1" font-family="Sarabun" text-anchor="middle">pH &lt; 7</text><use href="#m"/></g></svg>';
['ก ข ค','pH <pKa และ age <y','BP <90/60','a < b > c','<b>x</b> H<sub>2</sub>O<br/>','<Normal> range','<img src="https://x/y.png">',svg,'A///'+svg+'///C','<!-- c -->x','<span style="color:red">x</span>','<table border="1"><tr><td>1</td></tr></table>','x <T4 y="1"','Na+ <-> K+',"it's \"q\"",'<a href="https://kku.ac.th" target="_blank">l</a>'].forEach(same);
const bad=['<img src=x onerror=alert(1)>','<svg onload=alert(1)></svg>','<svg><script>alert(1)</script></svg>','<script>alert(1)</script>','<xss onfocus=alert(1) tabindex=1 autofocus>x</xss>','<a href="javascript:alert(1)">x</a>','<a href="&#106;ava&#10;script:alert(1)">x</a>','<iframe srcdoc="<script>1</script>"></iframe>','<svg><animate attributeName=href values=javascript:alert(1) /></svg>','<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>','<svg><foreignObject><img src=x onerror=alert(1)></foreignObject></svg>','<svg><use href="data:image/svg+xml,<svg onload=alert(1)>"/></svg>','<b title="x <img src=x onerror=alert(1)>">y</b>','<noscript><p title="</noscript><img src=x onerror=alert(1)>">','<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">','<details open ontoggle=alert(1)>','<IMG SRC=x OnErRoR=alert(1)','<img src=x onerror=alert(1) ','<form action=javascript:alert(1)><button>x','<!--><img src=x onerror=alert(1)>','<y/onmouseover=alert(1)>zz'];
const exec=h=>{const e=w.document.createElement('div');e.innerHTML=h;return [...e.querySelectorAll('*')].some(x=>/^(script|iframe|form|foreignobject|animate)$/i.test(x.nodeName)||[...x.attributes].some(a=>/^on/i.test(a.name)||/^\s*(java\s*script|data:image\/svg)/i.test(a.value)))};
for(const b of bad){for(const s of [b,'A///'+b+'///C',b.toUpperCase().includes('SVG')?b:'ข้อความ\n'+b]){const c=w.cleanHtml(s);assert(!exec(c),s+' => '+c);
  assert(!exec(c.replace(/\n/g,'<br>').replace(/x/g,'<mark class="h">x</mark>')),'post-processed '+s);assert.strictEqual(w.cleanHtml(c),c,'idempotent '+s);n++}}
const parts=w.cleanHtml('<svg onload=alert(1)><path d="M0"/></svg>///B').split('///');assert.strictEqual(parts[0],w.cleanHtml('<svg onload=alert(1)><path d="M0"/></svg>'));
const o={a:[{q:'<img src=x onerror=1>',n:1,z:null,ok:'<b>k</b>'}],s:'t'};assert.strictEqual(w.cleanDeep(o),o);assert(!/onerror/.test(JSON.stringify(o)));assert.strictEqual(o.a[0].ok,'<b>k</b>');
assert.strictEqual(w.escHtml(`<a b="c" d='e'>&`),'&lt;a b=&quot;c&quot; d=&#39;e&#39;&gt;&amp;');
assert.strictEqual(w.safeUrl('https://lh3.googleusercontent.com/d/ab_c-1=w1000'),'https://lh3.googleusercontent.com/d/ab_c-1=w1000');
assert(!/["'<>]/.test(w.safeUrl(`https://x/');alert(1)//"><img>`)));assert.strictEqual(w.safeUrl(' java\nscript:alert(1)'),'');
for(const x of ["a'b",'a\\','"><img>','&#39;);alert(1)//',"');alert(1)//",'ก\n<b>']){const e=w.document.createElement('div');e.innerHTML='<b onclick="r(\''+w.escJs(x)+'\')"></b>';let got;new Function('r',e.firstChild.getAttribute('onclick'))(v=>got=v);assert.strictEqual(got,x);n++}
console.log('safe-html-test: ' + n + ' passed');
