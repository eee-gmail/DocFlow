import {test} from 'node:test'
import assert from 'node:assert/strict'
import {windowState,staleSelection,chunkSummary} from '../src/lib/workbench.ts'
const p={id:'A',phase:'ACCEPTANCE',canUpload:true,opensAt:'2026-12-01T09:00+08:00',effectiveClosesAt:'2026-12-15T17:00+08:00',serverNow:'2026-12-15T08:59Z',remainingWorkdays:0}
const f={id:'a',projectId:'A',version:1,state:'SAVED',phase:'ACCEPTANCE'}
test('最后一分钟仍然开放，截止瞬间关闭',()=>{
  assert.equal(windowState(p),'即将截止')
  assert.equal(windowState({...p,serverNow:'2026-12-15T09:00Z'}),'已截止')
})
test('临期边界与未来窗口',()=>{
  assert.equal(windowState({...p,remainingWorkdays:3}),'开放')
  assert.equal(windowState({...p,remainingWorkdays:2}),'即将截止')
  assert.equal(windowState({...p,serverNow:'2026-11-30T12:00Z'}),'未开始')
})
test('仅本人本次选择的版本参与核对，其他文件改变不阻止提交',()=>{
  assert.equal(staleSelection(p,p,[f,{...f,id:'b',version:5}],[f]),false)
  assert.equal(staleSelection(p,p,[f],[]),true)
})
test('换版、消失、切阶段、关窗、跨项目和提交锁定都必须重选',()=>{
  for(const file of [{...f,version:2},{...f,state:'SUBMITTED'},{...f,phase:'REGISTRATION'},{...f,projectId:'B'}])
    assert.equal(staleSelection(p,p,[file],[f]),true)
  assert.equal(staleSelection(p,p,[],[f]),true)
  assert.equal(staleSelection({...p,canUpload:false},p,[f],[f]),true)
  assert.equal(staleSelection(p,{...p,phase:'REGISTRATION'},[f],[f]),true)
})
test('5 GiB / 5 MiB 分片格不超过 100，连续覆盖至最后一片',()=>{
  const s=chunkSummary({size:5*1024**3,chunkSize:5*1024**2,confirmed:[0,0,7],status:'uploading'})
  assert.equal(s.total,1024);assert.equal(s.received.size,2);assert.ok(s.count<=100)
  assert.equal(s.range(0).tone,'部分确认')
  for(let g=1;g<s.count;g++)assert.equal(s.range(g-1).until,s.range(g).from)
  assert.equal(s.range(s.count-1).until,s.total)
})
test('错误优先，已确认优先于重试，暂停不显示正在发送',()=>{
  const task={size:1001,chunkSize:5,status:'retrying',failed:[2],sending:[1,5],backoff:[0,3],confirmed:[0]}
  const s=chunkSummary(task)
  assert.equal(s.range(0).tone,'异常');assert.equal(s.state(0),'已确认')
  assert.equal(s.state(1),'发送');assert.equal(s.state(3),'重试')
  assert.equal(chunkSummary({...task,status:'paused'}).state(5),'待传')
  assert.equal(s.total,201)
})
