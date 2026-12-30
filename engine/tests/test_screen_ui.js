const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const html=fs.readFileSync(require('node:path').join(__dirname,'../web/screen.html'),'utf8');
function element(){return {append(){},replaceChildren(){},value:'A'};}
const doc={getElementById:element,createElement:element};
const ctx={document:doc};vm.createContext(ctx);
vm.runInContext(html.match(/<script>([\s\S]+)<\/script>/)[1],ctx);
const seed={schema:'screen-result-v1',rule:'selection-rc.1',orders:false,run_type:'SHADOW',
 result_id:'f'.repeat(64),coverage:{total:1,evaluated:0,pending:1,unknown:0},
 records:[{symbol:'sz001111',state:'PENDING'}],ranking:{A:[],B:[],C:[]},unique:[],verdict:'暂无合适标的'};
test('closed by default',()=>{assert.equal(ctx.validate(seed),seed);assert.throws(()=>ctx.validate({...seed,orders:true}));});
test('reject rank without proof',()=>assert.throws(()=>ctx.validate({...seed,ranking:{...seed.ranking,A:['sz001111']}})));
test('reject count or duplicate',()=>assert.throws(()=>ctx.validate({...seed,records:[...seed.records,...seed.records]})));
test('offline text nodes only',()=>assert.doesNotMatch(html,/innerHTML|fetch\(|localStorage|XMLHttpRequest|sendBeacon|WebSocket/));
if(process.env.SCREEN_FIXTURE){
 const r=JSON.parse(fs.readFileSync(process.env.SCREEN_FIXTURE,'utf8'));
 test('read CLI output and display',()=>{ctx.r=ctx.validate(r);vm.runInContext('result=r;show()',ctx)});
 test('reject forged origin or unknown',()=>{const f=structuredClone(r);const s=f.records[0];s.origin='manual';s.lanes.B.state='CANDIDATE';f.ranking.B=[s.symbol];f.unique=[s.symbol];f.audit_only=false;assert.throws(()=>ctx.validate(f))});
}
