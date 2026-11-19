import test from 'node:test';
import assert from 'node:assert/strict';
import { planFullWindows } from '../server/full-plan.ts';
import { normalizeScript } from '../server/script.ts';
import { analyzeFullVideo } from '../server/model.ts';
import { compareProject } from '../server/comparison.ts';
import { openDatabase } from '../server/db.ts';
import { saveModelConfig } from '../server/settings.ts';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

async function provider(t, handler) {
 const server=createServer(async(req,res)=>{
  try { const bytes=[];for await(const chunk of req)bytes.push(chunk);const output=await handler(JSON.parse(Buffer.concat(bytes).toString()));
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(output)}}]}));
  }catch(error){res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({error:{message:error.message}}));}
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
 return {baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'fixture',apiKey:'',timeoutMs:5000};
}
test('全片窗口覆盖真实时长和末尾，超过48段也不截断',()=>{
 const segments=Array.from({length:120},(_,i)=>({id:`t${i}`,start:i*2,end:i*2+2,text:'内容'}));
 const windows=planFullWindows(240,segments);
 assert.equal(windows[0].start,0);assert.equal(windows.at(-1).end,240);
 assert.ok(windows.some(w=>w.segments.some(s=>s.id==='t119')));
 assert.equal(planFullWindows(124,[]).at(-1).end,124);
 assert.ok(windows.every(w=>w.times.every(t=>t>=w.start&&t<w.end)));
});
test('脚本统一scenes格式、稳定ID和实际字段，不把修改说明当脚本',()=>{
 const script=normalizeScript({分镜:[{台词:'你好'}]});assert.equal(script.scenes[0].id,'s1');assert.equal(script.分镜,undefined);
 assert.throws(()=>normalizeScript({scenes:[]}),/分镜/);
 assert.throws(()=>normalizeScript({scenes:[{id:'s',台词:'a'},{id:'s',台词:'b'}]}),/重复/);
});

test('无时间的人工校正文案仍作为全文上下文参与全片分析，不伪造句级定位',()=>{
 const text={id:'edited',text:'修正后的全文，没有句级时间'};
 const windows=planFullWindows(100,[text]);
 assert.ok(windows.every(w=>w.segments.includes(text)));
 assert.equal(text.start,undefined);
 assert.ok(planFullWindows(.02,[])[0].times.every(t=>t>=0));
});

test('全片汇总失败后重试复用已成功窗口，不重复调用视觉模型',async t=>{
 let observations=0,failSynthesis=true;
 const config=await provider(t,body=>{
  if(Array.isArray(body.messages[1].content)){
   observations++;const payload=JSON.parse(body.messages[1].content[0].text);
   return {segments:[{role:'演示',observation:'展示实物',interpretation:'提供细节',start:payload.range[0],end:payload.range[1],frameIds:[],transcriptIds:[payload.segments[0].id]}]};
  }
  if(failSynthesis)throw new Error('模拟汇总失败');
  return {overview:{topic:'实物演示',contentType:'演示',organization:'前后演示'},segments:[{id:'s1',role:'演示',observation:'展示实物',interpretation:'提供细节',frameRefs:['w0s0','w1s0'],transcriptRefs:[]}],structureSummary:'前后演示',ending:'展示收尾',transitions:[],reusablePatterns:[],uncertainties:[]};
 });
 const completed={};const input={videoTitle:'测试',duration:10,timingPrecision:'segment',windows:[0,1].map(index=>({index,start:index*5,end:(index+1)*5,segments:[{id:`t${index}`,start:index*5,end:(index+1)*5,text:'台词'}],frames:[]})),checkpoint:{completed,save:(i,result)=>{completed[i]=result;}}};
 await assert.rejects(analyzeFullVideo(config,input),/模拟汇总失败/);
 assert.equal(Object.keys(completed).length,2);assert.equal(observations,2);
 failSynthesis=false;const result=await analyzeFullVideo(config,input);
 assert.equal(observations,2);assert.equal(result.report.segments.length,1);
});

test('跨视频比较拒绝不存在的来源；有效报告覆盖范围由实际资料决定',async t=>{
 let report;
 const config=await provider(t,()=>report);
 const dir=await mkdtemp(path.join(tmpdir(),'dy-comparison-'));const store=openDatabase(dir);
 t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
 saveModelConfig(store,config);
 for(const id of ['v1','v2'])store.upsertEntity('video',id,{desc:id});
 const project=store.createProject('测试');store.addProjectMaterials(project.id,['v1','v2']);
 store.createAnalysis(['v1']);const job=store.claimNextJob();const analysis=store.completeJob(job.id,{model:'fixture',promptVersion:'fixture',report:{headline:'开头展示'},artifacts:{}});
 report={commonStructure:'展示实物',differences:[{videoId:'v1',point:'有开头资料'}],transferableMethods:[{text:'先展示',evidence:['v1:invented']}],applicability:'仅一条有资料'};
 await assert.rejects(compareProject(store,project.id,'比较'),/来源引用/);assert.equal(store.comparisonsForProject(project.id).length,0);
 report.transferableMethods[0].evidence=[`v1:${analysis.id}`];report.coverage={included:['v1','v2'],missing:[]};
 const result=await compareProject(store,project.id,'比较');assert.deepEqual(result.report.coverage,{included:['v1'],missing:['v2']});
 await assert.rejects(compareProject(store,project.id,'比较',['v1','outside']),/当前研究项目/);
});
