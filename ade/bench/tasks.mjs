// Deliberately small, deterministic fixtures for exercising the ADE workflow.
// The verifier lives outside each candidate's working tree.
export const tasks=[
 {
  id:'money-zero-quantity', kind:'small-fix',
  prompt:'Treat an explicit quantity of zero as zero. Preserve the default quantity of one when omitted.',
  base:{'index.cjs':'exports.total=items=>items.reduce((sum,x)=>sum+x.cents*(x.quantity||1),0);\n'},
  reference:{'index.cjs':'exports.total=items=>items.reduce((sum,x)=>sum+x.cents*(x.quantity??1),0);\n'},
  distractor:{'index.cjs':'exports.total=items=>items.reduce((sum,x)=>sum+x.cents*x.quantity,0);\n'},
  checks:[['total',[[{cents:199,quantity:0}]],0],['total',[[{cents:199}]],199],['total',[[{cents:199,quantity:2},{cents:3}]],401]],
 },
 {
  id:'dedupe-cross-module',kind:'cross-file',
  prompt:'Return unique labels in first-seen order, trimming whitespace and matching case-insensitively while preserving the first spelling. Ignore blank labels.',
  base:{'index.cjs':"const {clean}=require('./normalize.cjs');\nexports.labels=xs=>xs.map(clean);\n",'normalize.cjs':'exports.clean=s=>s;\n'},
  reference:{'index.cjs':"const {clean}=require('./normalize.cjs');\nexports.labels=xs=>{const seen=new Set();return xs.map(clean).filter(s=>{const k=s.toLowerCase();if(!k||seen.has(k))return false;seen.add(k);return true;});};\n",'normalize.cjs':'exports.clean=s=>s.trim();\n'},
  distractor:{'index.cjs':"const {clean}=require('./normalize.cjs');\nexports.labels=xs=>[...new Set(xs.map(clean).filter(Boolean))];\n",'normalize.cjs':'exports.clean=s=>s.trim();\n'},
  checks:[['labels',[[' B ','a','b','A',' ','c']],['B','a','c']],['labels',[[]],[]],['labels',[[' x ',' x','x ']],['x']]],
 },
 {
  id:'calendar-day-test',kind:'test-fix',
  prompt:'Repair a unit test so the UTC day calculation is tested deterministically regardless of the machine timezone. Do not change the implementation.',
  base:{'index.cjs':'exports.day=dt=>dt.getUTCDate();\n','check.cjs':"const assert=require('node:assert/strict');\nassert.equal(require('./index.cjs').day(new Date(2025,0,2,0)),2);\n"},
  reference:{'check.cjs':"const assert=require('node:assert/strict');\nassert.equal(require('./index.cjs').day(new Date('2025-01-02T00:00:00Z')),2);\n"},
  distractor:{'check.cjs':"const assert=require('node:assert/strict');\nassert.ok(require('./index.cjs').day(new Date(2025,0,2,0)));\n"},
  checks:[['day',[{date:'2025-01-02T02:00:00+08:00'}],1]],
  testFile:'check.cjs',
 },
];
