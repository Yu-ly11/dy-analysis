import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir,mkdtemp,rm,readFile } from 'node:fs/promises';
import path from 'node:path';
import {openDatabase} from '../server/db.ts';
import {validateWindowSeconds} from '../server/window.ts';
import {validateReport} from '../server/model.ts';
import {extractOpening,transcribeCached,runProcess,runtimePaths,asr,projectRoot} from '../server/media.ts';

test('新任务默认5秒，范围1–30，重试保留设置，重开数据库不丢失',async t=>{
 const parent=path.join(projectRoot,'test-output');await mkdir(parent,{recursive:true});const dir=await mkdtemp(path.join(parent,'window-db-'));const s=openDatabase(dir);
 t.after(async()=>{s.close();await rm(dir,{recursive:true,force:true})});
 for(const n of [0,31,1.5,'5',null,NaN])assert.throws(()=>validateWindowSeconds(n));
 for(const n of [1,3,5,10,30])assert.equal(validateWindowSeconds(n),n);
 s.upsertEntity('video','v',{aweme_id:'v',desc:'test'});let b=s.createAnalysis(['v']);assert.equal(s.getJob(b.jobIds[0]).windowSeconds,5);
 let j=s.claimNextJob();s.failJob(j.id,'test',j.attempt);s.retryJob(j.id);assert.equal(s.getJob(j.id).windowSeconds,5);
 j=s.claimNextJob();s.failJob(j.id,'test',j.attempt);b=s.createAnalysis(['v'],10);assert.equal(s.getJob(b.jobIds[0]).windowSeconds,10);
 const second=openDatabase(dir);assert.equal(second.getJob(b.jobIds[0]).windowSeconds,10);second.close();
});
test('4–5秒依据在5秒范围内可用，3秒分析必须拒绝，不能靠转写引用绕过',()=>{
 const r={hookTypes:['利益前置'],headline:'开头后半段出现利益点',summary:'具体文字展示',evidence:[{id:'e0',time:4.5,kind:'text',title:'字幕',description:'具体文字',frameIds:['f9'],transcriptIds:[]}],coordination:'画面文字相配合',takeaways:[],limitations:[]};
 const f=[{id:'f9',time:4.5}];assert.doesNotThrow(()=>validateReport(r,f,[],5));assert.throws(()=>validateReport(r,f,[],3),/范围以外/);
 r.hookSpans=[{start:4,end:5,evidenceIds:['e0']}];assert.equal(validateReport(r,f,[],5).hookSpans[0].start,4);
 r.hookSpans[0].end=6;assert.throws(()=>validateReport(r,f,[],5),/时间段超出/);
 r.hookSpans=[{start:0,end:2,evidenceIds:['e0']}];assert.throws(()=>validateReport(r,f,[],5),/关联/);
});
test('真实6秒媒体：3/5/10秒截取、5秒后ASR、缓存分离与短视频钳制',{timeout:120000},async t=>{
 const parent=path.join(projectRoot,'test-output');await mkdir(parent,{recursive:true});const dir=await mkdtemp(path.join(parent,'window-media-'));t.after(async()=>{asr.stop();await rm(dir,{recursive:true,force:true})});
 const source=path.join(dir,'six.mp4');await runProcess(runtimePaths().ffmpeg,['-hide_banner','-loglevel','error','-y','-stream_loop','1','-i',path.join(projectRoot,'tests/fixtures/media/sample.mp4'),'-t','6','-c','copy',source]);
 const a=await extractOpening(dir,source,'v','j3',3),b=await extractOpening(dir,source,'v','j5',5),c=await extractOpening(dir,source,'v','j10',10);
 assert.equal(a.duration,3);assert.equal(b.duration,5);assert.ok(c.duration>=5.9&&c.duration<=6.1);
 assert.notEqual(a.opening,b.opening);assert.ok(b.frames.some(f=>f.time===4.5));assert.ok(c.frames.length<=12);
 const transcript=await transcribeCached(b.audioPath,5);assert.ok(transcript.segments.some(s=>s.end>3));assert.ok(transcript.segments.every(s=>s.end<=5));
 assert.equal((await extractOpening(dir,source,'v','again',5)).cacheHit,true);
 assert.equal((await transcribeCached(b.audioPath,5)).cacheHit,true);
});
