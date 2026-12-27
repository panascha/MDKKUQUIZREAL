// ทดสอบตัวกรอง HTML (js/safe-html.js + js/purify.min.js) กับ DOM จริงของ jsdom
//   npm install --no-save --prefix /tmp/t jsdom@26.1.0 && NODE_PATH=/tmp/t/node_modules node tools/safe-html-test.cjs
// ไฟล์นี้ใช้ร่วมกันทั้ง REAL และ DATABASE ให้เหมือนกันทุกตัวอักษร
const { JSDOM } = require('jsdom'), fs = require('fs'), path = require('path'), assert = require('assert');
const js = f => fs.readFileSync(path.join(__dirname, '..', 'js', f), 'utf8');
const w = new JSDOM('<body></body>', { runScripts: 'outside-only' }).window;
w.eval(js('purify.min.js')); w.eval(js('safe-html.js'));
let n=0;const same=s=>{assert.strictEqual(w.cleanHtml(s),s);n++};
const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="100%"><style>.a{fill:red}</style><defs><marker id="m"><path d="M0 0"/></marker></defs><g class="a" transform="translate(1,2)"><rect x="1" y="2" style="fill:#fff"/><text x="1" font-family="Sarabun" text-anchor="middle">pH &lt; 7</text><use href="#m"/></g></svg>';
['ก ข ค','BP <90/60','a < b > c','<b>x</b> H<sub>2</sub>O<br/>','<img src="https://x/y.png?a=1&b=2">','A///<b>B</b>///C','<span style="color:red">x</span>','<table border="1"><tr><td>1</td></tr></table>','Na+ <-> K+',"it's \"q\"",'<a href="https://kku.ac.th" target="_blank">l</a>'].forEach(same);
// "<" ที่ไม่ใช่ tag จริง ต้องอ่านได้ครบเมื่อแสดงผล และกรองซ้ำแล้วไม่เปลี่ยน
const view=h=>{const e=w.document.createElement('div');e.innerHTML=h;return e.textContent};
for(const s of ['pH <pKa และ age <y','<Normal> range','x <T4 y="1"','wt<P3 Ht=P10','(<P 10>) ผิดปกติ','a <','mean2<mean1']){const c=w.cleanHtml(s);assert.strictEqual(view(c),s);assert.strictEqual(w.cleanHtml(c),c);assert.strictEqual(w.cleanHtml('A///'+s),'A///'+c);n++}
// SVG ผ่าน DOMPurify เสมอ: ตัวหนังสือที่ serialize อาจต่าง แต่ element/attribute ต้องครบ
const shape=h=>{const e=w.document.createElement('div');e.innerHTML=h;return [...e.querySelectorAll('*')].map(x=>x.nodeName+[...x.attributes].map(a=>a.name+'='+a.value).sort().join()).join('|')+e.textContent};
for(const s of [svg,svg.replace(/#m|"m"/g,m=>m.replace('m','head')),'<?xml version="1.0"?>'+svg]){assert.strictEqual(shape(w.cleanHtml(s)),shape(s.replace(/^<\?.*?>/,'')));assert.strictEqual(w.cleanHtml(w.cleanHtml(s)),w.cleanHtml(s));n++}
assert.strictEqual(w.cleanHtml('<!-- c -->x'),'x');
const bad=['<img src=x onerror=alert(1)>','<svg onload=alert(1)></svg>','<svg><script>alert(1)</script></svg>','<script>alert(1)</script>','<xss onfocus=alert(1) tabindex=1 autofocus>x</xss>','<a href="javascript:alert(1)">x</a>','<a href="&#106;ava&#10;script:alert(1)">x</a>','<iframe srcdoc="<script>1</script>"></iframe>','<svg><animate attributeName=href values=javascript:alert(1) /></svg>','<svg><a xlink:href="javascript:alert(1)"><text>x</text></a></svg>','<svg><foreignObject><img src=x onerror=alert(1)></foreignObject></svg>','<svg><use href="data:image/svg+xml,<svg onload=alert(1)>"/></svg>','<b title="x <img src=x onerror=alert(1)>">y</b>','<noscript><p title="</noscript><img src=x onerror=alert(1)>">','<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">','<details open ontoggle=alert(1)>','<IMG SRC=x OnErRoR=alert(1)','<img src=x onerror=alert(1) ','<form action=javascript:alert(1)><button>x','<!--><img src=x onerror=alert(1)>','<y/onmouseover=alert(1)>zz',
  // หลุดตัวกรองรุ่นแรก (คืน string เดิมเมื่อ DOMPurify ไม่รายงานว่าลบของอันตราย)
  '<desc><img src=x onerror=alert(1)></desc>','<metadata><img src=x onerror=alert(1)></metadata>','<img src=x ///onerror=alert(1)>','<img src=x ///onerror=alert(1)///>','<img src=x onerror=alert(1)//','<img src=x title=">" onerror=alert(1) ','<?\n<img src=x onerror=alert(1)>','<!\n<img src=x onerror=alert(1)>','</\n<img src=x onerror=alert(1)>','<!--\n--><img src=x onerror=alert(1)>','<b\nonclick=alert(1)>x</b>','<a href=" javascript:alert(1)">x</a>','<a href="javascript&colon;alert(1)">x</a>','<span style="a" onclick=alert(1)>x</span>','<svg><use href="https://evil/x.svg#a"/></svg>'];
const exec=h=>{const e=w.document.createElement('div');e.innerHTML=h;return [...e.querySelectorAll('*')].some(x=>/^(script|iframe|form|foreignobject|animate)$/i.test(x.nodeName)||[...x.attributes].some(a=>/^on/i.test(a.name)||/^\s*(java\s*script|data:image\/svg)/i.test(a.value)))};
for(const b of bad){for(const s of [b,'A///'+b+'///C',b.toUpperCase().includes('SVG')?b:'ข้อความ\n'+b]){const c=w.cleanHtml(s);assert(!exec(c),s+' => '+c);
  assert(!exec(c.replace(/\n/g,'<br>').replace(/x/g,'<mark class="h">x</mark>')),'post-processed '+s);assert.strictEqual(w.cleanHtml(c),c,'idempotent '+s);n++}}
// ผลที่กรองแล้วถูกเอาไปต่อ/ตัด/แทรกที่ปลายทาง ต้องไม่กลับมาเป็นโค้ด
for(const b of bad){const c=w.cleanHtml(b);
  for(const h of ['<div>'+c+'</div>','<p>'+c+' src=x onerror=alert(1) </p>',c.split('///').join(''),c.split('///').map(p=>'<label>'+p+'</label>').join('')])assert(!exec(h),'in template '+b+' => '+h);n++}
for(const [a,b] of [['<img',' src=x onerror=alert(1)>'],['<','img src=x onerror=alert(1)>'],['<img src=x ','onerror=alert(1) >']]){assert(!exec(w.cleanHtml(a)+w.cleanHtml(b)));assert(!exec(w.cleanHtml(a+'///'+b).split('///').join('')));n++}
// สุ่มประกอบชิ้นส่วน (seed คงที่) แล้วตรวจทุกบริบท
{let r=7;const rnd=k=>(r=(r*1103515245+12345)&0x7fffffff)%k;const bits=['<','>','"',"'",'/','///','\n',' ','=','x','<b','</b>','<img src=x','onerror=alert(1)',' onclick=alert(1) ','<svg>','</svg>','<desc>','<style>','</style>','<title>','</title>','<!--','-->','<?','<!','<a href="','javascript:alert(1)','&quot;','&lt;','<math>','<mtext>','<table>','<p title="','<P 10','<![CDATA[',']]>'];
for(let i=0;i<4000;i++){let s='';for(let k=2+rnd(9);k--;)s+=bits[rnd(bits.length)];const c=w.cleanHtml(s);
  for(const h of [c,'<div>'+c+'</div>',c.replace(/\n/g,'<br>'),c.split('///').join(''),c.replace(/x/g,'<mark class="h">x</mark>')])assert(!exec(h),'fuzz '+JSON.stringify(s)+' => '+JSON.stringify(h))}n++}
const parts=w.cleanHtml('<svg onload=alert(1)><path d="M0"/></svg>///B').split('///');assert.strictEqual(parts[0],w.cleanHtml('<svg onload=alert(1)><path d="M0"/></svg>'));
const o={a:[{q:'<img src=x onerror=1>',n:1,z:null,ok:'<b>k</b>'}],s:'t'};assert.strictEqual(w.cleanDeep(o),o);assert(!/onerror/.test(JSON.stringify(o)));assert.strictEqual(o.a[0].ok,'<b>k</b>');
assert.strictEqual(w.escHtml(`<a b="c" d='e'>&`),'&lt;a b=&quot;c&quot; d=&#39;e&#39;&gt;&amp;');
assert.strictEqual(w.safeUrl('https://lh3.googleusercontent.com/d/ab_c-1=w1000'),'https://lh3.googleusercontent.com/d/ab_c-1=w1000');
assert(!/["'<>]/.test(w.safeUrl(`https://x/');alert(1)//"><img>`)));assert.strictEqual(w.safeUrl(' java\nscript:alert(1)'),'');
assert.strictEqual(w.safeUrl('https://x/a?b=1&c=2&copy=3&amp;d=4'),'https://x/a?b=1&c=2&copy=3&d=4');
for(const u of ["http://x/a.png?&#39;);alert(1);//","http://x/&quot;+alert(1)+&quot;",'http://x/&#x27;);alert(1)//','http://x/&apos;);alert(1)//','http://x/&amp;#39;);alert(1)//','http://x/&quot onerror=alert(1) ','http://x/&bsol;']){const s=w.safeUrl(u),e=w.document.createElement('div');e.innerHTML='<b onclick="f(\''+s+'\')" title="'+s+'"></b>';
  const h=e.firstChild.getAttribute('onclick');assert.strictEqual(h,"f('"+s+"')",u);assert(!/["'\\]/.test(s));assert.strictEqual(w.safeUrl(s),s);n++}
for(const x of ["a'b",'a\\','"><img>','&#39;);alert(1)//',"');alert(1)//",'ก\n<b>']){const e=w.document.createElement('div');e.innerHTML='<b onclick="r(\''+w.escJs(x)+'\')"></b>';let got;new Function('r',e.firstChild.getAttribute('onclick'))(v=>got=v);assert.strictEqual(got,x);n++}
console.log('safe-html-test: ' + n + ' passed');
